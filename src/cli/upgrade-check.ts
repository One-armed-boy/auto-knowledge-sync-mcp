import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { z } from 'zod';

import { AppError } from '../domain/errors.js';
import { parseImmutableImageReference } from './image-reference.js';

const MAX_RELEASE_MANIFEST_BYTES = 64 * 1024;
const SEMANTIC_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

const schemaRange = z
  .object({
    minimum: z.number().int().min(0),
    maximum: z.number().int().min(1),
    target: z.number().int().min(1),
  })
  .strict()
  .refine(
    (value) =>
      value.minimum <= value.maximum &&
      value.target >= value.minimum &&
      value.target <= value.maximum,
    {
      message: 'The schema compatibility range is inconsistent.',
    },
  );

const releaseManifestSchema = z
  .object({
    schema_version: z.literal(1),
    application_version: z.string().regex(SEMANTIC_VERSION),
    source_revision: z.string().regex(/^[0-9a-f]{40}$/u),
    image_ref: z.string(),
    repository_schema: schemaRange,
    config_schema: schemaRange,
    platforms: z
      .array(z.enum(['linux/amd64', 'linux/arm64']))
      .length(2)
      .refine((platforms) => new Set(platforms).size === 2),
  })
  .strict();

export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;
export type UpgradeCheckStatus = 'pass' | 'warn' | 'fail';

export interface UpgradeCheckItem {
  readonly id: string;
  readonly status: UpgradeCheckStatus;
  readonly message: string;
  readonly remediation?: string;
}

export interface UpgradeCheckReport {
  readonly schema_version: 1;
  readonly ok: boolean;
  readonly status: 'up_to_date' | 'upgrade_available' | 'blocked';
  readonly current: {
    readonly application_version: string;
    readonly image_ref: string;
    readonly repository_schema: number;
    readonly config_schema: number;
  };
  readonly candidate: ReleaseManifest;
  readonly checks: readonly UpgradeCheckItem[];
  readonly next_steps: readonly string[];
}

export interface UpgradeCheckErrorReport {
  readonly schema_version: 1;
  readonly ok: false;
  readonly status: 'blocked';
  readonly checks: readonly [];
  readonly next_steps: readonly string[];
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly remediation: string | null;
  };
}

export async function readReleaseManifest(path: string): Promise<ReleaseManifest> {
  if (!isAbsolute(path)) {
    throw invalidManifest('The release manifest path must be absolute.');
  }
  let metadata;
  try {
    metadata = await lstat(path);
  } catch {
    throw invalidManifest('The release manifest cannot be read.');
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw invalidManifest('The release manifest must be a regular file and not a symbolic link.');
  }
  if (metadata.size > MAX_RELEASE_MANIFEST_BYTES) {
    throw invalidManifest('The release manifest exceeds the maximum allowed size.');
  }
  try {
    const manifest = releaseManifestSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    parseImmutableImageReference(manifest.image_ref);
    return manifest;
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    throw invalidManifest('The release manifest is invalid or uses an unsupported schema.');
  }
}

export function createUpgradeCheckReport(input: {
  readonly currentVersion: string;
  readonly currentImageRef: string;
  readonly repositorySchema: number;
  readonly configSchema: number;
  readonly candidate: ReleaseManifest;
}): UpgradeCheckReport {
  assertSemanticVersion(input.currentVersion);
  const currentImage = parseImmutableImageReference(input.currentImageRef);
  const candidateImage = parseImmutableImageReference(input.candidate.image_ref);
  const versionOrder = compareSemanticVersions(
    input.candidate.application_version,
    input.currentVersion,
  );
  const sameDigest = candidateImage.digest === currentImage.digest;
  const checks: UpgradeCheckItem[] = [
    {
      id: 'current-image-pinned',
      status: 'pass',
      message: 'The current image is pinned to a full sha256 digest.',
    },
    currentImage.repository === candidateImage.repository
      ? {
          id: 'image-repository',
          status: 'pass',
          message: 'The candidate uses the same image repository.',
        }
      : {
          id: 'image-repository',
          status: 'fail',
          message: 'The candidate changes the image repository.',
          remediation: 'Use a release manifest published by the currently installed project.',
        },
    versionCheck(versionOrder, sameDigest),
    rangeCheck('repository-schema', input.repositorySchema, input.candidate.repository_schema),
    rangeCheck('config-schema', input.configSchema, input.candidate.config_schema),
    {
      id: 'required-platforms',
      status: 'pass',
      message: 'The release manifest declares linux/amd64 and linux/arm64.',
    },
    {
      id: 'supply-chain-verification',
      status: 'warn',
      message: 'This command validates metadata but does not yet verify a signature or provenance.',
      remediation: 'Do not apply the candidate until its release signature and provenance are verified.',
    },
  ];
  const blocked = checks.some((check) => check.status === 'fail');
  const status = blocked ? 'blocked' : sameDigest ? 'up_to_date' : 'upgrade_available';
  return {
    schema_version: 1,
    ok: !blocked,
    status,
    current: {
      application_version: input.currentVersion,
      image_ref: currentImage.reference,
      repository_schema: input.repositorySchema,
      config_schema: input.configSchema,
    },
    candidate: input.candidate,
    checks,
    next_steps: nextSteps(status),
  };
}

