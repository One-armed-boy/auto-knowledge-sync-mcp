import { describe, expect, it } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { GitHubKnowledgeRepository } from '../src/adapters/github/github-knowledge-repository.js';
import { GitHubRestClient, GITHUB_API_VERSION } from '../src/adapters/github/github-rest-client.js';
import {
  parseChallengeReview,
  parseEvidenceCard,
  parseKnowledgeEntry,
  serializeChallengeReview,
  serializeEvidenceCard,
  serializeKnowledgeEntry,
} from '../src/adapters/github/repository-codec.js';
import { InMemoryProposalStore } from '../src/adapters/memory/in-memory-proposal-store.js';
import { InMemorySearchIndex } from '../src/adapters/memory/in-memory-search-index.js';
import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import { KnowledgeService } from '../src/application/knowledge-service.js';
import type { Clock } from '../src/ports/clock.js';
import { FakeGitHub } from './fake-github.js';
import {
  COMPLETE_BODY,
  ENTRY_ID,
  REVIEW_ID,
  validChallengeReview,
  validEntry,
  validEvidence,
  validPortabilityAttestation,
  validRegressionCase,
} from './fixtures.js';

class TestClock implements Clock {
  public now(): Date {
    return new Date('2026-08-20T12:00:00.000Z');
  }
}

function repository(fake: FakeGitHub): GitHubKnowledgeRepository {
  return new GitHubKnowledgeRepository(
    new GitHubRestClient(
      'owner/knowledge',
      () => Promise.resolve('github_pat_test_secret_1234567890'),
      fake.fetch,
    ),
    undefined,
    new TestClock(),
  );
}

function service(repo: GitHubKnowledgeRepository): KnowledgeService {
  const clock = new TestClock();
  return new KnowledgeService(
    repo,
    new InMemorySearchIndex(),
    new BasicPrivacyScanner(),
    new InMemoryProposalStore(clock),
    clock,
    createDefaultConfig('owner/knowledge'),
  );
}

