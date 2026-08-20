import type {
  ChallengeReview,
  CommitMetadata,
  CommitResult,
  EvidenceCard,
  KnowledgeEntry,
  RepositorySnapshot,
} from '../domain/types.js';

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
  ): Promise<CommitResult>;
}
