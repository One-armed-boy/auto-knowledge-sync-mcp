import { AppError } from './errors.js';
import type {
  KnowledgeEntry,
  RepositorySnapshot,
  RetrievalRegressionCase,
} from './types.js';

interface Finding {
  readonly category: string;
  readonly path?: string;
}

export function validateRetrievalRegressionCases(
  snapshot: RepositorySnapshot,
  cases: readonly RetrievalRegressionCase[],
  changedEntryIds: readonly string[],
): void {
  const findings: Finding[] = [];
  const existingCases = new Map(
    (snapshot.regressionCases ?? []).map((testCase) => [testCase.id, testCase] as const),
  );
  const entryIds = new Set(snapshot.entries.map((entry) => entry.frontmatter.id));
  const changedIds = new Set(changedEntryIds);
  const caseIds = new Set<string>();
  for (const testCase of cases) {
    if (caseIds.has(testCase.id)) {
      findings.push({ category: 'duplicate-regression-case-id', path: testCase.id });
    }
    caseIds.add(testCase.id);
    if (testCase.target_entry_ids.length === 0) {
      findings.push({ category: 'regression-case-target-required', path: `${testCase.id}:target_entry_ids` });
    }
    if (!testCase.target_entry_ids.some((id) => changedIds.has(id))) {
      findings.push({ category: 'regression-case-not-bound-to-commit', path: testCase.id });
    }
    if (!testCase.expected_entry_ids.some((id) => testCase.target_entry_ids.includes(id))) {
      findings.push({ category: 'regression-case-expected-target-required', path: testCase.id });
    }
    for (const id of [
      ...testCase.target_entry_ids,
      ...testCase.expected_entry_ids,
      ...testCase.forbidden_entry_ids,
    ]) {
      if (!entryIds.has(id)) findings.push({ category: 'regression-case-entry-not-found', path: `${testCase.id}:${id}` });
    }
    const previous = existingCases.get(testCase.id);
    if (previous !== undefined) {
      if (testCase.created_at !== previous.created_at) {
        findings.push({ category: 'regression-case-created-at-immutable', path: `${testCase.id}:created_at` });
      }
      if (Date.parse(testCase.updated_at) < Date.parse(previous.updated_at)) {
        findings.push({ category: 'regression-case-updated-at-regression', path: `${testCase.id}:updated_at` });
      }
    }
  }
  if (findings.length === 0) return;
  throw new AppError(
    'INCOMPLETE_ENTRY',
    'The retrieval regression case does not satisfy the commit binding contract.',
    false,
    'Attach each case to a changed entry and use only existing resulting entry IDs.',
    findings,
  );
}

export function resultingSnapshotWithRegressionCases(
  snapshot: RepositorySnapshot,
  entries: readonly KnowledgeEntry[],
  cases: readonly RetrievalRegressionCase[],
): RepositorySnapshot {
  const submittedIds = new Set(entries.map((entry) => entry.frontmatter.id));
  const submittedCaseIds = new Set(cases.map((testCase) => testCase.id));
  return {
    head: snapshot.head,
    entries: [
      ...snapshot.entries.filter((entry) => !submittedIds.has(entry.frontmatter.id)),
      ...entries,
    ],
    evidence: snapshot.evidence,
    reviews: snapshot.reviews,
    regressionCases: [
      ...(snapshot.regressionCases ?? []).filter((testCase) => !submittedCaseIds.has(testCase.id)),
      ...cases,
    ],
  };
}
