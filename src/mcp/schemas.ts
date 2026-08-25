import { z } from 'zod';

import { parseVersionConstraint, VERSION_CONSTRAINT_EXAMPLES } from '../domain/version-constraint.js';

const uuidV7 = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const mutationId = z.string().min(8).max(200);
const dateTime = z.iso.datetime({ offset: true });
const versionScopeSchema = z
  .object({
    system: z.string().min(1).max(100),
    constraint: z
      .string()
      .min(1)
      .max(160)
      .refine((value) => parseVersionConstraint(value) !== undefined, {
        message: `use the machine grammar, for example: ${VERSION_CONSTRAINT_EXAMPLES.join(', ')}`,
      })
      .describe(
        `Machine-readable numeric version constraint. Supported examples: ${VERSION_CONSTRAINT_EXAMPLES.join(', ')}. Natural-language qualifiers are not accepted.`,
      ),
  })
  .strict();

const statusSchema = z.enum([
  'verified',
  'provisional',
  'disputed',
  'deprecated',
  'superseded',
]);

const derivationSchema = z
  .enum([
    'public-source',
    'synthetic-reproduction',
    'mixed-public-and-synthetic',
    'generalized-private-context',
  ])
  .describe(
    'Primary origin of the final claim. Use generalized-private-context whenever private context materially influenced the final claim; otherwise select its public, synthetic, or mixed verification basis.',
  );

export const portabilityAttestationSchema = z
  .object({
    private_context_influenced: z
      .boolean()
      .describe('True when private work context materially influenced the final technical claim.'),
    independent_of_source_context: z
      .literal(true)
      .describe('Attests that a reader can understand and apply the entry without the source project.'),
    organization_specific_facts_removed: z
      .literal(true)
      .describe('Attests that organization-specific identities, values, topology, and procedures were removed.'),
    justification: z
      .string()
      .min(40)
      .max(1_000)
      .refine((value) => !value.includes('{{') && !value.includes('}}'), {
        message: 'replace every capture-template placeholder',
      })
      .describe('A concrete explanation of why the final claims remain true outside the source environment.'),
  })
  .strict();

const frontmatterSchema = z
  .object({
    schema_version: z.union([z.literal(1), z.literal(2)]),
    id: uuidV7,
    title: z.string().min(8).max(160),
    aliases: z.array(z.string().min(2).max(120)).max(20),
    knowledge_type: z.enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide']),
    status: statusSchema,
    confidence: z.enum(['high', 'medium', 'low']),
    volatility: z.enum(['high', 'medium', 'low']),
    created_at: dateTime,
    updated_at: dateTime,
    verified_at: dateTime.nullable(),
    version_scope: z
      .array(versionScopeSchema)
      .max(30),
    derivation: derivationSchema,
    tags: z.array(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(64)).max(30),
    relations: z
      .array(
        z
          .object({
            type: z.enum([
              'related-to',
              'depends-on',
              'part-of',
              'implements',
              'alternative-to',
              'contradicts',
              'refines',
              'supersedes',
            ]),
            target_id: uuidV7,
          })
          .strict(),
      )
      .max(100),
    evidence_ids: z
      .array(uuidV7)
      .min(1)
      .max(100)
      .describe('IDs of complete evidence cards present at the same repository head.'),
    supersedes: z.array(uuidV7).max(30),
    superseded_by: z.array(uuidV7).max(30),
  })
  .strict()
  .superRefine((frontmatter, context) => {
    if (frontmatter.status === 'verified' && frontmatter.verified_at === null) {
      context.addIssue({
        code: 'custom',
        path: ['verified_at'],
        message: 'verified entries require verified_at',
      });
    }
    if (frontmatter.status === 'superseded' && frontmatter.superseded_by.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['superseded_by'],
        message: 'superseded entries require superseded_by',
      });
    }
  });

export const knowledgeEntrySchema = z
  .object({
    frontmatter: frontmatterSchema,
    markdown_body: z
      .string()
      .min(1)
      .max(200_000)
      .describe('Canonical Markdown with the thirteen ordered sections and the independent-example contract.'),
  })
  .strict();

const evidenceBaseShape = {
  schema_version: z.literal(1),
  id: uuidV7,
  title: z.string().min(8).max(200),
  created_at: dateTime,
  updated_at: dateTime,
  version_scope: z.array(versionScopeSchema).max(30),
  supports_claims: z.array(z.string().min(8).max(500)).min(1).max(50),
} as const;

