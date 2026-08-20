import { REQUIRED_HEADINGS } from './admission-validator.js';
import { AppError } from './errors.js';
import type {
  ChallengeResolution,
  ChallengeReview,
  EvidenceCard,
  KnowledgeEntry,
  RepositorySnapshot,
} from './types.js';

const REQUIRED_REVIEW_HEADINGS = [
  'Challenge summary',
  'Affected claims',
  'Evidence assessment',
  'Proposed resolution',
  'Decision rationale',
  'Limitations and follow-up',
  'Revision notes',
] as const;

interface Finding {
  readonly category: string;
  readonly path?: string;
}

export class ChallengeReviewValidator {
  public validateSubmission(
    entry: KnowledgeEntry,
    review: ChallengeReview,
    submittedEvidence: readonly EvidenceCard[],
    snapshot: RepositorySnapshot,
    existingEntry: KnowledgeEntry,
  ): void {
    const existingReview = snapshot.reviews.find(
      (candidate) => candidate.frontmatter.id === review.frontmatter.id,
    );
    const findings = [
      ...(existingReview?.frontmatter.status === 'resolved'
        ? [{ category: 'resolved-review-immutable', path: 'review.id' }]
        : []),
      ...validateReview(review, existingReview),
      ...validateReviewReferences(review, snapshot, submittedEvidence, entry),
      ...validateTransition(entry, review, snapshot, existingEntry),
    ];
    if (findings.length === 0) return;
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'The challenge review does not satisfy the lifecycle contract.',
      false,
      'Provide a complete review aligned with the target status, evidence, and current open challenge.',
      findings,
    );
  }

  public validateSnapshot(snapshot: RepositorySnapshot): void {
    const findings: Finding[] = [];
    const reviewIds = new Set<string>();
    for (const review of snapshot.reviews) {
      if (reviewIds.has(review.frontmatter.id)) {
        findings.push({ category: 'duplicate-review-id', path: review.frontmatter.id });
      }
      reviewIds.add(review.frontmatter.id);
      findings.push(
        ...validateReview(review, review).map((finding) => ({
          category: finding.category,
          path: `${review.frontmatter.id}:${finding.path ?? 'review'}`,
        })),
        ...validateReviewReferences(review, snapshot, []).map((finding) => ({
          category: finding.category,
          path: `${review.frontmatter.id}:${finding.path ?? 'review'}`,
        })),
      );
    }

    for (const entry of snapshot.entries) {
      const openReviews = snapshot.reviews.filter(
        (review) =>
          review.frontmatter.target_entry_id === entry.frontmatter.id &&
          review.frontmatter.status === 'open',
      );
      if (entry.frontmatter.status === 'disputed' && openReviews.length === 0) {
        findings.push({ category: 'open-challenge-required', path: entry.frontmatter.id });
      }
      if (entry.frontmatter.status !== 'disputed' && openReviews.length > 0) {
        findings.push({ category: 'open-challenge-status-mismatch', path: entry.frontmatter.id });
      }
      if (openReviews.length > 1) {
        findings.push({ category: 'multiple-open-challenges', path: entry.frontmatter.id });
      }
    }

    if (findings.length === 0) return;
    throw new AppError(
      'GITHUB_RESPONSE_INVALID',
      'The repository challenge review graph is invalid.',
      false,
      'Repair or revert the malformed review and disputed status before continuing.',
      findings,
    );
  }
}

