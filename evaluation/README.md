# Privacy evaluation

`corpus/privacy.v1.json` is a synthetic, versioned release corpus. It contains no production or user-derived material. `results/privacy-baseline.v1.json` is the deterministic result produced by the built-in scanner for the exact corpus bytes identified by `corpus_sha256`.

Run the gate with:

```bash
npm run eval:privacy
```

The command prints only aggregate metrics, case IDs, and detector categories. It never prints a case payload. A threshold failure or any difference from the reviewed baseline exits non-zero. Detector or corpus changes therefore require an explicit baseline review rather than silently changing the measured claim.

This curated corpus proves behavior only for its checked-in synthetic cases. It is not evidence of recall over unknown enterprise data and must not be described as such.

Optional detector spike harnesses are available for reviewed local binaries and Tree-sitter packages:

```bash
BETTERLEAKS_BIN=/absolute/path/betterleaks \
GITLEAKS_BIN=/absolute/path/gitleaks \
npm run eval:detector-spike

TREE_SITTER_MODULE_ROOT=/absolute/path/node_modules \
npm run eval:ast-spike
```

They discard candidate output and report only aggregate metrics, safe case IDs, sizes, and timings. External binaries, models, and parser packages are not downloaded by these commands and are never added to the product image automatically. The checked-in spike result records the exact versions and environment used for the reviewed comparison.
