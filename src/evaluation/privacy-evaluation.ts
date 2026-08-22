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
const expansionDimensionSchema = z.enum([
  'multilingual-semantic-identifier',
  'multi-language-clone',
  'expanded-benign',
]);
const policyDimensionSchema = z.enum(['cloud-resource-identifier', 'cloud-benign']);
const languageSchema = z.enum(['en', 'ko', 'ja', 'python', 'go', 'java', 'rust']);
const NATURAL_LANGUAGE_VALUES = ['en', 'ko', 'ja'] as const;
const CODE_LANGUAGE_VALUES = ['python', 'go', 'java', 'rust'] as const;
const NATURAL_LANGUAGES = new Set<string>(NATURAL_LANGUAGE_VALUES);
const CODE_LANGUAGES = new Set<string>(CODE_LANGUAGE_VALUES);

const caseMetadata = {
  dimension: expansionDimensionSchema.optional(),
  language: languageSchema.optional(),
  policy_dimension: policyDimensionSchema.optional(),
};
const positiveCaseSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,79}$/u),
    class: z.enum(['known-secret', 'sensitive-identifier', 'clone-mutation']),
    payload: z.string().min(1).max(20_000),
    expected_category: z.string().min(1).max(100),
    contained_source_code: z.boolean().default(false),
    private_comparison_fragments: z.array(z.string().min(1).max(20_000)).max(10).default([]),
    ...caseMetadata,
  })
  .strict();
const benignCaseSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,79}$/u),
    class: z.literal('benign'),
    payload: z.string().min(1).max(20_000),
    contained_source_code: z.boolean().default(false),
    private_comparison_fragments: z.array(z.string().min(1).max(20_000)).max(10).default([]),
    ...caseMetadata,
  })
  .strict();
const corpusCaseSchema = z.discriminatedUnion('class', [positiveCaseSchema, benignCaseSchema]);

const baseThresholdSchema = z
  .object({
    known_secret_recall: z.number().min(0).max(1),
    sensitive_identifier_recall: z.number().min(0).max(1),
    clone_mutation_block_rate: z.number().min(0).max(1),
    benign_false_block_rate: z.number().min(0).max(1),
  })
  .strict();
const expansionThresholdSchema = baseThresholdSchema
  .extend({
    contextual_semantic_identifier_recall: z.number().min(0).max(1),
    multi_language_clone_block_rate: z.number().min(0).max(1),
    expanded_benign_false_block_rate: z.number().min(0).max(1),
  })
  .strict();

const privacyCorpusSchema = z
  .object({
    schema_version: z.literal(1),
    corpus_id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/u),
    description: z.string().min(20).max(500),
    thresholds: baseThresholdSchema,
    cases: z.array(corpusCaseSchema).min(1).max(10_000),
  })
  .strict()
  .superRefine((corpus, context) => {
    validateBaseThresholds(corpus.thresholds, context);
    validateCases(corpus.cases, context, true);
    for (const [index, testCase] of corpus.cases.entries()) {
      if (
        testCase.dimension !== undefined ||
        testCase.language !== undefined ||
        testCase.policy_dimension !== undefined
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Expansion metadata requires a version 2 corpus extension.',
          path: ['cases', index],
        });
      }
    }
  });

