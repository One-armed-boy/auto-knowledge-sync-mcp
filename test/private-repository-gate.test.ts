import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { GitHubKnowledgeRepository } from '../src/adapters/github/github-knowledge-repository.js';
import { GitHubRestClient, GITHUB_API_VERSION } from '../src/adapters/github/github-rest-client.js';
import { AppError } from '../src/domain/errors.js';
import {
  privateRepositoryGateErrorReport,
  runPrivateRepositoryGate,
} from '../src/evaluation/private-repository-gate.js';
import type { Clock } from '../src/ports/clock.js';
import { FakeGitHub } from './fake-github.js';
import { validEntry, validEvidence } from './fixtures.js';

class TestClock implements Clock {
  public now(): Date {
    return new Date('2026-08-21T12:00:00.000Z');
  }
}

describe('private GitHub repository gate', () => {
  it('publishes a strict machine-readable pass/fail report contract', async () => {
    const schema = JSON.parse(
      await readFile(
        new URL('../spec/schemas/private-repository-gate-report.schema.json', import.meta.url),
        'utf8',
      ),
    ) as { oneOf?: readonly unknown[]; $defs?: { passReport?: unknown; failReport?: unknown } };
    expect(schema.oneOf).toHaveLength(2);
    expect(schema.$defs?.passReport).toBeDefined();
    expect(schema.$defs?.failReport).toBeDefined();
  });

  it('proves approval, atomic capture, cold recovery, and idempotent re-verification', async () => {
    const fake = new FakeGitHub();
    await withTokenFile(async (tokenFile, token) => {
      const first = await runPrivateRepositoryGate({
        repositorySlug: 'owner/knowledge',
        tokenFile,
        confirmDisposableRepository: 'owner/knowledge',
        fetchFunction: fake.fetch,
      });

      expect(first).toMatchObject({
        status: 'pass',
        conditions: {
          mutations_performed: true,
          capture_state: 'committed',
          bootstrap_state: 'initialized',
          cache_recovery: 'fresh-ephemeral-directory',
        },
      });
      expect(first.checks).toHaveLength(9);
      expect(first.checks.map((check) => check.status)).toEqual(Array(9).fill('pass'));
      expect(fake.requests.some((request) => request.method === 'PATCH')).toBe(true);
      expect(fake.requests.every((request) => request.authorized)).toBe(true);
      expect(fake.requests.every((request) => request.apiVersion === GITHUB_API_VERSION)).toBe(true);

      const serialized = JSON.stringify(first);
      expect(serialized).not.toContain('owner/knowledge');
      expect(serialized).not.toContain(token);
      expect(serialized).not.toContain(tokenFile);
      expect(serialized).not.toContain('Revision-bound updates');

      const commitCount = fake.commits.size;
      const head = fake.ref;
      const second = await runPrivateRepositoryGate({
        repositorySlug: 'owner/knowledge',
        tokenFile,
        confirmDisposableRepository: 'owner/knowledge',
        fetchFunction: fake.fetch,
      });
      expect(second).toMatchObject({
        status: 'pass',
        conditions: {
          mutations_performed: false,
          capture_state: 'already_present',
          bootstrap_state: 'already_initialized',
        },
      });
      expect(fake.commits.size).toBe(commitCount);
      expect(fake.ref).toBe(head);
    });
  });

  it('refuses an initialized repository containing unrelated knowledge without writing', async () => {
    const fake = new FakeGitHub();
    await withTokenFile(async (tokenFile) => {
      const repository = new GitHubKnowledgeRepository(
        new GitHubRestClient('owner/knowledge', () => Promise.resolve('test-token'), fake.fetch),
        undefined,
        new TestClock(),
      );
      const bootstrap = await repository.bootstrap();
      await repository.commitUpsert(
        bootstrap.head,
        validEntry(),
        {
          operationId: 'unrelated-entry',
          idempotencyKey: 'unrelated-entry',
          riskLevel: 'low',
        },
        [validEvidence()],
      );
      const commitCount = fake.commits.size;
      const head = fake.ref;

      await expect(
        runPrivateRepositoryGate({
          repositorySlug: 'owner/knowledge',
          tokenFile,
          confirmDisposableRepository: 'owner/knowledge',
          fetchFunction: fake.fetch,
        }),
      ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
      expect(fake.commits.size).toBe(commitCount);
      expect(fake.ref).toBe(head);
    });
  });

  it('requires an exact disposable-repository confirmation before any GitHub request', async () => {
    const fake = new FakeGitHub();
    await withTokenFile(async (tokenFile) => {
      await expect(
        runPrivateRepositoryGate({
          repositorySlug: 'owner/knowledge',
          tokenFile,
          confirmDisposableRepository: 'owner/different',
          fetchFunction: fake.fetch,
        }),
      ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
      expect(fake.requests).toHaveLength(0);
    });
  });

  it('returns a bounded error envelope without raw error, repository, or credential material', () => {
    const report = privateRepositoryGateErrorReport(
      new AppError(
        'CONFIG_INVALID',
        'owner/knowledge /private/path github_pat_sensitive_value',
      ),
    );
    const serialized = JSON.stringify(report);
    expect(report).toMatchObject({ status: 'fail', error: { code: 'CONFIG_INVALID' } });
    expect(serialized).not.toContain('owner/knowledge');
    expect(serialized).not.toContain('/private/path');
    expect(serialized).not.toContain('github_pat_sensitive_value');
  });
});

async function withTokenFile(
  action: (tokenFile: string, token: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-private-gate-test-'));
  const tokenFile = join(directory, 'github-pat');
  const token = 'github_pat_private_gate_test_1234567890';
  await writeFile(tokenFile, token, { mode: 0o600 });
  await chmod(tokenFile, 0o600);
  try {
    await action(tokenFile, token);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
