import { AppError } from '../domain/errors.js';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';
export type DoctorOverallStatus = DoctorCheckStatus;

export interface DoctorCheck {
  readonly id: string;
  readonly status: DoctorCheckStatus;
  readonly message: string;
  readonly remediation?: string;
}

export interface DoctorReport {
  readonly schema_version: 1;
  readonly ok: boolean;
  readonly status: DoctorOverallStatus;
  readonly checks: readonly DoctorCheck[];
  readonly diagnostics: Readonly<Record<string, unknown>>;
  readonly next_steps: readonly string[];
  readonly error?: DoctorError;
  readonly client_commands?: DoctorClientCommands;
  readonly configuration_warnings?: readonly string[];
}

export interface DoctorClientCommands {
  readonly mode: 'local' | 'docker' | 'docker-compose';
  readonly codex: string;
  readonly claude: string;
  readonly image_ref?: string;
  readonly runtime_file?: string;
}

export interface DoctorError {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly remediation: string | null;
}

const STATUS_WEIGHT: Readonly<Record<DoctorCheckStatus, number>> = {
  pass: 0,
  warn: 1,
  fail: 2,
};

export function createDoctorReport(
  diagnostics: Readonly<Record<string, unknown>>,
  repositorySlug?: string,
  configurationWarnings: readonly string[] = [],
): DoctorReport {
  const compatibility = asRecord(diagnostics.compatibility);
  const compatibilityState = compatibility?.state;
  const checks: DoctorCheck[] = [
    booleanCheck(
      'repository-private',
      diagnostics.private === true,
      'The GitHub repository is private.',
      'Use a private repository; public repositories are not supported as the knowledge SSOT.',
    ),
    booleanCheck(
      'repository-readable',
      diagnostics.readable === true,
      'The GitHub repository is readable.',
      'Verify the PAT has repository metadata and contents read access.',
    ),
    permissionCheck(diagnostics.write_permission_reported),
    stringCheck(
      'branch',
      diagnostics.branch,
      'The configured knowledge branch was resolved.',
      'Set a writable branch explicitly with --branch or repository.branch.',
    ),
    booleanCheck(
      'repository-initialized',
      diagnostics.initialized === true,
      'The repository contains the knowledge manifest.',
      'Run init once to bootstrap the repository before starting the MCP server.',
    ),
    compatibilityCheck(compatibilityState),
    headCheck(diagnostics.head),
  ];
  if (configurationWarnings.length > 0) {
    checks.push({
      id: 'configuration-compatibility',
      status: 'warn',
      message: 'A legacy config compatibility adapter was used in memory.',
      remediation: 'Create a fresh config with init in a separate directory when convenient; the legacy file is never rewritten.',
    });
  }
  const status = checks.reduce<DoctorOverallStatus>(
    (current, check) =>
      STATUS_WEIGHT[check.status] > STATUS_WEIGHT[current] ? check.status : current,
    'pass',
  );
  return {
    schema_version: 1,
    ok: status !== 'fail',
    status,
    checks,
    diagnostics,
    next_steps: nextSteps(checks, repositorySlug),
    ...(configurationWarnings.length === 0 ? {} : { configuration_warnings: configurationWarnings }),
  };
}

export function formatDoctorText(report: DoctorReport): string {
  const lines = [
    'auto-knowledge-sync doctor',
    `status: ${report.status.toUpperCase()}`,
    '',
    ...(report.error === undefined
      ? []
      : [`ERROR ${report.error.code}: ${report.error.message}`]),
    ...report.checks.map((check) => {
      const suffix = check.remediation === undefined ? '' : ` — ${check.remediation}`;
      return `${check.status.toUpperCase().padEnd(4, ' ')} ${check.id}: ${check.message}${suffix}`;
    }),
  ];
  if (report.next_steps.length > 0) {
    lines.push('', 'next steps:', ...report.next_steps.map((step) => `- ${step}`));
  }
  if (report.client_commands !== undefined) {
    lines.push(
      '',
      `client commands (${report.client_commands.mode}):`,
      `Codex: ${report.client_commands.codex}`,
      `Claude Code: ${report.client_commands.claude}`,
    );
  }
  if (report.configuration_warnings !== undefined) {
    lines.push('', 'configuration warnings:', ...report.configuration_warnings.map((warning) => `- ${warning}`));
  }
  return `${lines.join('\n')}\n`;
}

