import { describe, expect, it } from 'vitest';

import {
  GRETEL_RECORDS_PER_LANGUAGE,
  GRETEL_SNAPSHOT_LANGUAGES,
  buildGretelSpanSnapshot,
  digestExternalArtifact,
  parseGretelSpanSnapshot,
  serializeGretelSpanSnapshot,
} from '../src/evaluation/gretel-span-snapshot.js';

const LANGUAGE_NAMES = ['Dutch', 'English', 'France', 'German', 'Italian', 'Spanish', 'Swedish'] as const;

describe('Gretel span snapshot', () => {
  it('selects a deterministic balanced snapshot without retaining empty rows', () => {
    const rows = LANGUAGE_NAMES.flatMap((language) =>
      Array.from({ length: GRETEL_RECORDS_PER_LANGUAGE + 1 }, (_, index) => {
        const generatedText = `Record ${String(index)} for ${language} contains user@example.test`;
        const start = generatedText.indexOf('user@example.test');
        return {
          language,
          generated_text: generatedText,
          pii_spans: JSON.stringify([{ start, end: start + 'user@example.test'.length, label: 'email' }]),
        };
      }),
    );
    rows.push({ language: 'English', generated_text: 'No annotated span', pii_spans: '[]' });
    const first = buildGretelSpanSnapshot(rows);
    const second = buildGretelSpanSnapshot([...rows].reverse());
    expect(first).toHaveLength(GRETEL_SNAPSHOT_LANGUAGES.length * GRETEL_RECORDS_PER_LANGUAGE);
    expect(first.map((record) => record.record_id)).toEqual(second.map((record) => record.record_id));
    const raw = serializeGretelSpanSnapshot(first);
    expect(parseGretelSpanSnapshot(raw)).toEqual(first);
    expect(digestExternalArtifact(raw)).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('rejects spans outside Unicode code-point bounds', () => {
    expect(() => buildGretelSpanSnapshot([{
      language: 'English', generated_text: 'short',
      pii_spans: JSON.stringify([{ start: 1, end: 99, label: 'name' }]),
    }])).toThrow('span bounds');
  });
});
