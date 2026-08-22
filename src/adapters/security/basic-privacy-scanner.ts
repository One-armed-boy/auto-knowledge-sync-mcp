import type {
  ChallengeReview,
  EvidenceCard,
  PortabilityAttestationArtifact,
  RetrievalRegressionCase,
  ScannableArtifact,
  SecurityFinding,
  SourceContext,
} from '../../domain/types.js';
import type { PrivacyScanner } from '../../ports/privacy-scanner.js';

interface Detector {
  readonly category: string;
  readonly pattern: RegExp;
}

export interface BuiltInSensitiveSpan {
  readonly start: number;
  readonly end: number;
  readonly category: string;
}

export interface CustomDenyPattern {
  readonly id: string;
  readonly pattern: RegExp;
}

export interface PrivacyScannerOptions {
  readonly exactTokens?: readonly string[];
  readonly patterns?: readonly CustomDenyPattern[];
}

const BLOCKED_PATTERNS: readonly Detector[] = [
  { category: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/u },
  { category: 'github-token', pattern: /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}\b/u },
  { category: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u },
  { category: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u },
  { category: 'stripe-secret', pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/u },
  { category: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/u },
  { category: 'npm-token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/u },
  { category: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/u },
  {
    category: 'credential-assignment',
    pattern: /\b(?:api[_-]?key|client[_-]?secret|password|passwd|token)\s*[:=]\s*["'][^"'\n]{8,}["']/iu,
  },
  { category: 'credential-url', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:[^\s/@]+@/iu },
  { category: 'email-address', pattern: /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/u },
  { category: 'phone-number', pattern: /(?:^|\s)\+?\d[\d ().-]{8,}\d(?:$|\s)/u },
  { category: 'ip-address', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/u },
  { category: 'url-or-domain', pattern: /\b(?:https?:\/\/|[a-z0-9-]+\.(?:internal|corp|local)\b)/iu },
  { category: 'user-filesystem-path', pattern: /(?:\/(?:home|Users)\/[^\s/]+\/|[A-Za-z]:\\Users\\[^\s\\]+\\)/u },
  { category: 'repository-reference', pattern: /\b(?:git@github\.com:|github\.com\/)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/iu },
  { category: 'ticket-identifier', pattern: /\b[A-Z][A-Z0-9]{1,9}-\d{2,}\b/u },
  {
    category: 'cloud-resource-identifier',
    pattern: /\barn:(?:aws|aws-us-gov|aws-cn):[a-z0-9-]+:[a-z0-9-]*:\d{12}:[^\s]+/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern: /\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[^/\s]+/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern:
      /\b(?:ami|acl|eipalloc|eni|igw|i|nat|pcx|rtb|sg|snap|subnet|vol|vpc|vpce)-[0-9a-f]{8}(?:[0-9a-f]{9})?\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern:
      /\b[a-z0-9][a-z0-9.-]{1,252}\.(?:cache|docdb|es|kafka|memorydb|rds|redshift)\.amazonaws\.com(?:\.cn)?\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern:
      /\b(?:ec2|ip)-[a-z0-9-]+\.(?:[a-z0-9-]+\.)?compute(?:-\d+)?\.(?:amazonaws\.com(?:\.cn)?|internal)\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern:
      /\b[a-z0-9][a-z0-9-]{1,62}(?:\.privatelink)?\.(?:azurecr\.io|azurewebsites\.net|blob\.core\.windows\.net|database\.windows\.net|documents\.azure\.com|file\.core\.windows\.net|mysql\.database\.azure\.com|postgres\.database\.azure\.com|queue\.core\.windows\.net|redis\.cache\.windows\.net|table\.core\.windows\.net|vault\.azure\.net)\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern:
      /\bprojects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/(?:locations|regions|zones)\/[a-z0-9-]+\/(?:buckets|clusters|databases|instances|networks|subnetworks|subscriptions|topics)\/[a-z0-9][a-z0-9._-]*\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern:
      /\b[a-z][a-z0-9-]{4,28}[a-z0-9]:[a-z]+(?:-[a-z]+)+\d:[a-z][a-z0-9-]{0,96}[a-z0-9]\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern: /\bnrn:(?:FIN|GOV|PUB):[A-Z0-9_-]+:[^:\s]*:[^:\s]*:[A-Z0-9_./-]+\b/iu,
  },
  {
    category: 'cloud-resource-identifier',
    pattern: /\bocid1\.[a-z0-9_-]+\.[a-z0-9_-]*\.[a-z0-9_-]*\.[a-z0-9._-]{16,}\b/iu,
  },
  {
    category: 'contextual-sensitive-identifier',
    pattern:
      /(?:\b(?:employee name|customer organization|internal project|service name)\b|(?:담당자|고객사|내부\s*프로젝트|서비스명)|(?:担当者|顧客組織|社内プロジェクト|サービス名))\s*[:=]\s*[\p{L}\p{N}][\p{L}\p{N} ._'’-]{1,79}/iu,
  },
  {
    category: 'split-secret',
    pattern: /github[\s"'`+._-]{0,12}pat[\s"'`+._-]{0,12}[A-Za-z0-9_]{12,}/iu,
  },
  { category: 'unicode-control', pattern: /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u },
];

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'else',
  'export', 'false', 'finally', 'for', 'from', 'function', 'if', 'import', 'in', 'interface',
  'let', 'new', 'null', 'of', 'return', 'switch', 'throw', 'true', 'try', 'type', 'var',
  'while', 'yield',
]);

