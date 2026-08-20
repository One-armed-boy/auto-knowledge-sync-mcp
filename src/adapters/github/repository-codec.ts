import { parse, stringify } from 'yaml';

import { AppError } from '../../domain/errors.js';
import type { KnowledgeEntry, KnowledgeType } from '../../domain/types.js';
import { knowledgeEntrySchema } from '../../mcp/schemas.js';

const TYPE_DIRECTORIES: Readonly<Record<KnowledgeType, string>> = {
  concept: 'concepts',
  mechanism: 'mechanisms',
  pattern: 'patterns',
  'failure-mode': 'failure-modes',
  'decision-guide': 'decision-guides',
};

export function knowledgePath(entry: KnowledgeEntry): string {
  const slug = slugify(entry.frontmatter.title);
  return `knowledge/${TYPE_DIRECTORIES[entry.frontmatter.knowledge_type]}/${slug}--${entry.frontmatter.id.slice(0, 8)}.md`;
}

export function serializeKnowledgeEntry(entry: KnowledgeEntry): string {
  const frontmatter = stringify(entry.frontmatter, {
    lineWidth: 0,
    sortMapEntries: true,
  }).trimEnd();
  const body = entry.markdownBody.trim();
  const titledBody = /^#\s+/u.test(body) ? body : `# ${entry.frontmatter.title}\n\n${body}`;
  return `---\n${frontmatter}\n---\n\n${titledBody}\n`;
}

export function parseKnowledgeEntry(source: string, path: string): KnowledgeEntry {
  const match = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/u.exec(source);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw invalidEntry(path, 'frontmatter-boundary');
  }
  try {
    const frontmatter = parse(match[1]) as unknown;
    const parsed = knowledgeEntrySchema.parse({
      frontmatter,
      markdown_body: match[2].trimEnd(),
    });
    return { frontmatter: parsed.frontmatter, markdownBody: parsed.markdown_body };
  } catch {
    throw invalidEntry(path, 'schema-validation');
  }
}

export function renderIndex(entries: readonly KnowledgeEntry[]): string {
  const sorted = [...entries].sort((left, right) =>
    left.frontmatter.title.localeCompare(right.frontmatter.title, 'en-US'),
  );
  const lines = [
    '# Knowledge Index',
    '',
    'This file is derived deterministically from canonical knowledge frontmatter.',
    '',
  ];
  for (const entry of sorted) {
    lines.push(
      `- [${entry.frontmatter.title}](${knowledgePath(entry)}) — ${entry.frontmatter.knowledge_type}, ${entry.frontmatter.status}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function slugify(value: string): string {
  const slug = value
    .normalize('NFKD')
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 80)
    .replace(/-+$/u, '');
  return slug.length === 0 ? 'knowledge-entry' : slug;
}

function invalidEntry(path: string, category: string): AppError {
  return new AppError(
    'GITHUB_RESPONSE_INVALID',
    'A canonical knowledge file is invalid.',
    false,
    'Repair the repository document before allowing further writes.',
    [{ category, path }],
  );
}
