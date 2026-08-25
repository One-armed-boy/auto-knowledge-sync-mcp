#!/usr/bin/env node

import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

import { generateRuntimeClientCommands } from '../dist/cli/client-commands.js';

const START = performance.now();
const expectedTools = [
  'apply_proposal',
  'audit_knowledge',
  'capture_knowledge',
  'challenge_knowledge',
  'get_knowledge',
  'maintain_knowledge',
  'prepare_capture',
  'repository_status',
  'search_knowledge',
];
const ENTRY_ID = '018f1e50-7a2b-7c3d-8e4f-0123456789ab';
const EVIDENCE_ID = '018f1e50-7a2b-7c3d-8e4f-1123456789ab';

try {
  const result = await runStdioSmoke();
  const report = {
    schema_version: 1,
    status: 'pass',
    transport: 'stdio',
    server_mode: 'memory',
    setup_seconds: Number(((performance.now() - START) / 1_000).toFixed(3)),
    checks: result.checks,
    generated_client_contracts: {
      codex: 'pass',
      claude_code: 'pass',
    },
    external_client_processes: {
      codex: 'not_run',
      claude_code: 'not_run',
      reason: 'The gate does not mutate user client configuration; run the manual client gate separately.',
    },
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  const report = {
    schema_version: 1,
    status: 'fail',
    transport: 'stdio',
    server_mode: 'memory',
    setup_seconds: Number(((performance.now() - START) / 1_000).toFixed(3)),
    checks: [
      {
        id: 'stdio-client-smoke',
        status: 'fail',
        message: error instanceof Error ? error.message : 'The client smoke gate failed safely.',
      },
    ],
    generated_client_contracts: {
      codex: 'not_verified',
      claude_code: 'not_verified',
    },
    external_client_processes: {
      codex: 'not_run',
      claude_code: 'not_run',
      reason: 'The protocol smoke gate failed before external client checks.',
    },
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = 1;
}

async function runStdioSmoke() {
  const child = spawn(process.execPath, [resolve('dist/cli.js'), 'serve', '--stdio', '--memory'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let nextId = 1;
  let buffer = '';
  let stderr = '';
  const waiters = new Map();
  const timeout = setTimeout(() => child.kill('SIGTERM'), 15_000);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim().length === 0) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        failPending(new Error('The MCP server emitted non-JSON stdout.'));
        return;
      }
      if (message.id !== undefined && waiters.has(message.id)) {
        const resolveWaiter = waiters.get(message.id);
        waiters.delete(message.id);
        resolveWaiter(message);
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-2_000);
  });

  try {
    const initialize = await request({
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'client-smoke-gate', version: '1.0.0' },
      },
    });
    assertResponse(initialize, 'initialize');
    if (
      typeof initialize.result?.instructions !== 'string' ||
      !initialize.result.instructions.includes('search_knowledge early')
    ) {
      throw new Error('initialize did not advertise the read-first MCP server instructions.');
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);

    const listing = await request({ method: 'tools/list', params: {} });
    assertResponse(listing, 'tools/list');
    const toolNames = listing.result?.tools?.map((tool) => tool.name).sort();
    assertEqual(toolNames, expectedTools, 'tool discovery');
    const searchTool = listing.result?.tools?.find((tool) => tool.name === 'search_knowledge');
    if (searchTool?._meta?.['anthropic/alwaysLoad'] !== true) {
      throw new Error('search_knowledge is not marked for focused Claude Code preloading.');
    }

    const preparation = await request({
      method: 'tools/call',
      params: {
        name: 'prepare_capture',
        arguments: {
          title: 'Optimistic concurrency for repository writes',
          knowledge_type: 'mechanism',
          verification_basis: 'synthetic-reproduction',
          private_context_influenced: false,
          content_language: 'ko',
        },
      },
    });
    assertResponse(preparation, 'prepare_capture');
    const preparationEnvelope = structured(preparation, 'prepare_capture');
    if (
      preparationEnvelope.ok !== true ||
      preparationEnvelope.status !== 'template_ready' ||
      preparationEnvelope.data?.persisted !== false ||
      preparationEnvelope.data?.next_tool !== 'capture_knowledge' ||
      preparationEnvelope.data?.authoring_language?.value !== 'ko'
    ) {
      throw new Error('prepare_capture did not return a non-persistent capture template.');
    }

    const capture = await request({
      method: 'tools/call',
      params: {
        name: 'capture_knowledge',
        arguments: captureArguments(),
      },
    });
    assertResponse(capture, 'capture_knowledge');
    const captureEnvelope = structured(capture, 'capture_knowledge');
    if (captureEnvelope.ok !== true || captureEnvelope.status !== 'approval_required') {
      throw new Error(
        `capture_knowledge did not return an approval-required proposal (status=${String(captureEnvelope.status)}, code=${String(captureEnvelope.error?.code ?? 'none')}, details=${safeCategories(captureEnvelope.error?.details)}).`,
      );
    }
    const captureData = captureEnvelope.data;
    const proposalId = stringValue(captureData?.proposal_id, 'capture proposal_id');
    const proposalDigest = stringValue(captureData?.proposal_digest, 'capture proposal_digest');
    const baseHead = stringValue(captureData?.base_head, 'capture base_head');

    const apply = await request({
      method: 'tools/call',
      params: {
        name: 'apply_proposal',
        arguments: {
          proposal_id: proposalId,
          proposal_digest: proposalDigest,
          idempotency_key: 'client-smoke-apply-operation',
          expected_head: baseHead,
        },
      },
    });
    assertResponse(apply, 'apply_proposal');
    const applyEnvelope = structured(apply, 'apply_proposal');
    if (applyEnvelope.ok !== true || applyEnvelope.status !== 'committed') {
      throw new Error('apply_proposal did not commit the smoke proposal.');
    }

    const read = await request({
      method: 'tools/call',
      params: {
        name: 'get_knowledge',
        arguments: {
          entry_id: ENTRY_ID,
          include: ['body', 'evidence'],
        },
      },
    });
    assertResponse(read, 'get_knowledge');
    const readEnvelope = structured(read, 'get_knowledge');
    if (readEnvelope.ok !== true || JSON.stringify(readEnvelope).includes(EVIDENCE_ID) === false) {
      throw new Error('get_knowledge did not return the captured evidence graph.');
    }

    const search = await request({
      method: 'tools/call',
      params: {
        name: 'search_knowledge',
        arguments: { query: 'optimistic concurrency repository writes', limit: 5 },
      },
    });
    assertResponse(search, 'search_knowledge');
    const searchEnvelope = structured(search, 'search_knowledge');
    if (searchEnvelope.ok !== true || Number(searchEnvelope.data?.result_count ?? 0) < 1) {
      throw new Error('search_knowledge did not find the committed smoke entry.');
    }

    return {
      checks: [
        ...clientCommandChecks(),
        { id: 'mcp-initialize', status: 'pass', message: 'STDIO initialize completed.' },
        {
          id: 'server-activation-instructions',
          status: 'pass',
          message: 'Read-first server instructions are visible before deferred schemas load.',
        },
        {
          id: 'tool-discovery',
          status: 'pass',
          message: `All ${String(expectedTools.length)} MCP tools were discovered.`,
        },
        { id: 'write-proposal-apply', status: 'pass', message: 'Capture and apply completed over STDIO.' },
        { id: 'read-after-write', status: 'pass', message: 'The committed entry and evidence were read back.' },
        { id: 'search-after-write', status: 'pass', message: 'The committed entry was returned by search.' },
      ],
    };
  } finally {
    clearTimeout(timeout);
    child.kill('SIGTERM');
    await waitForClose(child);
    for (const resolveWaiter of waiters.values()) {
      resolveWaiter({ error: { message: stderr || 'The MCP process closed unexpectedly.' } });
    }
  }

  function request({ method, params }) {
    const id = nextId;
    nextId += 1;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolvePromise, rejectPromise) => {
      waiters.set(id, (message) => {
        if (message.error !== undefined) {
          rejectPromise(new Error(`${method} returned a protocol error.`));
          return;
        }
        resolvePromise(message);
      });
      const timer = setTimeout(() => {
        if (!waiters.has(id)) return;
        waiters.delete(id);
        rejectPromise(new Error(`${method} timed out.`));
      }, 10_000);
      timer.unref();
    });
  }

  function failPending(error) {
    for (const resolveWaiter of waiters.values()) resolveWaiter({ error: { message: error.message } });
    waiters.clear();
  }
}

