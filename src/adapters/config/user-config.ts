import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { parse, stringify } from 'yaml';
import { z } from 'zod';

import { AppError } from '../../domain/errors.js';
import type { ApprovalMode } from '../../domain/types.js';

const CONFIG_FILE_NAME = 'config.yaml';
const MAX_CONFIG_BYTES = 128 * 1024;
const REPOSITORY_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

const userConfigSchema = z
  .object({
    schema_version: z.literal(1),
    repository: z
      .object({
        slug: z.string().regex(REPOSITORY_SLUG).max(201),
        branch: z.string().min(1).max(255).optional(),
      })
      .strict(),
    publishing: z
      .object({ approval_mode: z.enum(['always', 'on_risk', 'never']).optional() })
      .strict()
      .optional(),
    privacy: z
      .object({
        fail_closed: z.literal(true).optional(),
        custom_rules_file: z.string().min(1).max(4096).optional(),
        require_source_comparison_for_code_context: z.literal(true).optional(),
      })
      .strict()
      .optional(),
    search: z
      .object({
        lexical: z.literal(true).optional(),
        vector: z
          .object({
            enabled: z.boolean().optional(),
            model_id: z.string().min(1).max(200).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    maintenance: z
      .object({ inline_budget_ms: z.number().int().min(0).max(2_000).optional() })
      .strict()
      .optional(),
    logging: z
      .object({
        level: z.enum(['error', 'warn', 'info', 'debug']).optional(),
        content: z.literal('never').optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

type UserConfigDocument = z.infer<typeof userConfigSchema>;

export interface UserConfig {
  readonly repositorySlug: string;
  readonly branch?: string;
  readonly approvalMode: ApprovalMode;
  readonly privacyRulesFile?: string;
  readonly maintenanceBudgetMs: number;
}

export interface InitConfigOptions {
  readonly repositorySlug: string;
  readonly branch?: string;
  readonly advanced: boolean;
  readonly approvalMode: ApprovalMode;
  readonly privacyRulesFile?: string;
}

export interface InitConfigResult {
  readonly path: string;
  readonly status: 'created' | 'unchanged';
}

export const DEFAULT_INIT_OUTPUT_DIRECTORY = join(
  homedir(),
  '.config',
  'auto-knowledge-sync',
);

export async function readUserConfig(path: string): Promise<UserConfig> {
  assertAbsolutePath(path, 'The config file path must be absolute.');
  const metadata = await safeLstat(path, 'The configured config file cannot be read.');
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw invalidConfig('The config path must be a regular file and not a symbolic link.');
  }
  if (metadata.size > MAX_CONFIG_BYTES) {
    throw invalidConfig('The config file exceeds the maximum allowed size.');
  }
  if ((metadata.mode & 0o077) !== 0) {
    throw invalidConfig(
      'The config file must not be accessible by group or other users.',
      'Set the config file permission to 0600.',
    );
  }

  let document: UserConfigDocument;
  try {
    const parsed = userConfigSchema.safeParse(parse(await readFile(path, 'utf8')));
    if (!parsed.success) throw new Error('schema');
    document = parsed.data;
  } catch {
    throw invalidConfig(
      'The config file is not valid for this server version.',
      'Regenerate it with init or correct the documented schema without adding unknown fields.',
    );
  }

  const customRulesFile = document.privacy?.custom_rules_file;
  if (customRulesFile !== undefined) assertAbsolutePath(customRulesFile, 'The privacy rules path must be absolute.');
  if (document.search?.vector?.enabled === true) {
    throw invalidConfig(
      'Vector retrieval is not available in this image.',
      'Set search.vector.enabled to false until an image with the selected vector adapter is installed.',
    );
  }
  return {
    repositorySlug: document.repository.slug,
    ...(document.repository.branch === undefined || document.repository.branch === 'auto-detect'
      ? {}
      : { branch: document.repository.branch }),
    approvalMode: document.publishing?.approval_mode ?? 'always',
    ...(customRulesFile === undefined ? {} : { privacyRulesFile: customRulesFile }),
    maintenanceBudgetMs: document.maintenance?.inline_budget_ms ?? 200,
  };
}

export function renderInitConfig(options: InitConfigOptions): string {
  if (options.privacyRulesFile !== undefined) {
    assertAbsolutePath(options.privacyRulesFile, 'The privacy rules path must be absolute.');
  }
  const repository: Record<string, string> = { slug: options.repositorySlug };
  if (options.branch !== undefined && options.branch !== 'auto-detect') {
    repository.branch = options.branch;
  }
  const document: Record<string, unknown> = {
    schema_version: 1,
    repository,
  };
  if (options.advanced) {
    document.publishing = { approval_mode: options.approvalMode };
    document.privacy = {
      fail_closed: true,
      ...(options.privacyRulesFile === undefined
        ? {}
        : { custom_rules_file: options.privacyRulesFile }),
      require_source_comparison_for_code_context: true,
    };
    document.search = { lexical: true, vector: { enabled: false } };
    document.maintenance = { inline_budget_ms: 200 };
    document.logging = { level: 'info', content: 'never' };
  }
  return stringify(document, { lineWidth: 0, sortMapEntries: false });
}

export async function writeInitConfig(
  outputDirectory: string,
  options: InitConfigOptions,
): Promise<InitConfigResult> {
  assertAbsolutePath(outputDirectory, 'The init output directory must be absolute.');
  try {
    await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  } catch {
    throw invalidConfig(
      'The init output directory cannot be created.',
      'Ensure the parent directory is writable by the current user or container user.',
    );
  }
  const directoryMetadata = await safeLstat(
    outputDirectory,
    'The init output directory cannot be inspected.',
  );
  if (!directoryMetadata.isDirectory() || directoryMetadata.isSymbolicLink()) {
    throw invalidConfig('The init output path must be a directory and not a symbolic link.');
  }
  try {
    await chmod(outputDirectory, 0o700);
  } catch {
    throw invalidConfig(
      'The init output directory permissions cannot be secured.',
      'Set the output directory permission to 0700 and retry.',
    );
  }

  const configPath = join(outputDirectory, CONFIG_FILE_NAME);
  const content = renderInitConfig(options);
  const existing = await existingRegularFile(configPath);
  if (existing !== undefined) {
    if (existing.size > MAX_CONFIG_BYTES) {
      throw invalidConfig('The existing config file exceeds the maximum allowed size.');
    }
    if ((existing.mode & 0o077) !== 0) {
      throw invalidConfig(
        'The existing config file must not be accessible by group or other users.',
        'Set the config file permission to 0600 before rerunning init.',
      );
    }
    let existingContent: string;
    try {
      existingContent = await readFile(configPath, 'utf8');
    } catch {
      throw invalidConfig('The existing config file cannot be read.');
    }
    if (existingContent === content) return { path: configPath, status: 'unchanged' };
    throw invalidConfig(
      'An existing config file differs from the requested init settings.',
      'Review it manually or choose an empty output directory; init never overwrites user configuration.',
    );
  }

  const temporaryPath = join(outputDirectory, `.${CONFIG_FILE_NAME}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rename(temporaryPath, configPath);
  } catch (error: unknown) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    if (error instanceof AppError) throw error;
    throw invalidConfig(
      'The generated config file could not be written.',
      'Ensure the output directory is writable by the container user.',
    );
  }
  try {
    await chmod(configPath, 0o600);
  } catch {
    throw invalidConfig(
      'The generated config file permissions cannot be secured.',
      'Set the config file permission to 0600 and retry.',
    );
  }
  return { path: configPath, status: 'created' };
}

async function existingRegularFile(
  path: string,
): Promise<{ readonly mode: number; readonly size: number } | undefined> {
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) {
      throw invalidConfig('The existing config path must not be a symbolic link.');
    }
    if (!metadata.isFile()) throw invalidConfig('The existing config path must be a regular file.');
    return metadata;
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    if (isMissingFile(error)) return undefined;
    throw invalidConfig('The existing config path cannot be inspected.');
  }
}

async function safeLstat(path: string, message: string) {
  try {
    return await lstat(path);
  } catch {
    throw invalidConfig(message);
  }
}

function assertAbsolutePath(path: string, message: string): void {
  if (!isAbsolute(path)) throw invalidConfig(message);
}

function invalidConfig(message: string, remediation?: string): AppError {
  return new AppError('CONFIG_INVALID', message, false, remediation);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
