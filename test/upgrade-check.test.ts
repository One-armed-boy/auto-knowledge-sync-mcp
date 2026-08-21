import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createUpgradeCheckErrorReport,
  createUpgradeCheckReport,
  formatUpgradeCheckText,
  readReleaseManifest,
  type ReleaseManifest,
} from '../src/cli/upgrade-check.js';

const temporaryDirectories: string[] = [];
const currentImage = `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${'a'.repeat(64)}`;

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => rm(directory, { recursive: true })),
  );
});

describe('upgrade check', () => {
  it('reports a newer compatible digest without applying it', () => {
    const report = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 1,
      configSchema: 1,
      candidate: manifest('0.3.0', 'b'),
    });

    expect(report).toMatchObject({
      schema_version: 1,
      ok: true,
      status: 'upgrade_available',
      current: { application_version: '0.2.0', repository_schema: 1, config_schema: 1 },
      candidate: { application_version: '0.3.0' },
    });
    expect(report.checks).toContainEqual(
      expect.objectContaining({ id: 'supply-chain-verification', status: 'warn' }),
    );
    expect(report.next_steps).toContainEqual(
      expect.stringContaining('stable runtime descriptor'),
    );
    expect(formatUpgradeCheckText(report)).toContain('status: UPGRADE_AVAILABLE');
  });

  it('reports the exact same version and digest as up to date', () => {
    const report = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 1,
      configSchema: 1,
      candidate: manifest('0.2.0', 'a'),
    });

    expect(report).toMatchObject({ ok: true, status: 'up_to_date' });
  });

  it('blocks downgrades, same-version digest replacement, and incompatible schemas', () => {
    const downgrade = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 1,
      configSchema: 1,
      candidate: manifest('0.1.0', 'b'),
    });
    const rebuilt = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 1,
      configSchema: 1,
      candidate: manifest('0.2.0', 'b'),
    });
    const incompatibleManifest = manifest('0.3.0', 'b');
    const incompatible = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 2,
      configSchema: 1,
      candidate: incompatibleManifest,
    });

    expect(downgrade).toMatchObject({ ok: false, status: 'blocked' });
    expect(rebuilt).toMatchObject({ ok: false, status: 'blocked' });
    const reusedDigest = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 1,
      configSchema: 1,
      candidate: manifest('0.3.0', 'a'),
    });
    expect(reusedDigest).toMatchObject({ ok: false, status: 'blocked' });
    expect(incompatible.checks).toContainEqual(
      expect.objectContaining({ id: 'repository-schema', status: 'fail' }),
    );
  });

  it('rejects cross-repository candidates and mutable current references', () => {
    const crossRepository = {
      ...manifest('0.3.0', 'b'),
      image_ref: `ghcr.io/other/project@sha256:${'b'.repeat(64)}`,
    };
    const report = createUpgradeCheckReport({
      currentVersion: '0.2.0',
      currentImageRef: currentImage,
      repositorySchema: 1,
      configSchema: 1,
      candidate: crossRepository,
    });

    expect(report.checks).toContainEqual(
      expect.objectContaining({ id: 'image-repository', status: 'fail' }),
    );
    expect(() =>
      createUpgradeCheckReport({
        currentVersion: '0.2.0',
        currentImageRef: 'ghcr.io/acme/auto-knowledge-sync-mcp:latest',
        repositorySchema: 1,
        configSchema: 1,
        candidate: manifest('0.3.0', 'b'),
      }),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });

  it('reads only a bounded absolute regular non-symlink manifest', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'upgrade-check-'));
    temporaryDirectories.push(directory);
    const path = join(directory, 'release-manifest.json');
    await writeFile(path, `${JSON.stringify(manifest('0.3.0', 'b'))}\n`, { mode: 0o600 });
    await chmod(path, 0o600);

    await expect(readReleaseManifest(path)).resolves.toMatchObject({ application_version: '0.3.0' });
    await expect(readReleaseManifest('release-manifest.json')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
    const link = join(directory, 'release-manifest-link.json');
    await symlink(path, link);
    await expect(readReleaseManifest(link)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });

  it('uses a stable redacted JSON error envelope', () => {
    expect(createUpgradeCheckErrorReport(new Error('secret detail'))).toEqual({
      schema_version: 1,
      ok: false,
      status: 'blocked',
      checks: [],
      next_steps: ['Inspect stderr diagnostics and retry.'],
      error: {
        code: 'INTERNAL_ERROR',
        message: 'The upgrade check could not complete safely.',
        retryable: false,
        remediation: 'Inspect stderr diagnostics and retry.',
      },
    });
  });
});

function manifest(version: string, digestCharacter: string): ReleaseManifest {
  return {
    schema_version: 1,
    application_version: version,
    source_revision: 'c'.repeat(40),
    image_ref: `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${digestCharacter.repeat(64)}`,
    repository_schema: { minimum: 1, maximum: 1, target: 1 },
    config_schema: { minimum: 0, maximum: 1, target: 1 },
    platforms: ['linux/amd64', 'linux/arm64'],
  };
}
