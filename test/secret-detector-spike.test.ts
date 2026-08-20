import { describe, expect, it } from 'vitest';

import { parsePrivacyCorpus } from '../src/evaluation/privacy-evaluation.js';
import { evaluateSecretDetectorCandidate } from '../src/evaluation/secret-detector-spike.js';

describe('secret detector spike', () => {
  it('computes safe candidate metrics without retaining payloads', async () => {
    const corpus = parsePrivacyCorpus({
      schema_version: 1,
      corpus_id: 'spike-test.v1',
      description: 'A complete synthetic corpus for the candidate evaluator.',
      thresholds: {
        known_secret_recall: 1,
        sensitive_identifier_recall: 0.99,
        clone_mutation_block_rate: 1,
        benign_false_block_rate: 0.05,
      },
      cases: [
        {
          id: 'secret-case',
          class: 'known-secret',
          payload: 'synthetic-secret-payload',
          expected_category: 'synthetic',
        },
        {
          id: 'identifier-case',
          class: 'sensitive-identifier',
          payload: 'synthetic-identifier-payload',
          expected_category: 'synthetic',
        },
        {
          id: 'clone-case',
          class: 'clone-mutation',
          payload: '```ts\nconst value = source.read();\nconst next = value + 1;\nsource.write(next);\n```',
          expected_category: 'source-code-clone',
          contained_source_code: true,
          private_comparison_fragments: [
            'const record = store.read(); const changed = record + 1; store.write(changed);',
          ],
        },
        {
          id: 'benign-case',
          class: 'benign',
          payload: 'synthetic-benign-payload',
        },
      ],
    });
    const report = await evaluateSecretDetectorCandidate(
      corpus,
      { id: 'candidate', version: '1.0.0', license: 'MIT', binary_bytes: 100 },
      (payload) => Promise.resolve({ detected: payload.includes('secret'), duration_ms: 1.23456 }),
    );

    expect(report.passed).toBe(true);
    expect(report.evaluated_case_count).toBe(2);
    expect(report.latency_ms).toEqual({ samples: 2, p50: 1.235, p95: 1.235, max: 1.235 });
    expect(JSON.stringify(report)).not.toContain('synthetic-secret-payload');
  });
});
