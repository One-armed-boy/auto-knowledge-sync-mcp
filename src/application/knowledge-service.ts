import { createHash, randomUUID } from 'node:crypto';

import type { AppConfig } from '../adapters/config/config.js';
import { AdmissionValidator } from '../domain/admission-validator.js';
import type { AdmissionOperation } from '../domain/admission-validator.js';
import { ChallengeReviewValidator } from '../domain/challenge-review-validator.js';
import {
  MAINTENANCE_CHECKS,
  scanMaintenance,
  type MaintenanceCheck,
  type MaintenanceScope,
} from '../domain/maintenance-scan.js';
import {
  auditQuality,
  type QualityAuditCheck,
  type QualityAuditScope,
} from '../domain/quality-audit.js';
import {
  planRepairImpact,
  type RepairImpactPlan,
  type RepairStrategy,
} from '../domain/repair-impact.js';
import {
  planStructuralImpact,
  type StructuralChange,
  type StructuralImpactPlan,
} from '../domain/structural-impact.js';
import { validateStructuralMutation } from '../domain/structural-mutation-validator.js';
import { validateRetrievalRegressionCases } from '../domain/retrieval-regression-validator.js';
import { EvidenceValidator } from '../domain/evidence-validator.js';
import { AppError } from '../domain/errors.js';
import type {
  ChallengeReview,
  EvidenceCard,
  KnowledgeEntry,
  KnowledgeStatus,
  PortabilityAttestation,
  RelationSearchHit,
  RepositorySnapshot,
  RetrievalMode,
  RiskLevel,
  RepositoryMutationBatch,
  RetrievalRegressionCase,
  ScannableArtifact,
  SearchIntent,
  SearchHit,
  SearchVersionContext,
  SourceContext,
  StructuralProposal,
  Proposal,
} from '../domain/types.js';
import type { Clock } from '../ports/clock.js';
import type {
  HistoricalKnowledgeRepository,
  IncrementalKnowledgeRepository,
  KnowledgeRepository,
} from '../ports/knowledge-repository.js';
import type { PrivacyScanner } from '../ports/privacy-scanner.js';
import type { ProposalStore } from '../ports/proposal-store.js';
import type {
  IncrementalSearchIndex,
  RelationAwareSearchIndex,
  SearchIndex,
} from '../ports/search-index.js';
import { APPLICATION_VERSION } from '../version.js';
import { performance } from 'node:perf_hooks';

const DEFAULT_STATUSES: readonly KnowledgeStatus[] = [
  'verified',
  'provisional',
  'disputed',
];

export interface CaptureCommand {
  readonly entry: KnowledgeEntry;
  readonly evidenceCards?: readonly EvidenceCard[];
  readonly regressionCases?: readonly RetrievalRegressionCase[];
  readonly sourceContext: SourceContext;
  readonly portabilityAttestation: PortabilityAttestation;
  readonly idempotencyKey: string;
  readonly expectedHead?: string | null;
}

export interface ApplyProposalCommand {
  readonly proposalId: string;
  readonly proposalDigest: string;
  readonly idempotencyKey: string;
  readonly expectedHead: string;
  readonly sourceContext?: SourceContext;
}

export interface ChallengeCommand {
  readonly targetEntryId: string;
  readonly revisedEntry?: KnowledgeEntry | null;
  readonly review?: ChallengeReview | null;
  readonly evidenceCards?: readonly EvidenceCard[];
  readonly regressionCases?: readonly RetrievalRegressionCase[];
  readonly sourceContext: SourceContext;
  readonly portabilityAttestation?: PortabilityAttestation;
  readonly idempotencyKey: string;
  readonly expectedHead?: string | null;
}

export interface SearchCommand {
  readonly query: string;
  readonly limit?: number;
  readonly statuses?: readonly KnowledgeStatus[];
  readonly knowledgeTypes?: readonly KnowledgeEntry['frontmatter']['knowledge_type'][];
  readonly versionContext?: readonly SearchVersionContext[];
  readonly includeDeprecated?: boolean;
  readonly intent?: SearchIntent;
  readonly tokenBudget?: number;
  readonly includeContradictions?: boolean;
  readonly retrievalMode?: RetrievalMode;
}

export interface MaintainCommand {
  readonly mode: 'scan' | 'plan' | 'propose' | 'repair-plan';
  readonly scope?: MaintenanceScope;
  readonly checks?: readonly MaintenanceCheck[];
  readonly structuralChange?: StructuralChange | null;
  readonly planDigest?: string | null;
  readonly budgetMs?: number;
  readonly transformationEntry?: KnowledgeEntry | null;
  readonly evidenceCards?: readonly EvidenceCard[];
  readonly regressionCases?: readonly RetrievalRegressionCase[];
  readonly structuralEntries?: readonly KnowledgeEntry[];
  readonly structuralEvidenceCards?: readonly EvidenceCard[];
  readonly structuralChallengeReviews?: readonly ChallengeReview[];
  readonly structuralRegressionCases?: readonly RetrievalRegressionCase[];
  readonly sourceContext?: SourceContext;
  readonly idempotencyKey?: string | null;
  readonly expectedHead?: string | null;
  readonly repair?: {
    readonly targetHead: string;
    readonly strategy: RepairStrategy;
  } | null;
}

export interface AuditKnowledgeCommand {
  readonly mode: 'scan' | 'inspect';
  readonly scope?: QualityAuditScope;
  readonly checks?: readonly QualityAuditCheck[];
  readonly budgetMs?: number;
  readonly maximumCandidates?: number;
}

interface MutationOptions {
  readonly forceApproval: boolean;
  readonly operation: Exclude<AdmissionOperation, 'repository'>;
}

interface MutationCommand {
  readonly entry: KnowledgeEntry;
  readonly evidenceCards?: readonly EvidenceCard[];
  readonly regressionCases?: readonly RetrievalRegressionCase[];
  readonly sourceContext: SourceContext;
  readonly portabilityAttestation?: PortabilityAttestation;
  readonly idempotencyKey: string;
  readonly expectedHead?: string | null;
  readonly challengeReview?: ChallengeReview;
}

interface InlineMaintenanceSnapshot {
  readonly head: string;
  readonly entries: readonly KnowledgeEntry[];
}

interface InlineMaintenanceReport {
  readonly status: 'healthy' | 'attention' | 'partial';
  readonly source: 'validated-frontmatter';
  readonly repository_head: string;
  readonly index_head: string;
  readonly index_fresh: boolean;
  readonly checks_run: readonly MaintenanceCheck[];
  readonly scanned_entries: number;
  readonly candidate_count: number;
  readonly candidates: readonly {
    readonly entry_id: string;
    readonly reasons: readonly string[];
    readonly related_entry_ids: readonly string[];
  }[];
  readonly budget_ms: number;
  readonly elapsed_ms: number;
  readonly budget_exhausted: boolean;
  readonly candidate_limit_reached: boolean;
}

export class KnowledgeService {
  #initialization: Promise<void> | undefined;
  #validatedRepositoryHead: string | undefined;
  readonly #mutationOutcomes = new Map<
    string,
    { readonly inputDigest: string; readonly result: Record<string, unknown> }
  >();
  readonly #appliedProposals = new Map<
    string,
    {
      readonly proposalDigest: string;
      readonly applyIdempotencyKey: string;
      readonly expectedHead: string;
      readonly result: Record<string, unknown>;
    }
  >();
  #inlineMaintenanceSnapshot: InlineMaintenanceSnapshot | undefined;

  public constructor(
    private readonly repository: KnowledgeRepository,
    private readonly searchIndex: SearchIndex,
    private readonly privacyScanner: PrivacyScanner,
    private readonly proposalStore: ProposalStore,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly admissionValidator = new AdmissionValidator(),
    private readonly evidenceValidator = new EvidenceValidator(),
    private readonly challengeReviewValidator = new ChallengeReviewValidator(),
  ) {}

