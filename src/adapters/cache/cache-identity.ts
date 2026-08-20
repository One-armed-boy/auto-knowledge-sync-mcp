import { createHash } from 'node:crypto';

export function deriveCacheIdentity(input: {
  readonly repositoryNodeId: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly repositorySchema: number;
  readonly indexerVersion: string;
  readonly embeddingModelVersion: string;
}): string {
  const material = [
    input.repositoryNodeId,
    input.branch,
    input.commitSha,
    String(input.repositorySchema),
    input.indexerVersion,
    input.embeddingModelVersion,
  ].join('|');
  return `sha256:${createHash('sha256').update(material).digest('hex')}`;
}
