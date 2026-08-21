import { AppError } from '../../domain/errors.js';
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
import type { KnowledgeRepository } from '../../ports/knowledge-repository.js';

export class InMemoryKnowledgeRepository implements KnowledgeRepository {
  public readonly adapterName = 'in-memory-m1';
  readonly #entries = new Map<string, KnowledgeEntry>();
  readonly #evidence = new Map<string, EvidenceCard>();
  readonly #reviews = new Map<string, ChallengeReview>();
  readonly #regressionCases = new Map<string, RetrievalRegressionCase>();
  readonly #operationResults = new Map<string, { digest: string; result: CommitResult }>();
  #revision = 0;

  public snapshot(): Promise<RepositorySnapshot> {
    return Promise.resolve({
      head: this.revisionHead(),
      entries: [...this.#entries.values()],
      evidence: [...this.#evidence.values()],
      reviews: [...this.#reviews.values()],
      regressionCases: [...this.#regressionCases.values()],
    });
  }

  public currentHead(): Promise<string> {
    return Promise.resolve(this.revisionHead());
  }

  public get(entryId: string): Promise<KnowledgeEntry | undefined> {
    return Promise.resolve(this.#entries.get(entryId));
  }

  public diagnostics(): Promise<Record<string, unknown>> {
    return Promise.resolve({ initialized: true, writable: true, persistent: false });
  }

  public commitUpsert(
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

  public commitBatch(
    expectedHead: string,
    batch: RepositoryMutationBatch,
    metadata: CommitMetadata,
  ): Promise<CommitResult> {
    assertUniqueBatchIds(batch);
    const digest = JSON.stringify(batch);
    const previous = this.#operationResults.get(metadata.idempotencyKey);
    if (previous !== undefined) {
      if (previous.digest !== digest) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'The idempotency key was already used with different content.',
          false,
          'Use a new idempotency key for a different mutation.',
        );
      }
      return Promise.resolve({ ...previous.result, duplicate: true });
    }

    if (expectedHead !== this.revisionHead()) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The repository head changed before the commit.',
        true,
        'Regenerate the proposal from the latest repository head.',
      );
    }

    for (const entry of batch.entries) this.#entries.set(entry.frontmatter.id, entry);
    for (const card of batch.evidenceCards) this.#evidence.set(card.frontmatter.id, card);
    for (const review of batch.challengeReviews) this.#reviews.set(review.frontmatter.id, review);
    for (const testCase of batch.regressionCases ?? []) {
      this.#regressionCases.set(testCase.id, testCase);
    }
    this.#revision += 1;
    const result: CommitResult = {
      head: this.revisionHead(),
      changedEntryIds: batch.entries.map((entry) => entry.frontmatter.id),
      changedEvidenceIds: batch.evidenceCards.map((card) => card.frontmatter.id),
      changedReviewIds: batch.challengeReviews.map((review) => review.frontmatter.id),
      changedRegressionCaseIds: (batch.regressionCases ?? []).map((testCase) => testCase.id),
      duplicate: false,
    };
    this.#operationResults.set(metadata.idempotencyKey, { digest, result });
    return Promise.resolve(result);
  }

  private revisionHead(): string {
    return `memory-head-${String(this.#revision)}`;
  }
}

function assertUniqueBatchIds(batch: RepositoryMutationBatch): void {
  const groups = [
    batch.entries.map((entry) => entry.frontmatter.id),
    batch.evidenceCards.map((card) => card.frontmatter.id),
    batch.challengeReviews.map((review) => review.frontmatter.id),
    (batch.regressionCases ?? []).map((testCase) => testCase.id),
  ];
  if (groups.some((ids) => new Set(ids).size !== ids.length)) {
    throw new AppError(
      'INCOMPLETE_ENTRY',
      'An atomic batch cannot contain duplicate artifact IDs.',
      false,
      'Submit each entry, evidence card, and review at most once.',
    );
  }
}
