import type {
  EvidenceCard,
  KnowledgeEntry,
  KnowledgeType,
  RepositorySnapshot,
} from './types.js';

export const QUALITY_AUDIT_CHECKS = [
  'evidence-coverage',
  'retrieval-coverage',
  'language-consistency',
  'verification-readiness',
  'content-integrity',
  'scope-specificity',
] as const;

export type QualityAuditCheck = (typeof QUALITY_AUDIT_CHECKS)[number];
export type QualityFindingSeverity = 'high' | 'medium' | 'low';

export interface QualityAuditScope {
  readonly entryIds: readonly string[];
  readonly knowledgeTypes: readonly KnowledgeType[];
}

export interface QualityAuditFinding {
  readonly code: string;
  readonly severity: QualityFindingSeverity;
  readonly summary: string;
  readonly artifactIds: readonly string[];
}

export interface QualityAuditCandidate {
  readonly entryId: string;
  readonly findings: readonly QualityAuditFinding[];
}

export interface QualityAuditResult {
  readonly candidates: readonly QualityAuditCandidate[];
  readonly checksRun: readonly QualityAuditCheck[];
  readonly scannedEntries: number;
  readonly unknownEntryIds: readonly string[];
  readonly budgetExhausted: boolean;
  readonly candidateLimitReached: boolean;
}

export function auditQuality(
  snapshot: RepositorySnapshot,
  options: {
    readonly scope?: QualityAuditScope;
    readonly checks?: readonly QualityAuditCheck[];
    readonly maximumCandidates?: number;
    readonly shouldStop?: () => boolean;
  },
): QualityAuditResult {
  const checksRun = orderedChecks(options.checks);
  const scope = options.scope ?? { entryIds: [], knowledgeTypes: [] };
  const selected = selectEntries(snapshot.entries, scope);
  const knownEntryIds = new Set(snapshot.entries.map((entry) => entry.frontmatter.id));
  const unknownEntryIds = [...new Set(scope.entryIds)]
    .filter((entryId) => !knownEntryIds.has(entryId))
    .sort(compareText);
  const evidenceById = new Map(
    snapshot.evidence.map((card) => [card.frontmatter.id, card] as const),
  );
  const reviewedEntryIds = new Set(
    snapshot.reviews.map((review) => review.frontmatter.target_entry_id),
  );
  const regressionEntryIds = new Set(
    (snapshot.regressionCases ?? []).flatMap((testCase) => testCase.target_entry_ids),
  );
  const limit = options.maximumCandidates ?? 20;
  const candidates: QualityAuditCandidate[] = [];
  let scannedEntries = 0;
  let budgetExhausted = false;
  let candidateLimitReached = false;

  for (const entry of selected) {
    if (options.shouldStop?.() === true) {
      budgetExhausted = true;
      break;
    }
    scannedEntries += 1;
    const evidence = entry.frontmatter.evidence_ids
      .map((evidenceId) => evidenceById.get(evidenceId))
      .filter((card): card is EvidenceCard => card !== undefined);
    const findings = findingsForEntry(
      entry,
      evidence,
      checksRun,
      reviewedEntryIds.has(entry.frontmatter.id),
      regressionEntryIds.has(entry.frontmatter.id),
    );
    if (findings.length === 0) continue;
    if (candidates.length >= limit) {
      candidateLimitReached = true;
      continue;
    }
    candidates.push({ entryId: entry.frontmatter.id, findings });
  }

  return {
    candidates,
    checksRun,
    scannedEntries,
    unknownEntryIds,
    budgetExhausted,
    candidateLimitReached,
  };
}

