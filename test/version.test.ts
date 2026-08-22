import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { APPLICATION_VERSION } from '../src/version.js';

describe('application version', () => {
  it('matches the package version used by release automation', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { readonly version: string };

    expect(APPLICATION_VERSION).toBe(packageJson.version);
  });
});
