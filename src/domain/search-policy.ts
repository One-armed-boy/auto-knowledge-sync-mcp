import type {
  Confidence,
  KnowledgeEntry,
  KnowledgeRelation,
  KnowledgeStatus,
  KnowledgeType,
  RelationLane,
  SearchIntent,
  SearchQuery,
  SearchVersionContext,
  VersionScope,
  Volatility,
} from './types.js';

/** Built-in freshness windows are intentionally conservative and deterministic. */
export const STALE_DAYS: Readonly<Record<Volatility, number>> = {
  low: 730,
  medium: 180,
  high: 30,
};

export const MAX_RELATION_HITS = 16;
export const MAX_RELATIONS_PER_SEED = 4;

export interface SearchMetadata {
  readonly knowledgeType: KnowledgeType;
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly updatedAt: string;
  readonly verifiedAt: string | null;
  readonly versionScope: readonly VersionScope[];
}

export interface LifecycleAssessment {
  readonly stale: boolean;
  readonly staleReason: string | null;
  readonly versionCompatible: boolean | null;
  readonly versionReason: string | null;
}

export function effectiveStatuses(query: SearchQuery): readonly KnowledgeStatus[] {
  const statuses = new Set(
    query.statuses.filter(
      (status) =>
        query.includeDeprecated === true || !['deprecated', 'superseded'].includes(status),
    ),
  );
  if (query.includeDeprecated === true) {
    statuses.add('deprecated');
    statuses.add('superseded');
  }
  return [...statuses];
}

export function isSearchEligible(
  metadata: Pick<SearchMetadata, 'knowledgeType' | 'status'>,
  query: SearchQuery,
): boolean {
  if (
    query.includeDeprecated !== true &&
    ['deprecated', 'superseded'].includes(metadata.status)
  ) {
    return false;
  }
  if (!effectiveStatuses(query).includes(metadata.status)) return false;
  const types = query.knowledgeTypes ?? [];
  return types.length === 0 || types.includes(metadata.knowledgeType);
}

export function assessLifecycle(
  metadata: Pick<
    SearchMetadata,
    'volatility' | 'updatedAt' | 'verifiedAt' | 'versionScope'
  >,
  query: SearchQuery,
): LifecycleAssessment {
  const version = assessVersionCompatibility(metadata.versionScope, query.versionContext ?? []);
  const reference = metadata.verifiedAt ?? metadata.updatedAt;
  const asOf = parseDate(query.asOf) ?? new Date();
  const verifiedAt = parseDate(reference);
  const reasons: string[] = [];
  if (verifiedAt === undefined) {
    reasons.push('freshness:missing-date');
  } else {
    const ageDays = Math.max(0, (asOf.getTime() - verifiedAt.getTime()) / 86_400_000);
    const threshold = STALE_DAYS[metadata.volatility];
    if (ageDays > threshold) {
      reasons.push(`freshness:${String(Math.floor(ageDays))}d>${String(threshold)}d`);
    }
  }
  if (version.versionCompatible === false) reasons.push('version:incompatible');
  return {
    stale: reasons.length > 0,
    staleReason: reasons.length === 0 ? null : reasons.join(','),
    versionCompatible: version.versionCompatible,
    versionReason: version.versionReason,
  };
}

export function statusMultiplier(status: KnowledgeStatus): number {
  switch (status) {
    case 'verified':
      return 1;
    case 'provisional':
      return 0.82;
    case 'disputed':
      return 0.55;
    case 'deprecated':
      return 0.18;
    case 'superseded':
      return 0.1;
  }
}

export function confidenceMultiplier(confidence: Confidence): number {
  switch (confidence) {
    case 'high':
      return 1;
    case 'medium':
      return 0.9;
    case 'low':
      return 0.75;
  }
}

export function lifecycleMultiplier(assessment: LifecycleAssessment): number {
  return assessment.stale ? 0.68 : 1;
}

export function relationLane(type: KnowledgeRelation['type']): RelationLane {
  if (type === 'contradicts') return 'contradictions';
  if (type === 'alternative-to') return 'alternatives';
  return 'related';
}

export function relationWeight(type: KnowledgeRelation['type']): number {
  switch (type) {
    case 'contradicts':
      return 1;
    case 'alternative-to':
      return 0.9;
    case 'supersedes':
      return 0.85;
    case 'refines':
      return 0.7;
    case 'depends-on':
      return 0.65;
    case 'implements':
      return 0.6;
    case 'part-of':
      return 0.55;
    case 'related-to':
      return 0.5;
  }
}

export function isRelationAllowed(
  type: KnowledgeRelation['type'],
  query: SearchQuery,
): boolean {
  return type !== 'contradicts' || query.includeContradictions !== false;
}

