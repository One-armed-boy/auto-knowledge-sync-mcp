import { AppError } from './errors.js';
import type { EvidenceCard, KnowledgeEntry, RepositorySnapshot } from './types.js';
import { parseVersionConstraint } from './version-constraint.js';

const PUBLIC_HEADINGS = [
  'Source',
  'Claims supported',
  'Scope and limitations',
  'Independent summary',
  'Revision notes',
] as const;

const EXPERIMENT_HEADINGS = [
  'Problem',
  'Claims supported',
  'Synthetic setup',
  'Procedure',
  'Expected result',
  'Observed result',
  'Interpretation',
  'Limitations',
  'Revision notes',
] as const;

interface Finding {
  readonly category: string;
  readonly path?: string;
}

export class EvidenceValidator {
  public validateSubmission(
    entry: KnowledgeEntry,
    cards: readonly EvidenceCard[],
    snapshot: RepositorySnapshot,
  ): void {
    const findings: Finding[] = [];
    const submittedIds = cards.map((card) => card.frontmatter.id);
    if (new Set(submittedIds).size !== submittedIds.length) {
      findings.push({ category: 'duplicate-evidence-id', path: 'evidence' });
    }
    const existingById = new Map(
      snapshot.evidence.map((card) => [card.frontmatter.id, card] as const),
    );
    const allIds = new Set([...existingById.keys(), ...submittedIds]);
    for (const evidenceId of entry.frontmatter.evidence_ids) {
      if (!allIds.has(evidenceId)) {
        findings.push({ category: 'missing-evidence-card', path: evidenceId });
      }
    }
    for (const evidenceId of submittedIds) {
      if (!entry.frontmatter.evidence_ids.includes(evidenceId)) {
        findings.push({ category: 'unreferenced-evidence-card', path: evidenceId });
      }
    }
    for (const card of cards) {
      findings.push(...validateCard(card, existingById.get(card.frontmatter.id), true));
    }
    if (findings.length === 0) return;
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'The evidence submission does not satisfy the admission contract.',
      false,
      'Provide complete referenced evidence cards or reuse evidence IDs at the current repository head; use version constraints such as all versions, >=8.0, 8.4.0, 8.x, or 8.4.x, and call prepare_capture when an evidence skeleton is needed.',
      findings,
    );
  }

  public validateSnapshot(snapshot: RepositorySnapshot): void {
    const evidenceIds = new Set(snapshot.evidence.map((card) => card.frontmatter.id));
    const findings: Finding[] = [];
    if (evidenceIds.size !== snapshot.evidence.length) {
      findings.push({ category: 'duplicate-evidence-id', path: 'evidence' });
    }
    for (const card of snapshot.evidence) {
      findings.push(
        ...validateCard(card, card, false).map((finding) => ({
          category: finding.category,
          path: `${card.frontmatter.id}:${finding.path ?? 'evidence'}`,
        })),
      );
    }
    for (const entry of snapshot.entries) {
      for (const evidenceId of entry.frontmatter.evidence_ids) {
        if (!evidenceIds.has(evidenceId)) {
          findings.push({
            category: 'missing-evidence-card',
            path: `${entry.frontmatter.id}:${evidenceId}`,
          });
        }
      }
    }
    if (findings.length === 0) return;
    throw new AppError(
      'GITHUB_RESPONSE_INVALID',
      'The repository evidence graph is invalid.',
      false,
      'Repair or revert the missing or malformed evidence card before continuing.',
      findings,
    );
  }
}