  public initialize(): Promise<void> {
    this.#initialization ??= this.refreshIndex().catch((error: unknown) => {
      this.#initialization = undefined;
      throw error;
    });
    return this.#initialization;
  }

  public async search(input: SearchCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    const incrementalRepository = this.repository as Partial<IncrementalKnowledgeRepository>;
    if (typeof incrementalRepository.currentHead === 'function') {
      const currentHead = await incrementalRepository.currentHead();
      const index = this.searchIndex.state();
      if (!index.fresh || currentHead !== index.head) await this.refreshIndex();
    } else {
      await this.refreshIndex();
    }
    const inlineMaintenance = await this.runInlineMaintenance();
    const retrievalMode = input.retrievalMode ?? 'auto';
    const searchQuery = {
      query: input.query,
      limit: input.limit ?? 8,
      statuses: input.statuses ?? DEFAULT_STATUSES,
      knowledgeTypes: input.knowledgeTypes ?? [],
      versionContext: input.versionContext ?? [],
      includeDeprecated: input.includeDeprecated ?? false,
      intent: input.intent ?? 'explain',
      tokenBudget: input.tokenBudget ?? 4_000,
      asOf: this.clock.now().toISOString(),
      includeContradictions: input.includeContradictions ?? true,
      retrievalMode,
    } as const;
    const hits = await this.searchIndex.search(searchQuery);
    const relationIndex = this.searchIndex as Partial<RelationAwareSearchIndex>;
    const relationCapable = typeof relationIndex.expandRelations === 'function';
    let relationHits: readonly RelationSearchHit[] = [];
    if (retrievalMode !== 'lexical' && typeof relationIndex.expandRelations === 'function') {
      relationHits = await relationIndex.expandRelations.call(
        this.searchIndex,
        hits.slice(0, 4).map((hit) => hit.entryId),
        searchQuery,
      );
    }
    const budget = input.tokenBudget ?? 4_000;
    const budgeted = withinSearchBudget(hits, relationHits, budget);
    const budgetedHits = budgeted.hits;
    const budgetedRelations = budgeted.relations;
    const versionContext = input.versionContext ?? [];
    const hasUnknownVersionConstraint = [...budgetedHits, ...budgetedRelations].some(
      (hit) =>
        hit.versionCompatible === null &&
        hit.versionReason?.startsWith('version:unknown-constraint:') === true,
    );
    const hasUnknownVersionContext = [...budgetedHits, ...budgetedRelations].some(
      (hit) =>
        hit.versionCompatible === null &&
        hit.versionReason?.startsWith('version:unknown-context:') === true,
    );
    const warnings = [
      ...(versionContext.length === 0
        ? []
        : [
            'Only entries proven incompatible with the requested version context are excluded; legacy constraints that cannot be interpreted are retained with unknown compatibility.',
          ]),
      ...(hasUnknownVersionConstraint
        ? [
            'One or more results use a legacy version constraint that cannot be interpreted; normalize the constraint and verify an authoritative current source before relying on version compatibility.',
          ]
        : []),
      ...(hasUnknownVersionContext
        ? [
            'The requested version could not be interpreted for one or more scoped results; those results were retained with version_compatible: null.',
          ]
        : []),
      ...([...budgetedHits, ...budgetedRelations].some((hit) => hit.stale)
        ? ['One or more results are stale under the built-in volatility window; re-verify before relying on them.']
        : []),
      ...(retrievalMode === 'hybrid'
        ? [
            relationCapable
              ? 'Vector retrieval is unavailable; the request used deterministic lexical and relation retrieval.'
              : 'Vector retrieval is unavailable; the request used deterministic lexical retrieval.',
          ]
        : []),
      ...(retrievalMode !== 'lexical' && !relationCapable
        ? ['Relation expansion is unavailable in the configured search adapter; lexical results were returned.']
        : []),
      ...inlineMaintenanceWarnings(inlineMaintenance),
    ];
    const relationLanes = {
      contradictions: budgetedRelations
        .filter((hit) => hit.lane === 'contradictions')
        .map(toRelationResponseHit),
      alternatives: budgetedRelations
        .filter((hit) => hit.lane === 'alternatives')
        .map(toRelationResponseHit),
      related: budgetedRelations
        .filter((hit) => hit.lane === 'related')
        .map(toRelationResponseHit),
    };
    return {
      hits: budgetedHits.map(toSearchResponseHit),
      relation_lanes: relationLanes,
      result_count: budgetedHits.length,
      relation_result_count: budgetedRelations.length,
      token_budget: budget,
      retrieval_mode_requested: retrievalMode,
      retrieval_mode_effective:
        retrievalMode === 'lexical' || !relationCapable ? 'lexical' : 'lexical+relation',
      warnings,
      inline_maintenance: inlineMaintenance,
      meaning_of_empty:
        budgetedHits.length === 0
          ? 'No related repository result; not evidence of absence.'
          : null,
    };
  }

  public async get(
    entryId: string,
    includeEvidence = true,
    includeReviews = true,
  ): Promise<Record<string, unknown>> {
    await this.initialize();
    const snapshot = await this.safeSnapshot();
    const inlineMaintenance = await this.runInlineMaintenance(snapshot);
    const entry = snapshot.entries.find((candidate) => candidate.frontmatter.id === entryId);
    if (entry === undefined) {
      throw new AppError(
        'KNOWLEDGE_NOT_FOUND',
        'The requested knowledge entry does not exist.',
        false,
        'Search the repository and retry with an existing entry ID.',
      );
    }
    return {
      entry: {
        frontmatter: entry.frontmatter,
        markdown_body: entry.markdownBody,
      },
      evidence: includeEvidence
        ? snapshot.evidence
            .filter((card) => entry.frontmatter.evidence_ids.includes(card.frontmatter.id))
            .map((card) => ({
              frontmatter: card.frontmatter,
              markdown_body: card.markdownBody,
            }))
        : [],
      reviews: includeReviews
        ? snapshot.reviews
            .filter((review) => review.frontmatter.target_entry_id === entryId)
            .map((review) => ({
              frontmatter: review.frontmatter,
              markdown_body: review.markdownBody,
            }))
        : [],
      inline_maintenance: inlineMaintenance,
    };
  }

  public async capture(command: CaptureCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    return this.prepareOrCommit(command, {
      forceApproval: false,
      operation: 'capture',
    });
  }

  public async challenge(command: ChallengeCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    const snapshot = await this.safeSnapshot();
    const inlineMaintenance = await this.runInlineMaintenance(snapshot);
    const target = snapshot.entries.find(
      (entry) => entry.frontmatter.id === command.targetEntryId,
    );
    if (target === undefined) {
      throw new AppError(
        'KNOWLEDGE_NOT_FOUND',
        'The challenged knowledge entry does not exist.',
        false,
        'Search the repository and retry with an existing entry ID.',
      );
    }
    if (
      command.revisedEntry === undefined ||
      command.revisedEntry === null ||
      command.review === undefined ||
      command.review === null
    ) {
      return {
        status: 'needs_revision',
        target_entry_id: command.targetEntryId,
        inline_maintenance: inlineMaintenance,
        remediation:
          'Provide a complete revised_entry and canonical challenge review; the MCP server does not invent factual resolutions.',
      };
    }
    if (command.revisedEntry.frontmatter.id !== command.targetEntryId) {
      throw new AppError(
        'INCOMPLETE_ENTRY',
        'A challenge revision must preserve the target entry ID.',
        false,
        'Set revised_entry.frontmatter.id to target_entry_id.',
      );
    }
    return this.prepareOrCommit(
      {
        entry: command.revisedEntry,
        evidenceCards: command.evidenceCards ?? [],
        regressionCases: command.regressionCases ?? [],
        challengeReview: command.review,
        sourceContext: command.sourceContext,
        ...(command.portabilityAttestation === undefined
          ? {}
          : { portabilityAttestation: command.portabilityAttestation }),
        idempotencyKey: command.idempotencyKey,
        ...(command.expectedHead === undefined ? {} : { expectedHead: command.expectedHead }),
      },
      { forceApproval: true, operation: 'challenge' },
    );
  }

  public async applyProposal(command: ApplyProposalCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    const inlineMaintenance = await this.runInlineMaintenance();
    const applied = this.#appliedProposals.get(command.proposalId);
    if (applied !== undefined) {
      if (
        applied.proposalDigest === command.proposalDigest &&
        applied.applyIdempotencyKey === command.idempotencyKey &&
        applied.expectedHead === command.expectedHead
      ) {
        return { ...applied.result, inline_maintenance: inlineMaintenance, duplicate: true };
      }
      if (applied.applyIdempotencyKey === command.idempotencyKey) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'The idempotency key was already used with different apply parameters.',
          false,
          'Reuse the exact prior request or choose a new idempotency key.',
        );
      }
    }
    const proposal = this.proposalStore.get(command.proposalId);
    if (proposal === undefined) {
      const expired = this.proposalStore.wasExpired(command.proposalId);
      throw new AppError(
        expired ? 'PROPOSAL_EXPIRED' : 'PROPOSAL_NOT_FOUND',
        expired ? 'The proposal has expired.' : 'The proposal does not exist.',
        false,
        'Regenerate the proposal from the latest repository state; unchanged content and risk retain the same approval digest.',
      );
    }
    if (proposal.digest !== command.proposalDigest) {
      throw new AppError(
        'APPROVAL_REQUIRED',
        'The proposal digest does not match the approved content.',
        false,
        'Approve and apply the exact latest proposal digest.',
      );
    }
    if (proposal.baseHead !== command.expectedHead) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The approved proposal was based on a different repository head.',
        true,
        'Regenerate the proposal from the latest repository head; unchanged content and risk retain the same approval digest.',
      );
    }

    const snapshot = await this.safeSnapshot();
    const currentInlineMaintenance = await this.runInlineMaintenance(snapshot);
    if (snapshot.head !== command.expectedHead) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The repository head changed after the proposal was approved.',
        true,
        'Regenerate the proposal from the latest repository head; unchanged content and risk retain the same approval digest.',
      );
    }
    if (proposal.kind === 'structural-batch') {
      return this.applyStructuralProposal(command, proposal, snapshot, currentInlineMaintenance);
    }
    const existing = snapshot.entries.find(
      (entry) => entry.frontmatter.id === proposal.entry.frontmatter.id,
    );
    this.admissionValidator.validate(proposal.entry, {
      snapshot,
      existing,
      operation: proposal.operation,
    });
    this.evidenceValidator.validateSubmission(
      proposal.entry,
      proposal.evidenceCards,
      snapshot,
    );
    const proposalSnapshot = applyBatchToSnapshot(snapshot, {
      entries: [proposal.entry],
      evidenceCards: [],
      challengeReviews: [],
      regressionCases: proposal.regressionCases,
    });
    validateRetrievalRegressionCases(
      proposalSnapshot,
      proposal.regressionCases,
      [proposal.entry.frontmatter.id],
    );
    if (proposal.operation === 'challenge') {
      if (existing === undefined || proposal.challengeReview === undefined) {
        throw new AppError(
          'INCOMPLETE_ENTRY',
          'The approved challenge proposal is missing its target or canonical review.',
          false,
          'Regenerate the challenge proposal from the latest repository state.',
        );
      }
      this.challengeReviewValidator.validateSubmission(
        proposal.entry,
        proposal.challengeReview,
        proposal.evidenceCards,
        snapshot,
        existing,
      );
    }
    const sourceContext: SourceContext = {
      containedSourceCode: proposal.containedSourceCode,
      privateComparisonFragments: proposal.containedSourceCode
        ? (command.sourceContext?.privateComparisonFragments ?? [])
        : [],
    };
    await this.assertSafe(proposal.entry, sourceContext);
    for (const card of proposal.evidenceCards) {
      await this.assertSafe(card, sourceContext);
    }
    if (proposal.challengeReview !== undefined) {
      await this.assertSafe(proposal.challengeReview, sourceContext);
    }
    for (const testCase of proposal.regressionCases) {
      await this.assertSafe(testCase, sourceContext);
    }
    if (proposal.portabilityAttestation !== undefined) {
      await this.assertPortability(
        proposal.entry,
        proposal.portabilityAttestation,
        sourceContext,
      );
    }

    const result = await this.repository.commitUpsert(
      command.expectedHead,
      proposal.entry,
      {
        operationId: proposal.operationId,
        idempotencyKey: command.idempotencyKey,
        riskLevel: proposal.riskLevel,
      },
      proposal.evidenceCards,
      proposal.challengeReview,
      proposal.regressionCases,
    );
    const response: Record<string, unknown> = {
      status: 'committed',
      head: result.head,
      changed_entry_ids: result.changedEntryIds,
      changed_evidence_ids: result.changedEvidenceIds,
      changed_review_ids: result.changedReviewIds,
      changed_regression_case_ids: result.changedRegressionCaseIds ?? [],
      duplicate: result.duplicate,
      portability_reviewed: proposal.portabilityAttestation !== undefined,
      inline_maintenance: currentInlineMaintenance,
    };
    this.#mutationOutcomes.set(proposal.idempotencyKey, {
      inputDigest: mutationInputDigest(
        proposal.entry,
        proposal.evidenceCards,
        proposal.challengeReview,
        proposal.regressionCases,
        proposal.portabilityAttestation,
      ),
      result: response,
    });
    this.#appliedProposals.set(proposal.id, {
      proposalDigest: proposal.digest,
      applyIdempotencyKey: command.idempotencyKey,
      expectedHead: command.expectedHead,
      result: response,
    });
    this.proposalStore.delete(proposal.id);
    await this.refreshIndex();
    return response;
  }

  public async maintain(input: MaintainCommand): Promise<Record<string, unknown>> {
    if (input.mode === 'scan') {
      const budgetMs = Math.min(input.budgetMs ?? this.config.maintenanceBudgetMs, 5_000);
      const snapshotStartedAt = performance.now();
      // A scan derives only IDs and aggregate metadata. It intentionally bypasses
      // admission so an operator can inspect a broken relation without creating a
      // local queue or accepting the malformed snapshot for search/write paths.
      const snapshot = await this.repository.snapshot();
      const snapshotElapsedMs = performance.now() - snapshotStartedAt;
      const scanStartedAt = performance.now();
      const scan = scanMaintenance(snapshot, {
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.checks === undefined ? {} : { checks: input.checks }),
        asOf: this.clock.now(),
        shouldStop: () => performance.now() - scanStartedAt >= budgetMs,
      });
      const scanElapsedMs = performance.now() - scanStartedAt;
      return {
        status: scan.budgetExhausted ? 'partial' : 'completed',
        repository_head: snapshot.head,
        scanned_entries: scan.scannedEntries,
        candidates: scan.candidates.map((candidate) => ({
          entry_id: candidate.entryId,
          reasons: candidate.reasons,
          related_entry_ids: candidate.relatedEntryIds,
        })),
        checks_run: scan.checksRun,
        unknown_entry_ids: scan.unknownEntryIds,
        budget_ms: budgetMs,
        snapshot_elapsed_ms: roundedMs(snapshotElapsedMs),
        scan_elapsed_ms: roundedMs(scanElapsedMs),
        elapsed_ms: roundedMs(snapshotElapsedMs + scanElapsedMs),
        budget_exhausted: scan.budgetExhausted,
        candidate_limit_reached: scan.candidateLimitReached,
      };
    }

    await this.initialize();

    if (input.mode === 'repair-plan') {
      if (input.repair === undefined || input.repair === null) {
        return {
          status: 'needs_revision',
          remediation: 'A repair-plan operation requires repair.target_commit and strategy.',
        };
      }
      const historicalRepository = this.repository as Partial<HistoricalKnowledgeRepository>;
      if (
        typeof historicalRepository.snapshotAt !== 'function' ||
        typeof historicalRepository.parentHeads !== 'function' ||
        typeof historicalRepository.ancestry !== 'function'
      ) {
        return {
          status: 'needs_revision',
          remediation:
            'The configured repository adapter cannot inspect historical snapshots safely.',
        };
      }
      const current = await this.safeSnapshot();
      const target = await historicalRepository.snapshotAt.call(
        this.repository,
        input.repair.targetHead,
      );
      const parentHeads = await historicalRepository.parentHeads.call(
        this.repository,
        input.repair.targetHead,
      );
      const parent =
        parentHeads.length === 1 && parentHeads[0] !== undefined
          ? await historicalRepository.snapshotAt.call(this.repository, parentHeads[0])
          : null;
      const ancestry = await historicalRepository.ancestry.call(
        this.repository,
        input.repair.targetHead,
        current.head,
        200,
      );
      const plan = planRepairImpact({
        current,
        target,
        parent,
        parentHeads,
        ancestry,
        requestedStrategy: input.repair.strategy,
      });
      const inlineMaintenance = await this.runInlineMaintenance(current);
      return {
        status: 'completed',
        repository_head: current.head,
        plan_digest: digestOf({ repositoryHead: current.head, plan }),
        repair_plan: repairImpactResponse(plan),
        inline_maintenance: inlineMaintenance,
      };
    }

    if (input.mode === 'plan') {
      if (input.structuralChange === undefined || input.structuralChange === null) {
        return {
          status: 'needs_revision',
          remediation: 'A plan operation requires structural_change.',
        };
      }
      const snapshot = await this.safeSnapshot();
      const plan = planStructuralImpact(snapshot, input.structuralChange);
      const inlineMaintenance = await this.runInlineMaintenance(snapshot);
      return {
        status: 'completed',
        repository_head: snapshot.head,
        plan_digest: digestOf({ repositoryHead: snapshot.head, plan }),
        impact_plan: structuralImpactResponse(plan),
        inline_maintenance: inlineMaintenance,
      };
    }

    if ((input.structuralEntries?.length ?? 0) > 0) {
      if (
        input.structuralChange === undefined ||
        input.structuralChange === null ||
        input.planDigest === undefined ||
        input.planDigest === null ||
        input.idempotencyKey === undefined ||
        input.idempotencyKey === null
      ) {
        return {
          status: 'needs_revision',
          remediation:
            'A structural proposal requires structural_change, plan_digest, structural_transformation, and idempotency_key.',
        };
      }
      return this.prepareStructuralProposal({
        change: input.structuralChange,
        planDigest: input.planDigest,
        batch: {
          entries: input.structuralEntries ?? [],
          evidenceCards: input.structuralEvidenceCards ?? [],
          challengeReviews: input.structuralChallengeReviews ?? [],
          regressionCases: input.structuralRegressionCases ?? [],
        },
        sourceContext: input.sourceContext ?? {
          containedSourceCode: false,
          privateComparisonFragments: [],
        },
        idempotencyKey: input.idempotencyKey,
        ...(input.expectedHead === undefined ? {} : { expectedHead: input.expectedHead }),
      });
    }

    if (
      input.transformationEntry === undefined ||
      input.transformationEntry === null ||
      input.idempotencyKey === undefined ||
      input.idempotencyKey === null
    ) {
      return {
        status: 'needs_revision',
        remediation: 'A propose operation requires transformation_entry and idempotency_key.',
      };
    }
    return this.prepareOrCommit(
      {
        entry: input.transformationEntry,
        evidenceCards: input.evidenceCards ?? [],
        regressionCases: input.regressionCases ?? [],
        sourceContext: input.sourceContext ?? {
          containedSourceCode: false,
          privateComparisonFragments: [],
        },
        idempotencyKey: input.idempotencyKey,
        ...(input.expectedHead === undefined ? {} : { expectedHead: input.expectedHead }),
      },
      { forceApproval: true, operation: 'maintain' },
    );
  }

  public async auditKnowledge(input: AuditKnowledgeCommand): Promise<Record<string, unknown>> {
    const budgetMs = Math.min(input.budgetMs ?? 500, 5_000);
    const snapshotStartedAt = performance.now();
    const snapshot = await this.safeSnapshot();
    const snapshotElapsedMs = performance.now() - snapshotStartedAt;
    const auditStartedAt = performance.now();
    const audit = auditQuality(snapshot, {
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.checks === undefined ? {} : { checks: input.checks }),
      maximumCandidates: input.maximumCandidates ?? 20,
      shouldStop: () => performance.now() - auditStartedAt >= budgetMs,
    });
    const auditElapsedMs = performance.now() - auditStartedAt;
    const response: Record<string, unknown> = {
      status: audit.budgetExhausted ? 'partial' : 'completed',
      mode: input.mode,
      repository_head: snapshot.head,
      scanned_entries: audit.scannedEntries,
      candidates: audit.candidates.map((candidate) => ({
        entry_id: candidate.entryId,
        findings: candidate.findings.map((finding) => ({
          code: finding.code,
          severity: finding.severity,
          summary: finding.summary,
          artifact_ids: finding.artifactIds,
        })),
      })),
      checks_run: audit.checksRun,
      unknown_entry_ids: audit.unknownEntryIds,
      budget_ms: budgetMs,
      snapshot_elapsed_ms: roundedMs(snapshotElapsedMs),
      audit_elapsed_ms: roundedMs(auditElapsedMs),
      elapsed_ms: roundedMs(snapshotElapsedMs + auditElapsedMs),
      budget_exhausted: audit.budgetExhausted,
      candidate_limit_reached: audit.candidateLimitReached,
      semantic_review_required: true,
      next_step:
        'Inspect a candidate, verify material claims against current authoritative public sources, then use challenge_knowledge for any revision, narrowing, dispute, deprecation, or confirmation.',
    };
    if (input.mode !== 'inspect') return response;

    const entryId = input.scope?.entryIds[0];
    const entry = snapshot.entries.find((candidate) => candidate.frontmatter.id === entryId);
    if (entry === undefined) {
      throw new AppError(
        'KNOWLEDGE_NOT_FOUND',
        'The requested audit entry does not exist.',
        false,
        'Run audit_knowledge in scan mode and retry with an existing candidate ID.',
      );
    }
    response.audit_packet = {
      entry: { frontmatter: entry.frontmatter, markdown_body: entry.markdownBody },
      evidence: snapshot.evidence
        .filter((card) => entry.frontmatter.evidence_ids.includes(card.frontmatter.id))
        .map((card) => ({
          frontmatter: card.frontmatter,
          markdown_body: card.markdownBody,
        })),
      reviews: snapshot.reviews
        .filter((review) => review.frontmatter.target_entry_id === entry.frontmatter.id)
        .map((review) => ({
          frontmatter: review.frontmatter,
          markdown_body: review.markdownBody,
        })),
      regression_cases: (snapshot.regressionCases ?? []).filter((testCase) =>
        testCase.target_entry_ids.includes(entry.frontmatter.id),
      ),
      review_rubric: [
        'Map every material claim to evidence that supports the exact mechanism and scope.',
        'Distinguish an independent reproduction from a sanitized operational observation.',
        'Check current authoritative public sources for version-sensitive or volatile claims.',
        'Narrow, dispute, or deprecate claims when evidence cannot establish them.',
        'Check language consistency, prose integrity, portability, and retrieval regression coverage.',
        'Never invent missing evidence or reconstruct private source context.',
      ],
    };
    return response;
  }

  public async repositoryStatus(): Promise<Record<string, unknown>> {
    const diagnostics = await this.repository.diagnostics();
    if (diagnostics.initialized === false) {
      return {
        server_version: APPLICATION_VERSION,
        repository: this.config.repositorySlug,
        repository_schema: null,
        index: this.searchIndex.state(),
        approval_mode: this.config.approvalMode,
        storage_adapter: this.repository.adapterName,
        health: 'needs_initialization',
        migration: { state: 'not_initialized', pending: [] },
        diagnostics,
      };
    }
    await this.initialize();
    const snapshot = await this.safeSnapshot();
    const inlineMaintenance = await this.runInlineMaintenance(snapshot);
    const index = this.searchIndex.state();
    return {
      server_version: APPLICATION_VERSION,
      repository: this.config.repositorySlug,
      repository_head: snapshot.head,
      repository_schema: 1,
      entries: snapshot.entries.length,
      evidence_cards: snapshot.evidence.length,
      challenge_reviews: snapshot.reviews.length,
      retrieval_regression_cases: snapshot.regressionCases?.length ?? 0,
      index,
      approval_mode: this.config.approvalMode,
      storage_adapter: this.repository.adapterName,
      health: index.head === snapshot.head ? 'healthy' : 'degraded',
      inline_maintenance: inlineMaintenance,
      migration: { state: 'ready', pending: [] },
      diagnostics,
    };
  }

  private async prepareStructuralProposal(command: {
    readonly change: StructuralChange;
    readonly planDigest: string;
    readonly batch: RepositoryMutationBatch;
    readonly sourceContext: SourceContext;
    readonly idempotencyKey: string;
    readonly expectedHead?: string | null;
  }): Promise<Record<string, unknown>> {
    const snapshot = await this.safeSnapshot();
    const inlineMaintenance = await this.runInlineMaintenance(snapshot);
    const expectedHead = command.expectedHead ?? snapshot.head;
    if (expectedHead !== snapshot.head) throw headConflictForProposal();
    const plan = planStructuralImpact(snapshot, command.change);
    const currentPlanDigest = digestOf({ repositoryHead: snapshot.head, plan });
    if (command.planDigest !== currentPlanDigest) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The structural plan digest does not match the current repository impact plan.',
        true,
        'Run maintain_knowledge in plan mode again and rebuild the complete transformation.',
      );
    }
    if (!plan.readyForProposal) {
      return {
        status: 'needs_revision',
        repository_head: snapshot.head,
        plan_digest: currentPlanDigest,
        impact_plan: structuralImpactResponse(plan),
        inline_maintenance: inlineMaintenance,
        remediation: 'Resolve every structural impact blocker before submitting a proposal.',
      };
    }
    this.validateStructuralBatch(snapshot, command.change, plan, command.batch);
    await this.assertBatchSafe(command.batch, command.sourceContext);
    await this.repository.preflightBatch(expectedHead, command.batch);

    const inputDigest = structuralInputDigest(
      command.change,
      command.planDigest,
      command.batch,
    );
    const completed = this.#mutationOutcomes.get(command.idempotencyKey);
    if (completed !== undefined) {
      if (completed.inputDigest !== inputDigest) throw idempotencyConflict();
      return { ...completed.result, inline_maintenance: inlineMaintenance, duplicate: true };
    }
    const prior = this.proposalStore.findByIdempotencyKey(command.idempotencyKey);
    if (prior !== undefined) {
      if (
        prior.kind !== 'structural-batch' ||
        structuralInputDigest(prior.structuralChange, prior.planDigest, {
          entries: prior.entries,
          evidenceCards: prior.evidenceCards,
          challengeReviews: prior.challengeReviews,
          regressionCases: prior.regressionCases,
        }) !== inputDigest
      ) {
        throw idempotencyConflict();
      }
      return this.approvalResult(prior, inlineMaintenance);
    }

    const proposal: StructuralProposal = {
      kind: 'structural-batch',
      id: randomUUID(),
      digest: digestOf({
        baseHead: expectedHead,
        change: command.change,
        planDigest: command.planDigest,
        batch: command.batch,
        riskLevel: 'high',
      }),
      baseHead: expectedHead,
      entries: command.batch.entries,
      evidenceCards: command.batch.evidenceCards,
      challengeReviews: command.batch.challengeReviews,
      regressionCases: command.batch.regressionCases ?? [],
      structuralChange: command.change,
      planDigest: command.planDigest,
      operationId: randomUUID(),
      idempotencyKey: command.idempotencyKey,
      riskLevel: 'high',
      operation: 'maintain',
      containedSourceCode: command.sourceContext.containedSourceCode,
      expiresAt: new Date(this.clock.now().getTime() + this.config.proposalTtlMs).toISOString(),
    };
    this.proposalStore.put(proposal);
    return this.approvalResult(proposal, inlineMaintenance);
  }

  private async applyStructuralProposal(
    command: ApplyProposalCommand,
    proposal: StructuralProposal,
    snapshot: RepositorySnapshot,
    inlineMaintenance: InlineMaintenanceReport,
  ): Promise<Record<string, unknown>> {
    const plan = planStructuralImpact(snapshot, proposal.structuralChange);
    if (
      proposal.planDigest !== digestOf({ repositoryHead: snapshot.head, plan }) ||
      !plan.readyForProposal
    ) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The approved structural impact plan is no longer valid.',
        true,
        'Regenerate and approve the structural proposal from the latest repository state.',
      );
    }
    const batch: RepositoryMutationBatch = {
      entries: proposal.entries,
      evidenceCards: proposal.evidenceCards,
      challengeReviews: proposal.challengeReviews,
      regressionCases: proposal.regressionCases,
    };
    this.validateStructuralBatch(snapshot, proposal.structuralChange, plan, batch);
    const sourceContext: SourceContext = {
      containedSourceCode: proposal.containedSourceCode,
      privateComparisonFragments: proposal.containedSourceCode
        ? (command.sourceContext?.privateComparisonFragments ?? [])
        : [],
    };
    await this.assertBatchSafe(batch, sourceContext);
    const result = await this.repository.commitBatch(command.expectedHead, batch, {
      operationId: proposal.operationId,
      idempotencyKey: command.idempotencyKey,
      riskLevel: proposal.riskLevel,
    });
    const response: Record<string, unknown> = {
      status: 'committed',
      head: result.head,
      changed_entry_ids: result.changedEntryIds,
      changed_evidence_ids: result.changedEvidenceIds,
      changed_review_ids: result.changedReviewIds,
      changed_regression_case_ids: result.changedRegressionCaseIds ?? [],
      duplicate: result.duplicate,
      inline_maintenance: inlineMaintenance,
    };
    this.#mutationOutcomes.set(proposal.idempotencyKey, {
      inputDigest: structuralInputDigest(proposal.structuralChange, proposal.planDigest, batch),
      result: response,
    });
    this.#appliedProposals.set(proposal.id, {
      proposalDigest: proposal.digest,
      applyIdempotencyKey: command.idempotencyKey,
      expectedHead: command.expectedHead,
      result: response,
    });
    this.proposalStore.delete(proposal.id);
    await this.refreshIndex();
    return response;
  }

  private validateStructuralBatch(
    snapshot: RepositorySnapshot,
    change: StructuralChange,
    plan: StructuralImpactPlan,
    batch: RepositoryMutationBatch,
  ): void {
    if ((batch.regressionCases ?? []).length === 0) {
      throw new AppError(
        'INCOMPLETE_ENTRY',
        'A structural commit requires at least one retrieval regression case.',
        false,
        'Attach a query case whose expected result includes a changed entry.',
      );
    }
    validateStructuralMutation(snapshot, change, plan, batch);
    const nextSnapshot = applyBatchToSnapshot(snapshot, batch);
    validateRetrievalRegressionCases(nextSnapshot, batch.regressionCases ?? [], plan.affectedEntryIds);
    for (const entry of batch.entries) {
      const existing = snapshot.entries.find(
        (candidate) => candidate.frontmatter.id === entry.frontmatter.id,
      );
      this.admissionValidator.validate(entry, {
        snapshot: nextSnapshot,
        existing,
        operation: 'maintain',
      });
      const referencedCards = batch.evidenceCards.filter((card) =>
        entry.frontmatter.evidence_ids.includes(card.frontmatter.id),
      );
      this.evidenceValidator.validateSubmission(entry, referencedCards, snapshot);
    }
    for (const card of batch.evidenceCards) {
      if (
        !batch.entries.some((entry) =>
          entry.frontmatter.evidence_ids.includes(card.frontmatter.id),
        )
      ) {
        throw new AppError(
          'INCOMPLETE_ENTRY',
          'A structural evidence card is not referenced by an affected entry.',
          false,
          'Attach every submitted evidence card to at least one affected entry.',
          [{ category: 'unreferenced-evidence-card', path: card.frontmatter.id }],
        );
      }
    }
    for (const review of batch.challengeReviews) {
      const entry = nextSnapshot.entries.find(
        (candidate) => candidate.frontmatter.id === review.frontmatter.target_entry_id,
      );
      const existing = snapshot.entries.find(
        (candidate) => candidate.frontmatter.id === review.frontmatter.target_entry_id,
      );
      if (entry === undefined || existing === undefined) {
        throw new AppError(
          'INCOMPLETE_ENTRY',
          'A structural challenge review requires an existing affected target entry.',
          false,
          'Remove the review or target an existing affected entry.',
        );
      }
      this.challengeReviewValidator.validateSubmission(
        entry,
        review,
        batch.evidenceCards,
        snapshot,
        existing,
      );
    }
    this.admissionValidator.validateSnapshot(nextSnapshot);
    this.evidenceValidator.validateSnapshot(nextSnapshot);
    this.challengeReviewValidator.validateSnapshot(nextSnapshot);
  }

  private async assertBatchSafe(
    batch: RepositoryMutationBatch,
    sourceContext: SourceContext,
  ): Promise<void> {
    for (const artifact of [
      ...batch.entries,
      ...batch.evidenceCards,
      ...batch.challengeReviews,
      ...(batch.regressionCases ?? []),
    ]) {
      await this.assertSafe(artifact, sourceContext);
    }
  }

  private async prepareOrCommit(
    command: MutationCommand,
    options: MutationOptions,
  ): Promise<Record<string, unknown>> {
    const snapshot = await this.safeSnapshot();
    const inlineMaintenance = await this.runInlineMaintenance(snapshot);
    const expectedHead = command.expectedHead ?? snapshot.head;
    if (expectedHead !== snapshot.head) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The requested base head is not the current repository head.',
        true,
        'Rebuild the candidate from the latest repository state.',
      );
    }
    const evidenceCards = command.evidenceCards ?? [];
    const regressionCases = command.regressionCases ?? [];
    const portabilityAttestation = command.portabilityAttestation;
    if (
      (options.operation === 'capture' || options.operation === 'challenge') &&
      portabilityAttestation === undefined
    ) {
      throw new AppError(
        'INCOMPLETE_ENTRY',
        'A knowledge mutation requires a portability attestation.',
        false,
        'Call prepare_capture, explain why the claim is portable, and submit the emitted portability_attestation.',
        [{ category: 'portability-attestation-required', path: 'portability_attestation' }],
      );
    }
    const inputDigest = mutationInputDigest(
      command.entry,
      evidenceCards,
      command.challengeReview,
      regressionCases,
      portabilityAttestation,
    );
    const completed = this.#mutationOutcomes.get(command.idempotencyKey);
    if (completed !== undefined) {
      if (completed.inputDigest !== inputDigest) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'The idempotency key was already used with different content.',
          false,
          'Use a new idempotency key for a different mutation.',
        );
      }
      return { ...completed.result, inline_maintenance: inlineMaintenance, duplicate: true };
    }
    const existing = snapshot.entries.find(
      (entry) => entry.frontmatter.id === command.entry.frontmatter.id,
    );
    this.admissionValidator.validate(command.entry, {
      snapshot,
      existing,
      operation: options.operation,
    });
    this.evidenceValidator.validateSubmission(command.entry, evidenceCards, snapshot);
    if (options.operation === 'challenge') {
      if (existing === undefined || command.challengeReview === undefined) {
        throw new AppError(
          'INCOMPLETE_ENTRY',
          'A challenge mutation requires an existing target and canonical review.',
          false,
          'Submit the complete review together with the revised target entry.',
        );
      }
      this.challengeReviewValidator.validateSubmission(
        command.entry,
        command.challengeReview,
        evidenceCards,
        snapshot,
        existing,
      );
    }
    const proposalSnapshot = applyBatchToSnapshot(snapshot, {
      entries: [command.entry],
      evidenceCards: [],
      challengeReviews: [],
      regressionCases,
    });
    validateRetrievalRegressionCases(proposalSnapshot, regressionCases, [command.entry.frontmatter.id]);
    await this.assertSafe(command.entry, command.sourceContext);
    for (const card of evidenceCards) await this.assertSafe(card, command.sourceContext);
    if (command.challengeReview !== undefined) {
      await this.assertSafe(command.challengeReview, command.sourceContext);
    }
    for (const testCase of regressionCases) await this.assertSafe(testCase, command.sourceContext);
    if (portabilityAttestation !== undefined) {
      await this.assertPortability(command.entry, portabilityAttestation, command.sourceContext);
    }
    const mutationBatch: RepositoryMutationBatch = {
      entries: [command.entry],
      evidenceCards,
      challengeReviews:
        command.challengeReview === undefined ? [] : [command.challengeReview],
      regressionCases,
    };
    await this.repository.preflightBatch(expectedHead, mutationBatch);
    const riskLevel = classifyRisk(
      command.entry,
      evidenceCards,
      existing,
      snapshot,
      options,
      portabilityAttestation,
    );

    const digest = digestOf({
      approvalScope: 'single-entry-content-and-risk-v1',
      operation: options.operation,
      entry: command.entry,
      evidenceCards,
      challengeReview: command.challengeReview,
      regressionCases,
      portabilityAttestation,
      riskLevel,
    });
    const prior = this.proposalStore.findByIdempotencyKey(command.idempotencyKey);
    if (prior !== undefined) {
      if (
        prior.kind !== 'single-entry' ||
        mutationInputDigest(
          prior.entry,
          prior.evidenceCards,
          prior.challengeReview,
          prior.regressionCases,
          prior.portabilityAttestation,
        ) !==
        inputDigest
      ) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'The idempotency key was already used with different content.',
          false,
          'Use a new idempotency key for a different mutation.',
        );
      }
      if (prior.baseHead === expectedHead) {
        return this.approvalResult(prior, inlineMaintenance);
      }
      // The operation content is identical, but the optimistic-concurrency
      // base advanced. Replace the ephemeral proposal so callers can reuse the
      // same operation idempotency key without reusing stale repository state.
      this.proposalStore.delete(prior.id);
    }

    if (this.requiresApproval(options, riskLevel)) {
      const proposal = {
        kind: 'single-entry',
        id: randomUUID(),
        digest,
        baseHead: expectedHead,
        entry: command.entry,
        evidenceCards,
        regressionCases,
        ...(command.challengeReview === undefined
          ? {}
          : { challengeReview: command.challengeReview }),
        operationId: randomUUID(),
        idempotencyKey: command.idempotencyKey,
        riskLevel,
        operation: options.operation,
        containedSourceCode: command.sourceContext.containedSourceCode,
        ...(portabilityAttestation === undefined ? {} : { portabilityAttestation }),
        expiresAt: new Date(this.clock.now().getTime() + this.config.proposalTtlMs).toISOString(),
      } as const;
      this.proposalStore.put(proposal);
      return this.approvalResult(proposal, inlineMaintenance);
    }

    const result = await this.repository.commitUpsert(
      expectedHead,
      command.entry,
      {
        operationId: randomUUID(),
        idempotencyKey: command.idempotencyKey,
        riskLevel,
      },
      evidenceCards,
      command.challengeReview,
      regressionCases,
    );
    const response: Record<string, unknown> = {
      status: 'committed',
      head: result.head,
      changed_entry_ids: result.changedEntryIds,
      changed_evidence_ids: result.changedEvidenceIds,
      changed_review_ids: result.changedReviewIds,
      changed_regression_case_ids: result.changedRegressionCaseIds ?? [],
      duplicate: result.duplicate,
      portability_reviewed: portabilityAttestation !== undefined,
      inline_maintenance: inlineMaintenance,
    };
    this.#mutationOutcomes.set(command.idempotencyKey, { inputDigest, result: response });
    await this.refreshIndex();
    return response;
  }

  private approvalResult(
    proposal: Proposal,
    inlineMaintenance?: InlineMaintenanceReport,
  ): Record<string, unknown> {
    if (proposal.kind === 'structural-batch') {
      return {
        status: 'approval_required',
        proposal_id: proposal.id,
        proposal_digest: proposal.digest,
        proposal_digest_scope: 'structural-plan-and-content-v1',
        base_head: proposal.baseHead,
        expires_at: proposal.expiresAt,
        risk_level: proposal.riskLevel,
        safe_diff: {
          operation: 'structural-batch',
          structural_change: proposal.structuralChange.kind,
          entry_ids: proposal.entries.map((entry) => entry.frontmatter.id),
          evidence_ids: proposal.evidenceCards.map((card) => card.frontmatter.id),
          review_ids: proposal.challengeReviews.map((review) => review.frontmatter.id),
          regression_case_ids: proposal.regressionCases.map((testCase) => testCase.id),
          source_comparison_required_on_apply: proposal.containedSourceCode,
        },
        ...(inlineMaintenance === undefined ? {} : { inline_maintenance: inlineMaintenance }),
      };
    }
    return {
      status: 'approval_required',
      proposal_id: proposal.id,
      proposal_digest: proposal.digest,
      proposal_digest_scope: 'single-entry-content-and-risk-v1',
      base_head: proposal.baseHead,
      expires_at: proposal.expiresAt,
      risk_level: proposal.riskLevel,
      safe_diff: {
        operation: 'upsert',
        mutation_operation: proposal.operation,
        entry_id: proposal.entry.frontmatter.id,
        evidence_ids: proposal.entry.frontmatter.evidence_ids,
        review_id: proposal.challengeReview?.frontmatter.id ?? null,
        regression_case_ids: proposal.regressionCases.map((testCase) => testCase.id),
        title: proposal.entry.frontmatter.title,
        status: proposal.entry.frontmatter.status,
        portability_review:
          proposal.portabilityAttestation === undefined
            ? null
            : {
                private_context_influenced:
                  proposal.portabilityAttestation.privateContextInfluenced,
                independent_of_source_context:
                  proposal.portabilityAttestation.independentOfSourceContext,
                organization_specific_facts_removed:
                  proposal.portabilityAttestation.organizationSpecificFactsRemoved,
                justification: proposal.portabilityAttestation.justification,
              },
        source_comparison_required_on_apply: proposal.containedSourceCode,
      },
      ...(inlineMaintenance === undefined ? {} : { inline_maintenance: inlineMaintenance }),
    };
  }

  private requiresApproval(options: MutationOptions, riskLevel: RiskLevel): boolean {
    if (options.forceApproval || riskLevel === 'high' || riskLevel === 'destructive') {
      return true;
    }
    if (this.config.approvalMode === 'always') return true;
    if (this.config.approvalMode === 'on_risk') return riskLevel === 'medium';
    return false;
  }

  private async assertPortability(
    entry: KnowledgeEntry,
    attestation: PortabilityAttestation,
    sourceContext: SourceContext,
  ): Promise<void> {
    const findings: { readonly category: string; readonly path: string }[] = [];
    const justification = attestation.justification.trim();
    if (
      justification.length < 40 ||
      justification.length > 1_000 ||
      justification.includes('{{') ||
      justification.includes('}}')
    ) {
      findings.push({
        category: 'portability-justification-incomplete',
        path: 'portability_attestation.justification',
      });
    }
    const generalized = entry.frontmatter.derivation === 'generalized-private-context';
    if (generalized !== attestation.privateContextInfluenced) {
      findings.push({
        category: 'derivation-portability-mismatch',
        path: 'entry.frontmatter.derivation',
      });
    }
    if (findings.length > 0) {
      throw new AppError(
        'INCOMPLETE_ENTRY',
        'The portability attestation does not satisfy the capture contract.',
        false,
        'Explain why the claim is independent of its source context and use generalized-private-context exactly when private context materially influenced it.',
        findings,
      );
    }
    await this.assertSafe(
      { artifactType: 'portability-attestation', attestation },
      sourceContext,
    );
  }

  private async assertSafe(
    artifact: ScannableArtifact,
    sourceContext: SourceContext,
  ): Promise<void> {
    let findings;
    try {
      findings = await this.privacyScanner.scan(artifact, sourceContext);
    } catch {
      throw new AppError(
        'PRIVACY_REJECTED',
        'The privacy scanner failed closed.',
        true,
        'Retry after the local scanner is healthy.',
        [{ category: 'scanner-failure' }],
      );
    }
    if (findings.length === 0) return;
    const sourceComparisonMissing = findings.some(
      (finding) => finding.code === 'source-comparison-required',
    );
    throw new AppError(
      sourceComparisonMissing ? 'SOURCE_COMPARISON_REQUIRED' : 'PRIVACY_REJECTED',
      sourceComparisonMissing
        ? 'A private source-code comparison is required before this example can be stored.'
        : 'The candidate contains blocked sensitive material.',
      false,
      sourceComparisonMissing
        ? 'Provide ephemeral comparison fragments or remove the code example.'
        : 'Rewrite the candidate without the flagged category.',
      findings.map((finding) => ({
        category: finding.category,
        ...(finding.path === undefined ? {} : { path: finding.path }),
      })),
    );
  }

  private async runInlineMaintenance(
    snapshot?: RepositorySnapshot,
  ): Promise<InlineMaintenanceReport> {
    if (snapshot !== undefined) this.rememberInlineMaintenanceSnapshot(snapshot);
    let metadata = this.#inlineMaintenanceSnapshot;
    if (metadata === undefined) {
      const current = await this.safeSnapshot();
      metadata = this.#inlineMaintenanceSnapshot;
      // `safeSnapshot` always remembers its validated metadata. This fallback is
      // defensive for custom repository implementations returning no entries.
      metadata ??= { head: current.head, entries: [] };
    }

    const budgetMs = normalizeMaintenanceBudget(this.config.maintenanceBudgetMs);
    const startedAt = performance.now();
    const scan = scanMaintenance(
      {
        head: metadata.head,
        entries: metadata.entries,
        evidence: [],
        reviews: [],
      },
      {
        checks: MAINTENANCE_CHECKS,
        asOf: this.clock.now(),
        maximumCandidates: 20,
        shouldStop: () => performance.now() - startedAt >= budgetMs,
      },
    );
    const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
    const index = this.searchIndex.state();
    const indexFresh = index.fresh && index.head === metadata.head;
    return {
      status: scan.budgetExhausted
        ? 'partial'
        : scan.candidates.length > 0 || !indexFresh
          ? 'attention'
          : 'healthy',
      source: 'validated-frontmatter',
      repository_head: metadata.head,
      index_head: index.head,
      index_fresh: indexFresh,
      checks_run: scan.checksRun,
      scanned_entries: scan.scannedEntries,
      candidate_count: scan.candidates.length,
      candidates: scan.candidates.map((candidate) => ({
        entry_id: candidate.entryId,
        reasons: candidate.reasons,
        related_entry_ids: candidate.relatedEntryIds,
      })),
      budget_ms: budgetMs,
      elapsed_ms: elapsedMs,
      budget_exhausted: scan.budgetExhausted,
      candidate_limit_reached: scan.candidateLimitReached,
    };
  }

  private rememberInlineMaintenanceSnapshot(snapshot: RepositorySnapshot): void {
    this.#inlineMaintenanceSnapshot = {
      head: snapshot.head,
      // Inline maintenance never needs bodies, evidence, or private comparison
      // material. Keep only validated frontmatter in this ephemeral cache.
      entries: snapshot.entries.map((entry) => ({
        frontmatter: entry.frontmatter,
        markdownBody: '',
      })),
    };
  }

  private async refreshIndex(): Promise<void> {
    const index = this.searchIndex.state();
    const incrementalRepository = this.repository as Partial<IncrementalKnowledgeRepository>;
    const incrementalIndex = this.searchIndex as Partial<IncrementalSearchIndex>;
    if (
      index.fresh &&
      index.head !== 'uninitialized' &&
      typeof incrementalRepository.currentHead === 'function'
    ) {
      const currentHead = await incrementalRepository.currentHead();
      if (currentHead === index.head) {
        if (this.#inlineMaintenanceSnapshot?.head !== index.head) {
          await this.safeSnapshot();
        }
        return;
      }
    }
    if (
      typeof incrementalRepository.snapshotForIndex === 'function' &&
      index.head !== 'uninitialized'
    ) {
      const indexed = await incrementalRepository.snapshotForIndex(index.head);
      await this.assertSnapshotSafe(indexed.snapshot);
      this.rememberInlineMaintenanceSnapshot(indexed.snapshot);
      if (index.head === indexed.snapshot.head && index.documents === indexed.snapshot.entries.length) {
        return;
      }
      if (
        !indexed.requiresFullSync &&
        index.documents === indexed.snapshot.entries.length &&
        typeof incrementalIndex.syncIncremental === 'function'
      ) {
        await incrementalIndex.syncIncremental(
          indexed.snapshot.head,
          indexed.snapshot.entries,
          indexed.changedPaths,
          indexed.changes,
        );
        return;
      }
      await this.searchIndex.sync(indexed.snapshot.head, indexed.snapshot.entries);
      return;
    }
    const snapshot = await this.safeSnapshot();
    if (index.head !== snapshot.head || index.documents !== snapshot.entries.length) {
      await this.searchIndex.sync(snapshot.head, snapshot.entries);
    }
  }

  private async safeSnapshot(): Promise<RepositorySnapshot> {
    const snapshot = await this.repository.snapshot();
    await this.assertSnapshotSafe(snapshot);
    this.rememberInlineMaintenanceSnapshot(snapshot);
    return snapshot;
  }

  private async assertSnapshotSafe(snapshot: RepositorySnapshot): Promise<void> {
    if (this.#validatedRepositoryHead === snapshot.head) return;
    this.admissionValidator.validateSnapshot(snapshot);
    this.evidenceValidator.validateSnapshot(snapshot);
    this.challengeReviewValidator.validateSnapshot(snapshot);
    validateRetrievalRegressionCases(
      snapshot,
      snapshot.regressionCases ?? [],
      snapshot.entries.map((entry) => entry.frontmatter.id),
    );
    for (const entry of snapshot.entries) {
      await this.assertSafe(entry, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      });
    }
    for (const card of snapshot.evidence) {
      await this.assertSafe(card, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      });
    }
    for (const review of snapshot.reviews) {
      await this.assertSafe(review, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      });
    }
    for (const testCase of snapshot.regressionCases ?? []) {
      await this.assertSafe(testCase, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      });
    }
    this.#validatedRepositoryHead = snapshot.head;
  }
}

