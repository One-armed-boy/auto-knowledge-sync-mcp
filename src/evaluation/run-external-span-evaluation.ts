import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

import { evaluateExternalSpanBaseline } from './external-span-evaluation.js';
import { parseExternalDatasetManifest } from './external-dataset-provenance.js';
import { parseGretelSpanSnapshot, verifyFileSha256 } from './gretel-span-snapshot.js';

const DATASET_ID = 'gretel-synthetic-pii-finance-multilingual';

async function main(): Promise<void> {
  const root = process.env.EXTERNAL_DATASET_ROOT;
  if (!root?.startsWith('/')) throw new Error('EXTERNAL_DATASET_ROOT must be an absolute path.');
  const manifestRaw = await readFile(resolve(process.cwd(), 'evaluation/external-datasets.v1.json'), 'utf8');
  const manifest = parseExternalDatasetManifest(JSON.parse(manifestRaw) as unknown);
  const candidate = manifest.candidates.find((item) => item.id === DATASET_ID);
  if (candidate?.decision !== 'admit' || candidate.evaluation_snapshot === null) {
    throw new Error('Gretel external span snapshot is not admitted for execution.');
  }
  const snapshotPath = safeResolve(root, candidate.evaluation_snapshot.relative_artifact_path);
  await verifyFileSha256(
    snapshotPath,
    candidate.evaluation_snapshot.sha256,
    candidate.evaluation_snapshot.size_bytes,
  );
  const records = parseGretelSpanSnapshot(await readFile(snapshotPath, 'utf8'));
  if (records.length !== candidate.evaluation_snapshot.record_count) {
    throw new Error('External span snapshot record count does not match its manifest.');
  }
  const report = evaluateExternalSpanBaseline(records);
  process.stdout.write(`${JSON.stringify({
    dataset: {
      id: candidate.id,
      upstream_revision: candidate.upstream_revision,
      source_sha256: candidate.source_artifact?.sha256,
      snapshot_sha256: candidate.evaluation_snapshot.sha256,
      license: candidate.license,
      synthetic: candidate.origin === 'synthetic',
    },
    ...report,
    interpretation: {
      security_gate: false,
      unmatched_detector_spans_are_false_positives: false,
      reason: 'This synthetic corpus is an exploratory span baseline and its upstream card acknowledges possible missing or incorrect labels.',
    },
  }, null, 2)}\n`);
}

function safeResolve(root: string, relativePath: string): string {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(resolvedRoot, relativePath);
  if (!resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error('External dataset path escapes its configured root.');
  }
  return resolvedPath;
}

main().catch(() => {
  process.stderr.write('External span evaluation failed without exposing dataset content.\n');
  process.exitCode = 1;
});
