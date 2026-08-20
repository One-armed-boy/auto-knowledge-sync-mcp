import type {
  CommitMetadata,
  CommitResult,
  KnowledgeEntry,
  RepositorySnapshot,
} from '../domain/types.js';

export interface KnowledgeRepository {
  snapshot(): Promise<RepositorySnapshot>;
  get(entryId: string): Promise<KnowledgeEntry | undefined>;
  commitUpsert(
    expectedHead: string,
    entry: KnowledgeEntry,
    metadata: CommitMetadata,
  ): Promise<CommitResult>;
}

