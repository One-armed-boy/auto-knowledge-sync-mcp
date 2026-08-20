import { mkdtempSync, rmSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SqliteSearchIndex } from '../adapters/sqlite/sqlite-search-index.js';
import type { KnowledgeEntry } from '../domain/types.js';

const DOCUMENT_COUNT = 10_000;
const SECTION_COUNT = 5;
const QUERY_RUNS = 50;

async function main(): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'auto-knowledge-sync-search-benchmark-'));
  const index = new SqliteSearchIndex(join(directory, 'search.sqlite'));
  const entries = createEntries(DOCUMENT_COUNT);
  try {
    const fullStart = performance.now();
    await index.sync('benchmark-head-1', entries);
    const fullRebuildMs = performance.now() - fullStart;

    const queryDurationsMs: number[] = [];
    for (let run = 0; run < QUERY_RUNS; run += 1) {
      const queryStart = performance.now();
      await index.search({
        query: `mechanism-${String((run * 137) % DOCUMENT_COUNT)}`,
        limit: 8,
        statuses: ['verified'],
      });
      queryDurationsMs.push(performance.now() - queryStart);
    }

    const first = entries[0];
    if (first === undefined) throw new Error('The benchmark requires at least one document.');
    const changed: KnowledgeEntry = {
      ...first,
      markdownBody: `${first.markdownBody}\n\n## Revised\nA changed synthetic section.`,
    };
    const incrementalStart = performance.now();
    await index.syncIncremental(
      'benchmark-head-2',
      [changed, ...entries.slice(1)],
      ['knowledge/mechanisms/entry-00000.md'],
      [
        { entryId: first.frontmatter.id, entry: null },
        { entryId: changed.frontmatter.id, entry: changed },
      ],
    );
    const singleChangeMs = performance.now() - incrementalStart;
    const p50Ms = percentile(queryDurationsMs, 0.5);
    const p95Ms = percentile(queryDurationsMs, 0.95);
    const report = {
      schema_version: 1,
      evaluation_id: 'search-performance.sqlite-fts5.v1',
      runtime: process.version,
      documents: DOCUMENT_COUNT,
      sections: DOCUMENT_COUNT * SECTION_COUNT,
      query_runs: QUERY_RUNS,
      metrics: {
        full_rebuild_ms: round(fullRebuildMs),
        warm_query_p50_ms: round(p50Ms),
        warm_query_p95_ms: round(p95Ms),
        single_changed_document_ms: round(singleChangeMs),
      },
      slo: {
        full_rebuild_under_60s: fullRebuildMs <= 60_000,
        warm_query_p95_under_500ms: p95Ms <= 500,
        single_change_under_2s: singleChangeMs <= 2_000,
      },
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    index.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function createEntries(count: number): readonly KnowledgeEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const serial = String(index).padStart(5, '0');
    return {
      frontmatter: {
        schema_version: 2,
        id: `018f1e50-7a2b-7c3d-8e4f-${serial.padStart(12, '0')}`,
        title: `Synthetic mechanism ${serial}`,
        aliases: [`mechanism-${serial}`],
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
        relations: [],
        evidence_ids: [],
        supersedes: [],
        superseded_by: [],
      },
      markdownBody: Array.from(
        { length: SECTION_COUNT },
        (_, section) =>
          `## Section ${String(section + 1)}\nThe synthetic mechanism-${serial} explains a reusable technical behavior and its trade-offs.`,
      ).join('\n\n'),
    };
  });
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return sorted[index] ?? 0;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

void main().catch((error: unknown) => {
  process.stderr.write('Search performance evaluation failed.\n');
  process.exitCode = 1;
  void error;
});
