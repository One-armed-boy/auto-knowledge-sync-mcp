export type ErrorCode =
  | 'APPROVAL_REQUIRED'
  | 'CONFIG_INVALID'
  | 'HEAD_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INCOMPLETE_ENTRY'
  | 'INTERNAL_ERROR'
  | 'KNOWLEDGE_NOT_FOUND'
  | 'PRIVACY_REJECTED'
  | 'PROPOSAL_EXPIRED'
  | 'PROPOSAL_NOT_FOUND'
  | 'SOURCE_COMPARISON_REQUIRED';

export interface SafeErrorDetails {
  readonly category: string;
  readonly path?: string;
}

export class AppError extends Error {
  public constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable = false,
    public readonly remediation?: string,
    public readonly details: readonly SafeErrorDetails[] = [],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

