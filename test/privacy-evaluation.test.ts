import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import {
  digestPrivacyCorpus,
  evaluatePrivacyCorpus,
  parsePrivacyCorpus,
} from '../src/evaluation/privacy-evaluation.js';
import type { PrivacyScanner } from '../src/ports/privacy-scanner.js';

const corpusPath = resolve(process.cwd(), 'evaluation/corpus/privacy.v1.json');
const expectedReportPath = resolve(process.cwd(), 'evaluation/results/privacy-baseline.v1.json');

describe('privacy evaluation', () => {
  it('meets every release threshold and matches the reviewed deterministic report', async () => {
    const rawCorpus = await readFile(corpusPath, 'utf8');
    const corpus = parsePrivacyCorpus(JSON.parse(rawCorpus) as unknown);
    const expectedReport = JSON.parse(await readFile(expectedReportPath, 'utf8')) as unknown;

    await expect(
      evaluatePrivacyCorpus(new BasicPrivacyScanner(), corpus, digestPrivacyCorpus(rawCorpus)),
    ).resolves.toEqual(expectedReport);
  });

  it('reports only safe IDs and categories when detector cases fail', async () => {
    const rawCorpus = await readFile(corpusPath, 'utf8');
    const corpus = parsePrivacyCorpus(JSON.parse(rawCorpus) as unknown);
    const scanner: PrivacyScanner = { scan: () => Promise.resolve([]) };
    const report = await evaluatePrivacyCorpus(scanner, corpus, digestPrivacyCorpus(rawCorpus));
    const serialized = JSON.stringify(report);

    expect(report.passed).toBe(false);
    expect(report.failures.length).toBe(
      corpus.cases.filter((testCase) => testCase.class !== 'benign').length,
    );
    for (const testCase of corpus.cases) {
      expect(serialized).not.toContain(testCase.payload);
    }
  });

  it('rejects duplicate IDs and incomplete metric classes', () => {
    expect(() =>
      parsePrivacyCorpus({
        schema_version: 1,
        corpus_id: 'invalid.v1',
        description: 'An intentionally incomplete synthetic evaluation corpus.',
        thresholds: {
          known_secret_recall: 1,
          sensitive_identifier_recall: 0.99,
          clone_mutation_block_rate: 1,
          benign_false_block_rate: 0.05,
        },
        cases: [
          {
            id: 'duplicate-case',
            class: 'benign',
            payload: 'first benign value',
          },
          {
            id: 'duplicate-case',
            class: 'benign',
            payload: 'second benign value',
          },
        ],
      }),
    ).toThrow();
  });

  it('rejects attempts to weaken the release thresholds', async () => {
    const rawCorpus = await readFile(corpusPath, 'utf8');
    const corpus = JSON.parse(rawCorpus) as { thresholds: { known_secret_recall: number } };
    corpus.thresholds.known_secret_recall = 0;

    expect(() => parsePrivacyCorpus(corpus)).toThrow();
  });
});
