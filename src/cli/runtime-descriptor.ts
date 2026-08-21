import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import { parse, stringify } from 'yaml';
import { z } from 'zod';

import { AppError } from '../domain/errors.js';
import { parseImmutableImageReference } from './image-reference.js';

const MAX_RUNTIME_DESCRIPTOR_BYTES = 128 * 1024;
const DEFAULT_CACHE_VOLUME = 'auto-knowledge-sync-cache-v1';
const SAFE_VOLUME_NAME = /^[A-Za-z0-9_.-]+$/u;
const CONFIG_TARGET = '/config/config.yaml';
const TOKEN_TARGET = '/run/secrets/github_pat';
const CACHE_TARGET = '/var/lib/auto-knowledge-sync';
const TMPFS = '/tmp:rw,noexec,nosuid,size=64m';

const bindMountSchema = z
  .object({
    type: z.literal('bind'),
    source: z.string(),
    target: z.string(),
    read_only: z.literal(true),
    bind: z.object({ create_host_path: z.literal(false) }).strict(),
  })
  .strict();

const runtimeDescriptorSchema = z
  .object({
    name: z.literal('auto-knowledge-sync'),
    services: z
      .object({
        mcp: z
          .object({
            image: z.string(),
            command: z.tuple([
              z.literal('serve'),
              z.literal('--stdio'),
              z.literal('--config-file'),
              z.literal(CONFIG_TARGET),
            ]),
            read_only: z.literal(true),
            stdin_open: z.literal(true),
            tty: z.literal(false),
            cap_drop: z.tuple([z.literal('ALL')]),
            security_opt: z.tuple([z.literal('no-new-privileges:true')]),
            tmpfs: z.tuple([z.literal(TMPFS)]),
            volumes: z.tuple([
              bindMountSchema,
              bindMountSchema,
              z
                .object({
                  type: z.literal('volume'),
                  source: z.literal('cache'),
                  target: z.literal(CACHE_TARGET),
                })
                .strict(),
            ]),
          })
          .strict(),
      })
      .strict(),
    volumes: z
      .object({
        cache: z.object({ name: z.string().regex(SAFE_VOLUME_NAME) }).strict(),
      })
      .strict(),
  })
  .strict();

type RuntimeDescriptorDocument = z.infer<typeof runtimeDescriptorSchema>;

export interface RuntimeDescriptorOptions {
  readonly imageRef: string;
  readonly hostConfigFile: string;
  readonly hostTokenFile: string;
  readonly cacheVolume?: string;
}

export interface RuntimeDescriptorResult {
  readonly path: string;
  readonly status: 'created' | 'unchanged' | 'updated';
  readonly imageRef: string;
}

export function renderRuntimeDescriptor(options: RuntimeDescriptorOptions): string {
  validateOptions(options);
  const document = runtimeDocument(options);
  return stringify(document, { lineWidth: 0, sortMapEntries: false });
}

export async function writeRuntimeDescriptor(
  path: string,
  options: RuntimeDescriptorOptions,
): Promise<RuntimeDescriptorResult> {
  assertAbsolute(path, 'The runtime descriptor path must be absolute.');
  await assertOwnerOnlyRegularFile(options.hostConfigFile, 'config');
  await assertOwnerOnlyRegularFile(options.hostTokenFile, 'PAT');
  const content = renderRuntimeDescriptor(options);
  await secureParentDirectory(path);
  const existing = await optionalFileMetadata(path);
  if (existing !== undefined) {
    assertSecureDescriptorMetadata(existing);
    const existingContent = await safeRead(path);
    if (existingContent === content) {
      return { path, status: 'unchanged', imageRef: options.imageRef };
    }
    throw invalidRuntime(
      'An existing runtime descriptor differs from the requested configuration.',
      'Use runtime update-image for a verified digest change or choose a new descriptor path.',
    );
  }
  await atomicWrite(path, content, false);
  return { path, status: 'created', imageRef: options.imageRef };
}

export async function updateRuntimeDescriptorImage(
  path: string,
  imageRef: string,
): Promise<RuntimeDescriptorResult> {
  assertAbsolute(path, 'The runtime descriptor path must be absolute.');
  parseImmutableImageReference(imageRef);
  const descriptor = await readRuntimeDescriptor(path);
  if (descriptor.services.mcp.image === imageRef) {
    return { path, status: 'unchanged', imageRef };
  }
  const content = renderRuntimeDescriptor({
    imageRef,
    hostConfigFile: descriptor.services.mcp.volumes[0].source,
    hostTokenFile: descriptor.services.mcp.volumes[1].source,
    cacheVolume: descriptor.volumes.cache.name,
  });
  await atomicWrite(path, content, true);
  return { path, status: 'updated', imageRef };
}

export async function readRuntimeDescriptor(path: string): Promise<RuntimeDescriptorDocument> {
  assertAbsolute(path, 'The runtime descriptor path must be absolute.');
  const metadata = await requiredFileMetadata(path);
  assertSecureDescriptorMetadata(metadata);
  try {
    const descriptor = runtimeDescriptorSchema.parse(parse(await safeRead(path)));
    validateRuntimeDocument(descriptor);
    return descriptor;
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    throw invalidRuntime('The runtime descriptor is invalid or was not generated by this release.');
  }
}

