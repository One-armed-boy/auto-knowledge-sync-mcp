#!/usr/bin/env node

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

import { generateClientCommands, generateRuntimeClientCommands } from '../dist/cli/client-commands.js';
import { readUserConfigWithMetadata, writeInitConfig } from '../dist/adapters/config/user-config.js';
import { updateRuntimeDescriptorImage, writeRuntimeDescriptor } from '../dist/cli/runtime-descriptor.js';

const START = performance.now();
const repository = 'owner/fresh-install-gate';
const digest = `ghcr.io/owner/auto-knowledge-sync-mcp@sha256:${'a'.repeat(64)}`;
const upgradedDigest = `ghcr.io/owner/auto-knowledge-sync-mcp@sha256:${'b'.repeat(64)}`;
const profile = requestedProfile(process.argv.slice(2)) ?? detectProfile();
const staticOnly = process.argv.includes('--static');
const temporaryDirectory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-fresh-'));

try {
  const checks = [];
  checks.push(check('node-version', Number(process.versions.node.split('.')[0]) >= 24, 'Node.js 24 or newer is available.'));

  const outputDirectory = join(temporaryDirectory, 'config');
  const initialized = await writeInitConfig(outputDirectory, {
    repositorySlug: repository,
    advanced: false,
    approvalMode: 'always',
  });
  const configuration = await readUserConfigWithMetadata(initialized.path);
  const tokenPath = join(temporaryDirectory, 'github_pat');
  await writeFile(tokenPath, 'github_pat_synthetic_fresh_install', { mode: 0o600 });
  const configMode = (await stat(initialized.path)).mode & 0o077;
  checks.push(check('minimal-init', configuration.config.repositorySlug === repository, 'Minimal init produced a readable config.'));
  checks.push(
    check(
      'config-permissions',
      process.platform === 'win32' || configMode === 0,
      process.platform === 'win32'
        ? 'Windows file ACL semantics are delegated to the host.'
        : 'Generated config is not group/other readable.',
    ),
  );

  const localCommands = generateClientCommands({
    configFile: initialized.path,
    tokenFile: tokenPath,
  });
  checks.push(
    check(
      'local-client-command',
      localCommands.codex.includes('codex mcp add') && localCommands.claude.includes('claude mcp add'),
      'Codex and Claude Code local stdio commands are generated.',
    ),
  );

  const dockerCommands = generateClientCommands({
    configFile: '/config/config.yaml',
    tokenFile: '/run/secrets/github_pat',
    imageRef: digest,
    hostConfigFile: initialized.path,
    hostTokenFile: tokenPath,
  });
  checks.push(
    check(
      'docker-client-command',
      dockerCommands.codex.includes('--read-only') &&
        dockerCommands.codex.includes('--cap-drop=ALL') &&
        dockerCommands.codex.includes(digest),
      'Docker client command is read-only and digest pinned.',
    ),
  );

  const runtimeFile = join(temporaryDirectory, 'runtime', 'compose.yaml');
  await writeRuntimeDescriptor(runtimeFile, {
    imageRef: digest,
    hostConfigFile: initialized.path,
    hostTokenFile: tokenPath,
  });
  const stableRegistration = generateRuntimeClientCommands(runtimeFile);
  const runtimeBeforeRotation = await readFile(runtimeFile, 'utf8');
  await writeFile(tokenPath, 'github_pat_synthetic_rotated', { mode: 0o600 });
  await updateRuntimeDescriptorImage(runtimeFile, upgradedDigest);
  const runtimeAfterUpgrade = await readFile(runtimeFile, 'utf8');
  checks.push(
    check(
      'stable-runtime-registration',
      runtimeBeforeRotation.includes(digest) &&
        runtimeAfterUpgrade.includes(upgradedDigest) &&
        !runtimeAfterUpgrade.includes('github_pat_synthetic_rotated') &&
        JSON.stringify(generateRuntimeClientCommands(runtimeFile)) ===
          JSON.stringify(stableRegistration),
      'PAT rotation and digest-pinned image updates preserve the Codex and Claude registration command.',
    ),
  );

  if (!staticOnly) {
    const handshake = await runMemoryHandshake();
    checks.push(
      check(
        'mcp-tool-discovery',
        handshake.toolNames.length === 8,
        `In-memory stdio discovery returned ${String(handshake.toolNames.length)} tools.`,
      ),
    );
    checks.push(
      check(
        'mcp-activation-contract',
        handshake.instructions.includes('search_knowledge early') && handshake.searchAlwaysLoad,
        'Server instructions and focused search discovery metadata are available at initialization.',
      ),
    );
  } else {
    checks.push({ id: 'mcp-tool-discovery', status: 'warn', message: 'Runtime handshake skipped in static mode.' });
    checks.push({ id: 'mcp-activation-contract', status: 'warn', message: 'Runtime activation handshake skipped in static mode.' });
  }

  const elapsedSeconds = (performance.now() - START) / 1_000;
  const report = {
    schema_version: 1,
    profile,
    static: staticOnly,
    status: checks.some((item) => item.status === 'fail') ? 'fail' : checks.some((item) => item.status === 'warn') ? 'warn' : 'pass',
    setup_seconds: Number(elapsedSeconds.toFixed(3)),
    within_five_minute_budget: elapsedSeconds <= 300,
    remote_repository_gate: 'not_run',
    checks,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.status === 'fail' || !report.within_five_minute_budget) process.exitCode = 1;
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

function requestedProfile(arguments_) {
  const value = arguments_[arguments_.indexOf('--profile') + 1];
  if (value === undefined || value.startsWith('--')) return undefined;
  if (value === 'linux' || value === 'macos' || value === 'windows' || value === 'wsl') return value;
  throw new Error('--profile must be linux, macos, windows, or wsl.');
}

function detectProfile() {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  try {
    const procVersion = readFileSync('/proc/version', 'utf8');
    if (/microsoft|wsl/iu.test(procVersion)) return 'wsl';
  } catch {
    // Non-Linux hosts do not expose /proc/version.
  }
  return 'linux';
}

function check(id, passed, message) {
  return passed ? { id, status: 'pass', message } : { id, status: 'fail', message: 'The fresh-install contract did not pass.', remediation: message };
}

async function runMemoryHandshake() {
  const child = spawn(process.execPath, [resolve('dist/cli.js'), 'serve', '--stdio', '--memory'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const request = [
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fresh-install-gate', version: '1.0.0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  ].map((message) => JSON.stringify(message)).join('\n').concat('\n');
  child.stdin.end(request);
  child.stderr.resume();
  const lines = [];
  let buffer = '';
  const timeout = setTimeout(() => child.kill('SIGTERM'), 15_000);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const complete = buffer.split('\n');
    buffer = complete.pop() ?? '';
    for (const line of complete) if (line.trim().length > 0) lines.push(JSON.parse(line));
    if (lines.length >= 2) child.kill('SIGTERM');
  });
  await new Promise((resolvePromise, reject) => {
    child.once('error', reject);
    child.once('close', () => resolvePromise());
  });
  clearTimeout(timeout);
  const toolResponse = lines.find((line) => line.id === 1);
  const initializeResponse = lines.find((line) => line.id === 0);
  const searchTool = toolResponse?.result?.tools?.find((tool) => tool.name === 'search_knowledge');
  return {
    toolNames: toolResponse?.result?.tools?.map((tool) => tool.name) ?? [],
    instructions: initializeResponse?.result?.instructions ?? '',
    searchAlwaysLoad: searchTool?._meta?.['anthropic/alwaysLoad'] === true,
  };
}
