import { describe, expect, it } from 'vitest';

import {
  evidencePath,
  renderIndex,
} from '../src/adapters/github/repository-codec.js';
import { validEntry, validEvidence } from './fixtures.js';

describe('repository codec', () => {
  it('renders INDEX.md independently of input order, including duplicate titles', () => {
    const first = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-1123456789ab',
      title: 'Same mechanism',
    });
    const second = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-2123456789ab',
      title: 'Same mechanism',
      status: 'provisional',
    });
    const third = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-3123456789ab',
      title: 'same mechanism',
    });

    expect(renderIndex([first, second, third])).toBe(renderIndex([third, first, second]));
    expect(renderIndex([first, second, third])).toMatch(
      /Same mechanism.*Same mechanism.*same mechanism/su,
    );
    expect(renderIndex([first, second, third])).not.toContain('2026-08-21');
  });

  it('uses a locale-independent canonical order for equivalent Unicode titles', () => {
    const composed = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-4123456789ab',
      title: 'Café mechanism',
    });
    const decomposed = validEntry({
      id: '018f1e50-7a2b-7c3d-8e4f-5123456789ab',
      title: 'Cafe\u0301 mechanism',
    });

    expect(renderIndex([decomposed, composed])).toBe(renderIndex([composed, decomposed]));
  });

  it('keeps Unicode titles readable and uses the full immutable ID for path uniqueness', () => {
    const first = validEvidence({
      id: '018f1e50-7a2b-7c3d-8e4f-1123456789ab',
      title: '계층형 지식 추출 실험',
    });
    const second = validEvidence({
      id: '018f1e50-7a2b-7c3d-8e4f-2123456789ab',
      title: '계층형 지식 추출 실험',
    });

    expect(evidencePath(first)).toContain('계층형-지식-추출-실험');
    expect(evidencePath(first)).not.toBe(evidencePath(second));
    expect(evidencePath(first)).toContain(first.frontmatter.id);
    expect(evidencePath(second)).toContain(second.frontmatter.id);
  });

  it('keeps each UTF-8 filename within common filesystem component limits', () => {
    const card = validEvidence({ title: '매우긴지식제목'.repeat(80) });
    const filename = evidencePath(card).split('/').at(-1);

    expect(filename).toBeDefined();
    expect(Buffer.byteLength(filename ?? '', 'utf8')).toBeLessThanOrEqual(255);
  });

  it('preserves existing managed paths in the derived index until an artifact is rewritten', () => {
    const entry = validEntry({ title: '한국어 지식 제목' });
    const existingPath = `knowledge/patterns/knowledge-entry--${entry.frontmatter.id.slice(0, 8)}.md`;

    expect(renderIndex([entry], new Map([[entry.frontmatter.id, existingPath]]))).toContain(
      `](${existingPath})`,
    );
  });
});
