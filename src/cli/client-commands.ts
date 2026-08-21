import { isAbsolute } from 'node:path';

import { AppError } from '../domain/errors.js';

export interface ClientCommandOptions {
  readonly configFile: string;
  readonly tokenFile: string;
  readonly executable?: string;
  readonly imageRef?: string;
  readonly hostConfigFile?: string;
  readonly hostTokenFile?: string;
  readonly cacheVolume?: string;
}

export interface ClientCommands {
  readonly mode: 'local' | 'docker';
  readonly codex: string;
  readonly claude: string;
  readonly image_ref?: string;
}

const IMMUTABLE_IMAGE = /@sha256:[0-9a-f]{64}$/u;
const SAFE_VOLUME_NAME = /^[A-Za-z0-9_.-]+$/u;

export function generateClientCommands(options: ClientCommandOptions): ClientCommands {
  assertAbsolute(options.configFile, 'The client command config path must be absolute.');
  assertAbsolute(options.tokenFile, 'The client command PAT path must be absolute.');
  if (options.imageRef === undefined) {
    const command = [
      options.executable ?? 'auto-knowledge-sync',
      'serve',
      '--stdio',
      '--config-file',
      options.configFile,
      '--token-file',
      options.tokenFile,
    ]
      .map(shellQuote)
      .join(' ');
    return {
      mode: 'local',
      codex: `codex mcp add auto-knowledge-sync -- ${command}`,
      claude: `claude mcp add --transport stdio --scope user auto-knowledge-sync -- ${command}`,
    };
  }

  assertImageReference(options.imageRef);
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

function assertImageReference(imageRef: string): void {
  if (!IMMUTABLE_IMAGE.test(imageRef) && !imageRef.endsWith(':local')) {
    throw new AppError(
      'CONFIG_INVALID',
      'The Docker image reference must be an immutable sha256 digest.',
      false,
      'Pass ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<64-hex-digest>; :local is allowed for development.',
    );
  }
}

function assertAbsolute(path: string, message: string): void {
  if (!isAbsolute(path)) throw new AppError('CONFIG_INVALID', message);
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/u.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}