export class BasicPrivacyScanner implements PrivacyScanner {
  public constructor(private readonly options: PrivacyScannerOptions = {}) {}

  public scan(
    artifact: ScannableArtifact,
    sourceContext: SourceContext,
  ): Promise<readonly SecurityFinding[]> {
    const candidateText = collectScannableText(artifact).join('\n');
    const publicSourceUrl =
      isEvidenceCard(artifact) && artifact.frontmatter.evidence_type === 'public-source'
        ? artifact.frontmatter.canonical_url
        : undefined;
    const findings: SecurityFinding[] = [];

    for (const detector of BLOCKED_PATTERNS) {
      if (detector.pattern.test(candidateText)) {
        findings.push({ code: 'blocked-pattern', category: detector.category });
      }
    }
    if (publicSourceUrl !== undefined) {
      for (const detector of BLOCKED_PATTERNS) {
        if (detector.category !== 'url-or-domain' && detector.pattern.test(publicSourceUrl)) {
          findings.push({ code: 'blocked-pattern', category: detector.category });
        }
      }
    }
    const customCandidateText =
      publicSourceUrl === undefined ? candidateText : `${candidateText}\n${publicSourceUrl}`;
    for (const token of this.options.exactTokens ?? []) {
      if (token.length > 0 && customCandidateText.includes(token)) {
        findings.push({ code: 'blocked-pattern', category: 'custom-exact-token' });
      }
    }
    for (const custom of this.options.patterns ?? []) {
      custom.pattern.lastIndex = 0;
      if (custom.pattern.test(customCandidateText)) {
        findings.push({ code: 'blocked-pattern', category: `custom-rule:${safeRuleId(custom.id)}` });
      }
    }

    const knownIds = isPortabilityAttestationArtifact(artifact)
      ? new Set<string>()
      : isRetrievalRegressionCase(artifact)
      ? new Set([
          artifact.id,
          ...artifact.target_entry_ids,
          ...artifact.expected_entry_ids,
          ...artifact.forbidden_entry_ids,
        ])
      : new Set([
          artifact.frontmatter.id,
          ...('evidence_ids' in artifact.frontmatter ? artifact.frontmatter.evidence_ids : []),
          ...('supersedes' in artifact.frontmatter ? artifact.frontmatter.supersedes : []),
          ...('superseded_by' in artifact.frontmatter ? artifact.frontmatter.superseded_by : []),
          ...('relations' in artifact.frontmatter
            ? artifact.frontmatter.relations.map((relation) => relation.target_id)
            : []),
        ]);
    if (containsHighEntropyToken(candidateText, knownIds)) {
      findings.push({ code: 'blocked-pattern', category: 'high-entropy-token' });
    }

    const candidateCode =
      isPortabilityAttestationArtifact(artifact) || isRetrievalRegressionCase(artifact)
      ? []
      : extractCodeBlocks(artifact.markdownBody);
    if (sourceContext.containedSourceCode && candidateCode.length > 0) {
      if (sourceContext.privateComparisonFragments.length === 0) {
        findings.push({
          code: 'source-comparison-required',
          category: 'source-code-independence',
        });
      } else {
        const comparison = classifySourceCodeIndependence(
          candidateCode,
          sourceContext.privateComparisonFragments,
        );
        if (comparison === 'insufficient') {
          findings.push({
            code: 'source-comparison-required',
            category: 'source-comparison-insufficient',
          });
        } else if (comparison === 'clone') {
          findings.push({ code: 'blocked-pattern', category: 'source-code-clone' });
        }
      }
    }

    return Promise.resolve(deduplicateFindings(findings));
  }
}

