import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { createInMemoryApplication } from '../src/composition-root.js';
import { createMcpServer, TOOL_NAMES } from '../src/mcp/create-server.js';
import {
  COMPLETE_BODY,
  EVIDENCE_ID,
  mcpEntry,
  mcpEvidence,
  mcpPortabilityAttestation,
  validEntry,
  mcpReview,
  validRegressionCase,
} from './fixtures.js';

describe('MCP contract', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    await Promise.all(closers.splice(0).map(async (close) => close()));
  });

  it('discovers all tools and completes the fake vertical slice over MCP', async () => {
    const service = createInMemoryApplication(createDefaultConfig('owner/knowledge'));
    const server = createMcpServer(service);
    const client = new Client({ name: 'contract-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    closers.push(async () => client.close(), async () => server.close());

    const listing = await client.listTools();
    expect(listing.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());

    const preparation = await client.callTool({
      name: 'prepare_capture',
      arguments: {
        title: 'Optimistic concurrency for repository writes',
        knowledge_type: 'mechanism',
        verification_basis: 'synthetic-reproduction',
        private_context_influenced: false,
      },
    });
    expect(preparation.structuredContent).toMatchObject({
      ok: true,
      status: 'template_ready',
      data: {
        persisted: false,
        canonical: false,
        next_tool: 'capture_knowledge',
        capture_payload: {
          entry: { frontmatter: { derivation: 'synthetic-reproduction' } },
          portability_attestation: { private_context_influenced: false },
        },
      },
    });
    expect(JSON.stringify(preparation.structuredContent)).toContain('{{');

    const capture = await client.callTool({
      name: 'capture_knowledge',
      arguments: {
        idempotency_key: 'mcp-capture-operation',
        entry: mcpEntry(),
        evidence: [mcpEvidence()],
        portability_attestation: mcpPortabilityAttestation(),
        source_context: {
          contained_source_code: false,
          private_comparison_fragments: [],
        },
      },
    });
    const captureData = capture.structuredContent as Record<string, unknown>;
    expect(captureData).toMatchObject({ ok: true, status: 'approval_required' });
    const innerCapture = captureData.data as Record<string, unknown>;

    const apply = await client.callTool({
      name: 'apply_proposal',
      arguments: {
        proposal_id: innerCapture.proposal_id,
        proposal_digest: innerCapture.proposal_digest,
        idempotency_key: 'mcp-apply-operation',
        expected_head: innerCapture.base_head,
      },
    });
    expect(apply.structuredContent).toMatchObject({ ok: true, status: 'committed' });
    const applyData = apply.structuredContent as {
      readonly data: { readonly head: string };
    };

    const get = await client.callTool({
      name: 'get_knowledge',
      arguments: { entry_id: validEntry().frontmatter.id, include: ['body', 'evidence'] },
    });
    expect(get.structuredContent).toMatchObject({ ok: true });
    expect(JSON.stringify(get.structuredContent)).toContain(EVIDENCE_ID);
    expect(JSON.stringify(get.structuredContent)).toContain('markdown_body');

    const challenge = await client.callTool({
      name: 'challenge_knowledge',
      arguments: {
        idempotency_key: 'mcp-challenge-operation',
        target_entry_id: validEntry().frontmatter.id,
        challenge: {
          review: mcpReview(),
          evidence: [],
        },
        revised_entry: mcpEntry(
          validEntry({
            status: 'disputed',
            confidence: 'medium',
            updated_at: '2026-08-20T12:00:00.000Z',
          }),
        ),
        portability_attestation: mcpPortabilityAttestation(),
        source_context: {
          contained_source_code: false,
          private_comparison_fragments: [],
        },
      },
    });
    expect(challenge.structuredContent).toMatchObject({
      ok: true,
      status: 'approval_required',
    });

    const maintenance = await client.callTool({
      name: 'maintain_knowledge',
      arguments: {
        mode: 'scan',
        scope: {
          entry_ids: [validEntry().frontmatter.id],
          knowledge_types: ['mechanism'],
        },
        checks: ['taxonomy'],
        budget_ms: 200,
      },
    });
    expect(maintenance.structuredContent).toMatchObject({
      ok: true,
      status: 'completed',
      data: { scanned_entries: 1, checks_run: ['taxonomy'] },
    });

    const audit = await client.callTool({
      name: 'audit_knowledge',
      arguments: {
        mode: 'inspect',
        scope: { entry_ids: [validEntry().frontmatter.id], knowledge_types: [] },
        checks: ['retrieval-coverage', 'verification-readiness'],
        budget_ms: 200,
      },
    });
    expect(audit.structuredContent).toMatchObject({
      ok: true,
      status: 'completed',
      data: {
        mode: 'inspect',
        scanned_entries: 1,
        semantic_review_required: true,
        audit_packet: {
          entry: { frontmatter: { id: validEntry().frontmatter.id } },
        },
      },
    });

    const repair = await client.callTool({
      name: 'maintain_knowledge',
      arguments: {
        mode: 'repair-plan',
        repair: { target_commit: applyData.data.head, strategy: 'auto' },
      },
    });
    expect(repair.structuredContent).toMatchObject({
      ok: true,
      status: 'completed',
      data: {
        repair_plan: {
          target_commit: applyData.data.head,
          recommended_strategy: 'forward-repair',
          history_rewrite: false,
          force_push: false,
          atomic_commit_required: true,
          ready_for_proposal: true,
        },
      },
    });

    const impact = await client.callTool({
      name: 'maintain_knowledge',
      arguments: {
        mode: 'plan',
        structural_change: {
          kind: 'reclassify',
          source_entry_ids: [validEntry().frontmatter.id],
          target_entry_ids: [],
          target_knowledge_type: 'pattern',
        },
      },
    });
    expect(impact.structuredContent).toMatchObject({
      ok: true,
      status: 'completed',
      data: {
        impact_plan: {
          kind: 'reclassify',
          target_knowledge_type: 'pattern',
          atomic_commit_required: true,
          ready_for_proposal: true,
        },
      },
    });
    const impactData = impact.structuredContent as {
      readonly data: { readonly plan_digest: string; readonly repository_head: string };
    };
    const structuralProposal = await client.callTool({
      name: 'maintain_knowledge',
      arguments: {
        mode: 'propose',
        structural_change: {
          kind: 'reclassify',
          source_entry_ids: [validEntry().frontmatter.id],
          target_entry_ids: [],
          target_knowledge_type: 'pattern',
        },
        plan_digest: impactData.data.plan_digest,
        structural_transformation: {
          entries: [
            mcpEntry(
              validEntry({
                knowledge_type: 'pattern',
                updated_at: '2026-08-20T12:00:00.000Z',
              }),
            ),
          ],
          evidence: [],
          reviews: [],
          regression_cases: [
            validRegressionCase({
              target_entry_ids: [validEntry().frontmatter.id],
              expected_entry_ids: [validEntry().frontmatter.id],
            }),
          ],
        },
        idempotency_key: 'contract-structural-reclassify',
        expected_head: impactData.data.repository_head,
      },
    });
    expect(structuralProposal.structuredContent).toMatchObject({
      ok: true,
      status: 'approval_required',
      data: { safe_diff: { operation: 'structural-batch' } },
    });

    const search = await client.callTool({
      name: 'search_knowledge',
      arguments: { query: 'optimistic concurrency' },
    });
    expect(search.structuredContent).toMatchObject({
      ok: true,
      data: {
        result_count: 1,
        inline_maintenance: {
          source: 'validated-frontmatter',
          index_fresh: true,
          budget_ms: 200,
          budget_exhausted: false,
        },
      },
    });
  });

  it('negotiates on stdio without non-protocol output contamination', async () => {
    const messages = [
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'stdio-contract-test', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    ]
      .map((message) => JSON.stringify(message))
      .join('\n')
      .concat('\n');
    const input = new PassThrough();
    const output = new PassThrough();
    const service = createInMemoryApplication(createDefaultConfig('owner/knowledge'));
    const handle = serveStdio(() => createMcpServer(service), {
      transport: new StdioServerTransport(input, output),
    });
    closers.push(async () => handle.close());
    const wireOutput = new Promise<string>((resolve, reject) => {
      let buffer = '';
      const timeout = setTimeout(() => {
        reject(new Error('Timed out waiting for stdio responses.'));
      }, 2_000);
      output.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        if (buffer.trim().split('\n').length >= 2) {
          clearTimeout(timeout);
          resolve(buffer);
        }
      });
    });

    input.write(messages);
    const responseText = await wireOutput;
    const responses = responseText
      .trim()
      .split('\n')
      .map((line): unknown => JSON.parse(line));

    expect(responses).toHaveLength(2);
    expect(JSON.stringify(responses)).toContain('auto-knowledge-sync');
    for (const toolName of TOOL_NAMES) expect(JSON.stringify(responses)).toContain(toolName);
  });

  it('never returns a rejected secret canary through MCP content or structured output', async () => {
    const service = createInMemoryApplication(createDefaultConfig('owner/knowledge'));
    const server = createMcpServer(service);
    const client = new Client({ name: 'canary-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    closers.push(async () => client.close(), async () => server.close());

    const canary = 'github_pat_mcp_canary_abcdefghijklmnopqrstuvwxyz';
    const entry = validEntry();
    const result = await client.callTool({
      name: 'capture_knowledge',
      arguments: {
        idempotency_key: 'mcp-secret-canary',
        entry: mcpEntry({ ...entry, markdownBody: `${COMPLETE_BODY}\n${canary}` }),
        evidence: [mcpEvidence()],
        portability_attestation: mcpPortabilityAttestation(),
        source_context: {
          contained_source_code: false,
          private_comparison_fragments: [],
        },
      },
    });
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain(canary);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      error: { code: 'PRIVACY_REJECTED' },
    });
  });
});
