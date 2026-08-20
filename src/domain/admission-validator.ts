import { AppError } from './errors.js';
import type {
  KnowledgeEntry,
  KnowledgeRelation,
  KnowledgeStatus,
  RepositorySnapshot,
} from './types.js';

export const REQUIRED_HEADINGS = [
  'Summary',
  'Problem',
  'Definition',
  'How it works',
  'Technical significance',
  'When to use it',
  'When not to use it',
  'Trade-offs and alternatives',
  'Independent example',
  'Failure modes and misconceptions',
  'Verification and evidence',
  'Related knowledge',
  'Revision notes',
] as const;

export type AdmissionOperation = 'capture' | 'challenge' | 'maintain' | 'repository';

export interface AdmissionContext {
  readonly snapshot: RepositorySnapshot;
  readonly existing: KnowledgeEntry | undefined;
  readonly operation: AdmissionOperation;
}

const TERMINAL_TRANSITIONS: Readonly<Record<KnowledgeStatus, readonly KnowledgeStatus[]>> = {
  provisional: ['provisional', 'verified', 'disputed', 'deprecated', 'superseded'],
  verified: ['verified', 'disputed', 'deprecated', 'superseded'],
  disputed: ['disputed', 'verified', 'deprecated', 'superseded'],
  deprecated: ['deprecated'],
  superseded: ['superseded'],
};

const ACYCLIC_RELATIONS = new Set<KnowledgeRelation['type']>([
  'depends-on',
  'part-of',
  'supersedes',
]);

export class AdmissionValidator {
  public validate(entry: KnowledgeEntry, context: AdmissionContext): void {
    const findings = collectFindings(entry, context);
    if (findings.length === 0) return;
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'The candidate does not satisfy the knowledge admission contract.',
      false,
      'Correct every reported structural or repository invariant and submit the complete entry again.',
      findings,
    );
  }

  public validateSnapshot(snapshot: RepositorySnapshot): void {
    const findings = snapshot.entries.flatMap((entry) =>
      collectFindings(entry, {
        snapshot,
        existing: entry,
        operation: 'repository',
      }).map((finding) => ({
        category: finding.category,
        path: `${entry.frontmatter.id}:${finding.path ?? 'entry'}`,
      })),
    );
    if (findings.length === 0) return;
    throw new AppError(
      'GITHUB_RESPONSE_INVALID',
      'The repository snapshot does not satisfy the admission contract.',
      false,
      'Repair or revert the invalid canonical document before continuing.',
      findings,
    );
  }
}

interface Finding {
  readonly category: string;
  readonly path?: string;
}

function collectFindings(entry: KnowledgeEntry, context: AdmissionContext): Finding[] {
  return [
    ...validateDocument(entry),
    ...validateFrontmatter(entry, context),
    ...validateRepositoryGraph(entry, context.snapshot),
  ];
}

