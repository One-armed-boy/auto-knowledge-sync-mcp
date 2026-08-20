import type {
  KnowledgeEntry,
  SearchHit,
  SearchQuery,
} from '../domain/types.js';

export interface SearchIndexState {
  readonly head: string;
  readonly documents: number;
  readonly fresh: boolean;
}

export interface SearchIndexChange {
  readonly entryId: string;
  readonly entry: KnowledgeEntry | null;
}

export interface IncrementalSearchIndex extends SearchIndex {
  syncIncremental(
    head: string,
    entries: readonly KnowledgeEntry[],
    changedPaths: readonly string[],
    changes: readonly SearchIndexChange[],
  ): Promise<void>;
}

export interface SearchIndex {
  sync(head: string, entries: readonly KnowledgeEntry[]): Promise<void>;
  search(query: SearchQuery): Promise<readonly SearchHit[]>;
  state(): SearchIndexState;
}
