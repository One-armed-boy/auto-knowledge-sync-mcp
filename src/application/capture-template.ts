import { createUuidV7 } from '../domain/uuid-v7.js';
import type { KnowledgeType } from '../domain/types.js';

export type VerificationBasis =
  | 'public-source'
  | 'synthetic-reproduction'
  | 'mixed-public-and-synthetic';

export interface PrepareCaptureInput {
  readonly title: string;
  readonly knowledgeType: KnowledgeType;
  readonly verificationBasis: VerificationBasis;
  readonly privateContextInfluenced: boolean;
  readonly containedSourceCode: boolean;
  readonly exampleKind: 'runnable-code' | 'illustrative-code' | 'conceptual';
  readonly contentLanguage?: string;
}

export function createCaptureTemplate(
  input: PrepareCaptureInput,
  now = new Date(),
): Record<string, unknown> {
  const entryId = createUuidV7(now);
  const publicEvidenceId = createUuidV7(now);
  const experimentEvidenceId = createUuidV7(now);
  const evidence = evidenceTemplates(input, now, publicEvidenceId, experimentEvidenceId);
  const evidenceIds = evidence.map(
    (card) => (card.frontmatter as { readonly id: string }).id,
  );
  const derivation = input.privateContextInfluenced
    ? 'generalized-private-context'
    : input.verificationBasis;
  const timestamp = now.toISOString();
  const contentLanguage = input.contentLanguage ?? 'auto';

  return {
    status: 'template_ready',
    template_contract_version: 3,
    persisted: false,
    canonical: false,
    next_tool: 'capture_knowledge',
    authoring_language: {
      mode: contentLanguage === 'auto' ? 'current-conversation' : 'explicit',
      value: contentLanguage,
      canonical_structure: 'english-machine-headings',
    },
    instructions: [
      languageInstruction(contentLanguage),
      'Keep the emitted canonical headings, enum values, IDs, version constraints, and code identifiers unchanged; they are language-neutral machine structure.',
      'Do not send the conversation transcript to the MCP server. Infer the writing language in the host and submit only the completed knowledge payload.',
      'Replace every {{...}} marker with complete, non-sensitive content before capture_knowledge.',
      'Keep all thirteen level-two sections in the emitted order and give each substantive content.',
      'Use public evidence or an independently authored synthetic reproduction; never attach private source material.',
      'If the work context contained source code and the candidate contains code, provide ephemeral private comparison fragments only in the final call.',
      'A provisional entry must still be complete; provisional describes verification confidence, not a draft.',
      'Use only machine-readable version constraints such as all versions, >=8.0, 8.4.0, 8.x, or 8.4.x; remove the example scope only when the claim is genuinely version-independent.',
    ],
    capture_payload: {
      idempotency_key: `capture-${entryId}`,
      entry: {
        frontmatter: {
          schema_version: 2,
          id: entryId,
          title: input.title,
          aliases: [],
          knowledge_type: input.knowledgeType,
          status: 'provisional',
          confidence: 'medium',
          volatility: 'medium',
          created_at: timestamp,
          updated_at: timestamp,
          verified_at: null,
          version_scope: [{ system: '{{system-or-standard}}', constraint: '>=1.0' }],
          derivation,
          tags: [],
          relations: [],
          evidence_ids: evidenceIds,
          supersedes: [],
          superseded_by: [],
        },
        markdown_body: knowledgeBody(input, evidenceIds),
      },
      evidence,
      regression_cases: [],
      source_context: {
        contained_source_code: input.containedSourceCode,
        private_comparison_fragments: [],
      },
      portability_attestation: {
        private_context_influenced: input.privateContextInfluenced,
        independent_of_source_context: true,
        organization_specific_facts_removed: true,
        justification:
          '{{Explain in at least forty characters why the final claims remain true outside the source environment.}}',
      },
      expected_head: null,
    },
  };
}

function languageInstruction(contentLanguage: string): string {
  return contentLanguage === 'auto'
    ? 'Write every human-readable title, claim, attestation, and prose section in the language of the latest substantive user message, unless the user explicitly requested another language.'
    : `Write every human-readable title, claim, attestation, and prose section in ${contentLanguage}, unless the user explicitly requested another language for this entry.`;
}

