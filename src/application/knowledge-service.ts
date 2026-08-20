import { createHash, randomUUID } from 'node:crypto';

import type { AppConfig } from '../adapters/config/config.js';
import { AppError } from '../domain/errors.js';
import type {
  KnowledgeEntry,
  KnowledgeStatus,
  RiskLevel,
  SourceContext,
} from '../domain/types.js';
import type { Clock } from '../ports/clock.js';
import type { KnowledgeRepository } from '../ports/knowledge-repository.js';
import type { PrivacyScanner } from '../ports/privacy-scanner.js';
import type { ProposalStore } from '../ports/proposal-store.js';
import type { SearchIndex } from '../ports/search-index.js';

const REQUIRED_HEADINGS = [
  'Summary',
  'Problem',
  'Definition',
  'How it works',
  'Technical significance',
  'When to use it',
  'When not to use it',
  'Trade-offs and alternatives',
  'Independent example',
  'Failure modes and misconceptions',
  'Verification and evidence',
  'Related knowledge',
  'Revision notes',
] as const;

const DEFAULT_STATUSES: readonly KnowledgeStatus[] = [
  'verified',
  'provisional',
  'disputed',
];

export interface CaptureCommand {
  readonly entry: KnowledgeEntry;
  readonly sourceContext: SourceContext;
  readonly idempotencyKey: string;
  readonly expectedHead?: string | null;
}

export interface ApplyProposalCommand {
  readonly proposalId: string;
  readonly proposalDigest: string;
  readonly idempotencyKey: string;
  readonly expectedHead: string;
}

export interface ChallengeCommand {
  readonly targetEntryId: string;
  readonly revisedEntry?: KnowledgeEntry | null;
  readonly sourceContext: SourceContext;
  readonly idempotencyKey: string;
  readonly expectedHead?: string | null;
}

interface MutationOptions {
  readonly riskLevel: RiskLevel;
  readonly forceApproval: boolean;
}

export class KnowledgeService {
  #initialization: Promise<void> | undefined;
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

  public constructor(
    private readonly repository: KnowledgeRepository,
    private readonly searchIndex: SearchIndex,
    private readonly privacyScanner: PrivacyScanner,
    private readonly proposalStore: ProposalStore,
    private readonly clock: Clock,
    private readonly config: AppConfig,
  ) {}

  public initialize(): Promise<void> {
    this.#initialization ??= this.refreshIndex();
    return this.#initialization;
  }

  public async search(input: {
    readonly query: string;
    readonly limit?: number;
    readonly statuses?: readonly KnowledgeStatus[];
  }): Promise<Record<string, unknown>> {
    await this.initialize();
    const hits = await this.searchIndex.search({
      query: input.query,
      limit: input.limit ?? 8,
      statuses: input.statuses ?? DEFAULT_STATUSES,
    });
    return {
      hits: hits.map((hit) => ({
        entry_id: hit.entryId,
        title: hit.title,
        snippet: hit.snippet,
        score: hit.score,
        status: hit.status,
        confidence: hit.confidence,
        volatility: hit.volatility,
        verified_at: hit.verifiedAt,
        why_retrieved: hit.whyRetrieved,
      })),
      result_count: hits.length,
      meaning_of_empty: hits.length === 0 ? 'No related repository result; not evidence of absence.' : null,
    };
  }

