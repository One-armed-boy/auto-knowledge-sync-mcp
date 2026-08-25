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
import type { RepairRevisionAncestry } from '../domain/repair-impact.js';
import type { SearchIndexChange } from './search-index.js';

export interface KnowledgeRepository {
  readonly adapterName: string;
  snapshot(): Promise<RepositorySnapshot>;
  get(entryId: string): Promise<KnowledgeEntry | undefined>;
  diagnostics(): Promise<Record<string, unknown>>;
  preflightBatch(expectedHead: string, batch: RepositoryMutationBatch): Promise<void>;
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

export interface HistoricalKnowledgeRepository extends KnowledgeRepository {
  snapshotAt(head: string): Promise<RepositorySnapshot>;
  parentHeads(head: string): Promise<readonly string[]>;
  ancestry(
    ancestorHead: string,
    descendantHead: string,
    maximumCommits: number,
  ): Promise<RepairRevisionAncestry>;
}
