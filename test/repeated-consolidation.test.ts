import { describe, expect, it } from 'vitest';

import { createDefaultConfig } from '../src/adapters/config/config.js';
import { InMemoryKnowledgeRepository } from '../src/adapters/memory/in-memory-knowledge-repository.js';
import { InMemoryProposalStore } from '../src/adapters/memory/in-memory-proposal-store.js';
import { InMemorySearchIndex } from '../src/adapters/memory/in-memory-search-index.js';
import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import { KnowledgeService } from '../src/application/knowledge-service.js';
import type { StructuralChange } from '../src/domain/structural-impact.js';
import type {
  KnowledgeEntry,
  KnowledgeFrontmatter,
  RepositoryMutationBatch,
  RepositorySnapshot,
  RetrievalRegressionCase,
} from '../src/domain/types.js';
import type { Clock } from '../src/ports/clock.js';
import { validEntry, validEvidence, validRegressionCase } from './fixtures.js';

const IDS = {
  sourceA: '018f1e50-7a2b-7c3d-8e4f-6123456789ab',
  sourceB: '018f1e50-7a2b-7c3d-8e4f-7123456789ab',
  legacy: '018f1e50-7a2b-7c3d-8e4f-8123456789ab',
  mergedOne: '018f1e50-7a2b-7c3d-8e4f-9123456789ab',
  splitA: '018f1e50-7a2b-7c3d-8e4f-a123456789ab',
  splitB: '018f1e50-7a2b-7c3d-8e4f-b123456789ab',
  mergedTwo: '018f1e50-7a2b-7c3d-8e4f-c123456789ab',
} as const;

const TIMES = {
  mergeOne: '2026-08-20T13:00:00.000Z',
  reclassify: '2026-08-20T14:00:00.000Z',
  deprecate: '2026-08-20T15:00:00.000Z',
  split: '2026-08-20T16:00:00.000Z',
  mergeTwo: '2026-08-20T17:00:00.000Z',
} as const;

class FixedClock implements Clock {
  public now(): Date {
    return new Date('2026-08-20T18:00:00.000Z');
  }
}

