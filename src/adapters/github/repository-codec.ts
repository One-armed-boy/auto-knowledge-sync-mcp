import { parse, stringify } from 'yaml';

import { AppError } from '../../domain/errors.js';
import type {
  ChallengeReview,
  EvidenceCard,
  KnowledgeEntry,
  KnowledgeType,
  RetrievalRegressionCase,
} from '../../domain/types.js';
import {
  challengeReviewSchema,
  evidenceCardSchema,
  knowledgeEntrySchema,
  retrievalRegressionCaseSchema,
} from '../../mcp/schemas.js';

const TYPE_DIRECTORIES: Readonly<Record<KnowledgeType, string>> = {
  concept: 'concepts',
  mechanism: 'mechanisms',
  pattern: 'patterns',
  'failure-mode': 'failure-modes',
  'decision-guide': 'decision-guides',
};

export function knowledgePath(entry: KnowledgeEntry): string {
  const slug = slugify(entry.frontmatter.title);
  return `knowledge/${TYPE_DIRECTORIES[entry.frontmatter.knowledge_type]}/${slug}--${entry.frontmatter.id}.md`;
}

export function evidencePath(card: EvidenceCard): string {
  const directory =
    card.frontmatter.evidence_type === 'public-source'
      ? 'public-sources'
      : 'reproducible-experiments';
  return `evidence/${directory}/${slugify(card.frontmatter.title)}--${card.frontmatter.id}.md`;
}

export function challengeReviewPath(review: ChallengeReview): string {
  const year = String(new Date(review.frontmatter.created_at).getUTCFullYear());
  return `reviews/challenges/${year}/${slugify(review.frontmatter.title)}--${review.frontmatter.id}.md`;
}

export function retrievalRegressionCasePath(testCase: RetrievalRegressionCase): string {
  return `evals/regression-cases/${testCase.id}.json`;
}

export function serializeKnowledgeEntry(entry: KnowledgeEntry): string {
  const frontmatter = stringify(entry.frontmatter, {
    lineWidth: 0,
    sortMapEntries: true,
  }).trimEnd();
  const body = entry.markdownBody.trim();
  const titledBody = /^#\s+/u.test(body) ? body : `# ${entry.frontmatter.title}\n\n${body}`;
  return `---\n${frontmatter}\n---\n\n${titledBody}\n`;
}

export function parseKnowledgeEntry(source: string, path: string): KnowledgeEntry {
  const match = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/u.exec(source);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw invalidEntry(path, 'frontmatter-boundary');
  }
  try {
    const frontmatter = parse(match[1]) as unknown;
    const parsed = knowledgeEntrySchema.parse({
      frontmatter,
      markdown_body: match[2].trimEnd(),
    });
    return { frontmatter: parsed.frontmatter, markdownBody: parsed.markdown_body };
  } catch {
    throw invalidEntry(path, 'schema-validation');
  }
}

export function serializeEvidenceCard(card: EvidenceCard): string {
  return serializeDocument(card.frontmatter, card.markdownBody, card.frontmatter.title);
}

export function parseEvidenceCard(source: string, path: string): EvidenceCard {
  const parts = parseDocument(source, path, 'evidence');
  try {
    const parsed = evidenceCardSchema.parse({
      frontmatter: parse(parts.frontmatter) as unknown,
      markdown_body: parts.body,
    });
    return { frontmatter: parsed.frontmatter, markdownBody: parsed.markdown_body };
  } catch {
    throw invalidEntry(path, 'evidence-schema-validation');
  }
}

export function serializeChallengeReview(review: ChallengeReview): string {
  return serializeDocument(review.frontmatter, review.markdownBody, review.frontmatter.title);
}

export function parseChallengeReview(source: string, path: string): ChallengeReview {
  const parts = parseDocument(source, path, 'challenge-review');
  try {
    const parsed = challengeReviewSchema.parse({
      frontmatter: parse(parts.frontmatter) as unknown,
      markdown_body: parts.body,
    });
    return { frontmatter: parsed.frontmatter, markdownBody: parsed.markdown_body };
  } catch {
    throw invalidEntry(path, 'challenge-review-schema-validation');
  }
}

