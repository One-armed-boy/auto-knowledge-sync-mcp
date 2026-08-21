import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const workflows = ['ci.yml', 'fresh-install.yml', 'release-image.yml'] as const;

describe('GitHub workflow action integrity', () => {
  it.each(workflows)('%s pins every external action to a full commit SHA', async (workflow) => {
    const source = await readFile(
      new URL(`../.github/workflows/${workflow}`, import.meta.url),
      'utf8',
    );
    expect(() => {
      parse(source);
    }).not.toThrow();

    const references = [...source.matchAll(/^\s*uses:\s+([^\s#]+)/gmu)].map(
      (match) => match[1] ?? '',
    );
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      if (reference.startsWith('./')) continue;
      expect(reference).toMatch(/^[^@\s]+@[0-9a-f]{40}$/u);
    }
  });
});