describe('GitHub SSOT repository', () => {
  it('reads historical snapshots and verifies bounded commit ancestry for repair planning', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    const bootstrapped = await repo.bootstrap();
    const first = await repo.commitUpsert(
      bootstrapped.head,
      validEntry(),
      {
        operationId: 'history-first',
        idempotencyKey: 'history-first',
        riskLevel: 'low',
      },
      [validEvidence()],
    );
    const second = await repo.commitUpsert(
      first.head,
      validEntry({
        confidence: 'medium',
        updated_at: '2026-08-20T12:00:00.000Z',
      }),
      {
        operationId: 'history-second',
        idempotencyKey: 'history-second',
        riskLevel: 'medium',
      },
    );

    await expect(repo.snapshotAt(first.head)).resolves.toMatchObject({
      head: first.head,
      entries: [{ frontmatter: { confidence: 'high' } }],
    });
    await expect(repo.parentHeads(second.head)).resolves.toEqual([first.head]);
    await expect(repo.ancestry(first.head, second.head, 20)).resolves.toMatchObject({
      isAncestor: true,
      truncated: false,
    });
    await expect(repo.ancestry(first.head, second.head, 1)).resolves.toMatchObject({
      isAncestor: false,
      truncated: true,
    });

    const refBeforePlan = fake.ref;
    const commitsBeforePlan = fake.commits.size;
    await expect(
      service(repo).maintain({
        mode: 'repair-plan',
        repair: { targetHead: second.head, strategy: 'auto' },
      }),
    ).resolves.toMatchObject({
      repair_plan: {
        recommended_strategy: 'revert',
        history_rewrite: false,
        force_push: false,
      },
    });
    expect(fake.ref).toBe(refBeforePlan);
    expect(fake.commits.size).toBe(commitsBeforePlan);
  });

  it('writes every artifact in a structural batch plus INDEX.md with one Git commit', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    const bootstrapped = await repo.bootstrap();
    const commitsBefore = fake.commits.size;
    const result = await repo.commitBatch(
      bootstrapped.head,
      {
        entries: [
          validEntry(),
          validEntry({ id: '118f1e50-7a2b-7c3d-8e4f-2123456789ab' }),
          validEntry({ id: '218f1e50-7a2b-7c3d-8e4f-4123456789ab' }),
        ],
        evidenceCards: [validEvidence()],
        challengeReviews: [],
        regressionCases: [validRegressionCase()],
      },
      {
        operationId: 'github-structural-batch',
        idempotencyKey: 'github-structural-batch',
        riskLevel: 'high',
      },
    );

    expect(fake.commits.size).toBe(commitsBefore + 1);
    expect(result.changedEntryIds).toHaveLength(3);
    expect([...fake.files().keys()].filter((path) => path.startsWith('knowledge/'))).toHaveLength(3);
    expect(fake.files().has(`evals/regression-cases/${validRegressionCase().id}.json`)).toBe(true);
    expect((await repo.snapshot()).regressionCases).toHaveLength(1);
    expect(fake.files().get('INDEX.md')?.match(/^- \[/gmu)).toHaveLength(3);
  });

  it('bootstraps an empty private repository atomically and resumes idempotently', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    const result = await repo.bootstrap();
    expect(result).toMatchObject({ status: 'initialized', branch: 'main' });
    const files = fake.files();
    expect(files.has('.knowledge-repo/bootstrap.lock')).toBe(false);
    expect(files.has('.knowledge-repo/manifest.yaml')).toBe(true);
    expect(files.has('.knowledge-repo/migrations.jsonl')).toBe(true);
    expect(files.has('INDEX.md')).toBe(true);
    await expect(repo.bootstrap()).resolves.toMatchObject({
      status: 'already_initialized',
      head: result.head,
    });
  });

  it('persists capture/apply to GitHub and rebuilds search from only the remote SSOT', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const firstService = service(repo);
    const proposal = await firstService.capture({
      entry: validEntry(),
      evidenceCards: [validEvidence()],
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'github-capture-operation',
    });
    await firstService.applyProposal({
      proposalId: String(proposal.proposal_id),
      proposalDigest: String(proposal.proposal_digest),
      idempotencyKey: 'github-apply-operation',
      expectedHead: String(proposal.base_head),
    });

    const challenge = await firstService.challenge({
      targetEntryId: ENTRY_ID,
      revisedEntry: validEntry({
        status: 'disputed',
        confidence: 'medium',
        updated_at: '2026-08-20T12:00:00.000Z',
      }),
      review: validChallengeReview(),
      portabilityAttestation: validPortabilityAttestation(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'github-challenge-operation',
    });
    await firstService.applyProposal({
      proposalId: String(challenge.proposal_id),
      proposalDigest: String(challenge.proposal_digest),
      idempotencyKey: 'github-apply-challenge',
      expectedHead: String(challenge.base_head),
    });

    expect([...fake.files().keys()].some((path) => path.startsWith('knowledge/mechanisms/'))).toBe(true);
    expect(
      [...fake.files().keys()].some((path) => path.startsWith('evidence/reproducible-experiments/')),
    ).toBe(true);
    expect(
      [...fake.files().keys()].some((path) => path.startsWith('reviews/challenges/2026/')),
    ).toBe(true);
    expect(fake.files().get('INDEX.md')).toContain('Optimistic concurrency');

    const rebuiltService = service(repository(fake));
    const search = await rebuiltService.search({ query: 'optimistic concurrency' });
    expect(search).toMatchObject({ result_count: 1 });
    expect(JSON.stringify(search)).toContain(ENTRY_ID);
    const rebuilt = await rebuiltService.get(ENTRY_ID);
    expect(JSON.stringify(rebuilt)).toContain(REVIEW_ID);
  });

  it('derives a knowledge-only changed-path delta between GitHub heads', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const baseHead = (await repo.snapshot()).head;
    const committed = await repo.commitUpsert(
      baseHead,
      validEntry(),
      {
        operationId: 'delta-operation-1',
        idempotencyKey: 'delta-idempotency-1',
        riskLevel: 'low',
      },
    );

    const added = await repo.snapshotForIndex(baseHead);
    expect(added).toMatchObject({
      snapshot: { head: committed.head },
      requiresFullSync: false,
      changedPaths: ['INDEX.md', expect.stringMatching(/^knowledge\/.+\.md$/u)],
    });
    expect(added.changes).toHaveLength(1);
    expect(added.changes[0]).toMatchObject({ entryId: ENTRY_ID, entry: { frontmatter: validEntry().frontmatter } });

    const revised = validEntry({ title: 'Optimistic concurrency revised' });
    const revisedCommit = await repo.commitUpsert(
      committed.head,
      revised,
      {
        operationId: 'delta-operation-2',
        idempotencyKey: 'delta-idempotency-2',
        riskLevel: 'low',
      },
    );
    const changed = await repo.snapshotForIndex(committed.head);
    expect(changed.snapshot.head).toBe(revisedCommit.head);
    expect(changed.requiresFullSync).toBe(false);
    expect(changed.changes).toHaveLength(2);
    expect(changed.changes[0]).toEqual({ entryId: ENTRY_ID, entry: null });
    expect(changed.changes[1]).toMatchObject({
      entryId: ENTRY_ID,
      entry: { frontmatter: revised.frontmatter },
    });
  });

  it('requires full index validation when an evidence artifact changes with a knowledge entry', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const baseHead = (await repo.snapshot()).head;
    const committed = await repo.commitUpsert(
      baseHead,
      validEntry(),
      {
        operationId: 'delta-evidence-operation',
        idempotencyKey: 'delta-evidence-idempotency',
        riskLevel: 'low',
      },
      [validEvidence()],
    );

    const delta = await repo.snapshotForIndex(baseHead);

    expect(delta.snapshot.head).toBe(committed.head);
    expect(delta.requiresFullSync).toBe(true);
    expect(delta.changedPaths.some((path) => path.startsWith('evidence/'))).toBe(true);
    expect(delta.changes).toEqual([]);
  });

  it('allows one of 100 competing writers without a lost update', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const head = (await repo.snapshot()).head;
    const writes = await Promise.allSettled(
      Array.from({ length: 100 }, async (_, index) =>
        repo.commitUpsert(
          head,
          validEntry({
            status: 'disputed',
            confidence: 'medium',
            updated_at: '2026-08-20T12:00:00.000Z',
          }),
          {
            operationId: `operation-${String(index)}`,
            idempotencyKey: `idempotency-${String(index)}`,
            riskLevel: 'low',
          },
          [validEvidence()],
          validChallengeReview(),
        ),
      ),
    );
    expect(writes.filter((write) => write.status === 'fulfilled')).toHaveLength(1);
    expect(writes.filter((write) => write.status === 'rejected')).toHaveLength(99);
    expect((await repo.snapshot()).entries).toHaveLength(1);
  });

  it('never changes visible HEAD when blob, tree, or commit creation fails', async () => {
    for (const fault of ['blob', 'tree', 'commit'] as const) {
      const fake = new FakeGitHub();
      const repo = repository(fake);
      await repo.bootstrap();
      const head = (await repo.snapshot()).head;
      fake.failAt = fault;
      await expect(
        repo.commitUpsert(
          head,
          validEntry({
            status: 'disputed',
            confidence: 'medium',
            updated_at: '2026-08-20T12:00:00.000Z',
          }),
          {
            operationId: `fault-${fault}`,
            idempotencyKey: `fault-key-${fault}`,
            riskLevel: 'low',
          },
          [validEvidence()],
          validChallengeReview(),
        ),
      ).rejects.toMatchObject({ code: 'GITHUB_API_ERROR' });
      expect(fake.ref).toBe(head);
      await expect(repo.snapshot()).resolves.toMatchObject({
        entries: [],
        evidence: [],
        reviews: [],
      });
    }
  });

  it('recovers an ambiguous successful ref update without duplicating the commit', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const head = (await repo.snapshot()).head;
    fake.failAt = 'ref-after-update';
    await expect(
      repo.commitUpsert(
        head,
        validEntry(),
        {
          operationId: 'ambiguous-operation',
          idempotencyKey: 'ambiguous-idempotency',
          riskLevel: 'low',
        },
        [validEvidence()],
      ),
    ).resolves.toMatchObject({ changedEntryIds: [ENTRY_ID] });
    await expect(repo.snapshot()).resolves.toMatchObject({
      entries: [expect.any(Object)],
      evidence: [expect.any(Object)],
    });
  });

  it('round-trips canonical YAML frontmatter and uses required GitHub headers', async () => {
    const entry = validEntry();
    expect(parseKnowledgeEntry(serializeKnowledgeEntry(entry), 'entry.md')).toEqual({
      ...entry,
      markdownBody: entry.markdownBody.trim(),
    });
    const evidence = validEvidence();
    expect(parseEvidenceCard(serializeEvidenceCard(evidence), 'evidence.md')).toEqual({
      ...evidence,
      markdownBody: evidence.markdownBody.trim(),
    });
    const review = validChallengeReview();
    expect(parseChallengeReview(serializeChallengeReview(review), 'review.md')).toEqual({
      ...review,
      markdownBody: review.markdownBody.trim(),
    });

    const fake = new FakeGitHub();
    await repository(fake).bootstrap();
    expect(fake.requests.every((request) => request.authorized)).toBe(true);
    expect(fake.requests.every((request) => request.apiVersion === GITHUB_API_VERSION)).toBe(true);
    expect(GITHUB_API_VERSION).toBe('2026-03-10');
    expect(JSON.stringify(fake.requests)).not.toContain('github_pat_test_secret_1234567890');
  });

  it('fails closed when a canonical remote review is malformed', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const head = (await repo.snapshot()).head;
    const review = validChallengeReview();
    await repo.commitUpsert(
      head,
      validEntry({
        status: 'disputed',
        confidence: 'medium',
        updated_at: '2026-08-20T12:00:00.000Z',
      }),
      {
        operationId: 'malformed-review',
        idempotencyKey: 'malformed-review',
        riskLevel: 'high',
      },
      [validEvidence()],
      { ...review, markdownBody: '# Incomplete review' },
    );

    await expect(service(repository(fake)).get(ENTRY_ID)).rejects.toMatchObject({
      code: 'GITHUB_RESPONSE_INVALID',
    });
  });

  it('reads a legacy schema v1 repository after image upgrade but blocks legacy writes', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const legacyEntry = {
      ...validEntry({ schema_version: 1 }),
      markdownBody: COMPLETE_BODY.replace(
        /## Independent example\n[\s\S]*?(?=\n## Failure modes and misconceptions)/u,
        '## Independent example\nA legacy standalone scenario demonstrates one accepted update and one explicit conflict.',
      ),
    };
    await repo.commitUpsert(
      (await repo.snapshot()).head,
      legacyEntry,
      {
        operationId: 'legacy-entry',
        idempotencyKey: 'legacy-entry',
        riskLevel: 'low',
      },
      [validEvidence()],
    );

    const upgradedService = service(repository(fake));
    await expect(
      upgradedService.search({ query: 'optimistic concurrency' }),
    ).resolves.toMatchObject({ result_count: 1 });
    await expect(
      upgradedService.capture({
        entry: legacyEntry,
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'legacy-write-attempt',
      }),
    ).rejects.toMatchObject({ code: 'INCOMPLETE_ENTRY' });
  });

  it('reports read-only permission and never attempts to bypass branch policy', async () => {
    const fake = new FakeGitHub();
    const repo = repository(fake);
    await repo.bootstrap();
    const head = (await repo.snapshot()).head;
    fake.pushPermission = false;
    await expect(
      repo.commitUpsert(
        head,
        validEntry(),
        {
          operationId: 'protected-operation',
          idempotencyKey: 'protected-idempotency',
          riskLevel: 'low',
        },
        [validEvidence()],
      ),
    ).rejects.toMatchObject({ code: 'BRANCH_PROTECTED' });
    expect(fake.ref).toBe(head);
  });
});