function structuralImpactResponse(plan: StructuralImpactPlan): Record<string, unknown> {
  return {
    kind: plan.kind,
    target_knowledge_type: plan.targetKnowledgeType,
    source_entry_ids: plan.sourceEntryIds,
    target_entry_ids: plan.targetEntryIds,
    existing_target_entry_ids: plan.existingTargetEntryIds,
    new_target_entry_ids: plan.newTargetEntryIds,
    affected_entry_ids: plan.affectedEntryIds,
    incoming_relation_entry_ids: plan.incomingRelationEntryIds,
    incoming_relation_count: plan.incomingRelationCount,
    outgoing_relation_count: plan.outgoingRelationCount,
    evidence_ids_to_preserve: plan.evidenceIdsToPreserve,
    open_review_ids: plan.openReviewIds,
    blockers: plan.blockers.map((blocker) => ({
      code: blocker.code,
      ids: blocker.ids,
    })),
    required_actions: plan.requiredActions.map((action) => ({
      action: action.action,
      ids: action.ids,
    })),
    default_search_visibility_changes: plan.defaultSearchVisibilityChanges,
    atomic_commit_required: plan.atomicCommitRequired,
    ready_for_proposal: plan.readyForProposal,
  };
}

function repairImpactResponse(plan: RepairImpactPlan): Record<string, unknown> {
  const artifactChanges = (changes: RepairImpactPlan['targetChanges']): Record<string, unknown> => ({
    entries: changes.entries,
    evidence: changes.evidence,
    reviews: changes.reviews,
    regression_cases: changes.regressionCases,
  });
  return {
    target_commit: plan.targetHead,
    parent_commit: plan.parentHead,
    current_head: plan.currentHead,
    requested_strategy: plan.requestedStrategy,
    recommended_strategy: plan.recommendedStrategy,
    selected_strategy: plan.selectedStrategy,
    target_is_ancestor: plan.targetIsAncestor,
    history_scan_truncated: plan.historyScanTruncated,
    history_commits_inspected: plan.historyCommitsInspected,
    target_changes: artifactChanges(plan.targetChanges),
    later_modified_artifact_ids: plan.laterModifiedArtifactIds,
    later_introduced_dependency_ids: plan.laterIntroducedDependencyIds,
    dependent_entry_ids: plan.dependentEntryIds,
    dependent_review_ids: plan.dependentReviewIds,
    dependent_regression_case_ids: plan.dependentRegressionCaseIds,
    affected_entry_ids: plan.affectedEntryIds,
    blockers: plan.blockers,
    revert_blockers: plan.revertBlockers,
    required_actions: plan.requiredActions,
    history_rewrite: plan.historyRewrite,
    force_push: plan.forcePush,
    atomic_commit_required: plan.atomicCommitRequired,
    ready_for_proposal: plan.readyForProposal,
  };
}