export function formatUpgradeCheckText(report: UpgradeCheckReport): string {
  const lines = [
    'auto-knowledge-sync upgrade check',
    `status: ${report.status.toUpperCase()}`,
    `current: ${report.current.application_version} (${report.current.image_ref})`,
    `candidate: ${report.candidate.application_version} (${report.candidate.image_ref})`,
    '',
    ...report.checks.map((check) => {
      const suffix = check.remediation === undefined ? '' : ` — ${check.remediation}`;
      return `${check.status.toUpperCase().padEnd(4, ' ')} ${check.id}: ${check.message}${suffix}`;
    }),
    '',
    'next steps:',
    ...report.next_steps.map((step) => `- ${step}`),
  ];
  return `${lines.join('\n')}\n`;
}

export function createUpgradeCheckErrorReport(error: unknown): UpgradeCheckErrorReport {
  const safeError =
    error instanceof AppError
      ? {
          code: error.code,
          message: error.message,
          retryable: error.retryable,
          remediation: error.remediation ?? null,
        }
      : {
          code: 'INTERNAL_ERROR',
          message: 'The upgrade check could not complete safely.',
          retryable: false,
          remediation: 'Inspect stderr diagnostics and retry.',
        };
  return {
    schema_version: 1,
    ok: false,
    status: 'blocked',
    checks: [],
    next_steps: [safeError.remediation ?? 'Inspect stderr diagnostics and retry.'],
    error: safeError,
  };
}

function versionCheck(order: number, sameDigest: boolean): UpgradeCheckItem {
  if (order < 0) {
    return {
      id: 'release-version',
      status: 'fail',
      message: 'The candidate version is older than the running version.',
      remediation: 'Use a newer release; downgrade requires the separate rollback runbook.',
    };
  }
  if (order === 0 && !sameDigest) {
    return {
      id: 'release-version',
      status: 'fail',
      message: 'The same application version points to a different image digest.',
      remediation: 'Treat the candidate as a release integrity failure and do not install it.',
    };
  }
  if (order > 0 && sameDigest) {
    return {
      id: 'release-version',
      status: 'fail',
      message: 'A newer application version reuses the currently installed image digest.',
      remediation: 'Treat the candidate as inconsistent release metadata and do not install it.',
    };
  }
  return {
    id: 'release-version',
    status: 'pass',
    message: order === 0 ? 'The installed release is already current.' : 'The candidate version is newer.',
  };
}

function rangeCheck(
  id: string,
  current: number,
  range: ReleaseManifest['repository_schema'],
): UpgradeCheckItem {
  if (current >= range.minimum && current <= range.maximum) {
    return {
      id,
      status: 'pass',
      message: `Schema ${String(current)} is within the candidate range ${String(range.minimum)}..${String(range.maximum)}.`,
    };
  }
  return {
    id,
    status: 'fail',
    message: `Schema ${String(current)} is outside the candidate range ${String(range.minimum)}..${String(range.maximum)}.`,
    remediation: 'Choose a release with a compatible migration path before changing the image digest.',
  };
}

function nextSteps(status: UpgradeCheckReport['status']): readonly string[] {
  if (status === 'blocked') return ['Resolve every failed check; the candidate must not be installed.'];
  if (status === 'up_to_date') return ['Keep the current digest; no client configuration change is needed.'];
  return [
    'Verify the candidate release signature and provenance before installing it.',
    'After verification, update the stable runtime descriptor image_ref; direct Docker registrations must be regenerated.',
    'Run doctor after the first start to verify migration compatibility.',
  ];
}

function assertSemanticVersion(value: string): void {
  if (!SEMANTIC_VERSION.test(value)) {
    throw new AppError('CONFIG_INVALID', 'The running application version is not valid semantic versioning.');
  }
}

function compareSemanticVersions(left: string, right: string): number {
  const leftMatch = SEMANTIC_VERSION.exec(left);
  const rightMatch = SEMANTIC_VERSION.exec(right);
  if (leftMatch === null || rightMatch === null) return 0;
  for (const index of [1, 2, 3]) {
    const comparison = compareNumericIdentifiers(leftMatch[index] ?? '0', rightMatch[index] ?? '0');
    if (comparison !== 0) return comparison;
  }
  return comparePrerelease(leftMatch[4], rightMatch[4]);
}

function comparePrerelease(left: string | undefined, right: string | undefined): number {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  const leftParts = left.split('.');
  const rightParts = right.split('.');
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/u.test(leftPart);
    const rightNumeric = /^\d+$/u.test(rightPart);
    if (leftNumeric && rightNumeric) return compareNumericIdentifiers(leftPart, rightPart);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

function compareNumericIdentifiers(left: string, right: string): number {
  const leftValue = BigInt(left);
  const rightValue = BigInt(right);
  return leftValue === rightValue ? 0 : leftValue < rightValue ? -1 : 1;
}

function invalidManifest(message: string): AppError {
  return new AppError(
    'CONFIG_INVALID',
    message,
    false,
    'Download release-manifest.json from the selected GitHub release artifact and retry.',
  );
}
