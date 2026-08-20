import type { Proposal } from '../domain/types.js';

export interface ProposalStore {
  put(proposal: Proposal): void;
  get(proposalId: string): Proposal | undefined;
  wasExpired(proposalId: string): boolean;
  findByIdempotencyKey(idempotencyKey: string): Proposal | undefined;
  delete(proposalId: string): void;
}
