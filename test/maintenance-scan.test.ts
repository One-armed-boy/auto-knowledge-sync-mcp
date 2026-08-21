import { describe, expect, it } from 'vitest';

import { scanMaintenance } from '../src/domain/maintenance-scan.js';
import { EVIDENCE_ID, validEntry } from './fixtures.js';

describe('maintenance scan', () => {
  it('returns scoped deterministic stale, duplicate-title, and taxonomy candidates', () => {
    const stale = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-1123456789ab',
      title: 'Canonical duplicate title',
      volatility: 'high',
      verified_at: '2025-01-01T00:00:00.000Z',
      updated_at: '2025-01-01T00:00:00.000Z',
    });
    const duplicate = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-2123456789ab',
      title: 'canonical duplicate title',
      tags: [],
    });
    const outsideScope = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-3123456789ab',
      title: 'Outside scope',
      tags: [],
    });

    const result = scanMaintenance(
      {
        head: 'maintenance-head',
        entries: [outsideScope, duplicate, stale],
        evidence: [],
        reviews: [],
      },
      {
        scope: {
          entryIds: [duplicate.frontmatter.id, stale.frontmatter.id],
          knowledgeTypes: ['mechanism'],
        },
        checks: ['taxonomy', 'duplicate', 'stale'],
        asOf: new Date('2026-08-21T00:00:00.000Z'),
      },
    );

    expect(result).toMatchObject({
      checksRun: ['stale', 'duplicate', 'taxonomy'],
      scannedEntries: 2,
      unknownEntryIds: [],
      candidates: [
        {
          entryId: stale.frontmatter.id,
          relatedEntryIds: [duplicate.frontmatter.id],
        },
        {
          entryId: duplicate.frontmatter.id,
          reasons: ['duplicate-title', 'taxonomy:missing-tags'],
          relatedEntryIds: [stale.frontmatter.id],
        },
      ],
    });
    expect(result.candidates[0]?.reasons.some((reason) => reason.startsWith('stale:'))).toBe(true);
  });

  it('finds broken relations without exposing document text and can stop at its time budget', () => {
    const broken = validEntry({
      relations: [{ type: 'depends-on', target_id: EVIDENCE_ID }],
    });
    const result = scanMaintenance(
      { head: 'broken-head', entries: [broken], evidence: [], reviews: [] },
      {
        checks: ['broken-relations'],
        asOf: new Date('2026-08-21T00:00:00.000Z'),
      },
    );
    expect(result.candidates).toEqual([
      {
        entryId: broken.frontmatter.id,
        reasons: ['broken-relation'],
        relatedEntryIds: [],
      },
    ]);

    expect(
      scanMaintenance(
        { head: 'budget-head', entries: [broken], evidence: [], reviews: [] },
        {
          checks: ['broken-relations'],
          asOf: new Date('2026-08-21T00:00:00.000Z'),
          shouldStop: () => true,
        },
      ),
    ).toMatchObject({ scannedEntries: 0, budgetExhausted: true, candidates: [] });
  });
});
