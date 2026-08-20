import { z } from 'zod';

const candidateSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,99}$/u),
    title: z.string().min(3).max(200),
    canonical_url: z.url().refine((value) => value.startsWith('https://')),
    upstream_revision: z.string().regex(/^[0-9a-f]{40}$/u),
    license: z.string().min(2).max(100),
    origin: z.enum(['synthetic', 'public-derived', 'mixed-or-unclear']),
    languages: z.array(z.string().regex(/^[a-z]{2,12}$/u)).min(1).max(100),
    annotation: z.enum(['character-spans', 'entity-values', 'token-tags', 'generic-ner']),
    decision: z.enum(['admit', 'conditional', 'reject']),
    decision_reason: z.string().min(20).max(1_000),
    payload_checked_in: z.literal(false),
    source_artifact: z
      .object({
        upstream_repository_path: z.string().regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/u),
        relative_artifact_path: z.string().regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/u),
        format: z.literal('parquet'),
        sha256: z.string().regex(/^[0-9a-f]{64}$/u),
        size_bytes: z.number().int().positive().max(100 * 1024 * 1024),
      })
      .strict()
      .nullable()
      .default(null),
    evaluation_snapshot: z
      .object({
        relative_artifact_path: z
          .string()
          .min(1)
          .max(500)
          .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/u),
        sha256: z.string().regex(/^[0-9a-f]{64}$/u),
        size_bytes: z.number().int().positive().max(10 * 1024 * 1024),
        record_count: z.number().int().positive().max(10_000_000),
        format: z.literal('jsonl'),
        offset_unit: z.literal('unicode-code-point'),
        selection: z
          .object({
            strategy: z.literal('lowest-content-sha256-per-language'),
            records_per_language: z.number().int().positive().max(10_000),
            languages: z.array(z.string().regex(/^[a-z]{2,12}$/u)).min(1).max(100),
            exclude_empty_spans: z.literal(true),
          })
          .strict(),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((candidate, context) => {
    if (candidate.decision !== 'admit' && candidate.evaluation_snapshot !== null) {
      context.addIssue({
        code: 'custom',
        message: 'Only admitted datasets may declare an executable evaluation snapshot.',
        path: ['evaluation_snapshot'],
      });
    }
    if (candidate.evaluation_snapshot !== null && candidate.source_artifact === null) {
      context.addIssue({
        code: 'custom',
        message: 'Executable snapshots require a checksum-pinned source artifact.',
        path: ['source_artifact'],
      });
    }
  });

const manifestSchema = z
  .object({
    schema_version: z.literal(1),
    reviewed_at: z.iso.date(),
    policy: z
      .object({
        dataset_payload_location: z.literal('external-only'),
        require_immutable_revision: z.literal(true),
        require_snapshot_sha256_before_evaluation: z.literal(true),
        require_synthetic_or_public_provenance: z.literal(true),
        default_commercial_compatible_licenses: z.array(z.string()).min(1).max(20),
      })
      .strict(),
    candidates: z.array(candidateSchema).min(1).max(100),
  })
  .strict()
  .superRefine((manifest, context) => {
    const ids = new Set<string>();
    for (const [index, candidate] of manifest.candidates.entries()) {
      if (ids.has(candidate.id)) {
        context.addIssue({ code: 'custom', message: 'Dataset candidate IDs must be unique.', path: ['candidates', index, 'id'] });
      }
      ids.add(candidate.id);
      if (
        candidate.decision === 'admit' &&
        !manifest.policy.default_commercial_compatible_licenses.includes(candidate.license)
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Admitted datasets require a policy-approved commercial-compatible license.',
          path: ['candidates', index, 'license'],
        });
      }
    }
  });

export type ExternalDatasetManifest = z.infer<typeof manifestSchema>;

export function parseExternalDatasetManifest(value: unknown): ExternalDatasetManifest {
  return manifestSchema.parse(value);
}

export function executableDatasetCandidates(manifest: ExternalDatasetManifest) {
  return manifest.candidates.filter(
    (candidate) => candidate.decision === 'admit' && candidate.evaluation_snapshot !== null,
  );
}
