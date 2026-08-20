import { detectBuiltInSensitiveSpans } from '../adapters/security/basic-privacy-scanner.js';
import type { GretelSnapshotRecord } from './gretel-span-snapshot.js';
import type { LocalNerPredictions } from './local-ner-provenance.js';

const GOLD_TO_MODEL_LABELS: Readonly<Record<string, readonly string[]>> = {
  account_pin: ['password', 'recovery_code', 'secret'],
  api_key: ['api_key', 'access_token', 'secret'],
  bank_routing_number: ['routing_number'],
  bban: ['bank_account', 'account_number'],
  credit_card_number: ['card_number', 'payment_card'],
  credit_card_security_code: ['card_cvv'],
  customer_id: ['account_id', 'sensitive_account_id'],
  date: ['sensitive_date', 'document_date', 'transaction_date', 'expiration_date'],
  date_of_birth: ['date_of_birth'],
  date_time: ['sensitive_date', 'document_date', 'transaction_date', 'expiration_date'],
  driver_license_number: ['drivers_license_number', 'license_number', 'government_id'],
  email: ['email'],
  employee_id: ['account_id', 'sensitive_account_id'],
  first_name: ['first_name', 'person', 'full_name'],
  iban: ['iban', 'bank_account'],
  ipv4: ['ip_address'],
  ipv6: ['ip_address'],
  last_name: ['last_name', 'person', 'full_name'],
  local_latlng: ['address'],
  name: ['person', 'full_name'],
  passport_number: ['passport_number', 'government_id'],
  password: ['password', 'secret'],
  phone_number: ['phone_number'],
  ssn: ['national_id_number', 'government_id', 'tax_id'],
  street_address: ['street_address', 'address'],
  user_name: ['username'],
};

const GOLD_TO_BUILT_IN_LABELS: Readonly<Record<string, readonly string[]>> = {
  api_key: ['aws-access-key', 'github-token', 'google-api-key', 'npm-token', 'slack-token', 'stripe-secret', 'credential-assignment', 'high-entropy-token'],
  email: ['email-address'],
  ipv4: ['ip-address'],
  password: ['credential-assignment', 'high-entropy-token'],
  phone_number: ['phone-number'],
};

interface Span { readonly start: number; readonly end: number; readonly label: string }
interface CountMetric { readonly numerator: number; readonly denominator: number; readonly value: number }
interface Matches { readonly gold: ReadonlySet<number>; readonly predicted: ReadonlySet<number> }
interface Lane { records: number; gold: number; exact: number; overlap: number; unionOverlap: number }
interface LabelLane { gold: number; exact: number; overlap: number }

export interface LocalNerSpanEvaluationReport {
  readonly schema_version: 1;
  readonly detector: 'fastino-gliner2-privacy-filter-pii-multi';
  readonly records: number;
  readonly gold_spans: number;
  readonly model_mapped_gold_spans: number;
  readonly model_label_coverage: CountMetric;
  readonly exact_span_recall: CountMetric;
  readonly overlap_span_recall: CountMetric;
  readonly mapped_exact_span_recall: CountMetric;
  readonly mapped_overlap_span_recall: CountMetric;
  readonly built_in_overlap_span_recall: CountMetric;
  readonly union_overlap_span_recall: CountMetric;
  readonly incremental_gold_spans_over_built_in: number;
  readonly documents_with_any_prediction: CountMetric;
  readonly prediction_spans: number;
  readonly unmatched_prediction_spans: number;
  readonly by_language: Readonly<Record<string, unknown>>;
  readonly by_label: Readonly<Record<string, unknown>>;
}