function entryWithTitle(
  id: string,
  title: string,
  overrides: Partial<KnowledgeFrontmatter> = {},
): KnowledgeEntry {
  const entry = validEntry({ id, title, ...overrides });
  return {
    ...entry,
    markdownBody: entry.markdownBody.replace(/^# [^\n]+/u, `# ${title}`),
  };
}

function updateEntry(
  entry: KnowledgeEntry,
  overrides: Partial<KnowledgeFrontmatter>,
): KnowledgeEntry {
  const frontmatter = { ...entry.frontmatter, ...overrides };
  return {
    frontmatter,
    markdownBody: entry.markdownBody.replace(/^# [^\n]+/u, `# ${frontmatter.title}`),
  };
}

function entryAt(snapshot: RepositorySnapshot, id: string): KnowledgeEntry {
  const entry = snapshot.entries.find((candidate) => candidate.frontmatter.id === id);
  if (entry === undefined) throw new Error(`test fixture entry missing: ${id}`);
  return entry;
}

function regressionCase(
  idSuffix: string,
  expectedEntryIds: readonly string[],
  forbiddenEntryIds: readonly string[],
  knowledgeTypes: RetrievalRegressionCase['knowledge_types'] = [],
): RetrievalRegressionCase {
  return validRegressionCase({
    id: `018f1e50-7a2b-7c3d-8e4f-${idSuffix}`,
    title: `Consolidation regression ${idSuffix}`,
    query: 'consolidated concurrency',
    target_entry_ids: expectedEntryIds,
    expected_entry_ids: expectedEntryIds,
    forbidden_entry_ids: forbiddenEntryIds,
    knowledge_types: knowledgeTypes,
  });
}

function structuralBatch(
  entries: readonly KnowledgeEntry[],
  testCase: RetrievalRegressionCase,
): RepositoryMutationBatch {
  return {
    entries,
    evidenceCards: [],
    challengeReviews: [],
    regressionCases: [testCase],
  };
}

async function applyStructuralChange(
  service: KnowledgeService,
  repository: InMemoryKnowledgeRepository,
  change: StructuralChange,
  batch: RepositoryMutationBatch,
  idempotencyKey: string,
): Promise<{ readonly snapshot: RepositorySnapshot; readonly testCase: RetrievalRegressionCase }> {
  const regressionCases = batch.regressionCases ?? [];
  const testCase = regressionCases[0];
  if (testCase === undefined) throw new Error('structural test fixture requires a regression case');
  const plan = await service.maintain({ mode: 'plan', structuralChange: change });
  expect(plan).toMatchObject({ status: 'completed' });
  expect((plan.impact_plan as { readonly ready_for_proposal: boolean }).ready_for_proposal).toBe(true);

  const proposal = await service.maintain({
    mode: 'propose',
    structuralChange: change,
    planDigest: String(plan.plan_digest),
    structuralEntries: batch.entries,
    structuralEvidenceCards: batch.evidenceCards,
    structuralChallengeReviews: batch.challengeReviews,
    structuralRegressionCases: regressionCases,
    idempotencyKey,
    expectedHead: String(plan.repository_head),
  });
  expect(proposal).toMatchObject({
    status: 'approval_required',
    risk_level: 'high',
    safe_diff: { operation: 'structural-batch' },
  });

  const committed = await service.applyProposal({
    proposalId: String(proposal.proposal_id),
    proposalDigest: String(proposal.proposal_digest),
    idempotencyKey: `${idempotencyKey}:apply`,
    expectedHead: String(proposal.base_head),
  });
  expect(committed).toMatchObject({
    status: 'committed',
    changed_entry_ids: batch.entries.map((entry) => entry.frontmatter.id),
    changed_regression_case_ids: [testCase.id],
  });

  const snapshot = await repository.snapshot();
  expect(snapshot.head).toBe(committed.head);
  return { snapshot, testCase };
}

async function expectRetrievalCase(
  service: KnowledgeService,
  testCase: RetrievalRegressionCase,
): Promise<void> {
  const result = await service.search({
    query: testCase.query,
    limit: 5,
    statuses: testCase.statuses,
    knowledgeTypes: testCase.knowledge_types,
    versionContext: testCase.version_context,
    includeDeprecated: testCase.include_deprecated,
    includeContradictions: testCase.include_contradictions,
    intent: testCase.intent,
  });
  const hits = (result.hits as readonly { readonly entry_id: string }[]).map((hit) => hit.entry_id);
  expect(hits).toEqual(expect.arrayContaining([...testCase.expected_entry_ids]));
  for (const forbiddenId of testCase.forbidden_entry_ids) expect(hits).not.toContain(forbiddenId);
}

describe('repeated consolidation regression suite', () => {
  it('keeps merge, reclassify, deprecate, split, and a second merge atomic and retrievable', async () => {
    const repository = new InMemoryKnowledgeRepository();
    const sourceASeed = entryWithTitle(IDS.sourceA, 'Optimistic write coordination');
    const sourceBSeed = entryWithTitle(IDS.sourceB, 'Conditional repository updates');
    const legacySeed = entryWithTitle(IDS.legacy, 'Legacy synchronization fallback');
    const seededEntries = [sourceASeed, sourceBSeed, legacySeed];
    await repository.commitBatch(
      'memory-head-0',
      {
        entries: seededEntries,
        evidenceCards: [validEvidence()],
        challengeReviews: [],
        regressionCases: [],
      },
      {
        operationId: 'repeated-consolidation-seed',
        idempotencyKey: 'repeated-consolidation-seed',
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
    await service.initialize();

    const mergedOne = entryWithTitle(IDS.mergedOne, 'Consolidated concurrency mechanism', {
      aliases: ['consolidated concurrency'],
      supersedes: [IDS.sourceA, IDS.sourceB],
      created_at: TIMES.mergeOne,
      updated_at: TIMES.mergeOne,
      verified_at: TIMES.mergeOne,
    });
    const mergeOneCase = regressionCase('d123456789ab', [IDS.mergedOne], [IDS.sourceA, IDS.sourceB]);
    const mergeOne = await applyStructuralChange(
      service,
      repository,
      {
        kind: 'merge',
        sourceEntryIds: [IDS.sourceA, IDS.sourceB],
        targetEntryIds: [IDS.mergedOne],
        targetKnowledgeType: null,
      },
      structuralBatch(
        [
          updateEntry(sourceASeed, {
            status: 'superseded',
            superseded_by: [IDS.mergedOne],
            updated_at: TIMES.mergeOne,
          }),
          updateEntry(sourceBSeed, {
            status: 'superseded',
            superseded_by: [IDS.mergedOne],
            updated_at: TIMES.mergeOne,
          }),
          mergedOne,
        ],
        mergeOneCase,
      ),
      'repeated-consolidation-merge-one',
    );
    expect(mergeOne.snapshot.head).toBe('memory-head-2');
    await expectRetrievalCase(service, mergeOne.testCase);

    const currentMergedOne = entryAt(mergeOne.snapshot, IDS.mergedOne);
    const currentSourceA = entryAt(mergeOne.snapshot, IDS.sourceA);
    const currentSourceB = entryAt(mergeOne.snapshot, IDS.sourceB);
    const reclassifyCase = regressionCase('d223456789ab', [IDS.mergedOne], [IDS.sourceA, IDS.sourceB], [
      'pattern',
    ]);
    const reclassified = await applyStructuralChange(
      service,
      repository,
      {
        kind: 'reclassify',
        sourceEntryIds: [IDS.mergedOne],
        targetEntryIds: [],
        targetKnowledgeType: 'pattern',
      },
      structuralBatch(
        [
          currentSourceA,
          currentSourceB,
          updateEntry(currentMergedOne, { knowledge_type: 'pattern', updated_at: TIMES.reclassify }),
        ],
        reclassifyCase,
      ),
      'repeated-consolidation-reclassify',
    );
    expect(reclassified.snapshot.head).toBe('memory-head-3');
    expect(reclassified.snapshot.entries.find((entry) => entry.frontmatter.id === IDS.mergedOne)?.frontmatter.knowledge_type).toBe(
      'pattern',
    );
    await expectRetrievalCase(service, reclassified.testCase);

    const currentLegacy = entryAt(reclassified.snapshot, IDS.legacy);
    const currentPattern = entryAt(reclassified.snapshot, IDS.mergedOne);
    const deprecateCase = regressionCase('d323456789ab', [IDS.mergedOne], [IDS.legacy], ['pattern']);
    const deprecated = await applyStructuralChange(
      service,
      repository,
      {
        kind: 'deprecate',
        sourceEntryIds: [IDS.legacy],
        targetEntryIds: [IDS.mergedOne],
      },
      structuralBatch(
        [
          updateEntry(currentLegacy, {
            status: 'deprecated',
            relations: [{ type: 'alternative-to', target_id: IDS.mergedOne }],
            updated_at: TIMES.deprecate,
          }),
          currentPattern,
        ],
        deprecateCase,
      ),
      'repeated-consolidation-deprecate',
    );
    expect(deprecated.snapshot.head).toBe('memory-head-4');
    expect(deprecated.snapshot.entries.find((entry) => entry.frontmatter.id === IDS.legacy)?.frontmatter.status).toBe(
      'deprecated',
    );
    await expectRetrievalCase(service, deprecated.testCase);

    const currentDeprecatedLegacy = entryAt(deprecated.snapshot, IDS.legacy);
    const currentSourceAAfterDeprecate = entryAt(deprecated.snapshot, IDS.sourceA);
    const currentSourceBAfterDeprecate = entryAt(deprecated.snapshot, IDS.sourceB);
    const currentPatternBeforeSplit = entryAt(deprecated.snapshot, IDS.mergedOne);
    const splitA = entryWithTitle(IDS.splitA, 'Consolidated concurrency branch one', {
      aliases: ['consolidated concurrency'],
      knowledge_type: 'pattern',
      supersedes: [IDS.mergedOne],
      created_at: TIMES.split,
      updated_at: TIMES.split,
      verified_at: TIMES.split,
    });
    const splitB = entryWithTitle(IDS.splitB, 'Consolidated concurrency branch two', {
      aliases: ['consolidated concurrency'],
      knowledge_type: 'pattern',
      supersedes: [IDS.mergedOne],
      created_at: TIMES.split,
      updated_at: TIMES.split,
      verified_at: TIMES.split,
    });
    const splitCase = regressionCase('d423456789ab', [IDS.splitA, IDS.splitB], [IDS.mergedOne, IDS.legacy], [
      'pattern',
    ]);
    const split = await applyStructuralChange(
      service,
      repository,
      {
        kind: 'split',
        sourceEntryIds: [IDS.mergedOne],
        targetEntryIds: [IDS.splitA, IDS.splitB],
        targetKnowledgeType: null,
      },
      structuralBatch(
        [
          updateEntry(currentSourceAAfterDeprecate, {
            superseded_by: [IDS.splitA, IDS.splitB],
            updated_at: TIMES.split,
          }),
          updateEntry(currentSourceBAfterDeprecate, {
            superseded_by: [IDS.splitA, IDS.splitB],
            updated_at: TIMES.split,
          }),
          updateEntry(currentPatternBeforeSplit, {
            status: 'superseded',
            superseded_by: [IDS.splitA, IDS.splitB],
            updated_at: TIMES.split,
          }),
          splitA,
          splitB,
          updateEntry(currentDeprecatedLegacy, {
            relations: [{ type: 'alternative-to', target_id: IDS.splitA }],
            updated_at: TIMES.split,
          }),
        ],
        splitCase,
      ),
      'repeated-consolidation-split',
    );
    expect(split.snapshot.head).toBe('memory-head-5');
    expect(split.snapshot.entries.find((entry) => entry.frontmatter.id === IDS.mergedOne)?.frontmatter.status).toBe(
      'superseded',
    );
    await expectRetrievalCase(service, split.testCase);

    const currentSplitA = entryAt(split.snapshot, IDS.splitA);
    const currentSplitB = entryAt(split.snapshot, IDS.splitB);
    const currentLegacyAfterSplit = entryAt(split.snapshot, IDS.legacy);
    const currentSourceAAfterSplit = entryAt(split.snapshot, IDS.sourceA);
    const currentSourceBAfterSplit = entryAt(split.snapshot, IDS.sourceB);
    const currentMergedOneAfterSplit = entryAt(split.snapshot, IDS.mergedOne);
    const mergedTwo = entryWithTitle(IDS.mergedTwo, 'Re-consolidated concurrency mechanism', {
      aliases: ['consolidated concurrency'],
      knowledge_type: 'pattern',
      supersedes: [IDS.splitA, IDS.splitB],
      created_at: TIMES.mergeTwo,
      updated_at: TIMES.mergeTwo,
      verified_at: TIMES.mergeTwo,
    });
    const mergeTwoCase = regressionCase(
      'd523456789ab',
      [IDS.mergedTwo],
      [IDS.splitA, IDS.splitB, IDS.mergedOne, IDS.legacy],
      ['pattern'],
    );
    const mergeTwo = await applyStructuralChange(
      service,
      repository,
      {
        kind: 'merge',
        sourceEntryIds: [IDS.splitA, IDS.splitB],
        targetEntryIds: [IDS.mergedTwo],
        targetKnowledgeType: null,
      },
      structuralBatch(
        [
          updateEntry(currentSourceAAfterSplit, {
            superseded_by: [IDS.mergedTwo],
            updated_at: TIMES.mergeTwo,
          }),
          updateEntry(currentSourceBAfterSplit, {
            superseded_by: [IDS.mergedTwo],
            updated_at: TIMES.mergeTwo,
          }),
          updateEntry(currentMergedOneAfterSplit, {
            superseded_by: [IDS.mergedTwo],
            updated_at: TIMES.mergeTwo,
          }),
          updateEntry(currentSplitA, {
            status: 'superseded',
            superseded_by: [IDS.mergedTwo],
            updated_at: TIMES.mergeTwo,
          }),
          updateEntry(currentSplitB, {
            status: 'superseded',
            superseded_by: [IDS.mergedTwo],
            updated_at: TIMES.mergeTwo,
          }),
          mergedTwo,
          updateEntry(currentLegacyAfterSplit, {
            relations: [{ type: 'alternative-to', target_id: IDS.mergedTwo }],
            updated_at: TIMES.mergeTwo,
          }),
        ],
        mergeTwoCase,
      ),
      'repeated-consolidation-merge-two',
    );
    expect(mergeTwo.snapshot.head).toBe('memory-head-6');
    await expectRetrievalCase(service, mergeTwo.testCase);

    expect(mergeTwo.snapshot.regressionCases?.map((testCase) => testCase.id)).toEqual([
      mergeOneCase.id,
      reclassifyCase.id,
      deprecateCase.id,
      splitCase.id,
      mergeTwoCase.id,
    ]);
    expect(mergeTwo.snapshot.entries).toHaveLength(7);

    const restartedService = new KnowledgeService(
      repository,
      new InMemorySearchIndex(),
      new BasicPrivacyScanner(),
      new InMemoryProposalStore(new FixedClock()),
      new FixedClock(),
      createDefaultConfig('owner/knowledge'),
    );
    await restartedService.initialize();
    await expectRetrievalCase(restartedService, mergeTwoCase);
  });
});
