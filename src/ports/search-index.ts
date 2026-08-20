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

export interface SearchIndex {
  sync(head: string, entries: readonly KnowledgeEntry[]): Promise<void>;
  search(query: SearchQuery): Promise<readonly SearchHit[]>;
  state(): SearchIndexState;
}

