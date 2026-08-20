import { AppError } from '../../domain/errors.js';
import type {
  ChallengeReview,
  CommitMetadata,
  CommitResult,
  EvidenceCard,
  KnowledgeEntry,
  RepositorySnapshot,
} from '../../domain/types.js';
import type { KnowledgeRepository } from '../../ports/knowledge-repository.js';

export class InMemoryKnowledgeRepository implements KnowledgeRepository {
  public readonly adapterName = 'in-memory-m1';
  readonly #entries = new Map<string, KnowledgeEntry>();
  readonly #evidence = new Map<string, EvidenceCard>();
  readonly #reviews = new Map<string, ChallengeReview>();
  readonly #operationResults = new Map<string, { digest: string; result: CommitResult }>();
  #revision = 0;

  public snapshot(): Promise<RepositorySnapshot> {
    return Promise.resolve({
      head: this.revisionHead(),
      entries: [...this.#entries.values()],
      evidence: [...this.#evidence.values()],
      reviews: [...this.#reviews.values()],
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
  ): Promise<CommitResult> {
    const digest = JSON.stringify({ entry, evidenceCards, challengeReview });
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

    this.#entries.set(entry.frontmatter.id, entry);
    for (const card of evidenceCards) this.#evidence.set(card.frontmatter.id, card);
    if (challengeReview !== undefined) {
      this.#reviews.set(challengeReview.frontmatter.id, challengeReview);
    }
    this.#revision += 1;
    const result: CommitResult = {
      head: this.revisionHead(),
      changedEntryIds: [entry.frontmatter.id],
      changedEvidenceIds: evidenceCards.map((card) => card.frontmatter.id),
      changedReviewIds:
        challengeReview === undefined ? [] : [challengeReview.frontmatter.id],
      duplicate: false,
    };
    this.#operationResults.set(metadata.idempotencyKey, { digest, result });
    return Promise.resolve(result);
  }

  private revisionHead(): string {
    return `memory-head-${String(this.#revision)}`;
  }
}