function collectScannableText(artifact: ScannableArtifact): string[] {
  if (isPortabilityAttestationArtifact(artifact)) {
    return [artifact.attestation.justification];
  }
  if (isRetrievalRegressionCase(artifact)) {
    return [
      artifact.title,
      artifact.query,
      ...artifact.target_entry_ids,
      ...artifact.expected_entry_ids,
      ...artifact.forbidden_entry_ids,
      ...artifact.version_context.flatMap((scope) => [scope.system, scope.version]),
    ];
  }
  if (isEvidenceCard(artifact)) {
    return [
      artifact.frontmatter.title,
      ...artifact.frontmatter.supports_claims,
      ...artifact.frontmatter.version_scope.flatMap((scope) => [scope.system, scope.constraint]),
      ...(artifact.frontmatter.evidence_type === 'public-source'
        ? [artifact.frontmatter.publisher, ...artifact.frontmatter.authors]
        : artifact.frontmatter.environment.flatMap((scope) => [scope.system, scope.constraint])),
      artifact.markdownBody,
    ];
  }
  if (isChallengeReview(artifact)) {
    return [
      artifact.frontmatter.title,
      ...artifact.frontmatter.affected_sections,
      artifact.frontmatter.resolution,
      artifact.markdownBody,
    ];
  }
  return [
    artifact.frontmatter.title,
    ...artifact.frontmatter.aliases,
    ...artifact.frontmatter.tags,
    ...artifact.frontmatter.version_scope.flatMap((scope) => [scope.system, scope.constraint]),
    artifact.markdownBody,
  ];
}

function isPortabilityAttestationArtifact(
  artifact: ScannableArtifact,
): artifact is PortabilityAttestationArtifact {
  return 'artifactType' in artifact;
}

function isEvidenceCard(artifact: ScannableArtifact): artifact is EvidenceCard {
  return 'frontmatter' in artifact && 'evidence_type' in artifact.frontmatter;
}

function isChallengeReview(artifact: ScannableArtifact): artifact is ChallengeReview {
  return 'frontmatter' in artifact && 'review_type' in artifact.frontmatter;
}

function isRetrievalRegressionCase(
  artifact: ScannableArtifact,
): artifact is RetrievalRegressionCase {
  return 'query' in artifact && 'target_entry_ids' in artifact;
}

