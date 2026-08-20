import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

import { parseExternalDatasetManifest } from './external-dataset-provenance.js';
import { digestExternalArtifact, parseGretelSpanSnapshot, verifyFileSha256 } from './gretel-span-snapshot.js';
import { parseLocalNerManifest, readLocalNerPredictions } from './local-ner-provenance.js';
import { evaluateLocalNerSpanCandidate } from './local-ner-span-evaluation.js';

const DATASET_ID = 'gretel-synthetic-pii-finance-multilingual';

async function main(): Promise<void> {
  const root = process.env.EXTERNAL_DATASET_ROOT;
  const predictionsPath = process.env.LOCAL_NER_PREDICTIONS;
  if (!root?.startsWith('/') || !predictionsPath?.startsWith('/')) {
    throw new Error('External dataset root and prediction path must be absolute.');
  }
  const externalManifest = parseExternalDatasetManifest(JSON.parse(
    await readFile(resolve(process.cwd(), 'evaluation/external-datasets.v1.json'), 'utf8'),
  ) as unknown);
  const localManifest = parseLocalNerManifest(JSON.parse(
    await readFile(resolve(process.cwd(), 'evaluation/local-ner-candidates.v1.json'), 'utf8'),
  ) as unknown);
  const dataset = externalManifest.candidates.find((candidate) => candidate.id === DATASET_ID);
  if (dataset?.decision !== 'admit' || dataset.evaluation_snapshot === null) {
    throw new Error('Gretel evaluation snapshot is not admitted.');
  }
  const snapshotPath = safeResolve(root, dataset.evaluation_snapshot.relative_artifact_path);
  await verifyFileSha256(snapshotPath, dataset.evaluation_snapshot.sha256, dataset.evaluation_snapshot.size_bytes);
  const records = parseGretelSpanSnapshot(await readFile(snapshotPath, 'utf8'));
  const predictions = await readLocalNerPredictions(predictionsPath);
  const predictionRaw = await readFile(predictionsPath);
  const candidate = localManifest.candidates.find((item) => item.id === localManifest.selected_candidate);
  const runtime = localManifest.evaluated_runtime;
  if (
    candidate?.upstream_revision !== predictions.model_revision || predictions.records.length !== records.length ||
    predictions.runtime.python !== runtime.python || predictions.runtime.gliner2 !== runtime.gliner2 ||
    predictions.runtime.transformers !== runtime.transformers || predictions.runtime.torch !== runtime.torch ||
    predictions.runtime.threads !== 4 || predictions.runtime.batch_size !== 1 || predictions.threshold !== 0.5
  ) {
    throw new Error('Local NER predictions do not match pinned evaluation inputs.');
  }
  process.stdout.write(`${JSON.stringify({
    dataset: {
      id: dataset.id,
      snapshot_sha256: dataset.evaluation_snapshot.sha256,
      license: dataset.license,
    },
    candidate: {
      id: candidate.id,
      upstream_revision: candidate.upstream_revision,
      license: candidate.license,
      decision: candidate.decision,
      threshold: predictions.threshold,
    },
    derived_prediction: {
      sha256: digestExternalArtifact(predictionRaw),
      size_bytes: predictionRaw.byteLength,
      payload_checked_in: false,
      contains_source_text_or_values: false,
    },
    measurement_environment: localManifest.evaluated_runtime,
    runtime: predictions.runtime,
    ...evaluateLocalNerSpanCandidate(records, predictions),
    interpretation: {
      security_gate: false,
      unmatched_prediction_spans_are_false_positives: false,
      unsupported_snapshot_languages: ['sv'],
    },
  }, null, 2)}\n`);
}

function safeResolve(root: string, relativePath: string): string {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(resolvedRoot, relativePath);
  if (!resolvedPath.startsWith(`${resolvedRoot}${sep}`)) throw new Error('External dataset path escapes its root.');
  return resolvedPath;
}

main().catch(() => {
  process.stderr.write('Local NER span evaluation failed without exposing dataset content.\n');
  process.exitCode = 1;
});
