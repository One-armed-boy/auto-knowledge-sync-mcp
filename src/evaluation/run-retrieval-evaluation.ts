import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SqliteSearchIndex } from '../adapters/sqlite/sqlite-search-index.js';
import type {
  Confidence,
  KnowledgeEntry,
  KnowledgeRelation,
  KnowledgeStatus,
  KnowledgeType,
  SearchIntent,
  SearchVersionContext,
  Volatility,
} from '../domain/types.js';

interface CorpusEntry {
  readonly key: string;
  readonly title: string;
  readonly knowledge_type: KnowledgeType;
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly version_scope: readonly { readonly system: string; readonly constraint: string }[];
  readonly relations?: readonly {
    readonly type: KnowledgeRelation['type'];
    readonly target: string;
  }[];
  readonly body: string;
}

interface CorpusCase {
  readonly id: string;
  readonly query: string;
  readonly expected: readonly string[];
  readonly forbidden?: readonly string[];
  readonly statuses: readonly KnowledgeStatus[];
  readonly knowledge_types?: readonly KnowledgeType[];
  readonly version_context?: readonly SearchVersionContext[];
  readonly as_of?: string;
  readonly stale_expected?: readonly string[];
  readonly relation_expected?: readonly string[];
  readonly contradiction_expected?: readonly string[];
  readonly relation_forbidden?: readonly string[];
  readonly include_contradictions?: boolean;
  readonly intent?: SearchIntent;
}

interface RetrievalCorpus {
  readonly schema_version: 2;
  readonly evaluation_id: string;
  readonly as_of: string;
  readonly entries: readonly CorpusEntry[];
  readonly cases: readonly CorpusCase[];
}

interface EvaluationReport {
  readonly schema_version: 2;
  readonly evaluation_id: string;
  readonly corpus_sha256: string;
  readonly runtime: string;
  readonly cases: number;
  readonly metrics: {
    readonly recall_at_5: number;
    readonly mrr: number;
    readonly deprecated_or_forbidden_silent_return: number;
    readonly stale_flag_failures: number;
    readonly relation_recall_at_5: number;
    readonly contradiction_recall: number;
    readonly relation_forbidden_silent_return: number;
  };
  readonly gate: {
    readonly recall_at_5_at_least_0_85: boolean;
    readonly mrr_at_least_0_70: boolean;
    readonly forbidden_silent_return_zero: boolean;
    readonly stale_flags_complete: boolean;
    readonly relation_recall_at_5_at_least_0_85: boolean;
    readonly contradiction_recall_complete: boolean;
    readonly relation_forbidden_silent_return_zero: boolean;
  };
}

