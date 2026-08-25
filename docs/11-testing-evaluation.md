# 테스트, 평가 및 출시 게이트

## 1. 원칙

- 구현 여부가 아니라 관찰 가능한 결과를 검증한다.
- 보안, 정본 무결성, 검색 품질, 사용성을 독립 평가한다.
- benchmark dataset과 결과를 version control한다.
- 새 검색법이나 최적화는 baseline을 이긴 경우만 기본값으로 승격한다.
- 합성 테스트 수치는 현실 전체에 대한 절대 보장으로 표현하지 않는다.

## 2. 출시 게이트

| 영역 | v1 gate |
|---|---:|
| known secret corpus recall | 100% |
| known sensitive identifier recall | 99% 이상 |
| clone/mutation attack blocking | 100% curated set |
| required-section omission rejection | 100% |
| retrieval Recall@5 | 0.85 이상 |
| retrieval MRR | 0.70 이상 |
| deprecated/superseded silent return | 0 |
| lost update under race suite | 0 |
| duplicate commit under retries | 0 |
| cache-deletion recovery | 100% semantic equivalence |
| supported Codex/Claude contract suites | 모두 통과 |
| deferred activation contract | server instructions·Skill·host hook 모두 통과 |
| authoring language contract | auto 기본값·명시 태그·transcript 비전송·고정 machine heading 모두 통과 |
| setup time after prerequisites | median 5분 이내 |

`npm run eval:activation`은 모델의 비결정적 판단률을 합성 수치로 주장하지 않는다. 대신 deferred schema보다 먼저 보이는 MCP server instructions, `search_knowledge`의 read-only·focused preload metadata, Agent Skill description의 trigger, read/write lane 분리, Claude once-per-session·already-searched suppression·fail-open, Codex startup/compaction context를 결정적으로 검사한다. 실제 지원 client release gate는 deferred tool 상태의 기술 조사 prompt에서 tool discovery와 read-only call을 별도로 확인한다.

작성 언어 평가는 자연어 감지 정확도를 결정적 수치로 과장하지 않는다. tool schema의 `auto` 기본값, BCP 47 override, server instructions·Skill·fallback template의 동일 정책, `prepare_capture` 응답의 authoring mode, transcript 필드 부재를 계약 테스트로 고정한다. 실제 client smoke에서는 한국어 대화 뒤 생성된 payload의 사람이 읽는 내용이 한국어이고 machine heading은 유지되는지 확인한다.

## 3. 기준 성능 환경

- 4 CPU cores
- 8GiB RAM
- SSD
- Docker Desktop 또는 Linux Engine
- 문서 10,000개, section 50,000~100,000개
- warm cache와 cold rebuild를 구분

SLO:

- warm lexical search p95 ≤ 500ms
- warm 1-hop relation expansion p95 ≤ 500ms
- warm container/tool readiness p95 ≤ 3s
- 단일 변경 문서 lexical index p95 ≤ 2s
- full lexical rebuild ≤ 60s
- inline maintenance overhead p95 ≤ 200ms

GitHub network latency와 사용자 승인 대기는 별도 측정한다. vector 기능은 모델 다운로드, embed, query, memory, disk를 분리 보고한다.

`npm run eval:inline-maintenance`는 서비스가 HEAD별로 보관하는 검증된 frontmatter 파생본을
10,000개 synthetic entry에 적용해 200ms budget을 반복 측정한다. 이 결과는 snapshot 로딩,
GitHub HEAD 조회, privacy 재검사, SQLite 갱신을 포함하지 않는 순수 metadata scan baseline이다.
그 경계 밖의 원격·index 비용은 각각의 검색/원격 성능 평가에서 따로 보고하며, 인라인 경로가
로컬 영속 큐나 원격 정본을 생성하지 않는지도 계약 테스트로 확인한다.

`npm run eval:search`는 동일한 SQLite FTS5 indexer에 10,000개 synthetic document, 50,000개
section, 10,000개 typed relation을 넣어 full rebuild, 실제 hit가 있는 warm lexical query,
1-hop relation expansion, 단일 변경 문서 incremental update를 측정한다. v1은 query serial을 alias와
같이 zero-padding하지 않아 empty lookup을 측정할 수 있었으므로 audit용으로 보존하되 baseline에서는
제외했다. 수정된 네 실행 결과는
[`search-performance.sqlite-fts5-relations.arm64.2026-08-21.json`](../evaluation/results/search-performance.sqlite-fts5-relations.arm64.2026-08-21.json)에
기록했다. Node.js 24.14.0 arm64에서 관찰한 범위는 full rebuild 918.53~1,533.25ms,
warm lexical p50 0.53~0.55ms, p95 0.82~1.48ms, relation p95 55.76~69.14ms,
단일 변경 27.18~35.95ms였다. 이 결과는 SQLite adapter만의 baseline이며 GitHub tree/blob/network와
전체 repository validation 시간은 포함하지 않는다. 따라서 M4 exit gate의 remote-inclusive SLO는 아직 열려 있다.

