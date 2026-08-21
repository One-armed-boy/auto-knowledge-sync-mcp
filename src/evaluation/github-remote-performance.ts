import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { createDefaultConfig } from '../adapters/config/config.js';
import type { FetchLike } from '../adapters/github/github-rest-client.js';
import { createGitHubApplication } from '../composition-root.js';

const DEFAULT_RUNS = 20;
const DEFAULT_WARMUP_RUNS = 3;

export interface GitHubRemotePerformanceOptions {
  readonly repositorySlug: string;
  readonly tokenFile: string;
  readonly branch?: string;
  readonly query?: string;
  readonly runs?: number;
  readonly warmupRuns?: number;
  readonly fetchFunction?: FetchLike;
  readonly apiBaseUrl?: string;
}

interface OperationSample {
  readonly durationMs: number;
  readonly requestDurationsMs: readonly number[];
}

interface LatencySummary {
  readonly p50_ms: number;
  readonly p95_ms: number;
  readonly max_ms: number;
}

interface OperationReport {
  readonly samples: number;
  readonly end_to_end_ms: LatencySummary;
  readonly github_request_ms: LatencySummary;
  readonly github_requests_per_operation: LatencySummary;
}

export interface GitHubRemotePerformanceReport {
  readonly schema_version: 1;
  readonly evaluation_id: 'github-remote-performance.v1';
  readonly runtime: string;
  readonly measured_at: string;
  readonly subject: {
    readonly repository_fingerprint: string;
    readonly branch_fingerprint: string;
    readonly documents: number;
  };
  readonly conditions: {
    readonly transport: 'github-rest';
    readonly mutations_performed: false;
    readonly cache: 'ephemeral-local';
    readonly query_source: 'user-supplied' | 'entry-alias-or-title';
    readonly query_returned_result: true;
    readonly warmup_runs: number;
  };
  readonly operations: {
    readonly cold_search: OperationReport;
    readonly warm_search: OperationReport;
    readonly repository_status: OperationReport;
  };
  readonly slo: {
    readonly cold_search_under_10s: boolean;
    readonly warm_search_p95_under_3s: boolean;
    readonly repository_status_under_10s: boolean;
  };
}