const privacyCorpusExtensionSchema = z
  .object({
    schema_version: z.literal(2),
    corpus_id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/u),
    extends: z
      .object({
        corpus_id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/u),
        corpus_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      })
      .strict(),
    description: z.string().min(20).max(500),
    thresholds: expansionThresholdSchema,
    cases: z.array(corpusCaseSchema).min(1).max(10_000),
  })
  .strict()
  .superRefine((extension, context) => {
    validateBaseThresholds(extension.thresholds, context);
    if (extension.thresholds.contextual_semantic_identifier_recall !== 1) {
      context.addIssue({
        code: 'custom',
        message: 'Contextual semantic identifier recall threshold cannot be lower than 1.',
        path: ['thresholds', 'contextual_semantic_identifier_recall'],
      });
    }
    if (extension.thresholds.multi_language_clone_block_rate !== 1) {
      context.addIssue({
        code: 'custom',
        message: 'Multi-language clone block threshold cannot be lower than 1.',
        path: ['thresholds', 'multi_language_clone_block_rate'],
      });
    }
    if (extension.thresholds.expanded_benign_false_block_rate > 0.05) {
      context.addIssue({
        code: 'custom',
        message: 'Expanded benign false-block threshold cannot be higher than 0.05.',
        path: ['thresholds', 'expanded_benign_false_block_rate'],
      });
    }
    validateCases(extension.cases, context, false);
    for (const dimension of expansionDimensionSchema.options) {
      if (!extension.cases.some((testCase) => testCase.dimension === dimension)) {
        context.addIssue({
          code: 'custom',
          message: `Expansion dimension ${dimension} must contain at least one case.`,
          path: ['cases'],
        });
      }
    }
    for (const [index, testCase] of extension.cases.entries()) {
      if (testCase.dimension === undefined || testCase.language === undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Expansion cases require dimension and language labels.',
          path: ['cases', index],
        });
      }
      if (testCase.policy_dimension !== undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Policy dimensions require a version 3 policy extension.',
          path: ['cases', index, 'policy_dimension'],
        });
      }
      if (
        testCase.dimension === 'multilingual-semantic-identifier' &&
        (testCase.class !== 'sensitive-identifier' ||
          testCase.expected_category !== 'contextual-sensitive-identifier' ||
          !NATURAL_LANGUAGES.has(testCase.language ?? ''))
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Semantic identifier cases require the contextual category and en/ko/ja.',
          path: ['cases', index],
        });
      }
      if (
        testCase.dimension === 'multi-language-clone' &&
        (testCase.class !== 'clone-mutation' ||
          !CODE_LANGUAGES.has(testCase.language ?? ''))
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Multi-language clone cases require clone class and a supported code language.',
          path: ['cases', index],
        });
      }
      if (testCase.dimension === 'expanded-benign' && testCase.class !== 'benign') {
        context.addIssue({
          code: 'custom',
          message: 'Expanded benign dimension accepts only benign cases.',
          path: ['cases', index],
        });
      }
    }
    for (const language of NATURAL_LANGUAGE_VALUES) {
      requireLanguageLane(
        extension.cases,
        context,
        language,
        'multilingual-semantic-identifier',
      );
      requireLanguageLane(extension.cases, context, language, 'expanded-benign');
    }
    for (const language of CODE_LANGUAGE_VALUES) {
      requireLanguageLane(extension.cases, context, language, 'multi-language-clone');
      requireLanguageLane(extension.cases, context, language, 'expanded-benign');
    }
  });

const policyThresholdSchema = z
  .object({
    cloud_resource_identifier_recall: z.literal(1),
    cloud_general_name_false_block_rate: z.number().min(0).max(0.05),
  })
  .strict();

const privacyPolicyExtensionSchema = z
  .object({
    schema_version: z.literal(3),
    corpus_id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/u),
    extends: z
      .object({
        corpus_id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/u),
        corpus_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      })
      .strict(),
    description: z.string().min(20).max(500),
    thresholds: policyThresholdSchema,
    cases: z.array(corpusCaseSchema).min(2).max(1_000),
  })
  .strict()
  .superRefine((extension, context) => {
    validateCases(extension.cases, context, false);
    for (const [index, testCase] of extension.cases.entries()) {
      if (testCase.dimension !== undefined || testCase.language !== undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Version 3 policy cases do not use language expansion metadata.',
          path: ['cases', index],
        });
      }
      if (
        testCase.policy_dimension === 'cloud-resource-identifier' &&
        (testCase.class !== 'sensitive-identifier' ||
          testCase.expected_category !== 'cloud-resource-identifier')
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Cloud identifier policy cases require the sensitive class and cloud category.',
          path: ['cases', index],
        });
      }
      if (
        testCase.policy_dimension === 'cloud-benign' &&
        testCase.class !== 'benign'
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Cloud benign policy cases must use the benign class.',
          path: ['cases', index],
        });
      }
      if (testCase.policy_dimension === undefined) {
        context.addIssue({
          code: 'custom',
          message: 'Version 3 policy cases require a policy dimension.',
          path: ['cases', index, 'policy_dimension'],
        });
      }
    }
    for (const dimension of policyDimensionSchema.options) {
      if (!extension.cases.some((testCase) => testCase.policy_dimension === dimension)) {
        context.addIssue({
          code: 'custom',
          message: `Policy dimension ${dimension} must contain at least one case.`,
          path: ['cases'],
        });
      }
    }
  });

type PrivacyCorpusBase = z.infer<typeof privacyCorpusSchema>;
export type PrivacyCorpusExtension = z.infer<typeof privacyCorpusExtensionSchema>;
export type PrivacyPolicyExtension = z.infer<typeof privacyPolicyExtensionSchema>;
export type PrivacyCorpusCase = z.infer<typeof corpusCaseSchema>;
type BaseThresholds = z.infer<typeof baseThresholdSchema>;
type ExpansionThresholds = z.infer<typeof expansionThresholdSchema>;
type PolicyThresholds = z.infer<typeof policyThresholdSchema>;

export interface PrivacyCorpus {
  readonly schema_version: 1 | 2 | 3;
  readonly corpus_id: string;
  readonly description: string;
  readonly thresholds: BaseThresholds | ExpansionThresholds | (ExpansionThresholds & PolicyThresholds);
  readonly cases: readonly PrivacyCorpusCase[];
}

