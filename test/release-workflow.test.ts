import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

describe('multi-architecture release workflow', () => {
  it('publishes only a versioned amd64/arm64 GHCR manifest and records its digest', async () => {
    const source = await readFile(
      new URL('../.github/workflows/release-image.yml', import.meta.url),
      'utf8',
    );
    expect(() => {
      parse(source);
    }).not.toThrow();
    expect(source).toContain('types: [published]');
    expect(source).toContain('RELEASE_TAG: ${{ github.event.release.tag_name }}');
    expect(source).toContain("process.env.RELEASE_TAG !== 'v' + version");
    expect(source).toContain('packages: write');
    expect(source).toContain('registry: ${{ env.REGISTRY }}');
    expect(source).toContain('password: ${{ secrets.GITHUB_TOKEN }}');
    expect(source).toContain('platforms: linux/amd64,linux/arm64');
    expect(source).toContain('push: true');
    expect(source).toContain('flavor: latest=false');
    expect(source).not.toContain('latest=true');
    expect(source).toContain('type=semver,pattern={{version}}');
    expect(source).toContain('type=sha,prefix=sha-,format=long');
    expect(source).toContain("['linux/amd64', 'linux/arm64']");
    expect(source).toContain("writeFileSync('image-digest.txt'");
    expect(source).toContain("writeFileSync('release-manifest.json'");
    expect(source).toContain('application_version: packageJson.version');
    expect(source).toContain('repository_schema: { minimum: 1, maximum: 1, target: 1 }');
    expect(source).toContain('config_schema: { minimum: 0, maximum: 1, target: 1 }');
    expect(source).toContain("platforms: ['linux/amd64', 'linux/arm64']");
    expect(source).toContain('if-no-files-found: error');

    const actionReferences = [...source.matchAll(/^\s*uses:\s+([^@\s]+)@([^\s#]+)/gmu)];
    expect(actionReferences).toHaveLength(7);
    for (const reference of actionReferences) {
      expect(reference[1]).toMatch(/^(?:actions|docker)\//u);
      expect(reference[2]).toMatch(/^[0-9a-f]{40}$/u);
    }
  });
});
