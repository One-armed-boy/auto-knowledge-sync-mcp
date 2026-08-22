import type {
  ChallengeReview,
  EvidenceCard,
  KnowledgeEntry,
  PortabilityAttestation,
  PublicSourceEvidenceFrontmatter,
  RetrievalRegressionCase,
} from '../src/domain/types.js';

export const ENTRY_ID = '018f1e50-7a2b-7c3d-8e4f-0123456789ab';
export const EVIDENCE_ID = '018f1e50-7a2b-7c3d-8e4f-1123456789ab';
export const REVIEW_ID = '018f1e50-7a2b-7c3d-8e4f-3123456789ab';
export const REGRESSION_CASE_ID = '018f1e50-7a2b-7c3d-8e4f-5123456789ab';
export const EVIDENCE_CLAIM =
  'A conditional write rejects a stale expected revision instead of replacing newer state.';

export function validPortabilityAttestation(
  overrides: Partial<PortabilityAttestation> = {},
): PortabilityAttestation {
  return {
    privateContextInfluenced: false,
    independentOfSourceContext: true,
    organizationSpecificFactsRemoved: true,
    justification:
      'The claim is defined and verified entirely in a synthetic environment that is independent of any source project.',
    ...overrides,
  };
}

export function mcpPortabilityAttestation() {
  const attestation = validPortabilityAttestation();
  return {
    private_context_influenced: attestation.privateContextInfluenced,
    independent_of_source_context: attestation.independentOfSourceContext,
    organization_specific_facts_removed: attestation.organizationSpecificFactsRemoved,
    justification: attestation.justification,
  } as const;
}

export const COMPLETE_EVIDENCE_BODY = `# Two-writer conditional update experiment

## Problem
Two independently prepared updates can silently overwrite one another without a revision precondition.

## Claims supported
${EVIDENCE_CLAIM}

## Synthetic setup
An isolated in-memory document begins at revision seven and two synthetic writers read that same revision.

## Procedure
Each writer submits a different value with expected revision seven through a compare-and-swap operation.

## Expected result
Exactly one update succeeds and the other reports a revision conflict without changing the stored value.

## Observed result
The first update advanced the revision to eight and the second update was rejected as stale.

## Interpretation
The exercise demonstrates that an expected-version condition converts a lost update into an explicit conflict.

## Limitations
This synthetic result does not measure distributed latency, storage failures, or retry behavior under contention.

## Revision notes
Initial self-contained synthetic reproduction written independently for this knowledge repository.
`;

export const RUNNABLE_INDEPENDENT_EXAMPLE = `## Independent example
Origin: independently-authored-synthetic
Example kind: runnable-code

### Synthetic scenario
An isolated revision cell contains a synthetic value and accepts updates only for its current numeric revision.

### Example
\`\`\`ts
class RevisionCell {
  constructor(public revision = 7, public value = 'initial') {}
  update(expected: number, next: string): boolean {
    if (expected !== this.revision) return false;
    this.value = next;
    this.revision += 1;
    return true;
  }
}
const cell = new RevisionCell();
console.log(cell.update(7, 'blue'), cell.update(7, 'green'), cell.revision);
\`\`\`

### Expected result
The program prints true, false, and eight because only the first update observes the current synthetic revision.

### How to verify
Run: save the independently written snippet as synthetic-revision.ts and execute it with a TypeScript runner.
Pass condition: the output is true false 8 and the final stored value remains the first synthetic value.
`;

export function withRunnableIndependentExample(body = COMPLETE_BODY): string {
  return body.replace(
    /## Independent example\n[\s\S]*?(?=\n## Failure modes and misconceptions)/u,
    RUNNABLE_INDEPENDENT_EXAMPLE.trimEnd(),
  );
}

export function validEvidence(
  overrides: Partial<EvidenceCard['frontmatter']> = {},
): EvidenceCard {
  return {
    frontmatter: {
      schema_version: 1,
      id: EVIDENCE_ID,
      title: 'Two-writer conditional update experiment',
      evidence_type: 'reproducible-experiment',
      created_at: '2026-08-20T10:00:00.000Z',
      updated_at: '2026-08-20T10:00:00.000Z',
      version_scope: [{ system: 'generic', constraint: 'all versions' }],
      supports_claims: [EVIDENCE_CLAIM],
      environment: [{ system: 'synthetic document store', constraint: 'single-process model' }],
      result: 'passed',
      ...overrides,
    },
    markdownBody: COMPLETE_EVIDENCE_BODY,
  } as EvidenceCard;
}

