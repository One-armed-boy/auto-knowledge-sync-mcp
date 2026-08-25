import { describe, expect, it } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { InMemoryKnowledgeRepository } from '../src/adapters/memory/in-memory-knowledge-repository.js';
import { InMemoryProposalStore } from '../src/adapters/memory/in-memory-proposal-store.js';
import { InMemorySearchIndex } from '../src/adapters/memory/in-memory-search-index.js';
import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import { KnowledgeService } from '../src/application/knowledge-service.js';
import { AppError } from '../src/domain/errors.js';
import type {
  KnowledgeEntry,
  RepositoryMutationBatch,
  RepositorySnapshot,
  SearchHit,
  SearchQuery,
  SecurityFinding,
} from '../src/domain/types.js';
import type { Clock } from '../src/ports/clock.js';
import type { PrivacyScanner } from '../src/ports/privacy-scanner.js';
import type { SearchIndex, SearchIndexState } from '../src/ports/search-index.js';
import {
  COMPLETE_BODY,
  ENTRY_ID,
  REVIEW_ID,
  validChallengeReview,
  validEntry,
  validEvidence,
  validPortabilityAttestation,
  validRegressionCase,
  withRunnableIndependentExample,
} from './fixtures.js';

class FixedClock implements Clock {
  public constructor(private current = new Date('2026-08-20T12:00:00.000Z')) {}

  public now(): Date {
    return new Date(this.current);
  }

  public advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

class RejectOnFinalScan implements PrivacyScanner {
  #calls = 0;

  public scan(): Promise<readonly SecurityFinding[]> {
    this.#calls += 1;
    return Promise.resolve(
      this.#calls <= 3 ? [] : [{ code: 'blocked-pattern', category: 'final-scan-canary' }],
    );
  }
}

class FailingScanner implements PrivacyScanner {
  public scan(): Promise<readonly SecurityFinding[]> {
    return Promise.reject(new Error('scanner crashed near private-canary-value'));
  }
}

class AlreadyFreshSearchIndex implements SearchIndex {
  public syncCalls = 0;

  public sync(head: string, entries: readonly KnowledgeEntry[]): Promise<void> {
    void head;
    void entries;
    this.syncCalls += 1;
    return Promise.resolve();
  }

  public search(query: SearchQuery): Promise<readonly SearchHit[]> {
    void query;
    return Promise.resolve([]);
  }

  public state(): SearchIndexState {
    return { head: 'memory-head-0', documents: 0, fresh: true };
  }
}

class CountingRepository extends InMemoryKnowledgeRepository {
  public snapshotCalls = 0;

  public override snapshot(): Promise<RepositorySnapshot> {
    this.snapshotCalls += 1;
    return super.snapshot();
  }
}

class DelayedSnapshotRepository extends InMemoryKnowledgeRepository {
  public override async snapshot(): Promise<RepositorySnapshot> {
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    return super.snapshot();
  }
}

class RejectingPreflightRepository extends InMemoryKnowledgeRepository {
  public override preflightBatch(
    expectedHead: string,
    batch: RepositoryMutationBatch,
  ): Promise<void> {
    void expectedHead;
    void batch;
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'Two canonical artifacts resolve to the same managed repository path.',
      false,
      'Use collision-safe artifact paths.',
      [{ category: 'managed-path-collision', path: 'evidence/example.md' }],
    );
  }
}

async function application(
  approvalMode: 'always' | 'on_risk' | 'never' = 'always',
  clock = new FixedClock(),
) {
  const config = { ...createDefaultConfig('owner/knowledge'), approvalMode } as const;
  const service = new KnowledgeService(
    new InMemoryKnowledgeRepository(),
    new InMemorySearchIndex(),
    new BasicPrivacyScanner(),
    new InMemoryProposalStore(clock),
    clock,
    config,
  );
  await service.initialize();
  return service;
}

