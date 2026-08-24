import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { createInMemoryApplication } from '../src/composition-root.js';
import { createMcpServer } from '../src/mcp/create-server.js';
import { SERVER_INSTRUCTIONS } from '../src/mcp/server-instructions.js';

describe('host activation contract', () => {
  const closers: (() => Promise<void>)[] = [];
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(closers.splice(0).map(async (close) => close()));
    await Promise.all(
      temporaryDirectories.splice(0).map(async (path) => rm(path, { recursive: true, force: true })),
    );
  });

  it('advertises a concise read-first policy before deferred tool schemas load', async () => {
    const service = createInMemoryApplication(createDefaultConfig('owner/knowledge'));
    const server = createMcpServer(service);
    const client = new Client({ name: 'activation-contract-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    closers.push(async () => client.close(), async () => server.close());

    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect(Buffer.byteLength(SERVER_INSTRUCTIONS, 'utf8')).toBeLessThanOrEqual(2_000);
    expect(SERVER_INSTRUCTIONS).toContain('technical research');
    expect(SERVER_INSTRUCTIONS).toContain('search_knowledge early');
    expect(SERVER_INSTRUCTIONS).toContain('non-authoritative prior knowledge');
    expect(SERVER_INSTRUCTIONS).toContain('complete, privacy-safe entry');
    expect(SERVER_INSTRUCTIONS).toContain('latest substantive user message');
    expect(SERVER_INSTRUCTIONS).toContain('Do not send conversation transcripts');

    const listing = await client.listTools();
    const search = listing.tools.find((tool) => tool.name === 'search_knowledge');
    expect(search).toBeDefined();
    expect(search?.description).toContain('Call early');
    expect(search?.description).toContain('current authoritative public sources');
    expect(search?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(search?._meta).toMatchObject({ 'anthropic/alwaysLoad': true });
  });

  it('ships a progressive-disclosure skill with separate read and write lanes', async () => {
    const [skill, codexHooks, claudeHooks, codexFallback, claudeFallback] = await Promise.all([
      readFile(
        new URL(
          '../integrations/agent-skills/auto-knowledge-sync/SKILL.md',
          import.meta.url,
        ),
        'utf8',
      ),
      readFile(new URL('../integrations/codex/hooks/hooks.json', import.meta.url), 'utf8'),
      readFile(
        new URL('../integrations/claude-code/hooks/settings.fragment.json', import.meta.url),
        'utf8',
      ),
      readFile(new URL('../templates/codex/AGENTS.md', import.meta.url), 'utf8'),
      readFile(new URL('../templates/claude-code/CLAUDE.md', import.meta.url), 'utf8'),
    ]);
    const readLane = skill.indexOf('## Read lane');
    const writeLane = skill.indexOf('## Write lane');

    expect(skill).toContain('description: Search the auto-knowledge-sync MCP knowledge base');
    expect(skill).toContain('technical research');
    expect(skill).toContain('dependency or version choices');
    expect(readLane).toBeGreaterThan(0);
    expect(writeLane).toBeGreaterThan(readLane);
    expect(skill).toContain('not current authority');
    expect(skill).toContain('Do not capture every thought or use the repository as a draft inbox.');
    expect(skill).toContain('latest substantive user message');
    expect(skill).toContain('Do not send the conversation transcript');
    expect(codexFallback).toContain('latest substantive user message');
    expect(claudeFallback).toContain('latest substantive user message');
    expect(codexFallback).toContain('Do not send the conversation transcript');
    expect(claudeFallback).toContain('Do not send the conversation transcript');
    expect(skill).toContain('If a separate subagent is available');
    expect(() => parseJson(codexHooks)).not.toThrow();
    expect(() => parseJson(claudeHooks)).not.toThrow();
    expect(codexHooks).toContain('startup|compact');
    expect(claudeHooks).toContain('WebSearch|WebFetch');
  });

  it('reminds Claude before external research at most once until the session ends', async () => {
    const hookTemp = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-hook-test-'));
    temporaryDirectories.push(hookTemp);
    const script = new URL(
      '../integrations/claude-code/hooks/search-reminder.mjs',
      import.meta.url,
    );
    const input = {
      session_id: 'session-without-sensitive-content',
      hook_event_name: 'PreToolUse',
      tool_name: 'WebSearch',
      tool_input: { query: 'generic database behavior' },
    };

    const first = await runHook(script, input, hookTemp);
    expect(first).toContain('search_knowledge once');
    expect(first).toContain('continue without blocking');
    expect(await runHook(script, input, hookTemp)).toBe('');

    await runHook(
      script,
      { session_id: input.session_id, hook_event_name: 'SessionEnd' },
      hookTemp,
    );
    expect(await runHook(script, input, hookTemp)).toContain('search_knowledge once');
  });

  it('keeps the Claude reminder silent after knowledge search and fails open', async () => {
    const hookTemp = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-hook-test-'));
    temporaryDirectories.push(hookTemp);
    const script = new URL(
      '../integrations/claude-code/hooks/search-reminder.mjs',
      import.meta.url,
    );
    const sessionId = 'already-searched-session';

    expect(
      await runHook(
        script,
        {
          session_id: sessionId,
          hook_event_name: 'PostToolUse',
          tool_name: 'mcp__auto-knowledge-sync__search_knowledge',
        },
        hookTemp,
      ),
    ).toBe('');
    expect(
      await runHook(
        script,
        {
          session_id: sessionId,
          hook_event_name: 'PreToolUse',
          tool_name: 'WebFetch',
        },
        hookTemp,
      ),
    ).toBe('');
    expect(await runRawHook(script, '{malformed', hookTemp)).toBe('');
  });

  it('refreshes the Codex reminder only at startup and compaction', async () => {
    const hookTemp = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-hook-test-'));
    temporaryDirectories.push(hookTemp);
    const script = new URL(
      '../integrations/codex/hooks/session-reminder.mjs',
      import.meta.url,
    );

    expect(
      await runHook(
        script,
        { session_id: 'codex-session', hook_event_name: 'SessionStart', source: 'startup' },
        hookTemp,
      ),
    ).toContain('search_knowledge early');
    expect(
      await runHook(
        script,
        { session_id: 'codex-session', hook_event_name: 'SessionStart', source: 'resume' },
        hookTemp,
      ),
    ).toBe('');
    expect(
      await runHook(
        script,
        { session_id: 'codex-session', hook_event_name: 'SessionStart', source: 'compact' },
        hookTemp,
      ),
    ).toContain('current authoritative sources');
  });
});

async function runHook(
  script: URL,
  input: Readonly<Record<string, unknown>>,
  temporaryDirectory: string,
): Promise<string> {
  return runRawHook(script, JSON.stringify(input), temporaryDirectory);
}

function parseJson(source: string): unknown {
  return JSON.parse(source) as unknown;
}

async function runRawHook(
  script: URL,
  input: string,
  temporaryDirectory: string,
): Promise<string> {
  const child = spawn(process.execPath, [fileURLToPath(script)], {
    env: { ...process.env, TMPDIR: temporaryDirectory },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(input);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (exitCode !== 0) throw new Error(`Hook exited with ${String(exitCode)}: ${stderr}`);
  return stdout.trim();
}
