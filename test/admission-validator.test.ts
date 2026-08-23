import { describe, expect, it } from 'vitest';

import { AdmissionValidator } from '../src/domain/admission-validator.js';
import { AppError } from '../src/domain/errors.js';
import type { KnowledgeEntry, RepositorySnapshot } from '../src/domain/types.js';
import {
  COMPLETE_BODY,
  ENTRY_ID,
  validEntry,
  withRunnableIndependentExample,
} from './fixtures.js';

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

  it('rejects unparseable version constraints on mutation but reads legacy snapshots', () => {
    const legacy = validEntry({
      version_scope: [{ system: 'MySQL', constraint: '8.0 and later' }],
    });
    expect(
      admissionFindings(() =>
        validator.validate(legacy, {
          snapshot: snapshot(),
          existing: undefined,
          operation: 'capture',
        }),
      ),
    ).toContainEqual({
      category: 'invalid-version-constraint',
      path: 'version_scope[0].constraint',
    });
    expect(() => validator.validateSnapshot(snapshot([legacy]))).not.toThrow();
  });

  it('reads legacy schema v1 entries but requires v2 before any mutation', () => {
    const legacy: KnowledgeEntry = {
      ...validEntry({ schema_version: 1 }),
      markdownBody: COMPLETE_BODY.replace(
        /## Independent example\n[\s\S]*?(?=\n## Failure modes and misconceptions)/u,
        '## Independent example\nA legacy standalone scenario demonstrates one accepted update and one explicit conflict.',
      ),
    };
    expect(() =>
      validator.validate(legacy, {
        snapshot: snapshot([legacy]),
        existing: legacy,
        operation: 'repository',
      }),
    ).not.toThrow();
    expect(
      admissionFindings(() =>
        validator.validate(legacy, {
          snapshot: snapshot(),
          existing: undefined,
          operation: 'capture',
        }),
      ),
    ).toContainEqual({
      category: 'knowledge-schema-upgrade-required',
      path: 'schema_version',
    });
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

  it('requires a complete synthetic and verifiable independent example', () => {
    const entry = {
      ...validEntry(),
      markdownBody: COMPLETE_BODY
        .replace('Origin: independently-authored-synthetic', 'Origin: unspecified')
        .replace('Procedure:', 'Method:'),
    };
    const findings = admissionFindings(() =>
      validator.validate(entry, {
        snapshot: snapshot(),
        existing: undefined,
        operation: 'capture',
      }),
    );
    expect(findings.map((finding) => finding.category)).toEqual(
      expect.arrayContaining([
        'independent-example-origin-required',
        'conceptual-verification-required',
      ]),
    );
  });

  it('accepts a runnable independently authored synthetic example', () => {
    const runnable = withRunnableIndependentExample().replace(
      'const cell = new RevisionCell();',
      "const cell = new RevisionCell();\nconst metrics = new Map<string, number>();\nconst snapshot = { ...cell, metrics };",
    );
    expect(() =>
      validator.validate(
        { ...validEntry(), markdownBody: runnable },
        {
          snapshot: snapshot(),
          existing: undefined,
          operation: 'capture',
        },
      ),
    ).not.toThrow();
  });

  it('rejects code outside the example and non-executable runnable placeholders', () => {
    const outside = {
      ...validEntry(),
      markdownBody: `${COMPLETE_BODY}\n\`\`\`ts\nconst privateShape = true;\n\`\`\``,
    };
    expect(
      admissionFindings(() =>
        validator.validate(outside, {
          snapshot: snapshot(),
          existing: undefined,
          operation: 'capture',
        }),
      ),
    ).toContainEqual({ category: 'code-outside-independent-example', path: 'markdown_body' });

    const placeholder = {
      ...validEntry(),
      markdownBody: withRunnableIndependentExample().replace(
        'this.revision += 1;',
        'this.revision = TODO;',
      ),
    };
    expect(
      admissionFindings(() =>
        validator.validate(placeholder, {
          snapshot: snapshot(),
          existing: undefined,
          operation: 'capture',
        }),
      ),
    ).toContainEqual({
      category: 'runnable-example-placeholder',
      path: 'Independent example/Example',
    });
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