function knowledgeBody(input: PrepareCaptureInput, evidenceIds: readonly string[]): string {
  const example = exampleTemplate(input.exampleKind);
  return `# ${input.title}

## Summary
{{Write three to six sentences that let a reader understand the complete idea without the original session.}}

## Problem
{{Describe the general technical problem without project, customer, infrastructure, or business identifiers.}}

## Definition
{{Define the concept or mechanism precisely and establish its scope.}}

## How it works
{{Explain inputs, state, transitions, outputs, and relevant internal behavior.}}

## Technical significance
{{Explain why the mechanism matters and which failure or cost it prevents.}}

## When to use it
{{Give general conditions under which this knowledge applies.}}

## When not to use it
{{Give boundaries, incompatible conditions, and cases where another approach is safer.}}

## Trade-offs and alternatives
{{Compare costs, limitations, and credible alternatives.}}

${example}

## Failure modes and misconceptions
{{List likely failure modes and correct common misunderstandings.}}

## Verification and evidence
${evidenceIds.map((id) => `Evidence ${id}: {{State the exact claim this evidence supports.}}`).join('\n')}

## Related knowledge
{{Name relevant concepts or explain why there are no repository relations yet.}}

## Revision notes
{{Record that this is the initial independently written revision and summarize its verification limits.}}
`;
}

function exampleTemplate(kind: PrepareCaptureInput['exampleKind']): string {
  const example =
    kind === 'conceptual'
      ? '{{Describe a new conceptual example that is independent of the source project and contains no code.}}'
      : `\`\`\`text
{{WRITE_A_NEW_SYNTHETIC_EXAMPLE_FROM_SCRATCH}}
\`\`\``;
  const verification =
    kind === 'runnable-code'
      ? 'Run: {{Give a complete command for the newly authored example.}}\nPass condition: {{Give an observable result.}}'
      : kind === 'illustrative-code'
        ? 'Non-runnable reason: {{Explain precisely why the illustration is not executable.}}\nPass condition: {{Give a reviewable correctness condition.}}'
        : 'Procedure: {{Give independent verification steps.}}\nPass condition: {{Give an observable result.}}';
  return `## Independent example
Origin: independently-authored-synthetic
Example kind: ${kind}

### Synthetic scenario
{{Create a fresh scenario with synthetic names, values, and topology.}}

### Example
${example}

### Expected result
{{Explain the expected outcome and why it follows from the mechanism.}}

### How to verify
${verification}`;
}

function evidenceTemplates(
  input: PrepareCaptureInput,
  now: Date,
  publicEvidenceId: string,
  experimentEvidenceId: string,
): readonly Record<string, unknown>[] {
  const timestamp = now.toISOString();
  const templates: Record<string, unknown>[] = [];
  if (input.verificationBasis !== 'synthetic-reproduction') {
    const title = `${input.title} [public-source]`;
    templates.push({
      frontmatter: {
        schema_version: 1,
        id: publicEvidenceId,
        title,
        evidence_type: 'public-source',
        created_at: timestamp,
        updated_at: timestamp,
        version_scope: [{ system: '{{system-or-standard}}', constraint: '>=1.0' }],
        supports_claims: ['{{Write one complete claim supported by this public source.}}'],
        canonical_url: 'https://docs.example.com/replace-with-a-public-source',
        publisher: '{{Public publisher}}',
        authors: [],
        published_at: null,
        accessed_at: timestamp,
        source_class: 'official-docs',
      },
      markdown_body: `# ${title}

## Source
{{Identify the public source and why it is authoritative for this claim.}}

## Claims supported
{{Repeat each complete claim from supports_claims exactly.}}

## Scope and limitations
{{State versions, exclusions, and what the source does not establish.}}

## Independent summary
{{Summarize the source independently without copying protected text.}}

## Revision notes
{{Record the initial evidence-card revision.}}
`,
    });
  }
  if (input.verificationBasis !== 'public-source') {
    const title = `${input.title} [reproducible-experiment]`;
    templates.push({
      frontmatter: {
        schema_version: 1,
        id: experimentEvidenceId,
        title,
        evidence_type: 'reproducible-experiment',
        created_at: timestamp,
        updated_at: timestamp,
        version_scope: [{ system: '{{system-or-standard}}', constraint: '>=1.0' }],
        supports_claims: ['{{Write one complete claim supported by this reproduction.}}'],
        environment: [
          { system: '{{synthetic-system}}', constraint: '>=1.0' },
        ],
        result: 'inconclusive',
      },
      markdown_body: `# ${title}

## Problem
{{State the general claim the synthetic experiment evaluates.}}

## Claims supported
{{Repeat each complete claim from supports_claims exactly.}}

## Synthetic setup
{{Describe a fresh setup that cannot reveal the source environment.}}

## Procedure
{{Give complete, reproducible steps using only synthetic inputs.}}

## Expected result
{{Define the expected observation before recording the result.}}

## Observed result
{{Record the actual synthetic observation.}}

## Interpretation
{{Explain how the observation supports or limits the claim.}}

## Limitations
{{State what the reproduction does not prove.}}

## Revision notes
{{Record the initial evidence-card revision.}}
`,
    });
  }
  return templates;
}
