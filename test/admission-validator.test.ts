import { describe, expect, it } from 'vitest';

import { AdmissionValidator } from '../src/domain/admission-validator.js';
import { AppError } from '../src/domain/errors.js';
import type { KnowledgeEntry, RepositorySnapshot } from '../src/domain/types.js';
import { COMPLETE_BODY, ENTRY_ID, validEntry } from './fixtures.js';

const OTHER_ID = '018f1e50-7a2b-7c3d-8e4f-2123456789ab';

function snapshot(entries: readonly KnowledgeEntry[] = []): RepositorySnapshot {
  return { head: 'test-head', entries, evidence: [], reviews: [] };
}

function admissionFindings(operation: () => void): readonly { category: string; path?: string }[] {
  try {
    operation();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(AppError);
    return error instanceof AppError ? error.details : [];
  }
  expect.fail('validation should fail');
}

describe('AdmissionValidator', () => {
  const validator = new AdmissionValidator();

  it('accepts a complete canonical entry', () => {
    expect(() =>
      validator.validate(validEntry(), {
        snapshot: snapshot(),
        existing: undefined,
        operation: 'capture',
      }),
    ).not.toThrow();
  });

  it('rejects title, section, summary, and evidence mapping defects together', () => {
    const entry = {
      ...validEntry(),
      markdownBody: COMPLETE_BODY
        .replace('# Optimistic concurrency for repository writes', '# A different title')
        .replace(
          'Optimistic concurrency prevents silent lost updates by conditioning a write on the version that was read. Each writer carries the version it observed into the update request. A mismatch becomes an explicit conflict instead of silently replacing newer state.',
          'Only one sentence.',
        )
        .replace('## Problem', '## Summary'),
    };
    try {
      validator.validate(entry, {
        snapshot: snapshot(),
        existing: undefined,
        operation: 'capture',
      });
      expect.fail('validation should fail');
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'INCOMPLETE_ENTRY' });
      const serialized = JSON.stringify(error);
      expect(serialized).toContain('title-heading-mismatch');
      expect(serialized).toContain('duplicate-section');
      expect(serialized).toContain('missing-section');
      expect(serialized).toContain('summary-sentence-count');
    }
  });

  it('rejects broken references and directed relation cycles', () => {
    const other = validEntry({
      id: OTHER_ID,
      title: 'A second independent concurrency mechanism',
      relations: [{ type: 'depends-on', target_id: ENTRY_ID }],
    });
    const cycle = validEntry({
      relations: [{ type: 'depends-on', target_id: OTHER_ID }],
    });
    const cycleFindings = admissionFindings(() =>
      validator.validate(cycle, {
        snapshot: snapshot([other]),
        existing: undefined,
        operation: 'capture',
      }),
    );
    expect(cycleFindings).toContainEqual({ category: 'relation-cycle', path: 'depends-on' });

    const broken = validEntry({
      relations: [{ type: 'related-to', target_id: OTHER_ID }],
    });
    const brokenFindings = admissionFindings(() =>
      validator.validate(broken, {
        snapshot: snapshot(),
        existing: undefined,
        operation: 'capture',
      }),
    );
    expect(brokenFindings).toContainEqual({ category: 'broken-relation', path: OTHER_ID });
  });

  it('enforces timestamp, status transition, and challenge boundaries', () => {
    const existing = validEntry();
    const regressed = validEntry({
      status: 'provisional',
      verified_at: null,
      created_at: '2026-08-20T10:00:00.000Z',
      updated_at: '2026-08-20T09:00:00.000Z',
    });
    const regressionFindings = admissionFindings(() =>
      validator.validate(regressed, {
        snapshot: snapshot([existing]),
        existing,
        operation: 'capture',
      }),
    );
    expect(regressionFindings.map((finding) => finding.category)).toEqual(
      expect.arrayContaining([
        'invalid-timestamp-order',
        'updated-at-regression',
        'prohibited-status-transition',
      ]),
    );

    const disputed = validEntry({ status: 'disputed', confidence: 'medium' });
    const disputedFindings = admissionFindings(() =>
      validator.validate(disputed, {
        snapshot: snapshot([existing]),
        existing,
        operation: 'capture',
      }),
    );
    expect(disputedFindings).toContainEqual({ category: 'challenge-required', path: 'status' });
  });
});