function validateReview(
  review: ChallengeReview,
  existing: ChallengeReview | undefined,
): Finding[] {
  const findings: Finding[] = [];
  const frontmatter = review.frontmatter;
  const created = Date.parse(frontmatter.created_at);
  const updated = Date.parse(frontmatter.updated_at);
  if (!Number.isFinite(created) || !Number.isFinite(updated) || updated < created) {
    findings.push({ category: 'invalid-review-timestamp-order', path: 'updated_at' });
  }
  if (new Set(frontmatter.affected_sections).size !== frontmatter.affected_sections.length) {
    findings.push({ category: 'duplicate-affected-section', path: 'affected_sections' });
  }
  if (new Set(frontmatter.evidence_ids).size !== frontmatter.evidence_ids.length) {
    findings.push({ category: 'duplicate-review-evidence', path: 'evidence_ids' });
  }
  if (frontmatter.status === 'open' && frontmatter.resolution !== 'mark-disputed') {
    findings.push({ category: 'open-review-resolution-mismatch', path: 'resolution' });
  }
  if (frontmatter.status === 'resolved' && frontmatter.resolution === 'mark-disputed') {
    findings.push({ category: 'resolved-review-resolution-mismatch', path: 'resolution' });
  }
  for (const section of frontmatter.affected_sections) {
    if (!(REQUIRED_HEADINGS as readonly string[]).includes(section)) {
      findings.push({ category: 'unknown-affected-section', path: section });
    }
  }
  if (existing !== undefined) {
    if (frontmatter.created_at !== existing.frontmatter.created_at) {
      findings.push({ category: 'review-created-at-immutable', path: 'created_at' });
    }
    if (frontmatter.target_entry_id !== existing.frontmatter.target_entry_id) {
      findings.push({ category: 'review-target-immutable', path: 'target_entry_id' });
    }
    if (Date.parse(frontmatter.updated_at) < Date.parse(existing.frontmatter.updated_at)) {
      findings.push({ category: 'review-updated-at-regression', path: 'updated_at' });
    }
    if (existing.frontmatter.status === 'resolved' && frontmatter.status !== 'resolved') {
      findings.push({ category: 'resolved-review-cannot-reopen', path: 'status' });
    }
    for (const evidenceId of existing.frontmatter.evidence_ids) {
      if (!frontmatter.evidence_ids.includes(evidenceId)) {
        findings.push({ category: 'review-cannot-remove-evidence', path: evidenceId });
      }
    }
  }
  findings.push(...validateBody(review));
  return findings;
}

