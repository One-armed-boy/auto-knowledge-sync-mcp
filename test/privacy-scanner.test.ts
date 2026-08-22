import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BasicPrivacyScanner } from '../src/adapters/security/basic-privacy-scanner.js';
import { FilePrivacyScanner } from '../src/adapters/security/file-privacy-scanner.js';
import {
  COMPLETE_BODY,
  COMPLETE_EVIDENCE_BODY,
  validEntry,
  validEvidence,
  validPublicEvidence,
} from './fixtures.js';

describe('BasicPrivacyScanner', () => {
  const temporaryDirectories: string[] = [];

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(async (path) => rm(path, { recursive: true })));
  });

  it.each([
    ['private-key', '-----BEGIN PRIVATE KEY-----'],
    ['github-token', 'github_pat_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['aws-access-key', 'AKIAIOSFODNN7EXAMPLE'],
    ['slack-token', 'xoxb-12345678901234567890abcdef'],
    ['stripe-secret', ['s', 'k_', 'live_1234567890abcdefghijklmnop'].join('')],
    ['google-api-key', 'AIzaSyD1234567890abcdefghijklmnopqrstuv'],
    ['npm-token', 'npm_1234567890abcdefghijklmnopqrstuvwxyz'],
    ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456'],
    ['credential-assignment', 'password = "correct-horse-battery"'],
    ['credential-url', 'https://operator:secret-value@example.invalid/resource'],
    ['email-address', 'engineer@example.invalid'],
    ['phone-number', '+1 415 555 0198'],
    ['ip-address', '10.21.34.55'],
    ['url-or-domain', 'https://docs.example.invalid/private'],
    ['user-filesystem-path', '/home/alice/work/private-project/file.ts'],
    ['repository-reference', 'github.com/acme/private-service'],
    ['ticket-identifier', 'PLATFORM-4821'],
    ['cloud-resource-identifier', 'i-0123456789abcdef0'],
    [
      'cloud-resource-identifier',
      'orders.abc123def456.us-west-2.rds.amazonaws.com',
    ],
    ['cloud-resource-identifier', 'ec2-198-51-100-24.compute-1.amazonaws.com'],
    ['cloud-resource-identifier', 'orders-db.database.windows.net'],
    [
      'cloud-resource-identifier',
      'projects/acme-prod-42/zones/us-central1-a/instances/worker-7',
    ],
    ['cloud-resource-identifier', 'acme-prod-42:us-central1:orders-db'],
    [
      'cloud-resource-identifier',
      'nrn:PUB:IAM::2768364:SubAccount/50b77400-1234-4234-8234-246e96591a38',
    ],
    [
      'cloud-resource-identifier',
      'ocid1.instance.oc1.ap-seoul-1.aaaaaaaabbbbbbbbccccccccdddddddd',
    ],
    ['unicode-control', 'safe\u202Ehidden'],
    ['split-secret', "github_' + 'pat_abcdefghijklmnopqrstuvwxyz"],
    ['high-entropy-token', 'Ab9xQ2mN7pL4vR8sT1uW5yZ0cD3fG6hJ'],
  ])('blocks the %s corpus without returning the matched value', async (category, value) => {
    const scanner = new BasicPrivacyScanner();
    const findings = await scanner.scan(
      { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n${value}` },
      { containedSourceCode: false, privateComparisonFragments: [] },
    );
    expect(findings).toEqual(expect.arrayContaining([expect.objectContaining({ category })]));
    expect(JSON.stringify(findings)).not.toContain(value);
  });

  it.each([
    ['Employee name: Avery Quill', 'en'],
    ['Customer organization: Northwind Research', 'en'],
    ['담당자: 홍길동', 'ko'],
    ['내부 프로젝트: 은하수 다리', 'ko'],
    ['担当者: 山田太郎', 'ja'],
    ['社内プロジェクト: 星の橋', 'ja'],
  ])('blocks a labelled contextual identifier in %s (%s)', async (value) => {
    const findings = await new BasicPrivacyScanner().scan(
      { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n${value}` },
      { containedSourceCode: false, privateComparisonFragments: [] },
    );
    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'contextual-sensitive-identifier' }),
      ]),
    );
    expect(JSON.stringify(findings)).not.toContain(value);
  });

  it('applies additive local exact and regex deny rules', async () => {
    const scanner = new BasicPrivacyScanner({
      exactTokens: ['internal-codename'],
      patterns: [{ id: 'tenant-names', pattern: /tenant-[a-z]+/u }],
    });
    const findings = await scanner.scan(
      {
        ...validEntry(),
        markdownBody: `${COMPLETE_BODY}\ninternal-codename tenant-orchid`,
      },
      { containedSourceCode: false, privateComparisonFragments: [] },
    );
    expect(findings.map((finding) => finding.category)).toEqual(
      expect.arrayContaining(['custom-exact-token', 'custom-rule:tenant-names']),
    );
  });

  it('applies the same privacy gate to evidence metadata and bodies', async () => {
    const scanner = new BasicPrivacyScanner();
    const evidence = {
      ...validEvidence(),
      markdownBody: `${COMPLETE_EVIDENCE_BODY}\npassword = "synthetic-sensitive-value"`,
    };
    await expect(
      scanner.scan(evidence, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      }),
    ).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ category: 'credential-assignment' })]),
    );
  });

  it('allows a public source URL while scanning it for secrets and local deny rules', async () => {
    const safeCard = validPublicEvidence();
    await expect(
      new BasicPrivacyScanner().scan(safeCard, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      }),
    ).resolves.toEqual([]);

    const secretCard = {
      ...safeCard,
      frontmatter: {
        ...safeCard.frontmatter,
        canonical_url:
          'https://standards.example.org/spec?x=github_pat_abcdefghijklmnopqrstuvwxyz0123456789',
      },
    };
    await expect(
      new BasicPrivacyScanner({ exactTokens: ['standards.example.org'] }).scan(secretCard, {
        containedSourceCode: false,
        privateComparisonFragments: [],
      }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'github-token' }),
        expect.objectContaining({ category: 'custom-exact-token' }),
      ]),
    );
  });

  it('loads bounded local-only YAML rules and rejects unsafe regexes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-privacy-test-'));
    temporaryDirectories.push(directory);
    const policyPath = join(directory, 'privacy.yaml');
    await writeFile(
      policyPath,
      'schema_version: 1\ndeny_exact:\n  - hidden-project\ndeny_regex:\n  - id: tenant\n    pattern: "tenant-[a-z]+"\n',
    );
    const scanner = new FilePrivacyScanner(policyPath);
    const findings = await scanner.scan(
      { ...validEntry(), markdownBody: `${COMPLETE_BODY}\nhidden-project tenant-violet` },
      { containedSourceCode: false, privateComparisonFragments: [] },
    );
    expect(findings.map((finding) => finding.category)).toEqual(
      expect.arrayContaining(['custom-exact-token', 'custom-rule:tenant']),
    );

    await writeFile(
      policyPath,
      'schema_version: 1\ndeny_regex:\n  - id: unsafe\n    pattern: "(a+)+"\n',
    );
    await expect(
      scanner.scan(validEntry(), {
        containedSourceCode: false,
        privateComparisonFragments: [],
      }),
    ).rejects.toThrow('unsafe');
  });

  it('detects structurally cloned code after identifier and literal changes', async () => {
    const scanner = new BasicPrivacyScanner();
    const entry = {
      ...validEntry(),
      markdownBody: `${COMPLETE_BODY}\n\`\`\`ts
async function updateDocument(store: Store, id: string, expected: number) {
  const current = await store.read(id);
  if (current.revision !== expected) throw new Error('conflict');
  return store.write(id, { ...current, revision: expected + 1 });
}
\`\`\``,
    };
    const fragments = [`async function persistRecord(database, key, version) {
      const record = await database.read(key);
      if (record.revision !== version) throw new Error("stale");
      return database.write(key, { ...record, revision: version + 9 });
    }`];
    await expect(
      scanner.scan(entry, {
        containedSourceCode: true,
        privateComparisonFragments: fragments,
      }),
    ).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ category: 'source-code-clone' })]),
    );
  });

  it('detects a clone after identifiers, literals, and independent statement order change', async () => {
    const scanner = new BasicPrivacyScanner();
    const candidate = {
      ...validEntry(),
      markdownBody: `${COMPLETE_BODY}\n\`\`\`ts
function prepare(sample: Engine) {
  sample.attach('synthetic-log');
  sample.enable();
  sample.start();
  sample.setLimit(7);
  return sample;
}
\`\`\``,
    };
    const source = `function configure(privateTarget: Engine) {
  privateTarget.enable();
  privateTarget.setLimit(25);
  privateTarget.attach('audit-channel');
  privateTarget.start();
  return privateTarget;
}`;
    await expect(
      scanner.scan(candidate, {
        containedSourceCode: true,
        privateComparisonFragments: [source],
      }),
    ).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ category: 'source-code-clone' })]),
    );
  });

  it('fails closed when supplied source comparison material is too short', async () => {
    const scanner = new BasicPrivacyScanner();
    const candidate = {
      ...validEntry(),
      markdownBody: `${COMPLETE_BODY}\n\`\`\`ts
function syntheticUpdate(current: number, expected: number): number {
  if (current !== expected) throw new Error('conflict');
  return current + 1;
}
\`\`\``,
    };
    await expect(
      scanner.scan(candidate, {
        containedSourceCode: true,
        privateComparisonFragments: ['const x = 1;'],
      }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'source-comparison-required',
          category: 'source-comparison-insufficient',
        }),
      ]),
    );
  });

  it('allows an independently structured example and ordinary technical text', async () => {
    const scanner = new BasicPrivacyScanner();
    const entry = {
      ...validEntry(),
      markdownBody: `${COMPLETE_BODY}\n\`\`\`ts
const accepted = revisions.compareAndSwap('sample', 4, 5);
console.log(accepted ? 'updated' : 'retry');
\`\`\``,
    };
    await expect(
      scanner.scan(entry, {
        containedSourceCode: true,
        privateComparisonFragments: [
          'function privateWorkflow(queue) { for (const job of queue) dispatch(job); }',
        ],
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    'Compare-and-swap returns false when another writer wins.',
    'A B-tree keeps sorted keys in balanced pages.',
    'HTTP status 409 represents a state conflict.',
    'Node.js 24 supports modern ECMAScript modules.',
    'A SQL transaction groups related statements.',
    'The synthetic example reads the standard /etc/hosts file.',
    'A test server can bind to localhost without external traffic.',
    'The reserved example.invalid name is suitable for documentation.',
    'std::atomic provides indivisible operations in C++.',
    'Map<string, number> associates keys with numeric values.',
    'Binary search performs O(log n) comparisons.',
    'RFC 9110 defines core HTTP semantics.',
    'Semantic version 1.2.3 has major, minor, and patch fields.',
    'A digest comparison should use constant-time primitives.',
    'YAML mappings preserve a key and its associated value.',
    'A Kubernetes controller reconciles observed and desired state.',
    'A synthetic Windows path can be C:\\temp\\sample.txt.',
    'Public issue 42 describes the reproduced behavior.',
    'UTC timestamps avoid ambiguous local offsets.',
    'Backpressure prevents a fast producer from exhausting a consumer.',
    'Use a managed relational database service when operational simplicity matters.',
    'Amazon RDS is a managed relational database product.',
    'Google Cloud SQL supports managed database workloads.',
    'Azure SQL Database is a managed platform service.',
    'NAVER Cloud Platform provides managed infrastructure products.',
    'A cloud instance identifier should be removed before publishing documentation.',
  ])('does not block benign corpus item: %s', async (value) => {
    const scanner = new BasicPrivacyScanner();
    await expect(
      scanner.scan(
        { ...validEntry(), markdownBody: `${COMPLETE_BODY}\n${value}` },
        { containedSourceCode: false, privateComparisonFragments: [] },
      ),
    ).resolves.toEqual([]);
  });
});
