import { createHash } from 'node:crypto';

import { AppError } from '../../domain/errors.js';
import type { RepairRevisionAncestry } from '../../domain/repair-impact.js';
import type {
  ChallengeReview,
  CommitMetadata,
  CommitResult,
  EvidenceCard,
  KnowledgeEntry,
  RepositoryMutationBatch,
  RepositorySnapshot,
  RetrievalRegressionCase,
} from '../../domain/types.js';
import type { Clock } from '../../ports/clock.js';
import type {
  HistoricalKnowledgeRepository,
  KnowledgeRepository,
} from '../../ports/knowledge-repository.js';
import type { IndexSnapshot } from '../../ports/knowledge-repository.js';
import type { SearchIndexChange } from '../../ports/search-index.js';
import { APPLICATION_VERSION } from '../../version.js';
import type { GitHubRestClient, GitHubTreeItem } from './github-rest-client.js';
import {
  challengeReviewPath,
  evidencePath,
  knowledgePath,
  parseChallengeReview,
  parseEvidenceCard,
  parseKnowledgeEntry,
  parseRetrievalRegressionCase,
  renderIndex,
  serializeChallengeReview,
  serializeEvidenceCard,
  serializeKnowledgeEntry,
  retrievalRegressionCasePath,
  serializeRetrievalRegressionCase,
} from './repository-codec.js';
import {
  createManifest,
  parseManifest,
  serializeManifest,
} from './repository-manifest.js';
import { repositoryMigrationRunner } from './repository-migrations.js';
import { deriveCacheIdentity } from '../cache/cache-identity.js';

const MANIFEST_PATH = '.knowledge-repo/manifest.yaml';
const MIGRATION_LEDGER_PATH = '.knowledge-repo/migrations.jsonl';
const BOOTSTRAP_PATH = '.knowledge-repo/bootstrap.lock';
const MANAGED_PREFIXES = ['.knowledge-repo/', 'knowledge/', 'evidence/', 'reviews/', 'schemas/', 'policies/', 'evals/'];

interface LoadedState {
  readonly head: string;
  readonly treeSha: string;
  readonly tree: readonly GitHubTreeItem[];
  readonly entries: readonly KnowledgeEntry[];
  readonly evidence: readonly EvidenceCard[];
  readonly reviews: readonly ChallengeReview[];
  readonly pathsById: ReadonlyMap<string, string>;
  readonly evidencePathsById: ReadonlyMap<string, string>;
  readonly reviewPathsById: ReadonlyMap<string, string>;
  readonly regressionCases: readonly RetrievalRegressionCase[];
  readonly regressionCasePathsById: ReadonlyMap<string, string>;
}

export interface BootstrapResult {
  readonly status: 'initialized' | 'already_initialized';
  readonly branch: string;
  readonly head: string;
  readonly repositoryId: string;
}

