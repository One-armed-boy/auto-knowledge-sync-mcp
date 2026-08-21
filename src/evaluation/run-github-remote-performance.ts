import { measureGitHubRemotePerformance } from './github-remote-performance.js';

async function main(arguments_: readonly string[]): Promise<void> {
  const repositorySlug = requiredOption(arguments_, '--repository');
  const tokenFile = requiredOption(arguments_, '--token-file');
  const branch = optionalOption(arguments_, '--branch');
  const query = optionalOption(arguments_, '--query');
  const runs = optionalOption(arguments_, '--runs');
  const warmupRuns = optionalOption(arguments_, '--warmup-runs');
  const report = await measureGitHubRemotePerformance({
    repositorySlug,
    tokenFile,
    ...(branch === undefined ? {} : { branch }),
    ...(query === undefined ? {} : { query }),
    ...(runs === undefined ? {} : { runs: integerValue(runs, '--runs') }),
    ...(warmupRuns === undefined ? {} : { warmupRuns: integerValue(warmupRuns, '--warmup-runs') }),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

function requiredOption(arguments_: readonly string[], name: string): string {
  const value = optionalOption(arguments_, name);
  if (value === undefined) throw new Error(`${name} is required.`);
  return value;
}

function optionalOption(arguments_: readonly string[], name: string): string | undefined {
  const index = arguments_.indexOf(name);
  if (index === -1) return undefined;
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value.`);
  return value;
}

function integerValue(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`${name} must be an integer.`);
  return parsed;
}

void main(process.argv.slice(2)).catch(() => {
  process.stderr.write(
    'GitHub remote performance evaluation failed. No report was produced and no mutation was attempted.\n',
  );
  process.exitCode = 1;
});
