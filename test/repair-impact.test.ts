import { describe, expect, it } from 'vitest';

import { planRepairImpact } from '../src/domain/repair-impact.js';
import type { KnowledgeEntry, RepositorySnapshot } from '../src/domain/types.js';
import { ENTRY_ID, validEntry, validEvidence, validRegressionCase } from './fixtures.js';

const DEPENDENT_ID = '018f1e50-7a2b-7c3d-8e4f-2123456789ab';

describe('repair impact planning', () => {
  it('recommends a new inverse commit when the target update has no later dependency', () => {
    const before = validEntry();
    const target = revisedEntry(before, 'Target revision');
    const plan = planRepairImpact({
      current: snapshot('head-current', [target]),
      target: snapshot('head-target', [target]),
      parent: snapshot('head-parent', [before]),
      parentHeads: ['head-parent'],
      ancestry: { isAncestor: true, truncated: false, visitedCommits: 1 },
      requestedStrategy: 'auto',
    });

    expect(plan).toMatchObject({
      recommendedStrategy: 'revert',
      selectedStrategy: 'revert',
      readyForProposal: true,
      historyRewrite: false,
      forcePush: false,
      targetChanges: {
        entries: { created: [], updated: [ENTRY_ID], deleted: [] },
      },
      blockers: [],
      revertBlockers: [],
    });
    expect(plan.requiredActions.map((action) => action.action)).toContain(
      'author-inverse-state-with-current-timestamps',
    );
  });

  it('selects forward repair when later edits and dependencies would make a direct revert unsafe', () => {
    const before = validEntry();
    const target = revisedEntry(before, 'Target revision');
    const later = revisedEntry(target, 'Later revision');
    const dependent = validEntry({
      id: DEPENDENT_ID,
      relations: [{ type: 'depends-on', target_id: ENTRY_ID }],
    });
    const regression = validRegressionCase({
      target_entry_ids: [ENTRY_ID],
      expected_entry_ids: [ENTRY_ID],
    });
    const plan = planRepairImpact({
      current: {
        ...snapshot('head-current', [later, dependent]),
        regressionCases: [regression],
      },
      target: snapshot('head-target', [target]),
      parent: snapshot('head-parent', [before]),
      parentHeads: ['head-parent'],
      ancestry: { isAncestor: true, truncated: false, visitedCommits: 3 },
      requestedStrategy: 'auto',
    });

    expect(plan).toMatchObject({
      recommendedStrategy: 'forward-repair',
      selectedStrategy: 'forward-repair',
      readyForProposal: true,
      laterModifiedArtifactIds: [ENTRY_ID],
      laterIntroducedDependencyIds: [DEPENDENT_ID, regression.id],
      dependentEntryIds: [DEPENDENT_ID],
      dependentRegressionCaseIds: [regression.id],
      affectedEntryIds: [ENTRY_ID, DEPENDENT_ID],
    });
    expect(plan.revertBlockers.map((blocker) => blocker.code)).toEqual([
      'artifact-modified-after-target',
      'dependency-introduced-after-target',
    ]);
  });

  it('blocks an explicitly requested revert that would require physical deletion', () => {
    const created = validEntry();
    const plan = planRepairImpact({
      current: snapshot('head-current', [created]),
      target: snapshot('head-target', [created]),
      parent: snapshot('head-parent', []),
      parentHeads: ['head-parent'],
      ancestry: { isAncestor: true, truncated: false, visitedCommits: 1 },
      requestedStrategy: 'revert',
    });

    expect(plan).toMatchObject({
      recommendedStrategy: 'forward-repair',
      selectedStrategy: 'revert',
      readyForProposal: false,
      revertBlockers: [{ code: 'inverse-requires-physical-deletion', ids: [ENTRY_ID] }],
    });
  });

  it('includes existing entry dependents when only referenced evidence changed', () => {
    const entry = validEntry();
    const evidence = validEvidence();
    const revisedEvidence = {
      ...evidence,
      markdownBody: `${evidence.markdownBody}\nA later synthetic observation changed the evidence card.`,
    };
    const parent = { ...snapshot('head-parent', [entry]), evidence: [evidence] };
    const target = { ...snapshot('head-target', [entry]), evidence: [revisedEvidence] };
    const current = { ...snapshot('head-current', [entry]), evidence: [revisedEvidence] };

    const plan = planRepairImpact({
      current,
      target,
      parent,
      parentHeads: ['head-parent'],
      ancestry: { isAncestor: true, truncated: false, visitedCommits: 1 },
      requestedStrategy: 'auto',
    });

    expect(plan).toMatchObject({
      recommendedStrategy: 'revert',
      dependentEntryIds: [ENTRY_ID],
      laterIntroducedDependencyIds: [],
      affectedEntryIds: [ENTRY_ID],
    });
  });

  it('does not plan from a non-ancestor or an incomplete history walk', () => {
    const entry = validEntry();
    const plan = planRepairImpact({
      current: snapshot('head-current', [entry]),
      target: snapshot('head-target', [entry]),
      parent: snapshot('head-parent', []),
      parentHeads: ['head-parent'],
      ancestry: { isAncestor: false, truncated: true, visitedCommits: 200 },
      requestedStrategy: 'forward-repair',
    });

    expect(plan.readyForProposal).toBe(false);
    expect(plan.blockers).toEqual([
      { code: 'history-scan-limit-reached', ids: ['head-target'] },
    ]);
  });
});

function revisedEntry(entry: KnowledgeEntry, title: string): KnowledgeEntry {
  return {
    ...entry,
    frontmatter: {
      ...entry.frontmatter,
      title,
      updated_at: '2026-08-20T12:00:00.000Z',
    },
    markdownBody: entry.markdownBody.replace(/^# .+$/mu, `# ${title}`),
  };
}

function snapshot(head: string, entries: readonly KnowledgeEntry[]): RepositorySnapshot {
  return { head, entries, evidence: [], reviews: [], regressionCases: [] };
}