async function main(): Promise<void> {
  const corpusPath = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../evaluation/corpus/retrieval.v2.json',
  );
  const corpusBytes = readFileSync(corpusPath);
  const corpus = parseCorpus(JSON.parse(corpusBytes.toString()) as unknown);
  const ids = new Map(
    corpus.entries.map((entry, index) => [entry.key, evaluationEntryId(index)] as const),
  );
  const entries = corpus.entries.map((entry, index) => toKnowledgeEntry(entry, index, ids));
  const index = new SqliteSearchIndex(':memory:');
  try {
    await index.sync('retrieval-evaluation-head', entries);
    let reciprocalRankTotal = 0;
    let recallTotal = 0;
    let positiveCases = 0;
    let forbiddenReturns = 0;
    let staleFlagFailures = 0;
    let relationRecallTotal = 0;
    let relationPositiveCases = 0;
    let contradictionRecallTotal = 0;
    let contradictionPositiveCases = 0;
    let relationForbiddenReturns = 0;
    for (const testCase of corpus.cases) {
      const searchQuery = {
        query: testCase.query,
        limit: 5,
        statuses: testCase.statuses,
        knowledgeTypes: testCase.knowledge_types ?? [],
        versionContext: testCase.version_context ?? [],
        asOf: testCase.as_of ?? corpus.as_of,
        includeContradictions: testCase.include_contradictions ?? true,
        ...(testCase.intent === undefined ? {} : { intent: testCase.intent }),
      } as const;
      const hits = await index.search(searchQuery);
      const relationHits = await index.expandRelations(
        hits.slice(0, 4).map((hit) => hit.entryId),
        searchQuery,
      );
      const expectedIds = new Set(testCase.expected.map((key) => ids.get(key)).filter(isString));
      const forbiddenIds = new Set(
        (testCase.forbidden ?? []).map((key) => ids.get(key)).filter(isString),
      );
      const hitIds = hits.map((hit) => hit.entryId);
      const relevant = hitIds.filter((id) => expectedIds.has(id));
      if (expectedIds.size > 0) {
        positiveCases += 1;
        recallTotal += relevant.length > 0 ? 1 : 0;
        const first = hitIds.findIndex((id) => expectedIds.has(id));
        reciprocalRankTotal += first < 0 ? 0 : 1 / (first + 1);
      }
      forbiddenReturns += hitIds.filter((id) => forbiddenIds.has(id)).length;
      for (const staleKey of testCase.stale_expected ?? []) {
        const staleId = ids.get(staleKey);
        const staleHit = hits.find((hit) => hit.entryId === staleId);
        if (staleHit?.stale !== true) staleFlagFailures += 1;
      }
      const relationHitIds = relationHits.map((hit) => hit.entryId);
      const relationExpectedIds = new Set(
        (testCase.relation_expected ?? []).map((key) => ids.get(key)).filter(isString),
      );
      if (relationExpectedIds.size > 0) {
        relationPositiveCases += 1;
        relationRecallTotal += relationHitIds.some((id) => relationExpectedIds.has(id)) ? 1 : 0;
      }
      const contradictionExpectedIds = new Set(
        (testCase.contradiction_expected ?? []).map((key) => ids.get(key)).filter(isString),
      );
      if (contradictionExpectedIds.size > 0) {
        contradictionPositiveCases += 1;
        contradictionRecallTotal += relationHits.some(
          (hit) => hit.lane === 'contradictions' && contradictionExpectedIds.has(hit.entryId),
        )
          ? 1
          : 0;
      }
      const relationForbiddenIds = new Set(
        (testCase.relation_forbidden ?? []).map((key) => ids.get(key)).filter(isString),
      );
      relationForbiddenReturns += relationHitIds.filter((id) => relationForbiddenIds.has(id)).length;
    }
    const relationRecall = relationRecallTotal / Math.max(relationPositiveCases, 1);
    const contradictionRecall =
      contradictionRecallTotal / Math.max(contradictionPositiveCases, 1);
    const report: EvaluationReport = {
      schema_version: 2,
      evaluation_id: corpus.evaluation_id,
      corpus_sha256: sha256(corpusBytes),
      runtime: `${process.version}-${process.platform}-${process.arch}`,
      cases: corpus.cases.length,
      metrics: {
        recall_at_5: round(recallTotal / Math.max(positiveCases, 1)),
        mrr: round(reciprocalRankTotal / Math.max(positiveCases, 1)),
        deprecated_or_forbidden_silent_return: forbiddenReturns,
        stale_flag_failures: staleFlagFailures,
        relation_recall_at_5: round(relationRecall),
        contradiction_recall: round(contradictionRecall),
        relation_forbidden_silent_return: relationForbiddenReturns,
      },
      gate: {
        recall_at_5_at_least_0_85: recallTotal / Math.max(positiveCases, 1) >= 0.85,
        mrr_at_least_0_70: reciprocalRankTotal / Math.max(positiveCases, 1) >= 0.7,
        forbidden_silent_return_zero: forbiddenReturns === 0,
        stale_flags_complete: staleFlagFailures === 0,
        relation_recall_at_5_at_least_0_85: relationRecall >= 0.85,
        contradiction_recall_complete: contradictionRecall === 1,
        relation_forbidden_silent_return_zero: relationForbiddenReturns === 0,
      },
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (Object.values(report.gate).some((passed) => !passed)) process.exitCode = 1;
  } finally {
    index.close();
  }
}

