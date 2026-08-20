import type { Proposal } from '../../domain/types.js';
import type { Clock } from '../../ports/clock.js';
import type { ProposalStore } from '../../ports/proposal-store.js';

export class InMemoryProposalStore implements ProposalStore {
  readonly #proposals = new Map<string, Proposal>();
  readonly #expiredProposalIds = new Set<string>();

  public constructor(private readonly clock: Clock) {}

  public put(proposal: Proposal): void {
    this.#proposals.set(proposal.id, proposal);
  }

  public get(proposalId: string): Proposal | undefined {
    const proposal = this.#proposals.get(proposalId);
    if (proposal === undefined) return undefined;
    if (new Date(proposal.expiresAt).getTime() <= this.clock.now().getTime()) {
      this.#proposals.delete(proposalId);
      this.#expiredProposalIds.add(proposalId);
      return undefined;
    }
    return proposal;
  }

  public wasExpired(proposalId: string): boolean {
    return this.#expiredProposalIds.has(proposalId);
  }

  public findByIdempotencyKey(idempotencyKey: string): Proposal | undefined {
    for (const proposal of this.#proposals.values()) {
      if (proposal.idempotencyKey === idempotencyKey) return this.get(proposal.id);
    }
    return undefined;
  }

  public delete(proposalId: string): void {
    this.#proposals.delete(proposalId);
    this.#expiredProposalIds.delete(proposalId);
  }
}