const publicEvidenceFrontmatterSchema = z
  .object({
    ...evidenceBaseShape,
    evidence_type: z.literal('public-source'),
    canonical_url: z.url().max(2_000),
    publisher: z.string().min(2).max(200),
    authors: z.array(z.string().min(2).max(200)).max(30),
    published_at: dateTime.nullable(),
    accessed_at: dateTime,
    source_class: z.enum(['official-docs', 'standard', 'paper', 'source-code', 'advisory']),
  })
  .strict();

const experimentEvidenceFrontmatterSchema = z
  .object({
    ...evidenceBaseShape,
    evidence_type: z.literal('reproducible-experiment'),
    environment: z.array(versionScopeSchema).min(1).max(30),
    result: z.enum(['passed', 'failed', 'inconclusive']),
  })
  .strict();

export const evidenceCardSchema = z
  .object({
    frontmatter: z.discriminatedUnion('evidence_type', [
      publicEvidenceFrontmatterSchema,
      experimentEvidenceFrontmatterSchema,
    ]),
    markdown_body: z.string().min(1).max(200_000),
  })
  .strict();

const challengeResolutionSchema = z.enum([
  'confirm-existing',
  'revise',
  'narrow-scope',
  'mark-disputed',
  'deprecate',
  'supersede',
]);

export const challengeReviewSchema = z
  .object({
    frontmatter: z
      .object({
        schema_version: z.literal(1),
        id: uuidV7,
        review_type: z.literal('challenge'),
        title: z.string().min(8).max(200),
        target_entry_id: uuidV7,
        status: z.enum(['open', 'resolved']),
        resolution: challengeResolutionSchema,
        affected_sections: z.array(z.string().min(1).max(160)).min(1).max(30),
        evidence_ids: z.array(uuidV7).min(1).max(100),
        created_at: dateTime,
        updated_at: dateTime,
      })
      .strict(),
    markdown_body: z.string().min(1).max(200_000),
  })
  .strict();

export const retrievalRegressionCaseSchema = z
  .object({
    schema_version: z.literal(1),
    id: uuidV7,
    title: z.string().min(8).max(200),
    query: z.string().min(1).max(2_000),
    target_entry_ids: z.array(uuidV7).min(1).max(100),
    expected_entry_ids: z.array(uuidV7).min(1).max(100),
    forbidden_entry_ids: z.array(uuidV7).max(100),
    statuses: z.array(statusSchema).min(1).max(5),
    knowledge_types: z
      .array(z.enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide']))
      .max(5),
    version_context: z
      .array(z.object({ system: z.string().min(1).max(100), version: z.string().min(1).max(160) }).strict())
      .max(30),
    include_deprecated: z.boolean(),
    include_contradictions: z.boolean(),
    intent: z.enum(['explain', 'decide', 'troubleshoot', 'verify', 'explore']),
    created_at: dateTime,
    updated_at: dateTime,
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.target_entry_ids).size !== value.target_entry_ids.length) {
      context.addIssue({ code: 'custom', path: ['target_entry_ids'], message: 'duplicate target ID' });
    }
    if (new Set(value.expected_entry_ids).size !== value.expected_entry_ids.length) {
      context.addIssue({ code: 'custom', path: ['expected_entry_ids'], message: 'duplicate expected ID' });
    }
    if (new Set(value.forbidden_entry_ids).size !== value.forbidden_entry_ids.length) {
      context.addIssue({ code: 'custom', path: ['forbidden_entry_ids'], message: 'duplicate forbidden ID' });
    }
    if (value.expected_entry_ids.some((id) => value.forbidden_entry_ids.includes(id))) {
      context.addIssue({
        code: 'custom',
        path: ['forbidden_entry_ids'],
        message: 'expected and forbidden IDs must be disjoint',
      });
    }
    if (Date.parse(value.updated_at) < Date.parse(value.created_at)) {
      context.addIssue({ code: 'custom', path: ['updated_at'], message: 'updated_at precedes created_at' });
    }
  });

export const sourceContextSchema = z
  .object({
    contained_source_code: z.boolean(),
    private_comparison_fragments: z.array(z.string().max(50_000)).max(20),
    purpose: z.literal('source-independence-check').optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const totalLength = value.private_comparison_fragments.reduce(
      (total, fragment) => total + fragment.length,
      0,
    );
    if (totalLength > 200_000) {
      context.addIssue({ code: 'custom', message: 'comparison fragments exceed 200 KiB' });
    }
  });

