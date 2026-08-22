import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { TOOL_NAMES } from '../src/mcp/create-server.js';

const execFileAsync = promisify(execFile);
const dockerImage = process.env.DOCKER_IMAGE;

describe('Docker image contract', () => {
  it('builds a minimal multi-stage runtime with a non-root entrypoint', async () => {
    const [dockerfile, dockerignore] = await Promise.all([
      readFile(new URL('../Dockerfile', import.meta.url), 'utf8'),
      readFile(new URL('../.dockerignore', import.meta.url), 'utf8'),
    ]);

    expect(dockerfile.match(/^FROM /gmu)).toHaveLength(3);
    expect(dockerfile).toMatch(
      /^ARG NODE_IMAGE=node:\d+\.\d+\.\d+-alpine@sha256:[0-9a-f]{64}$/mu,
    );
    expect(dockerfile).toMatch(
      /^ARG RUNTIME_IMAGE=gcr\.io\/distroless\/nodejs24-debian13:nonroot@sha256:[0-9a-f]{64}$/mu,
    );
    expect(dockerfile).toContain('npm ci --omit=dev --ignore-scripts');
    expect(dockerfile).toContain('COPY --from=build --chown=1000:1000 /app/dist ./dist');
    expect(dockerfile).toContain('/runtime-cache /var/lib/auto-knowledge-sync');
    expect(dockerfile).toMatch(/^USER 1000:1000$/mu);
    expect(dockerfile).toMatch(/^HEALTHCHECK NONE$/mu);
    expect(dockerfile).toContain('ENTRYPOINT ["/nodejs/bin/node", "dist/cli.js"]');
    expect(dockerfile).not.toMatch(/\b(?:TOKEN|PAT|SECRET)\s*=/u);

    const contextRules = dockerignore.trim().split('\n');
    expect(contextRules[0]).toBe('**');
    for (const allowed of [
      '!Dockerfile',
      '!package.json',
      '!package-lock.json',
      '!tsconfig.json',
      '!tsconfig.build.json',
      '!src/',
      '!src/**',
    ]) {
      expect(contextRules).toContain(allowed);
    }
    expect(contextRules.filter((rule) => rule.startsWith('!'))).toHaveLength(7);
  });

  it.skipIf(dockerImage === undefined)(
    'runs stdio tool discovery with a read-only root filesystem and no Linux capabilities',
    async () => {
      if (dockerImage === undefined) throw new Error('DOCKER_IMAGE is required for the runtime test');
      const inspection = await execFileAsync('docker', [
        'image',
        'inspect',
        '--format',
        '{{.Config.User}}|{{json .Config.Entrypoint}}',
        dockerImage,
      ]);
      expect(inspection.stdout.trim()).toBe(
        '1000:1000|["/nodejs/bin/node","dist/cli.js"]',
      );

      const output = await runMcpContainer(dockerImage);
      const responses = output.stdout
        .trim()
        .split('\n')
        .map((line): unknown => JSON.parse(line));

      expect(responses).toHaveLength(2);
      expect(JSON.stringify(responses)).toContain('auto-knowledge-sync');
      for (const toolName of TOOL_NAMES) expect(JSON.stringify(responses)).toContain(toolName);
    },
    30_000,
  );
});

async function runMcpContainer(image: string): Promise<{ readonly stdout: string }> {
  const messages = [
    {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'container-contract-test', version: '1.0.0' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  ]
    .map((message) => JSON.stringify(message))
    .join('\n')
    .concat('\n');
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=64m',
      image,
      'serve',
      '--stdio',
      '--memory',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stopping = false;
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Timed out waiting for the container MCP handshake'));
    }, 20_000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (!stopping && stdout.trim().split('\n').length >= 2) {
        stopping = true;
        child.kill('SIGTERM');
      }
    });
    child.stderr.resume();
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', () => {
      clearTimeout(timeout);
      if (stdout.trim().split('\n').length < 2) {
        reject(new Error('Container exited before the MCP handshake completed'));
        return;
      }
      resolve({ stdout });
    });
    child.stdin.end(messages);
  });
}
