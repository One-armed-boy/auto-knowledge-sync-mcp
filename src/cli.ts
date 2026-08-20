#!/usr/bin/env node

import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { createDefaultConfig } from './adapters/config/config.js';
import { createGitHubApplication, createInMemoryApplication } from './composition-root.js';
import { AppError } from './domain/errors.js';
import type { ApprovalMode } from './domain/types.js';
import { createMcpServer } from './mcp/create-server.js';

function main(arguments_: readonly string[]): void {
  if (arguments_[0] === 'serve' && arguments_.includes('--stdio')) {
    serve(arguments_);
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
  {
    process.stderr.write(
      'Usage:\n' +
        '  auto-knowledge-sync serve --stdio --repository owner/name [--token-file path] [--branch name] [--approval-mode mode] [--privacy-rules-file path] [--cache-dir path]\n' +
        '  auto-knowledge-sync serve --stdio --memory [--approval-mode mode] [--privacy-rules-file path]\n' +
        '  auto-knowledge-sync init --repository owner/name [--token-file path] [--branch name]\n' +
        '  auto-knowledge-sync doctor --repository owner/name [--token-file path] [--branch name]\n',
    );
    process.exitCode = 2;
  }
}

function serve(arguments_: readonly string[]): void {
  const memory = arguments_.includes('--memory');
  const repositorySlug = option(arguments_, '--repository');
  if (!memory && repositorySlug === undefined) {
    throw new AppError('CONFIG_INVALID', 'GitHub mode requires --repository owner/name.');
  }
  if (memory && repositorySlug !== undefined) {
    throw new AppError('CONFIG_INVALID', '--memory and --repository cannot be used together.');
  }

  const config = createDefaultConfig(repositorySlug, approvalMode(arguments_));
  const branch = option(arguments_, '--branch');
  const privacyRulesFile = option(arguments_, '--privacy-rules-file');
  const cacheDirectory = option(arguments_, '--cache-dir');
  const application = memory
    ? {
        service: createInMemoryApplication(config, {
          ...(privacyRulesFile === undefined ? {} : { privacyRulesFile }),
        }),
        close: (): void => undefined,
      }
    : createGitHubApplication({
        config,
        tokenFile: option(arguments_, '--token-file') ?? '/run/secrets/github_pat',
        ...(branch === undefined ? {} : { branch }),
        ...(privacyRulesFile === undefined ? {} : { privacyRulesFile }),
        ...(cacheDirectory === undefined ? {} : { cacheDirectory }),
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
  const application = githubApplication(arguments_);
  const result = await application.repository.bootstrap();
  process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
}

async function diagnoseRepository(arguments_: readonly string[]): Promise<void> {
  const application = githubApplication(arguments_);
  const diagnostics = await application.repository.diagnostics();
  process.stdout.write(`${JSON.stringify({ ok: true, diagnostics })}\n`);
}

function githubApplication(arguments_: readonly string[]) {
  const repositorySlug = option(arguments_, '--repository');
  if (repositorySlug === undefined) {
    throw new AppError('CONFIG_INVALID', '--repository requires owner/name.');
  }
  const branch = option(arguments_, '--branch');
  const privacyRulesFile = option(arguments_, '--privacy-rules-file');
  const cacheDirectory = option(arguments_, '--cache-dir');
  return createGitHubApplication({
    config: createDefaultConfig(repositorySlug, approvalMode(arguments_)),
    tokenFile: option(arguments_, '--token-file') ?? '/run/secrets/github_pat',
    ...(branch === undefined ? {} : { branch }),
    ...(privacyRulesFile === undefined ? {} : { privacyRulesFile }),
    ...(cacheDirectory === undefined ? {} : { cacheDirectory }),
  });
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

function approvalMode(arguments_: readonly string[]): ApprovalMode {
  const value = option(arguments_, '--approval-mode') ?? 'always';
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