  public async get(entryId: string): Promise<Record<string, unknown>> {
    await this.initialize();
    const entry = await this.repository.get(entryId);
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
    };
  }

  public async capture(command: CaptureCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    const existing = await this.repository.get(command.entry.frontmatter.id);
    return this.prepareOrCommit(command, {
      riskLevel: existing === undefined ? 'low' : 'medium',
      forceApproval: false,
    });
  }

  public async challenge(command: ChallengeCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    const target = await this.repository.get(command.targetEntryId);
    if (target === undefined) {
      throw new AppError(
        'KNOWLEDGE_NOT_FOUND',
        'The challenged knowledge entry does not exist.',
        false,
        'Search the repository and retry with an existing entry ID.',
      );
    }
    if (command.revisedEntry === undefined || command.revisedEntry === null) {
      return {
        status: 'needs_revision',
        target_entry_id: command.targetEntryId,
        remediation: 'Provide a complete revised_entry; the MCP server does not invent factual resolutions.',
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
        sourceContext: command.sourceContext,
        idempotencyKey: command.idempotencyKey,
        ...(command.expectedHead === undefined ? {} : { expectedHead: command.expectedHead }),
      },
      { riskLevel: 'high', forceApproval: true },
    );
  }

  public async applyProposal(command: ApplyProposalCommand): Promise<Record<string, unknown>> {
    await this.initialize();
    const applied = this.#appliedProposals.get(command.proposalId);
    if (applied !== undefined) {
      if (
        applied.proposalDigest === command.proposalDigest &&
        applied.applyIdempotencyKey === command.idempotencyKey &&
        applied.expectedHead === command.expectedHead
      ) {
        return { ...applied.result, duplicate: true };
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
        'Regenerate the proposal from the latest repository state.',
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
        'Regenerate the proposal from the latest repository head.',
      );
    }

    const result = await this.repository.commitUpsert(command.expectedHead, proposal.entry, {
      operationId: proposal.operationId,
      idempotencyKey: command.idempotencyKey,
      riskLevel: proposal.riskLevel,
    });
    const response: Record<string, unknown> = {
      status: 'committed',
      head: result.head,
      changed_entry_ids: result.changedEntryIds,
      duplicate: result.duplicate,
    };
    this.#mutationOutcomes.set(proposal.idempotencyKey, {
      inputDigest: mutationInputDigest(proposal.entry),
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

  public async maintain(input: {
    readonly mode: 'scan' | 'propose';
    readonly budgetMs?: number;
    readonly transformationEntry?: KnowledgeEntry | null;
    readonly sourceContext?: SourceContext;
    readonly idempotencyKey?: string | null;
    readonly expectedHead?: string | null;
  }): Promise<Record<string, unknown>> {
    await this.initialize();
    if (input.mode === 'scan') {
      const snapshot = await this.repository.snapshot();
      const candidates = snapshot.entries
        .filter((entry) => entry.frontmatter.status === 'disputed' || entry.frontmatter.volatility === 'high')
        .slice(0, 20)
        .map((entry) => ({
          entry_id: entry.frontmatter.id,
          reasons: [
            ...(entry.frontmatter.status === 'disputed' ? ['disputed'] : []),
            ...(entry.frontmatter.volatility === 'high' ? ['high-volatility'] : []),
          ],
        }));
      return {
        status: 'completed',
        repository_head: snapshot.head,
        scanned_entries: snapshot.entries.length,
        candidates,
        budget_ms: Math.min(input.budgetMs ?? this.config.maintenanceBudgetMs, 5_000),
      };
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
        sourceContext: input.sourceContext ?? {
          containedSourceCode: false,
          privateComparisonFragments: [],
        },
        idempotencyKey: input.idempotencyKey,
        ...(input.expectedHead === undefined ? {} : { expectedHead: input.expectedHead }),
      },
      { riskLevel: 'high', forceApproval: true },
    );
  }

  public async repositoryStatus(): Promise<Record<string, unknown>> {
    const diagnostics = await this.repository.diagnostics();
    if (diagnostics.initialized === false) {
      return {
        server_version: '0.2.0',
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
    const snapshot = await this.repository.snapshot();
    const index = this.searchIndex.state();
    return {
      server_version: '0.2.0',
      repository: this.config.repositorySlug,
      repository_head: snapshot.head,
      repository_schema: 1,
      entries: snapshot.entries.length,
      index,
      approval_mode: this.config.approvalMode,
      storage_adapter: this.repository.adapterName,
      health: index.head === snapshot.head ? 'healthy' : 'degraded',
      migration: { state: 'ready', pending: [] },
      diagnostics,
    };
  }

  private async prepareOrCommit(
    command: CaptureCommand,
    options: MutationOptions,
  ): Promise<Record<string, unknown>> {
    this.assertComplete(command.entry);
    await this.assertSafe(command.entry, command.sourceContext);

    const inputDigest = mutationInputDigest(command.entry);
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
      return { ...completed.result, duplicate: true };
    }

    const snapshot = await this.repository.snapshot();
    const expectedHead = command.expectedHead ?? snapshot.head;
    const digest = digestOf({
      baseHead: expectedHead,
      entry: command.entry,
      riskLevel: options.riskLevel,
    });
    const prior = this.proposalStore.findByIdempotencyKey(command.idempotencyKey);
    if (prior !== undefined) {
      if (mutationInputDigest(prior.entry) !== inputDigest) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'The idempotency key was already used with different content.',
          false,
          'Use a new idempotency key for a different mutation.',
        );
      }
      return this.approvalResult(prior);
    }

    if (this.requiresApproval(options)) {
      const proposal = {
        id: randomUUID(),
        digest,
        baseHead: expectedHead,
        entry: command.entry,
        operationId: randomUUID(),
        idempotencyKey: command.idempotencyKey,
        riskLevel: options.riskLevel,
        expiresAt: new Date(this.clock.now().getTime() + this.config.proposalTtlMs).toISOString(),
      } as const;
      this.proposalStore.put(proposal);
      return this.approvalResult(proposal);
    }

    const result = await this.repository.commitUpsert(expectedHead, command.entry, {
      operationId: randomUUID(),
      idempotencyKey: command.idempotencyKey,
      riskLevel: options.riskLevel,
    });
    const response: Record<string, unknown> = {
      status: 'committed',
      head: result.head,
      changed_entry_ids: result.changedEntryIds,
      duplicate: result.duplicate,
    };
    this.#mutationOutcomes.set(command.idempotencyKey, { inputDigest, result: response });
    await this.refreshIndex();
    return response;
  }

  private approvalResult(proposal: {
    readonly id: string;
    readonly digest: string;
    readonly baseHead: string;
    readonly entry: KnowledgeEntry;
    readonly riskLevel: RiskLevel;
    readonly expiresAt: string;
  }): Record<string, unknown> {
    return {
      status: 'approval_required',
      proposal_id: proposal.id,
      proposal_digest: proposal.digest,
      base_head: proposal.baseHead,
      expires_at: proposal.expiresAt,
      risk_level: proposal.riskLevel,
      safe_diff: {
        operation: 'upsert',
        entry_id: proposal.entry.frontmatter.id,
        title: proposal.entry.frontmatter.title,
        status: proposal.entry.frontmatter.status,
      },
    };
  }

  private requiresApproval(options: MutationOptions): boolean {
    if (options.forceApproval || options.riskLevel === 'high' || options.riskLevel === 'destructive') {
      return true;
    }
    if (this.config.approvalMode === 'always') return true;
    if (this.config.approvalMode === 'on_risk') return options.riskLevel === 'medium';
    return false;
  }

  private assertComplete(entry: KnowledgeEntry): void {
    const sections = parseSections(entry.markdownBody);
    const missing = REQUIRED_HEADINGS.filter((heading) => !sections.has(heading));
    const thin = REQUIRED_HEADINGS.filter((heading) => {
      const content = sections.get(heading);
      return content !== undefined && content.length < 20;
    });
    if (entry.frontmatter.evidence_ids.length === 0 || missing.length > 0 || thin.length > 0) {
      const categories = [
        ...(entry.frontmatter.evidence_ids.length === 0 ? [{ category: 'evidence-required' }] : []),
        ...missing.map((heading) => ({ category: 'missing-section', path: heading })),
        ...thin.map((heading) => ({ category: 'insufficient-section-content', path: heading })),
      ];
      throw new AppError(
        'INCOMPLETE_ENTRY',
        'The candidate is not a complete knowledge entry.',
        false,
        'Add evidence and every required explanatory section before capture.',
        categories,
      );
    }
  }

  private async assertSafe(entry: KnowledgeEntry, sourceContext: SourceContext): Promise<void> {
    const findings = await this.privacyScanner.scan(entry, sourceContext);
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

  private async refreshIndex(): Promise<void> {
    const snapshot = await this.repository.snapshot();
    await this.searchIndex.sync(snapshot.head, snapshot.entries);
  }
}

function digestOf(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function mutationInputDigest(entry: KnowledgeEntry): string {
  return digestOf(entry);
}

function parseSections(markdown: string): ReadonlyMap<string, string> {
  const matches = [...markdown.matchAll(/^## ([^\n]+)\s*$/gmu)];
  const sections = new Map<string, string>();
  for (const [index, match] of matches.entries()) {
    const heading = match[1]?.trim();
    if (heading === undefined) continue;
    const contentStart = match.index + match[0].length;
    const contentEnd = matches[index + 1]?.index ?? markdown.length;
    sections.set(heading, markdown.slice(contentStart, contentEnd).trim());
  }
  return sections;
}
