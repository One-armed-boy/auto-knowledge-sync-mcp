# Privacy evaluation

## Version constraint regression

`corpus/version-constraints.v1.json`은 exact, comparator, major/minor wildcard, 실제 비호환,
해석 불가 영어·한국어 산문과 `+` 축약을 16개 합성 케이스로 고정한다. 다음 명령은 admission parser와
검색 matcher가 같은 문법을 사용하는지, 해석 실패가 `false`가 아닌 `null`인지 검사한다.

```bash
npm run eval:version-constraints
```

실패한 case ID만 출력하며 입력 constraint를 원격으로 보내거나 사용자 데이터를 수집하지 않는다.

## Inline maintenance performance

`npm run eval:inline-maintenance` runs the same bounded frontmatter-only maintenance scan used by
the service against 10,000 synthetic entries. It reports p50/p95/max latency and whether the scan
completed before the 200ms budget. The checked-in arm64 baseline is
`results/inline-maintenance.frontmatter.arm64.2026-08-21.json` (p95 110.96ms, all 50 scans complete).
The benchmark intentionally excludes GitHub snapshot/HEAD latency, privacy rescanning, and derived
SQLite index refresh; those are separate remote-inclusive or search benchmarks.

`corpus/privacy.v1.json` is the immutable 57-case base corpus. `corpus/privacy-extension.v2.json`
pins its exact ID and SHA-256 and adds 45 synthetic contextual multilingual and multi-language code
cases without duplicating the base. Neither file contains production or user-derived material.
`corpus/privacy-policy-extension.v3.json` pins the exact aggregate v2 digest and adds 8 cloud
identifier cases plus 6 general-name controls without modifying either immutable predecessor.
`results/privacy-baseline.v3.json` is the deterministic result produced by the built-in scanner for
the length-delimited bytes of all three reviewed files.

Run the gate with:

```bash
npm run eval:privacy
```

The full current-sink leakage baseline is independently runnable with:

```bash
npm run eval:leakage
```

It drives candidate and ephemeral source-comparison canaries through real MCP stdio framing,
all approval modes, fail-closed scanner errors, the proposal store, and the GitHub adapter fake.
The versioned report contains only sink status and counts. The SQLite database and its
WAL/SHM/journal sidecars are observed as real artifact sinks; all eleven current sinks must pass.

The command prints only aggregate metrics, case IDs, and detector categories. It never prints a case payload. A threshold failure or any difference from the reviewed baseline exits non-zero. Detector or corpus changes therefore require an explicit baseline review rather than silently changing the measured claim.

This curated suite proves behavior only for its 116 checked-in synthetic cases. Contextual labels
are not general named-entity recognition, and token comparison across four code languages is not an
AST quality claim. The suite is not evidence of recall over unknown enterprise data.

Optional detector spike harnesses are available for reviewed local binaries and Tree-sitter packages:

- `npm run eval:ast-multilang` evaluates Python, Go, Java, and Rust with 50 synthetic clone and 50 independent control cases per language.
- `evaluation/external-datasets.v1.json` records dataset license, immutable revision, source artifact, and snapshot checksums without checking payloads into this repository.
- `npm run eval:span:prepare` derives or verifies the admitted Gretel snapshot under `EXTERNAL_DATASET_ROOT`; `npm run eval:span:external` emits aggregate span metrics without source text.
- `evaluation/local-ner-candidates.v1.json` pins local model revisions, licenses, artifact checksums, and the exact evaluated runtime without checking model or prediction payloads into the repository.
- `evaluation/results/local-ner-span.fastino-gretel.arm64.2026-08-20.json` records only aggregate/local-coordinate metrics, derived-prediction checksum, and runtime cost.

```bash
BETTERLEAKS_BIN=/absolute/path/betterleaks \
GITLEAKS_BIN=/absolute/path/gitleaks \
npm run eval:detector-spike

TREE_SITTER_MODULE_ROOT=/absolute/path/node_modules \
npm run eval:ast-spike
```

The local NER comparison is intentionally a two-stage, external-only evaluation. First run the
pinned Python adapter in an isolated environment; it writes record IDs, labels, coordinates, scores,
and timings but never source text or matched values. Then aggregate it against the identical Gretel
snapshot:

```bash
/absolute/python3.11 src/evaluation/run_gliner2_span_inference.py \
  --snapshot /absolute/external-root/gretel/span-eval-350.v1.jsonl \
  --model /absolute/fastino-gliner2-model \
  --output /absolute/predictions.v1.json \
  --model-revision c153999da5f4c509df4322b0c6a1baf3d2c284d7

EXTERNAL_DATASET_ROOT=/absolute/external-root \
LOCAL_NER_PREDICTIONS=/absolute/predictions.v1.json \
npm run eval:span:local-ner
```

Neither command downloads a model. The aggregator verifies the dataset checksum, model revision,
record identities, declared labels, and span bounds before reporting. Prediction payloads remain
disposable derived data; GitHub remains the only product SSOT and no NER state is added to the MCP
cache.

They discard candidate output and report only aggregate metrics, safe case IDs, sizes, and timings. External binaries, models, and parser packages are not downloaded by these commands and are never added to the product image automatically. The checked-in spike result records the exact versions and environment used for the reviewed comparison.

The optional detector spike commands remain pinned to the historical v1 corpus until their own
language/model fixtures and reviewed baselines are versioned. They do not inherit v2 claims implicitly.

## GitHub remote-inclusive performance

`npm run eval:github --` measures the actual read-only GitHub REST path with an ephemeral SQLite
cache. It records a cold `search_knowledge` equivalent, repeated warm searches (which still check the
remote HEAD), and `repository_status`. Each operation separately reports end-to-end time, GitHub request
time, and request count. User approval delay and mutations are deliberately excluded.

The command needs an already initialized repository containing at least one admissible knowledge entry.
When `--query` is omitted, it selects the first entry's alias or title only in process and requires that
the query actually returns a result; the query, title, entry content, repository slug, branch name, and
PAT never appear in the report. The report contains only truncated SHA-256 fingerprints and aggregate
metrics. It uses a temporary cache directory and removes it after every run.

```bash
npm run eval:github -- \
  --repository owner/private-knowledge \
  --token-file /absolute/path/to/github_pat \
  --runs 20 \
  --warmup-runs 3
```

For a representative known-match query, add `--query`. The harness issues only `GET` requests, so it
does not create commits, blobs, or temporary files in the knowledge repository. The current SLOs are:
cold search under 10 seconds, warm remote-inclusive search p95 under 3 seconds, and
`repository_status` under 10 seconds. A failed SLO is a measured release-gate failure, not a reason to
relax the threshold silently. Do not check a report from a private repository into this source repository.
