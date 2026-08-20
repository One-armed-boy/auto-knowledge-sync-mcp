export type ApprovalMode = 'always' | 'on_risk' | 'never';
export type Confidence = 'high' | 'medium' | 'low';
export type KnowledgeStatus =
  | 'verified'
  | 'provisional'
  | 'disputed'
  | 'deprecated'
  | 'superseded';
export type KnowledgeType =
  | 'concept'
  | 'mechanism'
  | 'pattern'
  | 'failure-mode'
  | 'decision-guide';
export type RiskLevel = 'low' | 'medium' | 'high' | 'destructive';
export type Volatility = 'high' | 'medium' | 'low';

export interface VersionScope {
  readonly system: string;
  readonly constraint: string;
}

export interface KnowledgeRelation {
  readonly type:
    | 'related-to'
    | 'depends-on'
    | 'part-of'
    | 'implements'
    | 'alternative-to'
    | 'contradicts'
    | 'refines'
    | 'supersedes';
  readonly target_id: string;
}

export interface KnowledgeFrontmatter {
  readonly schema_version: 1;
  readonly id: string;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly knowledge_type: KnowledgeType;
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly created_at: string;
  readonly updated_at: string;
  readonly verified_at: string | null;
  readonly version_scope: readonly VersionScope[];
  readonly derivation:
    | 'public-source'
    | 'synthetic-reproduction'
    | 'mixed-public-and-synthetic'
    | 'generalized-private-context';
  readonly tags: readonly string[];
  readonly relations: readonly KnowledgeRelation[];
  readonly evidence_ids: readonly string[];
  readonly supersedes: readonly string[];
  readonly superseded_by: readonly string[];
}

export interface KnowledgeEntry {
  readonly frontmatter: KnowledgeFrontmatter;
  readonly markdownBody: string;
}

export interface SourceContext {
  readonly containedSourceCode: boolean;
  readonly privateComparisonFragments: readonly string[];
}

export interface SecurityFinding {
  readonly code: 'blocked-pattern' | 'source-comparison-required';
  readonly category: string;
  readonly path?: string;
}

export interface CommitMetadata {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly riskLevel: RiskLevel;
}

export interface CommitResult {
  readonly head: string;
  readonly changedEntryIds: readonly string[];
  readonly duplicate: boolean;
}

export interface RepositorySnapshot {
  readonly head: string;
  readonly entries: readonly KnowledgeEntry[];
}

export interface SearchQuery {
  readonly query: string;
  readonly limit: number;
  readonly statuses: readonly KnowledgeStatus[];
}

export interface SearchHit {
  readonly entryId: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly verifiedAt: string | null;
  readonly whyRetrieved: readonly string[];
}

export interface Proposal {
  readonly id: string;
  readonly digest: string;
  readonly baseHead: string;
  readonly entry: KnowledgeEntry;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly riskLevel: RiskLevel;
  readonly operation: 'capture' | 'challenge' | 'maintain';
  readonly sourceContext: SourceContext;
  readonly expiresAt: string;
}
