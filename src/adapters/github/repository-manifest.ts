import { randomBytes } from 'node:crypto';

import { parse, stringify } from 'yaml';
import { z } from 'zod';

import { AppError } from '../../domain/errors.js';
import type { Clock } from '../../ports/clock.js';

export const CURRENT_REPOSITORY_SCHEMA = 1;

const manifestSchema = z
  .object({
    repository_id: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
    repository_schema_version: z.number().int().min(1),
    minimum_reader_version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u),
    minimum_writer_version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u),
    initialized_at: z.iso.datetime({ offset: true }),
    last_migration_id: z.string().nullable(),
  })
  .strict();

export type RepositoryManifest = z.infer<typeof manifestSchema>;

export function createManifest(clock: Clock): RepositoryManifest {
  return {
    repository_id: uuidV7(clock.now()),
    repository_schema_version: CURRENT_REPOSITORY_SCHEMA,
    minimum_reader_version: '0.2.0',
    minimum_writer_version: '0.2.0',
    initialized_at: clock.now().toISOString(),
    last_migration_id: null,
  };
}

export function parseManifest(source: string): RepositoryManifest {
  try {
    const manifest = manifestSchema.parse(parse(source));
    if (manifest.repository_schema_version > CURRENT_REPOSITORY_SCHEMA) {
      throw new AppError(
        'SCHEMA_TOO_NEW',
        'The repository schema is newer than this server can safely read.',
        false,
        'Upgrade the MCP image before accessing this repository.',
      );
    }
    return manifest;
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      'MIGRATION_FAILED',
      'The repository manifest is invalid.',
      false,
      'Repair the manifest from Git history before retrying.',
      [{ category: 'manifest-validation', path: '.knowledge-repo/manifest.yaml' }],
    );
  }
}

export function serializeManifest(manifest: RepositoryManifest): string {
  return stringify(manifest, { lineWidth: 0, sortMapEntries: true });
}

function uuidV7(date: Date): string {
  const bytes = randomBytes(16);
  let timestamp = BigInt(date.getTime());
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(timestamp & 0xffn);
    timestamp >>= 8n;
  }
  const byte6 = bytes[6] ?? 0;
  const byte8 = bytes[8] ?? 0;
  bytes[6] = (byte6 & 0x0f) | 0x70;
  bytes[8] = (byte8 & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
