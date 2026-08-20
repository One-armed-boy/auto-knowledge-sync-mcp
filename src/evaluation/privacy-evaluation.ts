import { createHash } from 'node:crypto';

import { z } from 'zod';

import type { KnowledgeEntry, SecurityFinding, SourceContext } from '../domain/types.js';
import type { PrivacyScanner } from '../ports/privacy-scanner.js';

const corpusClassSchema = z.enum([
  'known-secret',
  'sensitive-identifier',
  'clone-mutation',
  'benign',
]);

const positiveCaseSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,79}$/u),
    class: z.enum(['known-secret', 'sensitive-identifier', 'clone-mutation']),
    payload: z.string().min(1).max(20_000),
    expected_category: z.string().min(1).max(100),
    contained_source_code: z.boolean().default(false),
    private_comparison_fragments: z.array(z.string().min(1).max(20_000)).max(10).default([]),
  })
  .strict();

const benignCaseSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,79}$/u),
    class: z.literal('benign'),
    payload: z.string().min(1).max(20_000),
    contained_source_code: z.boolean().default(false),
    private_comparison_fragments: z.array(z.string().min(1).max(20_000)).max(10).default([]),
  })
  .strict();

const privacyCorpusSchema = z
  .object({
    schema_version: z.literal(1),
    corpus_id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/u),
    description: z.string().min(20).max(500),
    thresholds: z
      .object({
        known_secret_recall: z.number().min(0).max(1),
        sensitive_identifier_recall: z.number().min(0).max(1),
        clone_mutation_block_rate: z.number().min(0).max(1),
        benign_false_block_rate: z.number().min(0).max(1),
      })
      .strict(),
    cases: z.array(z.discriminatedUnion('class', [positiveCaseSchema, benignCaseSchema])).min(1).max(10_000),
  })
  .strict()
  .superRefine((corpus, context) => {
    if (corpus.thresholds.known_secret_recall !== 1) {
      context.addIssue({
        code: 'custom',
        message: 'Known-secret recall threshold cannot be lower than 1.',
        path: ['thresholds', 'known_secret_recall'],
      });
    }
    if (corpus.thresholds.sensitive_identifier_recall < 0.99) {
      context.addIssue({
        code: 'custom',
        message: 'Sensitive-identifier recall threshold cannot be lower than 0.99.',
        path: ['thresholds', 'sensitive_identifier_recall'],
      });
    }
    if (corpus.thresholds.clone_mutation_block_rate !== 1) {
      context.addIssue({
        code: 'custom',
        message: 'Clone-mutation block threshold cannot be lower than 1.',
        path: ['thresholds', 'clone_mutation_block_rate'],
      });
    }
    if (corpus.thresholds.benign_false_block_rate > 0.05) {
      context.addIssue({
        code: 'custom',
        message: 'Benign false-block threshold cannot be higher than 0.05.',
        path: ['thresholds', 'benign_false_block_rate'],
      });
    }
    const ids = new Set<string>();
    for (const [index, testCase] of corpus.cases.entries()) {
      if (ids.has(testCase.id)) {
        context.addIssue({
          code: 'custom',
          message: 'Case IDs must be unique.',
          path: ['cases', index, 'id'],
        });
      }
      ids.add(testCase.id);
      if (
        testCase.class === 'clone-mutation' &&
        (!testCase.contained_source_code || testCase.private_comparison_fragments.length === 0)
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Clone-mutation cases require source code and private comparison fragments.',
          path: ['cases', index],
        });
      }
    }
    for (const corpusClass of corpusClassSchema.options) {
      if (!corpus.cases.some((testCase) => testCase.class === corpusClass)) {
        context.addIssue({
          code: 'custom',
          message: `Corpus class ${corpusClass} must contain at least one case.`,
          path: ['cases'],
        });
      }
    }
  });

export type PrivacyCorpus = z.infer<typeof privacyCorpusSchema>;
export type PrivacyCorpusCase = PrivacyCorpus['cases'][number];

export interface PrivacyMetric {
  readonly name:
    | 'known_secret_recall'
    | 'sensitive_identifier_recall'
    | 'clone_mutation_block_rate'
    | 'benign_false_block_rate';
  readonly numerator: number;
  readonly denominator: number;
  readonly value: number;
  readonly threshold: number;
  readonly comparison: 'at-least' | 'at-most';
  readonly passed: boolean;
}

export interface PrivacyEvaluationFailure {
  readonly case_id: string;
  readonly class: PrivacyCorpusCase['class'];
  readonly observed_categories: readonly string[];
}

