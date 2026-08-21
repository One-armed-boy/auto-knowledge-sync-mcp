import { isAbsolute } from 'node:path';

import { z } from 'zod';

import { AppError } from '../../domain/errors.js';
import type { ApprovalMode } from '../../domain/types.js';

const REPOSITORY_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

const currentConfigSchema = z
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

const legacyFlatConfigSchema = z
  .object({
    schema_version: z.literal(0).optional(),
    repository: z.string().regex(REPOSITORY_SLUG).max(201),
    branch: z.string().min(1).max(255).optional(),
    approval_mode: z.enum(['always', 'on_risk', 'never']).optional(),
    privacy_rules_file: z.string().min(1).max(4096).optional(),
    maintenance_budget_ms: z.number().int().min(0).max(2_000).optional(),
  })
  .strict();

const legacyNamedConfigSchema = z
  .object({
    config_version: z.literal(0).optional(),
    repository_slug: z.string().regex(REPOSITORY_SLUG).max(201),
    branch: z.string().min(1).max(255).optional(),
    approval_mode: z.enum(['always', 'on_risk', 'never']).optional(),
    privacy_rules_file: z.string().min(1).max(4096).optional(),
    maintenance_budget_ms: z.number().int().min(0).max(2_000).optional(),
  })
  .strict();

type CurrentConfigDocument = z.infer<typeof currentConfigSchema>;
type LegacyFlatConfigDocument = z.infer<typeof legacyFlatConfigSchema>;
type LegacyNamedConfigDocument = z.infer<typeof legacyNamedConfigSchema>;

export interface CompatibleUserConfig {
  readonly repositorySlug: string;
  readonly branch?: string;
  readonly approvalMode: ApprovalMode;
  readonly privacyRulesFile?: string;
  readonly maintenanceBudgetMs: number;
  readonly sourceSchemaVersion: 0 | 1;
  readonly warnings: readonly string[];
}

export function normalizeConfigDocument(value: unknown): CompatibleUserConfig {
  const current = currentConfigSchema.safeParse(value);
  if (current.success) return normalizeCurrent(current.data);

  const legacyFlat = legacyFlatConfigSchema.safeParse(value);
  if (legacyFlat.success) return normalizeLegacyFlat(legacyFlat.data);

  const legacyNamed = legacyNamedConfigSchema.safeParse(value);
  if (legacyNamed.success) return normalizeLegacyNamed(legacyNamed.data);

  const version = configVersion(value);
  if (version !== undefined && version > 1) {
    throw invalidConfig(
      `The config schema version ${String(version)} is newer than this image supports.`,
      'Upgrade the MCP image before using this config file.',
    );
  }
  throw invalidConfig(
    'The config file is not valid for this server version.',
    'Regenerate it with init or correct the documented schema without adding unknown fields.',
  );
}

function normalizeCurrent(document: CurrentConfigDocument): CompatibleUserConfig {
  if (document.search?.vector?.enabled === true) {
    throw invalidConfig(
      'Vector retrieval is not available in this image.',
      'Set search.vector.enabled to false until an image with the selected vector adapter is installed.',
    );
  }
  const customRulesFile = document.privacy?.custom_rules_file;
  assertAbsolutePrivacyPath(customRulesFile);
  return {
    repositorySlug: document.repository.slug,
    ...(document.repository.branch === undefined || document.repository.branch === 'auto-detect'
      ? {}
      : { branch: document.repository.branch }),
    approvalMode: document.publishing?.approval_mode ?? 'always',
    ...(customRulesFile === undefined ? {} : { privacyRulesFile: customRulesFile }),
    maintenanceBudgetMs: document.maintenance?.inline_budget_ms ?? 200,
    sourceSchemaVersion: 1,
    warnings: [],
  };
}

function normalizeLegacyFlat(document: LegacyFlatConfigDocument): CompatibleUserConfig {
  assertAbsolutePrivacyPath(document.privacy_rules_file);
  return {
    repositorySlug: document.repository,
    ...(document.branch === undefined || document.branch === 'auto-detect'
      ? {}
      : { branch: document.branch }),
    approvalMode: document.approval_mode ?? 'always',
    ...(document.privacy_rules_file === undefined
      ? {}
      : { privacyRulesFile: document.privacy_rules_file }),
    maintenanceBudgetMs: document.maintenance_budget_ms ?? 200,
    sourceSchemaVersion: 0,
    warnings: [
      'legacy-config-flat: read-only compatibility adapter applied; init will not rewrite this file automatically.',
    ],
  };
}

function normalizeLegacyNamed(document: LegacyNamedConfigDocument): CompatibleUserConfig {
  assertAbsolutePrivacyPath(document.privacy_rules_file);
  return {
    repositorySlug: document.repository_slug,
    ...(document.branch === undefined || document.branch === 'auto-detect'
      ? {}
      : { branch: document.branch }),
    approvalMode: document.approval_mode ?? 'always',
    ...(document.privacy_rules_file === undefined
      ? {}
      : { privacyRulesFile: document.privacy_rules_file }),
    maintenanceBudgetMs: document.maintenance_budget_ms ?? 200,
    sourceSchemaVersion: 0,
    warnings: [
      'legacy-config-named: read-only compatibility adapter applied; init will not rewrite this file automatically.',
    ],
  };
}

function assertAbsolutePrivacyPath(path: string | undefined): void {
  if (path !== undefined && !isAbsolute(path)) {
    throw invalidConfig('The privacy rules path must be absolute.');
  }
}

function configVersion(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const candidate = record.schema_version ?? record.config_version;
  return typeof candidate === 'number' && Number.isInteger(candidate) ? candidate : undefined;
}

function invalidConfig(message: string, remediation?: string): AppError {
  return new AppError('CONFIG_INVALID', message, false, remediation);
}
