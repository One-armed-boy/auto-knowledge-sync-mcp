import { describe, expect, it } from 'vitest';

import {
  createDoctorErrorReport,
  createDoctorReport,
  formatDoctorText,
} from '../src/cli/doctor-output.js';
import { AppError } from '../src/domain/errors.js';

describe('doctor output', () => {
  it('produces a passing stable report for a compatible writable repository', () => {
    const report = createDoctorReport(
      {
        repository_node_id: '123',
        private: true,
        branch: 'main',
        head: 'abcdef1234567890',
        readable: true,
        write_permission_reported: true,
        initialized: true,
        compatibility: { state: 'ready', repository_schema: 3 },
      },
      'owner/knowledge',
    );

    expect(report).toMatchObject({
      schema_version: 1,
      ok: true,
      status: 'pass',
      next_steps: ['Start the MCP server with serve --stdio.'],
    });
    expect(report.checks.map((check) => check.status)).toEqual([
      'pass',
      'pass',
      'pass',
      'pass',
      'pass',
      'pass',
      'pass',
    ]);
  });

  it('reports an uninitialized repository as a failure with an actionable next step', () => {
    const report = createDoctorReport(
      {
        private: true,
        branch: 'main',
        head: null,
        readable: true,
        write_permission_reported: null,
        initialized: false,
        compatibility: { state: 'not_initialized' },
      },
      'owner/knowledge',
    );

    expect(report.ok).toBe(false);
    expect(report.status).toBe('fail');
    expect(report.next_steps).toContain('Run init --repository owner/knowledge to bootstrap the repository.');
    expect(formatDoctorText(report)).toContain('FAIL repository-initialized');
    expect(formatDoctorText(report)).toContain('next steps:');
  });

  it('fails closed for a public or non-writable repository', () => {
    const report = createDoctorReport({
      private: false,
      readable: false,
      write_permission_reported: false,
      branch: undefined,
      head: null,
      initialized: false,
      compatibility: { state: 'unknown' },
    });

    expect(report.status).toBe('fail');
    expect(report.checks.find((check) => check.id === 'repository-private')).toMatchObject({
      status: 'fail',
    });
    expect(report.checks.find((check) => check.id === 'repository-writable')).toMatchObject({
      status: 'fail',
    });
    expect(report.next_steps.length).toBeGreaterThan(1);
  });

  it('keeps startup failures machine-readable when JSON output is requested', () => {
    const report = createDoctorErrorReport(
      new AppError('AUTH_FAILED', 'The configured PAT was rejected.', false, 'Replace the PAT file.'),
    );

    expect(report).toMatchObject({
      schema_version: 1,
      ok: false,
      status: 'fail',
      error: {
        code: 'AUTH_FAILED',
        message: 'The configured PAT was rejected.',
        remediation: 'Replace the PAT file.',
      },
    });
    expect(formatDoctorText(report)).toContain('ERROR AUTH_FAILED');
  });

  it('surfaces legacy config warnings without turning a readable repository into a failure', () => {
    const report = createDoctorReport(
      {
        private: true,
        readable: true,
        write_permission_reported: true,
        branch: 'main',
        head: 'abcdef1',
        initialized: true,
        compatibility: { state: 'ready' },
      },
      'owner/knowledge',
      ['legacy-config-flat: read-only compatibility adapter applied; init will not rewrite this file automatically.'],
    );

    expect(report.status).toBe('warn');
    expect(report.configuration_warnings).toHaveLength(1);
    expect(formatDoctorText(report)).toContain('configuration warnings:');
    expect(report.next_steps).toContain(
      'Keep using the legacy config read-only or run init with a separate output directory to create the current format.',
    );
  });
});
