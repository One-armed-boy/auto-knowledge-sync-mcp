import type {
  ChallengeReview,
  KnowledgeEntry,
  RepositorySnapshot,
  RetrievalRegressionCase,
} from './types.js';

export type RepairStrategy = 'auto' | 'revert' | 'forward-repair';
export type ConcreteRepairStrategy = Exclude<RepairStrategy, 'auto'>;

export interface RepairRevisionAncestry {
  readonly isAncestor: boolean;
  readonly truncated: boolean;
  readonly visitedCommits: number;
}

export interface ArtifactChangeSet {
  readonly created: readonly string[];
  readonly updated: readonly string[];
  readonly deleted: readonly string[];
}

export interface RepairArtifactChanges {
  readonly entries: ArtifactChangeSet;
  readonly evidence: ArtifactChangeSet;
  readonly reviews: ArtifactChangeSet;
  readonly regressionCases: ArtifactChangeSet;
}

export interface RepairImpactIssue {
  readonly code: string;
  readonly ids: readonly string[];
}

export interface RepairImpactAction {
  readonly action: string;
  readonly ids: readonly string[];
}

export interface RepairImpactPlan {
  readonly targetHead: string;
  readonly parentHead: string | null;
  readonly currentHead: string;
  readonly requestedStrategy: RepairStrategy;
  readonly recommendedStrategy: ConcreteRepairStrategy;
  readonly selectedStrategy: ConcreteRepairStrategy;
  readonly targetIsAncestor: boolean;
  readonly historyScanTruncated: boolean;
  readonly historyCommitsInspected: number;
  readonly targetChanges: RepairArtifactChanges;
  readonly laterModifiedArtifactIds: readonly string[];
  readonly laterIntroducedDependencyIds: readonly string[];
  readonly dependentEntryIds: readonly string[];
  readonly dependentReviewIds: readonly string[];
  readonly dependentRegressionCaseIds: readonly string[];
  readonly affectedEntryIds: readonly string[];
  readonly blockers: readonly RepairImpactIssue[];
  readonly revertBlockers: readonly RepairImpactIssue[];
  readonly requiredActions: readonly RepairImpactAction[];
  readonly historyRewrite: false;
  readonly forcePush: false;
  readonly atomicCommitRequired: true;
  readonly readyForProposal: boolean;
}

