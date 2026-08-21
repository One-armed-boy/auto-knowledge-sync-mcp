import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

const execute = promisify(execFile);

describe('STDIO client smoke gate', () => {
  it('passes discovery, write, read, and search without mutating user client config', async () => {
    const result = await execute(process.execPath, ['scripts/client-smoke-gate.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    const report: unknown = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      schema_version: 1,
      status: 'pass',
      transport: 'stdio',
      server_mode: 'memory',
      generated_client_contracts: { codex: 'pass', claude_code: 'pass' },
      external_client_processes: { codex: 'not_run', claude_code: 'not_run' },
    });
    expect(JSON.stringify(report)).toContain('write-proposal-apply');
    expect(JSON.stringify(report)).toContain('read-after-write');
    expect(JSON.stringify(report)).toContain('search-after-write');
  });
});
