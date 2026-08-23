import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  matchVersionConstraint,
  parseVersionConstraint,
} from '../domain/version-constraint.js';

interface EvaluationCase {
  readonly id: string;
  readonly constraint: string;
  readonly version: string;
  readonly parseable: boolean;
  readonly compatible: boolean | null;
}

interface EvaluationCorpus {
  readonly schema_version: 1;
  readonly evaluation_id: string;
  readonly cases: readonly EvaluationCase[];
}

function main(): void {
  const corpusPath = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../evaluation/corpus/version-constraints.v1.json',
  );
  const bytes = readFileSync(corpusPath);
  const corpus = parseCorpus(JSON.parse(bytes.toString()) as unknown);
  const failures = corpus.cases.flatMap((testCase) => {
    const parseable = parseVersionConstraint(testCase.constraint) !== undefined;
    const compatible = matchVersionConstraint(testCase.constraint, testCase.version);
    return parseable === testCase.parseable && compatible === testCase.compatible
      ? []
      : [testCase.id];
  });
  const report = {
    schema_version: 1,
    evaluation_id: corpus.evaluation_id,
    corpus_sha256: createHash('sha256').update(bytes).digest('hex'),
    cases: corpus.cases.length,
    failures,
    gate: { all_expected_parse_and_compatibility_results_match: failures.length === 0 },
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (failures.length > 0) process.exitCode = 1;
}

function parseCorpus(value: unknown): EvaluationCorpus {
  if (typeof value !== 'object' || value === null) throw new Error('Corpus must be an object.');
  const corpus = value as Partial<EvaluationCorpus>;
  if (
    corpus.schema_version !== 1 ||
    typeof corpus.evaluation_id !== 'string' ||
    !Array.isArray(corpus.cases)
  ) {
    throw new Error('Version constraint corpus metadata is invalid.');
  }
  const ids = new Set<string>();
  const cases: EvaluationCase[] = [];
  for (const rawCase of corpus.cases as readonly unknown[]) {
    if (typeof rawCase !== 'object' || rawCase === null) {
      throw new Error('Version constraint corpus case is invalid or duplicated.');
    }
    const testCase = rawCase as Readonly<Record<string, unknown>>;
    const compatible = testCase.compatible;
    if (
      typeof testCase.id !== 'string' ||
      ids.has(testCase.id) ||
      typeof testCase.constraint !== 'string' ||
      typeof testCase.version !== 'string' ||
      typeof testCase.parseable !== 'boolean' ||
      (compatible !== true && compatible !== false && compatible !== null)
    ) {
      throw new Error('Version constraint corpus case is invalid or duplicated.');
    }
    ids.add(testCase.id);
    cases.push({
      id: testCase.id,
      constraint: testCase.constraint,
      version: testCase.version,
      parseable: testCase.parseable,
      compatible,
    });
  }
  return {
    schema_version: 1,
    evaluation_id: corpus.evaluation_id,
    cases,
  };
}

main();
