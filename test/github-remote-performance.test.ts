import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { GitHubRestClient } from '../src/adapters/github/github-rest-client.js';
import { GitHubKnowledgeRepository } from '../src/adapters/github/github-knowledge-repository.js';
import { measureGitHubRemotePerformance } from '../src/evaluation/github-remote-performance.js';
import type { Clock } from '../src/ports/clock.js';
import { FakeGitHub } from './fake-github.js';
import { validEntry, validEvidence } from './fixtures.js';

class TestClock implements Clock {
  public now(): Date {
    return new Date('2026-08-21T12:00:00.000Z');
  }
}

describe('GitHub remote performance evaluation', () => {
  it('measures cold and warm read-only paths without exposing repository data', async () => {
    const fake = new FakeGitHub();
    const repository = new GitHubKnowledgeRepository(
      new GitHubRestClient(
        'owner/knowledge',
        () => Promise.resolve('github_pat_test_secret_1234567890'),
        fake.fetch,
      ),
      undefined,
      new TestClock(),
    );
    await repository.bootstrap();
    const head = await repository.currentHead();
    if (head === undefined) throw new Error('Expected a bootstrap head.');
    await repository.commitUpsert(
      head,
      validEntry(),
      {
        operationId: 'remote-performance-fixture',
        idempotencyKey: 'remote-performance-fixture',
        riskLevel: 'low',
      },
      [validEvidence()],
    );

    const directory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-github-performance-test-'));
    const tokenFile = join(directory, 'github-pat');
    const token = 'github_pat_remote_performance_test_1234567890';
    await writeFile(tokenFile, token, { mode: 0o600 });
    await chmod(tokenFile, 0o600);
    const requestCountBefore = fake.requests.length;

    try {
      const report = await measureGitHubRemotePerformance({
        repositorySlug: 'owner/knowledge',
        tokenFile,
        fetchFunction: fake.fetch,
        runs: 5,
        warmupRuns: 1,
      });

      expect(report).toMatchObject({
        conditions: {
          mutations_performed: false,
          cache: 'ephemeral-local',
          query_returned_result: true,
        },
        operations: {
          cold_search: { samples: 1 },
          warm_search: { samples: 5 },
          repository_status: { samples: 1 },
        },
      });
      expect(report.operations.warm_search.github_requests_per_operation.p50_ms).toBeGreaterThan(0);
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain('owner/knowledge');
      expect(serialized).not.toContain(token);
      expect(serialized).not.toContain(validEntry().frontmatter.title);
      expect(fake.requests.slice(requestCountBefore).every((request) => request.method === 'GET')).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
