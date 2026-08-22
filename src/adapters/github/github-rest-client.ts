import { AppError } from '../../domain/errors.js';
import { APPLICATION_VERSION } from '../../version.js';

export const GITHUB_API_VERSION = '2026-03-10';

export interface GitHubRepositoryInfo {
  readonly id: number;
  readonly node_id: string;
  readonly private: boolean;
  readonly archived: boolean;
  readonly disabled: boolean;
  readonly default_branch: string;
  readonly permissions?: {
    readonly pull?: boolean;
    readonly push?: boolean;
    readonly admin?: boolean;
  };
}

export interface GitHubTreeItem {
  readonly path: string;
  readonly mode: string;
  readonly type: 'blob' | 'tree' | 'commit';
  readonly sha: string;
  readonly size?: number;
}

export interface GitHubTree {
  readonly sha: string;
  readonly tree: readonly GitHubTreeItem[];
  readonly truncated: boolean;
}

interface GitHubResponse<T> {
  readonly status: number;
  readonly body: T | undefined;
  readonly headers: Headers;
}

interface RequestOptions {
  readonly body?: unknown;
  readonly acceptedStatuses?: readonly number[];
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type SecretProvider = () => Promise<string>;

export class GitHubRestClient {
  readonly #repositoryPath: string;

  public constructor(
    repositorySlug: string,
    private readonly secretProvider: SecretProvider,
    private readonly fetchFunction: FetchLike = fetch,
    private readonly apiBaseUrl = 'https://api.github.com',
  ) {
    const [owner, repository, ...rest] = repositorySlug.split('/');
    if (owner === undefined || repository === undefined || rest.length > 0) {
      throw new AppError('CONFIG_INVALID', 'Repository must use the owner/name form.');
    }
    this.#repositoryPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
  }

  public async getRepository(): Promise<GitHubRepositoryInfo> {
    const response = await this.request<GitHubRepositoryInfo>('GET', this.#repositoryPath, {
      acceptedStatuses: [200, 404],
    });
    if (response.status === 404 || response.body === undefined) {
      throw new AppError(
        'REPOSITORY_NOT_FOUND',
        'The configured repository was not found or is not visible to the token.',
        false,
        'Check the owner/name and grant the fine-grained token access to exactly this repository.',
      );
    }
    return response.body;
  }

  public async getReference(branch: string): Promise<string | undefined> {
    const response = await this.request<{ readonly object: { readonly sha: string } }>(
      'GET',
      `${this.#repositoryPath}/git/ref/heads/${encodeReference(branch)}`,
      { acceptedStatuses: [200, 404, 409] },
    );
    return response.status === 200 ? response.body?.object.sha : undefined;
  }

  public async getCommit(commitSha: string): Promise<{
    readonly tree: { readonly sha: string };
    readonly message?: string;
    readonly parents: readonly { readonly sha: string }[];
  }> {
    return this.requiredBody(
      await this.request('GET', `${this.#repositoryPath}/git/commits/${encodeURIComponent(commitSha)}`),
    );
  }

  public async getTree(treeSha: string, recursive: boolean): Promise<GitHubTree> {
    const query = recursive ? '?recursive=1' : '';
    return this.requiredBody(
      await this.request('GET', `${this.#repositoryPath}/git/trees/${encodeURIComponent(treeSha)}${query}`),
    );
  }

  public async getCompleteTree(treeSha: string): Promise<readonly GitHubTreeItem[]> {
    const recursive = await this.getTree(treeSha, true);
    if (!recursive.truncated) return recursive.tree;
    return this.walkTree(treeSha, '');
  }

  public async getBlob(blobSha: string): Promise<string> {
    const body = this.requiredBody<{
      readonly content: string;
      readonly encoding: string;
      readonly size: number;
    }>(await this.request('GET', `${this.#repositoryPath}/git/blobs/${encodeURIComponent(blobSha)}`));
    if (body.encoding !== 'base64') {
      throw new AppError('GITHUB_RESPONSE_INVALID', 'GitHub returned an unsupported blob encoding.');
    }
    if (body.size > 512 * 1024) {
      throw new AppError('GITHUB_RESPONSE_INVALID', 'A managed repository file exceeds 512 KiB.');
    }
    return Buffer.from(body.content.replace(/\s/gu, ''), 'base64').toString('utf8');
  }

  public async createBlob(content: string): Promise<string> {
    const body = this.requiredBody<{ readonly sha: string }>(
      await this.request('POST', `${this.#repositoryPath}/git/blobs`, {
        body: { content, encoding: 'utf-8' },
        acceptedStatuses: [201],
      }),
    );
    return body.sha;
  }

  public async createTree(
    baseTree: string,
    entries: readonly {
      readonly path: string;
      readonly mode: '100644';
      readonly type: 'blob';
      readonly sha: string | null;
    }[],
  ): Promise<string> {
    const body = this.requiredBody<{ readonly sha: string }>(
      await this.request('POST', `${this.#repositoryPath}/git/trees`, {
        body: { base_tree: baseTree, tree: entries },
        acceptedStatuses: [201],
      }),
    );
    return body.sha;
  }