export function projectedRelations(
  entry: Pick<KnowledgeEntry, 'frontmatter'>,
): readonly KnowledgeRelation[] {
  const projected: KnowledgeRelation[] = [...entry.frontmatter.relations];
  const existing = new Set(
    entry.frontmatter.relations.map((relation) => `${relation.type}:${relation.target_id}`),
  );
  for (const targetId of entry.frontmatter.supersedes) {
    const relation = { type: 'supersedes', target_id: targetId } as const;
    const key = `${relation.type}:${relation.target_id}`;
    if (!existing.has(key)) projected.push(relation);
  }
  return projected;
}

export function intentBoost(heading: string, intent: SearchIntent | undefined): number {
  if (intent === undefined) return 0;
  const normalized = heading.toLocaleLowerCase('en-US');
  const cues: Readonly<Record<SearchIntent, readonly string[]>> = {
    explain: ['summary', 'definition', 'how it works', 'technical significance'],
    decide: ['when to use', 'when not', 'trade-offs', 'alternatives', 'decision'],
    troubleshoot: ['failure', 'misconception', 'troubleshoot', 'symptom', 'diagnos'],
    verify: ['verification', 'evidence', 'version', 'limitation', 'status'],
    explore: ['related', 'alternative', 'example', 'overview'],
  };
  const matched = cues[intent].find((cue) => normalized.includes(cue));
  return matched === undefined ? 0 : 0.22;
}

export function intentReason(heading: string, intent: SearchIntent | undefined): string | null {
  if (intent === undefined || intentBoost(heading, intent) === 0) return null;
  return `intent:${intent}:${normalizedHeading(heading)}`;
}

export function versionContextLabel(context: SearchVersionContext): string {
  return `${context.system}@${context.version}`;
}

function assessVersionCompatibility(
  scopes: readonly VersionScope[],
  contexts: readonly SearchVersionContext[],
): Pick<LifecycleAssessment, 'versionCompatible' | 'versionReason'> {
  if (contexts.length === 0) return { versionCompatible: null, versionReason: null };
  if (scopes.length === 0 || scopes.some((scope) => isWildcardSystem(scope.system))) {
    return { versionCompatible: true, versionReason: 'version:unscoped' };
  }
  for (const context of contexts) {
    for (const scope of scopes) {
      if (
        normalized(scope.system) === normalized(context.system) &&
        constraintMatches(scope.constraint, context.version)
      ) {
        return {
          versionCompatible: true,
          versionReason: `version:compatible:${versionContextLabel(context)}`,
        };
      }
    }
  }
  const labels = contexts.map(versionContextLabel).join('|');
  return { versionCompatible: false, versionReason: `version:incompatible:${labels}` };
}

function constraintMatches(constraint: string, version: string): boolean {
  const value = normalized(version).replace(/^v/u, '');
  const text = normalized(constraint);
  if (text === '' || /^(all|any|every|\*)\s+versions?$/u.test(text) || text === '*') return true;
  const escapedValue = value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapedValue}(?:$|[^\\p{L}\\p{N}])`, 'u').test(text)) {
    return true;
  }

  const requested = parseVersion(value);
  if (requested === undefined) return false;
  const range = /^(\^|~|>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+){0,2})(?:\.x)?$/u.exec(text);
  if (range === null) {
    const wildcard = /^(\d+)(?:\.(\d+|x))?(?:\.(\d+|x))?$/u.exec(text);
    if (wildcard === null) return false;
    const [, major, minor, patch] = wildcard;
    return (
      requested[0] === Number(major) &&
      (minor === undefined || minor === 'x' || requested[1] === Number(minor)) &&
      (patch === undefined || patch === 'x' || requested[2] === Number(patch))
    );
  }
  const operator = range[1] ?? '=';
  const target = parseVersion(range[2] ?? '');
  if (target === undefined) return false;
  const comparison = compareVersion(requested, target);
  if (operator === '^') return requested[0] === target[0] && comparison >= 0;
  if (operator === '~') return requested[0] === target[0] && requested[1] === target[1] && comparison >= 0;
  if (operator === '>=') return comparison >= 0;
  if (operator === '<=') return comparison <= 0;
  if (operator === '>') return comparison > 0;
  if (operator === '<') return comparison < 0;
  return comparison === 0;
}

function parseVersion(value: string): readonly [number, number, number] | undefined {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/u.exec(value);
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareVersion(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return (left[index] ?? 0) - (right[index] ?? 0);
  }
  return 0;
}

function parseDate(value: string | undefined | null): Date | undefined {
  if (value === undefined || value === null) return undefined;
  const milliseconds = Date.parse(value);
  return Number.isNaN(milliseconds) ? undefined : new Date(milliseconds);
}

function isWildcardSystem(system: string): boolean {
  return ['generic', 'all', '*'].includes(normalized(system));
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').trim();
}

function normalizedHeading(value: string): string {
  return normalized(value).replace(/\s+/gu, '-');
}
