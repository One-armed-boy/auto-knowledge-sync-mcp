# Privacy evaluation

`corpus/privacy.v1.json` is the immutable 57-case base corpus. `corpus/privacy-extension.v2.json`
pins its exact ID and SHA-256 and adds 45 synthetic contextual multilingual and multi-language code
cases without duplicating the base. Neither file contains production or user-derived material.
`results/privacy-baseline.v2.json` is the deterministic result produced by the built-in scanner for
the length-delimited bytes of both reviewed files.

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
The versioned report contains only sink status and counts. Local artifact cache and temp writers
are explicitly not applicable until those writers exist; they are not counted as passing sinks.

The command prints only aggregate metrics, case IDs, and detector categories. It never prints a case payload. A threshold failure or any difference from the reviewed baseline exits non-zero. Detector or corpus changes therefore require an explicit baseline review rather than silently changing the measured claim.

This curated suite proves behavior only for its 102 checked-in synthetic cases. Contextual labels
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
