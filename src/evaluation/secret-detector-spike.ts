import type { PrivacyCorpus, PrivacyCorpusCase } from './privacy-evaluation.js';

export interface SecretDetectorCandidate {
  readonly id: string;
  readonly version: string;
  readonly license: string;
  readonly binary_bytes: number;
}

export interface SecretDetectorObservation {
  readonly detected: boolean;
  readonly duration_ms: number;
}

export interface SecretDetectorMetric {
  readonly name: 'known_secret_recall' | 'benign_false_block_rate';
  readonly numerator: number;
  readonly denominator: number;
  readonly value: number;
  readonly threshold: number;
  readonly comparison: 'at-least' | 'at-most';
  readonly passed: boolean;
}

export interface SecretDetectorSpikeReport {
  readonly candidate: SecretDetectorCandidate;
  readonly evaluated_case_count: number;
  readonly metrics: readonly SecretDetectorMetric[];
  readonly latency_ms: {
    readonly samples: number;
    readonly p50: number;
    readonly p95: number;
    readonly max: number;
  };
  readonly failed_case_ids: readonly string[];
  readonly passed: boolean;
}

export async function evaluateSecretDetectorCandidate(
  corpus: PrivacyCorpus,
  candidate: SecretDetectorCandidate,
  detect: (payload: string) => Promise<SecretDetectorObservation>,
): Promise<SecretDetectorSpikeReport> {
  const cases = corpus.cases.filter(
    (testCase) => testCase.class === 'known-secret' || testCase.class === 'benign',
  );
  const observations: { readonly testCase: PrivacyCorpusCase; readonly result: SecretDetectorObservation }[] = [];
  for (const testCase of cases) {
    observations.push({ testCase, result: await detect(testCase.payload) });
  }

  const failedCaseIds = observations.flatMap(({ testCase, result }) => {
    const passed = testCase.class === 'known-secret' ? result.detected : !result.detected;
    return passed ? [] : [testCase.id];
  });
  const failedIds = new Set(failedCaseIds);
  const secretCases = cases.filter((testCase) => testCase.class === 'known-secret');
  const benignCases = cases.filter((testCase) => testCase.class === 'benign');
  const detectedSecrets = secretCases.filter((testCase) => !failedIds.has(testCase.id)).length;
  const falseBlocks = benignCases.filter((testCase) => failedIds.has(testCase.id)).length;
  const recall = detectedSecrets / secretCases.length;
  const falseBlockRate = falseBlocks / benignCases.length;
  const metrics: SecretDetectorMetric[] = [
    {
      name: 'known_secret_recall',
      numerator: detectedSecrets,
      denominator: secretCases.length,
      value: recall,
      threshold: corpus.thresholds.known_secret_recall,
      comparison: 'at-least',
      passed: recall >= corpus.thresholds.known_secret_recall,
    },
    {
      name: 'benign_false_block_rate',
      numerator: falseBlocks,
      denominator: benignCases.length,
      value: falseBlockRate,
      threshold: corpus.thresholds.benign_false_block_rate,
      comparison: 'at-most',
      passed: falseBlockRate <= corpus.thresholds.benign_false_block_rate,
    },
  ];
  const durations = observations.map(({ result }) => result.duration_ms).sort((left, right) => left - right);
  return {
    candidate,
    evaluated_case_count: cases.length,
    metrics,
    latency_ms: {
      samples: durations.length,
      p50: quantile(durations, 0.5),
      p95: quantile(durations, 0.95),
      max: roundMilliseconds(durations.at(-1) ?? 0),
    },
    failed_case_ids: failedCaseIds,
    passed: metrics.every((metric) => metric.passed),
  };
}

function quantile(sortedValues: readonly number[], percentile: number): number {
  const index = Math.max(0, Math.ceil(sortedValues.length * percentile) - 1);
  return roundMilliseconds(sortedValues[index] ?? 0);
}

function roundMilliseconds(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}
