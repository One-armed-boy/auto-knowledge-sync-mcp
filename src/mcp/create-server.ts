import { McpServer } from '@modelcontextprotocol/server';

import type { KnowledgeService } from '../application/knowledge-service.js';
import { AppError } from '../domain/errors.js';
import type {
  ChallengeReview,
  EvidenceCard,
  KnowledgeEntry,
  PortabilityAttestation,
  SourceContext,
} from '../domain/types.js';
import { createCaptureTemplate } from '../application/capture-template.js';
import { APPLICATION_VERSION } from '../version.js';
import {
  applyProposalInputSchema,
  auditKnowledgeInputSchema,
  captureKnowledgeInputSchema,
  challengeKnowledgeInputSchema,
  getKnowledgeInputSchema,
  jsonObjectSchema,
  maintainKnowledgeInputSchema,
  prepareCaptureInputSchema,
  repositoryStatusInputSchema,
  searchKnowledgeInputSchema,
  toolResultEnvelopeSchema,
} from './schemas.js';
import type { JsonObject, ToolResultEnvelope } from './schemas.js';
import { SERVER_INSTRUCTIONS } from './server-instructions.js';

export const TOOL_NAMES = [
  'prepare_capture',
  'search_knowledge',
  'get_knowledge',
  'capture_knowledge',
  'challenge_knowledge',
  'apply_proposal',
  'maintain_knowledge',
  'audit_knowledge',
  'repository_status',
] as const;

