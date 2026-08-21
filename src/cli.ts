#!/usr/bin/env node

import { serveStdio } from '@modelcontextprotocol/server/stdio';

import {
  createDefaultConfig,
  readSecretFile,
} from './adapters/config/config.js';
import {
  DEFAULT_INIT_OUTPUT_DIRECTORY,
  readUserConfig,
  writeInitConfig,
} from './adapters/config/user-config.js';
import { createGitHubApplication, createInMemoryApplication } from './composition-root.js';
import type { GitHubApplication } from './composition-root.js';
import { AppError } from './domain/errors.js';
import type { ApprovalMode } from './domain/types.js';
import { createMcpServer } from './mcp/create-server.js';

interface RuntimeOptions {
  readonly config: ReturnType<typeof createDefaultConfig>;
  readonly tokenFile?: string;
  readonly branch?: string;
  readonly privacyRulesFile?: string;
  readonly cacheDirectory?: string;
}

function main(arguments_: readonly string[]): void {
  if (arguments_[0] === 'serve' && arguments_.includes('--stdio')) {
    runAsync(async () => serve(arguments_));
    return;
  }
  if (arguments_[0] === 'init') {
    runAsync(async () => initializeRepository(arguments_));
    return;
  }
  if (arguments_[0] === 'doctor') {
    runAsync(async () => diagnoseRepository(arguments_));
    return;
  }
  process.stderr.write(
    'Usage:\n' +
      '  auto-knowledge-sync serve --stdio --repository owner/name [--config-file path] [--token-file path] [--branch name] [--approval-mode mode] [--privacy-rules-file path] [--cache-dir path]\n' +
      '  auto-knowledge-sync serve --stdio --memory [--approval-mode mode] [--privacy-rules-file path]\n' +
      '  auto-knowledge-sync init --repository owner/name [--token-file path] [--output-dir path] [--branch name] [--advanced] [--approval-mode mode] [--privacy-rules-file path]\n' +
      '  auto-knowledge-sync doctor --repository owner/name [--config-file path] [--token-file path] [--branch name]\n',
  );
  process.exitCode = 2;
}

