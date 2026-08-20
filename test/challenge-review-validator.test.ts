import { describe, expect, it } from 'vitest';

import { ChallengeReviewValidator } from '../src/domain/challenge-review-validator.js';
import type { RepositorySnapshot } from '../src/domain/types.js';
import {
  ENTRY_ID,
  REVIEW_ID,
  validChallengeReview,
  validEntry,
  validEvidence,
} from './fixtures.js';

function baseSnapshot(overrides: Partial<RepositorySnapshot> = {}): RepositorySnapshot {
  return {
    head: 'test-head',
    entries: [validEntry()],
    evidence: [validEvidence()],
    reviews: [],
    ...overrides,
  };
}

describe('ChallengeReviewValidator', () => {
  const validator = new ChallengeReviewValidator();

  it('accepts an open review when a challenge moves an entry to disputed', () => {
    const existing = validEntry();
    const disputed = validEntry({
      status: 'disputed',
      confidence: 'medium',
      updated_at: '2026-08-20T12:00:00.000Z',
    });
    expect(() =>
      validator.validateSubmission(
        disputed,
        validChallengeReview(),
        [],
        baseSnapshot(),
        existing,
      ),
    ).not.toThrow();
  });

  it('requires a disputed repository entry to have exactly one open review', () => {
    const disputed = validEntry({ status: 'disputed', confidence: 'medium' });
    expect(() =>
      validator.validateSnapshot(baseSnapshot({ entries: [disputed], reviews: [] })),
    ).toThrow(expect.objectContaining({ code: 'GITHUB_RESPONSE_INVALID' }));

    expect(() =>
      validator.validateSnapshot(
        baseSnapshot({
          entries: [disputed],
          reviews: [validChallengeReview(), validChallengeReview({ id: REVIEW_ID.replace('3', '4') })],
        }),
      ),
    ).toThrow(expect.objectContaining({ code: 'GITHUB_RESPONSE_INVALID' }));
  });

  it('resolves the existing open review when disputed knowledge is restored', () => {
    const existing = validEntry({ status: 'disputed', confidence: 'medium' });
    const openReview = validChallengeReview();
    const snapshot = baseSnapshot({ entries: [existing], reviews: [openReview] });
    const restored = validEntry({ updated_at: '2026-08-20T13:00:00.000Z' });
    const resolved = validChallengeReview({
      status: 'resolved',
      resolution: 'revise',
      updated_at: '2026-08-20T13:00:00.000Z',
    });
    expect(() =>
      validator.validateSubmission(restored, resolved, [], snapshot, existing),
    ).not.toThrow();
  });

  it('rejects a resolution that replaces the open review or removes prior evidence', () => {
    const existing = validEntry({ status: 'disputed', confidence: 'medium' });
    const snapshot = baseSnapshot({ entries: [existing], reviews: [validChallengeReview()] });
    const invalidReview = validChallengeReview({
      id: REVIEW_ID.replace('3', '4'),
      status: 'resolved',
      resolution: 'revise',
      updated_at: '2026-08-20T13:00:00.000Z',
    });
    const invalidEntry = validEntry({
      status: 'verified',
      evidence_ids: [],
      updated_at: '2026-08-20T13:00:00.000Z',
    });
    expect(() =>
      validator.validateSubmission(invalidEntry, invalidReview, [], snapshot, existing),
    ).toThrow(expect.objectContaining({ code: 'INCOMPLETE_ENTRY' }));
  });

  it('rejects review references to missing targets or evidence', () => {
    const review = validChallengeReview({
      target_entry_id: ENTRY_ID.replace('0', '9'),
      evidence_ids: [REVIEW_ID],
    });
    expect(() =>
      validator.validateSnapshot(baseSnapshot({ reviews: [review] })),
    ).toThrow(expect.objectContaining({ code: 'GITHUB_RESPONSE_INVALID' }));
  });

  it('keeps resolved reviews immutable so a later challenge needs a new ID', () => {
    const existing = validEntry({ updated_at: '2026-08-20T13:00:00.000Z' });
    const resolved = validChallengeReview({
      status: 'resolved',
      resolution: 'revise',
      updated_at: '2026-08-20T13:00:00.000Z',
    });
    expect(() =>
      validator.validateSubmission(
        existing,
        resolved,
        [],
        baseSnapshot({ entries: [existing], reviews: [resolved] }),
        existing,
      ),
    ).toThrow(expect.objectContaining({ code: 'INCOMPLETE_ENTRY' }));
  });
});