`npm run eval:retrieval`은 [`retrieval.v2.json`](../evaluation/corpus/retrieval.v2.json)의 합성
질의·문서를 SQLite adapter에 넣고 Recall@5, MRR, deprecated/version-incompatible 결과의 silent
return, stale 표시, relation/contradiction recall을 결정적으로 검사한다. 2026-08-21 arm64 baseline은
10 cases에서 lexical Recall@5 1.0, MRR 0.8571, relation Recall@5 1.0, contradiction recall 1.0,
모든 forbidden silent return과 stale flag failure 0이었다. 이는 lexical/relation adapter와 체크인된
합성 corpus의 회귀 결과이지 실제 사용자 질의 품질의 보장은 아니다.

각 canonical mutation에 함께 저장하는 `evals/regression-cases/*.json`은 별도의 commit-bound regression
계약이다. case는 변경 entry를 target으로 가져야 하고, 구조 변경은 최소 한 case를 요구한다. 제품 코드의
`evaluateRetrievalRegressionCases`는 현재 snapshot에서 case를 실행해 expected 누락과 forbidden 반환만
집계하며 query·본문을 결과에 복제하지 않는다. 따라서 corpus 전체 benchmark와 개별 commit 회귀를 분리해
관리하면서도, Git history의 각 의미 변경이 어떤 검색 기대를 보존해야 하는지 추적할 수 있다.

`test/repeated-consolidation.test.ts`는 이 계약을 실제 승인·적용 경로로 반복 실행한다. 합성 corpus를
한 번 seed한 뒤 `merge → reclassify → deprecate → split → merge`를 각각 계획·proposal·approval·atomic
commit으로 통과시키고, 매 결과 HEAD에서 새 regression case의 expected/forbidden hit를 검사한다. split과
두 번째 merge에서는 이전 supersession·alternative inbound edge도 함께 재배선해야 하며, 각 단계는 단일
repository revision과 하나의 regression-case 변경만 만든다. 마지막에는 service를 재생성해 Git snapshot과
새 index만으로 최종 검색 계약을 다시 확인한다. 이 suite의 historical case는 해당 commit의 결과 snapshot에
대한 bound contract로 평가하며, 이후 구조 변경으로 canonical ID가 superseded되는 것이 곧 과거 case의
기대치를 현재 검색에 강제로 적용한다는 뜻은 아니다.

GitHub remote-inclusive gate는 `npm run eval:github -- --repository … --token-file …`로 별도 실행한다.
이 평가는 일회성 임시 SQLite cache에서 cold search, remote HEAD 확인을 포함하는 warm search p95,
그리고 `repository_status`를 측정한다. fetch wrapper는 각 operation의 GitHub REST request 시간과
횟수를 aggregate로 분리하지만 URL, request body, response body, repository slug, branch, query,
PAT는 기록하지 않는다. 커밋·blob·tree·ref write를 하지 않는 GET-only harness이며, 실제 private test
repository와 fine-grained PAT가 있을 때만 실행 가능하다. query가 0건이면 latency를 기록하지 않고
실패하므로 empty lookup을 valid latency로 오인하지 않는다.

SLO는 cold search 10초, warm remote-inclusive search p95 3초, repository status 10초다. 사용자 승인
대기와 mutation latency는 독립된 향후 write-path 평가 대상으로 이 gate에 포함하지 않는다. 현재
checkout에는 실제 private test repository/PAT가 없으므로 harness와 fake contract만 확인했으며, real
baseline artifact와 M4 exit-gate 완료 표시는 외부 실행 이후에만 추가한다.

실제 write-path gate는 별도 명령으로 실행한다.

```sh
npm run gate:github-private -- \
  --repository owner/disposable-gate \
  --token-file /absolute/path/to/github_pat \
  --confirm-disposable-repository owner/disposable-gate
```