async function serve(arguments_: readonly string[]): Promise<void> {
  const memory = arguments_.includes('--memory');
  const runtime = await resolveRuntime(arguments_, memory);
  const application = memory
    ? {
        service: createInMemoryApplication(runtime.config, {
          ...(runtime.privacyRulesFile === undefined
            ? {}
            : { privacyRulesFile: runtime.privacyRulesFile }),
        }),
        close: (): void => undefined,
      }
    : createGitHubApplication({
        config: runtime.config,
        tokenFile: runtime.tokenFile ?? '/run/secrets/github_pat',
        ...(runtime.branch === undefined ? {} : { branch: runtime.branch }),
        ...(runtime.privacyRulesFile === undefined
          ? {}
          : { privacyRulesFile: runtime.privacyRulesFile }),
        ...(runtime.cacheDirectory === undefined
          ? {}
          : { cacheDirectory: runtime.cacheDirectory }),
      });
  const handle = serveStdio(() => createMcpServer(application.service), {
    onerror: (error) => {
      process.stderr.write(`MCP transport error: ${error.message}\n`);
    },
  });

  const close = (): void => {
    void handle.close().finally(() => {
      application.close();
      process.exitCode = 0;
    });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

async function initializeRepository(arguments_: readonly string[]): Promise<void> {
  if (option(arguments_, '--config-file') !== undefined) {
    throw new AppError(
      'CONFIG_INVALID',
      'init creates a new config file; --config-file is only supported by serve and doctor.',
    );
  }
  const advanced = arguments_.includes('--advanced');
  const requestedApprovalMode = explicitApprovalMode(arguments_);
  const privacyRulesFile = option(arguments_, '--privacy-rules-file');
  if (!advanced && (requestedApprovalMode !== undefined || privacyRulesFile !== undefined)) {
    throw new AppError(
      'CONFIG_INVALID',
      'Additional init settings require --advanced.',
      false,
      'Use init --advanced when setting approval mode or custom privacy rules.',
    );
  }
  const application = await githubApplication(arguments_);
  try {
    const repositorySlug = option(arguments_, '--repository');
    if (repositorySlug === undefined) {
      throw new AppError('CONFIG_INVALID', '--repository requires owner/name.');
    }
    const branch = option(arguments_, '--branch');
    const config = await writeInitConfig(option(arguments_, '--output-dir') ?? DEFAULT_INIT_OUTPUT_DIRECTORY, {
      repositorySlug,
      ...(branch === undefined ? {} : { branch }),
      advanced,
      approvalMode: requestedApprovalMode ?? 'always',
      ...(privacyRulesFile === undefined ? {} : { privacyRulesFile }),
    });
    const result = await application.repository.bootstrap();
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        ...result,
        config_path: config.path,
        config_status: config.status,
        next: `serve --stdio --config-file ${config.path}`,
      })}\n`,
    );
  } finally {
    application.close();
  }
}

async function diagnoseRepository(arguments_: readonly string[]): Promise<void> {
  const application = await githubApplication(arguments_);
  try {
    const diagnostics = await application.repository.diagnostics();
    process.stdout.write(`${JSON.stringify({ ok: true, diagnostics })}\n`);
  } finally {
    application.close();
  }
}

async function githubApplication(arguments_: readonly string[]): Promise<GitHubApplication> {
  const runtime = await resolveRuntime(arguments_);
  const tokenFile = runtime.tokenFile ?? '/run/secrets/github_pat';
  await readSecretFile(tokenFile);
  return createGitHubApplication({
    config: runtime.config,
    tokenFile,
    ...(runtime.branch === undefined ? {} : { branch: runtime.branch }),
    ...(runtime.privacyRulesFile === undefined
      ? {}
      : { privacyRulesFile: runtime.privacyRulesFile }),
    ...(runtime.cacheDirectory === undefined ? {} : { cacheDirectory: runtime.cacheDirectory }),
  });
}

async function resolveRuntime(
  arguments_: readonly string[],
  memory = false,
): Promise<RuntimeOptions> {
  const configFile = option(arguments_, '--config-file');
  if (memory && configFile !== undefined) {
    throw new AppError('CONFIG_INVALID', '--memory and --config-file cannot be used together.');
  }
  const userConfig = configFile === undefined ? undefined : await readUserConfig(configFile);
  const cliRepository = option(arguments_, '--repository');
  if (memory && cliRepository !== undefined) {
    throw new AppError('CONFIG_INVALID', '--memory and --repository cannot be used together.');
  }
  const repositorySlug = memory
    ? 'memory/local-specification'
    : cliRepository ?? userConfig?.repositorySlug;
  if (repositorySlug === undefined) {
    throw new AppError(
      'CONFIG_INVALID',
      'GitHub mode requires --repository owner/name or --config-file path.',
    );
  }

  const approvalMode = explicitApprovalMode(arguments_) ?? userConfig?.approvalMode ?? 'always';
  const branch = option(arguments_, '--branch') ?? userConfig?.branch;
  const privacyRulesFile =
    option(arguments_, '--privacy-rules-file') ?? userConfig?.privacyRulesFile;
  const cacheDirectory = option(arguments_, '--cache-dir');
  const tokenFile = option(arguments_, '--token-file') ?? '/run/secrets/github_pat';
  return {
    config: createDefaultConfig(repositorySlug, approvalMode, {
      ...(userConfig === undefined
        ? {}
        : { maintenanceBudgetMs: userConfig.maintenanceBudgetMs }),
    }),
    ...(memory ? {} : { tokenFile }),
    ...(branch === undefined ? {} : { branch }),
    ...(privacyRulesFile === undefined ? {} : { privacyRulesFile }),
    ...(cacheDirectory === undefined ? {} : { cacheDirectory }),
  };
}

function option(arguments_: readonly string[], name: string): string | undefined {
  const index = arguments_.indexOf(name);
  if (index === -1) return undefined;
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new AppError('CONFIG_INVALID', `${name} requires a value.`);
  }
  return value;
}

function explicitApprovalMode(arguments_: readonly string[]): ApprovalMode | undefined {
  const value = option(arguments_, '--approval-mode');
  if (value === undefined) return undefined;
  if (value === 'always' || value === 'on_risk' || value === 'never') return value;
  throw new AppError('CONFIG_INVALID', '--approval-mode must be always, on_risk, or never.');
}

function runAsync(operation: () => Promise<void>): void {
  void operation().catch(reportStartupError);
}

function reportStartupError(error: unknown): void {
  const message = error instanceof AppError ? error.message : 'Command failed.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (error: unknown) {
  reportStartupError(error);
}
