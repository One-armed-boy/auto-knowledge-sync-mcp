# 전체 구현 로드맵

## 1. 실행 원칙

- 가장 위험한 가정부터 검증한다: 보안, Git 원자성, 호스트 호출성.
- read/write를 모두 통과하는 작은 vertical slice를 먼저 만든다.
- vector·graph 고도화보다 lexical baseline과 평가 harness가 먼저다.
- 각 milestone은 실행 가능한 산출물과 exit gate를 가진다.
- 문서와 schema는 코드의 계약이며 변경은 ADR과 migration 영향을 검토한다.

## 2. 릴리스 단계

```text
M0 Specification freeze      [완료]
  ↓
M1 Executable skeleton         [완료]
  ↓
M2 GitHub SSOT vertical slice  [구현 완료·외부 검증 대기]
  ↓
M3 Secure capture alpha
  ↓
M4 Searchable knowledge beta
  ↓
M5 Evolving knowledge beta
  ↓
M6 Distribution candidate
  ↓
M7 Security/performance beta
  ↓
M8 v1.0 GA
```

노력 범위는 한 명의 숙련된 개발자를 가정한 상대 추정이며 일정 약속이 아니다. 보안 corpus와 실제 client 호환성에서 발견되는 문제에 따라 달라진다.

## 3. M0 — 명세 동결

상태: 완료

산출물:

- 제품·아키텍처·보안·repository·API 명세
- research basis와 ADR
- machine-readable schema 초안
- roadmap와 출시 gate

Exit:

- scope, non-goals, outputs, verification이 명시됨
- 주요 결정에 unresolved product ambiguity 없음

## 4. M1 — 실행 가능한 골격

상태: 완료 (2026-08-20)

예상 노력: 1~2 engineer-weeks

작업:

- TypeScript ESM strict project와 lockfile
- domain/application/port/adapter 패키지 경계
- MCP v2 `serveStdio`와 9개 tool registration
- Zod input/output와 공통 error envelope
- in-memory fake repository/search/security adapters
- config default/validation과 secret-file reader
- stdout purity, structured result contract tests
- lint, typecheck, unit test, dependency review CI

Vertical slice:

```text
repository_status → fake repo state
capture_knowledge → proposal
apply_proposal → in-memory commit
search_knowledge → captured entry
```

Exit gate:

- [x] 공식 MCP Inspector와 MCP client에서 9개 tool discovery
- [x] fake vertical slice end-to-end
- [x] stdout에 log가 섞이지 않음
- [x] domain에서 MCP/GitHub/SQLite import 0건

검증 결과:

- lint, TypeScript strict typecheck, build 통과
- 4개 test file, 13개 test 통과
- `capture → approval_required → apply → search` structured-content 계약 통과
- 민감정보, source comparison, 불완전 본문, proposal TTL, stale HEAD 회귀 검사 통과

M1 구현은 의도적으로 인메모리 adapter만 사용한다. GitHub SSOT에 쓰는 제품 경로는 M2 exit gate를 통과하기 전까지 제공된 것으로 간주하지 않는다.

## 5. M2 — GitHub SSOT vertical slice

상태: 로컬 구현 및 fake 계약 gate 완료, 실제 private repository gate 대기 (2026-08-20)

예상 노력: 2~3 engineer-weeks

작업:

- GitHub REST client, API version/header, redaction
- PAT·repository permission diagnosis
- empty repository Contents API bootstrap
- Git blob/tree/commit/ref atomic writer
- non-empty repository initialization guard
- optimistic concurrency와 idempotency
- current tree snapshot parser
- manifest와 migration runner v1
- Docker volume cache identity
- GitHub API fake/recorded contract tests
- [x] explicit disposable confirmation 기반 실제 private repository round-trip gate runner

Exit gate:

- [ ] 실제 private test repo에서 bootstrap/capture/read
- [x] 경쟁 writer 100회에서 lost update 0건
- [x] blob/tree/commit/ref fault injection에서 invalid HEAD 0건
- [x] 로컬 상태를 버리고 GitHub snapshot만으로 동일 ID와 검색 문서 복구
- [ ] 실제 fine-grained PAT에서 Metadata read + Contents read/write 외 권한 불필요 확인

구현 결과:

- 현재 GitHub REST API version header와 PAT file provider
- empty repository bootstrap lock과 중단 후 재개
- canonical YAML frontmatter/manifest parser
- blob → tree → commit → non-force ref update 원자적 writer
- HEAD 재검증, idempotency fingerprint, 불확실한 ref 성공 복구
- truncated recursive tree의 subtree fallback
- repository schema/ledger compatibility runner v1
- remote identity 기반 disposable cache namespace
- branch protection·공개/archived repository fail-closed 진단

