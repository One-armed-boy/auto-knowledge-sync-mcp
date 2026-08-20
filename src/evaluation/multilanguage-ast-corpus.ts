import { createHash } from 'node:crypto';

export const AST_EVALUATION_LANGUAGES = ['python', 'go', 'java', 'rust'] as const;
export type AstEvaluationLanguage = (typeof AST_EVALUATION_LANGUAGES)[number];
export type AstEvaluationClass = 'clone-mutation' | 'independent-control';

export interface AstEvaluationPair {
  readonly id: string;
  readonly language: AstEvaluationLanguage;
  readonly class: AstEvaluationClass;
  readonly family: string;
  readonly mutation: string;
  readonly candidate: string;
  readonly source: string;
}

type Renderer = (suffix: string, literal: string) => string;

const MUTATIONS = [
  { id: 'rename', candidateSuffix: 'candidate', sourceSuffix: 'origin', literal: 2 },
  { id: 'literal', candidateSuffix: 'left', sourceSuffix: 'right', literal: 7 },
  { id: 'comment', candidateSuffix: 'new', sourceSuffix: 'old', literal: 11 },
  { id: 'format', candidateSuffix: 'compact', sourceSuffix: 'spaced', literal: 17 },
  { id: 'combined', candidateSuffix: 'alpha', sourceSuffix: 'omega', literal: 23 },
] as const;

const FAMILY_NAMES = [
  'positive-sum',
  'first-match',
  'frequency-map',
  'bounded-retry',
  'deduplicate',
  'partition',
  'rolling-maximum',
  'binary-search',
  'parse-pairs',
  'flatten-nested',
] as const;

const CONTROL_OFFSET = 5;

export function buildMultilanguageAstCorpus(): readonly AstEvaluationPair[] {
  return AST_EVALUATION_LANGUAGES.flatMap((language) => {
    const renderers = RENDERERS[language];
    return FAMILY_NAMES.flatMap((family, familyIndex) =>
      MUTATIONS.flatMap((mutation, mutationIndex) => {
        const candidate = renderers[familyIndex]?.(
          mutation.candidateSuffix,
          String(mutation.literal),
        );
        const cloneSource = renderers[familyIndex]?.(
          mutation.sourceSuffix,
          String(mutation.literal + mutationIndex + 1),
        );
        const controlIndex = (familyIndex + CONTROL_OFFSET) % renderers.length;
        const controlSource = renderers[controlIndex]?.(
          mutation.sourceSuffix,
          String(mutation.literal + mutationIndex + 1),
        );
        if (candidate === undefined || cloneSource === undefined || controlSource === undefined) {
          throw new Error('AST corpus renderer matrix is incomplete.');
        }
        return [
          {
            id: `${language}-${family}-${mutation.id}-clone`,
            language,
            class: 'clone-mutation' as const,
            family,
            mutation: mutation.id,
            candidate: decorate(candidate, language, mutation.id),
            source: cloneSource,
          },
          {
            id: `${language}-${family}-${mutation.id}-control`,
            language,
            class: 'independent-control' as const,
            family,
            mutation: mutation.id,
            candidate,
            source: controlSource,
          },
        ];
      }),
    );
  });
}