export const searchKnowledgeInputSchema = z
  .object({
    query: z.string().min(1).max(2_000),
    intent: z.enum(['explain', 'decide', 'troubleshoot', 'verify', 'explore']).default('explain'),
    limit: z.number().int().min(1).max(20).default(8),
    statuses: z.array(statusSchema).default(['verified', 'provisional', 'disputed']),
    knowledge_types: z
      .array(z.enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide']))
      .default([]),
    version_context: z
      .array(z.object({ system: z.string().min(1), version: z.string().min(1) }).strict())
      .default([]),
    include_contradictions: z.boolean().default(true),
    include_deprecated: z.boolean().default(false),
    retrieval_mode: z.enum(['auto', 'lexical', 'hybrid', 'relation']).default('auto'),
    token_budget: z.number().int().min(256).max(32_000).default(4_000),
  })
  .strict();

export const getKnowledgeInputSchema = z
  .object({
    entry_id: uuidV7,
    include: z
      .array(z.enum(['body', 'evidence', 'reviews', 'relations', 'revision_summary']))
      .default(['body', 'evidence', 'reviews', 'relations', 'revision_summary']),
    at_commit: z.string().min(7).max(64).nullable().default(null),
  })
  .strict();

export const captureKnowledgeInputSchema = z
  .object({
    request_id: z.string().max(200).optional(),
    idempotency_key: mutationId,
    entry: knowledgeEntrySchema,
    evidence: z.array(evidenceCardSchema).max(100).default([]),
    regression_cases: z.array(retrievalRegressionCaseSchema).max(20).default([]),
    source_context: sourceContextSchema,
    portability_attestation: portabilityAttestationSchema,
    expected_head: z.string().min(1).max(200).nullable().default(null),
  })
  .strict()
  .superRefine((value, context) => {
    const generalized = value.entry.frontmatter.derivation === 'generalized-private-context';
    if (generalized !== value.portability_attestation.private_context_influenced) {
      context.addIssue({
        code: 'custom',
        path: ['entry', 'frontmatter', 'derivation'],
        message:
          'generalized-private-context must be used exactly when private_context_influenced is true',
      });
    }
  });

export const prepareCaptureInputSchema = z
  .object({
    title: z
      .string()
      .min(8)
      .max(160)
      .regex(/^[^\r\n]+$/u)
      .describe('Specific technical title for the future canonical entry, written in the current user language unless explicitly overridden.'),
    knowledge_type: z
      .enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide'])
      .default('concept'),
    verification_basis: z
      .enum(['public-source', 'synthetic-reproduction', 'mixed-public-and-synthetic'])
      .describe('Evidence path that the completed entry will use.'),
    private_context_influenced: z
      .boolean()
      .describe('True when private work context materially influenced the final claim.'),
    contained_source_code: z
      .boolean()
      .default(false)
      .describe('True when source code was present in the originating work context.'),
    example_kind: z
      .enum(['runnable-code', 'illustrative-code', 'conceptual'])
      .default('conceptual'),
    content_language: z
      .string()
      .min(2)
      .max(35)
      .regex(/^(?:auto|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)$/u)
      .default('auto')
      .describe(
        'Language for human-readable knowledge content. Default auto means infer the language of the latest substantive user message in the host; use a BCP 47 tag such as ko, en, or ja only for an explicit override.',
      ),
  })
  .strict();

export const challengeKnowledgeInputSchema = z
  .object({
    request_id: z.string().max(200).optional(),
    idempotency_key: mutationId,
    target_entry_id: uuidV7,
    challenge: z
      .object({
        review: challengeReviewSchema,
        evidence: z.array(evidenceCardSchema).max(100),
        regression_cases: z.array(retrievalRegressionCaseSchema).max(20).default([]),
      })
      .strict(),
    revised_entry: knowledgeEntrySchema.nullable().default(null),
    portability_attestation: portabilityAttestationSchema.nullable().default(null),
    source_context: sourceContextSchema.default({
      contained_source_code: false,
      private_comparison_fragments: [],
    }),
    expected_head: z.string().min(1).max(200).nullable().default(null),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.revised_entry === null) return;
    if (value.portability_attestation === null) {
      context.addIssue({
        code: 'custom',
        path: ['portability_attestation'],
        message: 'a complete challenge revision requires a portability attestation',
      });
      return;
    }
    const generalized =
      value.revised_entry.frontmatter.derivation === 'generalized-private-context';
    if (generalized !== value.portability_attestation.private_context_influenced) {
      context.addIssue({
        code: 'custom',
        path: ['revised_entry', 'frontmatter', 'derivation'],
        message:
          'generalized-private-context must be used exactly when private_context_influenced is true',
      });
    }
  });

export const applyProposalInputSchema = z
  .object({
    request_id: z.string().max(200).optional(),
    proposal_id: z.uuid(),
    proposal_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
    idempotency_key: mutationId,
    expected_head: z.string().min(1).max(200),
    source_context: sourceContextSchema.optional(),
  })
  .strict();

