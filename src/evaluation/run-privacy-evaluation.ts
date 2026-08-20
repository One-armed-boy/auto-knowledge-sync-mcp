import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { BasicPrivacyScanner } from '../adapters/security/basic-privacy-scanner.js';
import {
  digestPrivacyCorpus,
  evaluatePrivacyCorpus,
  parsePrivacyCorpus,
} from './privacy-evaluation.js';

const corpusPath = resolve(process.cwd(), 'evaluation/corpus/privacy.v1.json');
const expectedReportPath = resolve(process.cwd(), 'evaluation/results/privacy-baseline.v1.json');

async function main(): Promise<void> {
  const rawCorpus = await readFile(corpusPath, 'utf8');
  const corpus = parsePrivacyCorpus(JSON.parse(rawCorpus) as unknown);
  const report = await evaluatePrivacyCorpus(
    new BasicPrivacyScanner(),
    corpus,
    digestPrivacyCorpus(rawCorpus),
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
