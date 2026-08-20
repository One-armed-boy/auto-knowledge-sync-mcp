import { describe, expect, it } from 'vitest';

import { EvidenceValidator } from '../src/domain/evidence-validator.js';
import type { EvidenceCard, RepositorySnapshot } from '../src/domain/types.js';
import {
  COMPLETE_EVIDENCE_BODY,
  ENTRY_ID,
  EVIDENCE_ID,
  validEntry,
  validEvidence,
  validPublicEvidence,
} from './fixtures.js';

function snapshot(evidence: readonly EvidenceCard[] = []): RepositorySnapshot {
  return { head: 'test-head', entries: [], evidence, reviews: [] };
}

describe('EvidenceValidator', () => {
  const validator = new EvidenceValidator();

  it('accepts complete synthetic and public evidence cards', () => {
    expect(() => validator.validateSubmission(validEntry(), [validEvidence()], snapshot())).not.toThrow();
    expect(() =>
      validator.validateSubmission(validEntry(), [validPublicEvidence()], snapshot()),
    ).not.toThrow();
  });

  it('rejects missing and unreferenced evidence IDs', () => {
    expect(() => validator.validateSubmission(validEntry(), [], snapshot())).toThrow(
      expect.objectContaining({
        code: 'INCOMPLETE_ENTRY',
        details: [{ category: 'missing-evidence-card', path: EVIDENCE_ID }],
      }),
    );
    const unreferenced = validEntry({ evidence_ids: [] });
    expect(() => validator.validateSubmission(unreferenced, [validEvidence()], snapshot())).toThrow(
      expect.objectContaining({ code: 'INCOMPLETE_ENTRY' }),
    );
  });

  it('requires every declared claim to be mapped in the card body', () => {
    const card = {
      ...validEvidence(),
      markdownBody: COMPLETE_EVIDENCE_BODY.replace(
        'A conditional write rejects a stale expected revision instead of replacing newer state.',
        'This section intentionally omits the declared claim while remaining long enough.',
      ),
    };
    expect(() => validator.validateSubmission(validEntry(), [card], snapshot())).toThrow(
      expect.objectContaining({ code: 'INCOMPLETE_ENTRY' }),
    );
  });

  it('rejects non-public or credential-bearing public source URLs', () => {
    for (const canonicalUrl of [
      'https://docs.internal/conditional-writes',
      'https://example.org/spec?access_token=synthetic-value',
      'https://127.0.0.1/spec',
    ]) {
      const base = validPublicEvidence();
      const card: EvidenceCard = {
        ...base,
        frontmatter: { ...base.frontmatter, canonical_url: canonicalUrl },
      };
      expect(() => validator.validateSubmission(validEntry(), [card], snapshot())).toThrow(
        expect.objectContaining({ code: 'INCOMPLETE_ENTRY' }),
      );
    }
  });

  it('rejects evidence metadata regression and dangling repository references', () => {
    const current = validEvidence({ updated_at: '2026-08-20T12:00:00.000Z' });
    expect(() =>
      validator.validateSubmission(validEntry(), [validEvidence()], snapshot([current])),
    ).toThrow(expect.objectContaining({ code: 'INCOMPLETE_ENTRY' }));

    expect(() =>
      validator.validateSnapshot({
        head: 'bad-head',
        entries: [validEntry()],
        evidence: [],
        reviews: [],
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'GITHUB_RESPONSE_INVALID',
        details: [
          { category: 'missing-evidence-card', path: `${ENTRY_ID}:${EVIDENCE_ID}` },
        ],
      }),
    );
  });
});
