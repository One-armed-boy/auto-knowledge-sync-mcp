import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { executableDatasetCandidates, parseExternalDatasetManifest } from '../src/evaluation/external-dataset-provenance.js';

describe('external dataset provenance', () => {
  it('keeps reviewed payloads external and non-executable until snapshot hashing', async () => {
    const path = resolve(process.cwd(), 'evaluation/external-datasets.v1.json');
    const manifest = parseExternalDatasetManifest(JSON.parse(await readFile(path, 'utf8')) as unknown);
    expect(manifest.candidates).toHaveLength(5);
    expect(manifest.candidates.filter((candidate) => candidate.decision === 'admit').map((candidate) => candidate.id)).toEqual([
      'gretel-synthetic-pii-finance-multilingual',
      'dataiku-kiji-pii-training-data',
    ]);
    expect(executableDatasetCandidates(manifest)).toEqual([]);
  });

  it('rejects executable snapshots on non-admitted datasets', () => {
    expect(() => parseExternalDatasetManifest({
      schema_version: 1,
      reviewed_at: '2026-08-20',
      policy: {
        dataset_payload_location: 'external-only',
        require_immutable_revision: true,
        require_snapshot_sha256_before_evaluation: true,
        require_synthetic_or_public_provenance: true,
        default_commercial_compatible_licenses: ['Apache-2.0'],
      },
      candidates: [{
        id: 'restricted-example', title: 'Restricted example', canonical_url: 'https://example.com/dataset',
        upstream_revision: 'a'.repeat(40), license: 'CC-BY-NC-4.0', origin: 'synthetic', languages: ['en'],
        annotation: 'character-spans', decision: 'reject', decision_reason: 'The license is not suitable for the default commercial workplace path.',
        payload_checked_in: false,
        evaluation_snapshot: { relative_artifact_path: 'sample.jsonl', sha256: 'b'.repeat(64), record_count: 10 },
      }],
    })).toThrow();
  });
});
