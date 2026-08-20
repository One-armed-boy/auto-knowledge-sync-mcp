import { createHash } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';

import { asyncBufferFromFile, parquetReadObjects } from 'hyparquet';
import { z } from 'zod';

const LANGUAGE_CODES = {
  Dutch: 'nl',
  English: 'en',
  France: 'fr',
  German: 'de',
  Italian: 'it',
  Spanish: 'es',
  Swedish: 'sv',
} as const;

export const GRETEL_SNAPSHOT_LANGUAGES = Object.values(LANGUAGE_CODES);
export const GRETEL_RECORDS_PER_LANGUAGE = 50;

const rawSpanSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    label: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/u),
  })
  .strict();
const rawRowSchema = z
  .object({
    language: z.enum(Object.keys(LANGUAGE_CODES) as [keyof typeof LANGUAGE_CODES, ...(keyof typeof LANGUAGE_CODES)[]]),
    generated_text: z.string().min(1).max(100_000),
    pii_spans: z.string().min(2).max(100_000),
  })
  .loose();
const snapshotSpanSchema = rawSpanSchema;
const snapshotRecordSchema = z
  .object({
    schema_version: z.literal(1),
    record_id: z.string().regex(/^[0-9a-f]{32}$/u),
    source_row: z.number().int().nonnegative(),
    language: z.enum(GRETEL_SNAPSHOT_LANGUAGES as [string, ...string[]]),
    offset_unit: z.literal('unicode-code-point'),
    end_exclusive: z.literal(true),
    text: z.string().min(1).max(100_000),
    spans: z.array(snapshotSpanSchema).min(1).max(1_000),
  })
  .strict();

export type GretelSnapshotRecord = z.infer<typeof snapshotRecordSchema>;

export async function readGretelParquetRows(path: string): Promise<readonly unknown[]> {
  await assertBoundedRegularFile(path, 10 * 1024 * 1024);
  const file = await asyncBufferFromFile(path);
  return parquetReadObjects({
    file,
    columns: ['language', 'generated_text', 'pii_spans'],
  });
}

export function buildGretelSpanSnapshot(rows: readonly unknown[]): readonly GretelSnapshotRecord[] {
  const lanes = new Map<string, GretelSnapshotRecord[]>();
  for (const [sourceRow, value] of rows.entries()) {
    const row = rawRowSchema.parse(value);
    const spans = z.array(rawSpanSchema).max(1_000).parse(JSON.parse(row.pii_spans) as unknown);
    if (spans.length === 0) continue;
    const codePointLength = unicodeCodePointLength(row.generated_text);
    for (const span of spans) {
      if (span.end <= span.start || span.end > codePointLength) {
        throw new Error('Gretel span bounds do not fit the declared Unicode code-point unit.');
      }
    }
    const language = LANGUAGE_CODES[row.language];
    const recordDigest = createHash('sha256')
      .update(`${language}\u0000${row.generated_text}\u0000${row.pii_spans}`)
      .digest('hex');
    const record = snapshotRecordSchema.parse({
      schema_version: 1,
      record_id: recordDigest.slice(0, 32),
      source_row: sourceRow,
      language,
      offset_unit: 'unicode-code-point',
      end_exclusive: true,
      text: row.generated_text,
      spans,
    });
    const lane = lanes.get(language) ?? [];
    lane.push(record);
    lanes.set(language, lane);
  }

  const selected = GRETEL_SNAPSHOT_LANGUAGES.flatMap((language) => {
    const lane = lanes.get(language) ?? [];
    if (lane.length < GRETEL_RECORDS_PER_LANGUAGE) {
      throw new Error('Gretel source does not contain enough non-empty rows for every language lane.');
    }
    return lane
      .sort((left, right) => left.record_id.localeCompare(right.record_id))
      .slice(0, GRETEL_RECORDS_PER_LANGUAGE);
  });
  return selected.sort((left, right) =>
    left.language.localeCompare(right.language) || left.record_id.localeCompare(right.record_id),
  );
}

export function serializeGretelSpanSnapshot(records: readonly GretelSnapshotRecord[]): string {
  validateSnapshotLanes(records);
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
}

export function parseGretelSpanSnapshot(raw: string): readonly GretelSnapshotRecord[] {
  if (Buffer.byteLength(raw, 'utf8') > 10 * 1024 * 1024) {
    throw new Error('Gretel snapshot exceeds the bounded input size.');
  }
  const lines = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n');
  const records = lines.filter((line) => line.length > 0).map((line) =>
    snapshotRecordSchema.parse(JSON.parse(line) as unknown),
  );
  validateSnapshotLanes(records);
  return records;
}

export function digestExternalArtifact(raw: string | Uint8Array): string {
  return createHash('sha256').update(raw).digest('hex');
}

export async function verifyFileSha256(
  path: string,
  expectedSha256: string,
  expectedBytes: number,
): Promise<void> {
  const metadata = await assertBoundedRegularFile(path, 100 * 1024 * 1024);
  if (metadata.size !== expectedBytes) {
    throw new Error('External evaluation artifact size mismatch.');
  }
  const actual = digestExternalArtifact(await readFile(path));
  if (actual !== expectedSha256) throw new Error('External evaluation artifact SHA-256 mismatch.');
}

export async function writeVerifiedSnapshot(
  path: string,
  records: readonly GretelSnapshotRecord[],
  expectedSha256: string,
): Promise<number> {
  const raw = serializeGretelSpanSnapshot(records);
  if (digestExternalArtifact(raw) !== expectedSha256) {
    throw new Error('Generated Gretel snapshot does not match the reviewed SHA-256.');
  }
  await writeFile(path, raw, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return Buffer.byteLength(raw, 'utf8');
}

function validateSnapshotLanes(records: readonly GretelSnapshotRecord[]): void {
  const ids = new Set<string>();
  if (records.length !== GRETEL_SNAPSHOT_LANGUAGES.length * GRETEL_RECORDS_PER_LANGUAGE) {
    throw new Error('Gretel snapshot must contain the reviewed balanced record count.');
  }
  for (const record of records) {
    if (ids.has(record.record_id)) throw new Error('Gretel snapshot record IDs must be unique.');
    ids.add(record.record_id);
    const codePointLength = unicodeCodePointLength(record.text);
    if (record.spans.some((span) => span.end <= span.start || span.end > codePointLength)) {
      throw new Error('Gretel snapshot contains an invalid span boundary.');
    }
  }
  for (const language of GRETEL_SNAPSHOT_LANGUAGES) {
    if (records.filter((record) => record.language === language).length !== GRETEL_RECORDS_PER_LANGUAGE) {
      throw new Error('Gretel snapshot language lanes must remain balanced.');
    }
  }
}

async function assertBoundedRegularFile(path: string, maximumBytes: number) {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maximumBytes) {
    throw new Error('External evaluation input must be a bounded regular file.');
  }
  return metadata;
}

function unicodeCodePointLength(value: string): number {
  return Array.from(value).length;
}