function findingsForEntry(
  entry: KnowledgeEntry,
  evidence: readonly EvidenceCard[],
  checks: readonly QualityAuditCheck[],
  hasReview: boolean,
  hasRegressionCase: boolean,
): readonly QualityAuditFinding[] {
  const findings: QualityAuditFinding[] = [];

  if (checks.includes('evidence-coverage')) {
    if (
      entry.frontmatter.derivation === 'generalized-private-context' &&
      !evidence.some((card) => card.frontmatter.evidence_type === 'public-source')
    ) {
      findings.push(
        finding(
          'evidence:private-context-without-public-corroboration',
          'high',
          'Private context influenced the claim, but no public-source evidence independently corroborates it.',
          evidence.map((card) => card.frontmatter.id),
        ),
      );
    }
    const inconclusive = evidence
      .filter(
        (card) =>
          card.frontmatter.evidence_type === 'reproducible-experiment' &&
          card.frontmatter.result === 'inconclusive',
      )
      .map((card) => card.frontmatter.id);
    if (inconclusive.length > 0) {
      findings.push(
        finding(
          'evidence:inconclusive-experiment',
          'medium',
          'One or more referenced experiments are inconclusive and need an explicit claim-scope review.',
          inconclusive,
        ),
      );
    }
  }

  if (checks.includes('retrieval-coverage') && !hasRegressionCase) {
    findings.push(
      finding(
        'retrieval:no-regression-case',
        'medium',
        'No retrieval regression case targets this entry, so intended discovery is not protected against indexing changes.',
      ),
    );
  }

  if (checks.includes('language-consistency')) {
    const entryLanguage = dominantScript(
      `${entry.frontmatter.title}\n${entry.markdownBody}`,
    );
    for (const card of evidence) {
      const evidenceLanguage = dominantScript(
        `${card.frontmatter.title}\n${card.frontmatter.supports_claims.join('\n')}`,
      );
      if (
        entryLanguage !== 'unknown' &&
        evidenceLanguage !== 'unknown' &&
        entryLanguage !== evidenceLanguage
      ) {
        findings.push(
          finding(
            'language:evidence-mismatch',
            'medium',
            'The entry and a referenced evidence card use different dominant languages in their human-readable title or claims.',
            [card.frontmatter.id],
          ),
        );
      }
    }
  }

  if (checks.includes('verification-readiness')) {
    if (entry.frontmatter.status === 'provisional' && !hasReview) {
      findings.push(
        finding(
          'verification:provisional-never-reviewed',
          'low',
          'The provisional entry has no challenge review recording confirmation, narrowing, contradiction, or follow-up.',
        ),
      );
    }
    if (entry.frontmatter.volatility === 'high' && entry.frontmatter.verified_at === null) {
      findings.push(
        finding(
          'verification:high-volatility-unverified',
          'high',
          'A high-volatility entry has never been verified and should not be promoted without current authoritative evidence.',
        ),
      );
    }
  }

  if (checks.includes('content-integrity')) {
    const corruptArtifacts = [
      artifactHasEncodingDamage(entry.markdownBody) ? entry.frontmatter.id : undefined,
      ...evidence
        .filter((card) => artifactHasEncodingDamage(card.markdownBody))
        .map((card) => card.frontmatter.id),
    ].filter((artifactId): artifactId is string => artifactId !== undefined);
    if (corruptArtifacts.length > 0) {
      findings.push(
        finding(
          'content:encoding-artifact',
          'high',
          'A canonical artifact contains a Unicode replacement character or a common mojibake marker.',
          corruptArtifacts,
        ),
      );
    }
    const operationalExperiments = evidence
      .filter(
        (card) =>
          card.frontmatter.evidence_type === 'reproducible-experiment' &&
          looksLikeUnsanitizedOperationalObservation(card.markdownBody),
      )
      .map((card) => card.frontmatter.id);
    if (operationalExperiments.length > 0) {
      findings.push(
        finding(
          'content:experiment-origin-needs-review',
          'high',
          'An experiment labelled as synthetic contains signals of a live operational observation; verify provenance, sanitization, and reproducibility.',
          operationalExperiments,
        ),
      );
    }
  }

  if (
    checks.includes('scope-specificity') &&
    entry.frontmatter.volatility !== 'low' &&
    entry.frontmatter.version_scope.some(
      (scope) => scope.constraint.toLocaleLowerCase('en-US') === 'all versions',
    )
  ) {
    findings.push(
      finding(
        'scope:unbounded-version-claim',
        'medium',
        'A changeable entry claims all versions; confirm that its evidence actually supports an unbounded compatibility scope.',
      ),
    );
  }

  return findings.sort(compareFindings);
}

function finding(
  code: string,
  severity: QualityFindingSeverity,
  summary: string,
  artifactIds: readonly string[] = [],
): QualityAuditFinding {
  return { code, severity, summary, artifactIds: [...artifactIds].sort(compareText) };
}

function dominantScript(text: string): 'hangul' | 'latin' | 'unknown' {
  const hangul = text.match(/[\p{Script=Hangul}]/gu)?.length ?? 0;
  const latin = text.match(/[\p{Script=Latin}]/gu)?.length ?? 0;
  if (hangul + latin < 12) return 'unknown';
  if (hangul / (hangul + latin) >= 0.55) return 'hangul';
  if (latin / (hangul + latin) >= 0.8) return 'latin';
  return 'unknown';
}

function artifactHasEncodingDamage(text: string): boolean {
  return /\uFFFD|(?:Ã.|Â.|â€|ï»¿)/u.test(text);
}

function looksLikeUnsanitizedOperationalObservation(text: string): boolean {
  const lower = text.toLocaleLowerCase('en-US');
  const liveContext =
    /(?:live|production|operational|실제|운영|공공존|민간존)/u.test(lower);
  const scaleOrDatedRun =
    /(?:\d{4}-\d{2}-\d{2}(?:t|\s)|수만|수십만|분당\s*수십|실행\s*결과)/u.test(lower);
  const concreteEndpoint = /(?:endpoint|엔드포인트|amazonaws\.com|ncloudstorage\.com)/u.test(
    lower,
  );
  return liveContext && scaleOrDatedRun && concreteEndpoint;
}

function orderedChecks(
  checks: readonly QualityAuditCheck[] | undefined,
): readonly QualityAuditCheck[] {
  const requested = new Set(checks ?? QUALITY_AUDIT_CHECKS);
  return QUALITY_AUDIT_CHECKS.filter((check) => requested.has(check));
}

function selectEntries(
  entries: readonly KnowledgeEntry[],
  scope: QualityAuditScope,
): readonly KnowledgeEntry[] {
  const entryIds = new Set(scope.entryIds);
  const knowledgeTypes = new Set(scope.knowledgeTypes);
  return entries
    .filter(
      (entry) =>
        (entryIds.size === 0 || entryIds.has(entry.frontmatter.id)) &&
        (knowledgeTypes.size === 0 || knowledgeTypes.has(entry.frontmatter.knowledge_type)),
    )
    .sort((left, right) => compareText(left.frontmatter.id, right.frontmatter.id));
}

function compareFindings(left: QualityAuditFinding, right: QualityAuditFinding): number {
  const severityOrder = { high: 0, medium: 1, low: 2 } as const;
  return severityOrder[left.severity] - severityOrder[right.severity] || compareText(left.code, right.code);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
