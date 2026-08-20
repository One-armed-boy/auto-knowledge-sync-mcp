import type {
  KnowledgeEntry,
  SecurityFinding,
  SourceContext,
} from '../../domain/types.js';
import type { PrivacyScanner } from '../../ports/privacy-scanner.js';

const BLOCKED_PATTERNS: readonly { category: string; pattern: RegExp }[] = [
  { category: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/u },
  { category: 'github-token', pattern: /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/u },
  { category: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/u },
  { category: 'email-address', pattern: /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/u },
];

export class BasicPrivacyScanner implements PrivacyScanner {
  public scan(
    entry: KnowledgeEntry,
    sourceContext: SourceContext,
  ): Promise<readonly SecurityFinding[]> {
    const candidateText = collectStringValues(entry).join('\n');
    const findings: SecurityFinding[] = [];

    for (const detector of BLOCKED_PATTERNS) {
      if (detector.pattern.test(candidateText)) {
        findings.push({ code: 'blocked-pattern', category: detector.category });
      }
    }

    const containsCodeBlock = entry.markdownBody.includes('```');
    if (
      sourceContext.containedSourceCode &&
      containsCodeBlock &&
      sourceContext.privateComparisonFragments.length === 0
    ) {
      findings.push({
        code: 'source-comparison-required',
        category: 'source-code-independence',
      });
    }

    return Promise.resolve(findings);
  }
}

function collectStringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item) => collectStringValues(item));
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap((item) => collectStringValues(item));
  }
  return [];
}
