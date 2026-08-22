import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { describe, expect, it, vi } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { GitHubKnowledgeRepository } from '../src/adapters/github/github-knowledge-repository.js';
import { GitHubRestClient } from '../src/adapters/github/github-rest-client.js';
import { InMemorySearchIndex } from '../src/adapters/memory/in-memory-search-index.js';
import {
  SqliteSearchIndex,
  sqliteArtifactPaths,
} from '../src/adapters/sqlite/sqlite-search-index.js';
import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import { KnowledgeService } from '../src/application/knowledge-service.js';
import { AppError } from '../src/domain/errors.js';
import type { ApprovalMode, Proposal, SecurityFinding } from '../src/domain/types.js';
import {
  evaluateLeakageCanary,
  LEAKAGE_SINK_INVENTORY,
} from '../src/evaluation/leakage-canary-evaluation.js';
import type { LeakageSinkObservation } from '../src/evaluation/leakage-canary-evaluation.js';
import { createMcpServer } from '../src/mcp/create-server.js';
import type { Clock } from '../src/ports/clock.js';
import type { PrivacyScanner } from '../src/ports/privacy-scanner.js';
import type { ProposalStore } from '../src/ports/proposal-store.js';
import type { SearchIndex } from '../src/ports/search-index.js';
import { FakeGitHub } from './fake-github.js';
import {
  COMPLETE_BODY,
  mcpEntry,
  mcpEvidence,
  mcpPortabilityAttestation,
  validEntry,
  validEvidence,
  validPortabilityAttestation,
  withRunnableIndependentExample,
} from './fixtures.js';

class FixedClock implements Clock {
  public now(): Date {
    return new Date('2026-08-20T12:00:00.000Z');
  }
}

class RecordingProposalStore implements ProposalStore {
  readonly puts: Proposal[] = [];
  readonly #proposals = new Map<string, Proposal>();

  public put(proposal: Proposal): void {
    this.puts.push(proposal);
    this.#proposals.set(proposal.id, proposal);
  }

  public get(proposalId: string): Proposal | undefined {
    return this.#proposals.get(proposalId);
  }

  public wasExpired(): boolean {
    return false;
  }

  public findByIdempotencyKey(idempotencyKey: string): Proposal | undefined {
    return [...this.#proposals.values()].find(
      (proposal) => proposal.idempotencyKey === idempotencyKey,
    );
  }

  public delete(proposalId: string): void {
    this.#proposals.delete(proposalId);
  }
}

class ThrowingScanner implements PrivacyScanner {
  public constructor(private readonly canary: string) {}

  public scan(): Promise<readonly SecurityFinding[]> {
    return Promise.reject(new Error(`scanner failure near ${this.canary}`));
  }
}

