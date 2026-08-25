import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

describe('client instruction templates', () => {
  it('ships equivalent safe operating guidance for Codex and Claude Code', async () => {
    const [codex, claude] = await Promise.all([
      readFile(new URL('../templates/codex/AGENTS.md', import.meta.url), 'utf8'),
      readFile(new URL('../templates/claude-code/CLAUDE.md', import.meta.url), 'utf8'),
    ]);

    for (const template of [codex, claude]) {
      expect(template).toContain('capture_knowledge');
      expect(template).toContain('search_knowledge');
      expect(template).toContain('challenge_knowledge');
      expect(template).toContain('audit_knowledge');
      expect(template).toContain('maintain_knowledge');
      expect(template).toContain('fresh example');
      expect(template).toContain('copied internal source code');
      expect(template).toContain('remote GitHub repository as the single source of truth');
      expect(template).not.toContain('github_pat=');
    }
    expect(codex).toBe(claude);
  });
});