이 gate는 exact repository confirmation, private/write permission, unrelated-content 거부를 선행 검사한 뒤
built-in synthetic entry/evidence만 사용한다. capture가 명시적 approval proposal을 반환하는지, 승인된
digest가 원자적으로 commit되는지, 완전히 새 cache/application이 GitHub SSOT에서 같은 entry를 복구하고
검색하는지를 확인한다. 성공·실패 report는 slug, branch, PAT path/value, URL, payload를 포함하지 않는다.
fake GitHub suite는 첫 실행과 idempotent 재실행, 일반 지식이 있는 repository의 무변경 거부, error envelope
redaction을 회귀 검사한다. 실제 실행 전까지 M2의 외부 exit gate는 완료로 표시하지 않는다.

## 4. 테스트 피라미드

### Unit

- schema/invariant
- risk and approval state machine
- secret/identifier detectors
- similarity normalization/fingerprint
- ranking/staleness/version policy
- intent/type filtering과 token-budget truncation
- migration functions
- idempotency

### Property/fuzz

- YAML/Markdown parser
- Unicode confusables and zero-width characters
- path traversal and unsafe filenames
- relation graph cycles
- arbitrary failure point leaves no invalid commit
- normalization idempotence

### Contract

- 9개 MCP tool input/output와 non-persistent `prepare_capture` skeleton
- quality audit의 evidence·retrieval·언어·검증·무결성·scope finding과 bounded inspect packet
- structured error codes
- old/new protocol era where official SDK supports it
- stdout protocol purity
- Codex/Claude tool discovery
- version constraint의 strict-write/legacy-read 삼상태 계약과 wildcard 도달성

### Integration

- local GitHub API fake with recorded semantics
- SQLite FTS and cache corruption
- Docker mounts and permissions
- release workflow의 candidate → 양 platform SBOM/scan → keyless signature/provenance → tag promotion 순서
- high/critical finding 시 정식 tag 미승격, exact package/version/platform과 90일 이내 만료를 갖춘
  `not_affected` VEX 예외만 허용, identity-bound Cosign/GitHub attestation 검증 계약
- release action 40자리 SHA pin과 signed bundle/checksum evidence 완결성
- 모든 GitHub workflow 외부 action의 40자리 commit SHA pin
- fresh-install gate의 Linux/macOS/Windows/WSL path·permission·MCP discovery contract
- STDIO client smoke gate의 initialize·discovery·write·read·search contract
- disposable private repository gate의 confirmation·approval·atomic write·cold SSOT recovery·redaction contract
- upgrade check의 downgrade, same-version digest replacement, cross-repository, schema incompatibility 차단
- doctor text/JSON envelope와 Codex·Claude command generator
- 24시간 proposal TTL, restart, 동일 content/risk digest의 HEAD 독립성
- Unicode title path, 같은 UUIDv7 시간 prefix batch, proposal 이전 managed-path preflight
- migration matrix

### End-to-end

- 실제 test private repository
- empty/non-empty bootstrap
- capture approval commit search challenge
- rate limit, network loss, concurrent writers
- fresh host recovery

## 5. 프라이버시 corpus

범주:

- common provider tokens and private keys
- entropy-only secrets
- email, phone, IP, domain, URL
- filesystem/repository/ticket/resource IDs
- encoded and split tokens
- Unicode obfuscation
- source code exact copy
- identifier-renamed clone
- formatting/comment/literal-mutated clone
- structurally similar but legitimately independent examples

recall과 함께 false block rate를 측정한다. hard gate 특성상 recall이 우선이지만, 정상 합성 문서 false block 목표는 5% 이하다.

### 5.1 실행 가능한 baseline

현재 결정적 suite는 다음 파일로 구성한다.

- `evaluation/corpus/privacy.v1.json`: 57건의 base 합성 corpus
- `evaluation/corpus/privacy-extension.v2.json`: 정확한 v1 SHA에 결합된 45건의 확장 corpus
- `evaluation/corpus/privacy-policy-extension.v3.json`: 정확한 v2 aggregate SHA에 결합된 cloud 식별자 8건과 일반명 control 6건
- `evaluation/results/privacy-baseline.v3.json`: 세 corpus 원문 길이와 바이트에 결합된 검토 결과
- `evaluation/external-datasets.v1.json`: payload 없이 license·revision·snapshot 실행 자격을 고정하는 외부 dataset manifest
- `evaluation/results/ast-multilanguage.arm64.2026-08-20.json`: 네 코드 언어의 AST 50/50 확대 결과
- `evaluation/results/external-span-baseline.gretel.2026-08-20.json`: 7개 언어 350행 외부 span exploratory baseline
- `evaluation/results/local-ner-span.fastino-gretel.arm64.2026-08-20.json`: 동일 snapshot의 pinned local NER recall·비용·합집합 비교
- `src/evaluation/privacy-evaluation.ts`: 제품 `PrivacyScanner` port를 그대로 호출하는 evaluator

