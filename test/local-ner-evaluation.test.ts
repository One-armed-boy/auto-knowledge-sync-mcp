import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import type { GretelSnapshotRecord } from '../src/evaluation/gretel-span-snapshot.js';
import { parseLocalNerManifest, parseLocalNerPredictions } from '../src/evaluation/local-ner-provenance.js';
import { evaluateLocalNerSpanCandidate } from '../src/evaluation/local-ner-span-evaluation.js';

describe('local NER candidate evaluation', () => {
  it('pins a commercially usable external-only candidate', async () => {
    const manifest = parseLocalNerManifest(JSON.parse(
      await readFile('evaluation/local-ner-candidates.v1.json', 'utf8'),
    ) as unknown);
    const selected = manifest.candidates.find((candidate) => candidate.id === manifest.selected_candidate);
    expect(selected?.license).toBe('Apache-2.0');
    expect(selected?.decision).toBe('experimental-only');
    expect(selected?.artifacts).toContainEqual(expect.objectContaining({
      path: 'model.safetensors',
      sha256: '0280f6f39f6012da50b6640bad438d9b7e763a1b0102094115d1b710c4dd79b6',
    }));
    expect(manifest.policy).toMatchObject({ payload_location: 'external-only', default_image_inclusion: false });
  });

  it('measures model-only and incremental union recall without storing values', () => {
    const text = '😀 Alice uses user@example.test';
    const aliceStart = codePointIndex(text, 'Alice');
    const emailStart = codePointIndex(text, 'user@example.test');
    const record: GretelSnapshotRecord = {
      schema_version: 1,
      record_id: 'b'.repeat(32),
      source_row: 0,
      language: 'en',
      offset_unit: 'unicode-code-point',
      end_exclusive: true,
      text,
      spans: [
        { start: aliceStart, end: aliceStart + 5, label: 'name' },
        { start: emailStart, end: emailStart + 17, label: 'email' },
      ],
    };
    const predictions = parseLocalNerPredictions({
      schema_version: 1,
      candidate_id: 'fastino-gliner2-privacy-filter-pii-multi',
      model_revision: 'c153999da5f4c509df4322b0c6a1baf3d2c284d7',
      threshold: 0.5,
      labels: ['person', 'email'],
      runtime: {
        python: '3.11.13', gliner2: '1.3.2', transformers: '5.15.1', torch: '2.13.0',
        threads: 4, batch_size: 1, initialization_ms: 1, inference_total_ms: 2,
        per_record_amortized_ms: { mean: 2, p50: 2, p95: 2, maximum: 2 }, max_rss_kib: 1,
      },
      records: [{
        record_id: record.record_id,
        language: 'en',
        amortized_duration_ms: 2,
        spans: [
          { start: aliceStart, end: aliceStart + 5, label: 'person', confidence: 0.9 },
          { start: emailStart, end: emailStart + 17, label: 'email', confidence: 0.9 },
        ],
      }],
    });
    expect(JSON.stringify(predictions)).not.toContain('Alice');
    const report = evaluateLocalNerSpanCandidate([record], predictions);
    expect(report.exact_span_recall).toMatchObject({ numerator: 2, denominator: 2, value: 1 });
    expect(report.built_in_overlap_span_recall.numerator).toBe(1);
    expect(report.incremental_gold_spans_over_built_in).toBe(1);
    expect(report.union_overlap_span_recall.numerator).toBe(2);
  });
});

function codePointIndex(text: string, value: string): number {
  return Array.from(text.slice(0, text.indexOf(value))).length;
}
