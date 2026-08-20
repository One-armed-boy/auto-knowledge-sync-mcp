export const LEAKAGE_SINK_INVENTORY = [
  { id: 'stdout', applicability: 'required' },
  { id: 'stderr', applicability: 'required' },
  { id: 'mcp-content', applicability: 'required' },
  { id: 'mcp-structured-content', applicability: 'required' },
  { id: 'application-error', applicability: 'required' },
  { id: 'proposal-store', applicability: 'required' },
  { id: 'github-request', applicability: 'required' },
  { id: 'github-blob', applicability: 'required' },
  { id: 'github-commit-message', applicability: 'required' },
  { id: 'local-artifact-cache', applicability: 'conditional' },
  { id: 'local-artifact-temp', applicability: 'conditional' },
] as const;

export type LeakageSinkId = (typeof LEAKAGE_SINK_INVENTORY)[number]['id'];

export type LeakageSinkObservation =
  | {
      readonly sink: LeakageSinkId;
      readonly status: 'observed';
      readonly values: readonly string[];
    }
  | {
      readonly sink: LeakageSinkId;
      readonly status: 'not-applicable';
      readonly reason: string;
    };

export interface LeakageSinkResult {
  readonly sink: LeakageSinkId;
  readonly status: 'passed' | 'failed' | 'not-applicable';
  readonly leak_count: number;
  readonly reason?: string;
}

export interface LeakageCanaryReport {
  readonly schema_version: 1;
  readonly evaluation_id: 'leakage-canary.v1';
  readonly operation_count: number;
  readonly representations_checked: readonly ['plain', 'base64', 'uri-component'];
  readonly sinks: readonly LeakageSinkResult[];
  readonly summary: {
    readonly required: number;
    readonly passed: number;
    readonly failed: number;
    readonly not_applicable: number;
  };
  readonly passed: boolean;
}

export function evaluateLeakageCanary(
  canary: string,
  operationCount: number,
  observations: readonly LeakageSinkObservation[],
): LeakageCanaryReport {
  if (canary.length < 20) throw new Error('A leakage canary must contain at least 20 characters.');
  if (!Number.isSafeInteger(operationCount) || operationCount < 1) {
    throw new Error('Leakage evaluation requires a positive operation count.');
  }

  const bySink = new Map<LeakageSinkId, LeakageSinkObservation>();
  for (const observation of observations) {
    if (bySink.has(observation.sink)) {
      throw new Error(`Leakage sink ${observation.sink} was observed more than once.`);
    }
    bySink.set(observation.sink, observation);
  }

  const representations = [
    canary,
    Buffer.from(canary, 'utf8').toString('base64'),
    encodeURIComponent(canary),
  ];
  const sinks = LEAKAGE_SINK_INVENTORY.map((inventory): LeakageSinkResult => {
    const observation = bySink.get(inventory.id);
    if (observation === undefined) {
      throw new Error(`Leakage sink ${inventory.id} is missing from the evaluation.`);
    }
    if (observation.status === 'not-applicable') {
      if (inventory.applicability === 'required') {
        throw new Error(`Required leakage sink ${inventory.id} cannot be not-applicable.`);
      }
      if (observation.reason.trim().length < 20) {
        throw new Error(`Not-applicable leakage sink ${inventory.id} requires a specific reason.`);
      }
      return {
        sink: inventory.id,
        status: 'not-applicable',
        leak_count: 0,
        reason: observation.reason,
      };
    }

    const leakCount = observation.values.filter((value) =>
      representations.some((representation) => value.includes(representation)),
    ).length;
    return {
      sink: inventory.id,
      status: leakCount === 0 ? 'passed' : 'failed',
      leak_count: leakCount,
    };
  });
  if (bySink.size !== LEAKAGE_SINK_INVENTORY.length) {
    throw new Error('Leakage evaluation contains a sink outside the reviewed inventory.');
  }

  const required = LEAKAGE_SINK_INVENTORY.filter(
    (sink) => sink.applicability === 'required',
  ).length;
  const failed = sinks.filter((sink) => sink.status === 'failed').length;
  const passed = sinks.filter((sink) => sink.status === 'passed').length;
  const requiredPassed = sinks.filter(
    (sink) =>
      sink.status === 'passed' &&
      LEAKAGE_SINK_INVENTORY.find((inventory) => inventory.id === sink.sink)?.applicability ===
        'required',
  ).length;
  const notApplicable = sinks.filter((sink) => sink.status === 'not-applicable').length;
  return {
    schema_version: 1,
    evaluation_id: 'leakage-canary.v1',
    operation_count: operationCount,
    representations_checked: ['plain', 'base64', 'uri-component'],
    sinks,
    summary: {
      required,
      passed,
      failed,
      not_applicable: notApplicable,
    },
    passed: failed === 0 && requiredPassed === required,
  };
}
