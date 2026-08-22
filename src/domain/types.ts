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
export type SearchIntent = 'explain' | 'decide' | 'troubleshoot' | 'verify' | 'explore';
export type RetrievalMode = 'auto' | 'lexical' | 'hybrid' | 'relation';
export type RelationLane = 'contradictions' | 'alternatives' | 'related';

export interface SearchVersionContext {
  readonly system: string;
  readonly version: string;
}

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
  readonly schema_version: 1 | 2;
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

interface EvidenceFrontmatterBase {
  readonly schema_version: 1;
  readonly id: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly version_scope: readonly VersionScope[];
  readonly supports_claims: readonly string[];
}

export interface PublicSourceEvidenceFrontmatter extends EvidenceFrontmatterBase {
  readonly evidence_type: 'public-source';
  readonly canonical_url: string;
  readonly publisher: string;
  readonly authors: readonly string[];
  readonly published_at: string | null;
  readonly accessed_at: string;
  readonly source_class:
    | 'official-docs'
    | 'standard'
    | 'paper'
    | 'source-code'
    | 'advisory';
}

export interface ReproducibleExperimentEvidenceFrontmatter extends EvidenceFrontmatterBase {
  readonly evidence_type: 'reproducible-experiment';
  readonly environment: readonly VersionScope[];
  readonly result: 'passed' | 'failed' | 'inconclusive';
}

export type EvidenceFrontmatter =
  | PublicSourceEvidenceFrontmatter
  | ReproducibleExperimentEvidenceFrontmatter;

export interface EvidenceCard {
  readonly frontmatter: EvidenceFrontmatter;
  readonly markdownBody: string;
}

export type ChallengeResolution =
  | 'confirm-existing'
  | 'revise'
  | 'narrow-scope'
  | 'mark-disputed'
  | 'deprecate'
  | 'supersede';

export interface ChallengeReviewFrontmatter {
  readonly schema_version: 1;
  readonly id: string;
  readonly review_type: 'challenge';
  readonly title: string;
  readonly target_entry_id: string;
  readonly status: 'open' | 'resolved';
  readonly resolution: ChallengeResolution;
  readonly affected_sections: readonly string[];
  readonly evidence_ids: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ChallengeReview {
  readonly frontmatter: ChallengeReviewFrontmatter;
  readonly markdownBody: string;
}

export interface RetrievalRegressionCase {
  readonly schema_version: 1;
  readonly id: string;
  readonly title: string;
  readonly query: string;
  readonly target_entry_ids: readonly string[];
  readonly expected_entry_ids: readonly string[];
  readonly forbidden_entry_ids: readonly string[];
  readonly statuses: readonly KnowledgeStatus[];
  readonly knowledge_types: readonly KnowledgeType[];
  readonly version_context: readonly SearchVersionContext[];
  readonly include_deprecated: boolean;
  readonly include_contradictions: boolean;
  readonly intent: SearchIntent;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface SourceContext {
  readonly containedSourceCode: boolean;
  readonly privateComparisonFragments: readonly string[];
}

export interface PortabilityAttestation {
  readonly privateContextInfluenced: boolean;
  readonly independentOfSourceContext: true;
  readonly organizationSpecificFactsRemoved: true;
  readonly justification: string;
}

export interface PortabilityAttestationArtifact {
  readonly artifactType: 'portability-attestation';
  readonly attestation: PortabilityAttestation;
}

export type ScannableArtifact =
  | KnowledgeEntry
  | EvidenceCard
  | ChallengeReview
  | RetrievalRegressionCase
  | PortabilityAttestationArtifact;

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
  readonly changedEvidenceIds: readonly string[];
  readonly changedReviewIds: readonly string[];
  readonly changedRegressionCaseIds?: readonly string[];
  readonly duplicate: boolean;
}

export interface RepositorySnapshot {
  readonly head: string;
  readonly entries: readonly KnowledgeEntry[];
  readonly evidence: readonly EvidenceCard[];
  readonly reviews: readonly ChallengeReview[];
  readonly regressionCases?: readonly RetrievalRegressionCase[];
}

export interface SearchQuery {
  readonly query: string;
  readonly limit: number;
  readonly statuses: readonly KnowledgeStatus[];
  readonly knowledgeTypes?: readonly KnowledgeType[];
  readonly versionContext?: readonly SearchVersionContext[];
  readonly includeDeprecated?: boolean;
  readonly intent?: SearchIntent;
  readonly tokenBudget?: number;
  readonly asOf?: string;
  readonly includeContradictions?: boolean;
  readonly retrievalMode?: RetrievalMode;
}

export interface SearchHit {
  readonly entryId: string;
  readonly title: string;
  readonly knowledgeType: KnowledgeType;
  readonly snippet: string;
  readonly score: number;
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly verifiedAt: string | null;
  readonly stale: boolean;
  readonly staleReason: string | null;
  readonly versionCompatible: boolean | null;
  readonly versionReason: string | null;
  readonly whyRetrieved: readonly string[];
}

export interface RelationSearchHit extends SearchHit {
  readonly seedEntryId: string;
  readonly relationType: KnowledgeRelation['type'];
  readonly direction: 'outbound' | 'inbound';
  readonly lane: RelationLane;
}

interface ProposalBase {
  readonly id: string;
  readonly digest: string;
  readonly baseHead: string;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly riskLevel: RiskLevel;
  readonly containedSourceCode: boolean;
  readonly portabilityAttestation?: PortabilityAttestation;
  readonly expiresAt: string;
}

export interface SingleEntryProposal extends ProposalBase {
  readonly kind: 'single-entry';
  readonly entry: KnowledgeEntry;
  readonly evidenceCards: readonly EvidenceCard[];
  readonly challengeReview?: ChallengeReview;
  readonly regressionCases: readonly RetrievalRegressionCase[];
  readonly operation: 'capture' | 'challenge' | 'maintain';
}

export interface StructuralProposal extends ProposalBase {
  readonly kind: 'structural-batch';
  readonly entries: readonly KnowledgeEntry[];
  readonly evidenceCards: readonly EvidenceCard[];
  readonly challengeReviews: readonly ChallengeReview[];
  readonly regressionCases: readonly RetrievalRegressionCase[];
  readonly structuralChange: {
    readonly kind: 'merge' | 'split' | 'reclassify' | 'deprecate';
    readonly sourceEntryIds: readonly string[];
    readonly targetEntryIds: readonly string[];
    readonly targetKnowledgeType?: KnowledgeType | null;
  };
  readonly planDigest: string;
  readonly operation: 'maintain';
}

export type Proposal = SingleEntryProposal | StructuralProposal;

export interface RepositoryMutationBatch {
  readonly entries: readonly KnowledgeEntry[];
  readonly evidenceCards: readonly EvidenceCard[];
  readonly challengeReviews: readonly ChallengeReview[];
  readonly regressionCases?: readonly RetrievalRegressionCase[];
}