function parseCorpus(value: unknown): RetrievalCorpus {
  if (typeof value !== 'object' || value === null) throw new Error('Retrieval corpus must be an object.');
  const corpus = value as Partial<RetrievalCorpus>;
  if (
    corpus.schema_version !== 2 ||
    typeof corpus.evaluation_id !== 'string' ||
    typeof corpus.as_of !== 'string' ||
    !Array.isArray(corpus.entries) ||
    !Array.isArray(corpus.cases)
  ) {
    throw new Error('Retrieval corpus metadata is invalid.');
  }
  const entries = corpus.entries as unknown as readonly CorpusEntry[];
  const cases = corpus.cases as unknown as readonly CorpusCase[];
  const keys = new Set<string>();
  for (const entry of entries) {
    if (typeof entry.key !== 'string' || keys.has(entry.key)) throw new Error('Retrieval entry keys must be unique.');
    keys.add(entry.key);
  }
  const caseIds = new Set<string>();
  for (const testCase of cases) {
    if (typeof testCase.id !== 'string' || caseIds.has(testCase.id)) throw new Error('Retrieval case IDs must be unique.');
    caseIds.add(testCase.id);
    for (const key of [...testCase.expected, ...(testCase.forbidden ?? []), ...(testCase.stale_expected ?? [])]) {
      if (!keys.has(key)) throw new Error(`Retrieval case ${testCase.id} references an unknown entry.`);
    }
    for (const key of [
      ...(testCase.relation_expected ?? []),
      ...(testCase.contradiction_expected ?? []),
      ...(testCase.relation_forbidden ?? []),
    ]) {
      if (!keys.has(key)) throw new Error(`Relation case ${testCase.id} references an unknown entry.`);
    }
  }
  for (const entry of entries) {
    for (const relation of entry.relations ?? []) {
      if (!keys.has(relation.target)) {
        throw new Error(`Retrieval entry ${entry.key} has an unknown relation target.`);
      }
    }
  }
  return {
    schema_version: 2,
    evaluation_id: corpus.evaluation_id,
    as_of: corpus.as_of,
    entries,
    cases,
  };
}

function toKnowledgeEntry(
  entry: CorpusEntry,
  index: number,
  ids: ReadonlyMap<string, string>,
): KnowledgeEntry {
  const id = evaluationEntryId(index);
  return {
    frontmatter: {
      schema_version: 2,
      id,
      title: entry.title,
      aliases: [],
      knowledge_type: entry.knowledge_type,
      status: entry.status,
      confidence: entry.confidence,
      volatility: entry.volatility,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      verified_at: '2026-01-01T00:00:00.000Z',
      version_scope: entry.version_scope,
      derivation: 'synthetic-reproduction',
      tags: ['retrieval-evaluation'],
      relations: (entry.relations ?? []).map((relation) => ({
        type: relation.type,
        target_id: requiredId(ids, relation.target),
      })),
      evidence_ids: [],
      supersedes: [],
      superseded_by: [],
    },
    markdownBody: entry.body,
  };
}

function evaluationEntryId(index: number): string {
  const serial = String(index + 1).padStart(12, '0');
  return `018f1e50-7a2b-7c3d-8e4f-${serial}`;
}

function requiredId(ids: ReadonlyMap<string, string>, key: string): string {
  const id = ids.get(key);
  if (id === undefined) throw new Error(`Missing evaluation entry ID for ${key}.`);
  return id;
}

function isString(value: string | undefined): value is string {
  return value !== undefined;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

void main().catch((error: unknown) => {
  process.stderr.write('Retrieval evaluation failed.\n');
  process.exitCode = 1;
  void error;
});
