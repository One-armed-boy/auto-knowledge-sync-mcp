import type {
  KnowledgeEntry,
  KnowledgeRelation,
  RelationSearchHit,
  SearchHit,
  SearchQuery,
} from '../../domain/types.js';
import {
  assessLifecycle,
  confidenceMultiplier,
  intentBoost,
  intentReason,
  isRelationAllowed,
  isSearchEligible,
  lifecycleMultiplier,
  MAX_RELATION_HITS,
  MAX_RELATIONS_PER_SEED,
  projectedRelations,
  relationLane,
  relationWeight,
  statusMultiplier,
} from '../../domain/search-policy.js';
import type { RelationAwareSearchIndex, SearchIndexState } from '../../ports/search-index.js';

interface RelationCandidate {
  readonly seedEntryId: string;
  readonly entryId: string;
  readonly relationType: KnowledgeRelation['type'];
  readonly direction: RelationSearchHit['direction'];
}

export class InMemorySearchIndex implements RelationAwareSearchIndex {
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

  public expandRelations(
    seedEntryIds: readonly string[],
    query: SearchQuery,
  ): Promise<readonly RelationSearchHit[]> {
    const seeds = [...new Set(seedEntryIds)].slice(0, 4);
    const seedSet = new Set(seeds);
    const seedOrder = new Map(seeds.map((entryId, index) => [entryId, index] as const));
    const candidates: RelationCandidate[] = [];
    for (const entry of this.#entries.values()) {
      for (const relation of projectedRelations(entry)) {
        if (!isRelationAllowed(relation.type, query)) continue;
        const sourceIsSeed = seedSet.has(entry.frontmatter.id);
        const targetIsSeed = seedSet.has(relation.target_id);
        if (sourceIsSeed && !targetIsSeed) {
          candidates.push({
            seedEntryId: entry.frontmatter.id,
            entryId: relation.target_id,
            relationType: relation.type,
            direction: 'outbound',
          });
        } else if (targetIsSeed && !sourceIsSeed) {
          candidates.push({
            seedEntryId: relation.target_id,
            entryId: entry.frontmatter.id,
            relationType: relation.type,
            direction: 'inbound',
          });
        } else if (sourceIsSeed && targetIsSeed) {
          const sourceOrder = seedOrder.get(entry.frontmatter.id) ?? Number.MAX_SAFE_INTEGER;
          const targetOrder = seedOrder.get(relation.target_id) ?? Number.MAX_SAFE_INTEGER;
          candidates.push(
            sourceOrder <= targetOrder
              ? {
                  seedEntryId: entry.frontmatter.id,
                  entryId: relation.target_id,
                  relationType: relation.type,
                  direction: 'outbound',
                }
              : {
                  seedEntryId: relation.target_id,
                  entryId: entry.frontmatter.id,
                  relationType: relation.type,
                  direction: 'inbound',
                },
          );
        }
      }
    }
    const bestByEntryLane = new Map<string, RelationSearchHit>();
    for (const candidate of candidates) {
      const entry = this.#entries.get(candidate.entryId);
      if (entry === undefined) continue;
      const metadata = {
        knowledgeType: entry.frontmatter.knowledge_type,
        status: entry.frontmatter.status,
        confidence: entry.frontmatter.confidence,
        volatility: entry.frontmatter.volatility,
        updatedAt: entry.frontmatter.updated_at,
        verifiedAt: entry.frontmatter.verified_at,
        versionScope: entry.frontmatter.version_scope,
      } as const;
      if (!isSearchEligible(metadata, query)) continue;
      const lifecycle = assessLifecycle(metadata, query);
      if (lifecycle.versionCompatible === false) continue;
      const lane = relationLane(candidate.relationType);
      const hit: RelationSearchHit = {
        entryId: entry.frontmatter.id,
        title: entry.frontmatter.title,
        knowledgeType: entry.frontmatter.knowledge_type,
        snippet: entry.markdownBody.slice(0, 320),
        score:
          relationWeight(candidate.relationType) *
          statusMultiplier(entry.frontmatter.status) *
          confidenceMultiplier(entry.frontmatter.confidence) *
          lifecycleMultiplier(lifecycle),
        status: entry.frontmatter.status,
        confidence: entry.frontmatter.confidence,
        volatility: entry.frontmatter.volatility,
        verifiedAt: entry.frontmatter.verified_at,
        stale: lifecycle.stale,
        staleReason: lifecycle.staleReason,
        versionCompatible: lifecycle.versionCompatible,
        versionReason: lifecycle.versionReason,
        whyRetrieved: [
          `relation:${candidate.relationType}:${candidate.direction}`,
          `seed:${candidate.seedEntryId}`,
          ...(lifecycle.staleReason === null ? [] : [`stale:${lifecycle.staleReason}`]),
          ...(lifecycle.versionReason === null ? [] : [lifecycle.versionReason]),
        ],
        seedEntryId: candidate.seedEntryId,
        relationType: candidate.relationType,
        direction: candidate.direction,
        lane,
      };
      const key = `${hit.entryId}:${lane}`;
      const current = bestByEntryLane.get(key);
      if (current === undefined || hit.score > current.score) bestByEntryLane.set(key, hit);
    }
    const perSeed = new Map<string, number>();
    const totalLimit = Math.min(MAX_RELATION_HITS, Math.max(query.limit * 2, query.limit));
    const selected: RelationSearchHit[] = [];
    for (const hit of [...bestByEntryLane.values()].sort(compareRelationHits)) {
      const count = perSeed.get(hit.seedEntryId) ?? 0;
      if (count >= MAX_RELATIONS_PER_SEED) continue;
      selected.push(hit);
      perSeed.set(hit.seedEntryId, count + 1);
      if (selected.length >= totalLimit) break;
    }
    return Promise.resolve(selected);
  }

  public state(): SearchIndexState {
    return {
      head: this.#head,
      documents: this.#entries.size,
      fresh: this.#head !== 'uninitialized',
    };
  }
}

function compareRelationHits(left: RelationSearchHit, right: RelationSearchHit): number {
  const laneOrder = { contradictions: 0, alternatives: 1, related: 2 } as const;
  return (
    laneOrder[left.lane] - laneOrder[right.lane] ||
    right.score - left.score ||
    left.entryId.localeCompare(right.entryId)
  );
}
