import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';

import type {
  DatabaseSync,
  DatabaseSyncOptions,
  SQLInputValue,
  StatementSync,
} from 'node:sqlite';

import type {
  Confidence,
  KnowledgeEntry,
  KnowledgeRelation,
  KnowledgeStatus,
  RelationSearchHit,
  SearchHit,
  SearchQuery,
  Volatility,
} from '../../domain/types.js';
import {
  assessLifecycle,
  confidenceMultiplier,
  effectiveStatuses,
  intentBoost,
  intentReason,
  isRelationAllowed,
  isSearchEligible,
  lifecycleMultiplier,
  MAX_RELATION_HITS,
  MAX_RELATIONS_PER_SEED,
  projectedRelations,
  relationLane,
  relationWeight,
  statusMultiplier,
} from '../../domain/search-policy.js';
import type {
  IncrementalSearchIndex,
  RelationAwareSearchIndex,
  SearchIndexState,
  SearchIndexChange,
} from '../../ports/search-index.js';

const require = createRequire(import.meta.url);

type DatabaseSyncConstructor = new (
  path: string,
  options?: DatabaseSyncOptions,
) => DatabaseSync;

export const SQLITE_INDEXER_VERSION = 'sqlite-fts5-v2';
export const SQLITE_SEARCH_SCHEMA_VERSION = 1;
export const DEFAULT_CACHE_DIRECTORY = '/var/lib/auto-knowledge-sync';

interface SearchRow {
  readonly entry_id: string;
  readonly title: string;
  readonly aliases_json: string;
  readonly knowledge_type: KnowledgeEntry['frontmatter']['knowledge_type'];
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly updated_at: string;
  readonly verified_at: string | null;
  readonly heading: string;
  readonly snippet: string;
  readonly rank: number;
}

interface RelationEdgeRow {
  readonly source_id: string;
  readonly relation_type: KnowledgeRelation['type'];
  readonly target_id: string;
}

interface RelatedEntryRow {
  readonly entry_id: string;
  readonly title: string;
  readonly knowledge_type: KnowledgeEntry['frontmatter']['knowledge_type'];
  readonly status: KnowledgeStatus;
  readonly confidence: Confidence;
  readonly volatility: Volatility;
  readonly updated_at: string;
  readonly verified_at: string | null;
  readonly heading: string;
  readonly snippet: string;
}

interface RelationCandidate {
  readonly seedEntryId: string;
  readonly entryId: string;
  readonly relationType: KnowledgeRelation['type'];
  readonly direction: RelationSearchHit['direction'];
}

interface MarkdownSection {
  readonly ordinal: number;
  readonly heading: string;
  readonly context: string;
  readonly body: string;
}

export function sqliteCachePath(
  cacheDirectory: string,
  repositorySlug: string,
  branch = 'default',
): string {
  if (!isAbsolute(cacheDirectory)) {
    throw new Error('The SQLite cache directory must be an absolute path.');
  }
  const namespace = createHash('sha256')
    .update(`${repositorySlug}\n${branch}`)
    .digest('hex')
    .slice(0, 24);
  return join(cacheDirectory, `knowledge-${namespace}.sqlite`);
}

export class SqliteSearchIndex implements IncrementalSearchIndex, RelationAwareSearchIndex {
  #database: DatabaseSync | undefined;

  public constructor(public readonly databasePath: string) {
    if (databasePath !== ':memory:' && !isAbsolute(databasePath)) {
      throw new Error('The SQLite search index path must be absolute or :memory:.');
    }
  }