export function planRepairImpact(input: {
  readonly current: RepositorySnapshot;
  readonly target: RepositorySnapshot;
  readonly parent: RepositorySnapshot | null;
  readonly parentHeads: readonly string[];
  readonly ancestry: RepairRevisionAncestry;
  readonly requestedStrategy: RepairStrategy;
}): RepairImpactPlan {
  const blockers = generalBlockers(input);
  const targetChanges =
    input.parent === null ? emptyChanges() : diffSnapshots(input.parent, input.target);
  if (input.parent !== null && totalChangedArtifacts(targetChanges) === 0) {
    blockers.push({ code: 'target-has-no-managed-change', ids: [input.target.head] });
  }

  const laterModifiedArtifactIds = laterModifiedIds(
    input.target,
    input.current,
    targetChanges,
  );
  const changedEntryIds = allChangedIds(targetChanges.entries);
  const changedEvidenceIds = allChangedIds(targetChanges.evidence);
  const dependencies = artifactDependencies(
    input.current,
    new Set(changedEntryIds),
    new Set(changedEvidenceIds),
  );
  const introducedDependencies = introducedArtifactDependenciesSinceTarget(
    input.target,
    input.current,
    new Set(changedEntryIds),
    new Set(changedEvidenceIds),
  );
  const physicalDeletionIds = uniqueSorted([
    ...targetChanges.entries.created,
    ...targetChanges.evidence.created,
    ...targetChanges.reviews.created,
    ...targetChanges.regressionCases.created,
  ]);
  const revertBlockers: RepairImpactIssue[] = [];
  if (physicalDeletionIds.length > 0) {
    revertBlockers.push({ code: 'inverse-requires-physical-deletion', ids: physicalDeletionIds });
  }
  if (laterModifiedArtifactIds.length > 0) {
    revertBlockers.push({ code: 'artifact-modified-after-target', ids: laterModifiedArtifactIds });
  }
  const laterIntroducedDependencyIds = uniqueSorted([
    ...introducedDependencies.entryIds,
    ...introducedDependencies.reviewIds,
    ...introducedDependencies.regressionCaseIds,
  ]);
  if (laterIntroducedDependencyIds.length > 0) {
    revertBlockers.push({
      code: 'dependency-introduced-after-target',
      ids: laterIntroducedDependencyIds,
    });
  }
  revertBlockers.sort(compareIssue);
  blockers.sort(compareIssue);

  const recommendedStrategy: ConcreteRepairStrategy =
    blockers.length === 0 && revertBlockers.length === 0 ? 'revert' : 'forward-repair';
  const selectedStrategy =
    input.requestedStrategy === 'auto' ? recommendedStrategy : input.requestedStrategy;
  const affectedEntryIds = uniqueSorted([
    ...changedEntryIds,
    ...dependencies.entryIds,
    ...input.current.reviews
      .filter((review) => dependencies.reviewIds.includes(review.frontmatter.id))
      .map((review) => review.frontmatter.target_entry_id),
  ]);
  const dependentIds = uniqueSorted([
    ...dependencies.entryIds,
    ...dependencies.reviewIds,
    ...dependencies.regressionCaseIds,
  ]);
  const readyForProposal =
    blockers.length === 0 && (selectedStrategy !== 'revert' || revertBlockers.length === 0);

  return {
    targetHead: input.target.head,
    parentHead: input.parentHeads.length === 1 ? (input.parentHeads[0] ?? null) : null,
    currentHead: input.current.head,
    requestedStrategy: input.requestedStrategy,
    recommendedStrategy,
    selectedStrategy,
    targetIsAncestor: input.ancestry.isAncestor,
    historyScanTruncated: input.ancestry.truncated,
    historyCommitsInspected: input.ancestry.visitedCommits,
    targetChanges,
    laterModifiedArtifactIds,
    laterIntroducedDependencyIds,
    dependentEntryIds: dependencies.entryIds,
    dependentReviewIds: dependencies.reviewIds,
    dependentRegressionCaseIds: dependencies.regressionCaseIds,
    affectedEntryIds,
    blockers,
    revertBlockers,
    requiredActions: requiredActionsFor(
      selectedStrategy,
      targetChanges,
      laterModifiedArtifactIds,
      dependentIds,
      affectedEntryIds,
    ),
    historyRewrite: false,
    forcePush: false,
    atomicCommitRequired: true,
    readyForProposal,
  };
}

function generalBlockers(input: {
  readonly target: RepositorySnapshot;
  readonly parent: RepositorySnapshot | null;
  readonly parentHeads: readonly string[];
  readonly ancestry: RepairRevisionAncestry;
}): RepairImpactIssue[] {
  const blockers: RepairImpactIssue[] = [];
  if (input.ancestry.truncated) {
    blockers.push({ code: 'history-scan-limit-reached', ids: [input.target.head] });
  } else if (!input.ancestry.isAncestor) {
    blockers.push({ code: 'target-not-ancestor-of-current-head', ids: [input.target.head] });
  }
  if (input.parentHeads.length === 0) {
    blockers.push({ code: 'target-has-no-parent', ids: [input.target.head] });
  } else if (input.parentHeads.length > 1) {
    blockers.push({ code: 'merge-commit-repair-requires-manual-base', ids: input.parentHeads });
  } else if (input.parent === null) {
    blockers.push({ code: 'parent-snapshot-unavailable', ids: input.parentHeads });
  }
  return blockers;
}

function diffSnapshots(before: RepositorySnapshot, after: RepositorySnapshot): RepairArtifactChanges {
  return {
    entries: diffArtifacts(before.entries, after.entries, (entry) => entry.frontmatter.id),
    evidence: diffArtifacts(before.evidence, after.evidence, (card) => card.frontmatter.id),
    reviews: diffArtifacts(before.reviews, after.reviews, (review) => review.frontmatter.id),
    regressionCases: diffArtifacts(
      before.regressionCases ?? [],
      after.regressionCases ?? [],
      (testCase) => testCase.id,
    ),
  };
}

function diffArtifacts<T>(
  before: readonly T[],
  after: readonly T[],
  idOf: (artifact: T) => string,
): ArtifactChangeSet {
  const beforeById = new Map(before.map((artifact) => [idOf(artifact), artifact] as const));
  const afterById = new Map(after.map((artifact) => [idOf(artifact), artifact] as const));
  const ids = uniqueSorted([...beforeById.keys(), ...afterById.keys()]);
  return {
    created: ids.filter((id) => !beforeById.has(id) && afterById.has(id)),
    updated: ids.filter((id) => {
      const previous = beforeById.get(id);
      const current = afterById.get(id);
      return previous !== undefined && current !== undefined && !sameArtifact(previous, current);
    }),
    deleted: ids.filter((id) => beforeById.has(id) && !afterById.has(id)),
  };
}

