import type {
  KnowledgeEntry,
  SearchHit,
  SearchQuery,
} from '../../domain/types.js';
import {
  assessLifecycle,
  confidenceMultiplier,
  intentBoost,
  intentReason,
  isSearchEligible,
  lifecycleMultiplier,
  statusMultiplier,
} from '../../domain/search-policy.js';
import type { SearchIndex, SearchIndexState } from '../../ports/search-index.js';

export class InMemorySearchIndex implements SearchIndex {
  readonly #entries = new Map<string, KnowledgeEntry>();
  #head = 'uninitialized';

  public sync(head: string, entries: readonly KnowledgeEntry[]): Promise<void> {
    this.#entries.clear();
    for (const entry of entries) {
      this.#entries.set(entry.frontmatter.id, entry);
    }
    this.#head = head;
    return Promise.resolve();
  }

  public search(query: SearchQuery): Promise<readonly SearchHit[]> {
    const terms = query.query
      .toLocaleLowerCase('en-US')
      .split(/\s+/u)
      .filter((term) => term.length > 0);

    const hits = [...this.#entries.values()]
      .filter((entry) =>
        isSearchEligible(
          {
            knowledgeType: entry.frontmatter.knowledge_type,
            status: entry.frontmatter.status,
          },
          query,
        ),
      )
      .map((entry) => {
        const haystack = [
          entry.frontmatter.title,
          ...entry.frontmatter.aliases,
          ...entry.frontmatter.tags,
          entry.markdownBody,
        ]
          .join(' ')
          .toLocaleLowerCase('en-US');
        const matched = terms.filter((term) => haystack.includes(term));
        const lifecycle = assessLifecycle(
          {
            volatility: entry.frontmatter.volatility,
            updatedAt: entry.frontmatter.updated_at,
            verifiedAt: entry.frontmatter.verified_at,
            versionScope: entry.frontmatter.version_scope,
          },
          query,
        );
        const intent = intentBoost(entry.frontmatter.title, query.intent);
        return {
          entry,
          lifecycle,
          score:
            (matched.length / Math.max(terms.length, 1) + intent) *
            statusMultiplier(entry.frontmatter.status) *
            confidenceMultiplier(entry.frontmatter.confidence) *
            lifecycleMultiplier(lifecycle),
          matched,
        };
      })
      .filter(({ score, lifecycle }) => score > 0 && lifecycle.versionCompatible !== false)
      .sort((left, right) => right.score - left.score)
      .slice(0, query.limit)
      .map(({ entry, score, matched, lifecycle }): SearchHit => {
        const reason = intentReason(entry.frontmatter.title, query.intent);
        return {
          entryId: entry.frontmatter.id,
          title: entry.frontmatter.title,
          knowledgeType: entry.frontmatter.knowledge_type,
          snippet: entry.markdownBody.slice(0, 240),
          score,
          status: entry.frontmatter.status,
          confidence: entry.frontmatter.confidence,
          volatility: entry.frontmatter.volatility,
          verifiedAt: entry.frontmatter.verified_at,
          stale: lifecycle.stale,
          staleReason: lifecycle.staleReason,
          versionCompatible: lifecycle.versionCompatible,
          versionReason: lifecycle.versionReason,
          whyRetrieved: [
            ...matched.map((term) => `term:${term}`),
            ...(query.knowledgeTypes?.length ? [`type:${entry.frontmatter.knowledge_type}`] : []),
            ...(lifecycle.staleReason === null ? [] : [`stale:${lifecycle.staleReason}`]),
            ...(lifecycle.versionReason === null ? [] : [lifecycle.versionReason]),
            ...(reason === null ? [] : [reason]),
          ],
        };
      });
    return Promise.resolve(hits);
  }

  public state(): SearchIndexState {
    return {
      head: this.#head,
      documents: this.#entries.size,
      fresh: this.#head !== 'uninitialized',
    };
  }
}