function normalizeMaintenanceBudget(value: number): number {
  if (!Number.isFinite(value)) return 200;
  return Math.min(Math.max(Math.round(value), 10), 5_000);
}

function roundedMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function inlineMaintenanceWarnings(report: InlineMaintenanceReport): readonly string[] {
  const warnings: string[] = [];
  if (!report.index_fresh) {
    warnings.push(
      'The derived search index is not at the validated repository HEAD; results may be incomplete until the index refreshes.',
    );
  }
  if (report.budget_exhausted) {
    warnings.push(
      `Inline maintenance stopped at its ${String(report.budget_ms)}ms budget; rerun maintain_knowledge for a complete scan.`,
    );
  } else if (report.candidate_count > 0) {
    warnings.push(
      `Inline maintenance found ${String(report.candidate_count)} metadata candidate(s); inspect their IDs with maintain_knowledge or get_knowledge.`,
    );
  }
  return warnings;
}

function digestOf(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function withinSearchBudget(
  hits: readonly SearchHit[],
  relations: readonly RelationSearchHit[],
  budget: number,
): { readonly hits: readonly SearchHit[]; readonly relations: readonly RelationSearchHit[] } {
  if (relations.length === 0) return { hits: withinTokenBudget(hits, budget), relations: [] };
  const relationReserve = Math.min(
    Math.floor(budget / 2),
    Math.max(32, Math.floor(budget * 0.3)),
  );
  const selectedHits = withinTokenBudget(hits, budget - relationReserve);
  const used = selectedHits.reduce((total, hit) => total + estimatedHitTokens(hit), 0);
  return {
    hits: selectedHits,
    relations: withinTokenBudget(relations, Math.max(0, budget - used)),
  };
}

function withinTokenBudget<T extends SearchHit>(hits: readonly T[], budget: number): readonly T[] {
  const selected: T[] = [];
  let used = 0;
  for (const hit of hits) {
    const fixed = estimateTokens(hit.title) + 12;
    const estimated = estimatedHitTokens(hit);
    if (used + estimated <= budget) {
      selected.push(hit);
      used += estimated;
      continue;
    }
    const remaining = budget - used - fixed;
    if (selected.length === 0 && remaining > 0) {
      const truncated: T = {
        ...hit,
        snippet: hit.snippet.slice(0, remaining * 4),
        whyRetrieved: [...hit.whyRetrieved, 'budget:snippet-truncated'],
      };
      selected.push(truncated);
    }
    break;
  }
  return selected;
}

function estimatedHitTokens(hit: SearchHit): number {
  return estimateTokens(hit.title) + estimateTokens(hit.snippet) + 12;
}

function estimateTokens(value: string): number {
  const compact = value.trim();
  if (compact.length === 0) return 0;
  return Math.max(1, Math.ceil(compact.length / 4));
}

function toSearchResponseHit(hit: SearchHit): Record<string, unknown> {
  return {
    entry_id: hit.entryId,
    title: hit.title,
    knowledge_type: hit.knowledgeType,
    snippet: hit.snippet,
    score: hit.score,
    status: hit.status,
    confidence: hit.confidence,
    volatility: hit.volatility,
    verified_at: hit.verifiedAt,
    stale: hit.stale,
    stale_reason: hit.staleReason,
    version_compatible: hit.versionCompatible,
    version_reason: hit.versionReason,
    why_retrieved: hit.whyRetrieved,
  };
}

function toRelationResponseHit(hit: RelationSearchHit): Record<string, unknown> {
  return {
    ...toSearchResponseHit(hit),
    seed_entry_id: hit.seedEntryId,
    relation_type: hit.relationType,
    direction: hit.direction,
    lane: hit.lane,
  };
}

function mutationInputDigest(
  entry: KnowledgeEntry,
  evidenceCards: readonly EvidenceCard[],
  challengeReview: ChallengeReview | undefined,
  regressionCases: readonly RetrievalRegressionCase[] = [],
  portabilityAttestation?: PortabilityAttestation,
): string {
  return digestOf({
    entry,
    evidenceCards,
    challengeReview,
    regressionCases,
    portabilityAttestation,
  });
}

function structuralInputDigest(
  change: StructuralChange,
  planDigest: string,
  batch: RepositoryMutationBatch,
): string {
  return digestOf({ change, planDigest, batch });
}

function applyBatchToSnapshot(
  snapshot: RepositorySnapshot,
  batch: RepositoryMutationBatch,
): RepositorySnapshot {
  const submittedCaseIds = new Set((batch.regressionCases ?? []).map((testCase) => testCase.id));
  return {
    head: snapshot.head,
    entries: replaceArtifacts(snapshot.entries, batch.entries),
    evidence: replaceArtifacts(snapshot.evidence, batch.evidenceCards),
    reviews: replaceArtifacts(snapshot.reviews, batch.challengeReviews),
    regressionCases: [
      ...(snapshot.regressionCases ?? []).filter((testCase) => !submittedCaseIds.has(testCase.id)),
      ...(batch.regressionCases ?? []),
    ],
  };
}

function replaceArtifacts<T extends { readonly frontmatter: { readonly id: string } }>(
  existing: readonly T[],
  submitted: readonly T[],
): readonly T[] {
  const submittedIds = new Set(submitted.map((artifact) => artifact.frontmatter.id));
  return [
    ...existing.filter((artifact) => !submittedIds.has(artifact.frontmatter.id)),
    ...submitted,
  ];
}

function headConflictForProposal(): AppError {
  return new AppError(
    'HEAD_CONFLICT',
    'The requested base head is not the current repository head.',
    true,
    'Rebuild the candidate from the latest repository state.',
  );
}

function idempotencyConflict(): AppError {
  return new AppError(
    'IDEMPOTENCY_CONFLICT',
    'The idempotency key was already used with different content.',
    false,
    'Use a new idempotency key for a different mutation.',
  );
}

function classifyRisk(
  entry: KnowledgeEntry,
  evidenceCards: readonly EvidenceCard[],
  existing: KnowledgeEntry | undefined,
  snapshot: RepositorySnapshot,
  options: MutationOptions,
  portabilityAttestation?: PortabilityAttestation,
): RiskLevel {
  if (
    options.forceApproval ||
    portabilityAttestation?.privateContextInfluenced === true ||
    entry.frontmatter.derivation === 'generalized-private-context'
  ) {
    return 'high';
  }
  const existingEvidence = new Map(
    snapshot.evidence.map((card) => [card.frontmatter.id, card] as const),
  );
  if (
    evidenceCards.some((card) => {
      const current = existingEvidence.get(card.frontmatter.id);
      return current !== undefined && JSON.stringify(current) !== JSON.stringify(card);
    })
  ) {
    return 'high';
  }
  if (existing === undefined) {
    return entry.frontmatter.status === 'provisional' ||
      entry.frontmatter.confidence === 'low' ||
      entry.frontmatter.volatility === 'high'
      ? 'medium'
      : 'low';
  }
  if (
    existing.markdownBody !== entry.markdownBody ||
    existing.frontmatter.title !== entry.frontmatter.title ||
    existing.frontmatter.knowledge_type !== entry.frontmatter.knowledge_type ||
    ['disputed', 'deprecated', 'superseded'].includes(entry.frontmatter.status)
  ) {
    return 'high';
  }
  return 'medium';
}