function clientCommandChecks() {
  const commands = generateRuntimeClientCommands('/tmp/auto-knowledge-sync-runtime.yaml');
  const expected = 'docker compose --file /tmp/auto-knowledge-sync-runtime.yaml run --rm --no-deps --no-TTY mcp';
  if (!commands.codex.includes(`codex mcp add auto-knowledge-sync -- ${expected}`)) {
    throw new Error('The generated Codex registration command does not match the stable STDIO contract.');
  }
  if (!commands.claude.includes(`claude mcp add --transport stdio --scope user auto-knowledge-sync -- ${expected}`)) {
    throw new Error('The generated Claude Code registration command does not match the stable STDIO contract.');
  }
  return [
    { id: 'client-command-contract', status: 'pass', message: 'Codex and Claude Code stable registration commands are valid.' },
  ];
}

function captureArguments() {
  return {
    idempotency_key: 'client-smoke-capture-operation',
    entry: {
      frontmatter: {
        schema_version: 2,
        id: ENTRY_ID,
        title: 'Optimistic concurrency for repository writes',
        aliases: ['conditional write'],
        knowledge_type: 'mechanism',
        status: 'verified',
        confidence: 'high',
        volatility: 'low',
        created_at: '2026-08-20T10:00:00.000Z',
        updated_at: '2026-08-20T10:00:00.000Z',
        verified_at: '2026-08-20T10:00:00.000Z',
        version_scope: [{ system: 'generic', constraint: 'all versions' }],
        derivation: 'synthetic-reproduction',
        tags: ['concurrency', 'data-integrity'],
        relations: [],
        evidence_ids: [EVIDENCE_ID],
        supersedes: [],
        superseded_by: [],
      },
      markdown_body: entryBody(),
    },
    evidence: [
      {
        frontmatter: {
          schema_version: 1,
          id: EVIDENCE_ID,
          title: 'Two-writer conditional update experiment',
          evidence_type: 'reproducible-experiment',
          created_at: '2026-08-20T10:00:00.000Z',
          updated_at: '2026-08-20T10:00:00.000Z',
          version_scope: [{ system: 'synthetic document store', constraint: '1' }],
          supports_claims: [
            'A conditional write rejects a stale expected revision instead of replacing newer state.',
          ],
          environment: [{ system: 'synthetic document store', constraint: '1' }],
          result: 'passed',
        },
        markdown_body: evidenceBody(),
      },
    ],
    portability_attestation: {
      private_context_influenced: false,
      independent_of_source_context: true,
      organization_specific_facts_removed: true,
      justification:
        'The mechanism and synthetic example apply to any versioned shared state and contain no source-environment facts.',
    },
    source_context: {
      contained_source_code: false,
      private_comparison_fragments: [],
    },
  };
}

