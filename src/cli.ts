#!/usr/bin/env node

import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { createDefaultConfig } from './adapters/config/config.js';
import { createInMemoryApplication } from './composition-root.js';
import { AppError } from './domain/errors.js';
import { createMcpServer } from './mcp/create-server.js';

function main(arguments_: readonly string[]): void {
  if (arguments_[0] !== 'serve' || !arguments_.includes('--stdio')) {
    process.stderr.write(
      'Usage: auto-knowledge-sync serve --stdio [--repository owner/name]\n',
    );
    process.exitCode = 2;
    return;
  }

  const repositoryFlag = arguments_.indexOf('--repository');
  const repositorySlug = repositoryFlag === -1 ? undefined : arguments_[repositoryFlag + 1];
  if (repositoryFlag !== -1 && repositorySlug === undefined) {
    throw new AppError('CONFIG_INVALID', '--repository requires owner/name.');
  }

  const config = createDefaultConfig(repositorySlug);
  const service = createInMemoryApplication(config);
  const handle = serveStdio(() => createMcpServer(service), {
    onerror: (error) => {
      process.stderr.write(`MCP transport error: ${error.message}\n`);
    },
  });

  const close = (): void => {
    void handle.close().finally(() => {
      process.exitCode = 0;
    });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

try {
  main(process.argv.slice(2));
} catch (error: unknown) {
  const message = error instanceof AppError ? error.message : 'Failed to start MCP server.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
