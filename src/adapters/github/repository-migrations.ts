import { createHash } from 'node:crypto';

import { z } from 'zod';

import { AppError } from '../../domain/errors.js';
import type { RepositoryManifest } from './repository-manifest.js';
import { CURRENT_REPOSITORY_SCHEMA } from './repository-manifest.js';

const ledgerEntrySchema = z
  .object({
    id: z.string().regex(/^[0-9]{8}_[0-9]{3}_[a-z0-9]+(?:_[a-z0-9]+)*$/u),
    checksum: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
    from: z.number().int().min(1),
    to: z.number().int().min(2),
    tool_version: z.string(),
    applied_at: z.iso.datetime({ offset: true }),
    base_commit: z.string().min(7),
    result_commit: z.string().min(7),
  })
  .strict();

export interface RepositoryMigration {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly checksum: string;
  readonly classification: 'mechanical' | 'semantic' | 'destructive';
}

export class RepositoryMigrationRunner {
  public constructor(private readonly migrations: readonly RepositoryMigration[]) {}

  public assertCompatible(manifest: RepositoryManifest, ledgerSource: string): void {
    const ledger = ledgerSource
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        try {
          return ledgerEntrySchema.parse(JSON.parse(line));
        } catch {
          throw migrationFailure('migration-ledger-invalid');
        }
      });
    const ids = new Set<string>();
    for (const [index, entry] of ledger.entries()) {
      if (ids.has(entry.id)) throw migrationFailure('migration-ledger-duplicate');
      ids.add(entry.id);
      if (entry.to !== entry.from + 1) throw migrationFailure('migration-ledger-non-contiguous');
      const previous = ledger[index - 1];
      if (previous !== undefined && previous.to !== entry.from) {
        throw migrationFailure('migration-ledger-out-of-order');
      }
    }
    const ledgerLast = ledger.at(-1)?.id ?? null;
    if (ledgerLast !== manifest.last_migration_id) {
      throw migrationFailure('migration-ledger-manifest-mismatch');
    }
    if (manifest.repository_schema_version > CURRENT_REPOSITORY_SCHEMA) {
      throw new AppError('SCHEMA_TOO_NEW', 'The repository schema requires a newer MCP image.');
    }
    if (manifest.repository_schema_version === CURRENT_REPOSITORY_SCHEMA) return;

    let version = manifest.repository_schema_version;
    while (version < CURRENT_REPOSITORY_SCHEMA) {
      const migration = this.migrations.find((candidate) => candidate.from === version);
      if (migration?.to !== version + 1) {
        throw migrationFailure('migration-chain-missing');
      }
      const expectedChecksum = checksumOf({
        id: migration.id,
        from: migration.from,
        to: migration.to,
        classification: migration.classification,
      });
      if (migration.checksum !== expectedChecksum) throw migrationFailure('migration-checksum-mismatch');
      if (migration.classification !== 'mechanical') {
        throw new AppError(
          'MIGRATION_APPROVAL_REQUIRED',
          'The pending repository migration can change knowledge meaning or remove information.',
          false,
          'Review and explicitly approve the migration plan.',
        );
      }
      version = migration.to;
    }
  }
}

export const repositoryMigrationRunner = new RepositoryMigrationRunner([]);

export function checksumOf(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function migrationFailure(category: string): AppError {
  return new AppError(
    'MIGRATION_FAILED',
    'Repository migration history is inconsistent.',
    false,
    'Repair the manifest and ledger from Git history before allowing writes.',
    [{ category, path: '.knowledge-repo/migrations.jsonl' }],
  );
}