export async function measureGitHubRemotePerformance(
  options: GitHubRemotePerformanceOptions,
): Promise<GitHubRemotePerformanceReport> {
  const runs = options.runs ?? DEFAULT_RUNS;
  const warmupRuns = options.warmupRuns ?? DEFAULT_WARMUP_RUNS;
  assertPositiveInteger(runs, 'runs');
  assertNonNegativeInteger(warmupRuns, 'warmupRuns');

  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'auto-knowledge-sync-github-benchmark-'));
  const recorder = new GitHubRequestRecorder(options.fetchFunction ?? fetch);
  try {
    const preflight = createGitHubApplication({
      config: createDefaultConfig(options.repositorySlug),
      tokenFile: options.tokenFile,
      ...(options.branch === undefined ? {} : { branch: options.branch }),
      fetchFunction: recorder.fetch,
      ...(options.apiBaseUrl === undefined ? {} : { apiBaseUrl: options.apiBaseUrl }),
      cacheDirectory: join(temporaryDirectory, 'preflight-cache'),
    });
    let snapshot;
    let branch: string;
    try {
      const diagnostics = await preflight.repository.diagnostics();
      if (typeof diagnostics.branch !== 'string') {
        throw new Error('GitHub diagnostics did not return a branch.');
      }
      branch = diagnostics.branch;
      snapshot = await preflight.repository.snapshot();
    } finally {
      preflight.close();
    }
    const query = selectQuery(snapshot.entries, options.query);

    const application = createGitHubApplication({
      config: createDefaultConfig(options.repositorySlug),
      tokenFile: options.tokenFile,
      ...(options.branch === undefined ? {} : { branch: options.branch }),
      fetchFunction: recorder.fetch,
      ...(options.apiBaseUrl === undefined ? {} : { apiBaseUrl: options.apiBaseUrl }),
      cacheDirectory: join(temporaryDirectory, 'benchmark-cache'),
    });
    try {
      const coldSearch = await recorder.measure('cold_search', () =>
        application.service.search({ query }),
      );
      assertSearchReturnedResult(coldSearch.value);

      for (let run = 0; run < warmupRuns; run += 1) {
        const warmup = await recorder.measure('warmup_search', () =>
          application.service.search({ query }),
        );
        assertSearchReturnedResult(warmup.value);
      }

      const warmSamples: OperationSample[] = [];
      for (let run = 0; run < runs; run += 1) {
        const warmSearch = await recorder.measure('warm_search', () =>
          application.service.search({ query }),
        );
        assertSearchReturnedResult(warmSearch.value);
        warmSamples.push(warmSearch.sample);
      }
      const repositoryStatus = await recorder.measure('repository_status', () =>
        application.service.repositoryStatus(),
      );

      const coldReport = summarizeOperation([coldSearch.sample]);
      const warmReport = summarizeOperation(warmSamples);
      const statusReport = summarizeOperation([repositoryStatus.sample]);
      return {
        schema_version: 1,
        evaluation_id: 'github-remote-performance.v1',
        runtime: process.version,
        measured_at: new Date().toISOString(),
        subject: {
          repository_fingerprint: fingerprint(options.repositorySlug),
          branch_fingerprint: fingerprint(branch),
          documents: snapshot.entries.length,
        },
        conditions: {
          transport: 'github-rest',
          mutations_performed: false,
          cache: 'ephemeral-local',
          query_source: options.query === undefined ? 'entry-alias-or-title' : 'user-supplied',
          query_returned_result: true,
          warmup_runs: warmupRuns,
        },
        operations: {
          cold_search: coldReport,
          warm_search: warmReport,
          repository_status: statusReport,
        },
        slo: {
          cold_search_under_10s: coldReport.end_to_end_ms.max_ms <= 10_000,
          warm_search_p95_under_3s: warmReport.end_to_end_ms.p95_ms <= 3_000,
          repository_status_under_10s: statusReport.end_to_end_ms.max_ms <= 10_000,
        },
      };
    } finally {
      application.close();
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export function summarizeOperation(samples: readonly OperationSample[]): OperationReport {
  if (samples.length === 0) throw new Error('An operation requires at least one sample.');
  const requestDurations = samples.flatMap((sample) => sample.requestDurationsMs);
  return {
    samples: samples.length,
    end_to_end_ms: summarizeLatency(samples.map((sample) => sample.durationMs)),
    github_request_ms: summarizeLatency(requestDurations),
    github_requests_per_operation: summarizeLatency(
      samples.map((sample) => sample.requestDurationsMs.length),
    ),
  };
}

function selectQuery(
  entries: readonly { readonly frontmatter: { readonly title: string; readonly aliases: readonly string[] } }[],
  requestedQuery: string | undefined,
): string {
  if (requestedQuery !== undefined) {
    if (requestedQuery.trim().length === 0) throw new Error('The benchmark query cannot be empty.');
    return requestedQuery;
  }
  const first = entries[0];
  if (first === undefined) {
    throw new Error('The configured repository has no knowledge entries to benchmark.');
  }
  return first.frontmatter.aliases[0] ?? first.frontmatter.title;
}

function assertSearchReturnedResult(result: Record<string, unknown>): void {
  if (result.result_count !== undefined && Number(result.result_count) > 0) return;
  throw new Error(
    'The benchmark query returned no result; choose a known matching query before recording latency.',
  );
}

function summarizeLatency(values: readonly number[]): LatencySummary {
  if (values.length === 0) {
    return { p50_ms: 0, p95_ms: 0, max_ms: 0 };
  }
  return {
    p50_ms: round(percentile(values, 0.5)),
    p95_ms: round(percentile(values, 0.95)),
    max_ms: round(Math.max(...values)),
  };
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return sorted[index] ?? 0;
}

function fingerprint(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
}

class GitHubRequestRecorder {
  #activeOperation: string | undefined;

  readonly #requestDurations = new Map<string, number[]>();

  public constructor(private readonly delegate: FetchLike) {}

  public readonly fetch: FetchLike = async (input, init) => {
    const startedAt = performance.now();
    try {
      return await this.delegate(input, init);
    } finally {
      if (this.#activeOperation !== undefined) {
        const durations = this.#requestDurations.get(this.#activeOperation) ?? [];
        durations.push(performance.now() - startedAt);
        this.#requestDurations.set(this.#activeOperation, durations);
      }
    }
  };

  public async measure<T>(
    operation: string,
    action: () => Promise<T>,
  ): Promise<{ readonly value: T; readonly sample: OperationSample }> {
    if (this.#activeOperation !== undefined) throw new Error('GitHub benchmark operations cannot overlap.');
    const existing = this.#requestDurations.get(operation)?.length ?? 0;
    const startedAt = performance.now();
    this.#activeOperation = operation;
    try {
      const value = await action();
      const requests = this.#requestDurations.get(operation) ?? [];
      return {
        value,
        sample: {
          durationMs: performance.now() - startedAt,
          requestDurationsMs: requests.slice(existing),
        },
      };
    } finally {
      this.#activeOperation = undefined;
    }
  }
}