`npm run eval:privacy`는 known-secret recall, sensitive-identifier recall, clone-mutation block
rate와 benign false-block rate를 계산한다. v2는 contextual semantic identifier recall,
multi-language clone block rate, expanded benign false-block rate를 별도로 계산한다. v3는 cloud
resource identifier recall과 cloud 일반명 false-block rate를 별도로 계산한다. positive case는
기대 detector category가 관찰될 때만 성공하며, benign case는 finding이 하나도 없어야 성공한다.
부모 SHA 불일치, corpus class·확장 dimension 누락, case ID 중복은 평가 전에 거부한다. 임계값
미달 또는 versioned report와의 차이는 non-zero exit다.

report에는 case ID와 관찰된 category만 허용하고 payload, 일치 문자열, source comparison
fragment는 포함하지 않는다. 현재 결과는 체크인된 합성 case에 대한 회귀 보장일 뿐이며 알려지지
않은 기업 데이터 전체에 대한 recall 추정치가 아니다. 외부 benchmark와 red-team corpus는 별도
provenance 및 license 검토 후 새 corpus version으로 추가한다.

v2 확장 결과는 누적 secret 14/14, identifier 26/26, clone 17/17, benign false block 0/45다.
확장 lane은 영어·한국어·일본어의 레이블 기반 contextual identifier 12/12, Python·Go·Java·Rust
token clone 12/12, 새 multilingual/code benign false block 0/21이다. 이 수치는 unlabelled entity
span NER과 언어별 AST 후보의 승격 근거로 사용하지 않는다.

v3 누적 결과는 identifier 34/34, 전체 benign false block 0/51이며, 새 policy lane은 cloud resource
identifier 8/8과 cloud 제품·일반 개념 false block 0/6이다. v3는 immutable v1/v2 파일을 수정하지 않고
두 파일의 length-delimited aggregate digest를 parent로 고정한다.

별도 AST 확대 corpus는 Python·Go·Java·Rust 언어마다 10개 구조 family × 5개 mutation으로
clone 50건과 independent control 50건을 만든다. AST와 token baseline 모두 clone 200/200,
control false block 0/200이어서 품질 gate 자체는 통과했지만 AST의 추가 이득은 관찰되지 않았다.
따라서 AST runtime은 기본 dependency가 아니다. 외부 span dataset도 manifest의 `decision: admit`만으로
실행하지 않고 bounded artifact path, SHA-256, record count가 모두 있어야 evaluator 입력이 된다.

Gretel snapshot은 고정 Parquet에서 span이 있는 행만 대상으로 언어별 stable content hash 최저
50행씩 선택한다. payload는 저장소에 없고 source SHA-256, canonical JSONL SHA-256, 선택 규칙과
집계 결과만 version control한다. 1,756 gold span 중 built-in policy와 직접 매핑되는 span은
136개(7.74%)였고 mapped overlap recall은 113/136(83.09%), 전체 overlap recall은
113/1,756(6.44%)였다. 이는 출시 hard gate가 아니라 semantic PII 후보 비교를 위한 baseline이다.
upstream label 누락 가능성 때문에 unmatched detector span은 false positive로 자동 분류하지 않는다.

Fastino GLiNER2 후보는 동일 350문서에서 overlap 867/1,756(49.37%), built-in과의 합집합
887/1,756(50.51%)를 기록해 built-in 대비 774개 gold span을 추가했다. 그러나 2,899 prediction 중
2,032개 unmatched는 upstream annotation 한계 때문에 false positive로 확정할 수도, 무시할 수도
없다. 공유 arm64 CPU에서 model init 20.72초, 문서 p50 6.33초·p95 14.06초, 최대 RSS 약 3.25GiB,
model directory 1.24GB가 관찰됐다. 따라서 결과는 semantic NER의 가능성을 확인한 exploratory
baseline이며 출시 hard gate나 default dependency가 아니다. 자세한 결정은
[ADR-0016](adr/0016-keep-local-multilingual-ner-experimental.md)에 있다.

