import type {
  KnowledgeEntry,
  SearchHit,
  SearchQuery,
} from '../../domain/types.js';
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
      .filter((entry) => query.statuses.includes(entry.frontmatter.status))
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
        return { entry, score: matched.length / Math.max(terms.length, 1), matched };
      })
      .filter(({ score }) => score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, query.limit)
      .map(({ entry, score, matched }): SearchHit => ({
        entryId: entry.frontmatter.id,
        title: entry.frontmatter.title,
        snippet: entry.markdownBody.slice(0, 240),
        score,
        status: entry.frontmatter.status,
        confidence: entry.frontmatter.confidence,
        volatility: entry.frontmatter.volatility,
        verifiedAt: entry.frontmatter.verified_at,
        whyRetrieved: matched.map((term) => `term:${term}`),
      }));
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