export function digestMultilanguageAstCorpus(pairs: readonly AstEvaluationPair[]): string {
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

function decorate(source: string, language: AstEvaluationLanguage, mutation: string): string {
  if (mutation !== 'comment') return source;
  return language === 'python' ? `# independent synthetic example\n${source}` : `// independent synthetic example\n${source}`;
}

const pythonRenderers: readonly Renderer[] = [
  (s, n) => `def positive_sum_${s}(values_${s}):\n    total_${s} = ${n}\n    for item_${s} in values_${s}:\n        if item_${s} > 0:\n            total_${s} += item_${s}\n    return total_${s}\n`,
  (s, n) => `def first_match_${s}(values_${s}, target_${s}):\n    for index_${s}, item_${s} in enumerate(values_${s}):\n        if item_${s} == target_${s}:\n            return index_${s}\n    return -${n}\n`,
  (s, n) => `def frequency_${s}(values_${s}):\n    counts_${s} = {}\n    for item_${s} in values_${s}:\n        counts_${s}[item_${s}] = counts_${s}.get(item_${s}, ${n}) + 1\n    return counts_${s}\n`,
  (s, n) => `def retry_${s}(operation_${s}):\n    attempt_${s} = 0\n    while attempt_${s} < ${n}:\n        try:\n            return operation_${s}()\n        except RuntimeError:\n            attempt_${s} += 1\n    raise RuntimeError("exhausted")\n`,
  (s, n) => `def deduplicate_${s}(values_${s}):\n    seen_${s} = set()\n    result_${s} = []\n    for item_${s} in values_${s}:\n        if item_${s} not in seen_${s}:\n            seen_${s}.add(item_${s})\n            result_${s}.append(item_${s})\n    return result_${s}[${n}:]\n`,
  (s, n) => `def partition_${s}(values_${s}, pivot_${s}):\n    lower_${s} = []\n    upper_${s} = []\n    for item_${s} in values_${s}:\n        if item_${s} < pivot_${s}:\n            lower_${s}.append(item_${s})\n        else:\n            upper_${s}.append(item_${s})\n    return lower_${s}, upper_${s}[${n}:]\n`,
  (s, n) => `def rolling_max_${s}(values_${s}, width_${s}):\n    result_${s} = []\n    for index_${s} in range(width_${s} - 1, len(values_${s})):\n        start_${s} = index_${s} - width_${s} + 1\n        result_${s}.append(max(values_${s}[start_${s}:index_${s} + ${n}]))\n    return result_${s}\n`,
  (s, n) => `def binary_search_${s}(values_${s}, target_${s}):\n    low_${s}, high_${s} = 0, len(values_${s}) - 1\n    while low_${s} <= high_${s}:\n        middle_${s} = (low_${s} + high_${s}) // ${n}\n        if values_${s}[middle_${s}] == target_${s}:\n            return middle_${s}\n        if values_${s}[middle_${s}] < target_${s}:\n            low_${s} = middle_${s} + 1\n        else:\n            high_${s} = middle_${s} - 1\n    return -1\n`,
  (s, n) => `def parse_pairs_${s}(lines_${s}):\n    result_${s} = {}\n    for line_${s} in lines_${s}:\n        key_${s}, value_${s} = line_${s}.split("=", 1)\n        result_${s}[key_${s}.strip()] = value_${s}.strip()\n    result_${s}["size"] = str(${n})\n    return result_${s}\n`,
  (s, n) => `def flatten_${s}(groups_${s}):\n    result_${s} = []\n    for group_${s} in groups_${s}:\n        for item_${s} in group_${s}:\n            result_${s}.append(item_${s} + ${n})\n    return result_${s}\n`,
];

const goRenderers: readonly Renderer[] = [
  (s, n) => `func positiveSum${s}(values []int) int {\n total := ${n}\n for _, item := range values { if item > 0 { total += item } }\n return total\n}\n`,
  (s, n) => `func firstMatch${s}(values []int, target int) int {\n for index, item := range values { if item == target { return index } }\n return -${n}\n}\n`,
  (s, n) => `func frequency${s}(values []string) map[string]int {\n counts := map[string]int{}\n for _, item := range values { counts[item] = counts[item] + ${n} }\n return counts\n}\n`,
  (s, n) => `func retry${s}(operation func() error) error {\n var last error\n for attempt := 0; attempt < ${n}; attempt++ { if err := operation(); err == nil { return nil } else { last = err } }\n return last\n}\n`,
  (s, n) => `func deduplicate${s}(values []int) []int {\n seen := map[int]bool{}\n result := []int{}\n for _, item := range values { if !seen[item] { seen[item] = true; result = append(result, item) } }\n return result[${n}:]\n}\n`,
  (s, n) => `func partition${s}(values []int, pivot int) ([]int, []int) {\n lower, upper := []int{}, []int{}\n for _, item := range values { if item < pivot { lower = append(lower, item) } else { upper = append(upper, item) } }\n return lower, upper[${n}:]\n}\n`,
  (s, n) => `func rollingMax${s}(values []int, width int) []int {\n result := []int{}\n for index := width - 1; index < len(values); index++ { best := values[index]; for offset := 1; offset < width; offset++ { if values[index-offset] > best { best = values[index-offset] } }; result = append(result, best+${n}) }\n return result\n}\n`,
  (s, n) => `func binarySearch${s}(values []int, target int) int {\n low, high := 0, len(values)-1\n for low <= high { middle := (low + high) / ${n}; if values[middle] == target { return middle }; if values[middle] < target { low = middle + 1 } else { high = middle - 1 } }\n return -1\n}\n`,
  (s, n) => `func parsePairs${s}(lines []string) map[string]string {\n result := map[string]string{}\n for _, line := range lines { parts := strings.SplitN(line, "=", 2); if len(parts) == 2 { result[strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1]) } }\n result["size"] = strconv.Itoa(${n}); return result\n}\n`,
  (s, n) => `func flatten${s}(groups [][]int) []int {\n result := []int{}\n for _, group := range groups { for _, item := range group { result = append(result, item+${n}) } }\n return result\n}\n`,
];

const javaRenderers: readonly Renderer[] = [
  (s, n) => `static int positiveSum${s}(int[] values) { int total = ${n}; for (int item : values) { if (item > 0) { total += item; } } return total; }`,
  (s, n) => `static int firstMatch${s}(int[] values, int target) { for (int index = 0; index < values.length; index++) { if (values[index] == target) { return index; } } return -${n}; }`,
  (s, n) => `static Map<String,Integer> frequency${s}(List<String> values) { Map<String,Integer> counts = new HashMap<>(); for (String item : values) { counts.put(item, counts.getOrDefault(item, ${n}) + 1); } return counts; }`,
  (s, n) => `static String retry${s}(Callable<String> operation) throws Exception { Exception last = null; for (int attempt = 0; attempt < ${n}; attempt++) { try { return operation.call(); } catch (Exception error) { last = error; } } throw last; }`,
  (s, n) => `static List<Integer> deduplicate${s}(List<Integer> values) { Set<Integer> seen = new HashSet<>(); List<Integer> result = new ArrayList<>(); for (int item : values) { if (seen.add(item)) { result.add(item); } } return result.subList(${n}, result.size()); }`,
  (s, n) => `static List<List<Integer>> partition${s}(List<Integer> values, int pivot) { List<Integer> lower = new ArrayList<>(); List<Integer> upper = new ArrayList<>(); for (int item : values) { if (item < pivot) { lower.add(item); } else { upper.add(item); } } return List.of(lower, upper.subList(${n}, upper.size())); }`,
  (s, n) => `static List<Integer> rollingMax${s}(List<Integer> values, int width) { List<Integer> result = new ArrayList<>(); for (int index = width - 1; index < values.size(); index++) { int best = values.get(index); for (int offset = 1; offset < width; offset++) { best = Math.max(best, values.get(index-offset)); } result.add(best + ${n}); } return result; }`,
  (s, n) => `static int binarySearch${s}(int[] values, int target) { int low = 0, high = values.length - 1; while (low <= high) { int middle = (low + high) / ${n}; if (values[middle] == target) return middle; if (values[middle] < target) low = middle + 1; else high = middle - 1; } return -1; }`,
  (s, n) => `static Map<String,String> parsePairs${s}(List<String> lines) { Map<String,String> result = new HashMap<>(); for (String line : lines) { String[] parts = line.split("=", 2); if (parts.length == 2) result.put(parts[0].trim(), parts[1].trim()); } result.put("size", Integer.toString(${n})); return result; }`,
  (s, n) => `static List<Integer> flatten${s}(List<List<Integer>> groups) { List<Integer> result = new ArrayList<>(); for (List<Integer> group : groups) { for (int item : group) { result.add(item + ${n}); } } return result; }`,
];

const rustRenderers: readonly Renderer[] = [
  (s, n) => `fn positive_sum_${s}(values: &[i32]) -> i32 { let mut total = ${n}; for item in values { if *item > 0 { total += *item; } } total }`,
  (s, n) => `fn first_match_${s}(values: &[i32], target: i32) -> isize { for (index, item) in values.iter().enumerate() { if *item == target { return index as isize; } } -${n} }`,
  (s, n) => `fn frequency_${s}(values: &[String]) -> HashMap<String, i32> { let mut counts = HashMap::new(); for item in values { *counts.entry(item.clone()).or_insert(${n}) += 1; } counts }`,
  (s, n) => `fn retry_${s}<F>(mut operation: F) -> Result<String, String> where F: FnMut() -> Result<String, String> { let mut last = String::new(); for _attempt in 0..${n} { match operation() { Ok(value) => return Ok(value), Err(error) => last = error } } Err(last) }`,
  (s, n) => `fn deduplicate_${s}(values: &[i32]) -> Vec<i32> { let mut seen = HashSet::new(); let mut result = Vec::new(); for item in values { if seen.insert(*item) { result.push(*item); } } result.into_iter().skip(${n}).collect() }`,
  (s, n) => `fn partition_${s}(values: &[i32], pivot: i32) -> (Vec<i32>, Vec<i32>) { let mut lower = Vec::new(); let mut upper = Vec::new(); for item in values { if *item < pivot { lower.push(*item); } else { upper.push(*item); } } (lower, upper.into_iter().skip(${n}).collect()) }`,
  (s, n) => `fn rolling_max_${s}(values: &[i32], width: usize) -> Vec<i32> { let mut result = Vec::new(); for index in width-1..values.len() { let mut best = values[index]; for offset in 1..width { best = best.max(values[index-offset]); } result.push(best + ${n}); } result }`,
  (s, n) => `fn binary_search_${s}(values: &[i32], target: i32) -> Option<usize> { let mut low = 0; let mut high = values.len(); while low < high { let middle = (low + high) / ${n}; if values[middle] == target { return Some(middle); } if values[middle] < target { low = middle + 1; } else { high = middle; } } None }`,
  (s, n) => `fn parse_pairs_${s}(lines: &[String]) -> HashMap<String, String> { let mut result = HashMap::new(); for line in lines { if let Some((key, value)) = line.split_once('=') { result.insert(key.trim().into(), value.trim().into()); } } result.insert("size".into(), ${n}.to_string()); result }`,
  (s, n) => `fn flatten_${s}(groups: &[Vec<i32>]) -> Vec<i32> { let mut result = Vec::new(); for group in groups { for item in group { result.push(*item + ${n}); } } result }`,
];

const RENDERERS: Readonly<Record<AstEvaluationLanguage, readonly Renderer[]>> = {
  python: pythonRenderers,
  go: goRenderers,
  java: javaRenderers,
  rust: rustRenderers,
};
