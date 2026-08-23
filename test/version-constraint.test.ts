import { describe, expect, it } from 'vitest';

import { assessLifecycle } from '../src/domain/search-policy.js';
import {
  matchVersionConstraint,
  parseVersionConstraint,
} from '../src/domain/version-constraint.js';

const metadata = {
  volatility: 'medium' as const,
  updatedAt: '2026-08-22T00:00:00.000Z',
  verifiedAt: null,
};

describe('version constraint grammar', () => {
  it.each([
    ['>=8.0', '8.4.0', true],
    ['8.4.0', '8.4.0', true],
    ['all versions', '8.4.0', true],
    ['all versions', 'current', true],
    ['8.x', '8.4.0', true],
    ['8.x', '9.0.0', false],
    ['8.0.x', '8.0.42', true],
    ['8.0.x', '8.4.0', false],
    ['8.0', '8.4.0', false],
    ['8.0 and later', '8.4.0', null],
    ['8.0 이상', '8.4.0', null],
    ['8.0+', '8.4.0', null],
    ['^8.0', '8.9.0', true],
    ['^8.0', '9.0.0', false],
    ['~8.4', '8.4.9', true],
    ['~8.4', '8.5.0', false],
  ] as const)('matches %s against %s as %s', (constraint, version, expected) => {
    expect(matchVersionConstraint(constraint, version)).toBe(expected);
  });

  it.each(['8.0 and later', '8.0 이상', '8.0+', 'revision 1']) (
    'rejects prose or shorthand at admission: %s',
    (constraint) => {
      expect(parseVersionConstraint(constraint)).toBeUndefined();
    },
  );

  it('retains an unparseable legacy scope as unknown instead of incompatible', () => {
    expect(
      assessLifecycle(
        {
          ...metadata,
          versionScope: [{ system: 'MySQL', constraint: '8.0 and later' }],
        },
        {
          query: 'x',
          limit: 8,
          statuses: ['verified'],
          versionContext: [{ system: 'MySQL', version: '8.4.0' }],
        },
      ),
    ).toMatchObject({
      versionCompatible: null,
      versionReason: 'version:unknown-constraint:mysql',
      stale: false,
    });
  });
});