export function createDoctorErrorReport(error: unknown): DoctorReport {
  const safeError: DoctorError =
    error instanceof AppError
      ? {
          code: error.code,
          message: error.message,
          retryable: error.retryable,
          remediation: error.remediation ?? null,
        }
      : {
          code: 'INTERNAL_ERROR',
          message: 'Doctor could not complete safely.',
          retryable: false,
          remediation: 'Inspect stderr diagnostics and retry.',
        };
  return {
    schema_version: 1,
    ok: false,
    status: 'fail',
    checks: [],
    diagnostics: {},
    next_steps: [safeError.remediation ?? 'Inspect stderr diagnostics and retry.'],
    error: safeError,
  };
}

function booleanCheck(
  id: string,
  passed: boolean,
  successMessage: string,
  remediation: string,
): DoctorCheck {
  return passed
    ? { id, status: 'pass', message: successMessage }
    : { id, status: 'fail', message: 'The check did not pass.', remediation };
}

function stringCheck(
  id: string,
  value: unknown,
  successMessage: string,
  remediation: string,
): DoctorCheck {
  return typeof value === 'string' && value.length > 0
    ? { id, status: 'pass', message: `${successMessage} (${value}).` }
    : { id, status: 'fail', message: 'The check did not resolve a branch.', remediation };
}

function permissionCheck(value: unknown): DoctorCheck {
  if (value === true) {
    return {
      id: 'repository-writable',
      status: 'pass',
      message: 'GitHub reports that the PAT can push to the repository.',
    };
  }
  if (value === false) {
    return {
      id: 'repository-writable',
      status: 'fail',
      message: 'GitHub reports that the PAT cannot push to the repository.',
      remediation: 'Use a fine-grained PAT with Contents read/write on this repository.',
    };
  }
  return {
    id: 'repository-writable',
    status: 'warn',
    message: 'GitHub did not report push permission for this token.',
    remediation: 'Confirm Contents read/write with a test repository or continue with a read-only check.',
  };
}

function compatibilityCheck(state: unknown): DoctorCheck {
  if (state === 'ready') {
    return {
      id: 'schema-compatibility',
      status: 'pass',
      message: 'Repository schema and migration ledger are compatible.',
    };
  }
  if (state === 'not_initialized') {
    return {
      id: 'schema-compatibility',
      status: 'warn',
      message: 'Schema compatibility will be checked after repository initialization.',
    };
  }
  return {
    id: 'schema-compatibility',
    status: 'fail',
    message: 'Repository schema compatibility could not be established.',
    remediation: 'Upgrade the image or inspect the migration ledger before writing.',
  };
}

function headCheck(value: unknown): DoctorCheck {
  return typeof value === 'string' && value.length > 0
    ? { id: 'repository-head', status: 'pass', message: `Current HEAD is ${value}.` }
    : {
        id: 'repository-head',
        status: 'warn',
        message: 'The repository has no branch HEAD yet.',
        remediation: 'Run init to create the first schema commit.',
      };
}

function nextSteps(checks: readonly DoctorCheck[], repositorySlug?: string): readonly string[] {
  const steps: string[] = [];
  const failed = new Set(checks.filter((check) => check.status === 'fail').map((check) => check.id));
  if (failed.has('repository-private')) steps.push('Select a private GitHub repository.');
  if (failed.has('repository-readable')) steps.push('Grant the PAT repository metadata and contents read access.');
  if (failed.has('repository-writable')) steps.push('Grant the PAT contents read/write access on the selected repository.');
  if (failed.has('repository-initialized')) {
    steps.push(
      repositorySlug === undefined
        ? 'Run init to bootstrap the repository.'
        : `Run init --repository ${repositorySlug} to bootstrap the repository.`,
    );
  }
  if (failed.has('schema-compatibility')) {
    steps.push('Upgrade to an image that supports the repository schema before writing.');
  }
  if (checks.some((check) => check.id === 'configuration-compatibility' && check.status === 'warn')) {
    steps.push('Keep using the legacy config read-only or run init with a separate output directory to create the current format.');
  }
  if (steps.length === 0) steps.push('Start the MCP server with serve --stdio.');
  return steps;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>;
}

export function assertDoctorReport(report: DoctorReport): void {
  if (report.ok !== (report.status !== 'fail')) {
    throw new AppError('INTERNAL_ERROR', 'The doctor report is internally inconsistent.');
  }
}