function laterModifiedIds(
  target: RepositorySnapshot,
  current: RepositorySnapshot,
  changes: RepairArtifactChanges,
): readonly string[] {
  return uniqueSorted([
    ...modifiedChangedIds(target.entries, current.entries, allChangedIds(changes.entries), (entry) => entry.frontmatter.id),
    ...modifiedChangedIds(target.evidence, current.evidence, allChangedIds(changes.evidence), (card) => card.frontmatter.id),
    ...modifiedChangedIds(target.reviews, current.reviews, allChangedIds(changes.reviews), (review) => review.frontmatter.id),
    ...modifiedChangedIds(
      target.regressionCases ?? [],
      current.regressionCases ?? [],
      allChangedIds(changes.regressionCases),
      (testCase) => testCase.id,
    ),
  ]);
}

function modifiedChangedIds<T>(
  target: readonly T[],
  current: readonly T[],
  changedIds: readonly string[],
  idOf: (artifact: T) => string,
): readonly string[] {
  const targetById = new Map(target.map((artifact) => [idOf(artifact), artifact] as const));
  const currentById = new Map(current.map((artifact) => [idOf(artifact), artifact] as const));
  return changedIds.filter((id) => {
    const targetArtifact = targetById.get(id);
    const currentArtifact = currentById.get(id);
    if (targetArtifact === undefined || currentArtifact === undefined) {
      return targetArtifact !== currentArtifact;
    }
    return !sameArtifact(targetArtifact, currentArtifact);
  });
}

function artifactDependencies(
  current: RepositorySnapshot,
  changedEntryIds: ReadonlySet<string>,
  changedEvidenceIds: ReadonlySet<string>,
): {
  readonly entryIds: readonly string[];
  readonly reviewIds: readonly string[];
  readonly regressionCaseIds: readonly string[];
} {
  return {
    entryIds: referencingArtifactIds(
      current.entries,
      (entry) => entry.frontmatter.id,
      (entry) => entryReferences(entry, changedEntryIds, changedEvidenceIds),
      changedEntryIds,
    ),
    reviewIds: referencingArtifactIds(
      current.reviews,
      (review) => review.frontmatter.id,
      (review) => reviewReferences(review, changedEntryIds, changedEvidenceIds),
    ),
    regressionCaseIds: referencingArtifactIds(
      current.regressionCases ?? [],
      (testCase) => testCase.id,
      (testCase) => regressionReferences(testCase, changedEntryIds),
    ),
  };
}

function introducedArtifactDependenciesSinceTarget(
  target: RepositorySnapshot,
  current: RepositorySnapshot,
  changedEntryIds: ReadonlySet<string>,
  changedEvidenceIds: ReadonlySet<string>,
): {
  readonly entryIds: readonly string[];
  readonly reviewIds: readonly string[];
  readonly regressionCaseIds: readonly string[];
} {
  return {
    entryIds: introducedArtifactDependencies(
      target.entries,
      current.entries,
      (entry) => entry.frontmatter.id,
      (entry) => entryReferences(entry, changedEntryIds, changedEvidenceIds),
      changedEntryIds,
    ),
    reviewIds: introducedArtifactDependencies(
      target.reviews,
      current.reviews,
      (review) => review.frontmatter.id,
      (review) => reviewReferences(review, changedEntryIds, changedEvidenceIds),
    ),
    regressionCaseIds: introducedArtifactDependencies(
      target.regressionCases ?? [],
      current.regressionCases ?? [],
      (testCase) => testCase.id,
      (testCase) => regressionReferences(testCase, changedEntryIds),
    ),
  };
}

function referencingArtifactIds<T>(
  artifacts: readonly T[],
  idOf: (artifact: T) => string,
  references: (artifact: T) => readonly string[],
  excludedIds: ReadonlySet<string> = new Set(),
): readonly string[] {
  return artifacts
    .filter((artifact) => !excludedIds.has(idOf(artifact)) && references(artifact).length > 0)
    .map(idOf)
    .sort(compareText);
}

