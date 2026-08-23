import { AppError } from './errors.js';
import type {
  KnowledgeEntry,
  KnowledgeRelation,
  KnowledgeStatus,
  RepositorySnapshot,
} from './types.js';
import { parseVersionConstraint } from './version-constraint.js';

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

const REQUIRED_EXAMPLE_HEADINGS = [
  'Synthetic scenario',
  'Example',
  'Expected result',
  'How to verify',
] as const;

const EXAMPLE_ORIGIN = 'Origin: independently-authored-synthetic';
const EXAMPLE_KIND_PATTERN = /^Example kind: (runnable-code|illustrative-code|conceptual)$/gmu;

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
      'Correct every reported invariant and submit the complete entry again; use version constraints such as all versions, >=8.0, 8.4.0, 8.x, or 8.4.x, and call prepare_capture when a canonical skeleton is needed.',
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
  const hasExampleContract =
    entry.markdownBody.includes(EXAMPLE_ORIGIN) || /^Example kind:/gmu.test(entry.markdownBody);
  return [
    ...validateDocument(entry, entry.frontmatter.schema_version === 2 || hasExampleContract),
    ...(entry.frontmatter.schema_version === 1 && context.operation !== 'repository'
      ? [{ category: 'knowledge-schema-upgrade-required', path: 'schema_version' }]
      : []),
    ...validateFrontmatter(entry, context),
    ...validateRepositoryGraph(entry, context.snapshot),
  ];
}

function validateDocument(entry: KnowledgeEntry, enforceExampleContract: boolean): Finding[] {
  const findings: Finding[] = [];
  if (/\{\{[^}]+\}\}/u.test(JSON.stringify(entry.frontmatter))) {
    findings.push({ category: 'capture-template-placeholder', path: 'frontmatter' });
  }
  if (entry.markdownBody.includes('\0') || entry.markdownBody.includes('\r')) {
    findings.push({ category: 'non-canonical-text', path: 'markdown_body' });
  }
  if (entry.markdownBody.length > 200_000) {
    findings.push({ category: 'body-too-large', path: 'markdown_body' });
  }
  if (/\{\{[^\n}]+\}\}/u.test(entry.markdownBody)) {
    findings.push({ category: 'capture-template-placeholder', path: 'markdown_body' });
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

  if (enforceExampleContract) {
    const independentExample = sections.get('Independent example')?.[0]?.content ?? '';
    findings.push(...validateIndependentExample(entry.markdownBody, independentExample));
  }

  if (/<\/?(?:script|iframe|object|embed|form|svg)\b/iu.test(entry.markdownBody)) {
    findings.push({ category: 'executable-markup', path: 'markdown_body' });
  }
  if (/!\[[^\]]*\]\((?:https?:)?\/\//iu.test(entry.markdownBody)) {
    findings.push({ category: 'remote-image', path: 'markdown_body' });
  }
  return findings;
}

