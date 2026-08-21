import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultConfig, readSecretFile } from '../src/adapters/config/config.js';
import {
  readUserConfig,
  readUserConfigWithMetadata,
  renderInitConfig,
  writeInitConfig,
} from '../src/adapters/config/user-config.js';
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
    expect(
      createDefaultConfig('owner/knowledge', 'always', { maintenanceBudgetMs: 500 }),
    ).toMatchObject({ maintenanceBudgetMs: 500 });
    expect(() =>
      createDefaultConfig('owner/knowledge', 'always', { maintenanceBudgetMs: 2_001 }),
    ).toThrow(AppError);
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

  it('renders a minimal config without secrets and an advanced config with safe defaults', () => {
    expect(
      parse(
        renderInitConfig({
          repositorySlug: 'owner/knowledge',
          advanced: false,
          approvalMode: 'always',
        }),
      ),
    ).toEqual({
      schema_version: 1,
      repository: { slug: 'owner/knowledge' },
    });
    expect(
      renderInitConfig({
        repositorySlug: 'owner/knowledge',
        advanced: false,
        approvalMode: 'always',
      }),
    ).not.toContain('token');

    expect(
      parse(
        renderInitConfig({
          repositorySlug: 'owner/knowledge',
          branch: 'main',
          advanced: true,
          approvalMode: 'on_risk',
          privacyRulesFile: '/config/privacy-rules.yaml',
        }),
      ),
    ).toMatchObject({
      schema_version: 1,
      repository: { slug: 'owner/knowledge', branch: 'main' },
      publishing: { approval_mode: 'on_risk' },
      privacy: {
        fail_closed: true,
        custom_rules_file: '/config/privacy-rules.yaml',
        require_source_comparison_for_code_context: true,
      },
      search: { lexical: true, vector: { enabled: false } },
      maintenance: { inline_budget_ms: 200 },
      logging: { level: 'info', content: 'never' },
    });
  });

  it('writes an owner-only config atomically and reads it back without changing defaults', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-config-'));
    temporaryDirectories.push(directory);
    const outputDirectory = join(directory, 'config');
    const options = {
      repositorySlug: 'owner/knowledge',
      advanced: true,
      approvalMode: 'never' as const,
    };

    const created = await writeInitConfig(outputDirectory, options);
    expect(created.status).toBe('created');
    expect((await stat(outputDirectory)).mode & 0o077).toBe(0);
    expect((await stat(created.path)).mode & 0o077).toBe(0);
    await expect(readUserConfig(created.path)).resolves.toEqual({
      repositorySlug: 'owner/knowledge',
      approvalMode: 'never',
      maintenanceBudgetMs: 200,
    });

    await expect(writeInitConfig(outputDirectory, options)).resolves.toMatchObject({
      path: created.path,
      status: 'unchanged',
    });
    expect(await readFile(created.path, 'utf8')).toContain('approval_mode: never');
  });

  it('never overwrites a different existing config and rejects insecure paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-config-'));
    temporaryDirectories.push(directory);
    const outputDirectory = join(directory, 'config');
    const options = {
      repositorySlug: 'owner/knowledge',
      advanced: false,
      approvalMode: 'always' as const,
    };
    const created = await writeInitConfig(outputDirectory, options);
    await writeFile(created.path, 'schema_version: 1\nrepository:\n  slug: other/knowledge\n', {
      mode: 0o600,
    });
    await expect(writeInitConfig(outputDirectory, options)).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
    expect(await readFile(created.path, 'utf8')).toContain('other/knowledge');

    await chmod(created.path, 0o644);
    await expect(readUserConfig(created.path)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });

    const linkPath = join(directory, 'config-link');
    await symlink(outputDirectory, linkPath);
    await expect(writeInitConfig(linkPath, options)).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
  });

  it('rejects unsupported vector retrieval and relative privacy rule paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-config-'));
    temporaryDirectories.push(directory);
    const configPath = join(directory, 'config.yaml');
    await writeFile(
      configPath,
      'schema_version: 1\nrepository:\n  slug: owner/knowledge\nsearch:\n  vector:\n    enabled: true\n',
      { mode: 0o600 },
    );
    await expect(readUserConfig(configPath)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(() =>
      renderInitConfig({
        repositorySlug: 'owner/knowledge',
        advanced: true,
        approvalMode: 'always',
        privacyRulesFile: 'relative-rules.yaml',
      }),
    ).toThrow(AppError);
  });

  it('reads supported legacy flat config through an in-memory adapter without rewriting it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-legacy-config-'));
    temporaryDirectories.push(directory);
    const configPath = join(directory, 'legacy.yaml');
    await writeFile(
      configPath,
      [
        'schema_version: 0',
        'repository: owner/legacy-knowledge',
        'branch: main',
        'approval_mode: on_risk',
        'privacy_rules_file: /config/privacy-rules.yaml',
        'maintenance_budget_ms: 450',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );

    await expect(readUserConfig(configPath)).resolves.toEqual({
      repositorySlug: 'owner/legacy-knowledge',
      branch: 'main',
      approvalMode: 'on_risk',
      privacyRulesFile: '/config/privacy-rules.yaml',
      maintenanceBudgetMs: 450,
    });
    await expect(readUserConfigWithMetadata(configPath)).resolves.toMatchObject({
      sourceSchemaVersion: 0,
      warnings: [expect.stringContaining('legacy-config-flat')],
    });
    expect(await readFile(configPath, 'utf8')).toContain('schema_version: 0');
  });

  it('adapts the older repository_slug form and rejects a future schema version', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-legacy-config-'));
    temporaryDirectories.push(directory);
    const namedPath = join(directory, 'named.yaml');
    await writeFile(
      namedPath,
      'repository_slug: owner/named-knowledge\nconfig_version: 0\n',
      { mode: 0o600 },
    );
    await expect(readUserConfigWithMetadata(namedPath)).resolves.toMatchObject({
      config: { repositorySlug: 'owner/named-knowledge', approvalMode: 'always' },
      sourceSchemaVersion: 0,
      warnings: [expect.stringContaining('legacy-config-named')],
    });

    const futurePath = join(directory, 'future.yaml');
    await writeFile(futurePath, 'schema_version: 2\nrepository:\n  slug: owner/future\n', {
      mode: 0o600,
    });
    await expect(readUserConfig(futurePath)).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: 'The config schema version 2 is newer than this image supports.',
    });
  });
});