describe('KnowledgeService', () => {
  it('retains legacy unknown version constraints and explains the compatibility limit', async () => {
    const repository = new InMemoryKnowledgeRepository();
    const legacy = validEntry({
      version_scope: [{ system: 'MySQL', constraint: '8.0 and later' }],
    });
    await repository.commitUpsert(
      'memory-head-0',
      legacy,
      {
        operationId: 'seed-legacy-version-constraint',
        idempotencyKey: 'seed-legacy-version-constraint',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );

    const result = await service.search({
      query: 'optimistic concurrency',
      versionContext: [{ system: 'MySQL', version: '8.4.0' }],
    });

    expect(result.hits).toEqual([
      expect.objectContaining({
        entry_id: legacy.frontmatter.id,
        version_compatible: null,
        version_reason: 'version:unknown-constraint:mysql',
      }),
    ]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('legacy constraints that cannot be interpreted are retained'),
        expect.stringContaining('normalize the constraint'),
      ]),
    );
  });

  it('plans a history-safe revert without moving the repository ref', async () => {
    const repository = new InMemoryKnowledgeRepository();
    const first = await repository.commitUpsert(
      'memory-head-0',
      validEntry(),
      {
        operationId: 'repair-seed',
        idempotencyKey: 'repair-seed',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    const target = await repository.commitUpsert(
      first.head,
      validEntry({
        confidence: 'medium',
        updated_at: '2026-08-20T12:00:00.000Z',
      }),
      {
        operationId: 'repair-target',
        idempotencyKey: 'repair-target',
        riskLevel: 'medium',
      },
    );
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );

    const result = await service.maintain({
      mode: 'repair-plan',
      repair: { targetHead: target.head, strategy: 'auto' },
    });

    expect(result).toMatchObject({
      status: 'completed',
      repository_head: target.head,
      repair_plan: {
        target_commit: target.head,
        parent_commit: first.head,
        current_head: target.head,
        recommended_strategy: 'revert',
        selected_strategy: 'revert',
        history_rewrite: false,
        force_push: false,
        atomic_commit_required: true,
        ready_for_proposal: true,
      },
    });
    expect(String(result.plan_digest)).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect((await repository.snapshot()).head).toBe(target.head);
    expect(JSON.stringify(result)).not.toContain(COMPLETE_BODY);
  });

  it('applies a planned multi-entry merge as one atomic repository revision', async () => {
    const sourceTwoId = '018f1e50-7a2b-7c3d-8e4f-2123456789ab';
    const targetId = '018f1e50-7a2b-7c3d-8e4f-4123456789ab';
    const repository = new InMemoryKnowledgeRepository();
    const first = await repository.commitUpsert(
      'memory-head-0',
      validEntry(),
      {
        operationId: 'seed-source-one',
        idempotencyKey: 'seed-source-one',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    await repository.commitUpsert(
      first.head,
      validEntry({ id: sourceTwoId }),
      {
        operationId: 'seed-source-two',
        idempotencyKey: 'seed-source-two',
        riskLevel: 'low',
      },
    );
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    const change = {
      kind: 'merge',
      sourceEntryIds: [ENTRY_ID, sourceTwoId],
      targetEntryIds: [targetId],
      targetKnowledgeType: null,
    } as const;
    const plan = await service.maintain({ mode: 'plan', structuralChange: change });
    const proposal = await service.maintain({
      mode: 'propose',
      structuralChange: change,
      planDigest: String(plan.plan_digest),
      structuralEntries: [
        validEntry({
          status: 'superseded',
          updated_at: '2026-08-20T12:00:00.000Z',
          superseded_by: [targetId],
        }),
        validEntry({
          id: sourceTwoId,
          status: 'superseded',
          updated_at: '2026-08-20T12:00:00.000Z',
          superseded_by: [targetId],
        }),
        validEntry({
          id: targetId,
          created_at: '2026-08-20T12:00:00.000Z',
          updated_at: '2026-08-20T12:00:00.000Z',
          verified_at: '2026-08-20T12:00:00.000Z',
          supersedes: [ENTRY_ID, sourceTwoId],
        }),
      ],
      structuralEvidenceCards: [],
      structuralChallengeReviews: [],
      structuralRegressionCases: [
        validRegressionCase({
          target_entry_ids: [targetId],
          expected_entry_ids: [targetId],
        }),
      ],
      idempotencyKey: 'merge-structural-proposal',
      expectedHead: String(plan.repository_head),
    });

    expect(proposal).toMatchObject({
      status: 'approval_required',
      risk_level: 'high',
      safe_diff: { operation: 'structural-batch' },
    });
    expect((await repository.snapshot()).head).toBe('memory-head-2');

    const committed = await service.applyProposal({
      proposalId: String(proposal.proposal_id),
      proposalDigest: String(proposal.proposal_digest),
      idempotencyKey: 'apply-merge-structural-proposal',
      expectedHead: String(proposal.base_head),
    });
    expect(committed).toMatchObject({
      status: 'committed',
      head: 'memory-head-3',
      changed_entry_ids: [ENTRY_ID, sourceTwoId, targetId],
    });
    const snapshot = await repository.snapshot();
    expect(snapshot.entries).toHaveLength(3);
    expect(
      snapshot.entries.filter((entry) => entry.frontmatter.status === 'superseded'),
    ).toHaveLength(2);
  });

  it('applies the privacy hard gate before storing a structural proposal', async () => {
    const repository = new InMemoryKnowledgeRepository();
    await repository.commitUpsert(
      'memory-head-0',
      validEntry(),
      {
        operationId: 'seed-private-structural-test',
        idempotencyKey: 'seed-private-structural-test',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner({ exactTokens: ['structural-private-canary'] }),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    const change = {
      kind: 'reclassify',
      sourceEntryIds: [ENTRY_ID],
      targetEntryIds: [],
      targetKnowledgeType: 'pattern',
    } as const;
    const plan = await service.maintain({ mode: 'plan', structuralChange: change });
    await expect(
      service.maintain({
        mode: 'propose',
        structuralChange: change,
        planDigest: String(plan.plan_digest),
        structuralEntries: [
          {
            ...validEntry({
              knowledge_type: 'pattern',
              updated_at: '2026-08-20T12:00:00.000Z',
            }),
            markdownBody: `${COMPLETE_BODY}\nstructural-private-canary`,
          },
        ],
        idempotencyKey: 'private-structural-proposal',
        structuralRegressionCases: [
          validRegressionCase({
            target_entry_ids: [ENTRY_ID],
            expected_entry_ids: [ENTRY_ID],
          }),
        ],
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
    expect((await repository.snapshot()).head).toBe('memory-head-1');
  });

  it('stores a capture regression case in the same commit as its entry', async () => {
    const repository = new InMemoryKnowledgeRepository();
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    await service.initialize();
    const proposal = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      regressionCases: [validRegressionCase()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-with-regression-case',
    });
    const committed = await service.applyProposal({
      proposalId: String(proposal.proposal_id),
      proposalDigest: String(proposal.proposal_digest),
      idempotencyKey: 'apply-capture-with-regression-case',
      expectedHead: String(proposal.base_head),
    });

    expect(committed).toMatchObject({
      status: 'committed',
      changed_regression_case_ids: [validRegressionCase().id],
    });
    expect((await repository.snapshot()).regressionCases).toEqual([validRegressionCase()]);
  });

  it('reuses an index that already represents the current repository head', async () => {
    const clock = new FixedClock();
    const index = new AlreadyFreshSearchIndex();
    const service = new KnowledgeService(
      new InMemoryKnowledgeRepository(),
      index,
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );

    await service.initialize();

    expect(index.syncCalls).toBe(0);
  });

  it('runs inline maintenance from ephemeral validated frontmatter without rereading the SSOT', async () => {
    const repository = new CountingRepository();
    await repository.commitUpsert(
      'memory-head-0',
      validEntry({ tags: [] }),
      {
        operationId: 'inline-maintenance-seed',
        idempotencyKey: 'inline-maintenance-seed',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );

    await service.initialize();
    const snapshotsAfterInitialize = repository.snapshotCalls;
    const first = await service.search({ query: 'optimistic concurrency' });
    const second = await service.search({ query: 'optimistic concurrency' });

    expect(repository.snapshotCalls).toBe(snapshotsAfterInitialize);
    expect(first.inline_maintenance).toMatchObject({
      status: 'attention',
      source: 'validated-frontmatter',
      repository_head: 'memory-head-1',
      index_fresh: true,
      scanned_entries: 1,
      candidate_count: 1,
      candidates: [
        {
          entry_id: ENTRY_ID,
          reasons: ['taxonomy:missing-tags'],
          related_entry_ids: [],
        },
      ],
      budget_ms: 200,
      budget_exhausted: false,
    });
    expect(second.inline_maintenance).toMatchObject({
      repository_head: 'memory-head-1',
      candidate_count: 1,
    });
    expect(JSON.stringify(first.inline_maintenance)).not.toContain(COMPLETE_BODY);
  });

  it('starts an explicit maintenance scan budget after the remote snapshot is available', async () => {
    const repository = new DelayedSnapshotRepository();
    await repository.commitUpsert(
      'memory-head-0',
      validEntry({ tags: [] }),
      {
        operationId: 'delayed-maintenance-seed',
        idempotencyKey: 'delayed-maintenance-seed',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );

    const result = await service.maintain({ mode: 'scan', budgetMs: 10 });

    expect(result).toMatchObject({
      status: 'completed',
      scanned_entries: 1,
      budget_exhausted: false,
    });
    expect(Number(result.snapshot_elapsed_ms)).toBeGreaterThanOrEqual(20);
    expect(Number(result.scan_elapsed_ms)).toBeGreaterThanOrEqual(0);
  });

  it('completes the proposal, approval, commit, and search vertical slice', async () => {
    const service = await application();
    const proposal = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-operation-1',
    });

    expect(proposal).toMatchObject({ status: 'approval_required', base_head: 'memory-head-0' });
    const proposalId = String(proposal.proposal_id);
    const proposalDigest = String(proposal.proposal_digest);
    const commit = await service.applyProposal({
      proposalId,
      proposalDigest,
      idempotencyKey: 'apply-operation-1',
      expectedHead: 'memory-head-0',
    });
    expect(commit).toMatchObject({ status: 'committed', head: 'memory-head-1' });

    await expect(
      service.applyProposal({
        proposalId,
        proposalDigest,
        idempotencyKey: 'apply-operation-1',
        expectedHead: 'memory-head-0',
      }),
    ).resolves.toMatchObject({ status: 'committed', head: 'memory-head-1', duplicate: true });
    await expect(
      service.capture({
        entry: validEntry(),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-operation-1',
      }),
    ).resolves.toMatchObject({ status: 'committed', head: 'memory-head-1', duplicate: true });

    const search = await service.search({ query: 'optimistic concurrency' });
    expect(search).toMatchObject({ result_count: 1 });
    expect(JSON.stringify(search.hits)).toContain(ENTRY_ID);
    expect(JSON.stringify(search.hits)).toContain('Optimistic');
  });

  it('returns relation lanes separately and honors contradiction opt-out', async () => {
    const service = await application('never');
    const alternativeBase = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-4123456789ab',
      title: 'Pessimistic locking decision guide',
      knowledge_type: 'decision-guide',
    });
    const alternative = {
      ...alternativeBase,
      markdownBody: COMPLETE_BODY.replace(
        'Optimistic concurrency for repository writes',
        alternativeBase.frontmatter.title,
      ),
    };
    await service.capture({
      entry: alternative,
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-relation-target',
    });
    await service.capture({
      entry: validEntry({
        aliases: ['relation-seed-token'],
        relations: [{ type: 'alternative-to', target_id: alternative.frontmatter.id }],
      }),
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-relation-seed',
    });

    const result = await service.search({
      query: 'relation-seed-token',
      retrievalMode: 'auto',
      includeContradictions: false,
    });

    expect(result).toMatchObject({
      result_count: 1,
      relation_result_count: 1,
      retrieval_mode_effective: 'lexical+relation',
      relation_lanes: {
        contradictions: [],
        alternatives: [
          {
            entry_id: alternative.frontmatter.id,
            seed_entry_id: ENTRY_ID,
            relation_type: 'alternative-to',
            lane: 'alternatives',
          },
        ],
      },
    });
  });

  it('rejects sensitive output without echoing the matched value', async () => {
    const service = await application();
    const secret = 'github_pat_abcdefghijklmnopqrstuvwxyz0123456789';
    const entry = { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n${secret}` };

    await expect(
      service.capture({
        entry,
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-secret-1',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });

    try {
      await service.capture({
        entry,
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-secret-2',
      });
    } catch (error: unknown) {
      expect(JSON.stringify(error)).not.toContain(secret);
    }
  });

  it('rejects sensitive evidence without committing either artifact', async () => {
    const service = await application('never');
    const evidence = validEvidence();
    await expect(
      service.capture({
        entry: validEntry(),
        evidenceCards: [
          {
            ...evidence,
            markdownBody: `${evidence.markdownBody}\npassword = "synthetic-sensitive-value"`,
          },
        ],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'sensitive-evidence',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
    await expect(service.search({ query: 'optimistic concurrency' })).resolves.toMatchObject({
      result_count: 0,
    });
  });

  it.each(['always', 'on_risk', 'never'] as const)(
    'does not let %s approval mode bypass a privacy hard gate',
    async (approvalMode) => {
      const service = await application(approvalMode);
      const entry = {
        ...validEntry(),
        markdownBody: `${COMPLETE_BODY}\npassword = "synthetic-sensitive-value"`,
      };
      await expect(
        service.capture({
          entry,
          evidenceCards: [validEvidence()],
          portabilityAttestation: validPortabilityAttestation(),
          sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
          idempotencyKey: `hard-gate-${approvalMode}`,
        }),
      ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
    },
  );

  it('requires ephemeral comparison material when private context and output both contain code', async () => {
    const service = await application();
    const entry = { ...validEntry(), markdownBody: withRunnableIndependentExample() };

    await expect(
      service.capture({
        entry,
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: true, privateComparisonFragments: [] },
        idempotencyKey: 'capture-code-1',
      }),
    ).rejects.toMatchObject({ code: 'SOURCE_COMPARISON_REQUIRED' });
  });

  it('hard-blocks a renamed synthetic example that retains private code structure', async () => {
    const service = await application('never');
    const privateFragment = `class PrivateRecord {
  constructor(public version = 4, public payload = 'private') {}
  persist(required: number, replacement: string): boolean {
    if (required !== this.version) return false;
    this.payload = replacement;
    this.version += 1;
    return true;
  }
}
const record = new PrivateRecord();
console.log(record.persist(4, 'first'), record.persist(4, 'second'), record.version);`;
    await expect(
      service.capture({
        entry: { ...validEntry(), markdownBody: withRunnableIndependentExample() },
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: {
          containedSourceCode: true,
          privateComparisonFragments: [privateFragment],
        },
        idempotencyKey: 'capture-structural-clone',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
  });

  it('hard-blocks incomplete entries before approval', async () => {
    const service = await application();
    const entry = { ...validEntry(), markdownBody: '## Summary\nOnly a keyword.' };
    await expect(
      service.capture({
        entry,
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-incomplete-1',
      }),
    ).rejects.toMatchObject({ code: 'INCOMPLETE_ENTRY' });
  });

  it('hard-blocks inconsistent or sensitive portability attestations', async () => {
    const service = await application();
    const base = {
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
    } as const;

    await expect(
      service.capture({
        ...base,
        portabilityAttestation: validPortabilityAttestation({
          privateContextInfluenced: true,
        }),
        idempotencyKey: 'portability-mismatch',
      }),
    ).rejects.toMatchObject({ code: 'INCOMPLETE_ENTRY' });

    await expect(
      service.capture({
        ...base,
        portabilityAttestation: validPortabilityAttestation({
          justification:
            'This remains portable, but the original host was service.private.internal and must not leave the session.',
        }),
        idempotencyKey: 'portability-sensitive-justification',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
  });

  it('requires approval for generalized private-context captures even in never mode', async () => {
    const service = await application('never');
    await expect(
      service.capture({
        entry: validEntry({ derivation: 'generalized-private-context' }),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation({
          privateContextInfluenced: true,
          justification:
            'The final mechanism uses generic state transitions and a fresh synthetic reproduction, with every organization-specific fact removed.',
        }),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'generalized-private-context-risk',
      }),
    ).resolves.toMatchObject({
      status: 'approval_required',
      risk_level: 'high',
      safe_diff: {
        portability_review: { private_context_influenced: true },
      },
    });
  });

  it('hard-blocks cloud resource identifiers before private-context approval', async () => {
    const service = await application('never');
    await expect(
      service.capture({
        entry: {
          ...validEntry({ derivation: 'generalized-private-context' }),
          markdownBody: `${COMPLETE_BODY}\nThe observed host was orders.abc123def456.us-west-2.rds.amazonaws.com on i-0123456789abcdef0.`,
        },
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation({
          privateContextInfluenced: true,
          justification:
            'The final mechanism is intended to be portable after every organization-specific infrastructure fact is removed.',
        }),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'generalized-private-context-cloud-identifier',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
  });

  it('supports no-approval low-risk capture while preserving idempotency', async () => {
    const service = await application('never');
    const command = {
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-direct-1',
    } as const;
    await expect(service.capture(command)).resolves.toMatchObject({
      status: 'committed',
      duplicate: false,
    });
    await expect(service.capture(command)).resolves.toMatchObject({
      status: 'committed',
      duplicate: true,
    });
  });

  it('includes evidence content in mutation idempotency', async () => {
    const service = await application('never');
    const command = {
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'evidence-idempotency',
    } as const;
    await expect(service.capture(command)).resolves.toMatchObject({ status: 'committed' });

    const revisedEvidence = validEvidence({ updated_at: '2026-08-20T12:00:00.000Z' });
    await expect(
      service.capture({
        ...command,
        evidenceCards: [
          {
            ...revisedEvidence,
            markdownBody: revisedEvidence.markdownBody.replace(
              'Initial self-contained synthetic reproduction',
              'Revised self-contained synthetic reproduction',
            ),
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('classifies uncertain new knowledge as medium and semantic updates as high risk', async () => {
    const onRisk = await application('on_risk');
    await expect(
      onRisk.capture({
        entry: validEntry({ volatility: 'high' }),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'medium-risk-capture',
      }),
    ).resolves.toMatchObject({ status: 'approval_required', risk_level: 'medium' });

    const never = await application('never');
    await never.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'initial-low-risk-capture',
    });
    const revised = {
      ...validEntry({ updated_at: '2026-08-20T12:00:00.000Z' }),
      markdownBody: COMPLETE_BODY.replace(
        'Initial independently written explanation.',
        'Revised independently written explanation with materially different guidance.',
      ),
    };
    await expect(
      never.capture({
        entry: revised,
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'semantic-update-capture',
      }),
    ).resolves.toMatchObject({ status: 'approval_required', risk_level: 'high' });
  });

  it('re-runs hard gates immediately before an approved proposal is committed', async () => {
    const clock = new FixedClock();
    const repository = new InMemoryKnowledgeRepository();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new RejectOnFinalScan(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    const proposal = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'final-rescan-proposal',
    });
    await expect(
      service.applyProposal({
        proposalId: String(proposal.proposal_id),
        proposalDigest: String(proposal.proposal_digest),
        idempotencyKey: 'final-rescan-apply',
        expectedHead: 'memory-head-0',
      }),
    ).rejects.toMatchObject({
      code: 'PRIVACY_REJECTED',
      details: [{ category: 'final-scan-canary' }],
    });
    await expect(repository.snapshot()).resolves.toMatchObject({
      head: 'memory-head-0',
      entries: [],
    });
  });

  it('fails closed without exposing scanner exception contents', async () => {
    const clock = new FixedClock();
    const service = new KnowledgeService(
      new InMemoryKnowledgeRepository(),
      new InMemorySearchIndex(),
      new FailingScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    try {
      await service.capture({
        entry: validEntry(),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'scanner-failure',
      });
      expect.fail('capture should fail closed');
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'PRIVACY_REJECTED' });
      expect(JSON.stringify(error)).not.toContain('private-canary-value');
    }
  });

  it('rejects a manually corrupted repository snapshot before indexing it', async () => {
    const repository = new InMemoryKnowledgeRepository();
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    await service.initialize();
    await repository.commitUpsert(
      'memory-head-0',
      { ...validEntry(), markdownBody: '## Summary\nManually corrupted content.' },
      {
        operationId: 'manual-corruption',
        idempotencyKey: 'manual-corruption',
        riskLevel: 'high',
      },
    );
    await expect(service.get(ENTRY_ID)).rejects.toMatchObject({
      code: 'GITHUB_RESPONSE_INVALID',
    });
  });

  it('always requires approval for challenge revisions, even in never mode', async () => {
    const service = await application('never');
    await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-before-challenge',
    });
    const revised = validEntry({
      updated_at: '2026-08-20T12:00:00.000Z',
      status: 'disputed',
      confidence: 'medium',
    });
    const proposal = await service.challenge({
        targetEntryId: ENTRY_ID,
        revisedEntry: revised,
        review: validChallengeReview(),
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'challenge-1',
      });
    expect(proposal).toMatchObject({ status: 'approval_required', risk_level: 'high' });
    await expect(
      service.applyProposal({
        proposalId: String(proposal.proposal_id),
        proposalDigest: String(proposal.proposal_digest),
        idempotencyKey: 'apply-challenge-1',
        expectedHead: String(proposal.base_head),
      }),
    ).resolves.toMatchObject({
      status: 'committed',
      changed_review_ids: [REVIEW_ID],
    });
    expect(JSON.stringify(await service.get(ENTRY_ID))).toContain(REVIEW_ID);
  });

  it('resolves disputed knowledge by updating the same open review', async () => {
    const service = await application('never');
    await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-before-review-resolution',
    });

    const opened = await service.challenge({
      targetEntryId: ENTRY_ID,
      revisedEntry: validEntry({
        status: 'disputed',
        confidence: 'medium',
        updated_at: '2026-08-20T12:00:00.000Z',
      }),
      review: validChallengeReview(),
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'open-review',
    });
    await service.applyProposal({
      proposalId: String(opened.proposal_id),
      proposalDigest: String(opened.proposal_digest),
      idempotencyKey: 'apply-open-review',
      expectedHead: String(opened.base_head),
    });

    const resolvedReview = validChallengeReview({
      status: 'resolved',
      resolution: 'revise',
      updated_at: '2026-08-20T13:00:00.000Z',
    });
    const resolveCommand = {
      targetEntryId: ENTRY_ID,
      revisedEntry: validEntry({ updated_at: '2026-08-20T13:00:00.000Z' }),
      review: resolvedReview,
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'resolve-review',
    } as const;
    const resolved = await service.challenge(resolveCommand);
    await service.applyProposal({
      proposalId: String(resolved.proposal_id),
      proposalDigest: String(resolved.proposal_digest),
      idempotencyKey: 'apply-resolve-review',
      expectedHead: String(resolved.base_head),
    });
    await expect(service.challenge(resolveCommand)).resolves.toMatchObject({
      status: 'committed',
      duplicate: true,
    });

    const result = await service.get(ENTRY_ID);
    expect(JSON.stringify(result.entry)).toContain('"status":"verified"');
    expect(JSON.stringify(result.reviews)).toContain('"status":"resolved"');
    expect(JSON.stringify(result.reviews)).toContain(REVIEW_ID);
  });

  it('applies privacy hard gates to challenge reviews before proposal creation', async () => {
    const service = await application('never');
    await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-before-sensitive-review',
    });
    const review = validChallengeReview();
    await expect(
      service.challenge({
        targetEntryId: ENTRY_ID,
        revisedEntry: validEntry({
          status: 'disputed',
          confidence: 'medium',
          updated_at: '2026-08-20T12:00:00.000Z',
        }),
        review: {
          ...review,
          markdownBody: `${review.markdownBody}\npassword = "synthetic-sensitive-value"`,
        },
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'sensitive-review',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });
    const result = await service.get(ENTRY_ID);
    expect(JSON.stringify(result.entry)).toContain('"status":"verified"');
    expect(result.reviews).toEqual([]);
  });

  it('rejects expired proposals while preserving the approved content digest on regeneration', async () => {
    const clock = new FixedClock();
    const service = await application('always', clock);
    const proposal = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'expiring-proposal',
    });
    clock.advance(24 * 60 * 60 * 1_000 + 1);
    await expect(
      service.applyProposal({
        proposalId: String(proposal.proposal_id),
        proposalDigest: String(proposal.proposal_digest),
        idempotencyKey: 'apply-expired-proposal',
        expectedHead: 'memory-head-0',
      }),
    ).rejects.toMatchObject({ code: 'PROPOSAL_EXPIRED' });

    const regenerated = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'regenerated-expired-proposal',
    });
    expect(regenerated.proposal_digest).toBe(proposal.proposal_digest);
  });

  it('rejects a caller-supplied stale repository head', async () => {
    const freshService = await application();

    const freshProposal = await freshService.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'stale-head-proposal',
    });
    await expect(
      freshService.applyProposal({
        proposalId: String(freshProposal.proposal_id),
        proposalDigest: String(freshProposal.proposal_digest),
        idempotencyKey: 'apply-stale-head',
        expectedHead: 'memory-head-99',
      }),
    ).rejects.toMatchObject({ code: 'HEAD_CONFLICT' });
  });

  it('preserves approval across an unrelated repository commit while rebasing validation', async () => {
    const repository = new InMemoryKnowledgeRepository();
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    await service.initialize();
    const firstProposal = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'approval-across-unrelated-commit',
    });
    const unrelatedEvidenceId = '018f1e50-7a2b-7c3d-8e4f-6123456789ab';
    const unrelatedEntryBase = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-7123456789ab',
      title: 'Independent unrelated entry',
      evidence_ids: [unrelatedEvidenceId],
    });
    const unrelatedEntry: KnowledgeEntry = {
      ...unrelatedEntryBase,
      markdownBody: unrelatedEntryBase.markdownBody
        .replace('Optimistic concurrency for repository writes', 'Independent unrelated entry')
        .replaceAll(ENTRY_ID, unrelatedEntryBase.frontmatter.id)
        .replaceAll('018f1e50-7a2b-7c3d-8e4f-1123456789ab', unrelatedEvidenceId),
    };
    const unrelatedWriter = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge', 'never'),
    );
    await unrelatedWriter.initialize();
    await unrelatedWriter.capture({
      entry: unrelatedEntry,
      evidenceCards: [validEvidence({ id: unrelatedEvidenceId })],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'unrelated-operation',
    });

    const rebasedProposal = await service.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'approval-across-unrelated-commit',
      expectedHead: 'memory-head-1',
    });

    expect(rebasedProposal).toMatchObject({
      base_head: 'memory-head-1',
      proposal_digest: firstProposal.proposal_digest,
      proposal_digest_scope: 'single-entry-content-and-risk-v1',
    });
    expect(rebasedProposal.proposal_id).not.toBe(firstProposal.proposal_id);
    await expect(
      service.applyProposal({
        proposalId: String(rebasedProposal.proposal_id),
        proposalDigest: String(firstProposal.proposal_digest),
        idempotencyKey: 'apply-rebased-approved-content',
        expectedHead: 'memory-head-1',
      }),
    ).resolves.toMatchObject({ status: 'committed', head: 'memory-head-2' });
  });

  it('runs managed-path preflight before returning an approval proposal', async () => {
    const repository = new RejectingPreflightRepository();
    const clock = new FixedClock();
    const service = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(clock),
      clock,
      createDefaultConfig('owner/knowledge'),
    );
    await service.initialize();

    await expect(
      service.capture({
        entry: validEntry(),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'preflight-before-proposal',
      }),
    ).rejects.toMatchObject({
      code: 'INCOMPLETE_ENTRY',
      details: [{ category: 'managed-path-collision' }],
    });
  });
});