  public async createCommit(
    message: string,
    tree: string,
    parent: string,
  ): Promise<string> {
    const body = this.requiredBody<{ readonly sha: string }>(
      await this.request('POST', `${this.#repositoryPath}/git/commits`, {
        body: { message, tree, parents: [parent] },
        acceptedStatuses: [201],
      }),
    );
    return body.sha;
  }

  public async updateReference(branch: string, commitSha: string): Promise<void> {
    const response = await this.request(
      'PATCH',
      `${this.#repositoryPath}/git/refs/heads/${encodeReference(branch)}`,
      {
        body: { sha: commitSha, force: false },
        acceptedStatuses: [200, 403, 409, 422],
      },
    );
    if (response.status === 409 || response.status === 422) {
      throw new AppError(
        'HEAD_CONFLICT',
        'GitHub rejected the non-force reference update.',
        true,
        'Reload the latest repository head and regenerate the proposal.',
      );
    }
    if (response.status === 403) {
      throw new AppError(
        'BRANCH_PROTECTED',
        'The configured branch does not allow this direct commit.',
        false,
        'Select a writable knowledge branch; the server will not bypass repository rules.',
      );
    }
  }

  public async createBootstrapFile(branch: string, content: string): Promise<string> {
    const response = await this.request<{
      readonly commit: { readonly sha: string };
    }>('PUT', `${this.#repositoryPath}/contents/.knowledge-repo/bootstrap.lock`, {
      body: {
        message: 'knowledge(init): create bootstrap lock',
        content: Buffer.from(content, 'utf8').toString('base64'),
        branch,
      },
      acceptedStatuses: [201, 422],
    });
    if (response.status === 422 || response.body === undefined) {
      throw new AppError(
        'HEAD_CONFLICT',
        'The repository changed while the empty-repository bootstrap started.',
        true,
        'Reload repository state and retry initialization.',
      );
    }
    return response.body.commit.sha;
  }

  private async walkTree(treeSha: string, prefix: string): Promise<readonly GitHubTreeItem[]> {
    const tree = await this.getTree(treeSha, false);
    const result: GitHubTreeItem[] = [];
    for (const item of tree.tree) {
      const path = prefix.length === 0 ? item.path : `${prefix}/${item.path}`;
      if (item.type === 'tree') {
        result.push(...(await this.walkTree(item.sha, path)));
      } else {
        result.push({ ...item, path });
      }
    }
    return result;
  }

  private async request<T = unknown>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<GitHubResponse<T>> {
    const acceptedStatuses = options.acceptedStatuses ?? [200];
    const token = await this.secretProvider();
    let lastError: unknown;
    const maximumAttempts = method === 'GET' ? 3 : 1;
    for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
      try {
        const response = await this.fetchFunction(new URL(path, this.apiBaseUrl), {
          method,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': GITHUB_API_VERSION,
            'User-Agent': `auto-knowledge-sync-mcp/${APPLICATION_VERSION}`,
            ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          redirect: 'error',
        });
        if (
          (response.status === 429 || response.status >= 500) &&
          attempt + 1 < maximumAttempts
        ) {
          continue;
        }
        if (response.status === 401) {
          throw new AppError(
            'AUTH_FAILED',
            'GitHub rejected the configured token.',
            false,
            'Replace the fine-grained PAT file and retry.',
          );
        }
        if (response.status === 403 && !acceptedStatuses.includes(403)) {
          throw new AppError(
            'PERMISSION_DENIED',
            'The token does not have the required repository permission.',
            false,
            'Grant Metadata read and Contents read/write for only the configured repository.',
          );
        }
        if (!acceptedStatuses.includes(response.status)) {
          throw new AppError(
            'GITHUB_API_ERROR',
            `GitHub returned an unexpected HTTP ${String(response.status)} response.`,
            response.status >= 500,
            'Retry if the error is transient; otherwise run repository_status.',
          );
        }
        const text = await response.text();
        const body = text.length === 0 ? undefined : (JSON.parse(text) as T);
        return { status: response.status, body, headers: response.headers };
      } catch (error: unknown) {
        if (error instanceof AppError) throw error;
        lastError = error;
        if (attempt + 1 >= maximumAttempts) break;
      }
    }
    throw new AppError(
      'GITHUB_API_ERROR',
      'The GitHub request failed before a safe response was received.',
      true,
      'Check connectivity and retry; mutation recovery will inspect the remote head first.',
      lastError === undefined ? [] : [{ category: 'network-failure' }],
    );
  }

  private requiredBody<T>(response: GitHubResponse<T>): T {
    if (response.body === undefined) {
      throw new AppError('GITHUB_RESPONSE_INVALID', 'GitHub returned an empty response body.');
    }
    return response.body;
  }
}

function encodeReference(branch: string): string {
  return branch
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}
