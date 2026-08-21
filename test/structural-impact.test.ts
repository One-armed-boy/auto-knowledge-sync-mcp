import { describe, expect, it } from 'vitest';

import { planStructuralImpact } from '../src/domain/structural-impact.js';
import type { KnowledgeEntry, RepositorySnapshot } from '../src/domain/types.js';
import { validEntry, validEvidence } from './fixtures.js';

const FIRST_ID = '018f1e50-7a2b-7c3d-8e4f-1123456789ab';
const SECOND_ID = '018f1e50-7a2b-7c3d-8e4f-2123456789ab';
const INCOMING_ID = '018f1e50-7a2b-7c3d-8e4f-3123456789ab';
const TARGET_ID = '018f1e50-7a2b-7c3d-8e4f-4123456789ab';

function snapshot(entries: readonly KnowledgeEntry[]): RepositorySnapshot {
  return {
    head: 'impact-head',
    entries,
    evidence: [validEvidence()],
    reviews: [],
  };
}

describe('structural impact planner', () => {
  it('plans a merge without inventing target content or dropping graph impact', () => {
    const first = validEntry({ id: FIRST_ID });
    const second = validEntry({ id: SECOND_ID });
    const incoming = validEntry({
      id: INCOMING_ID,
      relations: [
        { type: 'related-to', target_id: SECOND_ID },
        { type: 'depends-on', target_id: FIRST_ID },
      ],
    });

    const plan = planStructuralImpact(snapshot([incoming, second, first]), {
      kind: 'merge',
      sourceEntryIds: [SECOND_ID, FIRST_ID],
      targetEntryIds: [TARGET_ID],
    });

    expect(plan).toMatchObject({
      sourceEntryIds: [FIRST_ID, SECOND_ID],
      targetEntryIds: [TARGET_ID],
      newTargetEntryIds: [TARGET_ID],
      incomingRelationEntryIds: [INCOMING_ID],
      incomingRelationCount: 2,
      affectedEntryIds: [FIRST_ID, SECOND_ID, INCOMING_ID, TARGET_ID],
      readyForProposal: true,
      atomicCommitRequired: true,
    });
    expect(plan.requiredActions.map((action) => action.action)).toEqual(
      expect.arrayContaining([
        'rewire-or-justify-incoming-relations',
        'mark-sources-superseded',
        'preserve-source-evidence-on-target',
      ]),
    );
  });

  it('blocks invalid reclassification and deprecation targets deterministically', () => {
    const source = validEntry({ id: FIRST_ID });
    const reclassify = planStructuralImpact(snapshot([source]), {
      kind: 'reclassify',
      sourceEntryIds: [FIRST_ID],
      targetEntryIds: [],
      targetKnowledgeType: 'mechanism',
    });
    expect(reclassify).toMatchObject({
      readyForProposal: false,
      blockers: [{ code: 'knowledge-type-unchanged', ids: [FIRST_ID] }],
    });

    const deprecate = planStructuralImpact(snapshot([source]), {
      kind: 'deprecate',
      sourceEntryIds: [FIRST_ID],
      targetEntryIds: [TARGET_ID],
    });
    expect(deprecate).toMatchObject({
      readyForProposal: false,
      blockers: [{ code: 'deprecation-target-missing', ids: [TARGET_ID] }],
    });
  });
});
