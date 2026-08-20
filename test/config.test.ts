import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultConfig, readSecretFile } from '../src/adapters/config/config.js';
import { AppError } from '../src/domain/errors.js';

describe('configuration', () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(async (path) => rm(path, { recursive: true })));
  });

  it('works with defaults and validates repository shorthand', () => {
    expect(createDefaultConfig()).toMatchObject({ approvalMode: 'always' });
    expect(createDefaultConfig('owner/knowledge', 'on_risk')).toMatchObject({
      approvalMode: 'on_risk',
    });
    expect(() => createDefaultConfig('not-a-repository')).toThrow(AppError);
  });

  it('reads a bounded regular secret file and rejects symlinks', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-test-'));
    temporaryDirectories.push(directory);
    const secretPath = join(directory, 'github-token');
    const linkPath = join(directory, 'github-token-link');
    await writeFile(secretPath, 'test-token\n', { mode: 0o600 });
    await symlink(secretPath, linkPath);

    await expect(readSecretFile(secretPath)).resolves.toBe('test-token');
    await expect(readSecretFile(linkPath)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });

  it('rejects a secret file readable by group or other users', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-test-'));
    temporaryDirectories.push(directory);
    const secretPath = join(directory, 'insecure-token');
    await writeFile(secretPath, 'test-token\n', { mode: 0o644 });
    await expect(readSecretFile(secretPath)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });

  it('maps a missing secret file to a safe configuration error', async () => {
    await expect(readSecretFile('/tmp/auto-knowledge-sync-missing-token')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: 'The configured secret file cannot be read.',
    });
  });
});
