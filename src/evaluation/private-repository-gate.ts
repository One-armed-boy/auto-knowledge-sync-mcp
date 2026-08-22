import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { createDefaultConfig } from '../adapters/config/config.js';
import type { FetchLike } from '../adapters/github/github-rest-client.js';
import {
  serializeEvidenceCard,
  serializeKnowledgeEntry,
} from '../adapters/github/repository-codec.js';
import { createGitHubApplication } from '../composition-root.js';
import type { GitHubApplication } from '../composition-root.js';
import { AppError } from '../domain/errors.js';
import type { EvidenceCard, KnowledgeEntry, RepositorySnapshot } from '../domain/types.js';

const PROBE_ENTRY_ID = '0191a000-0b00-7c00-8d00-000000000a01';
const PROBE_EVIDENCE_ID = '0191a000-0b00-7c00-8d00-000000000a02';
const PROBE_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const PROBE_CLAIM =
  'A revision-bound update turns a stale write into an explicit conflict without replacing the current value.';

export interface PrivateRepositoryGateOptions {
  readonly repositorySlug: string;
  readonly tokenFile: string;
  readonly confirmDisposableRepository: string;
  readonly branch?: string;
  readonly fetchFunction?: FetchLike;
  readonly apiBaseUrl?: string;
}

interface GateCheck {
  readonly id: string;
  readonly status: 'pass';
  readonly message: string;
}

export interface PrivateRepositoryGateReport {
  readonly schema_version: 1;
  readonly gate_id: 'private-github-roundtrip.v1';
  readonly status: 'pass';
  readonly measured_at: string;
  readonly subject: {
    readonly repository_fingerprint: string;
    readonly branch_fingerprint: string;
    readonly final_head_fingerprint: string;
  };
  readonly conditions: {
    readonly disposable_repository_confirmed: true;
    readonly source_material: 'built-in-synthetic-only';
    readonly secret_source: 'owner-only-regular-file';
    readonly mutations_performed: boolean;
    readonly capture_state: 'committed' | 'already_present';
    readonly bootstrap_state: 'initialized' | 'already_initialized';
    readonly cache_recovery: 'fresh-ephemeral-directory';
  };
  readonly checks: readonly GateCheck[];
}