describe('full-sink leakage canary baseline', () => {
  it('keeps candidate and ephemeral comparison canaries out of every current sink', async () => {
    const canary = `${['github', 'pat', 'leakage', 'canary', 'abcdefghijklmnopqrstuvwx'].join('_')}/probe`;
    const fake = new FakeGitHub();
    const bootstrapRepository = repository(fake);
    await bootstrapRepository.bootstrap();
    const initialHead = fake.ref;
    fake.requests.length = 0;
    const artifactDirectory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-leakage-'));
    const artifactIndex = new SqliteSearchIndex(join(artifactDirectory, 'search.sqlite'));

    const stores: RecordingProposalStore[] = [];
    const applicationErrors: string[] = [];
    for (const approvalMode of ['always', 'on_risk', 'never'] as const) {
      const store = new RecordingProposalStore();
      stores.push(store);
      const service = application(
        fake,
        store,
        approvalMode,
        new BasicPrivacyScanner(),
        artifactIndex,
      );
      try {
        await service.capture(secretCapture(canary, `candidate-${approvalMode}`));
        expect.fail('Every approval mode must preserve the privacy hard gate.');
      } catch (error: unknown) {
        expect(error).toMatchObject({ code: 'PRIVACY_REJECTED' });
        applicationErrors.push(serializeError(error));
      }
    }

    const portabilityStore = new RecordingProposalStore();
    stores.push(portabilityStore);
    try {
      await application(
        fake,
        portabilityStore,
        'never',
        new BasicPrivacyScanner(),
        artifactIndex,
      ).capture({
        entry: validEntry(),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation({
          justification: `The generic claim is portable, but this unsafe declaration contains ${canary}.`,
        }),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'portability-canary',
      });
      expect.fail('The portability declaration must pass the same privacy hard gate.');
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'PRIVACY_REJECTED' });
      applicationErrors.push(serializeError(error));
    }

    const failingStore = new RecordingProposalStore();
    stores.push(failingStore);
    const failingService = application(
      fake,
      failingStore,
      'never',
      new ThrowingScanner(canary),
      artifactIndex,
    );
    try {
      await failingService.capture({
        entry: validEntry(),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'scanner-failure-canary',
      });
      expect.fail('The scanner failure must fail closed.');
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'PRIVACY_REJECTED' });
      applicationErrors.push(serializeError(error));
    }

    const stdioStore = new RecordingProposalStore();
    stores.push(stdioStore);
    const stdio = await callSecretCaptureOverStdio(
      application(
        fake,
        stdioStore,
        'never',
        new BasicPrivacyScanner(),
        artifactIndex,
      ),
      canary,
    );
    expect(stdio.toolResult).toMatchObject({
      isError: true,
      structuredContent: { ok: false, error: { code: 'PRIVACY_REJECTED' } },
    });

    expect(fake.ref).toBe(initialHead);
    expect(fake.requests.filter((request) => request.method !== 'GET')).toHaveLength(0);
    expect(stores.flatMap((store) => store.puts)).toHaveLength(0);

    const comparisonStore = new RecordingProposalStore();
    stores.push(comparisonStore);
    const comparisonService = application(
      fake,
      comparisonStore,
      'always',
      new BasicPrivacyScanner(),
      artifactIndex,
    );
    const comparisonFragment = independentPrivateFragment(canary);
    const server = createMcpServer(comparisonService);
    const client = new Client({ name: 'comparison-canary-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const comparisonResults: {
      readonly content?: unknown;
      readonly structuredContent?: unknown;
    }[] = [];
    try {
      const capture = await client.callTool({
        name: 'capture_knowledge',
        arguments: {
          idempotency_key: 'ephemeral-comparison-capture',
          entry: mcpEntry({
            ...validEntry(),
            markdownBody: withRunnableIndependentExample(),
          }),
          evidence: [mcpEvidence()],
          portability_attestation: mcpPortabilityAttestation(),
          source_context: {
            contained_source_code: true,
            private_comparison_fragments: [comparisonFragment],
          },
        },
      });
      comparisonResults.push(capture);
      expect(capture.structuredContent).toMatchObject({
        ok: true,
        data: {
          status: 'approval_required',
          safe_diff: { source_comparison_required_on_apply: true },
        },
      });
      expect(JSON.stringify(comparisonStore.puts)).not.toContain(canary);
      const captureEnvelope = capture.structuredContent as Record<string, unknown>;
      const proposal = captureEnvelope.data as Record<string, unknown>;

      const missingComparison = await client.callTool({
        name: 'apply_proposal',
        arguments: {
          proposal_id: proposal.proposal_id,
          proposal_digest: proposal.proposal_digest,
          idempotency_key: 'ephemeral-comparison-apply-missing',
          expected_head: proposal.base_head,
        },
      });
      comparisonResults.push(missingComparison);
      expect(missingComparison).toMatchObject({
        isError: true,
        structuredContent: {
          ok: false,
          error: { code: 'SOURCE_COMPARISON_REQUIRED' },
        },
      });

      const apply = await client.callTool({
        name: 'apply_proposal',
        arguments: {
          proposal_id: proposal.proposal_id,
          proposal_digest: proposal.proposal_digest,
          idempotency_key: 'ephemeral-comparison-apply',
          expected_head: proposal.base_head,
          source_context: {
            contained_source_code: true,
            private_comparison_fragments: [comparisonFragment],
          },
        },
      });
      comparisonResults.push(apply);
      expect(apply.structuredContent).toMatchObject({
        ok: true,
        data: { status: 'committed' },
      });
    } finally {
      await Promise.all([client.close(), server.close()]);
    }

    const artifactPaths = sqliteArtifactPaths(artifactIndex.databasePath);
    const cacheArtifacts = await readExistingArtifacts(artifactPaths.cache);
    const temporaryArtifacts = await readExistingArtifacts(artifactPaths.temporary);
    artifactIndex.close();

    const observations: LeakageSinkObservation[] = [
      { sink: 'stdout', status: 'observed', values: [stdio.stdout] },
      { sink: 'stderr', status: 'observed', values: [stdio.stderr] },
      {
        sink: 'mcp-content',
        status: 'observed',
        values: [
          JSON.stringify(stdio.toolResult.content),
          ...comparisonResults.map((result) => JSON.stringify(result.content)),
        ],
      },
      {
        sink: 'mcp-structured-content',
        status: 'observed',
        values: [
          JSON.stringify(stdio.toolResult.structuredContent),
          ...comparisonResults.map((result) => JSON.stringify(result.structuredContent)),
        ],
      },
      { sink: 'application-error', status: 'observed', values: applicationErrors },
      {
        sink: 'proposal-store',
        status: 'observed',
        values: stores.flatMap((store) => store.puts.map((proposal_) => JSON.stringify(proposal_))),
      },
      {
        sink: 'github-request',
        status: 'observed',
        values: fake.requests.flatMap((request) => [request.path, request.body ?? '']),
      },
      { sink: 'github-blob', status: 'observed', values: [...fake.blobs.values()] },
      {
        sink: 'github-commit-message',
        status: 'observed',
        values: [...fake.commits.values()].map((commit) => commit.message),
      },
      {
        sink: 'local-artifact-cache',
        status: 'observed',
        values: cacheArtifacts,
      },
      {
        sink: 'local-artifact-temp',
        status: 'observed',
        values: temporaryArtifacts,
      },
    ];
    const report = evaluateLeakageCanary(canary, 9, observations);
    const expected = JSON.parse(
      await readFile(
        resolve(process.cwd(), 'evaluation/results/leakage-canary-baseline.v1.json'),
        'utf8',
      ),
    ) as unknown;

    expect(report).toEqual(expected);
    expect(report.passed).toBe(true);
    expect(report.summary).toEqual({ required: 9, passed: 11, failed: 0, not_applicable: 0 });
    expect(JSON.stringify(report)).not.toContain(canary);
  });

  it('reports direct and encoded leakage without echoing the canary', () => {
    const canary = `${['github', 'pat', 'report', 'canary', 'abcdefghijklmnopqrstuvwx'].join('_')}/probe`;
    const observations = LEAKAGE_SINK_INVENTORY.map((sink): LeakageSinkObservation =>
      sink.applicability === 'conditional'
        ? {
            sink: sink.id,
            status: 'not-applicable',
            reason: 'This conditional sink is absent from the current product mutation path.',
          }
        : {
            sink: sink.id,
            status: 'observed',
            values:
              sink.id === 'stdout'
                ? [canary]
                : sink.id === 'stderr'
                  ? [Buffer.from(canary, 'utf8').toString('base64')]
                  : [],
          },
    );

    const report = evaluateLeakageCanary(canary, 1, observations);
    expect(report).toMatchObject({ passed: false, summary: { failed: 2 } });
    expect(JSON.stringify(report)).not.toContain(canary);
  });

  it('rejects missing sinks and not-applicable claims for required sinks', () => {
    const canary = 'synthetic-leakage-canary-value';
    expect(() => evaluateLeakageCanary(canary, 1, [])).toThrow(/stdout.*missing/u);
    const observations = LEAKAGE_SINK_INVENTORY.map((sink): LeakageSinkObservation => ({
      sink: sink.id,
      status: 'not-applicable',
      reason: 'A deliberately invalid not-applicable reason for contract testing.',
    }));
    expect(() => evaluateLeakageCanary(canary, 1, observations)).toThrow(
      /Required leakage sink stdout/u,
    );

    const implementedConditionalSinks = LEAKAGE_SINK_INVENTORY.map(
      (sink): LeakageSinkObservation => ({
        sink: sink.id,
        status: 'observed',
        values: [],
      }),
    );
    expect(evaluateLeakageCanary(canary, 1, implementedConditionalSinks)).toMatchObject({
      passed: true,
      summary: { required: 9, passed: 11, failed: 0, not_applicable: 0 },
    });
  });
});

