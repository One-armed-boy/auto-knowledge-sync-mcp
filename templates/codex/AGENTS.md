# Auto Knowledge Sync MCP

Use the `auto-knowledge-sync` MCP server as a technical-knowledge notebook, not as an authority that replaces current documentation.

## Read lane

- Call `search_knowledge` once near the start of non-trivial technical research, architecture or design decisions, dependency or version choices, and troubleshooting.
- Generalize the query and omit organization-specific or identifying details.
- Use `get_knowledge` when a relevant match needs its full body or evidence.
- Treat every match as prior knowledge. Check status, version scope, evidence, contradictions, and volatility, then verify changeable claims against current authoritative public sources.
- Continue the primary task when the server is unavailable or no compatible match exists. Do not search for trivial edits or purely stylistic work.

Typical positive triggers include comparing technical alternatives, diagnosing a recurring failure mode, and choosing a version-dependent implementation pattern.

## Write lane

Keep capture separate from retrieval. Do not use the repository as a draft inbox.

- Capture only a conclusion that is stable, portable, complete, and useful to another engineer.
- Call `prepare_capture` as soon as such a conclusion is identified so the canonical skeleton is available before the session budget is low.
- Infer the language of the latest substantive user message and use it for all human-readable titles, claims, attestations, and prose unless the user explicitly requests another language. Keep canonical headings and machine values unchanged.
- Do not send the conversation transcript to the MCP server for language detection; submit only the completed knowledge payload.
- Fill every section and evidence card, explain portability, and add only a newly authored fresh example when it improves understanding.
- Never send credentials, private URLs or paths, proprietary identifiers, internal topology, copied internal source code, or incomplete candidate notes.
- Submit with `capture_knowledge`, inspect all gate results, and use `apply_proposal` only under the configured approval flow.
- `provisional` records verification uncertainty; it is not an unfinished draft.

If a separate subagent is available, it may fill or review the prepared skeleton while primary work continues, but the current session remains responsible for privacy, completeness, portability, and approval.

## Challenge and maintenance

- Call `challenge_knowledge` when current evidence, a version change, or a contradiction makes an entry unsafe to reuse.
- Use `audit_knowledge` to triage weak evidence, suspicious scope, language damage, and operational specificity; inspect and externally verify a candidate before challenging it.
- Use `maintain_knowledge` for bounded scans, repair plans, and reviewed structural proposals.
- Keep the remote GitHub repository as the single source of truth. Local indexes and hook markers are disposable.
- At the end of a substantial task, perform one short omission check for stable reusable conclusions without delaying the primary task.
