import { describe, expect, it } from 'vitest';

import { deriveCacheIdentity } from '../src/adapters/cache/cache-identity.js';
import { RepositoryMigrationRunner } from '../src/adapters/github/repository-migrations.js';
import type { RepositoryManifest } from '../src/adapters/github/repository-manifest.js';

const MANIFEST: RepositoryManifest = {
  repository_id: '018f1e50-7a2b-7c3d-8e4f-0123456789ab',
  repository_schema_version: 1,
  minimum_reader_version: '0.2.0',
  minimum_writer_version: '0.2.0',
  initialized_at: '2026-08-20T12:00:00.000Z',
  last_migration_id: null,
};

describe('migration and cache identity', () => {
  it('accepts the current empty ledger and rejects manifest/ledger drift', () => {
    const runner = new RepositoryMigrationRunner([]);
    expect(() => runner.assertCompatible(MANIFEST, '')).not.toThrow();
    expect(() =>
      runner.assertCompatible(
        { ...MANIFEST, last_migration_id: '20260820_001_fake' },
        '',
      ),
    ).toThrow(expect.objectContaining({ code: 'MIGRATION_FAILED' }));
  });

  it('derives deterministic cache namespaces from remote identity', () => {
    const base = {
      repositoryNodeId: 'R_test',
      branch: 'main',
      commitSha: 'abc1234',
      repositorySchema: 1,
      indexerVersion: 'lexical-v1',
      embeddingModelVersion: 'disabled',
    } as const;
    expect(deriveCacheIdentity(base)).toBe(deriveCacheIdentity(base));
    expect(deriveCacheIdentity(base)).not.toBe(
      deriveCacheIdentity({ ...base, commitSha: 'def5678' }),
    );
  });
});
