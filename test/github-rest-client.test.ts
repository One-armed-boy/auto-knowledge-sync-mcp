import { describe, expect, it } from 'vitest';

import { GitHubRestClient } from '../src/adapters/github/github-rest-client.js';

describe('GitHubRestClient', () => {
  it('falls back to subtree walking when the recursive tree is truncated', async () => {
    const fetchFunction = (input: string | URL): Promise<Response> => {
      const url = new URL(input);
      if (url.pathname.endsWith('/git/trees/root') && url.search === '?recursive=1') {
        return Promise.resolve(
          response(200, {
            sha: 'root',
            truncated: true,
            tree: [],
          }),
        );
      }
      if (url.pathname.endsWith('/git/trees/root')) {
        return Promise.resolve(
          response(200, {
            sha: 'root',
            truncated: false,
            tree: [
              { path: 'INDEX.md', mode: '100644', type: 'blob', sha: 'index' },
              { path: 'knowledge', mode: '040000', type: 'tree', sha: 'subtree' },
            ],
          }),
        );
      }
      return Promise.resolve(
        response(200, {
          sha: 'subtree',
          truncated: false,
          tree: [{ path: 'entry.md', mode: '100644', type: 'blob', sha: 'entry' }],
        }),
      );
    };
    const client = new GitHubRestClient(
      'owner/knowledge',
      () => Promise.resolve('token'),
      fetchFunction,
    );
    await expect(client.getCompleteTree('root')).resolves.toEqual([
      { path: 'INDEX.md', mode: '100644', type: 'blob', sha: 'index' },
      { path: 'knowledge/entry.md', mode: '100644', type: 'blob', sha: 'entry' },
    ]);
  });

  it('maps authentication failures without echoing the token or response body', async () => {
    const token = 'github_pat_should_never_be_echoed';
    const client = new GitHubRestClient(
      'owner/knowledge',
      () => Promise.resolve(token),
      () => Promise.resolve(response(401, { message: `bad ${token}` })),
    );
    try {
      await client.getRepository();
      throw new Error('Expected authentication failure.');
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'AUTH_FAILED' });
      expect(JSON.stringify(error)).not.toContain(token);
    }
  });
});

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}