function introducedArtifactDependencies<T>(
  target: readonly T[],
  current: readonly T[],
  idOf: (artifact: T) => string,
  references: (artifact: T) => readonly string[],
  excludedIds: ReadonlySet<string> = new Set(),
): readonly string[] {
  const targetById = new Map(target.map((artifact) => [idOf(artifact), artifact] as const));
  return current
    .filter((artifact) => {
      const id = idOf(artifact);
      if (excludedIds.has(id)) return false;
      const currentReferences = references(artifact);
      if (currentReferences.length === 0) return false;
      const targetArtifact = targetById.get(id);
      const targetReferences = targetArtifact === undefined ? [] : references(targetArtifact);
      return currentReferences.some((reference) => !targetReferences.includes(reference));
    })
    .map(idOf)
    .sort(compareText);
}

function entryReferences(
  entry: KnowledgeEntry,
  changedEntryIds: ReadonlySet<string>,
  changedEvidenceIds: ReadonlySet<string>,
): readonly string[] {
  const entryReferences = [
    ...entry.frontmatter.relations.map((relation) => relation.target_id),
    ...entry.frontmatter.supersedes,
    ...entry.frontmatter.superseded_by,
  ]
    .filter((id) => changedEntryIds.has(id))
    .map((id) => `entry:${id}`);
  const evidenceReferences = entry.frontmatter.evidence_ids
    .filter((id) => changedEvidenceIds.has(id))
    .map((id) => `evidence:${id}`);
  return uniqueSorted([...entryReferences, ...evidenceReferences]);
}

function reviewReferences(
  review: ChallengeReview,
  changedEntryIds: ReadonlySet<string>,
  changedEvidenceIds: ReadonlySet<string>,
): readonly string[] {
  return uniqueSorted([
    ...(changedEntryIds.has(review.frontmatter.target_entry_id)
      ? [`entry:${review.frontmatter.target_entry_id}`]
      : []),
    ...review.frontmatter.evidence_ids
      .filter((id) => changedEvidenceIds.has(id))
      .map((id) => `evidence:${id}`),
  ]);
}

function regressionReferences(
  testCase: RetrievalRegressionCase,
  changedEntryIds: ReadonlySet<string>,
): readonly string[] {
  return uniqueSorted(
    [
      ...testCase.target_entry_ids,
      ...testCase.expected_entry_ids,
      ...testCase.forbidden_entry_ids,
    ]
      .filter((id) => changedEntryIds.has(id))
      .map((id) => `entry:${id}`),
  );
}

function requiredActionsFor(
  strategy: ConcreteRepairStrategy,
  changes: RepairArtifactChanges,
  laterModifiedIds: readonly string[],
  dependentIds: readonly string[],
  affectedEntryIds: readonly string[],
): readonly RepairImpactAction[] {
  const changedIds = allChangedArtifactIds(changes);
  const actions: RepairImpactAction[] = [
    { action: 'inspect-target-parent-managed-diff', ids: changedIds },
  ];
  if (strategy === 'revert') {
    actions.push({ action: 'author-inverse-state-with-current-timestamps', ids: changedIds });
  } else {
    actions.push({ action: 'author-forward-repair-from-current-head', ids: changedIds });
    if (laterModifiedIds.length > 0) {
      actions.push({ action: 'preserve-later-artifact-modifications', ids: laterModifiedIds });
    }
    if (dependentIds.length > 0) {
      actions.push({ action: 'repair-or-preserve-later-dependencies', ids: dependentIds });
    }
  }
  actions.push(
    { action: 'attach-retrieval-regression-cases', ids: affectedEntryIds },
    { action: 'validate-complete-resulting-snapshot-and-index', ids: affectedEntryIds },
    { action: 'submit-as-new-non-force-atomic-commit', ids: changedIds },
  );
  return actions;
}

function emptyChanges(): RepairArtifactChanges {
  const empty = (): ArtifactChangeSet => ({ created: [], updated: [], deleted: [] });
  return { entries: empty(), evidence: empty(), reviews: empty(), regressionCases: empty() };
}

function allChangedArtifactIds(changes: RepairArtifactChanges): readonly string[] {
  return uniqueSorted([
    ...allChangedIds(changes.entries),
    ...allChangedIds(changes.evidence),
    ...allChangedIds(changes.reviews),
    ...allChangedIds(changes.regressionCases),
  ]);
}

function allChangedIds(changes: ArtifactChangeSet): readonly string[] {
  return uniqueSorted([...changes.created, ...changes.updated, ...changes.deleted]);
}

function totalChangedArtifacts(changes: RepairArtifactChanges): number {
  return allChangedArtifactIds(changes).length;
}

function sameArtifact(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function compareIssue(left: RepairImpactIssue, right: RepairImpactIssue): number {
  return compareText(left.code, right.code);
}

function uniqueSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareText);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
