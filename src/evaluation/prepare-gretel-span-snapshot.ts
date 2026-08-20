import { lstat, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

import {
  buildGretelSpanSnapshot,
  parseGretelSpanSnapshot,
  readGretelParquetRows,
  verifyFileSha256,
  writeVerifiedSnapshot,
} from './gretel-span-snapshot.js';
import { parseExternalDatasetManifest } from './external-dataset-provenance.js';

const DATASET_ID = 'gretel-synthetic-pii-finance-multilingual';

async function main(): Promise<void> {
  const root = requiredAbsolutePath('EXTERNAL_DATASET_ROOT');
  const manifestRaw = await readFile(resolve(process.cwd(), 'evaluation/external-datasets.v1.json'), 'utf8');
  const manifest = parseExternalDatasetManifest(JSON.parse(manifestRaw) as unknown);
  const candidate = manifest.candidates.find((item) => item.id === DATASET_ID);
  if (
    candidate?.decision !== 'admit' ||
    candidate.source_artifact === null ||
    candidate.evaluation_snapshot === null
  ) {
    throw new Error('Gretel source and snapshot are not admitted for preparation.');
  }
  const input = safeResolve(root, candidate.source_artifact.relative_artifact_path);
  const output = safeResolve(root, candidate.evaluation_snapshot.relative_artifact_path);
  await verifyFileSha256(input, candidate.source_artifact.sha256, candidate.source_artifact.size_bytes);
  if (await fileExists(output)) {
    await verifyFileSha256(
      output,
      candidate.evaluation_snapshot.sha256,
      candidate.evaluation_snapshot.size_bytes,
    );
    const records = parseGretelSpanSnapshot(await readFile(output, 'utf8'));
    process.stdout.write(`${JSON.stringify({ schema_version: 1, record_count: records.length, bytes: candidate.evaluation_snapshot.size_bytes, sha256: candidate.evaluation_snapshot.sha256, reused: true })}\n`);
    return;
  }
  const records = buildGretelSpanSnapshot(await readGretelParquetRows(input));
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  const bytes = await writeVerifiedSnapshot(output, records, candidate.evaluation_snapshot.sha256);
  if (bytes !== candidate.evaluation_snapshot.size_bytes) {
    throw new Error('Generated Gretel snapshot size does not match the reviewed manifest.');
  }
  process.stdout.write(`${JSON.stringify({ schema_version: 1, record_count: records.length, bytes, sha256: candidate.evaluation_snapshot.sha256, reused: false })}\n`);
}

function requiredAbsolutePath(name: string): string {
  const value = process.env[name];
  if (!value?.startsWith('/')) throw new Error(`${name} must be an absolute path.`);
  return resolve(value);
}

function safeResolve(root: string, relativePath: string): string {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(resolvedRoot, relativePath);
  if (!resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error('External dataset path escapes its configured root.');
  }
  return resolvedPath;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === 'ENOENT') return false;
    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

main().catch(() => {
  process.stderr.write('Gretel snapshot preparation failed without exposing dataset content.\n');
  process.exitCode = 1;
});
