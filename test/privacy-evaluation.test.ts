import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import {
  digestPrivacyCorpus,
  digestPrivacyCorpusParts,
  evaluatePrivacyCorpus,
  extendPrivacyCorpus,
  extendPrivacyCorpusWithPolicy,
  parsePrivacyCorpus,
  parsePrivacyCorpusExtension,
  parsePrivacyPolicyExtension,
} from '../src/evaluation/privacy-evaluation.js';
import type { PrivacyScanner } from '../src/ports/privacy-scanner.js';

const baseCorpusPath = resolve(process.cwd(), 'evaluation/corpus/privacy.v1.json');
const extensionCorpusPath = resolve(
  process.cwd(),
  'evaluation/corpus/privacy-extension.v2.json',
);
const policyExtensionPath = resolve(
  process.cwd(),
  'evaluation/corpus/privacy-policy-extension.v3.json',
);
const expectedReportPath = resolve(process.cwd(), 'evaluation/results/privacy-baseline.v3.json');

async function currentCorpus() {
  const rawBase = await readFile(baseCorpusPath, 'utf8');
  const [rawExtension, rawPolicyExtension] = await Promise.all([
    readFile(extensionCorpusPath, 'utf8'),
    readFile(policyExtensionPath, 'utf8'),
  ]);
  const base = parsePrivacyCorpus(JSON.parse(rawBase) as unknown);
  const extension = parsePrivacyCorpusExtension(JSON.parse(rawExtension) as unknown);
  const versionTwo = extendPrivacyCorpus(base, extension, digestPrivacyCorpus(rawBase));
  const policyExtension = parsePrivacyPolicyExtension(
    JSON.parse(rawPolicyExtension) as unknown,
  );
  return {
    corpus: extendPrivacyCorpusWithPolicy(
      versionTwo,
      policyExtension,
      digestPrivacyCorpusParts([rawBase, rawExtension]),
    ),
    digest: digestPrivacyCorpusParts([rawBase, rawExtension, rawPolicyExtension]),
  };
}

describe('privacy evaluation', () => {
  it('meets every release threshold and matches the reviewed deterministic report', async () => {
    const { corpus, digest } = await currentCorpus();
    const expectedReport = JSON.parse(await readFile(expectedReportPath, 'utf8')) as unknown;

    await expect(
      evaluatePrivacyCorpus(new BasicPrivacyScanner(), corpus, digest),
    ).resolves.toEqual(expectedReport);
  });

  it('reports only safe IDs and categories when detector cases fail', async () => {
    const { corpus, digest } = await currentCorpus();
    const scanner: PrivacyScanner = { scan: () => Promise.resolve([]) };
    const report = await evaluatePrivacyCorpus(scanner, corpus, digest);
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
    const rawCorpus = await readFile(baseCorpusPath, 'utf8');
    const corpus = JSON.parse(rawCorpus) as { thresholds: { known_secret_recall: number } };
    corpus.thresholds.known_secret_recall = 0;

    expect(() => parsePrivacyCorpus(corpus)).toThrow();
  });

  it('pins extensions to the exact base and rejects weakened expansion thresholds', async () => {
    const rawBase = await readFile(baseCorpusPath, 'utf8');
    const rawExtension = await readFile(extensionCorpusPath, 'utf8');
    const base = parsePrivacyCorpus(JSON.parse(rawBase) as unknown);
    const extensionValue = JSON.parse(rawExtension) as {
      extends: { corpus_sha256: string };
      thresholds: { multi_language_clone_block_rate: number };
    };
    const extension = parsePrivacyCorpusExtension(extensionValue);

    expect(() => extendPrivacyCorpus(base, extension, '0'.repeat(64))).toThrow(/exact reviewed/u);
    extensionValue.thresholds.multi_language_clone_block_rate = 0.5;
    expect(() => parsePrivacyCorpusExtension(extensionValue)).toThrow();

    const missingLanguageLane = JSON.parse(rawExtension) as {
      cases: { language?: string; dimension?: string }[];
    };
    missingLanguageLane.cases = missingLanguageLane.cases.filter(
      (testCase) =>
        !(
          testCase.language === 'ja' &&
          testCase.dimension === 'multilingual-semantic-identifier'
        ),
    );
    expect(() => parsePrivacyCorpusExtension(missingLanguageLane)).toThrow(/ja cases/u);
  });

  it('pins the cloud policy extension and rejects malformed policy lanes', async () => {
    const [rawBase, rawExtension, rawPolicyExtension] = await Promise.all([
      readFile(baseCorpusPath, 'utf8'),
      readFile(extensionCorpusPath, 'utf8'),
      readFile(policyExtensionPath, 'utf8'),
    ]);
    const base = parsePrivacyCorpus(JSON.parse(rawBase) as unknown);
    const extension = parsePrivacyCorpusExtension(JSON.parse(rawExtension) as unknown);
    const versionTwo = extendPrivacyCorpus(base, extension, digestPrivacyCorpus(rawBase));
    const policyValue = JSON.parse(rawPolicyExtension) as {
      extends: { corpus_sha256: string };
      cases: { policy_dimension?: string; class: string }[];
    };
    const policy = parsePrivacyPolicyExtension(policyValue);

    expect(() => extendPrivacyCorpusWithPolicy(versionTwo, policy, '0'.repeat(64))).toThrow(
      /exact reviewed/u,
    );
    policyValue.cases[0] = {
      ...policyValue.cases[0],
      class: 'benign',
    };
    expect(() => parsePrivacyPolicyExtension(policyValue)).toThrow();
  });
});