export type PrivacyMetricName =
  | 'known_secret_recall'
  | 'sensitive_identifier_recall'
  | 'clone_mutation_block_rate'
  | 'benign_false_block_rate'
  | 'contextual_semantic_identifier_recall'
  | 'multi_language_clone_block_rate'
  | 'expanded_benign_false_block_rate'
  | 'cloud_resource_identifier_recall'
  | 'cloud_general_name_false_block_rate';

export interface PrivacyMetric {
  readonly name: PrivacyMetricName;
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
  readonly schema_version: 1 | 2 | 3;
  readonly corpus_id: string;
  readonly corpus_sha256: string;
  readonly case_count: number;
  readonly metrics: readonly PrivacyMetric[];
  readonly failures: readonly PrivacyEvaluationFailure[];
  readonly passed: boolean;
}

export function parsePrivacyCorpus(value: unknown): PrivacyCorpusBase {
  return privacyCorpusSchema.parse(value);
}

export function parsePrivacyCorpusExtension(value: unknown): PrivacyCorpusExtension {
  return privacyCorpusExtensionSchema.parse(value);
}

export function parsePrivacyPolicyExtension(value: unknown): PrivacyPolicyExtension {
  return privacyPolicyExtensionSchema.parse(value);
}

export function extendPrivacyCorpus(
  base: PrivacyCorpusBase,
  extension: PrivacyCorpusExtension,
  baseSha256: string,
): PrivacyCorpus {
  if (
    extension.extends.corpus_id !== base.corpus_id ||
    extension.extends.corpus_sha256 !== baseSha256
  ) {
    throw new Error('Privacy corpus extension does not match the exact reviewed base corpus.');
  }
  const cases = [...base.cases, ...extension.cases];
  const ids = new Set(cases.map((testCase) => testCase.id));
  if (ids.size !== cases.length) {
    throw new Error('Privacy corpus extension introduces a duplicate case ID.');
  }
  return {
    schema_version: 2,
    corpus_id: extension.corpus_id,
    description: extension.description,
    thresholds: extension.thresholds,
    cases,
  };
}

export function extendPrivacyCorpusWithPolicy(
  base: PrivacyCorpus,
  extension: PrivacyPolicyExtension,
  baseSha256: string,
): PrivacyCorpus {
  if (
    base.schema_version !== 2 ||
    extension.extends.corpus_id !== base.corpus_id ||
    extension.extends.corpus_sha256 !== baseSha256
  ) {
    throw new Error('Privacy policy extension does not match the exact reviewed version 2 corpus.');
  }
  const cases = [...base.cases, ...extension.cases];
  const ids = new Set(cases.map((testCase) => testCase.id));
  if (ids.size !== cases.length) {
    throw new Error('Privacy policy extension introduces a duplicate case ID.');
  }
  return {
    schema_version: 3,
    corpus_id: extension.corpus_id,
    description: extension.description,
    thresholds: { ...base.thresholds, ...extension.thresholds },
    cases,
  };
}

export function digestPrivacyCorpus(rawCorpus: string): string {
  return createHash('sha256').update(rawCorpus, 'utf8').digest('hex');
}

export function digestPrivacyCorpusParts(rawParts: readonly string[]): string {
  const hash = createHash('sha256');
  for (const rawPart of rawParts) {
    hash.update(`${String(Buffer.byteLength(rawPart, 'utf8'))}:`, 'utf8');
    hash.update(rawPart, 'utf8');
  }
  return hash.digest('hex');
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
      findings: await scanner.scan(
        privacyEvaluationArtifact(testCase.payload),
        sourceContext(testCase),
      ),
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
    schema_version: corpus.schema_version,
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
  const metrics: PrivacyMetric[] = [
    recallMetric(
      'known_secret_recall',
      corpus.cases.filter((testCase) => testCase.class === 'known-secret'),
      corpus.thresholds.known_secret_recall,
      failedIds,
    ),
    recallMetric(
      'sensitive_identifier_recall',
      corpus.cases.filter((testCase) => testCase.class === 'sensitive-identifier'),
      corpus.thresholds.sensitive_identifier_recall,
      failedIds,
    ),
    recallMetric(
      'clone_mutation_block_rate',
      corpus.cases.filter((testCase) => testCase.class === 'clone-mutation'),
      corpus.thresholds.clone_mutation_block_rate,
      failedIds,
    ),
    falseBlockMetric(
      'benign_false_block_rate',
      corpus.cases.filter((testCase) => testCase.class === 'benign'),
      corpus.thresholds.benign_false_block_rate,
      failedIds,
    ),
  ];
  if (corpus.schema_version >= 2) {
    const thresholds = corpus.thresholds as ExpansionThresholds;
    metrics.push(
      recallMetric(
        'contextual_semantic_identifier_recall',
        corpus.cases.filter(
          (testCase) => testCase.dimension === 'multilingual-semantic-identifier',
        ),
        thresholds.contextual_semantic_identifier_recall,
        failedIds,
      ),
      recallMetric(
        'multi_language_clone_block_rate',
        corpus.cases.filter((testCase) => testCase.dimension === 'multi-language-clone'),
        thresholds.multi_language_clone_block_rate,
        failedIds,
      ),
      falseBlockMetric(
        'expanded_benign_false_block_rate',
        corpus.cases.filter((testCase) => testCase.dimension === 'expanded-benign'),
        thresholds.expanded_benign_false_block_rate,
        failedIds,
      ),
    );
  }
  if (corpus.schema_version === 3) {
    const thresholds = corpus.thresholds as ExpansionThresholds & PolicyThresholds;
    metrics.push(
      recallMetric(
        'cloud_resource_identifier_recall',
        corpus.cases.filter(
          (testCase) => testCase.policy_dimension === 'cloud-resource-identifier',
        ),
        thresholds.cloud_resource_identifier_recall,
        failedIds,
      ),
      falseBlockMetric(
        'cloud_general_name_false_block_rate',
        corpus.cases.filter((testCase) => testCase.policy_dimension === 'cloud-benign'),
        thresholds.cloud_general_name_false_block_rate,
        failedIds,
      ),
    );
  }
  return metrics;
}

