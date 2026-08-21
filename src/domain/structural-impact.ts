import type {
  KnowledgeEntry,
  KnowledgeType,
  RepositorySnapshot,
} from './types.js';

export type StructuralChangeKind = 'merge' | 'split' | 'reclassify' | 'deprecate';

export interface StructuralChange {
  readonly kind: StructuralChangeKind;
  readonly sourceEntryIds: readonly string[];
  readonly targetEntryIds: readonly string[];
  readonly targetKnowledgeType?: KnowledgeType | null;
}

export interface StructuralImpactIssue {
  readonly code: string;
  readonly ids: readonly string[];
}

export interface StructuralImpactAction {
  readonly action: string;
  readonly ids: readonly string[];
}

export interface StructuralImpactPlan {
  readonly kind: StructuralChangeKind;
  readonly targetKnowledgeType: KnowledgeType | null;
  readonly sourceEntryIds: readonly string[];
  readonly targetEntryIds: readonly string[];
  readonly existingTargetEntryIds: readonly string[];
  readonly newTargetEntryIds: readonly string[];
  readonly affectedEntryIds: readonly string[];
  readonly incomingRelationEntryIds: readonly string[];
  readonly incomingRelationCount: number;
  readonly outgoingRelationCount: number;
  readonly evidenceIdsToPreserve: readonly string[];
  readonly openReviewIds: readonly string[];
  readonly blockers: readonly StructuralImpactIssue[];
  readonly requiredActions: readonly StructuralImpactAction[];
  readonly defaultSearchVisibilityChanges: readonly string[];
  readonly atomicCommitRequired: true;
  readonly readyForProposal: boolean;
}

export function planStructuralImpact(
  snapshot: RepositorySnapshot,
  change: StructuralChange,
): StructuralImpactPlan {
  const sourceEntryIds = uniqueSorted(change.sourceEntryIds);
  const targetEntryIds = uniqueSorted(change.targetEntryIds);
  const entriesById = new Map(
    snapshot.entries.map((entry) => [entry.frontmatter.id, entry] as const),
  );
  const sourceEntries = sourceEntryIds.map((id) => entriesById.get(id)).filter(isEntry);
  const missingSourceIds = sourceEntryIds.filter((id) => !entriesById.has(id));
  const existingTargetEntryIds = targetEntryIds.filter((id) => entriesById.has(id));
  const newTargetEntryIds = targetEntryIds.filter((id) => !entriesById.has(id));
  const sourceSet = new Set(sourceEntryIds);
  const incomingReferences = incomingRelationReferences(snapshot.entries, sourceSet);
  const incomingRelationEntryIds = uniqueSorted(
    incomingReferences.map((reference) => reference.entryId),
  );
  const evidenceIdsToPreserve = uniqueSorted(
    sourceEntries.flatMap((entry) => entry.frontmatter.evidence_ids),
  );
  const openReviewIds = uniqueSorted(
    snapshot.reviews
      .filter(
        (review) =>
          review.frontmatter.status === 'open' &&
          sourceSet.has(review.frontmatter.target_entry_id),
      )
      .map((review) => review.frontmatter.id),
  );
  const blockers = validateChange(
    change,
    sourceEntryIds,
    targetEntryIds,
    missingSourceIds,
    newTargetEntryIds,
    sourceEntries,
    openReviewIds,
  );
  const affectedEntryIds = uniqueSorted([
    ...sourceEntryIds,
    ...targetEntryIds,
    ...incomingRelationEntryIds,
  ]);
  const requiredActions = requiredActionsFor(
    change.kind,
    sourceEntryIds,
    targetEntryIds,
    incomingRelationEntryIds,
    openReviewIds,
  );

  return {
    kind: change.kind,
    targetKnowledgeType: change.targetKnowledgeType ?? null,
    sourceEntryIds,
    targetEntryIds,
    existingTargetEntryIds,
    newTargetEntryIds,
    affectedEntryIds,
    incomingRelationEntryIds,
    incomingRelationCount: incomingReferences.length,
    outgoingRelationCount: sourceEntries.reduce(
      (total, entry) => total + relationTargets(entry).length,
      0,
    ),
    evidenceIdsToPreserve,
    openReviewIds,
    blockers,
    requiredActions,
    defaultSearchVisibilityChanges:
      change.kind === 'reclassify' ? [] : sourceEntryIds,
    atomicCommitRequired: true,
    readyForProposal: blockers.length === 0,
  };
}