미완료된 두 exit gate는 코드 작업이 아니라 실제 private repository와 fine-grained PAT가 필요한 외부 검증이다.
runner는 empty/known-probe repository만 허용하고 approval → atomic commit → fresh-cache read/search를 수행하도록
완료했다. 자격 증명을 코드·로그·테스트 fixture에 추가해서는 안 된다.

## 6. M3 — 안전한 포착 alpha

상태: 완료 — admission/security 수직 슬라이스, 정량 gate, detector 후보 spike, sink canary, v2 확장 corpus, AST 50/50, checksum-pinned 외부 span baseline과 local NER 비교 완료 (2026-08-20)

예상 노력: 3~5 engineer-weeks

작업:

- [x] frontmatter와 Markdown structure validator
- [x] evidence card 원격 저장과 존재 invariant
- [x] disputed 상태와 open/resolved challenge review 존재 invariant
- [x] relation/status/timestamp invariants와 directed cycle 차단
- [x] secret, entropy, URL/path/identifier deterministic detector baseline
- [x] local custom deny rules
- [x] source comparison normalization/n-gram과 JS/TS AST fingerprint spike
- [x] independent-example schema v2 admission rules와 v1 read compatibility
- [x] HEAD별 repository 재검사와 commit 직전 rescanning
- [x] risk classification와 approval state machine
- [x] in-memory proposal store, TTL, digest
- [x] `capture_knowledge`, `apply_proposal` production path hard gate 통합
- [x] versioned synthetic privacy·clone mutation corpus와 결정적 baseline report
- [x] 필수 9개와 SQLite cache/temp 2개 전체 sink leakage canary baseline
- [x] contextual 영어·한국어·일본어 identifier와 Python·Go·Java·Rust token clone corpus v2

필수 spike:

- [x] pure TypeScript detector와 Betterleaks/Gitleaks의 recall·size·license·cold latency 비교
- [x] local NER/PII 후보의 license·published size·배포 경계 비교; gold corpus 부재로 실행 보류
- [x] JS/TS Tree-sitter AST clone detection의 크기·startup·parse·초기 corpus 비교
- [x] Python·Go·Java·Rust 언어별 AST clone 50/control 50 확대 비교와 비승격 결정
- [x] 외부 span dataset의 license·immutable revision·snapshot checksum 요구사항 admission manifest
- [x] Gretel 7개 언어 350행 checksum-pinned snapshot importer와 built-in span baseline
- [x] Fastino GLiNER2 후보의 동일 350행 incremental recall·CPU·RSS·artifact 비교와 비승격 결정

Spike 결과 외부 detector는 기본값으로 승격하지 않았다. Tree-sitter는 4개 언어 50/50 gate를
통과했지만 token baseline과 결과가 같아 확대 평가 후에도 experimental로 유지한다. 초기 결정과
재평가 gate는 [ADR-0011](adr/0011-keep-detectors-layered-after-spike.md), 확대 결정은
[ADR-0014](adr/0014-keep-multilanguage-ast-experimental.md)에 기록한다. 특정 scanner 하나를 보안
보장의 전체로 간주하지 않는다.

M3 alpha gate는 완료됐다. canonical evidence와 disputed challenge review는 knowledge entry와 같은 원자적 commit에 저장되고, 재시작 후 GitHub HEAD만으로 복구된다. Independent example은 schema v2에서 구조·실행성·검증 가능성을 검사하며 v1은 read-only 호환한다. Built-in scanner의 versioned 합성 suite 102건은 known secret 14/14, sensitive identifier 26/26, clone mutation 17/17, benign false block 0/45를 통과한다. 확장 lane은 contextual multilingual identifier 12/12, 네 코드 언어 token clone 12/12, expanded benign false block 0/21이다. SQLite artifact writer 도입 후 필수 9개와 conditional 2개를 합친 11개 sink는 canary 유출 0건이다. AST 확대 suite 400건은 언어별 clone 50/50과 control false block 0/50을 통과했지만 token baseline 대비 이득이 없어 비승격했다. 외부 Gretel span baseline은 7개 언어 350행·1,756 gold span에서 built-in overlap recall 6.44%를 관찰했다. 동일 snapshot의 Fastino GLiNER2는 overlap 49.37%, built-in 합집합 50.51%(+774 gold span)를 기록했지만 model 1.24GB, p95 14.06초, RSS 약 3.25GiB와 dependency 위험 때문에 기본값으로 승격하지 않았다. 결정은 [ADR-0009](adr/0009-layered-local-admission-baseline.md), [ADR-0011](adr/0011-keep-detectors-layered-after-spike.md), [ADR-0012](adr/0012-explicit-full-sink-leakage-gate.md), [ADR-0013](adr/0013-contextual-multilingual-corpus-v2.md), [ADR-0014](adr/0014-keep-multilanguage-ast-experimental.md), [ADR-0015](adr/0015-admit-checksum-pinned-external-span-snapshot.md), [ADR-0016](adr/0016-keep-local-multilingual-ner-experimental.md)에 기록한다.

