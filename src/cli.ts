#!/usr/bin/env node

import { serveStdio } from '@modelcontextprotocol/server/stdio';

import {
  createDefaultConfig,
  readSecretFile,
} from './adapters/config/config.js';
import {
  DEFAULT_INIT_OUTPUT_DIRECTORY,
  readUserConfigWithMetadata,
  writeInitConfig,
} from './adapters/config/user-config.js';
import { createGitHubApplication, createInMemoryApplication } from './composition-root.js';
import type { GitHubApplication } from './composition-root.js';
import { AppError } from './domain/errors.js';
import type { ApprovalMode } from './domain/types.js';
import {
  assertDoctorReport,
  createDoctorReport,
  createDoctorErrorReport,
  formatDoctorText,
} from './cli/doctor-output.js';
import { generateClientCommands } from './cli/client-commands.js';
import type { ClientCommands } from './cli/client-commands.js';
import { createMcpServer } from './mcp/create-server.js';

interface RuntimeOptions {
  readonly config: ReturnType<typeof createDefaultConfig>;
  readonly tokenFile?: string;
  readonly branch?: string;
  readonly privacyRulesFile?: string;
  readonly cacheDirectory?: string;
  readonly configWarnings?: readonly string[];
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
      '  auto-knowledge-sync doctor --repository owner/name [--config-file path] [--token-file path] [--branch name] [--json] [--client-commands [--image-ref ref --host-config-file path --host-token-file path]]\n',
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
  let application: GitHubApplication | undefined;
  try {
    const runtime = await resolveRuntime(arguments_);
    application = await githubApplication(arguments_, runtime);
    const diagnostics = await application.repository.diagnostics();
    const report = createDoctorReport(
      diagnostics,
      runtime.config.repositorySlug,
      runtime.configWarnings,
    );
    const clientCommands = createRequestedClientCommands(arguments_, runtime);
    const outputReport =
      clientCommands === undefined ? report : { ...report, client_commands: clientCommands };
    assertDoctorReport(outputReport);
    if (arguments_.includes('--json')) {
      process.stdout.write(`${JSON.stringify(outputReport)}\n`);
    } else {
      process.stdout.write(formatDoctorText(outputReport));
    }
    if (!outputReport.ok) process.exitCode = 1;
  } catch (error: unknown) {
    if (!arguments_.includes('--json')) throw error;
    const report = createDoctorErrorReport(error);
    assertDoctorReport(report);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = 1;
  } finally {
    application?.close();
  }
}

function createRequestedClientCommands(
  arguments_: readonly string[],
  runtime: RuntimeOptions,
): ClientCommands | undefined {
  if (!arguments_.includes('--client-commands')) return undefined;
  const configFile = option(arguments_, '--config-file');
  if (configFile === undefined) {
    throw new AppError(
      'CONFIG_INVALID',
      '--client-commands requires --config-file.',
      false,
      'Pass the generated absolute config path to doctor.',
    );
  }
  const tokenFile = runtime.tokenFile ?? '/run/secrets/github_pat';
  const imageRef = option(arguments_, '--image-ref');
  const hostConfigFile = option(arguments_, '--host-config-file');
  const hostTokenFile = option(arguments_, '--host-token-file');
  const cacheVolume = option(arguments_, '--cache-volume');
  if (imageRef === undefined) {
    return generateClientCommands({ configFile, tokenFile });
  }
  return generateClientCommands({
    configFile,
    tokenFile,
    imageRef,
    ...(hostConfigFile === undefined ? {} : { hostConfigFile }),
    ...(hostTokenFile === undefined ? {} : { hostTokenFile }),
    ...(cacheVolume === undefined ? {} : { cacheVolume }),
  });
}

async function githubApplication(
  arguments_: readonly string[],
  resolvedRuntime?: RuntimeOptions,
): Promise<GitHubApplication> {
  const runtime = resolvedRuntime ?? (await resolveRuntime(arguments_));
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
  const userConfigResult =
    configFile === undefined ? undefined : await readUserConfigWithMetadata(configFile);
  const userConfig = userConfigResult?.config;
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
    ...(userConfigResult === undefined ? {} : { configWarnings: userConfigResult.warnings }),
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
