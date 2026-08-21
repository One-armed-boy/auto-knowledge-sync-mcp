import type { RetrievalRegressionCase, SearchHit } from '../domain/types.js';
import type { SearchIndex } from '../ports/search-index.js';

export interface RetrievalRegressionCaseResult {
  readonly caseId: string;
  readonly expectedFound: readonly string[];
  readonly expectedMissing: readonly string[];
  readonly forbiddenReturned: readonly string[];
  readonly passed: boolean;
}

export interface RetrievalRegressionReport {
  readonly cases: number;
  readonly passed: number;
  readonly failedCaseIds: readonly string[];
  readonly results: readonly RetrievalRegressionCaseResult[];
}

export async function evaluateRetrievalRegressionCases(
  index: SearchIndex,
  cases: readonly RetrievalRegressionCase[],
  asOf: string,
): Promise<RetrievalRegressionReport> {
  const results: RetrievalRegressionCaseResult[] = [];
  for (const testCase of cases) {
    const hits = await index.search({
      query: testCase.query,
      limit: 5,
      statuses: testCase.statuses,
      knowledgeTypes: testCase.knowledge_types,
      versionContext: testCase.version_context,
      includeDeprecated: testCase.include_deprecated,
      includeContradictions: testCase.include_contradictions,
      intent: testCase.intent,
      tokenBudget: 4_000,
      asOf,
    });
    results.push(evaluateCase(testCase, hits));
  }
  const failedCaseIds = results.filter((result) => !result.passed).map((result) => result.caseId);
  return {
    cases: results.length,
    passed: results.filter((result) => result.passed).length,
    failedCaseIds,
    results,
  };
}

function evaluateCase(
  testCase: RetrievalRegressionCase,
  hits: readonly SearchHit[],
): RetrievalRegressionCaseResult {
  const hitIds = new Set(hits.map((hit) => hit.entryId));
  const expectedFound = testCase.expected_entry_ids.filter((id) => hitIds.has(id));
  const expectedMissing = testCase.expected_entry_ids.filter((id) => !hitIds.has(id));
  const forbiddenReturned = testCase.forbidden_entry_ids.filter((id) => hitIds.has(id));
  return {
    caseId: testCase.id,
    expectedFound,
    expectedMissing,
    forbiddenReturned,
    passed: expectedMissing.length === 0 && forbiddenReturned.length === 0,
  };
}
