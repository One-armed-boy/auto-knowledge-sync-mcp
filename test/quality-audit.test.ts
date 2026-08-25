import { describe, expect, it } from 'vitest';

import { auditQuality } from '../src/domain/quality-audit.js';
import type { EvidenceCard, KnowledgeEntry } from '../src/domain/types.js';
import {
  validEntry,
  validEvidence,
  validRegressionCase,
} from './fixtures.js';

describe('quality audit', () => {
  it('keeps a verified entry with evidence and retrieval coverage out of the candidate list', () => {
    const entry = validEntry();
    const result = auditQuality(
      {
        head: 'clean-head',
        entries: [entry],
        evidence: [validEvidence()],
        reviews: [],
        regressionCases: [validRegressionCase()],
      },
      {},
    );

    expect(result).toMatchObject({ scannedEntries: 1, candidates: [] });
  });

  it('flags private operational evidence, missing retrieval coverage, and unbounded volatile scope', () => {
    const entry: KnowledgeEntry = {
      ...validEntry({
        status: 'provisional',
        confidence: 'medium',
        volatility: 'high',
        verified_at: null,
        derivation: 'generalized-private-context',
      }),
      markdownBody:
        '실제 운영 환경에서 관찰한 현상을 일반화한 기술 설명이며 독립적인 공개 검증이 아직 필요하다.'.repeat(
          8,
        ),
    };
    const evidence: EvidenceCard = {
      ...validEvidence({
        title: '운영 관찰을 합성 실험으로 기록한 근거',
        supports_claims: ['대량 전송 중 특정 서명 오류가 반복해서 관찰되었다.'],
      }),
      markdownBody: `# 운영 관찰을 합성 실험으로 기록한 근거

## Synthetic setup
실제 공공존 endpoint에서 2026-08-24 실행 결과를 기록했다.

## Observed result
수십만 객체를 운영 환경에 전송하는 동안 분당 수십 건의 오류가 관찰되었다.
`,
    };

    const result = auditQuality(
      { head: 'risky-head', entries: [entry], evidence: [evidence], reviews: [] },
      {},
    );
    const codes = result.candidates[0]?.findings.map((finding) => finding.code);

    expect(codes).toEqual(
      expect.arrayContaining([
        'content:experiment-origin-needs-review',
        'evidence:private-context-without-public-corroboration',
        'retrieval:no-regression-case',
        'scope:unbounded-version-claim',
        'verification:high-volatility-unverified',
        'verification:provisional-never-reviewed',
      ]),
    );
  });

  it('detects a human-readable evidence language mismatch and respects scope and budget', () => {
    const koreanEntry: KnowledgeEntry = {
      ...validEntry({ title: '낙관적 동시성 제어와 조건부 저장소 쓰기' }),
      markdownBody:
        '낙관적 동시성 제어는 읽은 버전을 쓰기 조건으로 전달하여 조용한 갱신 손실을 충돌로 바꾼다.'.repeat(
          8,
        ),
    };
    const result = auditQuality(
      {
        head: 'language-head',
        entries: [koreanEntry],
        evidence: [validEvidence()],
        reviews: [],
        regressionCases: [validRegressionCase()],
      },
      { checks: ['language-consistency'] },
    );
    expect(result.candidates[0]?.findings).toMatchObject([
      { code: 'language:evidence-mismatch', artifactIds: [validEvidence().frontmatter.id] },
    ]);

    expect(
      auditQuality(
        { head: 'budget-head', entries: [koreanEntry], evidence: [validEvidence()], reviews: [] },
        {
          scope: { entryIds: [koreanEntry.frontmatter.id], knowledgeTypes: ['mechanism'] },
          shouldStop: () => true,
        },
      ),
    ).toMatchObject({ scannedEntries: 0, budgetExhausted: true, candidates: [] });
  });
});
