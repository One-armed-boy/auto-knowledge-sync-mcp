import { describe, expect, it } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { InMemoryKnowledgeRepository } from '../src/adapters/memory/in-memory-knowledge-repository.js';
import { InMemoryProposalStore } from '../src/adapters/memory/in-memory-proposal-store.js';
import { InMemorySearchIndex } from '../src/adapters/memory/in-memory-search-index.js';
import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import { KnowledgeService } from '../src/application/knowledge-service.js';
import type { Clock } from '../src/ports/clock.js';
import { COMPLETE_BODY, ENTRY_ID, validEntry } from './fixtures.js';

class FixedClock implements Clock {
  public constructor(private current = new Date('2026-08-20T12:00:00.000Z')) {}

  public now(): Date {
    return new Date(this.current);
  }

  public advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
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
  it('completes the proposal, approval, commit, and search vertical slice', async () => {
    const service = await application();
    const proposal = await service.capture({
      entry: validEntry(),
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
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-operation-1',
      }),
    ).resolves.toMatchObject({ status: 'committed', head: 'memory-head-1', duplicate: true });

    const search = await service.search({ query: 'optimistic concurrency' });
    expect(search).toMatchObject({ result_count: 1 });
    expect(JSON.stringify(search.hits)).toContain(ENTRY_ID);
    expect(JSON.stringify(search.hits)).toContain('Optimistic');
  });

  it('rejects sensitive output without echoing the matched value', async () => {
    const service = await application();
    const secret = 'github_pat_abcdefghijklmnopqrstuvwxyz0123456789';
    const entry = { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n${secret}` };

    await expect(
      service.capture({
        entry,
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-secret-1',
      }),
    ).rejects.toMatchObject({ code: 'PRIVACY_REJECTED' });

    try {
      await service.capture({
        entry,
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-secret-2',
      });
    } catch (error: unknown) {
      expect(JSON.stringify(error)).not.toContain(secret);
    }
  });

  it('requires ephemeral comparison material when private context and output both contain code', async () => {
    const service = await application();
    const entry = { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n\`\`\`ts\nconst revision = 7;\n\`\`\`` };

    await expect(
      service.capture({
        entry,
        sourceContext: { containedSourceCode: true, privateComparisonFragments: [] },
        idempotencyKey: 'capture-code-1',
      }),
    ).rejects.toMatchObject({ code: 'SOURCE_COMPARISON_REQUIRED' });
  });

  it('hard-blocks incomplete entries before approval', async () => {
    const service = await application();
    const entry = { ...validEntry(), markdownBody: '## Summary\nOnly a keyword.' };
    await expect(
      service.capture({
        entry,
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'capture-incomplete-1',
      }),
    ).rejects.toMatchObject({ code: 'INCOMPLETE_ENTRY' });
  });

  it('supports no-approval low-risk capture while preserving idempotency', async () => {
    const service = await application('never');
    const command = {
      entry: validEntry(),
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

  it('always requires approval for challenge revisions, even in never mode', async () => {
    const service = await application('never');
    await service.capture({
      entry: validEntry(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'capture-before-challenge',
    });
    const revised = validEntry({
      updated_at: '2026-08-20T12:00:00.000Z',
      status: 'disputed',
      confidence: 'medium',
    });
    await expect(
      service.challenge({
        targetEntryId: ENTRY_ID,
        revisedEntry: revised,
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'challenge-1',
      }),
    ).resolves.toMatchObject({ status: 'approval_required', risk_level: 'high' });
  });

  it('rejects expired proposals and stale repository heads', async () => {
    const clock = new FixedClock();
    const service = await application('always', clock);
    const proposal = await service.capture({
      entry: validEntry(),
      sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
      idempotencyKey: 'expiring-proposal',
    });
    clock.advance(31 * 60 * 1_000);
    await expect(
      service.applyProposal({
        proposalId: String(proposal.proposal_id),
        proposalDigest: String(proposal.proposal_digest),
        idempotencyKey: 'apply-expired-proposal',
        expectedHead: 'memory-head-0',
      }),
    ).rejects.toMatchObject({ code: 'PROPOSAL_EXPIRED' });

    const freshService = await application();
    const freshProposal = await freshService.capture({
      entry: validEntry(),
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
});
