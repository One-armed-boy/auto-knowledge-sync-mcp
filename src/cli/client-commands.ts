import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { AppError } from '../domain/errors.js';
import { assertRunnableImageReference } from './image-reference.js';

export interface ClientCommandOptions {
  readonly configFile: string;
  readonly tokenFile: string;
  readonly cacheDirectory?: string;
  readonly executable?: string;
  readonly imageRef?: string;
  readonly hostConfigFile?: string;
  readonly hostTokenFile?: string;
  readonly cacheVolume?: string;
}

export interface ClientCommands {
  readonly mode: 'local' | 'docker' | 'docker-compose';
  readonly codex: string;
  readonly claude: string;
  readonly image_ref?: string;
  readonly runtime_file?: string;
}

const SAFE_VOLUME_NAME = /^[A-Za-z0-9_.-]+$/u;
export const DEFAULT_LOCAL_CACHE_DIRECTORY = join(
  homedir(),
  '.cache',
  'auto-knowledge-sync',
);

export function generateClientCommands(options: ClientCommandOptions): ClientCommands {
  assertAbsolute(options.configFile, 'The client command config path must be absolute.');
  assertAbsolute(options.tokenFile, 'The client command PAT path must be absolute.');
  if (options.imageRef === undefined) {
    const cacheDirectory = options.cacheDirectory ?? DEFAULT_LOCAL_CACHE_DIRECTORY;
    assertAbsolute(cacheDirectory, 'The local client command cache path must be absolute.');
    const command = [
      options.executable ?? 'auto-knowledge-sync',
      'serve',
      '--stdio',
      '--config-file',
      options.configFile,
      '--token-file',
      options.tokenFile,
      '--cache-dir',
      cacheDirectory,
    ]
      .map(shellQuote)
      .join(' ');
    return {
      mode: 'local',
      codex: `codex mcp add auto-knowledge-sync -- ${command}`,
      claude: `claude mcp add --transport stdio --scope user auto-knowledge-sync -- ${command}`,
    };
  }

  assertRunnableImageReference(options.imageRef);
  const hostConfigFile = options.hostConfigFile;
  const hostTokenFile = options.hostTokenFile;
  if (hostConfigFile === undefined || hostTokenFile === undefined) {
    throw new AppError(
      'CONFIG_INVALID',
      'Docker client commands require host config and PAT paths.',
      false,
      'Pass --host-config-file and --host-token-file when using --image-ref.',
    );
  }
  assertAbsolute(hostConfigFile, 'The host config path must be absolute.');
  assertAbsolute(hostTokenFile, 'The host PAT path must be absolute.');
  const cacheVolume = options.cacheVolume ?? 'auto-knowledge-sync-cache-v1';
  if (!SAFE_VOLUME_NAME.test(cacheVolume)) {
    throw new AppError('CONFIG_INVALID', 'The Docker cache volume name is invalid.');
  }
  const command = [
    'docker',
    'run',
    '--rm',
    '-i',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    '--mount',
    `type=bind,src=${hostConfigFile},dst=/config/config.yaml,readonly`,
    '--mount',
    `type=bind,src=${hostTokenFile},dst=/run/secrets/github_pat,readonly`,
    '--mount',
    `type=volume,src=${cacheVolume},dst=/var/lib/auto-knowledge-sync`,
    options.imageRef,
    'serve',
    '--stdio',
    '--config-file',
    '/config/config.yaml',
  ]
    .map(shellQuote)
    .join(' ');
  return {
    mode: 'docker',
    codex: `codex mcp add auto-knowledge-sync -- ${command}`,
    claude: `claude mcp add --transport stdio --scope user auto-knowledge-sync -- ${command}`,
    image_ref: options.imageRef,
  };
}

export function generateRuntimeClientCommands(runtimeFile: string): ClientCommands {
  assertAbsolute(runtimeFile, 'The Docker Compose runtime descriptor path must be absolute.');
  const command = [
    'docker',
    'compose',
    '--file',
    runtimeFile,
    'run',
    '--rm',
    '--no-deps',
    '--no-TTY',
    'mcp',
  ]
    .map(shellQuote)
    .join(' ');
  return {
    mode: 'docker-compose',
    codex: `codex mcp add auto-knowledge-sync -- ${command}`,
    claude: `claude mcp add --transport stdio --scope user auto-knowledge-sync -- ${command}`,
    runtime_file: runtimeFile,
  };
}

function assertAbsolute(path: string, message: string): void {
  if (!isAbsolute(path)) throw new AppError('CONFIG_INVALID', message);
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/u.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}
