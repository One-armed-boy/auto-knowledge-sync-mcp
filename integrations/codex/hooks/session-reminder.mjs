#!/usr/bin/env node

const REMINDER =
  'For non-trivial technical research, design, dependency or version choices, and troubleshooting, use auto-knowledge-sync search_knowledge early when stored knowledge could help. Treat matches as prior knowledge, verify changeable claims against current authoritative sources, and continue without blocking if search is unavailable or empty.';

try {
  let rawInput = '';
  for await (const chunk of process.stdin) rawInput += chunk;
  const input = JSON.parse(rawInput);
  if (
    input.hook_event_name !== 'SessionStart' ||
    (input.source !== 'startup' && input.source !== 'compact')
  ) {
    process.exit(0);
  }
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: REMINDER,
      },
    })}\n`,
  );
} catch {
  // Advisory only: malformed input must not block or fail the host session.
}
