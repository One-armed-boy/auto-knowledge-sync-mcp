import { assessLifecycle } from './search-policy.js';
import type {
  KnowledgeEntry,
  KnowledgeType,
  RepositorySnapshot,
} from './types.js';

export const MAINTENANCE_CHECKS = [
  'stale',
  'duplicate',
  'broken-relations',
  'taxonomy',
] as const;

export type MaintenanceCheck = (typeof MAINTENANCE_CHECKS)[number];

export interface MaintenanceScope {
  readonly entryIds: readonly string[];
  readonly knowledgeTypes: readonly KnowledgeType[];
}

export interface MaintenanceCandidate {
  readonly entryId: string;
  readonly reasons: readonly string[];
  readonly relatedEntryIds: readonly string[];
}

export interface MaintenanceScanResult {
  readonly candidates: readonly MaintenanceCandidate[];
  readonly checksRun: readonly MaintenanceCheck[];
  readonly scannedEntries: number;
  readonly unknownEntryIds: readonly string[];
  readonly budgetExhausted: boolean;
  readonly candidateLimitReached: boolean;
}

export function scanMaintenance(
  snapshot: RepositorySnapshot,
  options: {
    readonly scope?: MaintenanceScope;
    readonly checks?: readonly MaintenanceCheck[];
    readonly asOf: Date;
    readonly maximumCandidates?: number;
    readonly shouldStop?: () => boolean;
  },
): MaintenanceScanResult {
  const checksRun = orderedChecks(options.checks);
  const scope = options.scope ?? { entryIds: [], knowledgeTypes: [] };
  const selected = selectEntries(snapshot.entries, scope);
  const allEntryIds = new Set(snapshot.entries.map((entry) => entry.frontmatter.id));
  const titles = titleGroups(snapshot.entries);
  const knownEntryIds = new Set(snapshot.entries.map((entry) => entry.frontmatter.id));
  const unknownEntryIds = [...new Set(scope.entryIds)]
    .filter((entryId) => !knownEntryIds.has(entryId))
    .sort(compareText);
  const limit = options.maximumCandidates ?? 20;
  const candidates = new Map<string, { reasons: Set<string>; related: Set<string> }>();
  let scannedEntries = 0;
  let budgetExhausted = false;
  let candidateLimitReached = false;

  for (const entry of selected) {
    if (options.shouldStop?.() === true) {
      budgetExhausted = true;
      break;
    }
    scannedEntries += 1;
    const reasons: string[] = [];
    const related = new Set<string>();

    if (checksRun.includes('stale')) {
      const lifecycle = assessLifecycle(
        {
          volatility: entry.frontmatter.volatility,
          updatedAt: entry.frontmatter.updated_at,
          verifiedAt: entry.frontmatter.verified_at,
          versionScope: entry.frontmatter.version_scope,
        },
        { query: '', limit: 1, statuses: [], asOf: options.asOf.toISOString() },
      );
      if (lifecycle.stale) reasons.push(`stale:${lifecycle.staleReason ?? 'unknown'}`);
    }

    if (checksRun.includes('duplicate')) {
      const duplicates = titles.get(normalizedTitle(entry.frontmatter.title)) ?? [];
      if (duplicates.length > 1) {
        reasons.push('duplicate-title');
        for (const duplicateId of duplicates) {
          if (duplicateId !== entry.frontmatter.id) related.add(duplicateId);
        }
      }
    }

    if (checksRun.includes('broken-relations') && hasBrokenRelation(entry, allEntryIds)) {
      reasons.push('broken-relation');
    }

    if (checksRun.includes('taxonomy') && entry.frontmatter.tags.length === 0) {
      reasons.push('taxonomy:missing-tags');
    }

    if (reasons.length === 0) continue;
    const current = candidates.get(entry.frontmatter.id);
    if (current !== undefined) {
      for (const reason of reasons) current.reasons.add(reason);
      for (const relatedId of related) current.related.add(relatedId);
      continue;
    }
    if (candidates.size >= limit) {
      candidateLimitReached = true;
      continue;
    }
    candidates.set(entry.frontmatter.id, { reasons: new Set(reasons), related });
  }

  return {
    candidates: [...candidates]
      .sort(([left], [right]) => compareText(left, right))
      .map(([entryId, candidate]) => ({
        entryId,
        reasons: [...candidate.reasons].sort(compareText),
        relatedEntryIds: [...candidate.related].sort(compareText),
      })),
    checksRun,
    scannedEntries,
    unknownEntryIds,
    budgetExhausted,
    candidateLimitReached,
  };
}

function orderedChecks(checks: readonly MaintenanceCheck[] | undefined): readonly MaintenanceCheck[] {
  const requested = new Set(checks ?? MAINTENANCE_CHECKS);
  return MAINTENANCE_CHECKS.filter((check) => requested.has(check));
}

function selectEntries(
  entries: readonly KnowledgeEntry[],
  scope: MaintenanceScope,
): readonly KnowledgeEntry[] {
  const entryIds = new Set(scope.entryIds);
  const knowledgeTypes = new Set(scope.knowledgeTypes);
  return entries
    .filter(
      (entry) =>
        (entryIds.size === 0 || entryIds.has(entry.frontmatter.id)) &&
        (knowledgeTypes.size === 0 || knowledgeTypes.has(entry.frontmatter.knowledge_type)),
    )
    .sort((left, right) => compareText(left.frontmatter.id, right.frontmatter.id));
}

function titleGroups(entries: readonly KnowledgeEntry[]): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    const key = normalizedTitle(entry.frontmatter.title);
    const ids = groups.get(key) ?? [];
    ids.push(entry.frontmatter.id);
    groups.set(key, ids);
  }
  return new Map(
    [...groups].map(([title, ids]) => [title, [...ids].sort(compareText)] as const),
  );
}

function normalizedTitle(title: string): string {
  return title.normalize('NFKC').trim().toLowerCase();
}

function hasBrokenRelation(entry: KnowledgeEntry, entryIds: ReadonlySet<string>): boolean {
  const targets = [
    ...entry.frontmatter.relations.map((relation) => relation.target_id),
    ...entry.frontmatter.supersedes,
    ...entry.frontmatter.superseded_by,
  ];
  return targets.some((target) => !entryIds.has(target));
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
