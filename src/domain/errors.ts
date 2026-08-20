export type ErrorCode =
  | 'APPROVAL_REQUIRED'
  | 'AUTH_FAILED'
  | 'BRANCH_PROTECTED'
  | 'CONFIG_INVALID'
  | 'GITHUB_API_ERROR'
  | 'GITHUB_RESPONSE_INVALID'
  | 'HEAD_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INCOMPLETE_ENTRY'
  | 'INTERNAL_ERROR'
  | 'KNOWLEDGE_NOT_FOUND'
  | 'MIGRATION_FAILED'
  | 'MIGRATION_APPROVAL_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'PRIVACY_REJECTED'
  | 'PROPOSAL_EXPIRED'
  | 'PROPOSAL_NOT_FOUND'
  | 'REPOSITORY_EMPTY'
  | 'REPOSITORY_NOT_FOUND'
  | 'REPOSITORY_UNINITIALIZED'
  | 'SCHEMA_TOO_NEW'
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
