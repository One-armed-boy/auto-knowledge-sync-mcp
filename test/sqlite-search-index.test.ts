import { chmod, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

import {
  SqliteSearchIndex,
  sqliteCachePath,
} from '../src/adapters/sqlite/sqlite-search-index.js';
import { createDefaultConfig } from '../src/adapters/config/config.js';
import { createGitHubApplication } from '../src/composition-root.js';
import type { KnowledgeEntry } from '../src/domain/types.js';
import { FakeGitHub } from './fake-github.js';
import {
  COMPLETE_BODY,
  validEntry,
  validEvidence,
  validPortabilityAttestation,
} from './fixtures.js';

const openIndexes: SqliteSearchIndex[] = [];

afterEach(() => {
  for (const index of openIndexes) index.close();
  openIndexes.length = 0;
});

describe('SQLite FTS5 search index', () => {
  it('persists section-level lexical search with title and alias explanations', async () => {
    const path = await temporaryDatabasePath();
    const index = track(new SqliteSearchIndex(path));
    const entry = validEntry({ aliases: ['conditional revision guard'] });

    await index.sync('head-a', [entry]);

    const aliasHits = await index.search({
      query: 'conditional revision guard',
      limit: 5,
      statuses: ['verified'],
    });
    expect(aliasHits[0]).toMatchObject({
      entryId: entry.frontmatter.id,
      title: entry.frontmatter.title,
      status: 'verified',
    });
    expect(aliasHits[0]?.whyRetrieved).toContain('lexical:fts5-bm25');
    expect(aliasHits[0]?.whyRetrieved).toContain('alias:exact');
    const sectionHits = await index.search({
      query: 'reconciliation',
      limit: 5,
      statuses: ['verified'],
    });
    expect(sectionHits[0]).toMatchObject({ entryId: entry.frontmatter.id });
    expect(sectionHits[0]?.whyRetrieved).toContain('section:How it works');
    expect(index.state()).toEqual({ head: 'head-a', documents: 1, fresh: true });
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    index.close();
    const reopened = track(new SqliteSearchIndex(path));
    expect(reopened.state()).toEqual({ head: 'head-a', documents: 1, fresh: true });
  });

  it('filters lifecycle status and treats punctuation as data instead of MATCH syntax', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const disputed = entryWith({
      id: '018f1e50-7a2b-7c3d-8e4f-5123456789ab',
      title: 'Reconciliation queue behavior',
      status: 'disputed',
    });
    await index.sync('head-b', [validEntry(), disputed]);

    await expect(
      index.search({ query: 'reconciliation', limit: 5, statuses: ['verified'] }),
    ).resolves.toHaveLength(1);
    await expect(
      index.search({ query: 'reconciliation', limit: 5, statuses: ['disputed'] }),
    ).resolves.toMatchObject([{ entryId: disputed.frontmatter.id }]);
    await expect(
      index.search({ query: '"reconciliation" OR (queue*):', limit: 5, statuses: ['disputed'] }),
    ).resolves.toHaveLength(1);
  });

  it('applies type, version, freshness, lifecycle, and intent policy before returning hits', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const stale = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-8123456789ab',
      title: 'Stale failure mechanism',
      knowledge_type: 'failure-mode',
      volatility: 'high',
      verified_at: '2026-01-01T00:00:00.000Z',
    });
    const versioned = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-9123456789ab',
      title: 'Runtime version mechanism',
      version_scope: [{ system: 'runtime', constraint: '>=2' }],
    });
    const deprecated = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-a123456789ab',
      title: 'Deprecated concurrency mechanism',
      status: 'deprecated',
    });
    const legacyConstraint = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-a223456789ab',
      title: 'Legacy MySQL version mechanism',
      version_scope: [{ system: 'MySQL', constraint: '8.0 and later' }],
    });
    await index.sync('policy-head', [validEntry(), stale, versioned, deprecated, legacyConstraint]);

    const filtered = await index.search({
      query: 'optimistic concurrency',
      limit: 10,
      statuses: ['verified', 'provisional', 'disputed'],
      knowledgeTypes: ['failure-mode'],
      asOf: '2026-08-20T00:00:00.000Z',
      intent: 'troubleshoot',
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({
      entryId: stale.frontmatter.id,
      stale: true,
      versionCompatible: null,
    });
    expect(filtered[0]?.whyRetrieved).toContain('type:failure-mode');
    expect(filtered[0]?.whyRetrieved.some((reason) => reason.startsWith('stale:freshness:'))).toBe(
      true,
    );

    const incompatible = await index.search({
      query: 'optimistic concurrency',
      limit: 10,
      statuses: ['verified'],
      versionContext: [{ system: 'runtime', version: '1' }],
      asOf: '2026-08-20T00:00:00.000Z',
    });
    expect(incompatible.some((hit) => hit.entryId === versioned.frontmatter.id)).toBe(false);

    const compatible = await index.search({
      query: 'optimistic concurrency',
      limit: 10,
      statuses: ['verified'],
      versionContext: [{ system: 'runtime', version: '2' }],
      asOf: '2026-08-20T00:00:00.000Z',
    });
    expect(compatible.find((hit) => hit.entryId === versioned.frontmatter.id)).toMatchObject({
      versionCompatible: true,
      versionReason: 'version:compatible:runtime@2',
    });

    const legacyUnknown = await index.search({
      query: 'optimistic concurrency',
      limit: 10,
      statuses: ['verified'],
      versionContext: [{ system: 'MySQL', version: '8.4.0' }],
      asOf: '2026-08-20T00:00:00.000Z',
    });
    expect(
      legacyUnknown.find((hit) => hit.entryId === legacyConstraint.frontmatter.id),
    ).toMatchObject({
      versionCompatible: null,
      versionReason: 'version:unknown-constraint:mysql',
    });

    const withDeprecated = await index.search({
      query: 'optimistic concurrency',
      limit: 10,
      statuses: ['verified'],
      includeDeprecated: true,
      asOf: '2026-08-20T00:00:00.000Z',
    });
    expect(withDeprecated.some((hit) => hit.entryId === deprecated.frontmatter.id)).toBe(true);
  });

  it('expands bounded typed relations into contradiction, alternative, and related lanes', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const alternative = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-b123456789ab',
      title: 'Pessimistic locking alternative',
      version_scope: [{ system: 'MySQL', constraint: '8.0 and later' }],
    });
    const contradiction = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-c123456789ab',
      title: 'Blind overwrite counterclaim',
      status: 'disputed',
    });
    const incoming = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-d123456789ab',
      title: 'Conditional update implementation',
      relations: [{ type: 'implements', target_id: validEntry().frontmatter.id }],
    });
    const deprecated = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-e123456789ab',
      title: 'Deprecated overwrite pattern',
      status: 'deprecated',
    });
    const supersededTarget = entryWithMetadata({
      id: '018f1e50-7a2b-7c3d-8e4f-f123456789ab',
      title: 'Earlier conditional update guidance',
    });
    const seed = validEntry({
      relations: [
        { type: 'alternative-to', target_id: alternative.frontmatter.id },
        { type: 'contradicts', target_id: contradiction.frontmatter.id },
        { type: 'related-to', target_id: deprecated.frontmatter.id },
      ],
      supersedes: [supersededTarget.frontmatter.id],
    });
    await index.sync('relation-head', [
      seed,
      alternative,
      contradiction,
      incoming,
      deprecated,
      supersededTarget,
    ]);
    const query = {
      query: 'optimistic concurrency',
      limit: 8,
      statuses: ['verified', 'disputed'] as const,
      includeContradictions: true,
      asOf: '2026-08-20T00:00:00.000Z',
    } as const;

    const expanded = await index.expandRelations([seed.frontmatter.id], query);

    expect(expanded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entryId: contradiction.frontmatter.id,
          relationType: 'contradicts',
          direction: 'outbound',
          lane: 'contradictions',
        }),
        expect.objectContaining({
          entryId: alternative.frontmatter.id,
          relationType: 'alternative-to',
          direction: 'outbound',
          lane: 'alternatives',
        }),
        expect.objectContaining({
          entryId: incoming.frontmatter.id,
          relationType: 'implements',
          direction: 'inbound',
          lane: 'related',
        }),
        expect.objectContaining({
          entryId: supersededTarget.frontmatter.id,
          relationType: 'supersedes',
          direction: 'outbound',
          lane: 'related',
        }),
      ]),
    );
    expect(expanded.some((hit) => hit.entryId === deprecated.frontmatter.id)).toBe(false);

    const legacyRelation = await index.expandRelations([seed.frontmatter.id], {
      ...query,
      versionContext: [{ system: 'MySQL', version: '8.4.0' }],
    });
    expect(
      legacyRelation.find((hit) => hit.entryId === alternative.frontmatter.id),
    ).toMatchObject({
      versionCompatible: null,
      versionReason: 'version:unknown-constraint:mysql',
    });

    const betweenSeeds = await index.expandRelations(
      [seed.frontmatter.id, contradiction.frontmatter.id],
      query,
    );
    expect(
      betweenSeeds.filter(
        (hit) =>
          hit.lane === 'contradictions' && hit.entryId === contradiction.frontmatter.id,
      ),
    ).toHaveLength(1);

    const withoutContradictions = await index.expandRelations([seed.frontmatter.id], {
      ...query,
      includeContradictions: false,
    });
    expect(withoutContradictions.some((hit) => hit.lane === 'contradictions')).toBe(false);
  });

  it('keeps the previous complete index when a replacement transaction fails', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const original = validEntry();
    await index.sync('stable-head', [original]);

    expect(() => index.sync('broken-head', [original, original])).toThrow();

    expect(index.state()).toEqual({ head: 'stable-head', documents: 1, fresh: true });
    await expect(
      index.search({ query: 'optimistic concurrency', limit: 5, statuses: ['verified'] }),
    ).resolves.toMatchObject([{ entryId: original.frontmatter.id }]);
  });

  it('updates only changed entries and preserves unrelated sections', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const original = validEntry();
    const unrelated = entryWith({
      id: '018f1e50-7a2b-7c3d-8e4f-6123456789ab',
      title: 'Independent queue mechanics',
      status: 'verified',
    });
    await index.sync('head-before', [original, unrelated]);
    const revised = {
      ...original,
      markdownBody: COMPLETE_BODY.replace(
        'Optimistic concurrency for repository writes',
        'Conditional write reconciliation',
      ),
    };

    await index.syncIncremental(
      'head-after',
      [revised, unrelated],
      ['knowledge/mechanisms/optimistic-concurrency.md'],
      [
        { entryId: original.frontmatter.id, entry: null },
        { entryId: revised.frontmatter.id, entry: revised },
      ],
    );

    const revisedHits = await index.search({
      query: 'conditional write reconciliation',
      limit: 5,
      statuses: ['verified'],
    });
    expect(revisedHits.some((hit) => hit.entryId === original.frontmatter.id)).toBe(true);
    const unrelatedHits = await index.search({
      query: 'independent queue mechanics',
      limit: 5,
      statuses: ['verified'],
    });
    expect(unrelatedHits.some((hit) => hit.entryId === unrelated.frontmatter.id)).toBe(true);
    expect(index.state()).toEqual({ head: 'head-after', documents: 2, fresh: true });
  });

  it('advances the index head for non-knowledge changes without rewriting documents', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const entry = validEntry();
    await index.sync('head-before', [entry]);

    await index.syncIncremental('head-after', [entry], ['INDEX.md'], []);

    expect(index.state()).toEqual({ head: 'head-after', documents: 1, fresh: true });
    await expect(
      index.search({ query: 'optimistic concurrency', limit: 5, statuses: ['verified'] }),
    ).resolves.toMatchObject([{ entryId: entry.frontmatter.id }]);
  });

  it('rolls back an incremental replacement when the new entry is invalid', async () => {
    const index = track(new SqliteSearchIndex(':memory:'));
    const original = validEntry();
    await index.sync('head-before', [original]);
    const invalid = validEntry({
      relations: [
        { type: 'related-to', target_id: '018f1e50-7a2b-7c3d-8e4f-7123456789ab' },
        { type: 'related-to', target_id: '018f1e50-7a2b-7c3d-8e4f-7123456789ab' },
      ],
    });

    expect(() =>
      index.syncIncremental(
        'head-after',
        [invalid],
        ['knowledge/mechanisms/optimistic-concurrency.md'],
        [{ entryId: original.frontmatter.id, entry: invalid }],
      ),
    ).toThrow();

    expect(index.state()).toEqual({ head: 'head-before', documents: 1, fresh: true });
    await expect(
      index.search({ query: 'optimistic concurrency', limit: 5, statuses: ['verified'] }),
    ).resolves.toMatchObject([{ entryId: original.frontmatter.id }]);
  });

  it('rebuilds a corrupt disposable cache and derives stable repository namespaces', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-sqlite-'));
    const path = sqliteCachePath(directory, 'owner/knowledge', 'main');
    expect(path).toBe(sqliteCachePath(directory, 'owner/knowledge', 'main'));
    expect(path).not.toBe(sqliteCachePath(directory, 'owner/knowledge', 'release'));
    await writeFile(path, 'not a sqlite database', { mode: 0o600 });
    await chmod(path, 0o600);

    const index = track(new SqliteSearchIndex(path));
    expect(index.state()).toEqual({ head: 'uninitialized', documents: 0, fresh: false });
    await index.sync('recovered-head', [validEntry()]);
    expect(index.state()).toMatchObject({ head: 'recovered-head', documents: 1 });
    expect((await readFile(path)).subarray(0, 15).toString()).toBe('SQLite format 3');
  });

  it('rebuilds instead of migrating an incompatible derived-cache schema', async () => {
    const path = await temporaryDatabasePath();
    const original = track(new SqliteSearchIndex(path));
    await original.sync('old-head', [validEntry()]);
    original.close();
    const database = new DatabaseSync(path);
    database.exec('PRAGMA user_version = 999');
    database.close();

    const rebuilt = track(new SqliteSearchIndex(path));

    expect(rebuilt.state()).toEqual({ head: 'uninitialized', documents: 0, fresh: false });
  });

  it('marks a semantically incomplete cache stale before HEAD reuse', async () => {
    const path = await temporaryDatabasePath();
    const index = track(new SqliteSearchIndex(path));
    await index.sync('head-before', [validEntry()]);
    index.close();
    const database = new DatabaseSync(path);
    database.exec('DELETE FROM entries');
    database.close();

    const reopened = track(new SqliteSearchIndex(path));

    expect(reopened.state()).toEqual({ head: 'head-before', documents: 1, fresh: false });
  });

  it('is the default GitHub application index without adding mandatory setup', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-composition-'));
    const tokenFile = join(directory, 'github-pat');
    await writeFile(tokenFile, 'github_pat_synthetic_test_token_1234567890', { mode: 0o600 });
    const fake = new FakeGitHub();
    const application = createGitHubApplication({
      config: createDefaultConfig('owner/knowledge', 'never'),
      tokenFile,
      fetchFunction: fake.fetch,
      cacheDirectory: directory,
    });
    try {
      await application.repository.bootstrap();
      await application.service.capture({
        entry: validEntry(),
        evidenceCards: [validEvidence()],
        portabilityAttestation: validPortabilityAttestation(),
        sourceContext: { containedSourceCode: false, privateComparisonFragments: [] },
        idempotencyKey: 'sqlite-production-composition',
      });
      await expect(
        application.service.search({ query: 'optimistic concurrency' }),
      ).resolves.toMatchObject({ result_count: 1 });
      expect(application.searchIndex.state()).toMatchObject({ documents: 1, fresh: true });
      expect(application.searchIndex.databasePath).toBe(
        sqliteCachePath(directory, 'owner/knowledge'),
      );
    } finally {
      application.close();
    }
  });
});

function track(index: SqliteSearchIndex): SqliteSearchIndex {
  openIndexes.push(index);
  return index;
}

async function temporaryDatabasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'auto-knowledge-sync-sqlite-'));
  return join(directory, 'search.sqlite');
}

function entryWith(
  overrides: Pick<KnowledgeEntry['frontmatter'], 'id' | 'title' | 'status'>,
): KnowledgeEntry {
  return {
    ...validEntry(),
    frontmatter: {
      ...validEntry().frontmatter,
      ...overrides,
    },
    markdownBody: COMPLETE_BODY.replace(
      'Optimistic concurrency for repository writes',
      overrides.title,
    ),
  };
}

function entryWithMetadata(
  overrides: Partial<KnowledgeEntry['frontmatter']> &
    Pick<KnowledgeEntry['frontmatter'], 'id' | 'title'>,
): KnowledgeEntry {
  const base = validEntry();
  return {
    ...base,
    frontmatter: { ...base.frontmatter, ...overrides },
    markdownBody: COMPLETE_BODY.replace(
      'Optimistic concurrency for repository writes',
      overrides.title,
    ),
  };
}
