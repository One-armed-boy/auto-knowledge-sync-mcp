import { lstat, readFile } from 'node:fs/promises';

import { AppError } from '../../domain/errors.js';
import type { ApprovalMode } from '../../domain/types.js';

export interface AppConfig {
  readonly repositorySlug: string;
  readonly approvalMode: ApprovalMode;
  readonly proposalTtlMs: number;
  readonly maintenanceBudgetMs: number;
}

export function createDefaultConfig(
  repositorySlug = 'memory/local-specification',
  approvalMode: ApprovalMode = 'always',
): AppConfig {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repositorySlug)) {
    throw new AppError(
      'CONFIG_INVALID',
      'Repository must use the owner/name form.',
      false,
      'Pass --repository owner/name.',
    );
  }
  if (!(['always', 'on_risk', 'never'] as const).includes(approvalMode)) {
    throw new AppError(
      'CONFIG_INVALID',
      'Approval mode must be always, on_risk, or never.',
    );
  }
  return {
    repositorySlug,
    approvalMode,
    proposalTtlMs: 30 * 60 * 1000,
    maintenanceBudgetMs: 200,
  };
}

export async function readSecretFile(path: string): Promise<string> {
  let metadata;
  try {
    metadata = await lstat(path);
  } catch {
    throw new AppError(
      'CONFIG_INVALID',
      'The configured secret file cannot be read.',
      false,
      'Create the PAT file at the configured absolute path with permission 0600.',
    );
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new AppError(
      'CONFIG_INVALID',
      'The secret path must be a regular file and not a symbolic link.',
    );
  }
  if (metadata.size > 16 * 1024) {
    throw new AppError('CONFIG_INVALID', 'The secret file exceeds the maximum allowed size.');
  }
  if ((metadata.mode & 0o077) !== 0) {
    throw new AppError(
      'CONFIG_INVALID',
      'The secret file must not be accessible by group or other users.',
      false,
      'Set the secret file permission to 0600.',
    );
  }
  const secret = (await readFile(path, 'utf8')).trim();
  if (secret.length === 0) {
    throw new AppError('CONFIG_INVALID', 'The secret file is empty.');
  }
  return secret;
}
