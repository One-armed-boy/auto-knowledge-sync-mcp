import { describe, expect, it } from 'vitest';

import { renderIndex } from '../src/adapters/github/repository-codec.js';
import { validEntry } from './fixtures.js';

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
});