function validateCard(
  card: EvidenceCard,
  existing: EvidenceCard | undefined,
  enforceVersionConstraints: boolean,
): Finding[] {
  const findings: Finding[] = [];
  const frontmatter = card.frontmatter;
  if (/\{\{[^}]+\}\}/u.test(JSON.stringify(frontmatter))) {
    findings.push({ category: 'capture-template-placeholder', path: 'frontmatter' });
  }
  const created = Date.parse(frontmatter.created_at);
  const updated = Date.parse(frontmatter.updated_at);
  if (!Number.isFinite(created) || !Number.isFinite(updated) || updated < created) {
    findings.push({ category: 'invalid-evidence-timestamp-order', path: 'updated_at' });
  }
  if (new Set(frontmatter.supports_claims).size !== frontmatter.supports_claims.length) {
    findings.push({ category: 'duplicate-supported-claim', path: 'supports_claims' });
  }
  if (enforceVersionConstraints) {
    for (const [index, scope] of frontmatter.version_scope.entries()) {
      if (parseVersionConstraint(scope.constraint) === undefined) {
        findings.push({
          category: 'invalid-version-constraint',
          path: `version_scope[${String(index)}].constraint`,
        });
      }
    }
    if (frontmatter.evidence_type === 'reproducible-experiment') {
      for (const [index, scope] of frontmatter.environment.entries()) {
        if (parseVersionConstraint(scope.constraint) === undefined) {
          findings.push({
            category: 'invalid-version-constraint',
            path: `environment[${String(index)}].constraint`,
          });
        }
      }
    }
  }
  if (existing !== undefined) {
    if (frontmatter.created_at !== existing.frontmatter.created_at) {
      findings.push({ category: 'evidence-created-at-immutable', path: 'created_at' });
    }
    if (frontmatter.evidence_type !== existing.frontmatter.evidence_type) {
      findings.push({ category: 'evidence-type-immutable', path: 'evidence_type' });
    }
    if (Date.parse(frontmatter.updated_at) < Date.parse(existing.frontmatter.updated_at)) {
      findings.push({ category: 'evidence-updated-at-regression', path: 'updated_at' });
    }
  }

  const headings =
    frontmatter.evidence_type === 'public-source' ? PUBLIC_HEADINGS : EXPERIMENT_HEADINGS;
  findings.push(...validateBody(card, headings));
  const claimsSection = parseSections(card.markdownBody).get('Claims supported')?.[0]?.content ?? '';
  for (const claim of frontmatter.supports_claims) {
    if (!claimsSection.includes(claim)) {
      findings.push({ category: 'unmapped-supported-claim', path: 'Claims supported' });
    }
  }
  if (frontmatter.evidence_type === 'public-source') {
    findings.push(...validatePublicUrl(frontmatter.canonical_url));
    const accessed = Date.parse(frontmatter.accessed_at);
    const published =
      frontmatter.published_at === null ? undefined : Date.parse(frontmatter.published_at);
    if (!Number.isFinite(accessed) || (published !== undefined && published > accessed)) {
      findings.push({ category: 'invalid-source-date-order', path: 'accessed_at' });
    }
  }
  return findings;
}

function validateBody(card: EvidenceCard, headings: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  if (card.markdownBody.includes('\0') || card.markdownBody.includes('\r')) {
    findings.push({ category: 'non-canonical-evidence-text', path: 'markdown_body' });
  }
  if (/\{\{[^\n}]+\}\}/u.test(card.markdownBody)) {
    findings.push({ category: 'capture-template-placeholder', path: 'markdown_body' });
  }
  const titles = [...card.markdownBody.matchAll(/^# ([^\n]+)\s*$/gmu)];
  if (titles.length !== 1 || titles[0]?.[1]?.trim() !== card.frontmatter.title) {
    findings.push({ category: 'evidence-title-heading-mismatch', path: 'markdown_body' });
  }
  const sections = parseSections(card.markdownBody);
  for (const [index, heading] of headings.entries()) {
    const occurrences = sections.get(heading) ?? [];
    if (occurrences.length === 0) {
      findings.push({ category: 'missing-evidence-section', path: heading });
      continue;
    }
    if (occurrences.length > 1) {
      findings.push({ category: 'duplicate-evidence-section', path: heading });
    }
    if ((occurrences[0]?.content.length ?? 0) < 20) {
      findings.push({ category: 'insufficient-evidence-section', path: heading });
    }
    if (occurrences[0]?.position !== index) {
      findings.push({ category: 'evidence-section-order', path: heading });
    }
  }
  if (/<\/?(?:script|iframe|object|embed|form|svg)\b/iu.test(card.markdownBody)) {
    findings.push({ category: 'executable-markup', path: 'markdown_body' });
  }
  if (/!\[[^\]]*\]\((?:https?:)?\/\//iu.test(card.markdownBody)) {
    findings.push({ category: 'remote-image', path: 'markdown_body' });
  }
  return findings;
}

function validatePublicUrl(value: string): Finding[] {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLocaleLowerCase('en-US');
    if (
      url.protocol !== 'https:' ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      hostname === 'localhost' ||
      !hostname.includes('.') ||
      /(?:^|\.)(?:internal|corp|local)$/u.test(hostname) ||
      /^(?:\d{1,3}\.){3}\d{1,3}$/u.test(hostname) ||
      hostname.includes(':')
    ) {
      return [{ category: 'non-public-evidence-url', path: 'canonical_url' }];
    }
    for (const key of url.searchParams.keys()) {
      if (/(?:key|token|secret|signature|password|credential)/iu.test(key)) {
        return [{ category: 'sensitive-evidence-url-query', path: 'canonical_url' }];
      }
    }
    return [];
  } catch {
    return [{ category: 'invalid-evidence-url', path: 'canonical_url' }];
  }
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