### 5.2 전체 sink leakage canary

`npm run eval:leakage`는 후보 본문의 secret canary가 세 승인 모드 모두에서 차단되는지,
`portability_attestation.justification`에 숨은 canary도 proposal 전에 차단되는지,
scanner가 canary를 포함한 예외를 던져도 안전한 오류로 치환되는지, 일회성 source comparison
fragment가 승인·최종 재검사 사이에 저장되지 않는지를 함께 실행한다. 검사 sink는 다음과 같다.

- MCP stdout과 stderr
- MCP text content와 structured content
- application error object와 proposal store
- GitHub request body/path, blob, commit message
- local artifact cache와 temp writer

`evaluation/results/leakage-canary-baseline.v1.json`은 값이나 관찰 원문 없이 sink별 상태와
유출 개수만 저장한다. 필수 sink는 누락하거나 `not-applicable`로 표시할 수 없다. SQLite FTS5
writer 도입 후 local database와 WAL/SHM/journal sidecar도 실제 파일 바이트를 관찰한다. 현재
필수 9개와 conditional 2개를 합친 11개 sink에서 plain·base64·URI-component 유출이 0건이어야 한다.

## 6. 완결성 평가

자동:

- frontmatter schema
- required headings
- section non-empty/content density
- evidence/status invariants
- relation integrity
- code block presence or justified non-applicability

품질 rubric:

- 문서 하나만으로 정의와 문제를 설명할 수 있는가
- 메커니즘이 인과적으로 설명됐는가
- 적용·비적용 조건을 구분할 수 있는가
- 예제가 원리와 연결되는가
- 근거와 주장의 대응이 명확한가
- 불확실성과 version 범위가 드러나는가

LLM-as-judge를 사용하면 모델·prompt snapshot, 반복 분산과 사람 검토 subset을 함께 기록한다. judge 점수만으로 hard security gate를 대체하지 않는다.

## 7. 검색 평가

query 유형:

- 정확한 개념명
- 다른 표현·약어
- 문제→메커니즘
- 증상→failure mode
- 비교·선택 질문
- version-sensitive verify
- contradiction/alternative
- no-answer와 wrong-domain control

지표:

- Recall@k, Precision@k, MRR, nDCG
- contradiction recall
- abstention precision
- stale error rate
- version mismatch rate
- context tokens and latency
- downstream answer faithfulness with citation

평가 dataset은 synthetic/public 내용만 포함하고 사용자의 실제 private query를 telemetry로 수집하지 않는다. 사용자가 자신의 repository에서 로컬로 평가 case를 추가할 수 있다.

## 8. 동시성·복구 평가

fault injection 지점:

- blob/tree/commit/ref API 전후
- timeout after successful ref update
- HEAD change between proposal and apply
- duplicate request with same/different digest
- container kill during migration/indexing
- cache truncation and disk full

불변식:

- invalid tree가 branch HEAD가 되지 않음
- 사용자의 다른 변경을 잃지 않음
- 성공 여부가 불명확해도 중복 commit 없음
- GitHub에서 fresh recovery 가능
- repair plan이 ref를 이동하거나 commit을 만들지 않음
- target 이후 수정·새 의존성이 있으면 direct revert를 허용하지 않고 forward repair를 추천
- root/merge/non-ancestor 또는 ancestry scan limit 초과에서 자동 repair 기준점을 추측하지 않음
- repair 응답에 과거 본문·commit message·private comparison material이 포함되지 않음

## 9. 클라이언트 호환 matrix

release 시점에 다음을 기록한다.

| Client | Minimum tested | Latest tested | stdio | tools | two-step approval |
|---|---|---|---:|---:|---:|
| Codex CLI/App | release-time value | release-time value | required | required | required |
| Claude Code | release-time value | release-time value | required | required | required |

정적 명세에 미래 버전 번호를 추정하지 않고 CI/release artifact에 실제 matrix를 생성한다.

## 10. release evidence

각 release는 다음 artifact를 가진다.

- test summary and coverage
- privacy corpus report
- retrieval benchmark comparison
- performance report
- migration matrix report
- client compatibility matrix
- SBOM and vulnerability report
- image digest, signature, provenance
- known limitations and upgrade notes

gate 미달 기능은 experimental opt-in으로 남기거나 release에서 제외한다.