function entryBody() {
  return `# Optimistic concurrency for repository writes

## Summary
Optimistic concurrency prevents silent lost updates by conditioning a write on the version that was read. Each writer carries the version it observed into the update request. A mismatch becomes an explicit conflict instead of silently replacing newer state.

## Problem
Two writers can otherwise overwrite one another after reading the same state, making the final result depend on timing rather than an explicit decision.

## Definition
An update is accepted only when its expected version still equals the current version held by the shared state.

## How it works
The reader records a version, prepares a change, and submits both values. The storage layer compares the supplied version with the current version and rejects a mismatch.

## Technical significance
This converts silent corruption into an explicit, recoverable conflict that a caller can reconcile from fresh state.

## When to use it
Use it for independently prepared writes to shared versioned state where conflicts are possible and retries can rebuild from the newest value.

## When not to use it
Avoid it when a single serialized writer already owns every mutation or when a conflict cannot be reconciled from a new read.

## Trade-offs and alternatives
Retries add complexity and can increase latency; pessimistic locking or a serialized queue are alternatives when conflicts are frequent.

## Independent example
Origin: independently-authored-synthetic
Example kind: conceptual

### Synthetic scenario
An isolated revision cell starts at revision seven and two imaginary writers independently observe that revision before proposing different values.

### Example
Writer Alpha proposes blue while Writer Beta proposes green, and both supply expected revision seven to the same synthetic cell.

### Expected result
One proposal advances the cell to revision eight while the other receives a conflict and changes nothing.

### How to verify
Procedure: apply both proposals sequentially to an isolated compare-and-swap model initialized at revision seven.
Pass condition: exactly one proposal succeeds, the final revision is eight, and the rejected proposal leaves no change.

## Failure modes and misconceptions
Retrying without rebuilding from the new version can repeat the lost-update bug, and a successful local write does not prove that a remote acknowledgement was durable.

## Verification and evidence
Evidence ${EVIDENCE_ID} records a synthetic exercise with two writers against the same base version; exactly one initial write succeeds.

## Related knowledge
Compare-and-swap and entity tags implement the same conditional-write principle.

## Revision notes
Initial independently written explanation for the protocol smoke gate.
`;
}

function evidenceBody() {
  return `# Two-writer conditional update experiment

## Problem
Two independently prepared updates can silently overwrite one another without a revision precondition.

## Claims supported
A conditional write rejects a stale expected revision instead of replacing newer state.

## Synthetic setup
An isolated in-memory document begins at revision seven and two synthetic writers read that same revision.

## Procedure
Each writer submits a different value with expected revision seven through a compare-and-swap operation.

## Expected result
Exactly one update succeeds and the other reports a revision conflict without changing the stored value.

## Observed result
The first update advanced the revision to eight and the second update was rejected as stale.

## Interpretation
The exercise demonstrates that an expected-version condition converts a lost update into an explicit conflict.

## Limitations
This synthetic result does not measure distributed latency, storage failures, or retry behavior under contention.

## Revision notes
Initial self-contained synthetic reproduction written independently for this protocol smoke gate.
`;
}

function structured(response, operation) {
  const value = response.result?.structuredContent;
  if (value === undefined || value === null || typeof value !== 'object') {
    throw new Error(`${operation} returned no structured MCP result.`);
  }
  return value;
}

function assertResponse(response, operation) {
  if (response.result === undefined) throw new Error(`${operation} returned no MCP result.`);
}

function stringValue(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} was missing.`);
  return value;
}

function safeCategories(details) {
  if (!Array.isArray(details)) return 'none';
  return details
    .map((detail) => (typeof detail?.category === 'string' ? detail.category : 'unknown'))
    .slice(0, 8)
    .join(',');
}

function assertEqual(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label} returned an unexpected result.`);
  }
}

async function waitForClose(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolvePromise) => {
    const timeout = setTimeout(resolvePromise, 2_000);
    child.once('close', () => {
      clearTimeout(timeout);
      resolvePromise();
    });
  });
}