function validateDocument(entry: KnowledgeEntry): Finding[] {
  const findings: Finding[] = [];
  if (entry.markdownBody.includes('\0') || entry.markdownBody.includes('\r')) {
    findings.push({ category: 'non-canonical-text', path: 'markdown_body' });
  }
  if (entry.markdownBody.length > 200_000) {
    findings.push({ category: 'body-too-large', path: 'markdown_body' });
  }

  const titles = [...entry.markdownBody.matchAll(/^# ([^\n]+)\s*$/gmu)];
  if (titles.length !== 1 || titles[0]?.[1]?.trim() !== entry.frontmatter.title) {
    findings.push({ category: 'title-heading-mismatch', path: 'markdown_body' });
  }

  const sections = parseSections(entry.markdownBody);
  for (const [index, heading] of REQUIRED_HEADINGS.entries()) {
    const matches = sections.get(heading) ?? [];
    if (matches.length === 0) {
      findings.push({ category: 'missing-section', path: heading });
      continue;
    }
    if (matches.length > 1) {
      findings.push({ category: 'duplicate-section', path: heading });
    }
    if ((matches[0]?.content.length ?? 0) < 20) {
      findings.push({ category: 'insufficient-section-content', path: heading });
    }
    if (matches[0]?.position !== index) {
      findings.push({ category: 'section-order', path: heading });
    }
  }

  const summary = sections.get('Summary')?.[0]?.content ?? '';
  const sentenceCount = summary.split(/(?<=[.!?])\s+/u).filter((value) => value.length > 0).length;
  if (sentenceCount < 3 || sentenceCount > 6) {
    findings.push({ category: 'summary-sentence-count', path: 'Summary' });
  }

  const verification = sections.get('Verification and evidence')?.[0]?.content ?? '';
  for (const evidenceId of entry.frontmatter.evidence_ids) {
    if (!verification.includes(evidenceId)) {
      findings.push({ category: 'unmapped-evidence', path: 'Verification and evidence' });
    }
  }

  if (/<\/?(?:script|iframe|object|embed|form|svg)\b/iu.test(entry.markdownBody)) {
    findings.push({ category: 'executable-markup', path: 'markdown_body' });
  }
  if (/!\[[^\]]*\]\((?:https?:)?\/\//iu.test(entry.markdownBody)) {
    findings.push({ category: 'remote-image', path: 'markdown_body' });
  }
  return findings;
}

function validateFrontmatter(entry: KnowledgeEntry, context: AdmissionContext): Finding[] {
  const frontmatter = entry.frontmatter;
  const findings: Finding[] = [];
  const created = Date.parse(frontmatter.created_at);
  const updated = Date.parse(frontmatter.updated_at);
  const verified = frontmatter.verified_at === null ? undefined : Date.parse(frontmatter.verified_at);
  if (!Number.isFinite(created) || !Number.isFinite(updated) || updated < created) {
    findings.push({ category: 'invalid-timestamp-order', path: 'updated_at' });
  }
  if (verified !== undefined && (!Number.isFinite(verified) || verified > updated)) {
    findings.push({ category: 'invalid-verification-time', path: 'verified_at' });
  }
  if (frontmatter.status === 'verified' && frontmatter.verified_at === null) {
    findings.push({ category: 'verified-at-required', path: 'verified_at' });
  }
  if (frontmatter.status === 'provisional' && frontmatter.verified_at !== null) {
    findings.push({ category: 'provisional-cannot-be-verified', path: 'verified_at' });
  }
  if (frontmatter.status === 'superseded' && frontmatter.superseded_by.length === 0) {
    findings.push({ category: 'successor-required', path: 'superseded_by' });
  }
  if (
    frontmatter.status === 'disputed' &&
    context.operation !== 'challenge' &&
    context.existing?.frontmatter.status !== 'disputed'
  ) {
    findings.push({ category: 'challenge-required', path: 'status' });
  }
  if (frontmatter.evidence_ids.length === 0) {
    findings.push({ category: 'evidence-required', path: 'evidence_ids' });
  }

  for (const [path, values] of [
    ['aliases', frontmatter.aliases],
    ['tags', frontmatter.tags],
    ['evidence_ids', frontmatter.evidence_ids],
    ['supersedes', frontmatter.supersedes],
    ['superseded_by', frontmatter.superseded_by],
  ] as const) {
    if (new Set(values).size !== values.length) {
      findings.push({ category: 'duplicate-frontmatter-value', path });
    }
  }
  const relationKeys = frontmatter.relations.map(
    (relation) => `${relation.type}:${relation.target_id}`,
  );
  if (new Set(relationKeys).size !== relationKeys.length) {
    findings.push({ category: 'duplicate-relation', path: 'relations' });
  }
  if (
    [...frontmatter.relations.map((relation) => relation.target_id),
      ...frontmatter.supersedes,
      ...frontmatter.superseded_by].includes(frontmatter.id)
  ) {
    findings.push({ category: 'self-reference', path: 'relations' });
  }

  const existing = context.existing;
  if (existing !== undefined) {
    if (frontmatter.created_at !== existing.frontmatter.created_at) {
      findings.push({ category: 'created-at-immutable', path: 'created_at' });
    }
    if (Date.parse(frontmatter.updated_at) < Date.parse(existing.frontmatter.updated_at)) {
      findings.push({ category: 'updated-at-regression', path: 'updated_at' });
    }
    if (!TERMINAL_TRANSITIONS[existing.frontmatter.status].includes(frontmatter.status)) {
      findings.push({ category: 'prohibited-status-transition', path: 'status' });
    }
  }
  return findings;
}

function validateRepositoryGraph(entry: KnowledgeEntry, snapshot: RepositorySnapshot): Finding[] {
  const entries = [
    ...snapshot.entries.filter((candidate) => candidate.frontmatter.id !== entry.frontmatter.id),
    entry,
  ];
  const ids = new Set(entries.map((candidate) => candidate.frontmatter.id));
  const findings: Finding[] = [];
  for (const relation of entry.frontmatter.relations) {
    if (!ids.has(relation.target_id)) {
      findings.push({ category: 'broken-relation', path: relation.target_id });
    }
  }
  for (const target of [...entry.frontmatter.supersedes, ...entry.frontmatter.superseded_by]) {
    if (!ids.has(target)) findings.push({ category: 'broken-relation', path: target });
  }

  for (const relationType of ACYCLIC_RELATIONS) {
    const graph = new Map<string, string[]>();
    for (const candidate of entries) {
      const targets = candidate.frontmatter.relations
        .filter((relation) => relation.type === relationType)
        .map((relation) => relation.target_id);
      if (relationType === 'supersedes') targets.push(...candidate.frontmatter.supersedes);
      graph.set(candidate.frontmatter.id, targets.filter((target) => ids.has(target)));
    }
    if (hasCycle(graph)) {
      findings.push({ category: 'relation-cycle', path: relationType });
    }
  }
  return findings;
}

function parseSections(markdown: string): ReadonlyMap<string, { content: string; position: number }[]> {
  const matches = [...markdown.matchAll(/^## ([^\n]+)\s*$/gmu)];
  const sections = new Map<string, { content: string; position: number }[]>();
  for (const [position, match] of matches.entries()) {
    const heading = match[1]?.trim();
    if (heading === undefined) continue;
    const contentStart = match.index + match[0].length;
    const contentEnd = matches[position + 1]?.index ?? markdown.length;
    const occurrence = { content: markdown.slice(contentStart, contentEnd).trim(), position };
    sections.set(heading, [...(sections.get(heading) ?? []), occurrence]);
  }
  return sections;
}

function hasCycle(graph: ReadonlyMap<string, readonly string[]>): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): boolean => {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const target of graph.get(node) ?? []) {
      if (visit(target)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  };
  return [...graph.keys()].some((node) => visit(node));
}
