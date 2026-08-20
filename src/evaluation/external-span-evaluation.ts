import { detectBuiltInSensitiveSpans } from '../adapters/security/basic-privacy-scanner.js';
import type { GretelSnapshotRecord } from './gretel-span-snapshot.js';

const POLICY_LABEL_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  api_key: [
    'aws-access-key', 'github-token', 'google-api-key', 'npm-token', 'slack-token',
    'stripe-secret', 'credential-assignment', 'high-entropy-token',
  ],
  email: ['email-address'],
  ipv4: ['ip-address'],
  password: ['credential-assignment', 'high-entropy-token'],
  phone_number: ['phone-number'],
};

interface ComparableSpan {
  readonly start: number;
  readonly end: number;
  readonly category: string;
}

interface CountMetric {
  readonly numerator: number;
  readonly denominator: number;
  readonly value: number;
}

export interface ExternalSpanEvaluationReport {
  readonly schema_version: 1;
  readonly detector: 'built-in-sensitive-span-baseline';
  readonly records: number;
  readonly gold_spans: number;
  readonly policy_mapped_gold_spans: number;
  readonly policy_label_coverage: CountMetric;
  readonly exact_span_recall: CountMetric;
  readonly overlap_span_recall: CountMetric;
  readonly mapped_exact_span_recall: CountMetric;
  readonly mapped_overlap_span_recall: CountMetric;
  readonly documents_with_any_detection: CountMetric;
  readonly unmatched_detector_spans: number;
  readonly by_language: Readonly<Record<string, LanguageMetrics>>;
  readonly by_label: Readonly<Record<string, LabelMetrics>>;
}

interface LanguageMetrics {
  readonly records: number;
  readonly gold_spans: number;
  readonly policy_mapped_gold_spans: number;
  readonly mapped_overlap_span_recall: CountMetric;
}

interface LabelMetrics {
  readonly policy_mapped: boolean;
  readonly gold_spans: number;
  readonly exact_matches: number;
  readonly overlap_matches: number;
}

interface MutableLane {
  records: number;
  gold: number;
  mappedGold: number;
  mappedOverlap: number;
}

interface MutableLabel {
  gold: number;
  exact: number;
  overlap: number;
}

export function evaluateExternalSpanBaseline(
  records: readonly GretelSnapshotRecord[],
): ExternalSpanEvaluationReport {
  let goldCount = 0;
  let mappedGoldCount = 0;
  let exactCount = 0;
  let overlapCount = 0;
  let mappedExactCount = 0;
  let mappedOverlapCount = 0;
  let documentsWithDetection = 0;
  let unmatchedDetectorSpans = 0;
  const languages = new Map<string, MutableLane>();
  const labels = new Map<string, MutableLabel>();

  for (const record of records) {
    const detections = detectBuiltInSensitiveSpans(record.text).map((span) => ({
      start: utf16OffsetToCodePoint(record.text, span.start),
      end: utf16OffsetToCodePoint(record.text, span.end),
      category: span.category,
    }));
    if (detections.length > 0) documentsWithDetection += 1;
    const exactMatches = matchGold(record, detections, 'exact');
    const overlapMatches = matchGold(record, detections, 'overlap');
    const lane = languages.get(record.language) ?? { records: 0, gold: 0, mappedGold: 0, mappedOverlap: 0 };
    lane.records += 1;
    lane.gold += record.spans.length;
    lane.mappedGold += record.spans.filter((span) => isPolicyMapped(span.label)).length;
    lane.mappedOverlap += overlapMatches.goldIndexes.size;
    languages.set(record.language, lane);

    goldCount += record.spans.length;
    mappedGoldCount += record.spans.filter((span) => isPolicyMapped(span.label)).length;
    exactCount += exactMatches.goldIndexes.size;
    overlapCount += overlapMatches.goldIndexes.size;
    mappedExactCount += exactMatches.goldIndexes.size;
    mappedOverlapCount += overlapMatches.goldIndexes.size;
    unmatchedDetectorSpans += detections.length - overlapMatches.detectionIndexes.size;

    for (const [index, span] of record.spans.entries()) {
      const label = labels.get(span.label) ?? { gold: 0, exact: 0, overlap: 0 };
      label.gold += 1;
      if (exactMatches.goldIndexes.has(index)) label.exact += 1;
      if (overlapMatches.goldIndexes.has(index)) label.overlap += 1;
      labels.set(span.label, label);
    }
  }

  return {
    schema_version: 1,
    detector: 'built-in-sensitive-span-baseline',
    records: records.length,
    gold_spans: goldCount,
    policy_mapped_gold_spans: mappedGoldCount,
    policy_label_coverage: metric(mappedGoldCount, goldCount),
    exact_span_recall: metric(exactCount, goldCount),
    overlap_span_recall: metric(overlapCount, goldCount),
    mapped_exact_span_recall: metric(mappedExactCount, mappedGoldCount),
    mapped_overlap_span_recall: metric(mappedOverlapCount, mappedGoldCount),
    documents_with_any_detection: metric(documentsWithDetection, records.length),
    unmatched_detector_spans: unmatchedDetectorSpans,
    by_language: Object.fromEntries(
      [...languages.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([language, lane]) => [
        language,
        {
          records: lane.records,
          gold_spans: lane.gold,
          policy_mapped_gold_spans: lane.mappedGold,
          mapped_overlap_span_recall: metric(lane.mappedOverlap, lane.mappedGold),
        },
      ]),
    ),
    by_label: Object.fromEntries(
      [...labels.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([label, counts]) => [
        label,
        {
          policy_mapped: isPolicyMapped(label),
          gold_spans: counts.gold,
          exact_matches: counts.exact,
          overlap_matches: counts.overlap,
        },
      ]),
    ),
  };
}

function matchGold(
  record: GretelSnapshotRecord,
  detections: readonly ComparableSpan[],
  mode: 'exact' | 'overlap',
): { readonly goldIndexes: ReadonlySet<number>; readonly detectionIndexes: ReadonlySet<number> } {
  const goldIndexes = new Set<number>();
  const detectionIndexes = new Set<number>();
  for (const [goldIndex, gold] of record.spans.entries()) {
    const allowed = POLICY_LABEL_CATEGORIES[gold.label];
    if (allowed === undefined) continue;
    const detectionIndex = detections.findIndex((detection, index) =>
      !detectionIndexes.has(index) &&
      allowed.includes(detection.category) &&
      (mode === 'exact'
        ? detection.start === gold.start && detection.end === gold.end
        : detection.start < gold.end && gold.start < detection.end),
    );
    if (detectionIndex >= 0) {
      goldIndexes.add(goldIndex);
      detectionIndexes.add(detectionIndex);
    }
  }
  return { goldIndexes, detectionIndexes };
}

function isPolicyMapped(label: string): boolean {
  return POLICY_LABEL_CATEGORIES[label] !== undefined;
}

function utf16OffsetToCodePoint(text: string, utf16Offset: number): number {
  let codePoints = 0;
  let utf16Position = 0;
  for (const character of text) {
    if (utf16Position >= utf16Offset) break;
    utf16Position += character.length;
    codePoints += 1;
  }
  if (utf16Position !== utf16Offset) {
    throw new Error('Detector span split a Unicode surrogate pair.');
  }
  return codePoints;
}

function metric(numerator: number, denominator: number): CountMetric {
  return { numerator, denominator, value: denominator === 0 ? 0 : numerator / denominator };
}
