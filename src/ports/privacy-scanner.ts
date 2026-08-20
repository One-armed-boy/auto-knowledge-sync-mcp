import type {
  KnowledgeEntry,
  SecurityFinding,
  SourceContext,
} from '../domain/types.js';

export interface PrivacyScanner {
  scan(entry: KnowledgeEntry, sourceContext: SourceContext): Promise<readonly SecurityFinding[]>;
}

