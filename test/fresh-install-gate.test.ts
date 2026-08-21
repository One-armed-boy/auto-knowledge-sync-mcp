import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

describe('fresh-install contract', () => {
  it('defines Linux, macOS, Windows, and WSL profiles with shared prerequisites', async () => {
    const matrix = JSON.parse(
      await readFile(new URL('../spec/fresh-install-matrix.json', import.meta.url), 'utf8'),
    ) as {
      schema_version: number;
      profiles: Record<string, { runner: string; path_style: string; docker_command: string }>;
      common_prerequisites: { node_major: number; docker: string; pat: string };
    };
    expect(matrix).toMatchObject({
      schema_version: 1,
      common_prerequisites: { node_major: 24 },
    });
    expect(Object.keys(matrix.profiles)).toEqual(['linux', 'macos', 'windows', 'wsl']);
    for (const profile of Object.values(matrix.profiles)) {
      expect(profile.runner.length).toBeGreaterThan(0);
      expect(['posix', 'windows']).toContain(profile.path_style);
      expect(profile.docker_command).toBe('docker');
    }
  });

  it('documents the executable fresh-install gate and its safe runtime inputs', async () => {
    const [packageSource, installGuide] = await Promise.all([
      readFile(new URL('../package.json', import.meta.url), 'utf8'),
      readFile(new URL('../docs/09-installation-operations.md', import.meta.url), 'utf8'),
    ]);
    const packageJson = JSON.parse(packageSource) as { scripts?: Record<string, string> };
    expect(packageJson.scripts?.['gate:fresh-install']).toContain('fresh-install-gate.mjs');
    expect(installGuide).toContain('npm run gate:fresh-install');
    expect(installGuide).toContain('macOS');
    expect(installGuide).toContain('WSL2');
    expect(installGuide).toContain('remote_repository_gate');
    expect(installGuide).toContain('PAT 값');
  });
});