export function serializeRetrievalRegressionCase(testCase: RetrievalRegressionCase): string {
  return `${JSON.stringify(
    {
      schema_version: testCase.schema_version,
      id: testCase.id,
      title: testCase.title,
      query: testCase.query,
      target_entry_ids: testCase.target_entry_ids,
      expected_entry_ids: testCase.expected_entry_ids,
      forbidden_entry_ids: testCase.forbidden_entry_ids,
      statuses: testCase.statuses,
      knowledge_types: testCase.knowledge_types,
      version_context: testCase.version_context,
      include_deprecated: testCase.include_deprecated,
      include_contradictions: testCase.include_contradictions,
      intent: testCase.intent,
      created_at: testCase.created_at,
      updated_at: testCase.updated_at,
    },
    null,
    2,
  )}\n`;
}

export function parseRetrievalRegressionCase(
  source: string,
  path: string,
): RetrievalRegressionCase {
  try {
    return retrievalRegressionCaseSchema.parse(JSON.parse(source));
  } catch {
    throw invalidEntry(path, 'retrieval-regression-schema-validation');
  }
}

export function renderIndex(
  entries: readonly KnowledgeEntry[],
  existingPathsById: ReadonlyMap<string, string> = new Map(),
): string {
  const sorted = [...entries].sort(compareIndexEntries);
  const lines = [
    '# Knowledge Index',
    '',
    'This file is derived deterministically from canonical knowledge frontmatter.',
    '',
  ];
  for (const entry of sorted) {
    const path = existingPathsById.get(entry.frontmatter.id) ?? knowledgePath(entry);
    lines.push(
      `- [${entry.frontmatter.title}](${path}) — ${entry.frontmatter.knowledge_type}, ${entry.frontmatter.status}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function compareIndexEntries(left: KnowledgeEntry, right: KnowledgeEntry): number {
  const leftTitleKey = left.frontmatter.title.normalize('NFKC').toLowerCase();
  const rightTitleKey = right.frontmatter.title.normalize('NFKC').toLowerCase();
  const titleKeyComparison = compareCodePoints(leftTitleKey, rightTitleKey);
  if (titleKeyComparison !== 0) return titleKeyComparison;

  const titleComparison = compareCodePoints(left.frontmatter.title, right.frontmatter.title);
  if (titleComparison !== 0) return titleComparison;

  const typeComparison = compareCodePoints(
    left.frontmatter.knowledge_type,
    right.frontmatter.knowledge_type,
  );
  if (typeComparison !== 0) return typeComparison;

  const statusComparison = compareCodePoints(left.frontmatter.status, right.frontmatter.status);
  if (statusComparison !== 0) return statusComparison;

  // The immutable ID is the final tie-breaker even when normalized titles and
  // metadata are identical.
  return compareCodePoints(left.frontmatter.id, right.frontmatter.id);
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function slugify(value: string): string {
  const normalized = value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  const slug = truncateUtf8(normalized, 180).replace(/-+$/u, '');
  return slug.length === 0 ? 'knowledge-entry' : slug;
}

function truncateUtf8(value: string, maximumBytes: number): string {
  let result = '';
  let bytes = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (bytes + characterBytes > maximumBytes) break;
    result += character;
    bytes += characterBytes;
  }
  return result;
}

function serializeDocument(frontmatterValue: unknown, bodyValue: string, title: string): string {
  const frontmatter = stringify(frontmatterValue, {
    lineWidth: 0,
    sortMapEntries: true,
  }).trimEnd();
  const body = bodyValue.trim();
  const titledBody = /^#\s+/u.test(body) ? body : `# ${title}\n\n${body}`;
  return `---\n${frontmatter}\n---\n\n${titledBody}\n`;
}

function parseDocument(
  source: string,
  path: string,
  category: string,
): { readonly frontmatter: string; readonly body: string } {
  const match = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/u.exec(source);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw invalidEntry(path, `${category}-frontmatter-boundary`);
  }
  return { frontmatter: match[1], body: match[2].trimEnd() };
}

function invalidEntry(path: string, category: string): AppError {
  return new AppError(
    'GITHUB_RESPONSE_INVALID',
    'A canonical knowledge file is invalid.',
    false,
    'Repair the repository document before allowing further writes.',
    [{ category, path }],
  );
}
