import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { BasicPrivacyScanner } from '../adapters/security/basic-privacy-scanner.js';
import {
  digestPrivacyCorpus,
  digestPrivacyCorpusParts,
  evaluatePrivacyCorpus,
  extendPrivacyCorpus,
  extendPrivacyCorpusWithPolicy,
  parsePrivacyCorpus,
  parsePrivacyCorpusExtension,
  parsePrivacyPolicyExtension,
} from './privacy-evaluation.js';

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

async function main(): Promise<void> {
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
  const corpus = extendPrivacyCorpusWithPolicy(
    versionTwo,
    policyExtension,
    digestPrivacyCorpusParts([rawBase, rawExtension]),
  );
  const report = await evaluatePrivacyCorpus(
    new BasicPrivacyScanner(),
    corpus,
    digestPrivacyCorpusParts([rawBase, rawExtension, rawPolicyExtension]),
  );
  const expectedReport = JSON.parse(await readFile(expectedReportPath, 'utf8')) as unknown;

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) {
    throw new Error('Privacy evaluation did not meet its configured release thresholds.');
  }
  if (!isDeepStrictEqual(report, expectedReport)) {
    throw new Error(
      'Privacy evaluation differs from the versioned baseline report. Review and update it explicitly.',
    );
  }
}

main().catch(() => {
  process.stderr.write('Privacy evaluation failed without exposing corpus content.\n');
  process.exitCode = 1;
});
