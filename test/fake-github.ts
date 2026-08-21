import { createHash } from 'node:crypto';

interface FakeCommit {
  readonly sha: string;
  readonly message: string;
  readonly tree: string;
  readonly parents: readonly string[];
}

export class FakeGitHub {
  readonly blobs = new Map<string, string>();
  readonly trees = new Map<string, Map<string, string>>();
  readonly commits = new Map<string, FakeCommit>();
  readonly requests: {
    readonly method: string;
    readonly path: string;
    readonly body: string | undefined;
    readonly authorized: boolean;
    readonly apiVersion: string | null;
  }[] = [];
  ref: string | undefined;
  failAt: 'blob' | 'tree' | 'commit' | 'ref-after-update' | undefined;
  privateRepository = true;
  pushPermission = true;

  public readonly fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    await Promise.resolve();
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    this.requests.push({
      method,
      path: `${url.pathname}${url.search}`,
      body: typeof init.body === 'string' ? init.body : undefined,
      authorized: headers.get('authorization')?.startsWith('Bearer ') === true,
      apiVersion: headers.get('x-github-api-version'),
    });
    const path = url.pathname.replace('/repos/owner/knowledge', '');
    if (init.body !== undefined && typeof init.body !== 'string') {
      throw new TypeError('Fake GitHub accepts only string request bodies.');
    }
    const body = init.body === undefined ? undefined : (JSON.parse(init.body) as Record<string, unknown>);

    if (method === 'GET' && path === '') {
      return json(200, {
        id: 1,
        node_id: 'R_test_repository',
        private: this.privateRepository,
        archived: false,
        disabled: false,
        default_branch: 'main',
        permissions: { pull: true, push: this.pushPermission, admin: false },
      });
    }
    if (method === 'GET' && path === '/git/ref/heads/main') {
      return this.ref === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, { object: { sha: this.ref } });
    }
    if (method === 'PUT' && path === '/contents/.knowledge-repo/bootstrap.lock') {
      if (this.ref !== undefined) return json(422, { message: 'already exists' });
      const content = Buffer.from(String(body?.content), 'base64').toString('utf8');
      const blob = this.storeBlob(content);
      const tree = this.storeTree(new Map([['.knowledge-repo/bootstrap.lock', blob]]));
      const commit = this.storeCommit('knowledge(init): create bootstrap lock', tree, []);
      this.ref = commit;
      return json(201, { commit: { sha: commit } });
    }
    if (method === 'POST' && path === '/git/blobs') {
      if (this.failAt === 'blob') return json(500, { message: 'injected' });
      return json(201, { sha: this.storeBlob(String(body?.content)) });
    }
    if (method === 'GET' && path.startsWith('/git/blobs/')) {
      const sha = path.slice('/git/blobs/'.length);
      const content = this.blobs.get(sha);
      return content === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, {
            content: Buffer.from(content, 'utf8').toString('base64'),
            encoding: 'base64',
            size: Buffer.byteLength(content),
          });
    }
    if (method === 'POST' && path === '/git/trees') {
      if (this.failAt === 'tree') return json(500, { message: 'injected' });
      const base = this.trees.get(String(body?.base_tree));
      if (base === undefined) return json(422, { message: 'bad base' });
      const next = new Map(base);
      for (const item of body?.tree as { path: string; sha: string | null }[]) {
        if (item.sha === null) next.delete(item.path);
        else next.set(item.path, item.sha);
      }
      return json(201, { sha: this.storeTree(next), tree: [] });
    }
    if (method === 'GET' && path.startsWith('/git/trees/')) {
      const sha = path.slice('/git/trees/'.length);
      const tree = this.trees.get(sha);
      return tree === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, {
            sha,
            truncated: false,
            tree: [...tree].map(([itemPath, blobSha]) => ({
              path: itemPath,
              mode: '100644',
              type: 'blob',
              sha: blobSha,
              size: Buffer.byteLength(this.blobs.get(blobSha) ?? ''),
            })),
          });
    }
    if (method === 'POST' && path === '/git/commits') {
      if (this.failAt === 'commit') return json(500, { message: 'injected' });
      const commit = this.storeCommit(
        String(body?.message),
        String(body?.tree),
        body?.parents as string[],
      );
      return json(201, { sha: commit });
    }
    if (method === 'GET' && path.startsWith('/git/commits/')) {
      const sha = path.slice('/git/commits/'.length);
      const commit = this.commits.get(sha);
      return commit === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, {
            sha,
            message: commit.message,
            tree: { sha: commit.tree },
            parents: commit.parents.map((parent) => ({ sha: parent })),
          });
    }
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      if (!this.pushPermission) return json(403, { message: 'protected' });
      const next = String(body?.sha);
      const commit = this.commits.get(next);
      if (commit === undefined || commit.parents[0] !== this.ref || body?.force !== false) {
        return json(409, { message: 'not fast forward' });
      }
      this.ref = next;
      if (this.failAt === 'ref-after-update') throw new TypeError('injected connection reset');
      return json(200, { object: { sha: next } });
    }
    return json(404, { message: `${method} ${path}` });
  };

  public files(): ReadonlyMap<string, string> {
    if (this.ref === undefined) return new Map();
    const commit = this.commits.get(this.ref);
    const tree = commit === undefined ? undefined : this.trees.get(commit.tree);
    return new Map(
      [...(tree ?? [])].map(([path, blob]) => [path, this.blobs.get(blob) ?? '']),
    );
  }

  private storeBlob(content: string): string {
    const sha = hash(`blob:${content}`);
    this.blobs.set(sha, content);
    return sha;
  }

  private storeTree(tree: Map<string, string>): string {
    const sha = hash(`tree:${JSON.stringify([...tree].sort())}`);
    this.trees.set(sha, new Map(tree));
    return sha;
  }

  private storeCommit(message: string, tree: string, parents: readonly string[]): string {
    const sha = hash(`commit:${message}:${tree}:${parents.join(',')}`);
    this.commits.set(sha, { sha, message, tree, parents });
    return sha;
  }
}

function hash(value: string): string {
  return createHash('sha1').update(value).digest('hex');
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
