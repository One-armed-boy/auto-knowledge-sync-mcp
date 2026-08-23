import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

describe('multi-architecture release workflow', () => {
  it('promotes only a scanned, signed, attested amd64/arm64 digest', async () => {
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
    expect(source).toContain('contents: write');
    expect(source).toContain('id-token: write');
    expect(source).toContain('attestations: write');
    expect(source).toContain('registry: ${{ env.REGISTRY }}');
    expect(source).toContain('password: ${{ secrets.GITHUB_TOKEN }}');
    expect(source).toContain("tr '[:upper:]' '[:lower:]'");
    expect(source).toContain('platforms: linux/amd64,linux/arm64');
    expect(source).toContain('push: true');
    expect(source).toContain('flavor: latest=false');
    expect(source).not.toContain('latest=true');
    expect(source).toContain(':candidate-${{ github.run_id }}-${{ github.run_attempt }}');
    expect(source).toContain('sbom: true');
    expect(source).toContain('provenance: mode=max');
    expect(source).toContain("['linux/amd64', 'linux/arm64']");
    expect(source).toContain('sbom-linux-amd64.spdx.json');
    expect(source).toContain('sbom-linux-arm64.spdx.json');
    expect(source).toContain('severity-cutoff: high');
    expect(source).toContain('only-fixed: false');
    expect(source.match(/fail-build: false/gu)).toHaveLength(2);
    expect(source.match(/syft-version: v1\.50\.0/gu)).toHaveLength(2);
    expect(source.match(/grype-version: v0\.116\.1/gu)).toHaveLength(2);
    expect(source).toContain('enforce-release-vulnerability-policy.mjs');
    expect(source).toContain('security/release-vulnerability-policy.json');
    expect(source).toContain('vulnerability-gate.json');
    expect(source).toContain('release.openvex.json');
    expect(source).toContain('cosign sign --yes "$IMAGE_REFERENCE"');
    expect(source).toContain('--certificate-identity "$CERTIFICATE_IDENTITY"');
    expect(source).toContain('--certificate-oidc-issuer https://token.actions.githubusercontent.com');
    expect(source).toContain('subject-digest: ${{ steps.build.outputs.digest }}');
    expect(source).toContain('push-to-registry: true');
    expect(source).toContain('gh attestation verify "oci://$IMAGE_REFERENCE"');
    expect(source).toContain('--source-digest "$GITHUB_SHA"');
    expect(source).toContain('--source-ref "$GITHUB_REF"');
    expect(source).toContain('release-evidence-checksums.txt');
    expect(source).toContain("writeFileSync('image-digest.txt'");
    expect(source).toContain("writeFileSync('release-manifest.json'");
    expect(source).toContain('host-integrations.tar.gz');
    expect(source).toContain('integrations/agent-skills');
    expect(source).toContain('application_version: packageJson.version');
    expect(source).toContain('repository_schema: { minimum: 1, maximum: 1, target: 1 }');
    expect(source).toContain('config_schema: { minimum: 0, maximum: 1, target: 1 }');
    expect(source).toContain("platforms: ['linux/amd64', 'linux/arm64']");
    expect(source).toContain('vulnerability_policy:');
    expect(source).toContain('if-no-files-found: error');
    expect(source).toContain('gh release upload "$RELEASE_TAG"');

    const vulnerabilityGate = source.indexOf('- name: Enforce vulnerability gate');
    const signatureVerification = source.indexOf('- name: Verify keyless image signature');
    const provenanceVerification = source.indexOf('- name: Verify GitHub provenance attestation');
    const evidenceUpload = source.indexOf('- name: Upload verified release evidence');
    const releasePromotion = source.indexOf('- name: Promote fully verified digest to release tags');
    const releaseAttachment = source.indexOf(
      '- name: Attach immutable runtime metadata to GitHub Release',
    );
    expect(vulnerabilityGate).toBeGreaterThan(0);
    expect(signatureVerification).toBeGreaterThan(vulnerabilityGate);
    expect(provenanceVerification).toBeGreaterThan(signatureVerification);
    expect(evidenceUpload).toBeGreaterThan(provenanceVerification);
    expect(releasePromotion).toBeGreaterThan(evidenceUpload);
    expect(releaseAttachment).toBeGreaterThan(releasePromotion);

    const actionReferences = [...source.matchAll(/^\s*uses:\s+([^@\s]+)@([^\s#]+)/gmu)];
    expect(actionReferences).toHaveLength(16);
    for (const reference of actionReferences) {
      expect(reference[1]).toMatch(/^(?:actions|anchore|docker|sigstore)\//u);
      expect(reference[2]).toMatch(/^[0-9a-f]{40}$/u);
    }
  });
});
