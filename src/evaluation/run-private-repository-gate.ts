import {
  privateRepositoryGateErrorReport,
  runPrivateRepositoryGate,
} from './private-repository-gate.js';
import { AppError } from '../domain/errors.js';

async function main(arguments_: readonly string[]): Promise<void> {
  const repositorySlug = requiredOption(arguments_, '--repository');
  const tokenFile = requiredOption(arguments_, '--token-file');
  const confirmation = requiredOption(arguments_, '--confirm-disposable-repository');
  const branch = optionalOption(arguments_, '--branch');
  try {
    const report = await runPrivateRepositoryGate({
      repositorySlug,
      tokenFile,
      confirmDisposableRepository: confirmation,
      ...(branch === undefined ? {} : { branch }),
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error: unknown) {
    process.stdout.write(`${JSON.stringify(privateRepositoryGateErrorReport(error), null, 2)}\n`);
    process.exitCode = 1;
  }
}

function requiredOption(arguments_: readonly string[], name: string): string {
  const value = optionalOption(arguments_, name);
  if (value === undefined) throw new AppError('CONFIG_INVALID', `${name} is required.`);
  return value;
}

function optionalOption(arguments_: readonly string[], name: string): string | undefined {
  const index = arguments_.indexOf(name);
  if (index === -1) return undefined;
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new AppError('CONFIG_INVALID', `${name} requires a value.`);
  }
  return value;
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  process.stdout.write(`${JSON.stringify(privateRepositoryGateErrorReport(error), null, 2)}\n`);
  process.exitCode = 1;
});
