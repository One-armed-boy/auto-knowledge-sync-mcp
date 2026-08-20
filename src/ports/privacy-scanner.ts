import type {
  ScannableArtifact,
  SecurityFinding,
  SourceContext,
} from '../domain/types.js';

export interface PrivacyScanner {
  scan(artifact: ScannableArtifact, sourceContext: SourceContext): Promise<readonly SecurityFinding[]>;
}
