export const SERVER_INSTRUCTIONS = [
  'For non-trivial technical research, architecture or design decisions, dependency or version choices, and troubleshooting, call search_knowledge early before relying only on external search.',
  'The search is read-only; continue the primary task if it is unavailable or returns no match.',
  'Treat matches as non-authoritative prior knowledge: inspect status, version scope, evidence, contradictions, and volatility, then verify changeable claims against current authoritative public sources.',
  'When a result looks weak, contradictory, stale, oddly scoped, linguistically inconsistent, or operationally over-specific, call audit_knowledge in inspect mode before relying on it; use challenge_knowledge for any correction and never invent missing evidence.',
  'When a durable and portable conclusion becomes stable, call prepare_capture early and use capture_knowledge only for a complete, privacy-safe entry.',
  'For capture, infer the language of the latest substantive user message and write every human-readable title, claim, attestation, and prose section in that language unless the user explicitly requests another; keep emitted canonical headings and machine values unchanged.',
  'Do not send conversation transcripts for language detection; language selection happens in the host and only the completed knowledge payload is submitted.',
  'Never send internal identifiers, private URLs or paths, credentials, copied proprietary code, or incomplete candidate notes.',
  'Periodically call audit_knowledge in scan mode during knowledge-base maintenance; deterministic findings are triage signals, not factual verdicts.',
].join(' ');
