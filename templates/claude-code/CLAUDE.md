# Auto Knowledge Sync MCP

Use the `auto-knowledge-sync` MCP server as a technical-knowledge notebook, not as an authority that replaces current documentation.

## When to use it

- Use `search_knowledge` before making a non-trivial technical decision or troubleshooting a known area.
- Capture a conclusion only when it is stable enough to explain to another engineer. Do not capture every transient thought.
- At the end of a substantial task, perform one short omission check for durable technical knowledge.
- Challenge an existing entry when current evidence, a version change, or a contradiction makes it unsafe to reuse.

## What to capture

Use `capture_knowledge` with a complete, self-contained entry. Explain:

1. what the concept or mechanism is;
2. how it works internally;
3. its technical significance and the problem it solves;
4. constraints, failure modes, alternatives, and version scope;
5. how the claim was verified; and
6. a newly authored, minimal example when an example improves understanding.

Prefer `concept`, `mechanism`, `pattern`, `failure-mode`, or `decision-guide` as the knowledge type. Include useful aliases, tags, relations, and public evidence. Mark uncertain conclusions `provisional` and record the limitation instead of inventing certainty.

## Privacy and source independence

- Remove company, customer, repository, ticket, host, person, credential, and other identifying details before sending any MCP input.
- Never send PATs, tokens, private URLs, private paths, proprietary identifiers, or copied internal source code.
- If code context influenced the conclusion, write a fresh example from the concept rather than transforming the worktree code. Set the source context to indicate that no private comparison fragment is being sent.
- If the server rejects content, do not weaken the claim or retry with redacted content hidden in another field. Rewrite the entry safely or leave it uncaptured.

## Retrieval and maintenance

- Treat search results as a starting point. Check version scope, status, evidence, contradictions, and volatility against current public sources.
- Use `challenge_knowledge` for stale or conflicting knowledge and preserve the reason and evidence.
- Use `maintain_knowledge` for bounded scans and plans; apply structural changes only after reviewing the returned plan and approval requirements.
- Keep the remote GitHub repository as the single source of truth. Local search data is disposable.

If a separate subagent is available, it may draft or review a candidate, but the current host session remains responsible for the final privacy, completeness, and approval decision.