export class GitHubKnowledgeRepository
  implements KnowledgeRepository, HistoricalKnowledgeRepository
{
  public readonly adapterName = 'github-ssot';
  #resolvedBranch: string | undefined;

  public constructor(
    private readonly client: GitHubRestClient,
    private readonly configuredBranch: string | undefined,
    private readonly clock: Clock,
  ) {}

  public async snapshot(): Promise<RepositorySnapshot> {
    const state = await this.loadState();
    return snapshotFromState(state);
  }

  public async snapshotAt(head: string): Promise<RepositorySnapshot> {
    return snapshotFromState(await this.loadStateAt(head));
  }

  public async parentHeads(head: string): Promise<readonly string[]> {
    return (await this.client.getCommit(head)).parents.map((parent) => parent.sha);
  }

  public async ancestry(
    ancestorHead: string,
    descendantHead: string,
    maximumCommits: number,
  ): Promise<RepairRevisionAncestry> {
    const pending = [descendantHead];
    const visited = new Set<string>();
    while (pending.length > 0 && visited.size < maximumCommits) {
      const head = pending.shift();
      if (head === undefined || visited.has(head)) continue;
      if (head === ancestorHead) {
        return { isAncestor: true, truncated: false, visitedCommits: visited.size + 1 };
      }
      visited.add(head);
      pending.push(...(await this.parentHeads(head)));
    }
    return {
      isAncestor: false,
      truncated: pending.length > 0,
      visitedCommits: visited.size,
    };
  }

  public async currentHead(): Promise<string | undefined> {
    return this.client.getReference(await this.branch());
  }

  public async snapshotForIndex(previousHead: string): Promise<IndexSnapshot> {
    const state = await this.loadState();
    const snapshot: RepositorySnapshot = {
      head: state.head,
      entries: state.entries,
      evidence: state.evidence,
      reviews: state.reviews,
      regressionCases: state.regressionCases,
    };
    if (previousHead === 'uninitialized' || previousHead === state.head) {
      return { snapshot, changedPaths: [], changes: [], requiresFullSync: false };
    }

    let previousTree: readonly GitHubTreeItem[];
    try {
      previousTree = (await this.readTree(previousHead)).tree;
    } catch {
      return { snapshot, changedPaths: [], changes: [], requiresFullSync: true };
    }
    const changedPaths = changedManagedPaths(previousTree, state.tree);
    const requiresFullSync = changedPaths.some(
      (path) =>
        path !== 'INDEX.md' &&
        !isKnowledgeDocumentPath(path) &&
        !isRegressionCasePath(path),
    );
    if (requiresFullSync) {
      return { snapshot, changedPaths, changes: [], requiresFullSync: true };
    }

    const beforeByPath = new Map(previousTree.map((item) => [item.path, item]));
    const afterByPath = new Map(state.tree.map((item) => [item.path, item]));
    const currentEntriesByPath = new Map<string, KnowledgeEntry>();
    for (const entry of state.entries) {
      const path = state.pathsById.get(entry.frontmatter.id);
      if (path !== undefined) currentEntriesByPath.set(path, entry);
    }
    const changes: SearchIndexChange[] = [];
    for (const path of changedPaths.filter(isKnowledgeDocumentPath)) {
      const before = beforeByPath.get(path);
      if (before?.type === 'blob') {
        const oldEntry = parseKnowledgeEntry(await this.client.getBlob(before.sha), path);
        changes.push({ entryId: oldEntry.frontmatter.id, entry: null });
      }
      const after = afterByPath.get(path);
      if (after?.type === 'blob') {
        const newEntry = currentEntriesByPath.get(path);
        if (newEntry !== undefined) {
          changes.push({ entryId: newEntry.frontmatter.id, entry: newEntry });
        }
      }
    }
    return { snapshot, changedPaths, changes, requiresFullSync: false };
  }

  public async get(entryId: string): Promise<KnowledgeEntry | undefined> {
    const state = await this.loadState();
    return state.entries.find((entry) => entry.frontmatter.id === entryId);
  }

  public async preflightBatch(
    expectedHead: string,
    batch: RepositoryMutationBatch,
  ): Promise<void> {
    assertValidBatch(batch);
    const branch = await this.branch();
    if ((await this.client.getReference(branch)) !== expectedHead) throw headConflict();
    const state = await this.loadStateAt(expectedHead);
    assertNoPathCollisions(batch, state);
  }

  public async commitUpsert(
    expectedHead: string,
    entry: KnowledgeEntry,
    metadata: CommitMetadata,
    evidenceCards: readonly EvidenceCard[] = [],
    challengeReview?: ChallengeReview,
    regressionCases: readonly RetrievalRegressionCase[] = [],
  ): Promise<CommitResult> {
    return this.commitBatch(
      expectedHead,
      {
        entries: [entry],
        evidenceCards,
        challengeReviews: challengeReview === undefined ? [] : [challengeReview],
        regressionCases,
      },
      metadata,
    );
  }

  public async commitBatch(
    expectedHead: string,
    batch: RepositoryMutationBatch,
    metadata: CommitMetadata,
  ): Promise<CommitResult> {
    assertValidBatch(batch);
    const branch = await this.branch();
    const currentHead = await this.client.getReference(branch);
    if (currentHead === undefined) {
      throw new AppError('REPOSITORY_EMPTY', 'The repository has not been initialized.');
    }
    const fingerprint = operationFingerprint(metadata.idempotencyKey, batch);
    const legacyFingerprint = legacySingleOperationFingerprint(metadata.idempotencyKey, batch);
    if (currentHead !== expectedHead) {
      const currentCommit = await this.client.getCommit(currentHead);
      if (
        currentCommit.message?.includes(`Operation-Fingerprint: ${fingerprint}`) === true ||
        (legacyFingerprint !== undefined &&
          currentCommit.message?.includes(`Operation-Fingerprint: ${legacyFingerprint}`) === true)
      ) {
        return {
          head: currentHead,
          changedEntryIds: batch.entries.map((entry) => entry.frontmatter.id),
          changedEvidenceIds: batch.evidenceCards.map((card) => card.frontmatter.id),
          changedReviewIds: batch.challengeReviews.map((review) => review.frontmatter.id),
          changedRegressionCaseIds: (batch.regressionCases ?? []).map((testCase) => testCase.id),
          duplicate: true,
        };
      }
      throw headConflict();
    }

    const state = await this.loadStateAt(currentHead);
    assertNoPathCollisions(batch, state);
    const changedEntryIds = new Set(batch.entries.map((entry) => entry.frontmatter.id));
    const nextEntries = [
      ...state.entries.filter((candidate) => !changedEntryIds.has(candidate.frontmatter.id)),
      ...batch.entries,
    ];
    const nextPathsById = new Map(state.pathsById);
    for (const entry of batch.entries) {
      nextPathsById.set(entry.frontmatter.id, knowledgePath(entry));
    }
    const indexBlob = await this.client.createBlob(renderIndex(nextEntries, nextPathsById));
    const changes: {
      path: string;
      mode: '100644';
      type: 'blob';
      sha: string | null;
    }[] = [{ path: 'INDEX.md', mode: '100644', type: 'blob', sha: indexBlob }];
    for (const entry of batch.entries) {
      const newPath = knowledgePath(entry);
      const oldPath = state.pathsById.get(entry.frontmatter.id);
      changes.push({
        path: newPath,
        mode: '100644',
        type: 'blob',
        sha: await this.client.createBlob(serializeKnowledgeEntry(entry)),
      });
      if (oldPath !== undefined && oldPath !== newPath) {
        changes.push({ path: oldPath, mode: '100644', type: 'blob', sha: null });
      }
    }
    for (const card of batch.evidenceCards) {
      const newEvidencePath = evidencePath(card);
      const oldEvidencePath = state.evidencePathsById.get(card.frontmatter.id);
      changes.push({
        path: newEvidencePath,
        mode: '100644',
        type: 'blob',
        sha: await this.client.createBlob(serializeEvidenceCard(card)),
      });
      if (oldEvidencePath !== undefined && oldEvidencePath !== newEvidencePath) {
        changes.push({ path: oldEvidencePath, mode: '100644', type: 'blob', sha: null });
      }
    }
    for (const review of batch.challengeReviews) {
      const newReviewPath = challengeReviewPath(review);
      const oldReviewPath = state.reviewPathsById.get(review.frontmatter.id);
      changes.push({
        path: newReviewPath,
        mode: '100644',
        type: 'blob',
        sha: await this.client.createBlob(serializeChallengeReview(review)),
      });
      if (oldReviewPath !== undefined && oldReviewPath !== newReviewPath) {
        changes.push({ path: oldReviewPath, mode: '100644', type: 'blob', sha: null });
      }
    }
    for (const testCase of batch.regressionCases ?? []) {
      const newCasePath = retrievalRegressionCasePath(testCase);
      const oldCasePath = state.regressionCasePathsById.get(testCase.id);
      changes.push({
        path: newCasePath,
        mode: '100644',
        type: 'blob',
        sha: await this.client.createBlob(serializeRetrievalRegressionCase(testCase)),
      });
      if (oldCasePath !== undefined && oldCasePath !== newCasePath) {
        changes.push({ path: oldCasePath, mode: '100644', type: 'blob', sha: null });
      }
    }
    const tree = await this.client.createTree(state.treeSha, changes);
    const commit = await this.client.createCommit(
      commitMessage(batch, metadata, fingerprint),
      tree,
      currentHead,
    );

    if ((await this.client.getReference(branch)) !== currentHead) throw headConflict();
    try {
      await this.client.updateReference(branch, commit);
    } catch (error: unknown) {
      if (error instanceof AppError && error.code === 'GITHUB_API_ERROR') {
        if ((await this.client.getReference(branch)) === commit) {
          return {
            head: commit,
            changedEntryIds: batch.entries.map((entry) => entry.frontmatter.id),
            changedEvidenceIds: batch.evidenceCards.map((card) => card.frontmatter.id),
            changedReviewIds: batch.challengeReviews.map((review) => review.frontmatter.id),
            changedRegressionCaseIds: (batch.regressionCases ?? []).map((testCase) => testCase.id),
            duplicate: false,
          };
        }
      }
      throw error;
    }
    if ((await this.client.getReference(branch)) !== commit) {
      throw new AppError(
        'GITHUB_API_ERROR',
        'The branch did not point to the created commit after update.',
        true,
        'Inspect repository status before retrying the operation.',
      );
    }
    return {
      head: commit,
      changedEntryIds: batch.entries.map((entry) => entry.frontmatter.id),
      changedEvidenceIds: batch.evidenceCards.map((card) => card.frontmatter.id),
      changedReviewIds: batch.challengeReviews.map((review) => review.frontmatter.id),
      changedRegressionCaseIds: (batch.regressionCases ?? []).map((testCase) => testCase.id),
      duplicate: false,
    };
  }

  public async bootstrap(): Promise<BootstrapResult> {
    const repository = await this.client.getRepository();
    if (!repository.private) {
      throw new AppError(
        'CONFIG_INVALID',
        'The knowledge repository must be private.',
        false,
        'Create or select a private repository.',
      );
    }
    if (repository.archived || repository.disabled) {
      throw new AppError('PERMISSION_DENIED', 'The repository is archived or disabled.');
    }
    const branch = this.configuredBranch ?? repository.default_branch;
    this.#resolvedBranch = branch;
    let head = await this.client.getReference(branch);
    if (head === undefined) {
      const lock = JSON.stringify({ repository_node_id: repository.node_id, plan: 1 });
      head = await this.client.createBootstrapFile(branch, `${lock}\n`);
    }

    const state = await this.readTree(head);
    const manifestItem = state.tree.find((item) => item.path === MANIFEST_PATH && item.type === 'blob');
    if (manifestItem !== undefined) {
      const manifest = parseManifest(await this.client.getBlob(manifestItem.sha));
      return {
        status: 'already_initialized',
        branch,
        head,
        repositoryId: manifest.repository_id,
      };
    }

    const conflicting = state.tree.find(
      (item) => isManaged(item.path) && item.path !== BOOTSTRAP_PATH,
    );
    if (conflicting !== undefined) {
      throw new AppError(
        'REPOSITORY_UNINITIALIZED',
        'A managed repository path already exists without a valid manifest.',
        false,
        'Move the conflicting content or repair the manifest before initialization.',
        [{ category: 'managed-path-conflict', path: conflicting.path }],
      );
    }
    const lockItem = state.tree.find((item) => item.path === BOOTSTRAP_PATH && item.type === 'blob');
    if (lockItem !== undefined) {
      const lock = await this.client.getBlob(lockItem.sha);
      if (!lock.includes(repository.node_id)) {
        throw new AppError('REPOSITORY_UNINITIALIZED', 'The bootstrap lock belongs to another plan.');
      }
    }

    const manifest = createManifest(this.clock);
    const initialFiles: Readonly<Record<string, string>> = {
      [MANIFEST_PATH]: serializeManifest(manifest),
      '.knowledge-repo/migrations.jsonl': '',
      'INDEX.md': renderIndex([]),
      'schemas/README.md': '# Repository Schemas\n\nSchema version 1 is managed by auto-knowledge-sync.\n',
      'policies/admission.yaml': 'schema_version: 1\nfail_closed: true\n',
      'policies/retrieval.yaml': 'schema_version: 1\nexternal_verification_required: true\n',
      'evals/README.md': '# Evaluation Fixtures\n\nOnly synthetic, non-sensitive fixtures belong here.\n',
    };
    const changes: {
      path: string;
      mode: '100644';
      type: 'blob';
      sha: string | null;
    }[] = [];
    for (const [path, content] of Object.entries(initialFiles)) {
      changes.push({ path, mode: '100644', type: 'blob', sha: await this.client.createBlob(content) });
    }
    if (lockItem !== undefined) {
      changes.push({ path: BOOTSTRAP_PATH, mode: '100644', type: 'blob', sha: null });
    }
    const tree = await this.client.createTree(state.treeSha, changes);
    const commit = await this.client.createCommit(
      `knowledge(init): initialize repository schema\n\nSchema-Version: 1\nTool-Version: ${APPLICATION_VERSION}`,
      tree,
      head,
    );
    if ((await this.client.getReference(branch)) !== head) throw headConflict();
    await this.client.updateReference(branch, commit);
    if ((await this.client.getReference(branch)) !== commit) {
      throw new AppError('GITHUB_API_ERROR', 'Repository initialization could not be verified.');
    }
    return {
      status: 'initialized',
      branch,
      head: commit,
      repositoryId: manifest.repository_id,
    };
  }

  public async diagnostics(): Promise<Record<string, unknown>> {
    const repository = await this.client.getRepository();
    const branch = await this.branch();
    const head = await this.client.getReference(branch);
    const initialized = head === undefined ? false : await this.hasManifest(head);
    let compatibility: Record<string, unknown> = { state: 'not_initialized' };
    if (head !== undefined && initialized) {
      const state = await this.readTree(head);
      const manifestItem = state.tree.find((item) => item.path === MANIFEST_PATH && item.type === 'blob');
      const ledgerItem = state.tree.find((item) => item.path === MIGRATION_LEDGER_PATH && item.type === 'blob');
      if (manifestItem !== undefined && ledgerItem !== undefined) {
        const manifest = parseManifest(await this.client.getBlob(manifestItem.sha));
        repositoryMigrationRunner.assertCompatible(manifest, await this.client.getBlob(ledgerItem.sha));
        compatibility = {
          state: 'ready',
          repository_schema: manifest.repository_schema_version,
          cache_identity: deriveCacheIdentity({
            repositoryNodeId: repository.node_id,
            branch,
            commitSha: head,
            repositorySchema: manifest.repository_schema_version,
            indexerVersion: 'sqlite-fts5-v2',
            embeddingModelVersion: 'disabled',
          }),
        };
      }
    }
    return {
      repository_node_id: repository.node_id,
      private: repository.private,
      branch,
      head: head ?? null,
      readable: true,
      write_permission_reported: repository.permissions?.push ?? null,
      initialized,
      compatibility,
    };
  }

  private async loadState(): Promise<LoadedState> {
    const branch = await this.branch();
    const head = await this.client.getReference(branch);
    if (head === undefined) {
      throw new AppError(
        'REPOSITORY_EMPTY',
        'The repository is empty.',
        false,
        'Run the init command once to bootstrap the repository.',
      );
    }
    return this.loadStateAt(head);
  }

  private async loadStateAt(head: string): Promise<LoadedState> {
    const state = await this.readTree(head);
    const manifestItem = state.tree.find((item) => item.path === MANIFEST_PATH && item.type === 'blob');
    if (manifestItem === undefined) {
      throw new AppError(
        'REPOSITORY_UNINITIALIZED',
        'The repository does not contain a knowledge manifest.',
        false,
        'Run init after confirming the target repository.',
      );
    }
    const ledgerItem = state.tree.find(
      (item) => item.path === MIGRATION_LEDGER_PATH && item.type === 'blob',
    );
    if (ledgerItem === undefined) {
      throw new AppError('MIGRATION_FAILED', 'The repository migration ledger is missing.');
    }
    const manifest = parseManifest(await this.client.getBlob(manifestItem.sha));
    repositoryMigrationRunner.assertCompatible(manifest, await this.client.getBlob(ledgerItem.sha));
    const knowledgeItems = state.tree.filter(
      (item) => item.type === 'blob' && /^knowledge\/.+\.md$/u.test(item.path),
    );
    const entries: KnowledgeEntry[] = [];
    const pathsById = new Map<string, string>();
    for (const item of knowledgeItems) {
      const entry = parseKnowledgeEntry(await this.client.getBlob(item.sha), item.path);
      if (pathsById.has(entry.frontmatter.id)) {
        throw new AppError(
          'GITHUB_RESPONSE_INVALID',
          'The repository contains duplicate knowledge IDs.',
          false,
          'Resolve the duplicate documents before allowing writes.',
          [{ category: 'duplicate-id', path: item.path }],
        );
      }
      entries.push(entry);
      pathsById.set(entry.frontmatter.id, item.path);
    }
    const evidenceItems = state.tree.filter(
      (item) => item.type === 'blob' && /^evidence\/.+\.md$/u.test(item.path),
    );
    const evidence: EvidenceCard[] = [];
    const evidencePathsById = new Map<string, string>();
    for (const item of evidenceItems) {
      const card = parseEvidenceCard(await this.client.getBlob(item.sha), item.path);
      if (evidencePathsById.has(card.frontmatter.id)) {
        throw new AppError(
          'GITHUB_RESPONSE_INVALID',
          'The repository contains duplicate evidence IDs.',
          false,
          'Resolve the duplicate evidence cards before allowing writes.',
          [{ category: 'duplicate-evidence-id', path: item.path }],
        );
      }
      evidence.push(card);
      evidencePathsById.set(card.frontmatter.id, item.path);
    }
    const reviewItems = state.tree.filter(
      (item) => item.type === 'blob' && /^reviews\/challenges\/.+\.md$/u.test(item.path),
    );
    const reviews: ChallengeReview[] = [];
    const reviewPathsById = new Map<string, string>();
    for (const item of reviewItems) {
      const review = parseChallengeReview(await this.client.getBlob(item.sha), item.path);
      if (reviewPathsById.has(review.frontmatter.id)) {
        throw new AppError(
          'GITHUB_RESPONSE_INVALID',
          'The repository contains duplicate challenge review IDs.',
          false,
          'Resolve the duplicate challenge reviews before allowing writes.',
          [{ category: 'duplicate-review-id', path: item.path }],
        );
      }
      reviews.push(review);
      reviewPathsById.set(review.frontmatter.id, item.path);
    }
    const regressionItems = state.tree.filter(
      (item) => item.type === 'blob' && /^evals\/regression-cases\/[^/]+\.json$/u.test(item.path),
    );
    const regressionCases: RetrievalRegressionCase[] = [];
    const regressionCasePathsById = new Map<string, string>();
    for (const item of regressionItems) {
      const testCase = parseRetrievalRegressionCase(await this.client.getBlob(item.sha), item.path);
      if (regressionCasePathsById.has(testCase.id)) {
        throw new AppError(
          'GITHUB_RESPONSE_INVALID',
          'The repository contains duplicate retrieval regression case IDs.',
          false,
          'Resolve duplicate regression case files before allowing writes.',
          [{ category: 'duplicate-regression-case-id', path: item.path }],
        );
      }
      regressionCases.push(testCase);
      regressionCasePathsById.set(testCase.id, item.path);
    }
    return {
      head,
      treeSha: state.treeSha,
      tree: state.tree,
      entries,
      evidence,
      reviews,
      pathsById,
      evidencePathsById,
      reviewPathsById,
      regressionCases,
      regressionCasePathsById,
    };
  }

  private async readTree(head: string): Promise<{
    readonly treeSha: string;
    readonly tree: readonly GitHubTreeItem[];
  }> {
    const commit = await this.client.getCommit(head);
    return {
      treeSha: commit.tree.sha,
      tree: await this.client.getCompleteTree(commit.tree.sha),
    };
  }

  private async hasManifest(head: string): Promise<boolean> {
    const tree = await this.readTree(head);
    return tree.tree.some((item) => item.path === MANIFEST_PATH && item.type === 'blob');
  }

  private async branch(): Promise<string> {
    if (this.#resolvedBranch !== undefined) return this.#resolvedBranch;
    const repository = await this.client.getRepository();
    this.#resolvedBranch = this.configuredBranch ?? repository.default_branch;
    return this.#resolvedBranch;
  }
}

function isManaged(path: string): boolean {
  return path === 'INDEX.md' || MANAGED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function snapshotFromState(state: LoadedState): RepositorySnapshot {
  return {
    head: state.head,
    entries: state.entries,
    evidence: state.evidence,
    reviews: state.reviews,
    regressionCases: state.regressionCases,
  };
}

function isKnowledgeDocumentPath(path: string): boolean {
  return /^knowledge\/.+\.md$/u.test(path);
}

function isRegressionCasePath(path: string): boolean {
  return /^evals\/regression-cases\/[^/]+\.json$/u.test(path);
}

function changedManagedPaths(
  before: readonly GitHubTreeItem[],
  after: readonly GitHubTreeItem[],
): readonly string[] {
  const beforeByPath = new Map(before.map((item) => [item.path, item]));
  const afterByPath = new Map(after.map((item) => [item.path, item]));
  const paths = new Set<string>([...beforeByPath.keys(), ...afterByPath.keys()]);
  return [...paths]
    .filter((path) => {
      if (!isManaged(path)) return false;
      const previous = beforeByPath.get(path);
      const current = afterByPath.get(path);
      return previous?.type !== current?.type || previous?.sha !== current?.sha;
    })
    .sort((left, right) => left.localeCompare(right));
}

function operationFingerprint(
  idempotencyKey: string,
  batch: RepositoryMutationBatch,
): string {
  return `sha256:${createHash('sha256')
    .update(JSON.stringify({ idempotencyKey, batch }))
    .digest('hex')}`;
}

function legacySingleOperationFingerprint(
  idempotencyKey: string,
  batch: RepositoryMutationBatch,
): string | undefined {
  if (batch.entries.length !== 1 || batch.challengeReviews.length > 1) return undefined;
  return `sha256:${createHash('sha256')
    .update(
      JSON.stringify({
        idempotencyKey,
        entry: batch.entries[0],
        evidenceCards: batch.evidenceCards,
        challengeReview: batch.challengeReviews[0],
      }),
    )
    .digest('hex')}`;
}

function commitMessage(
  batch: RepositoryMutationBatch,
  metadata: CommitMetadata,
  fingerprint: string,
): string {
  const entryIds = batch.entries.map((entry) => entry.frontmatter.id);
  const evidenceIds = batch.evidenceCards.map((card) => card.frontmatter.id);
  const reviewIds = batch.challengeReviews.map((review) => review.frontmatter.id);
  const regressionCaseIds = (batch.regressionCases ?? []).map((testCase) => testCase.id);
  return [
    batch.entries.length === 1
      ? `knowledge(capture): upsert ${batch.entries[0]?.frontmatter.knowledge_type ?? 'entry'}`
      : `knowledge(maintain): atomic structural batch (${String(batch.entries.length)} entries)`,
    '',
    `Entry-IDs: ${entryIds.join(',') || 'none'}`,
    `Evidence-IDs: ${evidenceIds.join(',') || 'none'}`,
    `Review-IDs: ${reviewIds.join(',') || 'none'}`,
    `Regression-Case-IDs: ${regressionCaseIds.join(',') || 'none'}`,
    `Operation-ID: ${metadata.operationId}`,
    'Schema-Version: 1',
    `Tool-Version: ${APPLICATION_VERSION}`,
    `Risk-Level: ${metadata.riskLevel}`,
    `Operation-Fingerprint: ${fingerprint}`,
  ].join('\n');
}

function assertValidBatch(batch: RepositoryMutationBatch): void {
  const groups = [
    batch.entries.map((entry) => entry.frontmatter.id),
    batch.evidenceCards.map((card) => card.frontmatter.id),
    batch.challengeReviews.map((review) => review.frontmatter.id),
    (batch.regressionCases ?? []).map((testCase) => testCase.id),
  ];
  if (batch.entries.length === 0 || groups.some((ids) => new Set(ids).size !== ids.length)) {
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'An atomic batch requires at least one entry and unique artifact IDs.',
      false,
      'Submit each entry, evidence card, and review at most once.',
    );
  }
  const managedChanges =
    1 +
    batch.entries.length * 2 +
    batch.evidenceCards.length * 2 +
    batch.challengeReviews.length * 2 +
    (batch.regressionCases ?? []).length * 2;
  if (managedChanges > 201) {
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'The atomic batch exceeds the managed change limit.',
      false,
      'Reduce the structural operation to at most 100 submitted artifacts.',
    );
  }
}

