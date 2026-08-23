import { describe, expect, it } from 'vitest';

import { createCaptureTemplate } from '../src/application/capture-template.js';
import {
  captureKnowledgeInputSchema,
  prepareCaptureInputSchema,
} from '../src/mcp/schemas.js';
import {
  mcpEntry,
  mcpEvidence,
  mcpPortabilityAttestation,
} from './fixtures.js';

describe('capture preparation contract', () => {
  it('returns a complete non-persistent mixed-evidence skeleton in one call', () => {
    const result = createCaptureTemplate(
      {
        title: 'Portable transaction retry boundaries',
        knowledgeType: 'decision-guide',
        verificationBasis: 'mixed-public-and-synthetic',
        privateContextInfluenced: true,
        containedSourceCode: false,
        exampleKind: 'conceptual',
      },
      new Date('2026-08-22T10:00:00.000Z'),
    );
    const payload = result.capture_payload as {
      readonly entry: {
        readonly frontmatter: {
          readonly derivation: string;
          readonly evidence_ids: readonly string[];
          readonly version_scope: readonly { readonly system: string; readonly constraint: string }[];
        };
        readonly markdown_body: string;
      };
      readonly evidence: readonly unknown[];
      readonly portability_attestation: { readonly private_context_influenced: boolean };
    };

    expect(result).toMatchObject({
      status: 'template_ready',
      template_contract_version: 2,
      persisted: false,
      canonical: false,
      next_tool: 'capture_knowledge',
    });
    expect(payload.entry.frontmatter.derivation).toBe('generalized-private-context');
    expect(payload.entry.frontmatter.evidence_ids).toHaveLength(2);
    expect(payload.entry.frontmatter.version_scope).toEqual([
      { system: '{{system-or-standard}}', constraint: '>=1.0' },
    ]);
    expect(result.instructions).toEqual(
      expect.arrayContaining([expect.stringContaining('machine-readable version constraints')]),
    );
    expect(payload.evidence).toHaveLength(2);
    expect(payload.portability_attestation.private_context_influenced).toBe(true);
    expect(payload.entry.markdown_body.match(/^## /gmu)).toHaveLength(13);
    expect(payload.entry.markdown_body).toContain('{{');
  });

  it('makes capture self-describing while refusing unresolved template markers', () => {
    const preparation = prepareCaptureInputSchema.safeParse({
      title: 'Portable transaction retry boundaries',
      verification_basis: 'public-source',
      private_context_influenced: false,
    });
    expect(preparation.success).toBe(true);

    const validPayload = {
      idempotency_key: 'capture-template-schema-test',
      entry: mcpEntry(),
      evidence: [mcpEvidence()],
      portability_attestation: mcpPortabilityAttestation(),
      source_context: {
        contained_source_code: false,
        private_comparison_fragments: [],
      },
    };
    expect(captureKnowledgeInputSchema.safeParse(validPayload).success).toBe(true);
    expect(
      captureKnowledgeInputSchema.safeParse({
        ...validPayload,
        entry: {
          ...mcpEntry(),
          frontmatter: {
            ...mcpEntry().frontmatter,
            version_scope: [{ system: 'MySQL', constraint: '8.0 and later' }],
          },
        },
      }).success,
    ).toBe(false);
    expect(
      captureKnowledgeInputSchema.safeParse({
        ...validPayload,
        portability_attestation: {
          ...mcpPortabilityAttestation(),
          justification:
            '{{Explain why this claim remains true outside the original environment.}}',
        },
      }).success,
    ).toBe(false);
    expect(
      captureKnowledgeInputSchema.safeParse({
        ...validPayload,
        portability_attestation: {
          ...mcpPortabilityAttestation(),
          private_context_influenced: true,
        },
      }).success,
    ).toBe(false);
  });
});