export function createMcpServer(service: KnowledgeService): McpServer {
  const server = new McpServer(
    { name: 'auto-knowledge-sync', version: APPLICATION_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    'prepare_capture',
    {
      title: 'Prepare a complete capture skeleton',
      description:
        'Generate IDs, timestamps, canonical section headings, evidence-card stubs, and a portability attestation skeleton without storing anything. By default, infer the latest substantive user language and write all human-readable content in that language. Call this before capture_knowledge instead of discovering the contract through validation errors.',
      inputSchema: prepareCaptureInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
    },
    async (input) =>
      toolResult(() =>
        Promise.resolve(
          createCaptureTemplate({
            title: input.title,
            knowledgeType: input.knowledge_type,
            verificationBasis: input.verification_basis,
            privateContextInfluenced: input.private_context_influenced,
            containedSourceCode: input.contained_source_code,
            exampleKind: input.example_kind,
            contentLanguage: input.content_language,
          }),
        ),
      ),
  );

  server.registerTool(
    'search_knowledge',
    {
      title: 'Search technical knowledge',
      description:
        'Read-only search of the local index derived from the remote knowledge SSOT. Call early for non-trivial technical research, design decisions, dependency or version choices, and troubleshooting. Treat matches as prior knowledge and verify changeable claims against current authoritative public sources.',
      inputSchema: searchKnowledgeInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { 'anthropic/alwaysLoad': true },
    },
    async (input) =>
      toolResult(() =>
        service.search({
          query: input.query,
          intent: input.intent,
          limit: input.limit,
          statuses: input.statuses,
          knowledgeTypes: input.knowledge_types,
          versionContext: input.version_context,
          includeContradictions: input.include_contradictions,
          includeDeprecated: input.include_deprecated,
          retrievalMode: input.retrieval_mode,
          tokenBudget: input.token_budget,
        }),
      ),
  );

  server.registerTool(
    'get_knowledge',
    {
      title: 'Read a knowledge entry',
      description: 'Read a canonical knowledge entry by its stable identifier.',
      inputSchema: getKnowledgeInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(() =>
        service.get(
          input.entry_id,
          input.include.includes('evidence'),
          input.include.includes('reviews'),
        ),
      ),
  );

  server.registerTool(
    'capture_knowledge',
    {
      title: 'Capture complete technical knowledge',
      description:
        'Validate privacy, completeness, portability, and source independence before proposing or committing a complete entry. Keep human-readable content in the language selected by prepare_capture. Call prepare_capture first to receive the complete canonical skeleton.',
      inputSchema: captureKnowledgeInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(() =>
        service.capture({
          entry: toDomainEntry(input.entry),
          evidenceCards: input.evidence.map(toDomainEvidence),
          regressionCases: input.regression_cases,
          sourceContext: toSourceContext(input.source_context),
          portabilityAttestation: toPortabilityAttestation(input.portability_attestation),
          idempotencyKey: input.idempotency_key,
          expectedHead: input.expected_head,
        }),
      ),
  );

  server.registerTool(
    'challenge_knowledge',
    {
      title: 'Challenge an existing entry',
      description:
        'Submit counter-evidence or a complete revision without allowing the server to invent a factual resolution.',
      inputSchema: challengeKnowledgeInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(() =>
        service.challenge({
          targetEntryId: input.target_entry_id,
          revisedEntry: input.revised_entry === null ? null : toDomainEntry(input.revised_entry),
          review: toDomainReview(input.challenge.review),
          evidenceCards: input.challenge.evidence.map(toDomainEvidence),
          regressionCases: input.challenge.regression_cases,
          sourceContext: toSourceContext(input.source_context),
          ...(input.portability_attestation === null
            ? {}
            : {
                portabilityAttestation: toPortabilityAttestation(
                  input.portability_attestation,
                ),
              }),
          idempotencyKey: input.idempotency_key,
          expectedHead: input.expected_head,
        }),
      ),
  );

  server.registerTool(
    'apply_proposal',
    {
      title: 'Apply an approved proposal',
      description:
        'Apply exactly the approved content-and-risk digest if its TTL and repository base head still match. Regenerating unchanged single-entry content on a newer unrelated HEAD preserves the approved digest while all repository checks run again.',
      inputSchema: applyProposalInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(() =>
        service.applyProposal({
          proposalId: input.proposal_id,
          proposalDigest: input.proposal_digest,
          idempotencyKey: input.idempotency_key,
          expectedHead: input.expected_head,
          ...(input.source_context === undefined
            ? {}
            : { sourceContext: toSourceContext(input.source_context) }),
        }),
      ),
  );

  server.registerTool(
    'maintain_knowledge',
    {
      title: 'Inspect or restructure the knowledge base',
      description:
        'Run a bounded health scan, plan history-safe repair, or submit an always-approved structural proposal.',
      inputSchema: maintainKnowledgeInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) =>
      toolResult(() =>
        service.maintain({
          mode: input.mode,
          scope: {
            entryIds: input.scope.entry_ids,
            knowledgeTypes: input.scope.knowledge_types,
          },
          checks: input.checks,
          structuralChange:
            input.structural_change === null
              ? null
              : {
                  kind: input.structural_change.kind,
                  sourceEntryIds: input.structural_change.source_entry_ids,
                  targetEntryIds: input.structural_change.target_entry_ids,
                  targetKnowledgeType: input.structural_change.target_knowledge_type,
                },
          planDigest: input.plan_digest,
          repair:
            input.repair === null
              ? null
              : {
                  targetHead: input.repair.target_commit,
                  strategy: input.repair.strategy,
                },
          budgetMs: input.budget_ms,
          transformationEntry:
            input.transformation === null ? null : toDomainEntry(input.transformation.entry),
          evidenceCards:
            input.transformation === null
              ? []
              : input.transformation.evidence.map(toDomainEvidence),
          regressionCases:
            input.transformation === null ? [] : input.transformation.regression_cases,
          structuralEntries:
            input.structural_transformation === null
              ? []
              : input.structural_transformation.entries.map(toDomainEntry),
          structuralEvidenceCards:
            input.structural_transformation === null
              ? []
              : input.structural_transformation.evidence.map(toDomainEvidence),
          structuralChallengeReviews:
            input.structural_transformation === null
              ? []
              : input.structural_transformation.reviews.map(toDomainReview),
          structuralRegressionCases:
            input.structural_transformation === null
              ? []
              : input.structural_transformation.regression_cases,
          ...(input.source_context === undefined
            ? {}
            : { sourceContext: toSourceContext(input.source_context) }),
          idempotencyKey: input.idempotency_key,
          expectedHead: input.expected_head,
        }),
      ),
  );

  server.registerTool(
    'audit_knowledge',
    {
      title: 'Audit knowledge quality',
      description:
        'Read-only semantic-quality triage over the remote GitHub SSOT. Scan for evidence, retrieval, language, verification, integrity, and scope risks; inspect one candidate as a bounded audit packet before verifying current authoritative sources and submitting any change through challenge_knowledge.',
      inputSchema: auditKnowledgeInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(() =>
        service.auditKnowledge({
          mode: input.mode,
          scope: {
            entryIds: input.scope.entry_ids,
            knowledgeTypes: input.scope.knowledge_types,
          },
          checks: input.checks,
          budgetMs: input.budget_ms,
          maximumCandidates: input.maximum_candidates,
        }),
      ),
  );

  server.registerTool(
    'repository_status',
    {
      title: 'Diagnose repository state',
      description: 'Report configuration, schema, migration, and derived-index health without secrets.',
      inputSchema: repositoryStatusInputSchema,
      outputSchema: toolResultEnvelopeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => toolResult(() => service.repositoryStatus()),
  );

  return server;
}

function toDomainEntry(input: {
  readonly frontmatter: KnowledgeEntry['frontmatter'];
  readonly markdown_body: string;
}): KnowledgeEntry {
  return { frontmatter: input.frontmatter, markdownBody: input.markdown_body };
}

function toSourceContext(input: {
  readonly contained_source_code: boolean;
  readonly private_comparison_fragments: readonly string[];
}): SourceContext {
  return {
    containedSourceCode: input.contained_source_code,
    privateComparisonFragments: input.private_comparison_fragments,
  };
}

function toPortabilityAttestation(input: {
  readonly private_context_influenced: boolean;
  readonly independent_of_source_context: true;
  readonly organization_specific_facts_removed: true;
  readonly justification: string;
}): PortabilityAttestation {
  return {
    privateContextInfluenced: input.private_context_influenced,
    independentOfSourceContext: input.independent_of_source_context,
    organizationSpecificFactsRemoved: input.organization_specific_facts_removed,
    justification: input.justification,
  };
}

function toDomainEvidence(input: {
  readonly frontmatter: EvidenceCard['frontmatter'];
  readonly markdown_body: string;
}): EvidenceCard {
  return { frontmatter: input.frontmatter, markdownBody: input.markdown_body };
}

function toDomainReview(input: {
  readonly frontmatter: ChallengeReview['frontmatter'];
  readonly markdown_body: string;
}): ChallengeReview {
  return { frontmatter: input.frontmatter, markdownBody: input.markdown_body };
}

async function toolResult(operation: () => Promise<Record<string, unknown>>): Promise<{
  content: { type: 'text'; text: string }[];
  structuredContent: ToolResultEnvelope;
  isError?: boolean;
}> {
  try {
    const data = zodJsonObject(await operation());
    const warnings = Array.isArray(data.warnings)
      ? data.warnings.filter((warning): warning is string => typeof warning === 'string')
      : [];
    const envelope: ToolResultEnvelope = {
      ok: true,
      status: typeof data.status === 'string' ? data.status : 'completed',
      warnings,
      data,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(envelope) }],
      structuredContent: envelope,
    };
  } catch (error: unknown) {
    const safeError =
      error instanceof AppError
        ? error
        : new AppError(
            'INTERNAL_ERROR',
            'The operation failed without exposing internal or sensitive details.',
            true,
            'Inspect stderr diagnostics and retry.',
          );
    const envelope: ToolResultEnvelope = {
      ok: false,
      status: 'rejected',
      error: {
        code: safeError.code,
        message: safeError.message,
        retryable: safeError.retryable,
        remediation: safeError.remediation ?? null,
        details: safeError.details.map((detail) => ({
          category: detail.category,
          ...(detail.path === undefined ? {} : { path: detail.path }),
        })),
      },
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(envelope) }],
      structuredContent: envelope,
      isError: true,
    };
  }
}

function zodJsonObject(value: Record<string, unknown>): JsonObject {
  return jsonObjectSchema.parse(value);
}