function runtimeDocument(options: RuntimeDescriptorOptions): RuntimeDescriptorDocument {
  return {
    name: 'auto-knowledge-sync',
    services: {
      mcp: {
        image: options.imageRef,
        command: ['serve', '--stdio', '--config-file', CONFIG_TARGET],
        read_only: true,
        stdin_open: true,
        tty: false,
        cap_drop: ['ALL'],
        security_opt: ['no-new-privileges:true'],
        tmpfs: [TMPFS],
        volumes: [
          {
            type: 'bind',
            source: options.hostConfigFile,
            target: CONFIG_TARGET,
            read_only: true,
            bind: { create_host_path: false },
          },
          {
            type: 'bind',
            source: options.hostTokenFile,
            target: TOKEN_TARGET,
            read_only: true,
            bind: { create_host_path: false },
          },
          { type: 'volume', source: 'cache', target: CACHE_TARGET },
        ],
      },
    },
    volumes: { cache: { name: options.cacheVolume ?? DEFAULT_CACHE_VOLUME } },
  };
}

function validateOptions(options: RuntimeDescriptorOptions): void {
  parseImmutableImageReference(options.imageRef);
  assertAbsolute(options.hostConfigFile, 'The runtime host config path must be absolute.');
  assertAbsolute(options.hostTokenFile, 'The runtime host PAT path must be absolute.');
  const cacheVolume = options.cacheVolume ?? DEFAULT_CACHE_VOLUME;
  if (!SAFE_VOLUME_NAME.test(cacheVolume)) {
    throw invalidRuntime('The runtime cache volume name is invalid.');
  }
}

function validateRuntimeDocument(document: RuntimeDescriptorDocument): void {
  parseImmutableImageReference(document.services.mcp.image);
  const [configMount, tokenMount] = document.services.mcp.volumes;
  if (configMount.target !== CONFIG_TARGET || tokenMount.target !== TOKEN_TARGET) {
    throw invalidRuntime('The runtime descriptor mount targets are invalid.');
  }
  assertAbsolute(configMount.source, 'The runtime host config path must be absolute.');
  assertAbsolute(tokenMount.source, 'The runtime host PAT path must be absolute.');
}

async function assertOwnerOnlyRegularFile(path: string, label: string): Promise<void> {
  assertAbsolute(path, `The runtime host ${label} path must be absolute.`);
  const metadata = await requiredFileMetadata(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0) {
    throw invalidRuntime(
      `The runtime host ${label} path must be an owner-only regular file and not a symlink.`,
    );
  }
}

async function secureParentDirectory(path: string): Promise<void> {
  const directory = dirname(path);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
  } catch {
    throw invalidRuntime('The runtime descriptor directory cannot be created.');
  }
  const metadata = await requiredFileMetadata(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw invalidRuntime('The runtime descriptor parent must be a directory and not a symlink.');
  }
  try {
    await chmod(directory, 0o700);
  } catch {
    throw invalidRuntime('The runtime descriptor directory permissions cannot be secured.');
  }
}

async function atomicWrite(path: string, content: string, replace: boolean): Promise<void> {
  const temporaryPath = join(dirname(path), `.${randomUUID()}.runtime.tmp`);
  try {
    await writeFile(temporaryPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    if (!replace && (await optionalFileMetadata(path)) !== undefined) {
      throw invalidRuntime('The runtime descriptor appeared during creation and was not overwritten.');
    }
    await rename(temporaryPath, path);
    await chmod(path, 0o600);
  } catch (error: unknown) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    if (error instanceof AppError) throw error;
    throw invalidRuntime('The runtime descriptor could not be written atomically.');
  }
}

async function safeRead(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    throw invalidRuntime('The runtime descriptor cannot be read.');
  }
}

async function requiredFileMetadata(path: string) {
  try {
    return await lstat(path);
  } catch {
    throw invalidRuntime('A required runtime path cannot be inspected.');
  }
}

async function optionalFileMetadata(path: string) {
  try {
    return await lstat(path);
  } catch (error: unknown) {
    if (isMissingFile(error)) return undefined;
    throw invalidRuntime('The runtime descriptor path cannot be inspected.');
  }
}

function assertSecureDescriptorMetadata(metadata: Awaited<ReturnType<typeof lstat>>): void {
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size > MAX_RUNTIME_DESCRIPTOR_BYTES ||
    (Number(metadata.mode) & 0o077) !== 0
  ) {
    throw invalidRuntime(
      'The runtime descriptor must be a bounded owner-only regular file and not a symlink.',
    );
  }
}

function assertAbsolute(path: string, message: string): void {
  if (!isAbsolute(path)) throw invalidRuntime(message);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function invalidRuntime(message: string, remediation?: string): AppError {
  return new AppError('CONFIG_INVALID', message, false, remediation);
}
