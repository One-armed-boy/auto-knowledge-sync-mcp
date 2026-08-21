import { performance } from 'node:perf_hooks';

import { scanMaintenance } from '../domain/maintenance-scan.js';
import type { KnowledgeEntry } from '../domain/types.js';

const DOCUMENT_COUNT = 10_000;
const DEFAULT_RUNS = 50;
const BUDGET_MS = 200;

export interface InlineMaintenancePerformanceReport {
  readonly schema_version: 1;
  readonly evaluation_id: 'inline-maintenance.frontmatter.v1';
  readonly runtime: string;
  readonly documents: number;
  readonly runs: number;
  readonly metrics: {
    readonly p50_ms: number;
    readonly p95_ms: number;
    readonly max_ms: number;
    readonly complete_scans: number;
    readonly partial_scans: number;
  };
  readonly scope: string;
  readonly slo: {
    readonly p95_under_200ms: boolean;
  };
}

export function measureInlineMaintenancePerformance(
  runs = DEFAULT_RUNS,
): InlineMaintenancePerformanceReport {
  if (!Number.isInteger(runs) || runs < 1) throw new Error('runs must be a positive integer.');
  const entries = createEntries(DOCUMENT_COUNT);
  const durations: number[] = [];
  let completeScans = 0;
  let partialScans = 0;
  for (let run = 0; run < runs; run += 1) {
    const startedAt = performance.now();
    const scan = scanMaintenance(
      { head: 'inline-benchmark-head', entries, evidence: [], reviews: [] },
      {
        checks: ['stale', 'duplicate', 'broken-relations', 'taxonomy'],
        asOf: new Date('2026-08-21T00:00:00.000Z'),
        maximumCandidates: 20,
        shouldStop: () => performance.now() - startedAt >= BUDGET_MS,
      },
    );
    durations.push(performance.now() - startedAt);
    if (scan.budgetExhausted) partialScans += 1;
    else completeScans += 1;
  }
  const p50 = percentile(durations, 0.5);
  const p95 = percentile(durations, 0.95);
  const max = Math.max(...durations);
  return {
    schema_version: 1,
    evaluation_id: 'inline-maintenance.frontmatter.v1',
    runtime: process.version,
    documents: DOCUMENT_COUNT,
    runs,
    metrics: {
      p50_ms: round(p50),
      p95_ms: round(p95),
      max_ms: round(max),
      complete_scans: completeScans,
      partial_scans: partialScans,
    },
    scope:
      'Validated frontmatter scan only; remote HEAD lookup, repository snapshot, privacy validation, and derived-index refresh are measured separately.',
    slo: { p95_under_200ms: p95 <= BUDGET_MS },
  };
}

function createEntries(count: number): readonly KnowledgeEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    frontmatter: {
      schema_version: 2,
      id: syntheticEntryId(index),
      title: `Synthetic inline mechanism ${String(index).padStart(5, '0')}`,
      aliases: [`inline-mechanism-${String(index).padStart(5, '0')}`],
      knowledge_type: 'mechanism',
      status: 'verified',
      confidence: 'high',
      volatility: 'low',
      created_at: '2026-08-20T10:00:00.000Z',
      updated_at: '2026-08-20T10:00:00.000Z',
      verified_at: '2026-08-20T10:00:00.000Z',
      version_scope: [{ system: 'synthetic-benchmark', constraint: 'all versions' }],
      derivation: 'synthetic-reproduction',
      tags: ['benchmark', 'mechanism'],
      relations: [
        {
          type: 'related-to',
          target_id: syntheticEntryId((index + 1) % count),
        },
      ],
      evidence_ids: [],
      supersedes: [],
      superseded_by: [],
    },
    markdownBody: '',
  }));
}

function syntheticEntryId(index: number): string {
  return `018f1e50-7a2b-7c3d-8e4f-${String(index).padStart(12, '0')}`;
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return sorted[index] ?? 0;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === `file://${entrypoint}`) {
  try {
    process.stdout.write(`${JSON.stringify(measureInlineMaintenancePerformance(), null, 2)}\n`);
  } catch {
    process.stderr.write('Inline maintenance performance evaluation failed.\n');
    process.exitCode = 1;
  }
}
