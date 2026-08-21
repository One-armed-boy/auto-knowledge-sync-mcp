import { AppError } from '../domain/errors.js';

const IMMUTABLE_IMAGE = /^([a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+)@sha256:([0-9a-f]{64})$/u;

export interface ImmutableImageReference {
  readonly repository: string;
  readonly digest: `sha256:${string}`;
  readonly reference: string;
}

export function parseImmutableImageReference(value: string): ImmutableImageReference {
  const match = IMMUTABLE_IMAGE.exec(value);
  const repository = match?.[1];
  const digestHex = match?.[2];
  if (repository === undefined || digestHex === undefined) {
    throw new AppError(
      'CONFIG_INVALID',
      'The Docker image reference must be a lowercase repository pinned to a full sha256 digest.',
      false,
      'Pass ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<64-lowercase-hex-digest>.',
    );
  }
  const digest = `sha256:${digestHex}` as const;
  return { repository, digest, reference: `${repository}@${digest}` };
}

export function assertRunnableImageReference(value: string): void {
  if (value.endsWith(':local')) return;
  parseImmutableImageReference(value);
}
