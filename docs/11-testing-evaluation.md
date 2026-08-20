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
| setup time after prerequisites | median 5분 이내 |

## 3. 기준 성능 환경

- 4 CPU cores
- 8GiB RAM
- SSD
- Docker Desktop 또는 Linux Engine
- 문서 10,000개, section 50,000~100,000개
- warm cache와 cold rebuild를 구분

SLO:

- warm lexical search p95 ≤ 500ms
- warm container/tool readiness p95 ≤ 3s
- 단일 변경 문서 lexical index p95 ≤ 2s
- full lexical rebuild ≤ 60s
- inline maintenance overhead p95 ≤ 200ms

GitHub network latency와 사용자 승인 대기는 별도 측정한다. vector 기능은 모델 다운로드, embed, query, memory, disk를 분리 보고한다.

## 4. 테스트 피라미드

### Unit

- schema/invariant
- risk and approval state machine
- secret/identifier detectors
- similarity normalization/fingerprint
- ranking/staleness/version policy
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

- 7개 MCP tool input/output
- structured error codes
- old/new protocol era where official SDK supports it
- stdout protocol purity
- Codex/Claude tool discovery

### Integration

- local GitHub API fake with recorded semantics
- SQLite FTS and cache corruption
- Docker mounts and permissions
- proposal TTL and restart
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

현재 결정적 baseline은 다음 파일로 구성한다.

- `evaluation/corpus/privacy.v1.json`: 합성 case와 네 release threshold
- `evaluation/results/privacy-baseline.v1.json`: corpus 원문 SHA-256에 결합된 검토 결과
- `src/evaluation/privacy-evaluation.ts`: 제품 `PrivacyScanner` port를 그대로 호출하는 evaluator

`npm run eval:privacy`는 known-secret recall, sensitive-identifier recall, clone-mutation block
rate와 benign false-block rate를 계산한다. positive case는 기대 detector category가 관찰될 때만
성공하며, benign case는 finding이 하나도 없어야 성공한다. corpus class 누락과 case ID 중복은
평가 전에 거부한다. 임계값 미달 또는 versioned report와의 차이는 non-zero exit다.

report에는 case ID와 관찰된 category만 허용하고 payload, 일치 문자열, source comparison
fragment는 포함하지 않는다. 현재 결과는 체크인된 합성 case에 대한 회귀 보장일 뿐이며 알려지지
않은 기업 데이터 전체에 대한 recall 추정치가 아니다. 외부 benchmark와 red-team corpus는 별도
provenance 및 license 검토 후 새 corpus version으로 추가한다.

canary는 다음 sink 전체에서 검색한다.

- stdout/stderr
- cache and temp
- proposal response
- error object
- GitHub blobs/commit messages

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