function validateIndependentExample(markdown: string, section: string): Finding[] {
  const findings: Finding[] = [];
  const originCount = section.split(EXAMPLE_ORIGIN).length - 1;
  if (originCount !== 1) {
    findings.push({ category: 'independent-example-origin-required', path: 'Independent example' });
  }
  const kindMatches = [...section.matchAll(EXAMPLE_KIND_PATTERN)];
  if (kindMatches.length !== 1) {
    findings.push({ category: 'independent-example-kind-required', path: 'Independent example' });
  }
  const kind = kindMatches[0]?.[1];
  const subsections = parseSubsections(section);
  for (const [index, heading] of REQUIRED_EXAMPLE_HEADINGS.entries()) {
    const occurrences = subsections.get(heading) ?? [];
    if (occurrences.length === 0) {
      findings.push({ category: 'missing-example-section', path: `Independent example/${heading}` });
      continue;
    }
    if (occurrences.length > 1) {
      findings.push({ category: 'duplicate-example-section', path: `Independent example/${heading}` });
    }
    if ((occurrences[0]?.content.length ?? 0) < 30) {
      findings.push({
        category: 'insufficient-example-section',
        path: `Independent example/${heading}`,
      });
    }
    if (occurrences[0]?.position !== index) {
      findings.push({ category: 'example-section-order', path: `Independent example/${heading}` });
    }
  }

  const allCodeBlocks = extractCodeBlocks(markdown);
  const exampleCodeBlocks = extractCodeBlocks(section);
  if (allCodeBlocks.length !== exampleCodeBlocks.length) {
    findings.push({ category: 'code-outside-independent-example', path: 'markdown_body' });
  }
  if (/^~~~/gmu.test(markdown)) {
    findings.push({ category: 'non-canonical-code-block', path: 'markdown_body' });
  }
  const fenceCount = markdown.match(/^```/gmu)?.length ?? 0;
  if (fenceCount % 2 !== 0) {
    findings.push({ category: 'unclosed-code-fence', path: 'markdown_body' });
  }
  if (exampleCodeBlocks.some((block) => block.language.length === 0)) {
    findings.push({ category: 'code-language-required', path: 'Independent example/Example' });
  }
  if (
    exampleCodeBlocks.some(
      (block) =>
        !/^[a-z0-9+#._-]{1,32}$/iu.test(block.language) ||
        block.content.length < 60 ||
        block.content.split('\n').filter((line) => line.trim().length > 0).length < 3,
    )
  ) {
    findings.push({ category: 'insufficient-example-code', path: 'Independent example/Example' });
  }

  const verification = subsections.get('How to verify')?.[0]?.content ?? '';
  if (kind === 'runnable-code') {
    if (exampleCodeBlocks.length === 0) {
      findings.push({ category: 'runnable-example-code-required', path: 'Independent example/Example' });
    }
    if (!/^Run:\s+\S/gmu.test(verification) || !/^Pass condition:\s+\S/gmu.test(verification)) {
      findings.push({ category: 'runnable-verification-required', path: 'Independent example/How to verify' });
    }
    if (exampleCodeBlocks.some((block) => containsRunnablePlaceholder(block.content))) {
      findings.push({ category: 'runnable-example-placeholder', path: 'Independent example/Example' });
    }
  } else if (kind === 'illustrative-code') {
    if (exampleCodeBlocks.length === 0) {
      findings.push({ category: 'illustrative-example-code-required', path: 'Independent example/Example' });
    }
    if (
      !/^Non-runnable reason:\s+\S/gmu.test(verification) ||
      !/^Pass condition:\s+\S/gmu.test(verification)
    ) {
      findings.push({ category: 'illustrative-verification-required', path: 'Independent example/How to verify' });
    }
  } else if (kind === 'conceptual') {
    if (exampleCodeBlocks.length > 0) {
      findings.push({ category: 'conceptual-example-cannot-contain-code', path: 'Independent example/Example' });
    }
    if (
      !/^Procedure:\s+\S/gmu.test(verification) ||
      !/^Pass condition:\s+\S/gmu.test(verification)
    ) {
      findings.push({ category: 'conceptual-verification-required', path: 'Independent example/How to verify' });
    }
  }
  return findings;
}

function containsRunnablePlaceholder(code: string): boolean {
  return (
    /\b(?:TODO|FIXME)\b/u.test(code) ||
    /(?:^|\n)\s*\.\.\.\s*(?:$|\n)/u.test(code) ||
    /<(?:placeholder|replace[-_ ]?me|your[-_ ][^>]+|insert[-_ ][^>]+)>/iu.test(code)
  );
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
  if (context.operation !== 'repository') {
    for (const [index, scope] of frontmatter.version_scope.entries()) {
      if (parseVersionConstraint(scope.constraint) === undefined) {
        findings.push({
          category: 'invalid-version-constraint',
          path: `version_scope[${String(index)}].constraint`,
        });
      }
    }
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

function parseSubsections(markdown: string): ReadonlyMap<string, { content: string; position: number }[]> {
  const matches = [...markdown.matchAll(/^### ([^\n]+)\s*$/gmu)];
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

function extractCodeBlocks(markdown: string): { readonly language: string; readonly content: string }[] {
  return [...markdown.matchAll(/^```([^\n]*)\n([\s\S]*?)^```\s*$/gmu)].map((match) => ({
    language: match[1]?.trim() ?? '',
    content: match[2]?.trim() ?? '',
  }));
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