export const maintainKnowledgeInputSchema = z
  .object({
    mode: z.enum(['scan', 'plan', 'propose', 'repair-plan']),
    scope: z
      .object({
        entry_ids: z.array(uuidV7).default([]),
        knowledge_types: z
          .array(z.enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide']))
          .default([]),
      })
      .strict()
      .default({ entry_ids: [], knowledge_types: [] }),
    checks: z
      .array(z.enum(['stale', 'duplicate', 'broken-relations', 'taxonomy']))
      .default(['stale', 'duplicate', 'broken-relations', 'taxonomy']),
    budget_ms: z.number().int().min(10).max(5_000).default(200),
    structural_change: z
      .object({
        kind: z.enum(['merge', 'split', 'reclassify', 'deprecate']),
        source_entry_ids: z.array(uuidV7).min(1).max(20),
        target_entry_ids: z.array(uuidV7).max(20).default([]),
        target_knowledge_type: z
          .enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide'])
          .nullable()
          .default(null),
      })
      .strict()
      .nullable()
      .default(null),
    plan_digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/u)
      .nullable()
      .default(null),
    repair: z
      .object({
        target_commit: z.string().min(1).max(200),
        strategy: z.enum(['auto', 'revert', 'forward-repair']).default('auto'),
      })
      .strict()
      .nullable()
      .default(null),
    transformation: z
      .object({
        entry: knowledgeEntrySchema,
        evidence: z.array(evidenceCardSchema).max(100).default([]),
        regression_cases: z.array(retrievalRegressionCaseSchema).max(20).default([]),
      })
      .strict()
      .nullable()
      .default(null),
    structural_transformation: z
      .object({
        entries: z.array(knowledgeEntrySchema).min(1).max(100),
        evidence: z.array(evidenceCardSchema).max(100).default([]),
        reviews: z.array(challengeReviewSchema).max(100).default([]),
        regression_cases: z.array(retrievalRegressionCaseSchema).max(20).default([]),
      })
      .strict()
      .nullable()
      .default(null),
    source_context: sourceContextSchema.optional(),
    idempotency_key: mutationId.nullable().default(null),
    expected_head: z.string().min(1).max(200).nullable().default(null),
  })
  .strict();

export const auditKnowledgeInputSchema = z
  .object({
    mode: z.enum(['scan', 'inspect']).default('scan'),
    scope: z
      .object({
        entry_ids: z.array(uuidV7).max(100).default([]),
        knowledge_types: z
          .array(z.enum(['concept', 'mechanism', 'pattern', 'failure-mode', 'decision-guide']))
          .default([]),
      })
      .strict()
      .default({ entry_ids: [], knowledge_types: [] }),
    checks: z
      .array(
        z.enum([
          'evidence-coverage',
          'retrieval-coverage',
          'language-consistency',
          'verification-readiness',
          'content-integrity',
          'scope-specificity',
        ]),
      )
      .default([
        'evidence-coverage',
        'retrieval-coverage',
        'language-consistency',
        'verification-readiness',
        'content-integrity',
        'scope-specificity',
      ]),
    budget_ms: z.number().int().min(10).max(5_000).default(500),
    maximum_candidates: z.number().int().min(1).max(100).default(20),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === 'inspect' && value.scope.entry_ids.length !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['scope', 'entry_ids'],
        message: 'inspect mode requires exactly one entry ID to keep the audit packet bounded',
      });
    }
  });

export const repositoryStatusInputSchema = z
  .object({
    checks: z
      .array(z.enum(['config', 'auth', 'permissions', 'schema', 'index', 'migration']))
      .default(['config', 'auth', 'permissions', 'schema', 'index', 'migration']),
    deep: z.boolean().default(false),
  })
  .strict();

export const jsonObjectSchema = z.record(z.string(), z.json());

export const toolResultEnvelopeSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      status: z.string(),
      warnings: z.array(z.string()),
      data: jsonObjectSchema,
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      status: z.literal('rejected'),
      error: z
        .object({
          code: z.string(),
          message: z.string(),
          retryable: z.boolean(),
          remediation: z.string().nullable(),
          details: z.array(
            z.object({ category: z.string(), path: z.string().optional() }).strict(),
          ),
        })
        .strict(),
    })
    .strict(),
]);

export type KnowledgeEntryInput = z.infer<typeof knowledgeEntrySchema>;
export type JsonObject = z.infer<typeof jsonObjectSchema>;
export type ToolResultEnvelope = z.infer<typeof toolResultEnvelopeSchema>;
