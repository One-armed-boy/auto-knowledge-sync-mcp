export const SERVER_INSTRUCTIONS = [
  'For non-trivial technical research, architecture or design decisions, dependency or version choices, and troubleshooting, call search_knowledge early before relying only on external search.',
  'The search is read-only; continue the primary task if it is unavailable or returns no match.',
  'Treat matches as non-authoritative prior knowledge: inspect status, version scope, evidence, contradictions, and volatility, then verify changeable claims against current authoritative public sources.',
  'When a durable and portable conclusion becomes stable, call prepare_capture early and use capture_knowledge only for a complete, privacy-safe entry.',
  'Never send internal identifiers, private URLs or paths, credentials, copied proprietary code, or incomplete candidate notes.',
].join(' ');