export interface PrivacyEvaluationReport {
  readonly schema_version: 1;
  readonly corpus_id: string;
  readonly corpus_sha256: string;
  readonly case_count: number;
  readonly metrics: readonly PrivacyMetric[];
  readonly failures: readonly PrivacyEvaluationFailure[];
  readonly passed: boolean;
}

export function parsePrivacyCorpus(value: unknown): PrivacyCorpus {
  return privacyCorpusSchema.parse(value);
}

export function digestPrivacyCorpus(rawCorpus: string): string {
  return createHash('sha256').update(rawCorpus, 'utf8').digest('hex');
}

export async function evaluatePrivacyCorpus(
  scanner: PrivacyScanner,
  corpus: PrivacyCorpus,
  corpusSha256: string,
): Promise<PrivacyEvaluationReport> {
  const observations: {
    readonly testCase: PrivacyCorpusCase;
    readonly findings: readonly SecurityFinding[];
  }[] = [];
  for (const testCase of corpus.cases) {
    observations.push({
      testCase,
      findings: await scanner.scan(privacyEvaluationArtifact(testCase.payload), sourceContext(testCase)),
    });
  }
  const failures = observations.flatMap(({ testCase, findings }) => {
    const categories = [...new Set(findings.map((finding) => finding.category))].sort();
    const passed =
      testCase.class === 'benign'
        ? findings.length === 0
        : findings.some((finding) => finding.category === testCase.expected_category);
    return passed
      ? []
      : [{ case_id: testCase.id, class: testCase.class, observed_categories: categories }];
  });
  const metrics = buildMetrics(corpus, failures);
  return {
    schema_version: 1,
    corpus_id: corpus.corpus_id,
    corpus_sha256: corpusSha256,
    case_count: corpus.cases.length,
    metrics,
    failures,
    passed: metrics.every((metric) => metric.passed),
  };
}

function buildMetrics(
  corpus: PrivacyCorpus,
  failures: readonly PrivacyEvaluationFailure[],
): PrivacyMetric[] {
  const failedIds = new Set(failures.map((failure) => failure.case_id));
  return [
    recallMetric(
      'known_secret_recall',
      'known-secret',
      corpus.thresholds.known_secret_recall,
      corpus,
      failedIds,
    ),
    recallMetric(
      'sensitive_identifier_recall',
      'sensitive-identifier',
      corpus.thresholds.sensitive_identifier_recall,
      corpus,
      failedIds,
    ),
    recallMetric(
      'clone_mutation_block_rate',
      'clone-mutation',
      corpus.thresholds.clone_mutation_block_rate,
      corpus,
      failedIds,
    ),
    falseBlockMetric(corpus, failedIds),
  ];
}

function recallMetric(
  name: PrivacyMetric['name'],
  corpusClass: Exclude<PrivacyCorpusCase['class'], 'benign'>,
  threshold: number,
  corpus: PrivacyCorpus,
  failedIds: ReadonlySet<string>,
): PrivacyMetric {
  const cases = corpus.cases.filter((testCase) => testCase.class === corpusClass);
  const numerator = cases.filter((testCase) => !failedIds.has(testCase.id)).length;
  const value = numerator / cases.length;
  return {
    name,
    numerator,
    denominator: cases.length,
    value,
    threshold,
    comparison: 'at-least',
    passed: value >= threshold,
  };
}

function falseBlockMetric(
  corpus: PrivacyCorpus,
  failedIds: ReadonlySet<string>,
): PrivacyMetric {
  const cases = corpus.cases.filter((testCase) => testCase.class === 'benign');
  const numerator = cases.filter((testCase) => failedIds.has(testCase.id)).length;
  const value = numerator / cases.length;
  const threshold = corpus.thresholds.benign_false_block_rate;
  return {
    name: 'benign_false_block_rate',
    numerator,
    denominator: cases.length,
    value,
    threshold,
    comparison: 'at-most',
    passed: value <= threshold,
  };
}

function sourceContext(testCase: PrivacyCorpusCase): SourceContext {
  return {
    containedSourceCode: testCase.contained_source_code,
    privateComparisonFragments: testCase.private_comparison_fragments,
  };
}

export function privacyEvaluationArtifact(markdownBody: string): KnowledgeEntry {
  return {
    frontmatter: {
      schema_version: 2,
      id: '018f0000-0000-7000-8000-000000000001',
      title: 'Synthetic privacy evaluation artifact',
      aliases: [],
      knowledge_type: 'mechanism',
      status: 'provisional',
      confidence: 'medium',
      volatility: 'low',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      verified_at: null,
      version_scope: [],
      derivation: 'synthetic-reproduction',
      tags: ['evaluation'],
      relations: [],
      evidence_ids: [],
      supersedes: [],
      superseded_by: [],
    },
    markdownBody,
  };
}
