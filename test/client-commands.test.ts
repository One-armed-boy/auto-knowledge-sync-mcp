import { describe, expect, it } from 'vitest';

import { generateClientCommands } from '../src/cli/client-commands.js';

describe('client command generator', () => {
  it('generates shell-safe local Codex and Claude commands', () => {
    const commands = generateClientCommands({
      configFile: '/home/user/knowledge config.yaml',
      tokenFile: '/home/user/github_pat',
    });

    expect(commands.mode).toBe('local');
    expect(commands.codex).toBe(
      "codex mcp add auto-knowledge-sync -- auto-knowledge-sync serve --stdio --config-file '/home/user/knowledge config.yaml' --token-file /home/user/github_pat",
    );
    expect(commands.claude).toContain(
      'claude mcp add --transport stdio --scope user auto-knowledge-sync --',
    );
    expect(commands.claude).toContain("--config-file '/home/user/knowledge config.yaml'");
  });

  it('generates digest-pinned Docker commands with read-only mounts', () => {
    const imageRef = `ghcr.io/acme/auto-knowledge-sync-mcp@sha256:${'a'.repeat(64)}`;
    const commands = generateClientCommands({
      configFile: '/container/config.yaml',
      tokenFile: '/container/github_pat',
      imageRef,
      hostConfigFile: '/home/user/config.yaml',
      hostTokenFile: '/home/user/github_pat',
    });

    expect(commands).toMatchObject({ mode: 'docker', image_ref: imageRef });
    expect(commands.codex).toContain('docker run --rm -i --read-only --cap-drop=ALL');
    expect(commands.codex).toContain(
      '--mount type=bind,src=/home/user/config.yaml,dst=/config/config.yaml,readonly',
    );
    expect(commands.codex).toContain(
      '--mount type=bind,src=/home/user/github_pat,dst=/run/secrets/github_pat,readonly',
    );
    expect(commands.codex).toContain(imageRef);
  });

  it('rejects mutable Docker image references and missing host paths', () => {
    expect(() =>
      generateClientCommands({
        configFile: '/config/config.yaml',
        tokenFile: '/run/secrets/github_pat',
        imageRef: 'ghcr.io/acme/auto-knowledge-sync-mcp:latest',
        hostConfigFile: '/home/user/config.yaml',
        hostTokenFile: '/home/user/github_pat',
      }),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
    expect(() =>
      generateClientCommands({
        configFile: '/config/config.yaml',
        tokenFile: '/run/secrets/github_pat',
        imageRef: 'auto-knowledge-sync-mcp:local',
      }),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
    expect(() =>
      generateClientCommands({
        configFile: '/config/config.yaml',
        tokenFile: '/run/secrets/github_pat',
        imageRef: `ghcr.io/Acme/auto-knowledge-sync-mcp@sha256:${'a'.repeat(64)}`,
        hostConfigFile: '/home/user/config.yaml',
        hostTokenFile: '/home/user/github_pat',
      }),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });
});
