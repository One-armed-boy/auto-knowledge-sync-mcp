import type {
  ChallengeReview,
  CommitMetadata,
  CommitResult,
  EvidenceCard,
  KnowledgeEntry,
  RepositoryMutationBatch,
  RepositorySnapshot,
  RetrievalRegressionCase,
} from '../domain/types.js';
import type { SearchIndexChange } from './search-index.js';

export interface KnowledgeRepository {
  readonly adapterName: string;
  snapshot(): Promise<RepositorySnapshot>;
  get(entryId: string): Promise<KnowledgeEntry | undefined>;
  diagnostics(): Promise<Record<string, unknown>>;
  commitUpsert(
    expectedHead: string,
    entry: KnowledgeEntry,
    metadata: CommitMetadata,
    evidenceCards?: readonly EvidenceCard[],
    challengeReview?: ChallengeReview,
    regressionCases?: readonly RetrievalRegressionCase[],
  ): Promise<CommitResult>;
  commitBatch(
    expectedHead: string,
    batch: RepositoryMutationBatch,
    metadata: CommitMetadata,
  ): Promise<CommitResult>;
}

export interface IndexSnapshot {
  readonly snapshot: RepositorySnapshot;
  readonly changedPaths: readonly string[];
  readonly changes: readonly SearchIndexChange[];
  readonly requiresFullSync: boolean;
}

export interface IncrementalKnowledgeRepository extends KnowledgeRepository {
  currentHead(): Promise<string | undefined>;
  snapshotForIndex(previousHead: string): Promise<IndexSnapshot>;
}
