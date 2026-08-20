import { lstat, readFile } from 'node:fs/promises';

import { z } from 'zod';

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);
const revisionSchema = z.string().regex(/^[0-9a-f]{40}$/u);

const artifactSchema = z.object({
  path: z.string().min(1).max(500),
  sha256: sha256Schema,
  size_bytes: z.number().int().positive(),
}).strict();

const candidateSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,99}$/u),
  title: z.string().min(3).max(200),
  canonical_url: z.url().refine((value) => value.startsWith('https://')),
  upstream_revision: revisionSchema,
  license: z.string().min(2).max(100),
  languages: z.array(z.string().regex(/^[a-z]{2,12}$/u)).min(1).max(100),
  decision: z.enum(['experimental-only', 'not-selected', 'reject']),
  decision_reason: z.string().min(20).max(1_000),
  artifacts: z.array(artifactSchema).max(20),
}).strict();

const manifestSchema = z.object({
  schema_version: z.literal(1),
  reviewed_at: z.iso.date(),
  selected_candidate: z.literal('fastino-gliner2-privacy-filter-pii-multi'),
  policy: z.object({
    payload_location: z.literal('external-only'),
    default_image_inclusion: z.literal(false),
    require_immutable_revision: z.literal(true),
    require_commercial_compatible_license: z.literal(true),
  }).strict(),
  evaluated_runtime: z.object({
    python: z.literal('3.11.13'),
    gliner2: z.literal('1.3.2'),
    gliner2_wheel_sha256: sha256Schema,
    transformers: z.literal('5.15.1'),
    torch: z.literal('2.13.0'),
    platform: z.literal('linux-arm64-cpu'),
    visible_cpu_cores: z.literal(4),
    shared_host: z.literal(true),
    model_directory_bytes: z.literal(1_244_459_689),
    resolved_venv_bytes: z.literal(4_860_774_571),
    python_runtime_bytes: z.literal(90_124_319),
    first_observed_process: z.object({
      scope: z.literal('model initialization plus one short inference'),
      elapsed_ms: z.literal(107_020),
      max_rss_kib: z.literal(3_233_996),
    }).strict(),
  }).strict(),
  candidates: z.array(candidateSchema).min(1).max(20),
}).strict().superRefine((manifest, context) => {
  const ids = new Set<string>();
  for (const [index, candidate] of manifest.candidates.entries()) {
    if (ids.has(candidate.id)) {
      context.addIssue({ code: 'custom', message: 'Candidate IDs must be unique.', path: ['candidates', index, 'id'] });
    }
    ids.add(candidate.id);
  }
  const selected = manifest.candidates.find((candidate) => candidate.id === manifest.selected_candidate);
  if (selected?.decision !== 'experimental-only' || selected.license !== 'Apache-2.0') {
    context.addIssue({ code: 'custom', message: 'Selected candidate must be an experimental-only Apache-2.0 candidate.' });
  }
});

const predictedSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  label: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/u),
  confidence: z.number().min(0).max(1),
}).strict().refine((span) => span.end > span.start, 'Prediction spans must be non-empty.');

const predictionRecordSchema = z.object({
  record_id: z.string().regex(/^[0-9a-f]{32}$/u),
  language: z.string().regex(/^[a-z]{2,12}$/u),
  amortized_duration_ms: z.number().nonnegative(),
  spans: z.array(predictedSpanSchema).max(10_000),
}).strict();

const predictionsSchema = z.object({
  schema_version: z.literal(1),
  candidate_id: z.literal('fastino-gliner2-privacy-filter-pii-multi'),
  model_revision: revisionSchema,
  threshold: z.number().gt(0).lt(1),
  labels: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,63}$/u)).min(1).max(100),
  runtime: z.object({
    python: z.string(),
    gliner2: z.string(),
    transformers: z.string(),
    torch: z.string(),
    threads: z.number().int().positive(),
    batch_size: z.number().int().positive(),
    initialization_ms: z.number().nonnegative(),
    inference_total_ms: z.number().nonnegative(),
    per_record_amortized_ms: z.object({
      mean: z.number().nonnegative(),
      p50: z.number().nonnegative(),
      p95: z.number().nonnegative(),
      maximum: z.number().nonnegative(),
    }).strict(),
    max_rss_kib: z.number().int().positive(),
  }).strict(),
  records: z.array(predictionRecordSchema).min(1).max(10_000),
}).strict().superRefine((predictions, context) => {
  const ids = new Set<string>();
  const labels = new Set(predictions.labels);
  for (const [index, record] of predictions.records.entries()) {
    if (ids.has(record.record_id)) {
      context.addIssue({ code: 'custom', message: 'Prediction record IDs must be unique.', path: ['records', index, 'record_id'] });
    }
    ids.add(record.record_id);
    for (const [spanIndex, span] of record.spans.entries()) {
      if (!labels.has(span.label)) {
        context.addIssue({ code: 'custom', message: 'Prediction label was not declared.', path: ['records', index, 'spans', spanIndex, 'label'] });
      }
    }
  }
});

export type LocalNerManifest = z.infer<typeof manifestSchema>;
export type LocalNerPredictions = z.infer<typeof predictionsSchema>;

export function parseLocalNerManifest(value: unknown): LocalNerManifest {
  return manifestSchema.parse(value);
}

export function parseLocalNerPredictions(value: unknown): LocalNerPredictions {
  return predictionsSchema.parse(value);
}

export async function readLocalNerPredictions(path: string): Promise<LocalNerPredictions> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 100 * 1024 * 1024) {
    throw new Error('Local NER predictions must be a bounded regular file.');
  }
  return parseLocalNerPredictions(JSON.parse(await readFile(path, 'utf8')) as unknown);
}
