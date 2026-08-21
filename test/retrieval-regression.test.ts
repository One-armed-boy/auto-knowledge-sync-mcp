import { describe, expect, it } from 'vitest';

import { InMemorySearchIndex } from '../src/adapters/memory/in-memory-search-index.js';
import { evaluateRetrievalRegressionCases } from '../src/evaluation/retrieval-regression.js';
import { ENTRY_ID, validEntry, validRegressionCase } from './fixtures.js';

describe('retrieval regression cases', () => {
  it('passes a case bound to the entry that remains retrievable after a commit', async () => {
    const index = new InMemorySearchIndex();
    await index.sync('regression-head', [validEntry()]);
    const report = await evaluateRetrievalRegressionCases(
      index,
      [validRegressionCase()],
      '2026-08-20T12:00:00.000Z',
    );

    expect(report).toMatchObject({ cases: 1, passed: 1, failedCaseIds: [] });
    expect(report.results[0]).toMatchObject({ caseId: validRegressionCase().id, expectedFound: [ENTRY_ID] });
  });

  it('reports missing expected results without exposing query or document content', async () => {
    const index = new InMemorySearchIndex();
    await index.sync('regression-head', [validEntry()]);
    const report = await evaluateRetrievalRegressionCases(
      index,
      [validRegressionCase({ query: 'zzzz nonexistent qword' })],
      '2026-08-20T12:00:00.000Z',
    );

    expect(report).toMatchObject({ cases: 1, passed: 0, failedCaseIds: [validRegressionCase().id] });
    expect(JSON.stringify(report)).not.toContain('zzzz nonexistent qword');
    expect(JSON.stringify(report)).not.toContain(validEntry().markdownBody);
  });
});