export function evaluateLocalNerSpanCandidate(
  records: readonly GretelSnapshotRecord[],
  predictions: LocalNerPredictions,
): LocalNerSpanEvaluationReport {
  const byId = new Map(predictions.records.map((record) => [record.record_id, record]));
  if (byId.size !== records.length) throw new Error('Prediction record count does not match the snapshot.');
  let gold = 0;
  let mappedGold = 0;
  let exact = 0;
  let overlap = 0;
  let builtInOverlap = 0;
  let unionOverlap = 0;
  let predictedCount = 0;
  let unmatchedPredicted = 0;
  let documentsWithPrediction = 0;
  const languages = new Map<string, Lane>();
  const labels = new Map<string, LabelLane>();

  for (const record of records) {
    const prediction = byId.get(record.record_id);
    if (prediction?.language !== record.language) {
      throw new Error('Prediction identity does not match the snapshot.');
    }
    for (const span of prediction.spans) {
      if (span.end > Array.from(record.text).length) throw new Error('Prediction span exceeds snapshot text.');
    }
    if (prediction.spans.length > 0) documentsWithPrediction += 1;
    const modelExact = match(record, prediction.spans, GOLD_TO_MODEL_LABELS, 'exact');
    const modelOverlap = match(record, prediction.spans, GOLD_TO_MODEL_LABELS, 'overlap');
    const builtInSpans = detectBuiltInSensitiveSpans(record.text).map((span) => ({
      start: utf16ToCodePoint(record.text, span.start),
      end: utf16ToCodePoint(record.text, span.end),
      label: span.category,
    }));
    const builtIn = match(record, builtInSpans, GOLD_TO_BUILT_IN_LABELS, 'overlap');
    const union = new Set([...modelOverlap.gold, ...builtIn.gold]);
    const lane = languages.get(record.language) ?? { records: 0, gold: 0, exact: 0, overlap: 0, unionOverlap: 0 };
    lane.records += 1;
    lane.gold += record.spans.length;
    lane.exact += modelExact.gold.size;
    lane.overlap += modelOverlap.gold.size;
    lane.unionOverlap += union.size;
    languages.set(record.language, lane);

    gold += record.spans.length;
    mappedGold += record.spans.filter((span) => GOLD_TO_MODEL_LABELS[span.label] !== undefined).length;
    exact += modelExact.gold.size;
    overlap += modelOverlap.gold.size;
    builtInOverlap += builtIn.gold.size;
    unionOverlap += union.size;
    predictedCount += prediction.spans.length;
    unmatchedPredicted += prediction.spans.length - modelOverlap.predicted.size;
    for (const [index, span] of record.spans.entries()) {
      const laneByLabel = labels.get(span.label) ?? { gold: 0, exact: 0, overlap: 0 };
      laneByLabel.gold += 1;
      if (modelExact.gold.has(index)) laneByLabel.exact += 1;
      if (modelOverlap.gold.has(index)) laneByLabel.overlap += 1;
      labels.set(span.label, laneByLabel);
    }
  }

  const recordCount = records.length;
  return {
    schema_version: 1,
    detector: 'fastino-gliner2-privacy-filter-pii-multi',
    records: recordCount,
    gold_spans: gold,
    model_mapped_gold_spans: mappedGold,
    model_label_coverage: metric(mappedGold, gold),
    exact_span_recall: metric(exact, gold),
    overlap_span_recall: metric(overlap, gold),
    mapped_exact_span_recall: metric(exact, mappedGold),
    mapped_overlap_span_recall: metric(overlap, mappedGold),
    built_in_overlap_span_recall: metric(builtInOverlap, gold),
    union_overlap_span_recall: metric(unionOverlap, gold),
    incremental_gold_spans_over_built_in: unionOverlap - builtInOverlap,
    documents_with_any_prediction: metric(documentsWithPrediction, recordCount),
    prediction_spans: predictedCount,
    unmatched_prediction_spans: unmatchedPredicted,
    by_language: Object.fromEntries([...languages.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([language, lane]) => [language, {
      records: lane.records,
      gold_spans: lane.gold,
      exact_span_recall: metric(lane.exact, lane.gold),
      overlap_span_recall: metric(lane.overlap, lane.gold),
      union_overlap_span_recall: metric(lane.unionOverlap, lane.gold),
      officially_supported_by_model: language !== 'sv',
    }])),
    by_label: Object.fromEntries([...labels.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, lane]) => [label, {
      model_mapped: GOLD_TO_MODEL_LABELS[label] !== undefined,
      gold_spans: lane.gold,
      exact_matches: lane.exact,
      overlap_matches: lane.overlap,
    }])),
  };
}

function match(
  record: GretelSnapshotRecord,
  predictions: readonly Span[],
  mapping: Readonly<Record<string, readonly string[]>>,
  mode: 'exact' | 'overlap',
): Matches {
  const adjacency = record.spans.map((goldSpan) => {
    const allowed = mapping[goldSpan.label];
    if (allowed === undefined) return [];
    return predictions.flatMap((span, index) => allowed.includes(span.label) &&
      (mode === 'exact'
        ? span.start === goldSpan.start && span.end === goldSpan.end
        : span.start < goldSpan.end && goldSpan.start < span.end)
      ? [index]
      : []);
  });
  const predictionToGold = new Map<number, number>();
  const assign = (goldIndex: number, visited: Set<number>): boolean => {
    for (const predictionIndex of adjacency[goldIndex] ?? []) {
      if (visited.has(predictionIndex)) continue;
      visited.add(predictionIndex);
      const previousGold = predictionToGold.get(predictionIndex);
      if (previousGold === undefined || assign(previousGold, visited)) {
        predictionToGold.set(predictionIndex, goldIndex);
        return true;
      }
    }
    return false;
  };
  for (const goldIndex of record.spans.keys()) {
    assign(goldIndex, new Set<number>());
  }
  return {
    gold: new Set(predictionToGold.values()),
    predicted: new Set(predictionToGold.keys()),
  };
}

function utf16ToCodePoint(text: string, offset: number): number {
  let codePoints = 0;
  let utf16 = 0;
  for (const character of text) {
    if (utf16 >= offset) break;
    utf16 += character.length;
    codePoints += 1;
  }
  if (utf16 !== offset) throw new Error('Detector span split a Unicode surrogate pair.');
  return codePoints;
}

function metric(numerator: number, denominator: number): CountMetric {
  return { numerator, denominator, value: denominator === 0 ? 0 : numerator / denominator };
}
