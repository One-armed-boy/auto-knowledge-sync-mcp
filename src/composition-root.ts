import type { AppConfig } from './adapters/config/config.js';
import { InMemoryKnowledgeRepository } from './adapters/memory/in-memory-knowledge-repository.js';
import { InMemoryProposalStore } from './adapters/memory/in-memory-proposal-store.js';
import { InMemorySearchIndex } from './adapters/memory/in-memory-search-index.js';
import {
  DEFAULT_CACHE_DIRECTORY,
  SqliteSearchIndex,
  sqliteCachePath,
} from './adapters/sqlite/sqlite-search-index.js';
import { FilePrivacyScanner } from './adapters/security/file-privacy-scanner.js';
import { SystemClock } from './adapters/time/system-clock.js';
import { GitHubKnowledgeRepository } from './adapters/github/github-knowledge-repository.js';
import { GitHubRestClient } from './adapters/github/github-rest-client.js';
import type { FetchLike } from './adapters/github/github-rest-client.js';
import { readSecretFile } from './adapters/config/config.js';
import { KnowledgeService } from './application/knowledge-service.js';

export function createInMemoryApplication(
  config: AppConfig,
  options: { readonly privacyRulesFile?: string } = {},
): KnowledgeService {
  const clock = new SystemClock();
  return new KnowledgeService(
    new InMemoryKnowledgeRepository(),
    new InMemorySearchIndex(),
    new FilePrivacyScanner(options.privacyRulesFile),
    new InMemoryProposalStore(clock),
    clock,
    config,
  );
}

export interface GitHubApplication {
  readonly service: KnowledgeService;
  readonly repository: GitHubKnowledgeRepository;
  readonly searchIndex: SqliteSearchIndex;
  close(): void;
}

export function createGitHubApplication(options: {
  readonly config: AppConfig;
  readonly tokenFile: string;
  readonly branch?: string;
  readonly fetchFunction?: FetchLike;
  readonly apiBaseUrl?: string;
  readonly privacyRulesFile?: string;
  readonly cacheDirectory?: string;
}): GitHubApplication {
  const clock = new SystemClock();
  const client = new GitHubRestClient(
    options.config.repositorySlug,
    async () => readSecretFile(options.tokenFile),
    options.fetchFunction,
    options.apiBaseUrl,
  );
  const repository = new GitHubKnowledgeRepository(client, options.branch, clock);
  const searchIndex = new SqliteSearchIndex(
    sqliteCachePath(
      options.cacheDirectory ?? DEFAULT_CACHE_DIRECTORY,
      options.config.repositorySlug,
      options.branch,
    ),
  );
  const service = new KnowledgeService(
    repository,
    searchIndex,
    new FilePrivacyScanner(options.privacyRulesFile),
    new InMemoryProposalStore(clock),
    clock,
    options.config,
  );
  return { service, repository, searchIndex, close: () => searchIndex.close() };
}
