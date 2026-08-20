import { describe, expect, it } from 'vitest';

import { detectBuiltInSensitiveSpans } from '../src/adapters/security/basic-privacy-scanner.js';
import { evaluateExternalSpanBaseline } from '../src/evaluation/external-span-evaluation.js';
import type { GretelSnapshotRecord } from '../src/evaluation/gretel-span-snapshot.js';

describe('external span evaluation', () => {
  it('matches detector UTF-16 offsets against Unicode code-point gold spans', () => {
    const text = '😀 Contact user@example.test for Alice';
    const emailStart = codePointIndex(text, 'user@example.test');
    const nameStart = codePointIndex(text, 'Alice');
    const record: GretelSnapshotRecord = {
      schema_version: 1,
      record_id: 'a'.repeat(32),
      source_row: 0,
      language: 'en',
      offset_unit: 'unicode-code-point',
      end_exclusive: true,
      text,
      spans: [
        { start: emailStart, end: emailStart + 'user@example.test'.length, label: 'email' },
        { start: nameStart, end: nameStart + 'Alice'.length, label: 'name' },
      ],
    };
    const report = evaluateExternalSpanBaseline([record]);
    expect(report.gold_spans).toBe(2);
    expect(report.policy_label_coverage).toEqual({ numerator: 1, denominator: 2, value: 0.5 });
    expect(report.mapped_exact_span_recall).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.exact_span_recall).toEqual({ numerator: 1, denominator: 2, value: 0.5 });
    expect(report.by_label.name?.policy_mapped).toBe(false);
  });

  it('returns locations and categories without returning matched values', () => {
    const spans = detectBuiltInSensitiveSpans('Call +1-555-123-4567 now.');
    expect(spans).toContainEqual({ start: 5, end: 20, category: 'phone-number' });
    expect(JSON.stringify(spans)).not.toContain('555');
  });
});

function codePointIndex(text: string, value: string): number {
  return Array.from(text.slice(0, text.indexOf(value))).length;
}