function validateBody(review: ChallengeReview): Finding[] {
  const findings: Finding[] = [];
  if (
    review.markdownBody.includes('\0') ||
    review.markdownBody.includes('\r') ||
    review.markdownBody.length > 200_000
  ) {
    findings.push({ category: 'non-canonical-review-text', path: 'markdown_body' });
  }
  const titles = [...review.markdownBody.matchAll(/^# ([^\n]+)\s*$/gmu)];
  if (titles.length !== 1 || titles[0]?.[1]?.trim() !== review.frontmatter.title) {
    findings.push({ category: 'review-title-heading-mismatch', path: 'markdown_body' });
  }
  const sections = parseSections(review.markdownBody);
  for (const [index, heading] of REQUIRED_REVIEW_HEADINGS.entries()) {
    const occurrences = sections.get(heading) ?? [];
    if (occurrences.length === 0) {
      findings.push({ category: 'missing-review-section', path: heading });
      continue;
    }
    if (occurrences.length > 1) {
      findings.push({ category: 'duplicate-review-section', path: heading });
    }
    if ((occurrences[0]?.content.length ?? 0) < 20) {
      findings.push({ category: 'insufficient-review-section', path: heading });
    }
    if (occurrences[0]?.position !== index) {
      findings.push({ category: 'review-section-order', path: heading });
    }
  }
  const affectedClaims = sections.get('Affected claims')?.[0]?.content ?? '';
  for (const section of review.frontmatter.affected_sections) {
    if (!affectedClaims.includes(section)) {
      findings.push({ category: 'unmapped-affected-section', path: 'Affected claims' });
    }
  }
  const evidenceAssessment = sections.get('Evidence assessment')?.[0]?.content ?? '';
  for (const evidenceId of review.frontmatter.evidence_ids) {
    if (!evidenceAssessment.includes(evidenceId)) {
      findings.push({ category: 'unmapped-review-evidence', path: 'Evidence assessment' });
    }
  }
  const proposedResolution = sections.get('Proposed resolution')?.[0]?.content ?? '';
  if (!proposedResolution.includes(review.frontmatter.resolution)) {
    findings.push({ category: 'unmapped-review-resolution', path: 'Proposed resolution' });
  }
  if (/<\/?(?:script|iframe|object|embed|form|svg)\b/iu.test(review.markdownBody)) {
    findings.push({ category: 'executable-markup', path: 'markdown_body' });
  }
  if (/!\[[^\]]*\]\((?:https?:)?\/\//iu.test(review.markdownBody)) {
    findings.push({ category: 'remote-image', path: 'markdown_body' });
  }
  return findings;
}

function validateReviewReferences(
  review: ChallengeReview,
  snapshot: RepositorySnapshot,
  submittedEvidence: readonly EvidenceCard[],
  candidateEntry?: KnowledgeEntry,
): Finding[] {
  const findings: Finding[] = [];
  const targetEntry =
    candidateEntry?.frontmatter.id === review.frontmatter.target_entry_id
      ? candidateEntry
      : snapshot.entries.find(
          (entry) => entry.frontmatter.id === review.frontmatter.target_entry_id,
        );
  if (targetEntry === undefined) {
    findings.push({ category: 'missing-review-target', path: 'target_entry_id' });
  }
  const evidenceIds = new Set([
    ...snapshot.evidence.map((card) => card.frontmatter.id),
    ...submittedEvidence.map((card) => card.frontmatter.id),
  ]);
  for (const evidenceId of review.frontmatter.evidence_ids) {
    if (!evidenceIds.has(evidenceId)) {
      findings.push({ category: 'missing-review-evidence', path: evidenceId });
    }
    if (targetEntry !== undefined && !targetEntry.frontmatter.evidence_ids.includes(evidenceId)) {
      findings.push({ category: 'review-evidence-not-attached-to-entry', path: evidenceId });
    }
  }
  return findings;
}

function validateTransition(
  entry: KnowledgeEntry,
  review: ChallengeReview,
  snapshot: RepositorySnapshot,
  existingEntry: KnowledgeEntry,
): Finding[] {
  const findings: Finding[] = [];
  if (
    entry.frontmatter.id !== review.frontmatter.target_entry_id ||
    existingEntry.frontmatter.id !== review.frontmatter.target_entry_id
  ) {
    findings.push({ category: 'challenge-target-mismatch', path: 'target_entry_id' });
  }
  for (const evidenceId of existingEntry.frontmatter.evidence_ids) {
    if (!entry.frontmatter.evidence_ids.includes(evidenceId)) {
      findings.push({ category: 'challenge-cannot-remove-evidence', path: evidenceId });
    }
  }
  const openReview = snapshot.reviews.find(
    (candidate) =>
      candidate.frontmatter.target_entry_id === existingEntry.frontmatter.id &&
      candidate.frontmatter.status === 'open',
  );
  if (existingEntry.frontmatter.status === 'disputed') {
    if (openReview?.frontmatter.id !== review.frontmatter.id) {
      findings.push({ category: 'open-challenge-update-required', path: 'review.id' });
    }
  } else if (entry.frontmatter.status === 'disputed' && openReview !== undefined) {
    findings.push({ category: 'duplicate-open-challenge', path: 'review.id' });
  }

  if (entry.frontmatter.status === 'disputed') {
    if (review.frontmatter.status !== 'open' || review.frontmatter.resolution !== 'mark-disputed') {
      findings.push({ category: 'disputed-requires-open-review', path: 'status' });
    }
  } else {
    if (review.frontmatter.status !== 'resolved') {
      findings.push({ category: 'non-disputed-requires-resolved-review', path: 'status' });
    }
    if (!resolutionMatchesStatus(review.frontmatter.resolution, entry.frontmatter.status)) {
      findings.push({ category: 'resolution-status-mismatch', path: 'resolution' });
    }
  }
  return findings;
}

function resolutionMatchesStatus(
  resolution: ChallengeResolution,
  status: KnowledgeEntry['frontmatter']['status'],
): boolean {
  if (resolution === 'deprecate') return status === 'deprecated';
  if (resolution === 'supersede') return status === 'superseded';
  return (
    ['confirm-existing', 'revise', 'narrow-scope'] as readonly ChallengeResolution[]
  ).includes(resolution) && (status === 'verified' || status === 'provisional');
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
