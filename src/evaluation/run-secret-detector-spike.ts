import { spawn } from 'node:child_process';
import { readFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { BasicPrivacyScanner } from '../adapters/security/basic-privacy-scanner.js';
import {
  digestPrivacyCorpus,
  parsePrivacyCorpus,
  privacyEvaluationArtifact,
} from './privacy-evaluation.js';
import {
  evaluateSecretDetectorCandidate,
  type SecretDetectorCandidate,
  type SecretDetectorObservation,
} from './secret-detector-spike.js';

interface CandidateEnvironment {
  readonly id: string;
  readonly variable: 'BETTERLEAKS_BIN' | 'GITLEAKS_BIN';
  readonly license: 'MIT';
}

const candidateEnvironments: readonly CandidateEnvironment[] = [
  { id: 'betterleaks', variable: 'BETTERLEAKS_BIN', license: 'MIT' },
  { id: 'gitleaks', variable: 'GITLEAKS_BIN', license: 'MIT' },
];

const corpusPath = resolve(process.cwd(), 'evaluation/corpus/privacy.v1.json');

async function main(): Promise<void> {
  const rawCorpus = await readFile(corpusPath, 'utf8');
  const corpus = parsePrivacyCorpus(JSON.parse(rawCorpus) as unknown);
  const configured = candidateEnvironments.flatMap((environment) => {
    const executablePath = process.env[environment.variable];
    return executablePath === undefined ? [] : [{ environment, executablePath }];
  });
  if (configured.length === 0) throw new Error('No detector candidate was configured.');

  const builtInScanner = new BasicPrivacyScanner();
  const candidates = [
    await evaluateSecretDetectorCandidate(
      corpus,
      {
        id: 'built-in-typescript',
        version: 'workspace',
        license: 'Apache-2.0',
        binary_bytes: 0,
      },
      async (payload) => {
        const startedAt = performance.now();
        const findings = await builtInScanner.scan(privacyEvaluationArtifact(payload), {
          containedSourceCode: false,
          privateComparisonFragments: [],
        });
        return { detected: findings.length > 0, duration_ms: performance.now() - startedAt };
      },
    ),
  ];
  for (const { environment, executablePath } of configured) {
    const metadata = await candidateMetadata(environment, executablePath);
    candidates.push(
      await evaluateSecretDetectorCandidate(corpus, metadata, (payload) =>
        runDetector(executablePath, payload),
      ),
    );
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        schema_version: 1,
        corpus_id: corpus.corpus_id,
        corpus_sha256: digestPrivacyCorpus(rawCorpus),
        environment: {
          platform: process.platform,
          architecture: process.arch,
          node: process.version,
        },
        candidates,
      },
      null,
      2,
    )}\n`,
  );
}

async function candidateMetadata(
  environment: CandidateEnvironment,
  executablePath: string,
): Promise<SecretDetectorCandidate> {
  if (!executablePath.startsWith('/')) throw new Error('Candidate path must be absolute.');
  const metadata = await lstat(executablePath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error('Candidate must be a regular non-symlink file.');
  }
  const version = await readVersion(executablePath);
  return {
    id: environment.id,
    version,
    license: environment.license,
    binary_bytes: metadata.size,
  };
}

async function readVersion(executablePath: string): Promise<string> {
  const output = await runProcess(executablePath, ['version'], undefined, true);
  const version = output.stdout.trim();
  if (!/^[v0-9][a-z0-9._-]{0,31}$/iu.test(version)) {
    throw new Error('Candidate returned an unsafe or unsupported version string.');
  }
  return version;
}

async function runDetector(executablePath: string, payload: string): Promise<SecretDetectorObservation> {
  const startedAt = performance.now();
  const result = await runProcess(
    executablePath,
    [
      'stdin',
      '--no-banner',
      '--no-color',
      '--redact',
      '--log-level',
      'error',
      '--report-format',
      'json',
      '--report-path',
      '/dev/null',
    ],
    payload,
    false,
  );
  return { detected: result.exitCode === 1, duration_ms: performance.now() - startedAt };
}

function runProcess(
  executablePath: string,
  arguments_: readonly string[],
  input: string | undefined,
  captureStdout: boolean,
): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executablePath, arguments_, {
      cwd: tmpdir(),
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let hadStderr = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (captureStdout && stdout.length < 100) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', () => {
      hadStderr = true;
    });
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPromise(new Error('Candidate timed out.'));
    }, 10_000);
    child.once('error', () => {
      clearTimeout(timeout);
      rejectPromise(new Error('Candidate process failed.'));
    });
    child.once('close', (exitCode) => {
      clearTimeout(timeout);
      if ((exitCode !== 0 && exitCode !== 1) || (exitCode === 1 && hadStderr)) {
        rejectPromise(new Error('Candidate returned an unsupported exit code.'));
        return;
      }
      resolvePromise({ exitCode, stdout });
    });
    child.stdin.end(input);
  });
}

main().catch(() => {
  process.stderr.write('Detector spike failed without exposing corpus content.\n');
  process.exitCode = 1;
});
