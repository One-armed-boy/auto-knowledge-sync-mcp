# Auto Knowledge Sync MCP

Use the `auto-knowledge-sync` MCP server as a technical-knowledge notebook, not as an authority that replaces current documentation.

## When to use it

- Use `search_knowledge` before making a non-trivial technical decision or troubleshooting a known area.
- Capture a conclusion only when it is stable enough to explain to another engineer. Do not capture every transient thought.
- As soon as a durable conclusion is identified, call `prepare_capture` so IDs, required sections, evidence cards, and portability review are available before the session budget is low.
- At the end of a substantial task, perform one short omission check for durable technical knowledge.
- Challenge an existing entry when current evidence, a version change, or a contradiction makes it unsafe to reuse.

## What to capture

Fill the skeleton from `prepare_capture`, replace every `{{...}}` marker, then use `capture_knowledge` with a complete, self-contained entry. Explain:

1. what the concept or mechanism is;
2. how it works internally;
3. its technical significance and the problem it solves;
4. constraints, failure modes, alternatives, and version scope;
5. how the claim was verified; and
6. a newly authored, minimal example when an example improves understanding.

Prefer `concept`, `mechanism`, `pattern`, `failure-mode`, or `decision-guide` as the knowledge type. Include useful aliases, tags, relations, and public evidence. `provisional` still requires all sections and evidence; it records verification uncertainty rather than an unfinished draft.

## Privacy and source independence

- Remove company, customer, repository, ticket, host, person, credential, and other identifying details before sending any MCP input.
- Never send PATs, tokens, private URLs, private paths, proprietary identifiers, or copied internal source code.
- Complete `portability_attestation` explicitly. Use `generalized-private-context` exactly when private context materially influenced the final claim; otherwise choose the public, synthetic, or mixed evidence basis. Explain why the claim remains true outside the source environment.
- If source code was present and the candidate contains code, write a fresh example from the concept and set `contained_source_code: true`. Provide only the minimal ephemeral comparison fragments required for the independence check. If safe comparison material cannot be supplied, use a conceptual example or do not capture the entry.
- If the server rejects content, do not weaken the claim or retry with redacted content hidden in another field. Rewrite the entry safely or leave it uncaptured.

## Retrieval and maintenance

- Treat search results as a starting point. Check version scope, status, evidence, contradictions, and volatility against current public sources.
- Use `challenge_knowledge` for stale or conflicting knowledge and preserve the reason and evidence.
- Use `maintain_knowledge` for bounded scans and plans; apply structural changes only after reviewing the returned plan and approval requirements.
- Keep the remote GitHub repository as the single source of truth. Local search data is disposable.

If a separate subagent is available, it may fill or review the prepared skeleton while primary work continues, but the current host session remains responsible for the final privacy, completeness, portability, and approval decision.
