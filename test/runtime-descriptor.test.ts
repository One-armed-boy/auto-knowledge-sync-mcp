import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

import { generateRuntimeClientCommands } from '../src/cli/client-commands.js';
import {
  readRuntimeDescriptor,
  updateRuntimeDescriptorImage,
  writeRuntimeDescriptor,
} from '../src/cli/runtime-descriptor.js';

const firstImage = `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${'a'.repeat(64)}`;
const secondImage = `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${'b'.repeat(64)}`;

describe('Docker Compose runtime descriptor', () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories.splice(0).map(async (path) => rm(path, { recursive: true })),
    );
  });

  async function fixture(): Promise<{
    readonly directory: string;
    readonly descriptorPath: string;
    readonly configPath: string;
    readonly tokenPath: string;
  }> {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-runtime-'));
    temporaryDirectories.push(directory);
    const configPath = join(directory, 'config.yaml');
    const tokenPath = join(directory, 'github_pat');
    await writeFile(configPath, 'schema_version: 1\nrepository:\n  slug: acme/knowledge\n', {
      mode: 0o600,
    });
    await writeFile(tokenPath, 'github_pat_synthetic_first', { mode: 0o600 });
    return {
      directory,
      descriptorPath: join(directory, 'runtime', 'compose.yaml'),
      configPath,
      tokenPath,
    };
  }

  it('writes a bounded hardened descriptor without embedding secret contents', async () => {
    const paths = await fixture();
    const result = await writeRuntimeDescriptor(paths.descriptorPath, {
      imageRef: firstImage,
      hostConfigFile: paths.configPath,
      hostTokenFile: paths.tokenPath,
      cacheVolume: 'knowledge-cache-v1',
    });

    expect(result).toMatchObject({ status: 'created', imageRef: firstImage });
    expect((await stat(paths.descriptorPath)).mode & 0o077).toBe(0);
    const content = await readFile(paths.descriptorPath, 'utf8');
    expect(content).not.toContain('github_pat_synthetic_first');
    expect(parse(content)).toMatchObject({
      name: 'auto-knowledge-sync',
      services: {
        mcp: {
          image: firstImage,
          command: ['serve', '--stdio', '--config-file', '/config/config.yaml'],
          read_only: true,
          stdin_open: true,
          tty: false,
          cap_drop: ['ALL'],
          security_opt: ['no-new-privileges:true'],
          tmpfs: ['/tmp:rw,noexec,nosuid,size=64m'],
          volumes: [
            {
              type: 'bind',
              source: paths.configPath,
              target: '/config/config.yaml',
              read_only: true,
              bind: { create_host_path: false },
            },
            {
              type: 'bind',
              source: paths.tokenPath,
              target: '/run/secrets/github_pat',
              read_only: true,
              bind: { create_host_path: false },
            },
            {
              type: 'volume',
              source: 'cache',
              target: '/var/lib/auto-knowledge-sync',
            },
          ],
        },
      },
      volumes: { cache: { name: 'knowledge-cache-v1' } },
    });
    await expect(
      writeRuntimeDescriptor(paths.descriptorPath, {
        imageRef: firstImage,
        hostConfigFile: paths.configPath,
        hostTokenFile: paths.tokenPath,
        cacheVolume: 'knowledge-cache-v1',
      }),
    ).resolves.toMatchObject({ status: 'unchanged' });
  });

  it('keeps client registration stable across PAT rotation and verified image updates', async () => {
    const paths = await fixture();
    await writeRuntimeDescriptor(paths.descriptorPath, {
      imageRef: firstImage,
      hostConfigFile: paths.configPath,
      hostTokenFile: paths.tokenPath,
    });
    const registration = generateRuntimeClientCommands(paths.descriptorPath);
    const descriptorBeforeRotation = await readFile(paths.descriptorPath, 'utf8');

    await writeFile(paths.tokenPath, 'github_pat_synthetic_rotated', { mode: 0o600 });
    expect(await readFile(paths.descriptorPath, 'utf8')).toBe(descriptorBeforeRotation);
    expect(generateRuntimeClientCommands(paths.descriptorPath)).toEqual(registration);

    await expect(updateRuntimeDescriptorImage(paths.descriptorPath, secondImage)).resolves.toEqual({
      path: paths.descriptorPath,
      status: 'updated',
      imageRef: secondImage,
    });
    expect(generateRuntimeClientCommands(paths.descriptorPath)).toEqual(registration);
    const updated = await readRuntimeDescriptor(paths.descriptorPath);
    expect(updated.services.mcp.image).toBe(secondImage);
    expect(updated.services.mcp.volumes[0].source).toBe(paths.configPath);
    expect(updated.services.mcp.volumes[1].source).toBe(paths.tokenPath);
    await expect(updateRuntimeDescriptorImage(paths.descriptorPath, secondImage)).resolves.toMatchObject({
      status: 'unchanged',
    });
  });

  it('does not overwrite a different descriptor and rejects unsafe input paths', async () => {
    const paths = await fixture();
    await writeRuntimeDescriptor(paths.descriptorPath, {
      imageRef: firstImage,
      hostConfigFile: paths.configPath,
      hostTokenFile: paths.tokenPath,
    });
    const original = await readFile(paths.descriptorPath, 'utf8');
    await expect(
      writeRuntimeDescriptor(paths.descriptorPath, {
        imageRef: secondImage,
        hostConfigFile: paths.configPath,
        hostTokenFile: paths.tokenPath,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(await readFile(paths.descriptorPath, 'utf8')).toBe(original);

    await expect(updateRuntimeDescriptorImage(paths.descriptorPath, 'image:latest')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
    await expect(updateRuntimeDescriptorImage(paths.descriptorPath, 'image:local')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
    await chmod(paths.tokenPath, 0o644);
    await expect(
      writeRuntimeDescriptor(join(paths.directory, 'other.yaml'), {
        imageRef: firstImage,
        hostConfigFile: paths.configPath,
        hostTokenFile: paths.tokenPath,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });

    const tokenLink = join(paths.directory, 'token-link');
    await symlink(paths.tokenPath, tokenLink);
    await expect(
      writeRuntimeDescriptor(join(paths.directory, 'linked.yaml'), {
        imageRef: firstImage,
        hostConfigFile: paths.configPath,
        hostTokenFile: tokenLink,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });

  it('rejects descriptors that are insecure, malformed, or not generated by the tool', async () => {
    const paths = await fixture();
    await writeRuntimeDescriptor(paths.descriptorPath, {
      imageRef: firstImage,
      hostConfigFile: paths.configPath,
      hostTokenFile: paths.tokenPath,
    });
    await chmod(paths.descriptorPath, 0o644);
    await expect(readRuntimeDescriptor(paths.descriptorPath)).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });

    await chmod(paths.descriptorPath, 0o600);
    await writeFile(paths.descriptorPath, 'services: {}\n', { mode: 0o600 });
    await expect(readRuntimeDescriptor(paths.descriptorPath)).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
    });
  });
});