export async function runPrivateRepositoryGate(
  options: PrivateRepositoryGateOptions,
): Promise<PrivateRepositoryGateReport> {
  assertGateInputs(options);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-private-gate-'));
  let application: GitHubApplication | undefined;
  try {
    application = createApplication(options, join(temporaryDirectory, 'first-cache'));
    const diagnostics = await application.repository.diagnostics();
    assertPrivateWritableRepository(diagnostics);

    let bootstrapState: 'initialized' | 'already_initialized';
    let captureState: 'committed' | 'already_present';
    const head = diagnostics.head;
    const initialized = diagnostics.initialized === true;
    if (!initialized && head !== null) {
      throw nonDisposableRepositoryError();
    }

    if (initialized) {
      const snapshot = await application.repository.snapshot();
      const state = disposableSnapshotState(snapshot);
      if (state === 'unrelated-content') throw nonDisposableRepositoryError();
      const bootstrap = await application.repository.bootstrap();
      bootstrapState = bootstrap.status;
      captureState = state === 'probe-present' ? 'already_present' : await captureProbe(application);
    } else {
      const bootstrap = await application.repository.bootstrap();
      bootstrapState = bootstrap.status;
      captureState = await captureProbe(application);
    }

    application.close();
    application = undefined;

    const recovered = createApplication(options, join(temporaryDirectory, 'recovery-cache'));
    application = recovered;
    const recoveredEntry = await recovered.service.get(PROBE_ENTRY_ID);
    assertRecoveredEntry(recoveredEntry);
    const search = await recovered.service.search({ query: 'revision bound update conflict' });
    if (Number(search.result_count) < 1) {
      throw new AppError(
        'GITHUB_RESPONSE_INVALID',
        'The synthetic probe could not be found after cache-free recovery.',
      );
    }
    const status = await recovered.service.repositoryStatus();
    if (status.health !== 'healthy' || typeof status.repository_head !== 'string') {
      throw new AppError(
        'GITHUB_RESPONSE_INVALID',
        'The recovered repository did not report a healthy canonical state.',
      );
    }
    const recoveredDiagnostics = status.diagnostics;
    if (!isRecord(recoveredDiagnostics) || typeof recoveredDiagnostics.branch !== 'string') {
      throw new AppError('GITHUB_RESPONSE_INVALID', 'The recovered branch was not reported.');
    }

    return {
      schema_version: 1,
      gate_id: 'private-github-roundtrip.v1',
      status: 'pass',
      measured_at: new Date().toISOString(),
      subject: {
        repository_fingerprint: fingerprint(options.repositorySlug),
        branch_fingerprint: fingerprint(recoveredDiagnostics.branch),
        final_head_fingerprint: fingerprint(status.repository_head),
      },
      conditions: {
        disposable_repository_confirmed: true,
        source_material: 'built-in-synthetic-only',
        secret_source: 'owner-only-regular-file',
        mutations_performed: captureState === 'committed' || bootstrapState === 'initialized',
        capture_state: captureState,
        bootstrap_state: bootstrapState,
        cache_recovery: 'fresh-ephemeral-directory',
      },
      checks: [
        pass('explicit-disposable-confirmation', 'The exact target slug was confirmed for destructive test use.'),
        pass('repository-private', 'GitHub reported a private repository.'),
        pass('contents-write-permission', 'GitHub reported direct contents write permission.'),
        pass('disposable-boundary', 'No unrelated canonical knowledge was present.'),
        pass('bootstrap', 'Repository bootstrap and schema compatibility passed.'),
        pass(
          'approval-bound-capture',
          captureState === 'committed'
            ? 'The synthetic capture required approval and committed the approved digest.'
            : 'The exact previously approved synthetic probe was already present.',
        ),
        pass('cold-ssot-recovery', 'A new application rebuilt state from GitHub with an empty cache.'),
        pass('read-after-recovery', 'The synthetic entry and evidence were readable after recovery.'),
        pass('search-after-recovery', 'Search found the synthetic entry after recovery.'),
      ],
    };
  } finally {
    application?.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export function privateRepositoryGateErrorReport(error: unknown): {
  readonly schema_version: 1;
  readonly gate_id: 'private-github-roundtrip.v1';
  readonly status: 'fail';
  readonly error: { readonly code: string; readonly remediation: string };
} {
  return {
    schema_version: 1,
    gate_id: 'private-github-roundtrip.v1',
    status: 'fail',
    error: {
      code: error instanceof AppError ? error.code : 'INTERNAL_ERROR',
      remediation:
        'Review the disposable-repository confirmation, private repository state, PAT file permissions, and GitHub write access. No raw error or credential value is included.',
    },
  };
}

function createApplication(
  options: PrivateRepositoryGateOptions,
  cacheDirectory: string,
): GitHubApplication {
  return createGitHubApplication({
    config: createDefaultConfig(options.repositorySlug, 'always'),
    tokenFile: options.tokenFile,
    ...(options.branch === undefined ? {} : { branch: options.branch }),
    ...(options.fetchFunction === undefined ? {} : { fetchFunction: options.fetchFunction }),
    ...(options.apiBaseUrl === undefined ? {} : { apiBaseUrl: options.apiBaseUrl }),
    cacheDirectory,
  });
}

async function captureProbe(application: GitHubApplication): Promise<'committed'> {
  const proposal = await application.service.capture({
    entry: probeEntry(),
    evidenceCards: [probeEvidence()],
    portabilityAttestation: {
      privateContextInfluenced: false,
      independentOfSourceContext: true,
      organizationSpecificFactsRemoved: true,
      justification:
        'The release-gate claim and reproduction use only built-in synthetic data that is independent of any private work context.',
    },
    sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
    idempotencyKey: 'private-github-roundtrip-capture-v1',
  });
  if (
    proposal.status !== 'approval_required' ||
    typeof proposal.proposal_id !== 'string' ||
    typeof proposal.proposal_digest !== 'string' ||
    typeof proposal.base_head !== 'string'
  ) {
    throw new AppError('APPROVAL_REQUIRED', 'The synthetic capture did not require explicit approval.');
  }
  const committed = await application.service.applyProposal({
    proposalId: proposal.proposal_id,
    proposalDigest: proposal.proposal_digest,
    idempotencyKey: 'private-github-roundtrip-apply-v1',
    expectedHead: proposal.base_head,
  });
  if (committed.status !== 'committed') {
    throw new AppError('GITHUB_API_ERROR', 'The approved synthetic capture was not committed.');
  }
  return 'committed';
}

function assertGateInputs(options: PrivateRepositoryGateOptions): void {
  createDefaultConfig(options.repositorySlug);
  if (options.confirmDisposableRepository !== options.repositorySlug) {
    throw new AppError(
      'CONFIG_INVALID',
      'The disposable repository confirmation must exactly match the target repository.',
      false,
      'Pass --confirm-disposable-repository with the same owner/name value.',
    );
  }
  if (!isAbsolute(options.tokenFile)) {
    throw new AppError(
      'CONFIG_INVALID',
      'The private repository gate requires an absolute token file path.',
    );
  }
}

function assertPrivateWritableRepository(diagnostics: Record<string, unknown>): void {
  if (diagnostics.private !== true) {
    throw new AppError('CONFIG_INVALID', 'The private repository gate rejects public repositories.');
  }
  if (diagnostics.write_permission_reported !== true) {
    throw new AppError(
      'PERMISSION_DENIED',
      'GitHub did not report direct contents write permission for the gate repository.',
    );
  }
}

function disposableSnapshotState(
  snapshot: RepositorySnapshot,
): 'empty-managed-repository' | 'probe-present' | 'unrelated-content' {
  const regressionCases = snapshot.regressionCases ?? [];
  const [entry] = snapshot.entries;
  const [evidence] = snapshot.evidence;
  if (
    snapshot.entries.length === 0 &&
    snapshot.evidence.length === 0 &&
    snapshot.reviews.length === 0 &&
    regressionCases.length === 0
  ) {
    return 'empty-managed-repository';
  }
  if (
    snapshot.entries.length === 1 &&
    snapshot.evidence.length === 1 &&
    snapshot.reviews.length === 0 &&
    regressionCases.length === 0 &&
    entry !== undefined &&
    evidence !== undefined &&
    serializeKnowledgeEntry(entry) === serializeKnowledgeEntry(probeEntry()) &&
    serializeEvidenceCard(evidence) === serializeEvidenceCard(probeEvidence())
  ) {
    return 'probe-present';
  }
  return 'unrelated-content';
}

function assertRecoveredEntry(result: Record<string, unknown>): void {
  if (!isRecord(result.entry) || !isRecord(result.entry.frontmatter)) {
    throw new AppError('GITHUB_RESPONSE_INVALID', 'The recovered synthetic entry was malformed.');
  }
  if (result.entry.frontmatter.id !== PROBE_ENTRY_ID) {
    throw new AppError('GITHUB_RESPONSE_INVALID', 'The recovered synthetic entry ID did not match.');
  }
  if (!Array.isArray(result.evidence) || result.evidence.length !== 1) {
    throw new AppError('GITHUB_RESPONSE_INVALID', 'The recovered synthetic evidence was missing.');
  }
}

function nonDisposableRepositoryError(): AppError {
  return new AppError(
    'CONFIG_INVALID',
    'The private repository gate found unrelated content and refused to write.',
    false,
    'Use a new empty private repository dedicated to this gate.',
  );
}

function pass(id: string, message: string): GateCheck {
  return { id, status: 'pass', message };
}

function fingerprint(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function probeEntry(): KnowledgeEntry {
  return {
    frontmatter: {
      schema_version: 2,
      id: PROBE_ENTRY_ID,
      title: 'Revision-bound updates in a disposable repository',
      aliases: ['revision bound update probe'],
      knowledge_type: 'mechanism',
      status: 'verified',
      confidence: 'high',
      volatility: 'low',
      created_at: PROBE_TIMESTAMP,
      updated_at: PROBE_TIMESTAMP,
      verified_at: PROBE_TIMESTAMP,
      version_scope: [{ system: 'synthetic revision store', constraint: 'gate model version 1' }],
      derivation: 'synthetic-reproduction',
      tags: ['concurrency', 'gate-probe'],
      relations: [],
      evidence_ids: [PROBE_EVIDENCE_ID],
      supersedes: [],
      superseded_by: [],
    },
    markdownBody: `# Revision-bound updates in a disposable repository

## Summary
A revision-bound update carries the version observed by its writer. The store accepts the update only while that revision remains current. A stale writer receives an explicit conflict instead of silently replacing newer state.

## Problem
Independent writers can otherwise replace each other's changes after observing the same initial state.

## Definition
A conditional update succeeds only when its expected revision equals the repository's current revision.

## How it works
Each writer records a revision, prepares a value, and submits both values as one conditional operation.

## Technical significance
The precondition converts a silent lost update into a visible and recoverable coordination event.

## When to use it
Use revision checks when multiple independent writers can update the same versioned logical record.

## When not to use it
Avoid the additional protocol when one serialized writer exclusively owns every possible mutation.

## Trade-offs and alternatives
Conflicts require rereading and rebuilding work; explicit locking is an alternative under sustained contention.

## Independent example
Origin: independently-authored-synthetic
Example kind: conceptual

### Synthetic scenario
A disposable revision cell starts at revision four and two synthetic writers independently observe that value.

### Example
Writer One proposes amber and Writer Two proposes violet, with both updates carrying expected revision four.

### Expected result
Exactly one update advances the cell to revision five, while the stale update reports a conflict and changes nothing.

### How to verify
Procedure: apply both proposals sequentially to an isolated compare-and-swap model initialized at revision four.
Pass condition: exactly one proposal succeeds, the revision becomes five, and the rejected proposal changes no value.

## Failure modes and misconceptions
Retrying the same stale payload without rereading can repeat conflicts or apply an obsolete decision.

## Verification and evidence
Evidence ${PROBE_EVIDENCE_ID} records the independent synthetic two-writer exercise and its observed result.

## Related knowledge
Compare-and-swap, entity tags, and conditional references use the same expected-version principle.

## Revision notes
This built-in synthetic probe exists only to validate a disposable private repository integration gate.`,
  };
}

function probeEvidence(): EvidenceCard {
  return {
    frontmatter: {
      schema_version: 1,
      id: PROBE_EVIDENCE_ID,
      title: 'Disposable revision conflict experiment',
      evidence_type: 'reproducible-experiment',
      created_at: PROBE_TIMESTAMP,
      updated_at: PROBE_TIMESTAMP,
      version_scope: [{ system: 'synthetic revision store', constraint: 'gate model version 1' }],
      supports_claims: [PROBE_CLAIM],
      environment: [{ system: 'isolated in-memory model', constraint: 'single process' }],
      result: 'passed',
    },
    markdownBody: `# Disposable revision conflict experiment

## Problem
Two synthetic writers can silently replace one another if their update does not carry an expected revision.

## Claims supported
${PROBE_CLAIM}

## Synthetic setup
An isolated revision cell begins at revision four with a neutral synthetic value and no external dependencies.

## Procedure
Two independent proposals read revision four, then submit distinct values using the same expected revision.

## Expected result
One proposal succeeds, the cell advances to revision five, and the other proposal is rejected as stale.

## Observed result
The first proposal advanced the revision and the second returned a conflict without replacing the stored value.

## Interpretation
The result demonstrates the safety property of a revision precondition in this bounded synthetic model.

## Limitations
The exercise does not represent distributed latency, ambiguous acknowledgements, retries, or storage failures.

## Revision notes
This independently authored fixture is restricted to disposable private repository integration testing.`,
  };
}
