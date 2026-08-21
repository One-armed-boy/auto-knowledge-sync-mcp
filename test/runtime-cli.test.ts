import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const firstImage = `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${'a'.repeat(64)}`;
const secondImage = `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${'b'.repeat(64)}`;

describe('runtime CLI', () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories.splice(0).map(async (path) => rm(path, { recursive: true })),
    );
  });

  it('initializes and updates the stable runtime through explicit CLI contracts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-runtime-cli-'));
    temporaryDirectories.push(directory);
    const configPath = join(directory, 'config.yaml');
    const tokenPath = join(directory, 'github_pat');
    const runtimePath = join(directory, 'runtime', 'compose.yaml');
    await writeFile(configPath, 'schema_version: 1\nrepository:\n  slug: acme/knowledge\n', {
      mode: 0o600,
    });
    await writeFile(tokenPath, 'github_pat_synthetic_runtime_cli', { mode: 0o600 });

    const initialized = await runCli([
      'runtime',
      'init',
      '--runtime-file',
      runtimePath,
      '--image-ref',
      firstImage,
      '--host-config-file',
      configPath,
      '--host-token-file',
      tokenPath,
    ]);
    expect(JSON.parse(initialized.stdout)).toMatchObject({
      ok: true,
      status: 'created',
      registration_change_required: false,
      client_commands: { mode: 'docker-compose', runtime_file: runtimePath },
    });

    let rejectedUpdate: unknown;
    try {
      await runCli([
        'runtime',
        'update-image',
        '--runtime-file',
        runtimePath,
        '--image-ref',
        secondImage,
      ]);
    } catch (error: unknown) {
      rejectedUpdate = error;
    }
    expect(rejectedUpdate).toBeInstanceOf(Error);
    expect(
      typeof rejectedUpdate === 'object' &&
        rejectedUpdate !== null &&
        'stderr' in rejectedUpdate &&
        typeof rejectedUpdate.stderr === 'string'
        ? rejectedUpdate.stderr
        : '',
    ).toContain('--verified-release');

    const updated = await runCli([
      'runtime',
      'update-image',
      '--runtime-file',
      runtimePath,
      '--image-ref',
      secondImage,
      '--verified-release',
    ]);
    expect(JSON.parse(updated.stdout)).toMatchObject({
      ok: true,
      status: 'updated',
      image_ref: secondImage,
      registration_change_required: false,
    });
    expect(await readFile(runtimePath, 'utf8')).toContain(secondImage);
  });
});

async function runCli(arguments_: readonly string[]) {
  return execute(process.execPath, [resolve('dist/cli.js'), ...arguments_], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
}
