import type { KnowledgeEntry } from '../src/domain/types.js';

export const ENTRY_ID = '018f1e50-7a2b-7c3d-8e4f-0123456789ab';
export const EVIDENCE_ID = '018f1e50-7a2b-7c3d-8e4f-1123456789ab';

export const COMPLETE_BODY = `# Optimistic concurrency for repository writes

## Summary
Optimistic concurrency prevents silent lost updates by conditioning a write on the version that was read. Each writer carries the version it observed into the update request. A mismatch becomes an explicit conflict instead of silently replacing newer state.

## Problem
Two writers can otherwise overwrite each other after reading the same state.

## Definition
An update is accepted only when its expected version still equals the current version.

## How it works
The reader records a version, prepares a change, and submits both. A mismatch causes reconciliation.

## Technical significance
This converts silent corruption into an explicit, recoverable conflict.

## When to use it
Use it for independently prepared writes to shared versioned state.

## When not to use it
Avoid it when a single serialized writer already owns every mutation.

## Trade-offs and alternatives
Retries add complexity; pessimistic locking is an alternative when conflicts are frequent.

## Independent example
A document store updates revision 7 only if the stored revision remains 7.

## Failure modes and misconceptions
Retrying without rebuilding from the new version can repeat the lost-update bug.

## Verification and evidence
Evidence ${EVIDENCE_ID} records a synthetic exercise with two writers against the same base version; exactly one initial write succeeds.

## Related knowledge
Compare-and-swap and entity tags implement the same conditional-write principle.

## Revision notes
Initial independently written explanation.
`;

export function validEntry(overrides: Partial<KnowledgeEntry['frontmatter']> = {}): KnowledgeEntry {
  return {
    frontmatter: {
      schema_version: 1,
      id: ENTRY_ID,
      title: 'Optimistic concurrency for repository writes',
      aliases: ['conditional write'],
      knowledge_type: 'mechanism',
      status: 'verified',
      confidence: 'high',
      volatility: 'low',
      created_at: '2026-08-20T10:00:00.000Z',
      updated_at: '2026-08-20T10:00:00.000Z',
      verified_at: '2026-08-20T10:00:00.000Z',
      version_scope: [{ system: 'generic', constraint: 'all versions' }],
      derivation: 'synthetic-reproduction',
      tags: ['concurrency', 'data-integrity'],
      relations: [],
      evidence_ids: [EVIDENCE_ID],
      supersedes: [],
      superseded_by: [],
      ...overrides,
    },
    markdownBody: COMPLETE_BODY,
  };
}

export function mcpEntry(entry = validEntry()): {
  frontmatter: KnowledgeEntry['frontmatter'];
  markdown_body: string;
} {
  return { frontmatter: entry.frontmatter, markdown_body: entry.markdownBody };
}