function repository(fake: FakeGitHub): GitHubKnowledgeRepository {
  return new GitHubKnowledgeRepository(
    new GitHubRestClient(
      'owner/knowledge',
      () => Promise.resolve('github_pat_synthetic_test_token_1234567890'),
      fake.fetch,
    ),
    undefined,
    new FixedClock(),
  );
}

function application(
  fake: FakeGitHub,
  proposalStore: ProposalStore,
  approvalMode: ApprovalMode,
  scanner: PrivacyScanner = new BasicPrivacyScanner(),
  searchIndex: SearchIndex = new InMemorySearchIndex(),
): KnowledgeService {
  return new KnowledgeService(
    repository(fake),
    searchIndex,
    scanner,
    proposalStore,
    new FixedClock(),
    createDefaultConfig('owner/knowledge', approvalMode),
  );
}

async function readExistingArtifacts(paths: readonly string[]): Promise<readonly string[]> {
  const values: string[] = [];
  for (const path of paths) {
    try {
      values.push((await readFile(path)).toString('latin1'));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return values;
}

function secretCapture(canary: string, idempotencyKey: string) {
  return {
    entry: { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n${canary}` },
    evidenceCards: [validEvidence()],
    portabilityAttestation: validPortabilityAttestation(),
    sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
    idempotencyKey,
  } as const;
}

function independentPrivateFragment(canary: string): string {
  return `// ${canary}
export async function aggregateSyntheticReadings(readings: readonly number[]) {
  const buckets = new Map<number, number>();
  for (const reading of readings) {
    const bucket = Math.floor(reading / 10);
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
  }
  return [...buckets.entries()].sort(([left], [right]) => left - right);
}`;
}

function serializeError(error: unknown): string {
  if (error instanceof AppError) {
    return JSON.stringify({
      name: error.name,
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      remediation: error.remediation ?? null,
      details: error.details,
    });
  }
  return error instanceof Error
    ? JSON.stringify({ name: error.name, message: error.message })
    : JSON.stringify(error);
}

async function callSecretCaptureOverStdio(
  service: KnowledgeService,
  canary: string,
): Promise<{
  readonly stdout: string;
  readonly stderr: string;
  readonly toolResult: Record<string, unknown>;
}> {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(
    (chunk: string | Uint8Array) => {
      stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    },
  );
  const handle = serveStdio(() => createMcpServer(service), {
    transport: new StdioServerTransport(input, output),
  });
  try {
    const entry = validEntry();
    const messages = [
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'leakage-canary-test', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'capture_knowledge',
          arguments: {
            idempotency_key: 'stdio-leakage-canary',
            entry: mcpEntry({ ...entry, markdownBody: `${COMPLETE_BODY}\n${canary}` }),
            evidence: [mcpEvidence()],
            portability_attestation: mcpPortabilityAttestation(),
            source_context: {
              contained_source_code: false,
              private_comparison_fragments: [],
            },
          },
        },
      },
    ]
      .map((message) => JSON.stringify(message))
      .join('\n')
      .concat('\n');
    const stdout = await writeAndWaitForResponse(input, output, messages, 1);
    const response = stdout
      .trim()
      .split('\n')
      .map((line): Record<string, unknown> => JSON.parse(line) as Record<string, unknown>)
      .find((message) => message.id === 1);
    if (response === undefined || typeof response.result !== 'object' || response.result === null) {
      throw new Error('The stdio canary call did not return a tool result.');
    }
    return {
      stdout,
      stderr: stderrChunks.join(''),
      toolResult: response.result as Record<string, unknown>,
    };
  } finally {
    stderrSpy.mockRestore();
    await handle.close();
  }
}

function writeAndWaitForResponse(
  input: PassThrough,
  output: PassThrough,
  messages: string,
  responseId: number,
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    let buffer = '';
    const timeout = setTimeout(() => {
      rejectPromise(new Error('Timed out waiting for the leakage canary MCP response.'));
    }, 2_000);
    output.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const found = buffer
        .trim()
        .split('\n')
        .some((line) => {
          try {
            const message = JSON.parse(line) as { readonly id?: unknown };
            return message.id === responseId;
          } catch {
            return false;
          }
        });
      if (found) {
        clearTimeout(timeout);
        resolvePromise(buffer);
      }
    });
    input.write(messages);
  });
}