  public sync(head: string, entries: readonly KnowledgeEntry[]): Promise<void> {
    const database = this.database();
    const insertEntry = database.prepare(`
      INSERT INTO entries (
        id, title, aliases_json, tags_json, knowledge_type, status, confidence,
        volatility, created_at, updated_at, verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSection = database.prepare(`
      INSERT INTO sections_fts (
        entry_id, section_ordinal, title, aliases, tags, heading, context, body
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRelation = database.prepare(`
      INSERT INTO relations (source_id, relation_type, target_id) VALUES (?, ?, ?)
    `);
    const insertVersion = database.prepare(`
      INSERT INTO versions (entry_id, system, constraint_text) VALUES (?, ?, ?)
    `);

    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        DELETE FROM sections_fts;
        DELETE FROM relations;
        DELETE FROM versions;
        DELETE FROM entries;
      `);
      for (const entry of entries) {
        insertIndexedEntry(
          entry,
          insertEntry,
          insertSection,
          insertRelation,
          insertVersion,
        );
      }
      database
        .prepare(`
          UPDATE index_state
          SET head = ?, documents = ?, indexed_at = ?
          WHERE singleton = 1
        `)
        .run(head, entries.length, new Date().toISOString());
      database.exec('COMMIT');
    } catch (error: unknown) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
    return Promise.resolve();
  }

  public syncIncremental(
    head: string,
    entries: readonly KnowledgeEntry[],
    changedPaths: readonly string[],
    changes: readonly SearchIndexChange[],
  ): Promise<void> {
    const database = this.database();
    const deleteSections = database.prepare('DELETE FROM sections_fts WHERE entry_id = ?');
    const deleteRelations = database.prepare('DELETE FROM relations WHERE source_id = ?');
    const deleteVersions = database.prepare('DELETE FROM versions WHERE entry_id = ?');
    const deleteEntry = database.prepare('DELETE FROM entries WHERE id = ?');
    const insertEntry = database.prepare(`
      INSERT INTO entries (
        id, title, aliases_json, tags_json, knowledge_type, status, confidence,
        volatility, created_at, updated_at, verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSection = database.prepare(`
      INSERT INTO sections_fts (
        entry_id, section_ordinal, title, aliases, tags, heading, context, body
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRelation = database.prepare(
      'INSERT INTO relations (source_id, relation_type, target_id) VALUES (?, ?, ?)',
    );
    const insertVersion = database.prepare(
      'INSERT INTO versions (entry_id, system, constraint_text) VALUES (?, ?, ?)',
    );

    database.exec('BEGIN IMMEDIATE');
    try {
      if (changedPaths.some(isKnowledgePath)) {
        const uniqueChanges = new Map<string, KnowledgeEntry | null>();
        for (const change of changes) uniqueChanges.set(change.entryId, change.entry);
        for (const [entryId, entry] of uniqueChanges) {
          deleteSections.run(entryId);
          deleteRelations.run(entryId);
          deleteVersions.run(entryId);
          deleteEntry.run(entryId);
          if (entry !== null) {
            insertIndexedEntry(
              entry,
              insertEntry,
              insertSection,
              insertRelation,
              insertVersion,
            );
          }
        }
      }
      database
        .prepare(`
          UPDATE index_state
          SET head = ?, documents = ?, indexed_at = ?
          WHERE singleton = 1
        `)
        .run(head, entries.length, new Date().toISOString());
      database.exec('COMMIT');
    } catch (error: unknown) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
    return Promise.resolve();
  }

  public search(query: SearchQuery): Promise<readonly SearchHit[]> {
    const matchExpression = ftsMatchExpression(query.query);
    const statuses = effectiveStatuses(query);
    if (matchExpression === null || statuses.length === 0) return Promise.resolve([]);

    const statusPlaceholders = statuses.map(() => '?').join(', ');
    const knowledgeTypes = [...new Set(query.knowledgeTypes ?? [])];
    const typeFilter = knowledgeTypes.length === 0
      ? ''
      : ` AND entries.knowledge_type IN (${knowledgeTypes.map(() => '?').join(', ')})`;
    const candidateLimit = Math.max(query.limit * 16, query.limit);
    const rows = this.database()
      .prepare(`
        SELECT
          entries.id AS entry_id,
          entries.title AS title,
          entries.aliases_json AS aliases_json,
          entries.knowledge_type AS knowledge_type,
          entries.status AS status,
          entries.confidence AS confidence,
          entries.volatility AS volatility,
          entries.updated_at AS updated_at,
          entries.verified_at AS verified_at,
          sections_fts.heading AS heading,
          snippet(sections_fts, 7, '', '', ' … ', 32) AS snippet,
          bm25(sections_fts, 0.0, 0.0, 7.0, 4.0, 2.0, 3.0, 1.5, 1.0) AS rank
        FROM sections_fts
        JOIN entries ON entries.id = sections_fts.entry_id
        WHERE sections_fts MATCH ?
          AND entries.status IN (${statusPlaceholders})
          ${typeFilter}
        ORDER BY rank ASC, entries.id ASC, sections_fts.section_ordinal ASC
        LIMIT ?
      `)
      .all(
        matchExpression,
        ...(statuses as readonly SQLInputValue[]),
        ...(knowledgeTypes as readonly SQLInputValue[]),
        candidateLimit,
      )
      .map(toSearchRow);

    const versionScopes = loadVersionScopes(
      this.database(),
      [...new Set(rows.map((row) => row.entry_id))],
    );

    const normalizedQuery = normalized(query.query);
    const bestByEntry = new Map<string, SearchHit>();
    for (const row of rows) {
      const metadata = {
        knowledgeType: row.knowledge_type,
        status: row.status,
        confidence: row.confidence,
        volatility: row.volatility,
        updatedAt: row.updated_at,
        verifiedAt: row.verified_at,
        versionScope: versionScopes.get(row.entry_id) ?? [],
      } as const;
      if (!isSearchEligible(metadata, query)) continue;
      const lifecycle = assessLifecycle(metadata, query);
      if (lifecycle.versionCompatible === false) continue;
      const aliases = parseStringArray(row.aliases_json);
      const title = normalized(row.title);
      const exactTitle = title === normalizedQuery;
      const titlePrefix = !exactTitle && title.startsWith(normalizedQuery);
      const exactAlias = aliases.some((alias) => normalized(alias) === normalizedQuery);
      const lexicalScore = 1 / (1 + Math.exp(row.rank));
      const sectionIntentBoost = intentBoost(row.heading, query.intent);
      const sectionIntentReason = intentReason(row.heading, query.intent);
      const score =
        (lexicalScore + (exactTitle ? 1 : titlePrefix ? 0.45 : 0) + (exactAlias ? 0.7 : 0) +
          sectionIntentBoost) *
        statusMultiplier(row.status) *
        confidenceMultiplier(row.confidence) *
        lifecycleMultiplier(lifecycle);
      const whyRetrieved = [
        'lexical:fts5-bm25',
        `section:${row.heading}`,
        ...(exactTitle ? ['title:exact'] : titlePrefix ? ['title:prefix'] : []),
        ...(exactAlias ? ['alias:exact'] : []),
        ...(knowledgeTypes.length > 0 ? [`type:${row.knowledge_type}`] : []),
        ...(lifecycle.staleReason === null ? [] : [`stale:${lifecycle.staleReason}`]),
        ...(lifecycle.versionReason === null ? [] : [lifecycle.versionReason]),
        ...(sectionIntentReason === null ? [] : [sectionIntentReason]),
      ];
      const hit: SearchHit = {
        entryId: row.entry_id,
        title: row.title,
        knowledgeType: row.knowledge_type,
        snippet: row.snippet,
        score,
        status: row.status,
        confidence: row.confidence,
        volatility: row.volatility,
        verifiedAt: row.verified_at,
        stale: lifecycle.stale,
        staleReason: lifecycle.staleReason,
        versionCompatible: lifecycle.versionCompatible,
        versionReason: lifecycle.versionReason,
        whyRetrieved,
      };
      const current = bestByEntry.get(row.entry_id);
      if (current === undefined || hit.score > current.score) bestByEntry.set(row.entry_id, hit);
    }

    return Promise.resolve(
      [...bestByEntry.values()]
        .sort((left, right) => right.score - left.score || left.entryId.localeCompare(right.entryId))
        .slice(0, query.limit),
    );
  }

  public expandRelations(
    seedEntryIds: readonly string[],
    query: SearchQuery,
  ): Promise<readonly RelationSearchHit[]> {
    const seeds = [...new Set(seedEntryIds)].slice(0, 4);
    if (seeds.length === 0) return Promise.resolve([]);
    const database = this.database();
    const seedSet = new Set(seeds);
    const seedOrder = new Map(seeds.map((entryId, index) => [entryId, index] as const));
    const placeholders = seeds.map(() => '?').join(', ');
    const edges = database
      .prepare(`
        SELECT source_id, relation_type, target_id
        FROM relations
        WHERE source_id IN (${placeholders}) OR target_id IN (${placeholders})
        ORDER BY
          CASE relation_type
            WHEN 'contradicts' THEN 0
            WHEN 'alternative-to' THEN 1
            WHEN 'supersedes' THEN 2
            ELSE 3
          END,
          source_id ASC,
          target_id ASC
        LIMIT ?
      `)
      .all(
        ...(seeds as readonly SQLInputValue[]),
        ...(seeds as readonly SQLInputValue[]),
        MAX_RELATION_HITS * 16,
      )
      .map(toRelationEdgeRow);
    const candidates: RelationCandidate[] = [];
    for (const edge of edges) {
      if (!isRelationAllowed(edge.relation_type, query)) continue;
      const sourceIsSeed = seedSet.has(edge.source_id);
      const targetIsSeed = seedSet.has(edge.target_id);
      if (sourceIsSeed && !targetIsSeed) {
        candidates.push({
          seedEntryId: edge.source_id,
          entryId: edge.target_id,
          relationType: edge.relation_type,
          direction: 'outbound',
        });
      } else if (targetIsSeed && !sourceIsSeed) {
        candidates.push({
          seedEntryId: edge.target_id,
          entryId: edge.source_id,
          relationType: edge.relation_type,
          direction: 'inbound',
        });
      } else if (sourceIsSeed && targetIsSeed) {
        const sourceOrder = seedOrder.get(edge.source_id) ?? Number.MAX_SAFE_INTEGER;
        const targetOrder = seedOrder.get(edge.target_id) ?? Number.MAX_SAFE_INTEGER;
        candidates.push(
          sourceOrder <= targetOrder
            ? {
                seedEntryId: edge.source_id,
                entryId: edge.target_id,
                relationType: edge.relation_type,
                direction: 'outbound',
              }
            : {
                seedEntryId: edge.target_id,
                entryId: edge.source_id,
                relationType: edge.relation_type,
                direction: 'inbound',
              },
        );
      }
    }
    const candidateIds = [...new Set(candidates.map((candidate) => candidate.entryId))];
    if (candidateIds.length === 0) return Promise.resolve([]);
    const relatedEntries = loadRelatedEntries(database, candidateIds);
    const versionScopes = loadVersionScopes(database, candidateIds);
    const bestByEntryLane = new Map<string, RelationSearchHit>();
    for (const candidate of candidates) {
      const row = relatedEntries.get(candidate.entryId);
      if (row === undefined) continue;
      const metadata = {
        knowledgeType: row.knowledge_type,
        status: row.status,
        confidence: row.confidence,
        volatility: row.volatility,
        updatedAt: row.updated_at,
        verifiedAt: row.verified_at,
        versionScope: versionScopes.get(row.entry_id) ?? [],
      } as const;
      if (!isSearchEligible(metadata, query)) continue;
      const lifecycle = assessLifecycle(metadata, query);
      if (lifecycle.versionCompatible === false) continue;
      const lane = relationLane(candidate.relationType);
      const score =
        relationWeight(candidate.relationType) *
        statusMultiplier(row.status) *
        confidenceMultiplier(row.confidence) *
        lifecycleMultiplier(lifecycle);
      const hit: RelationSearchHit = {
        entryId: row.entry_id,
        title: row.title,
        knowledgeType: row.knowledge_type,
        snippet: row.snippet,
        score,
        status: row.status,
        confidence: row.confidence,
        volatility: row.volatility,
        verifiedAt: row.verified_at,
        stale: lifecycle.stale,
        staleReason: lifecycle.staleReason,
        versionCompatible: lifecycle.versionCompatible,
        versionReason: lifecycle.versionReason,
        whyRetrieved: [
          `relation:${candidate.relationType}:${candidate.direction}`,
          `seed:${candidate.seedEntryId}`,
          `section:${row.heading}`,
          ...(lifecycle.staleReason === null ? [] : [`stale:${lifecycle.staleReason}`]),
          ...(lifecycle.versionReason === null ? [] : [lifecycle.versionReason]),
        ],
        seedEntryId: candidate.seedEntryId,
        relationType: candidate.relationType,
        direction: candidate.direction,
        lane,
      };
      const key = `${hit.entryId}:${lane}`;
      const current = bestByEntryLane.get(key);
      if (current === undefined || hit.score > current.score) bestByEntryLane.set(key, hit);
    }
    const perSeed = new Map<string, number>();
    const totalLimit = Math.min(MAX_RELATION_HITS, Math.max(query.limit * 2, query.limit));
    const selected: RelationSearchHit[] = [];
    for (const hit of [...bestByEntryLane.values()].sort(compareRelationHits)) {
      const count = perSeed.get(hit.seedEntryId) ?? 0;
      if (count >= MAX_RELATIONS_PER_SEED) continue;
      selected.push(hit);
      perSeed.set(hit.seedEntryId, count + 1);
      if (selected.length >= totalLimit) break;
    }
    return Promise.resolve(selected);
  }

  public state(): SearchIndexState {
    const database = this.database();
    const row = database
      .prepare('SELECT head, documents FROM index_state WHERE singleton = 1')
      .get();
    const head = typeof row?.head === 'string' ? row.head : 'uninitialized';
    const documents = typeof row?.documents === 'number' ? row.documents : 0;
    const actualDocuments = database.prepare('SELECT COUNT(*) AS count FROM entries').get();
    const actualCount = typeof actualDocuments?.count === 'number' ? actualDocuments.count : -1;
    return {
      head,
      documents,
      fresh: head !== 'uninitialized' && actualCount === documents,
    };
  }

  public close(): void {
    if (this.#database?.isOpen === true) this.#database.close();
    this.#database = undefined;
  }

  private database(): DatabaseSync {
    if (this.#database !== undefined) return this.#database;
    this.#database = openDatabase(this.databasePath);
    return this.#database;
  }
}

function openDatabase(databasePath: string): DatabaseSync {
  if (databasePath !== ':memory:') prepareCacheDirectory(databasePath);
  const { DatabaseSync: Database } = require('node:sqlite') as {
    readonly DatabaseSync: DatabaseSyncConstructor;
  };
  let database: DatabaseSync | undefined;
  try {
    database = new Database(databasePath, {
      allowExtension: false,
      enableForeignKeyConstraints: true,
      readOnly: false,
      timeout: 5_000,
    });
    initializeDatabase(database);
    if (databasePath !== ':memory:') chmodSync(databasePath, 0o600);
    return database;
  } catch (error: unknown) {
    if (databasePath === ':memory:') throw error;
    if (database?.isOpen === true) database.close();
    removeDatabaseArtifacts(databasePath);
    const rebuilt = new Database(databasePath, {
      allowExtension: false,
      enableForeignKeyConstraints: true,
      readOnly: false,
      timeout: 5_000,
    });
    try {
      initializeDatabase(rebuilt);
      chmodSync(databasePath, 0o600);
      return rebuilt;
    } catch (rebuildError: unknown) {
      if (rebuilt.isOpen) rebuilt.close();
      removeDatabaseArtifacts(databasePath);
      throw rebuildError;
    }
  }
}

function prepareCacheDirectory(databasePath: string): void {
  const directory = dirname(databasePath);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('The SQLite cache parent must be a real directory, not a symlink.');
  }
}

function removeDatabaseArtifacts(databasePath: string): void {
  for (const path of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`, `${databasePath}-journal`]) {
    rmSync(path, { force: true });
  }
}

function insertIndexedEntry(
  entry: KnowledgeEntry,
  insertEntry: StatementSync,
  insertSection: StatementSync,
  insertRelation: StatementSync,
  insertVersion: StatementSync,
): void {
  const { frontmatter } = entry;
  insertEntry.run(
    frontmatter.id,
    frontmatter.title,
    JSON.stringify(frontmatter.aliases),
    JSON.stringify(frontmatter.tags),
    frontmatter.knowledge_type,
    frontmatter.status,
    frontmatter.confidence,
    frontmatter.volatility,
    frontmatter.created_at,
    frontmatter.updated_at,
    frontmatter.verified_at,
  );
  for (const section of markdownSections(entry.markdownBody, frontmatter.title)) {
    insertSection.run(
      frontmatter.id,
      section.ordinal,
      frontmatter.title,
      frontmatter.aliases.join(' '),
      frontmatter.tags.join(' '),
      section.heading,
      section.context,
      section.body,
    );
  }
  for (const relation of projectedRelations(entry)) {
    insertRelation.run(frontmatter.id, relation.type, relation.target_id);
  }
  for (const version of frontmatter.version_scope) {
    insertVersion.run(frontmatter.id, version.system, version.constraint);
  }
}

function initializeDatabase(database: DatabaseSync): void {
  database.exec('PRAGMA foreign_keys = ON');
  database.exec('PRAGMA journal_mode = WAL');
  database.exec('PRAGMA synchronous = FULL');
  const version = database.prepare('PRAGMA user_version').get();
  const userVersion = typeof version?.user_version === 'number' ? version.user_version : 0;
  if (userVersion !== 0 && userVersion !== SQLITE_SEARCH_SCHEMA_VERSION) {
    throw new Error(`Unsupported SQLite search schema version ${String(userVersion)}.`);
  }
  const schemaVersion = String(SQLITE_SEARCH_SCHEMA_VERSION);
  database.exec(`
    CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      aliases_json TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      knowledge_type TEXT NOT NULL,
      status TEXT NOT NULL,
      confidence TEXT NOT NULL,
      volatility TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      verified_at TEXT
    ) STRICT;

    CREATE VIRTUAL TABLE IF NOT EXISTS sections_fts USING fts5(
      entry_id UNINDEXED,
      section_ordinal UNINDEXED,
      title,
      aliases,
      tags,
      heading,
      context,
      body,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS relations (
      source_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      relation_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      PRIMARY KEY (source_id, relation_type, target_id)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS relations_target_idx
    ON relations(target_id, relation_type, source_id);

    CREATE TABLE IF NOT EXISTS versions (
      entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      system TEXT NOT NULL,
      constraint_text TEXT NOT NULL,
      PRIMARY KEY (entry_id, system, constraint_text)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS index_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      head TEXT NOT NULL,
      documents INTEGER NOT NULL CHECK (documents >= 0),
      schema_version INTEGER NOT NULL,
      indexer_version TEXT NOT NULL,
      indexed_at TEXT
    ) STRICT;

    INSERT OR IGNORE INTO index_state (
      singleton, head, documents, schema_version, indexer_version, indexed_at
    ) VALUES (1, 'uninitialized', 0, ${schemaVersion}, '${SQLITE_INDEXER_VERSION}', NULL);
    PRAGMA user_version = ${schemaVersion};
  `);
  const state = database
    .prepare('SELECT schema_version, indexer_version FROM index_state WHERE singleton = 1')
    .get();
  if (
    state?.schema_version !== SQLITE_SEARCH_SCHEMA_VERSION ||
    state.indexer_version !== SQLITE_INDEXER_VERSION
  ) {
    throw new Error('The SQLite search index metadata is incompatible.');
  }
  const integrity = database.prepare('PRAGMA quick_check').get();
  if (integrity?.quick_check !== 'ok') {
    throw new Error('The SQLite search index failed its integrity check.');
  }
  database.exec("INSERT INTO sections_fts(sections_fts) VALUES('integrity-check')");
}

function markdownSections(markdown: string, title: string): readonly MarkdownSection[] {
  const lines = markdown.split(/\r?\n/u);
  const sections: MarkdownSection[] = [];
  let heading = 'Overview';
  let body: string[] = [];
  const push = (): void => {
    const text = body.join('\n').trim();
    if (text.length === 0) return;
    sections.push({
      ordinal: sections.length,
      heading,
      context: `${title} > ${heading}`,
      body: text,
    });
  };
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/u.exec(line);
    if (match === null) {
      body.push(line);
      continue;
    }
    push();
    heading = match[1] ?? 'Untitled section';
    body = [];
  }
  push();
  return sections.length > 0
    ? sections
    : [{ ordinal: 0, heading: 'Overview', context: title, body: markdown }];
}

function isKnowledgePath(path: string): boolean {
  return /^knowledge\/.+\.md$/u.test(path);
}

function ftsMatchExpression(query: string): string | null {
  const terms = normalized(query).match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [];
  const uniqueTerms = [...new Set(terms)].slice(0, 64);
  if (uniqueTerms.length === 0) return null;
  return uniqueTerms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ');
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').trim();
}

function parseStringArray(value: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

function toSearchRow(row: Record<string, unknown>): SearchRow {
  if (
    typeof row.entry_id !== 'string' ||
    typeof row.title !== 'string' ||
    typeof row.aliases_json !== 'string' ||
    typeof row.knowledge_type !== 'string' ||
    typeof row.status !== 'string' ||
    typeof row.confidence !== 'string' ||
    typeof row.volatility !== 'string' ||
    typeof row.updated_at !== 'string' ||
    (row.verified_at !== null && typeof row.verified_at !== 'string') ||
    typeof row.heading !== 'string' ||
    typeof row.snippet !== 'string' ||
    typeof row.rank !== 'number'
  ) {
    throw new Error('The SQLite search index returned an invalid row.');
  }
  return row as unknown as SearchRow;
}

const RELATION_TYPES: ReadonlySet<KnowledgeRelation['type']> = new Set([
  'related-to',
  'depends-on',
  'part-of',
  'implements',
  'alternative-to',
  'contradicts',
  'refines',
  'supersedes',
]);

function toRelationEdgeRow(row: Record<string, unknown>): RelationEdgeRow {
  if (
    typeof row.source_id !== 'string' ||
    typeof row.relation_type !== 'string' ||
    !RELATION_TYPES.has(row.relation_type as KnowledgeRelation['type']) ||
    typeof row.target_id !== 'string'
  ) {
    throw new Error('The SQLite search index returned an invalid relation row.');
  }
  return row as unknown as RelationEdgeRow;
}

function loadRelatedEntries(
  database: DatabaseSync,
  entryIds: readonly string[],
): ReadonlyMap<string, RelatedEntryRow> {
  if (entryIds.length === 0) return new Map();
  const rows = database
    .prepare(`
      SELECT
        entries.id AS entry_id,
        entries.title AS title,
        entries.knowledge_type AS knowledge_type,
        entries.status AS status,
        entries.confidence AS confidence,
        entries.volatility AS volatility,
        entries.updated_at AS updated_at,
        entries.verified_at AS verified_at,
        sections_fts.heading AS heading,
        substr(sections_fts.body, 1, 320) AS snippet
      FROM entries
      JOIN sections_fts ON sections_fts.entry_id = entries.id
      WHERE entries.id IN (${entryIds.map(() => '?').join(', ')})
        AND CAST(sections_fts.section_ordinal AS INTEGER) = 0
      ORDER BY entries.id ASC
    `)
    .all(...(entryIds as readonly SQLInputValue[]))
    .map(toRelatedEntryRow);
  return new Map(rows.map((row) => [row.entry_id, row] as const));
}

function toRelatedEntryRow(row: Record<string, unknown>): RelatedEntryRow {
  if (
    typeof row.entry_id !== 'string' ||
    typeof row.title !== 'string' ||
    typeof row.knowledge_type !== 'string' ||
    typeof row.status !== 'string' ||
    typeof row.confidence !== 'string' ||
    typeof row.volatility !== 'string' ||
    typeof row.updated_at !== 'string' ||
    (row.verified_at !== null && typeof row.verified_at !== 'string') ||
    typeof row.heading !== 'string' ||
    typeof row.snippet !== 'string'
  ) {
    throw new Error('The SQLite search index returned an invalid related entry row.');
  }
  return row as unknown as RelatedEntryRow;
}

function compareRelationHits(left: RelationSearchHit, right: RelationSearchHit): number {
  const laneOrder = { contradictions: 0, alternatives: 1, related: 2 } as const;
  return (
    laneOrder[left.lane] - laneOrder[right.lane] ||
    right.score - left.score ||
    left.entryId.localeCompare(right.entryId)
  );
}

function loadVersionScopes(
  database: DatabaseSync,
  entryIds: readonly string[],
): ReadonlyMap<string, readonly { readonly system: string; readonly constraint: string }[]> {
  if (entryIds.length === 0) return new Map();
  const rows = database
    .prepare(
      `SELECT entry_id, system, constraint_text
       FROM versions
       WHERE entry_id IN (${entryIds.map(() => '?').join(', ')})`,
    )
    .all(...(entryIds as readonly SQLInputValue[]))
    .map((row): { readonly entry_id: string; readonly system: string; readonly constraint_text: string } => {
      if (
        typeof row.entry_id !== 'string' ||
        typeof row.system !== 'string' ||
        typeof row.constraint_text !== 'string'
      ) {
        throw new Error('The SQLite search index returned an invalid version row.');
      }
      return {
        entry_id: row.entry_id,
        system: row.system,
        constraint_text: row.constraint_text,
      };
    });
  const scopes = new Map<string, { readonly system: string; readonly constraint: string }[]>();
  for (const row of rows) {
    const current = scopes.get(row.entry_id) ?? [];
    current.push({ system: row.system, constraint: row.constraint_text });
    scopes.set(row.entry_id, current);
  }
  return scopes;
}

export function sqliteArtifactPaths(databasePath: string): {
  readonly cache: readonly string[];
  readonly temporary: readonly string[];
} {
  if (databasePath === ':memory:') return { cache: [], temporary: [] };
  return {
    cache: [databasePath],
    temporary: [`${databasePath}-wal`, `${databasePath}-shm`, `${databasePath}-journal`],
  };
}
