export type ParsedVersionConstraint =
  | { readonly kind: 'all' }
  | {
      readonly kind: 'wildcard';
      readonly major: number;
      readonly minor: number | null;
    }
  | {
      readonly kind: 'comparison';
      readonly operator: VersionOperator;
      readonly target: readonly [number, number, number];
      readonly precision: 1 | 2 | 3;
    };

type VersionOperator = '^' | '~' | '>=' | '<=' | '>' | '<' | '=';

export const VERSION_CONSTRAINT_EXAMPLES = [
  'all versions',
  '>=8.0',
  '<9',
  '^8.0',
  '~8.4',
  '8.4.0',
  '8.x',
  '8.4.x',
] as const;

/**
 * Parse the complete, deliberately small machine grammar used by admission and search.
 * Natural-language qualifiers are rejected instead of being interpreted heuristically.
 */
export function parseVersionConstraint(value: string): ParsedVersionConstraint | undefined {
  const text = normalized(value);
  if (text === '*' || /^(?:all|any|every)\s+versions?$/u.test(text)) {
    return { kind: 'all' };
  }

  const wildcard = /^v?(\d+)\.(?:(\d+)\.)?x$/u.exec(text);
  if (wildcard !== null) {
    const major = Number(wildcard[1]);
    const minor = wildcard[2] === undefined ? null : Number(wildcard[2]);
    if (!Number.isSafeInteger(major) || (minor !== null && !Number.isSafeInteger(minor))) {
      return undefined;
    }
    return {
      kind: 'wildcard',
      major,
      minor,
    };
  }

  const comparison = /^(\^|~|>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+){0,2})$/u.exec(text);
  if (comparison === null) return undefined;
  const target = parseVersionParts(comparison[2] ?? '');
  if (target === undefined) return undefined;
  return {
    kind: 'comparison',
    operator: (comparison[1] ?? '=') as VersionOperator,
    target: target.version,
    precision: target.precision,
  };
}

/** `null` means that either side cannot be interpreted, never incompatibility. */
export function matchVersionConstraint(constraint: string, version: string): boolean | null {
  const parsed = parseVersionConstraint(constraint);
  if (parsed === undefined) return null;
  if (parsed.kind === 'all') return true;
  const requested = parseVersionParts(normalized(version).replace(/^v/u, ''))?.version;
  if (requested === undefined) return null;
  if (parsed.kind === 'wildcard') {
    return (
      requested[0] === parsed.major &&
      (parsed.minor === null || requested[1] === parsed.minor)
    );
  }

  const comparison = compareVersion(requested, parsed.target);
  if (parsed.operator === '^') {
    const upper =
      parsed.target[0] > 0
        ? ([parsed.target[0] + 1, 0, 0] as const)
        : parsed.target[1] > 0
          ? ([0, parsed.target[1] + 1, 0] as const)
          : ([0, 0, parsed.target[2] + 1] as const);
    return comparison >= 0 && compareVersion(requested, upper) < 0;
  }
  if (parsed.operator === '~') {
    const upper =
      parsed.precision === 1
        ? ([parsed.target[0] + 1, 0, 0] as const)
        : ([parsed.target[0], parsed.target[1] + 1, 0] as const);
    return comparison >= 0 && compareVersion(requested, upper) < 0;
  }
  if (parsed.operator === '>=') return comparison >= 0;
  if (parsed.operator === '<=') return comparison <= 0;
  if (parsed.operator === '>') return comparison > 0;
  if (parsed.operator === '<') return comparison < 0;
  return comparison === 0;
}

function parseVersionParts(value: string):
  | {
      readonly version: readonly [number, number, number];
      readonly precision: 1 | 2 | 3;
    }
  | undefined {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/u.exec(value);
  if (match === null) return undefined;
  const version = [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] as const;
  if (version.some((part) => !Number.isSafeInteger(part))) return undefined;
  return {
    version,
    precision: match[3] !== undefined ? 3 : match[2] !== undefined ? 2 : 1,
  };
}

function compareVersion(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return (left[index] ?? 0) - (right[index] ?? 0);
  }
  return 0;
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').trim();
}