export function validPublicEvidence(): EvidenceCard & {
  readonly frontmatter: PublicSourceEvidenceFrontmatter;
} {
  return {
    frontmatter: {
      schema_version: 1,
      id: EVIDENCE_ID,
      title: 'Public conditional write specification',
      evidence_type: 'public-source',
      created_at: '2026-08-20T10:00:00.000Z',
      updated_at: '2026-08-20T10:00:00.000Z',
      version_scope: [{ system: 'example protocol', constraint: 'revision 1' }],
      supports_claims: [EVIDENCE_CLAIM],
      canonical_url: 'https://standards.example.org/conditional-writes',
      publisher: 'Example Standards Group',
      authors: ['Example Technical Committee'],
      published_at: '2026-08-01T00:00:00.000Z',
      accessed_at: '2026-08-20T10:00:00.000Z',
      source_class: 'standard',
    },
    markdownBody: `# Public conditional write specification

## Source
This card records independently summarized metadata for the public Example Standards Group specification.

## Claims supported
${EVIDENCE_CLAIM}

## Scope and limitations
The source defines protocol behavior but does not establish performance under distributed contention.

## Independent summary
A client supplies its observed revision and the server accepts the update only while that revision remains current.

## Revision notes
Initial concise evidence card containing no copied source passage or private implementation detail.
`,
  };
}

export function validChallengeReview(
  overrides: Partial<ChallengeReview['frontmatter']> = {},
): ChallengeReview {
  const frontmatter: ChallengeReview['frontmatter'] = {
    schema_version: 1,
    id: REVIEW_ID,
    review_type: 'challenge',
    title: 'Challenge to conditional write guarantees',
    target_entry_id: ENTRY_ID,
    status: 'open',
    resolution: 'mark-disputed',
    affected_sections: ['How it works'],
    evidence_ids: [EVIDENCE_ID],
    created_at: '2026-08-20T12:00:00.000Z',
    updated_at: '2026-08-20T12:00:00.000Z',
    ...overrides,
  };
  return {
    frontmatter,
    markdownBody: `# ${frontmatter.title}

## Challenge summary
The current explanation may overstate how conditional updates behave when storage acknowledgements are ambiguous.

## Affected claims
The How it works section contains the specific mechanism claim examined by this challenge review.

## Evidence assessment
Evidence ${EVIDENCE_ID} supports stale revision rejection but does not cover ambiguous distributed acknowledgements.

## Proposed resolution
The proposed lifecycle resolution is ${frontmatter.resolution}, pending or recording the corresponding document revision.

## Decision rationale
The review preserves the verified mechanism while making unresolved scope uncertainty explicit to future readers.

## Limitations and follow-up
A separate synthetic distributed experiment is still needed before making claims about acknowledgement loss.

## Revision notes
This independently written review records the challenge without copying any private system or source material.
`,
  };
}

export function validRegressionCase(
  overrides: Partial<RetrievalRegressionCase> = {},
): RetrievalRegressionCase {
  return {
    schema_version: 1,
    id: REGRESSION_CASE_ID,
    title: 'Optimistic concurrency retrieval regression',
    query: 'optimistic concurrency repository writes',
    target_entry_ids: [ENTRY_ID],
    expected_entry_ids: [ENTRY_ID],
    forbidden_entry_ids: [],
    statuses: ['verified', 'provisional', 'disputed'],
    knowledge_types: [],
    version_context: [],
    include_deprecated: false,
    include_contradictions: true,
    intent: 'explain',
    created_at: '2026-08-20T10:00:00.000Z',
    updated_at: '2026-08-20T10:00:00.000Z',
    ...overrides,
  };
}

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
Origin: independently-authored-synthetic
Example kind: conceptual

### Synthetic scenario
A synthetic document store begins at revision seven and two imaginary writers independently observe that revision.

### Example
Writer Alpha proposes value blue while Writer Beta proposes value green, and both supply expected revision seven.

### Expected result
One proposal advances the document to revision eight while the other receives a conflict and changes nothing.

### How to verify
Procedure: apply both proposals sequentially to an isolated compare-and-swap model initialized at revision seven.
Pass condition: exactly one proposal succeeds, the final revision is eight, and the rejected proposal leaves no change.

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
      schema_version: 2,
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

export function mcpEvidence(card = validEvidence()): {
  frontmatter: EvidenceCard['frontmatter'];
  markdown_body: string;
} {
  return { frontmatter: card.frontmatter, markdown_body: card.markdownBody };
}

export function mcpReview(review = validChallengeReview()): {
  frontmatter: ChallengeReview['frontmatter'];
  markdown_body: string;
} {
  return { frontmatter: review.frontmatter, markdown_body: review.markdownBody };
}