Exit gate:

- known secret corpus 100% 차단
- sensitive identifier recall ≥99%
- curated clone mutation set 100% 차단
- 정상 합성 문서 false block ≤5%
- 모든 sink에서 canary 유출 0건
- approval three-mode와 hard-gate bypass 불가

## 7. M4 — 검색 가능한 지식 beta

상태: 검색 policy, deterministic retrieval gate, typed relation/contradiction lane 구현 완료;
GitHub remote-inclusive latency 측정과 나머지 파생 산출물은 다음 작업으로 남아 있다.

예상 노력: 2~3 engineer-weeks

작업:

- [x] SQLite FTS5 schema와 transaction full-snapshot indexer
- [x] Git changed-path delta와 SQLite entry incremental sync (evidence/manifest 변경은 full-sync fallback)
- [x] Markdown H2 section chunking과 context prefix
- [x] BM25와 title/alias boost, status filter
- [x] status/confidence/version/stale ranking과 incompatible/deprecated safety filter
- [x] typed 1-hop relation projection와 contradiction/alternative lane
- [x] `search_knowledge`, `get_knowledge`
- [x] 10k-document SQLite index benchmark harness와 초기 baseline
- [x] GitHub GET-only remote-inclusive benchmark harness (real private test repository baseline 대기)
- [x] query intent와 token budget
- [x] deterministic INDEX.md generation
- [x] retrieval eval dataset와 harness
- optional vector adapter interface와 실험 구현

Exit gate:

- [x] 10k-document local lexical/relation performance SLO
- [ ] GitHub remote-inclusive performance SLO (GET-only harness·fake contract 완료, 실제 private test repository baseline 대기)
- [x] Recall@5 ≥0.85, MRR ≥0.70
- [x] stale/version/deprecated/relation safety cases 100%
- [x] vector off 상태가 완전한 기본 제품
- [ ] vector opt-in이 baseline을 이기지 못하면 experimental 유지

## 8. M5 — 진화하는 지식 beta

예상 노력: 2~3 engineer-weeks

작업:

- [x] `challenge_knowledge`
- [x] challenge review schema와 open/resolved lifecycle invariant
- [x] lifecycle state transition engine
- [x] `maintain_knowledge` bounded scan/propose
- [x] `audit_knowledge` read-only quality scan/inspect와 challenge 연결
- [x] deterministic duplicate-title, broken relation, taxonomy, stale detectors
- [x] merge/split/reclassify/deprecate read-only impact planner
- [x] plan-digest-bound atomic multi-entry structural proposal writer
- [x] 200ms bounded inline maintenance (validated frontmatter, ephemeral cache, p95 evaluator)
- [x] commit당 retrieval regression case 연결
- [x] revert/forward-repair planner (bounded ancestry, dependency impact, new-commit-only policy)
- [x] repeated consolidation regression suite (merge → reclassify → deprecate → split → merge)

Exit gate:

- challenge가 기존 evidence를 삭제하지 않고 해결됨
- prohibited state transition 100% 거부
- structural change가 항상 two-step approval
- maintenance inline p95 ≤200ms
- [x] repeated consolidation regression suite 통과

## 9. M6 — 배포 후보

예상 노력: 2~3 engineer-weeks

작업:

- [x] multi-stage non-root read-only Docker image
- [x] multi-architecture release build
- [x] minimal `init`, optional `init --advanced`
- [x] `doctor` text/JSON output
- [x] Codex·Claude Code command generator
- [x] MCP server instructions와 focused search discovery metadata
- [x] host-side 대화 언어 자동 선택과 per-capture BCP 47 override
- [x] 두 client가 공유하는 Agent Skill과 fallback instruction template
- [x] Claude/Codex별 optional advisory hook과 activation contract evaluation
- [x] config compatibility adapters
- [x] image digest pinning과 read-only upgrade check
- [x] SBOM, keyless signing, provenance, platform별 vulnerability CI
- [x] 설치·문제해결·보안 정책 문서와 local fresh-install gate
- [x] owner-only stable Compose runtime descriptor와 원자적 image digest 교체
- [x] STDIO client smoke gate (protocol-level discovery/read/write/search와 명령 계약)

Exit gate:

- [ ] macOS, Linux, WSL fresh install (local/CI contract 완료, 실제 WSL·private repo 수동 gate 대기)
- [ ] prerequisite 이후 median setup ≤5분 (local gate는 budget만 자동 검증)
- [x] PAT 교체와 image upgrade에 MCP 재등록 불필요 (stable runtime contract gate)
- [x] supported clients의 protocol-level tool discovery/read/write smoke test
- [ ] 실제 설치된 Codex·Claude Code에서의 `mcp add/get/list` 수동 smoke test
- [x] unsigned/unverified image 경고 (`upgrade --check` supply-chain WARN과 명시적 verified-release ack)

