import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { BasicPrivacyScanner } from '../adapters/security/basic-privacy-scanner.js';
import {
  digestPrivacyCorpus,
  digestPrivacyCorpusParts,
  evaluatePrivacyCorpus,
  extendPrivacyCorpus,
  parsePrivacyCorpus,
  parsePrivacyCorpusExtension,
} from './privacy-evaluation.js';

const baseCorpusPath = resolve(process.cwd(), 'evaluation/corpus/privacy.v1.json');
const extensionCorpusPath = resolve(
  process.cwd(),
  'evaluation/corpus/privacy-extension.v2.json',
);
const expectedReportPath = resolve(process.cwd(), 'evaluation/results/privacy-baseline.v2.json');

async function main(): Promise<void> {
  const rawBase = await readFile(baseCorpusPath, 'utf8');
  const rawExtension = await readFile(extensionCorpusPath, 'utf8');
  const base = parsePrivacyCorpus(JSON.parse(rawBase) as unknown);
  const extension = parsePrivacyCorpusExtension(JSON.parse(rawExtension) as unknown);
  const corpus = extendPrivacyCorpus(base, extension, digestPrivacyCorpus(rawBase));
  const report = await evaluatePrivacyCorpus(
    new BasicPrivacyScanner(),
    corpus,
    digestPrivacyCorpusParts([rawBase, rawExtension]),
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