function validateChange(
  change: StructuralChange,
  sourceEntryIds: readonly string[],
  targetEntryIds: readonly string[],
  missingSourceIds: readonly string[],
  newTargetEntryIds: readonly string[],
  sourceEntries: readonly KnowledgeEntry[],
  openReviewIds: readonly string[],
): readonly StructuralImpactIssue[] {
  const issues: StructuralImpactIssue[] = [];
  if (sourceEntryIds.length !== change.sourceEntryIds.length) {
    issues.push({ code: 'duplicate-source-id', ids: sourceEntryIds });
  }
  if (targetEntryIds.length !== change.targetEntryIds.length) {
    issues.push({ code: 'duplicate-target-id', ids: targetEntryIds });
  }
  if (missingSourceIds.length > 0) {
    issues.push({ code: 'missing-source-entry', ids: missingSourceIds });
  }
  const overlapping = targetEntryIds.filter((id) => sourceEntryIds.includes(id));
  if (overlapping.length > 0) {
    issues.push({ code: 'source-target-overlap', ids: overlapping });
  }
  if (openReviewIds.length > 0) {
    issues.push({ code: 'open-review-must-resolve', ids: openReviewIds });
  }

  if (change.kind === 'merge') {
    if (sourceEntryIds.length < 2) {
      issues.push({ code: 'merge-requires-multiple-sources', ids: sourceEntryIds });
    }
    if (targetEntryIds.length !== 1) {
      issues.push({ code: 'merge-requires-one-target', ids: targetEntryIds });
    }
  } else if (change.kind === 'split') {
    if (sourceEntryIds.length !== 1) {
      issues.push({ code: 'split-requires-one-source', ids: sourceEntryIds });
    }
    if (targetEntryIds.length < 2) {
      issues.push({ code: 'split-requires-multiple-targets', ids: targetEntryIds });
    }
  } else if (change.kind === 'reclassify') {
    if (sourceEntryIds.length !== 1) {
      issues.push({ code: 'reclassify-requires-one-source', ids: sourceEntryIds });
    }
    if (targetEntryIds.length > 0) {
      issues.push({ code: 'reclassify-cannot-replace-id', ids: targetEntryIds });
    }
    if (change.targetKnowledgeType === undefined || change.targetKnowledgeType === null) {
      issues.push({ code: 'target-knowledge-type-required', ids: sourceEntryIds });
    } else if (sourceEntries[0]?.frontmatter.knowledge_type === change.targetKnowledgeType) {
      issues.push({ code: 'knowledge-type-unchanged', ids: sourceEntryIds });
    }
  } else {
    if (targetEntryIds.length === 0) {
      issues.push({ code: 'deprecation-requires-target', ids: sourceEntryIds });
    }
    if (newTargetEntryIds.length > 0) {
      issues.push({ code: 'deprecation-target-missing', ids: newTargetEntryIds });
    }
  }
  if (
    change.kind !== 'reclassify' &&
    change.targetKnowledgeType !== undefined &&
    change.targetKnowledgeType !== null
  ) {
    issues.push({ code: 'target-knowledge-type-not-applicable', ids: sourceEntryIds });
  }
  return issues.sort((left, right) => compareText(left.code, right.code));
}

function requiredActionsFor(
  kind: StructuralChangeKind,
  sourceEntryIds: readonly string[],
  targetEntryIds: readonly string[],
  incomingRelationEntryIds: readonly string[],
  openReviewIds: readonly string[],
): readonly StructuralImpactAction[] {
  const actions: StructuralImpactAction[] = [];
  if (openReviewIds.length > 0) {
    actions.push({ action: 'resolve-open-reviews', ids: openReviewIds });
  }
  if (incomingRelationEntryIds.length > 0) {
    actions.push({ action: 'rewire-or-justify-incoming-relations', ids: incomingRelationEntryIds });
  }
  if (kind === 'merge') {
    actions.push(
      { action: 'upsert-merged-target', ids: targetEntryIds },
      { action: 'mark-sources-superseded', ids: sourceEntryIds },
      { action: 'preserve-source-evidence-on-target', ids: targetEntryIds },
    );
  } else if (kind === 'split') {
    actions.push(
      { action: 'upsert-split-targets', ids: targetEntryIds },
      { action: 'mark-source-superseded', ids: sourceEntryIds },
      { action: 'allocate-all-source-evidence', ids: targetEntryIds },
    );
  } else if (kind === 'reclassify') {
    actions.push({ action: 'move-canonical-path-with-stable-id', ids: sourceEntryIds });
  } else {
    actions.push(
      { action: 'mark-sources-deprecated', ids: sourceEntryIds },
      { action: 'link-recommended-alternatives', ids: targetEntryIds },
    );
  }
  actions.push({
    action: 'validate-complete-snapshot-and-index',
    ids: uniqueSorted([...sourceEntryIds, ...targetEntryIds, ...incomingRelationEntryIds]),
  });
  return actions;
}

function incomingRelationReferences(
  entries: readonly KnowledgeEntry[],
  sourceIds: ReadonlySet<string>,
): readonly { readonly entryId: string; readonly targetId: string }[] {
  const references: { entryId: string; targetId: string }[] = [];
  for (const entry of entries) {
    for (const targetId of relationTargets(entry)) {
      if (sourceIds.has(targetId) && !sourceIds.has(entry.frontmatter.id)) {
        references.push({ entryId: entry.frontmatter.id, targetId });
      }
    }
  }
  return references.sort((left, right) => {
    const entryComparison = compareText(left.entryId, right.entryId);
    return entryComparison === 0 ? compareText(left.targetId, right.targetId) : entryComparison;
  });
}

function relationTargets(entry: KnowledgeEntry): readonly string[] {
  return uniqueSorted([
    ...entry.frontmatter.relations.map((relation) => relation.target_id),
    ...entry.frontmatter.supersedes,
    ...entry.frontmatter.superseded_by,
  ]);
}

function uniqueSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareText);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isEntry(entry: KnowledgeEntry | undefined): entry is KnowledgeEntry {
  return entry !== undefined;
}