function assertNoPathCollisions(batch: RepositoryMutationBatch, state: LoadedState): void {
  const groups = [
    {
      submitted: batch.entries.map((entry) => [entry.frontmatter.id, knowledgePath(entry)] as const),
      existing: state.pathsById,
    },
    {
      submitted: batch.evidenceCards.map((card) => [card.frontmatter.id, evidencePath(card)] as const),
      existing: state.evidencePathsById,
    },
    {
      submitted: batch.challengeReviews.map(
        (review) => [review.frontmatter.id, challengeReviewPath(review)] as const,
      ),
      existing: state.reviewPathsById,
    },
    {
      submitted: (batch.regressionCases ?? []).map(
        (testCase) => [testCase.id, retrievalRegressionCasePath(testCase)] as const,
      ),
      existing: state.regressionCasePathsById,
    },
  ];
  const collisions: string[] = [];
  for (const group of groups) {
    const submittedIds = new Set(group.submitted.map(([id]) => id));
    const ownerByPath = new Map<string, string>();
    for (const [id, path] of group.existing) {
      if (!submittedIds.has(id)) ownerByPath.set(path, id);
    }
    for (const [id, path] of group.submitted) {
      const owner = ownerByPath.get(path);
      if (owner !== undefined && owner !== id) collisions.push(path);
      ownerByPath.set(path, id);
    }
  }
  if (collisions.length > 0) {
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'Two canonical artifacts resolve to the same managed repository path.',
      false,
      'Use distinct titles or IDs so each artifact has a unique canonical path.',
      [...new Set(collisions)].sort().map((path) => ({ category: 'managed-path-collision', path })),
    );
  }
}

function headConflict(): AppError {
  return new AppError(
    'HEAD_CONFLICT',
    'The repository head changed before the atomic commit.',
    true,
    'Reload the latest repository state and regenerate the proposal.',
  );
}
