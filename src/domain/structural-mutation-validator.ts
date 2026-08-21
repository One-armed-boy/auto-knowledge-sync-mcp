import { AppError } from './errors.js';
import type { StructuralChange, StructuralImpactPlan } from './structural-impact.js';
import type { KnowledgeEntry, RepositoryMutationBatch, RepositorySnapshot } from './types.js';

interface Finding {
  readonly category: string;
  readonly path?: string;
}

export function validateStructuralMutation(
  snapshot: RepositorySnapshot,
  change: StructuralChange,
  plan: StructuralImpactPlan,
  batch: RepositoryMutationBatch,
): void {
  const findings: Finding[] = [];
  const entriesById = new Map(batch.entries.map((entry) => [entry.frontmatter.id, entry] as const));
  const submittedIds = [...entriesById.keys()].sort(compareText);
  const requiredIds = [...plan.affectedEntryIds].sort(compareText);
  if (!sameStrings(submittedIds, requiredIds)) {
    findings.push({ category: 'structural-entry-set-mismatch', path: 'entries' });
  }
  if (new Set(batch.evidenceCards.map((card) => card.frontmatter.id)).size !== batch.evidenceCards.length) {
    findings.push({ category: 'duplicate-evidence-id', path: 'evidence' });
  }
  if (new Set(batch.challengeReviews.map((review) => review.frontmatter.id)).size !== batch.challengeReviews.length) {
    findings.push({ category: 'duplicate-review-id', path: 'reviews' });
  }

  const sources = change.sourceEntryIds.map((id) => entriesById.get(id)).filter(isEntry);
  const targets = change.targetEntryIds.map((id) => entriesById.get(id)).filter(isEntry);
  for (const sourceId of change.sourceEntryIds) {
    const before = snapshot.entries.find((entry) => entry.frontmatter.id === sourceId);
    const after = entriesById.get(sourceId);
    if (before === undefined || after === undefined) continue;
    for (const evidenceId of before.frontmatter.evidence_ids) {
      if (!after.frontmatter.evidence_ids.includes(evidenceId)) {
        findings.push({ category: 'structural-source-evidence-removed', path: `${sourceId}:${evidenceId}` });
      }
    }
  }

  if (change.kind === 'merge' || change.kind === 'split') {
    for (const source of sources) {
      if (
        source.frontmatter.status !== 'superseded' ||
        !change.targetEntryIds.every((id) => source.frontmatter.superseded_by.includes(id))
      ) {
        findings.push({ category: 'source-supersession-incomplete', path: source.frontmatter.id });
      }
    }
    for (const target of targets) {
      if (!change.sourceEntryIds.every((id) => target.frontmatter.supersedes.includes(id))) {
        findings.push({ category: 'target-supersession-incomplete', path: target.frontmatter.id });
      }
    }
    const allocatedEvidence = new Set(targets.flatMap((entry) => entry.frontmatter.evidence_ids));
    for (const evidenceId of plan.evidenceIdsToPreserve) {
      if (!allocatedEvidence.has(evidenceId)) {
        findings.push({ category: 'structural-evidence-not-preserved', path: evidenceId });
      }
    }
  } else if (change.kind === 'reclassify') {
    const source = sources[0];
    if (source?.frontmatter.knowledge_type !== change.targetKnowledgeType) {
      findings.push({
        category: 'target-knowledge-type-mismatch',
        path: source?.frontmatter.id ?? 'source_entry',
      });
    }
  } else {
    for (const source of sources) {
      const alternatives = new Set(
        source.frontmatter.relations
          .filter((relation) => relation.type === 'alternative-to')
          .map((relation) => relation.target_id),
      );
      if (
        source.frontmatter.status !== 'deprecated' ||
        !change.targetEntryIds.every((id) => alternatives.has(id))
      ) {
        findings.push({ category: 'deprecation-alternative-incomplete', path: source.frontmatter.id });
      }
    }
  }

  // Reclassification preserves the canonical ID, so existing inbound edges
  // remain valid and do not need to be rewritten. Merge/split/deprecate may
  // replace the referenced IDs and therefore still require an explicit
  // rewire in every affected entry.
  if (change.kind !== 'reclassify') {
    const sourceIds = new Set(change.sourceEntryIds);
    for (const incomingId of plan.incomingRelationEntryIds) {
      const entry = entriesById.get(incomingId);
      if (entry !== undefined && relationTargets(entry).some((id) => sourceIds.has(id))) {
        findings.push({ category: 'incoming-relation-not-rewired', path: incomingId });
      }
    }
  }

  const affectedIds = new Set(plan.affectedEntryIds);
  for (const review of batch.challengeReviews) {
    if (!affectedIds.has(review.frontmatter.target_entry_id)) {
      findings.push({ category: 'review-target-outside-structural-plan', path: review.frontmatter.id });
    }
  }

  if (findings.length === 0) return;
  throw new AppError(
    'INCOMPLETE_ENTRY',
    'The structural batch does not satisfy its approved impact plan.',
    false,
    'Submit every affected entry and complete all supersession, evidence, relation, and alternative updates.',
    findings,
  );
}

function relationTargets(entry: KnowledgeEntry): readonly string[] {
  return [
    ...entry.frontmatter.relations.map((relation) => relation.target_id),
    ...entry.frontmatter.supersedes,
    ...entry.frontmatter.superseded_by,
  ];
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isEntry(entry: KnowledgeEntry | undefined): entry is KnowledgeEntry {
  return entry !== undefined;
}