export function detectBuiltInSensitiveSpans(text: string): readonly BuiltInSensitiveSpan[] {
  const spans: BuiltInSensitiveSpan[] = [];
  for (const detector of BLOCKED_PATTERNS) {
    const flags = detector.pattern.flags.includes('g')
      ? detector.pattern.flags
      : `${detector.pattern.flags}g`;
    const pattern = new RegExp(detector.pattern.source, flags);
    for (const match of text.matchAll(pattern)) {
      if (match[0].length === 0) continue;
      const leadingWhitespace = /^\s*/u.exec(match[0])?.[0].length ?? 0;
      const trailingWhitespace = /\s*$/u.exec(match[0])?.[0].length ?? 0;
      spans.push({
        start: match.index + leadingWhitespace,
        end: match.index + match[0].length - trailingWhitespace,
        category: detector.category,
      });
    }
  }
  for (const candidate of highEntropyTokenMatches(text, new Set())) {
    spans.push({ start: candidate.start, end: candidate.end, category: 'high-entropy-token' });
  }
  const seen = new Set<string>();
  return spans.filter((span) => {
    const key = `${String(span.start)}:${String(span.end)}:${span.category}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function containsHighEntropyToken(text: string, knownIds: ReadonlySet<string>): boolean {
  return highEntropyTokenMatches(text, knownIds).length > 0;
}

function highEntropyTokenMatches(
  text: string,
  knownIds: ReadonlySet<string>,
): readonly { readonly start: number; readonly end: number }[] {
  const candidates = text.match(/[A-Za-z0-9+/_=-]{24,160}/gu) ?? [];
  const matches: { start: number; end: number }[] = [];
  let searchStart = 0;
  for (const candidate of candidates) {
    const start = text.indexOf(candidate, searchStart);
    searchStart = start + candidate.length;
    if (knownIds.has(candidate) || /^[0-9a-f-]{36}$/u.test(candidate)) continue;
    if (!/[A-Za-z]/u.test(candidate) || !/\d/u.test(candidate)) continue;
    if (shannonEntropy(candidate) >= 4.2) {
      matches.push({ start, end: start + candidate.length });
    }
  }
  return matches;
}

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

function extractCodeBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/gu)]
    .map((match) => match[1]?.trim() ?? '')
    .filter((value) => value.length > 0);
}

export function classifySourceCodeIndependence(
  candidateBlocks: readonly string[],
  comparisonFragments: readonly string[],
): 'clone' | 'independent' | 'insufficient' {
  const candidateTokenSets = candidateBlocks.map(normalizeCode);
  if (candidateTokenSets.some((tokens) => tokens.length < 10)) return 'insufficient';
  const sourceTokenSets = comparisonFragments.flatMap((fragment) => {
    const sourceBlocks = extractCodeBlocks(fragment);
    return (sourceBlocks.length === 0 ? [fragment] : sourceBlocks)
      .map(normalizeCode)
      .filter((tokens) => tokens.length >= 10);
  });
  if (sourceTokenSets.length === 0) return 'insufficient';

  for (const candidateTokens of candidateTokenSets) {
    for (const sourceTokens of sourceTokenSets) {
        const denominator = Math.min(candidateTokens.length, sourceTokens.length);
        const contiguousRatio = longestCommonRun(candidateTokens, sourceTokens) / denominator;
        const lengthRatio = denominator / Math.max(candidateTokens.length, sourceTokens.length);
        if (
          contiguousRatio >= 0.7 ||
          ngramJaccard(candidateTokens, sourceTokens, 4) >= 0.55 ||
          (lengthRatio >= 0.8 && tokenMultisetDice(candidateTokens, sourceTokens) >= 0.92)
        ) {
          return 'clone';
        }
    }
  }
  return 'independent';
}

function normalizeCode(source: string): string[] {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .replace(/(^|\s)\/\/[^\n]*/gu, '$1 ')
    .replace(/(^|\s)#[^\n]*/gu, '$1 ');
  const rawTokens = withoutComments.match(
    /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b|===|!==|=>|==|!=|<=|>=|&&|\|\||[{}()[\].,:;+*/%<>!=-]/gu,
  ) ?? [];
  return rawTokens.map((token) => {
    if (/^["'`]/u.test(token)) return 'LITERAL';
    if (/^\d/u.test(token)) return 'NUMBER';
    if (/^[A-Za-z_$]/u.test(token)) return CODE_KEYWORDS.has(token) ? token : 'IDENTIFIER';
    return token;
  });
}

function ngramJaccard(left: readonly string[], right: readonly string[], size: number): number {
  const leftNgrams = ngrams(left, size);
  const rightNgrams = ngrams(right, size);
  if (leftNgrams.size === 0 || rightNgrams.size === 0) return 0;
  let intersection = 0;
  for (const value of leftNgrams) if (rightNgrams.has(value)) intersection += 1;
  return intersection / (leftNgrams.size + rightNgrams.size - intersection);
}

function tokenMultisetDice(left: readonly string[], right: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const token of left) counts.set(token, (counts.get(token) ?? 0) + 1);
  let intersection = 0;
  for (const token of right) {
    const remaining = counts.get(token) ?? 0;
    if (remaining > 0) {
      intersection += 1;
      counts.set(token, remaining - 1);
    }
  }
  return (2 * intersection) / (left.length + right.length);
}

function ngrams(tokens: readonly string[], size: number): ReadonlySet<string> {
  const values = new Set<string>();
  for (let index = 0; index <= tokens.length - size; index += 1) {
    values.add(tokens.slice(index, index + size).join('\u0001'));
  }
  return values;
}

function longestCommonRun(left: readonly string[], right: readonly string[]): number {
  let best = 0;
  let previous = new Array<number>(right.length + 1).fill(0);
  for (const leftToken of left) {
    const current = new Array<number>(right.length + 1).fill(0);
    for (const [index, rightToken] of right.entries()) {
      if (leftToken === rightToken) {
        const length = (previous[index] ?? 0) + 1;
        current[index + 1] = length;
        best = Math.max(best, length);
      }
    }
    previous = current;
  }
  return best;
}

function safeRuleId(value: string): string {
  const safe = value.replace(/[^a-z0-9-]/giu, '-').slice(0, 64);
  return safe.length === 0 ? 'unnamed' : safe;
}

function deduplicateFindings(findings: readonly SecurityFinding[]): SecurityFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.code}:${finding.category}:${finding.path ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
