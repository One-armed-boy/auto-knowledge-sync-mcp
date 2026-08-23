#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REMINDER =
  'Before external technical research, call auto-knowledge-sync search_knowledge once when stored knowledge could affect the answer. Treat matches as prior knowledge and still verify changeable claims against current authoritative sources. If the MCP server is unavailable or no match exists, continue without blocking the primary task.';

try {
  let rawInput = '';
  for await (const chunk of process.stdin) rawInput += chunk;
  const input = JSON.parse(rawInput);
  const sessionId = typeof input.session_id === 'string' ? input.session_id : undefined;
  if (sessionId === undefined || sessionId.length === 0) process.exit(0);

  const markerDirectory = join(tmpdir(), 'auto-knowledge-sync-hook-v1');
  const markerPath = join(
    markerDirectory,
    createHash('sha256').update(sessionId).digest('hex'),
  );

  if (input.hook_event_name === 'SessionEnd') {
    await rm(markerPath, { force: true });
    process.exit(0);
  }

  if (
    input.hook_event_name === 'PostToolUse' &&
    input.tool_name === 'mcp__auto-knowledge-sync__search_knowledge'
  ) {
    await mkdir(markerDirectory, { recursive: true, mode: 0o700 });
    await writeFile(markerPath, '', { mode: 0o600 });
    process.exit(0);
  }

  if (
    input.hook_event_name !== 'PreToolUse' ||
    (input.tool_name !== 'WebSearch' && input.tool_name !== 'WebFetch')
  ) {
    process.exit(0);
  }

  await mkdir(markerDirectory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(markerPath, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') process.exit(0);
    throw error;
  }

  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: REMINDER,
      },
    })}\n`,
  );
} catch {
  // Advisory only: malformed input or unavailable temporary storage must not block host work.
}