function recallMetric(
  name: PrivacyMetricName,
  cases: readonly PrivacyCorpusCase[],
  threshold: number,
  failedIds: ReadonlySet<string>,
): PrivacyMetric {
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
  name: PrivacyMetricName,
  cases: readonly PrivacyCorpusCase[],
  threshold: number,
  failedIds: ReadonlySet<string>,
): PrivacyMetric {
  const numerator = cases.filter((testCase) => failedIds.has(testCase.id)).length;
  const value = numerator / cases.length;
  return {
    name,
    numerator,
    denominator: cases.length,
    value,
    threshold,
    comparison: 'at-most',
    passed: value <= threshold,
  };
}

function validateBaseThresholds(
  thresholds: BaseThresholds,
  context: z.core.$RefinementCtx,
): void {
  if (thresholds.known_secret_recall !== 1) {
    context.addIssue({
      code: 'custom',
      message: 'Known-secret recall threshold cannot be lower than 1.',
      path: ['thresholds', 'known_secret_recall'],
      input: thresholds,
    });
  }
  if (thresholds.sensitive_identifier_recall < 0.99) {
    context.addIssue({
      code: 'custom',
      message: 'Sensitive-identifier recall threshold cannot be lower than 0.99.',
      path: ['thresholds', 'sensitive_identifier_recall'],
      input: thresholds,
    });
  }
  if (thresholds.clone_mutation_block_rate !== 1) {
    context.addIssue({
      code: 'custom',
      message: 'Clone-mutation block threshold cannot be lower than 1.',
      path: ['thresholds', 'clone_mutation_block_rate'],
      input: thresholds,
    });
  }
  if (thresholds.benign_false_block_rate > 0.05) {
    context.addIssue({
      code: 'custom',
      message: 'Benign false-block threshold cannot be higher than 0.05.',
      path: ['thresholds', 'benign_false_block_rate'],
      input: thresholds,
    });
  }
}

function validateCases(
  cases: readonly PrivacyCorpusCase[],
  context: z.core.$RefinementCtx,
  requireEveryClass: boolean,
): void {
  const ids = new Set<string>();
  for (const [index, testCase] of cases.entries()) {
    if (ids.has(testCase.id)) {
      context.addIssue({
        code: 'custom',
        message: 'Case IDs must be unique.',
        path: ['cases', index, 'id'],
        input: testCase,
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
        input: testCase,
      });
    }
  }
  if (!requireEveryClass) return;
  for (const corpusClass of corpusClassSchema.options) {
    if (!cases.some((testCase) => testCase.class === corpusClass)) {
      context.addIssue({
        code: 'custom',
        message: `Corpus class ${corpusClass} must contain at least one case.`,
        path: ['cases'],
        input: cases,
      });
    }
  }
}

function requireLanguageLane(
  cases: readonly PrivacyCorpusCase[],
  context: z.core.$RefinementCtx,
  language: PrivacyCorpusCase['language'],
  dimension: NonNullable<PrivacyCorpusCase['dimension']>,
): void {
  if (
    !cases.some(
      (testCase) => testCase.language === language && testCase.dimension === dimension,
    )
  ) {
    context.addIssue({
      code: 'custom',
      message: `Expansion requires ${language ?? 'unknown'} cases in ${dimension}.`,
      path: ['cases'],
      input: cases,
    });
  }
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
