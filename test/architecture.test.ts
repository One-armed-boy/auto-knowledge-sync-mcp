import { readdir, readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

describe('architecture boundary', () => {
  it('keeps domain free of MCP, GitHub, and SQLite imports', async () => {
    const domainDirectory = new URL('../src/domain/', import.meta.url);
    const files = (await readdir(domainDirectory)).filter((file) => file.endsWith('.ts'));
    const sources = await Promise.all(
      files.map(async (file) => readFile(new URL(file, domainDirectory), 'utf8')),
    );
    expect(sources.join('\n')).not.toMatch(
      /(?:from\s+|import\s*)['"][^'"]*(?:@modelcontextprotocol|github|sqlite)/iu,
    );
  });
});