## 10. M7 — 보안·성능 beta

예상 노력: 3~4 engineer-weeks plus observation period

대상:

- 허용된 환경의 opt-in 사용자
- synthetic/public project 중심
- 사내 사용은 각 조직 정책 승인 후에만

작업:

- 독립 security review
- threat-model tabletop과 red-team corpus
- migration from every supported snapshot
- 1k/10k 규모 benchmark
- 실제 사용자가 만든 비식별 retrieval query review
- documentation usability test
- dependency/image/license audit
- known limitation과 incident response 절차

Exit gate:

- [`11-testing-evaluation.md`](11-testing-evaluation.md)의 모든 mandatory gate
- P0/P1 security issue 0건
- unrecoverable repository corruption 0건
- migration skip-version matrix 100%
- 사용자 5분 setup 목표 달성

## 11. M8 — v1.0 GA

예상 노력: 1~2 engineer-weeks

출시:

- Apache-2.0 source
- signed immutable Docker image
- release evidence bundle
- supported client/version matrix
- migration compatibility matrix
- security policy와 private reporting
- upgrade/rollback/backup runbook

GA 이후 patch 정책:

- 보안·데이터 손상: 우선 patch
- schema change: migration과 golden snapshot 필수
- tool contract breaking change: v2까지 금지
- detector rule update: corpus와 false-block 결과 공개

## 12. 병렬화 가능한 workstream

M1 이후 다음은 제한적으로 병렬화할 수 있다.

| Workstream | 선행 조건 | 통합 지점 |
|---|---|---|
| GitHub adapter | port 확정 | M2 vertical slice |
| schema/Markdown | domain types | M3 admission |
| privacy corpus | threat model | M3 gate |
| SQLite search | snapshot port | M4 indexer |
| Docker/init | CLI skeleton | M6 |
| client contracts | MCP tool schema | M6 |
| migration fixtures | manifest v1 | 모든 release |

보안 pipeline과 Git write path의 최종 조립은 한 owner가 불변식을 검토한다.

## 13. 요구사항 추적성

| Requirement | 구현 milestone | 검증 |
|---|---|---|
| GitHub SSOT | M2 | fresh recovery |
| 민감정보 제거 | M3 | privacy corpus/canary |
| 완결된 지식 | M3 | schema/rubric |
| Codex/Claude 연결 | M6 | client contract E2E |
| 경량 검색 | M4 | retrieval/performance |
| 지식 challenge | M5 | lifecycle regression |
| 최소 설정 | M6 | setup usability |
| 자동 migration | M2부터 지속 | migration matrix |
| 오픈소스 신뢰 | M6~M8 | SBOM/sign/provenance |

## 14. 주요 위험과 완화

| 위험 | 영향 | 완화 |
|---|---|---|
| 의미상 기밀 탐지 실패 | 매우 큼 | 공개/합성 근거, always 기본, fail-closed, 명확한 비보장 |
| host가 MCP를 호출하지 않음 | 큼 | server instructions, focused search preload, Agent Skill, advisory hook, activation gate |
| 원본 코드 변형 통과 | 매우 큼 | 비교 자료, token/AST clone corpus, human approval |
| GitHub API race | 큼 | base SHA, non-force ref, idempotency, fault tests |
| repository 구조 과최적화 | 중간 | canonical/derived 분리, baseline evaluation |
| 자동 consolidation 오류 | 큼 | evidence 보존, challenge review, semantic approval |
| 설정 복잡성 증가 | 중간 | minimal init, safe defaults, advanced only |
| image upgrade 손상 | 매우 큼 | deterministic migration, atomic commit, version gate |
| client MCP 변화 | 중간 | release-time compatibility matrix |

## 15. v1 이후

### v1.1 후보

- 평가로 검증된 local embedding preset
- Windows PowerShell native installer
- 선택적 GitHub Actions schema/link audit
- repository export/import diagnostic bundle

### v1.x 후보

- graph/hierarchy derived index 실험
- GitHub Enterprise endpoint adapter
- signed commit option
- richer local evaluation dashboard CLI

### v2 후보

- GitLab/S3/other Git remote adapters
- team repository와 optional PR/review
- 중앙 서버 없는 다중 device cache coordination
- 지식 기반 학습 계획

### 별도 제품 경계

이력서와 경력 증거 관리는 기술 지식과 다른 민감정보·목적·보존 정책이 필요하다. 기술 저장소의 privacy 경계를 약화하지 않고 별도 schema와 명시적 opt-in 소비 계층으로 설계한다.
