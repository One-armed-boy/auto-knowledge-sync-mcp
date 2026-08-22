# 보안 및 프라이버시 명세

## 1. 보안 목표

- GitHub에는 일반화된 기술 지식만 전송한다.
- PAT의 영향 범위를 사용자 지정 private repository 하나로 제한한다.
- 원본 업무 맥락과 원본 코드는 로컬에서도 영속하지 않는다.
- 자동 승인 설정이 보안 hard gate를 우회하지 못하게 한다.
- 공격 또는 오류가 발생해도 secret이 stdout, stderr, cache, error, Git history에 남지 않게 한다.

## 2. 비보장 사항

어떤 정규식, 분류 모델 또는 LLM도 임의의 텍스트에서 모든 기밀을 100% 탐지한다고 보장할 수 없다. 제품은 다음을 주장하지 않는다.

- 조직의 데이터 반출 정책을 대신한다.
- 승인 사용자가 기밀 의미를 항상 알아본다.
- 이름이 제거된 내부 설계가 자동으로 공개 가능한 정보가 된다.
- `approval_mode: never`가 사람 검토와 같은 안전성을 제공한다.

## 3. 자산과 공격자

보호 자산:

- GitHub PAT
- 회사·고객·인물 식별자
- 내부 URL, 경로, host, account, resource ID
- 원본 코드, 로그, 티켓, stack trace
- 내부 아키텍처, 운영 수치, 비즈니스 규칙
- private repository의 무결성과 이력

고려하는 위협:

- 호스트 LLM이 민감한 초안을 생성
- prompt injection이 저장을 유도
- 원본 코드를 이름만 바꿔 예제로 제출
- MCP dependency 또는 로그가 입력을 유출
- PAT가 과도한 저장소 권한을 보유
- 동시 호출이 최신 지식을 덮어씀
- 오래된 지식 또는 악성 문서가 이후 세션을 오염
- Docker image 또는 업데이트 공급망이 변조

v1에서 완화하지 않는 위협:

- 완전히 장악된 호스트 OS
- 악성 Docker daemon/root 사용자
- GitHub 계정 자체 탈취
- 사용자가 의도적으로 검사기를 우회하도록 소스와 정책을 수정

## 4. 데이터 분류

| 분류 | 예 | 원격 저장 |
|---|---|---:|
| Secret | PAT, API key, private key | 금지 |
| Direct identifier | 회사·사람·repo·고객명 | 금지 |
| Infrastructure identifier | host, URL, IP, account/resource ID | 금지 |
| Source-derived artifact | 원본 코드·로그·경로·stack trace | 금지 |
| Proprietary semantics | 내부 설계·지표·비즈니스 규칙 | 금지 |
| Generalized technical knowledge | 독립 이해 가능한 원리 | 허용 |
| Synthetic example | 새 문제와 새 식별자로 작성 | 허용 |
| Public evidence metadata | URL, DOI, 자체 요약 | 허용 |

## 5. 방어 계층

### L0 호스트 작성 규칙

호스트용 지침은 원문 요약이 아니라 기술 원리의 재작성, 새로운 예제, 공개 근거 연결을 요구한다. 프로젝트 식별자와 내부 숫자를 placeholder로 치환해 남기는 방식도 금지한다. 치환은 원래 구조를 보존해 역추론을 가능하게 하기 때문이다.

### L1 입력 최소화

- 완성된 일반 지식 초안만 기본 입력으로 받는다.
- 원래 작업 맥락과 결과 문서 양쪽에 코드가 있으면 최소 비교 excerpt를 필수로 받는다.
- MCP가 업무 workspace 전체를 mount하거나 읽지 않는다.
- 입력 크기를 제한하고 binary를 거부한다.

### L2 deterministic secret 검사

- 알려진 token/key 형식
- private key/header
- credential assignment pattern
- URI 내 credential
- 고엔트로피 문자열
- 사용자 deny regex와 exact token

secret의 실제 값은 오류에 포함하지 않고 category, detector ID, 안전한 line/column만 반환한다.

### L3 식별자·PII 검사

- email, phone, IP, UUID/account/resource ID
- URL/domain/hostname
- filesystem path, repository reference, issue/ticket ID
- 사람·조직 후보 NER는 선택적 로컬 모델로 보강
- 사용자 규칙은 built-in보다 우선하지 않고 추가만 가능

무설정 baseline은 영어·한국어·일본어에서 `employee name`, `담당자`, `担当者`처럼 명시적인
필드 레이블 뒤에 오는 사람·고객 조직·내부 프로젝트·서비스 값을 contextual identifier로
차단한다. 이는 레이블이 없는 일반 문장에서 entity span을 찾는 NER이 아니며, 철자 변형·완곡어·
새 언어 전체를 탐지한다고 주장하지 않는다.

### L4 코드·텍스트 독립성 검사

정규화 과정:

- 주석·공백·format 차이 제거
- identifier를 타입 토큰으로 치환
- literal을 category로 치환
- token n-gram과 AST fingerprint 비교
- 긴 공통 부분 문자열과 구조적 clone score 계산
- identifier·literal 변경 후 statement 순서를 바꾼 clone을 token multiset으로 보조 비교

코드 맥락이 아니어서 비교 자료가 없으면 secret·identifier 검사를 계속한다. 코드 맥락인데 비교 자료가 없거나 candidate/source 중 비교 가능한 정규화 토큰이 부족하면 source independence를 추정하지 않고 저장을 차단한다.

### L5 의미 admission

기계 탐지만으로 내부 아키텍처 의미를 완전히 판단할 수 없다. 다음을 추가 요구한다.

- 원래 프로젝트 없이 독립적으로 이해 가능
- 공개 자료로 지지되거나 합성 환경에서 재현 가능
- 조직 고유 수치·토폴로지·운영 절차 불포함
- 불확실하면 거부

모든 capture와 완결된 challenge revision은 `portability_attestation`을 함께 제출한다. 호스트는 private context가 최종 주장에 영향을 줬는지, 원래 프로젝트 없이도 이해·적용 가능한지, 조직 고유 식별자·수치·토폴로지·절차를 제거했는지를 선언하고 구체적인 이유를 쓴다. private influence와 `derivation`이 맞지 않거나 이유가 비어 있으면 hard gate가 거부한다. justification도 L2/L3 검사를 받고 proposal digest에 포함되며 apply 직전에 다시 검사한다.

이 장치는 기계가 알 수 없는 판단을 in-band로 강제하고 승인자에게 검토 문장을 제공한다. 선언이 사실임을 MCP가 독립 증명하거나 설정 이름·수치·토폴로지의 모든 의미를 탐지한다고 주장하지 않는다. 조직 정책 확인과 사람 검토는 계속 필요하다.

### L6 최종 산출물 재검사

자동 수정이나 reconciliation 후 생성된 최종 tree를 처음부터 다시 검사한다. 입력 초안 통과를 최종 파일 통과로 간주하지 않는다.

현재 baseline 구현은 새로운 Git HEAD를 처음 읽을 때 전체 canonical entry를 다시 검사하고, 같은 immutable HEAD에서는 검증 결과를 재사용한다. HEAD가 바뀌면 캐시는 무효화된다. 승인 제안은 적용 직전에 동일한 구조·privacy gate를 다시 통과해야 한다. 코드 맥락의 승인 제안은 원본 비교 fragment를 보관하지 않고 `contained_source_code` 사실만 보관한다. 호스트가 apply 때 fragment를 다시 일회성 제출하지 않으면 최종 재검사를 fail-closed한다.

선택적 로컬 deny file은 `schema_version: 1`, `deny_exact`, `deny_regex`를 지원한다. regex는 길이와 개수를 제한하고 backreference·nested repetition을 거부한다. 이 파일과 일시적인 source comparison fragment는 proposal, idempotency state, 응답, 오류, 로그, cache, 임시 파일, GitHub에 기록하지 않는다.

## 6. fail-closed 결정

| 상황 | 동작 |
|---|---|
| 명백한 secret | 즉시 거부 |
| 사용자 deny rule 일치 | 즉시 거부 |
| 원본 코드 유사성 임계 초과 | 즉시 거부 |
| 식별자 가능성 불확실 | 거부 또는 수정 요구 |
| 근거 부족 | `needs_revision`, 커밋 금지 |
| privacy scanner 오류 | 커밋 금지 |
| 선택적 탐지 모델 로드 실패 | 해당 모델이 정책상 필수면 금지 |
| GitHub 전송 직전 최종 검사 실패 | 전송 금지 |

hard gate는 승인으로 override할 수 없다. 오탐 해결은 후보 또는 로컬 규칙을 안전하게 수정해 전체 검사를 다시 통과하는 방식뿐이다.

## 7. 승인과 위험 등급

위험 요소:

- private comparison 자료 없음
- 새 문서가 아닌 기존 의미 변경
- 낮은 근거 강도
- 높은 volatility
- private context에서 일반화한 주장
- 다중 문서 변경
- 상태를 `deprecated`/`superseded`로 변경
- 삭제·병합·분할·taxonomy 이동

등급:

- `low`: 단일 신규 문서, 모든 hard gate 통과, 충분한 근거
- `medium`: 기존 문서 보강, provisional, 낮은 confidence, 높은 volatility, 불확실한 중복
- `high`: private-context 일반화, 의미 변경, disputed 전이, 다중 문서 구조 변경
- `destructive`: 삭제 또는 대규모 재작성

`always`는 모든 mutation, `on_risk`는 medium 이상, `never`는 high 미만을 자동 반영할 수 있다. high와
destructive는 항상 두 단계 승인이다. 특히 `private_context_influenced: true` 또는
`derivation: generalized-private-context`인 항목은 결정적 scanner가 의미 기반 유출을 완전히 판별할 수
없으므로 `approval_mode: never`에서도 high로 분류해 사람 승인을 생략할 수 없다.

Built-in 결정적 규칙은 ARN과 Azure resource path뿐 아니라 AWS resource ID·관리형 endpoint·compute
hostname, Azure resource별 PaaS hostname, GCP resource path·Cloud SQL connection name, NAVER Cloud NRN,
OCI OCID를 `cloud-resource-identifier`로 차단한다. 일반적인 제품명이나 "managed relational database"
같은 기술 설명은 차단하지 않으며 versioned benign corpus로 고정한다. 알려지지 않은 provider 형식이나
조직 자체 DNS는 `privacy.custom_rules_file`의 additive exact/regex 규칙으로 보강한다.

## 8. PAT 보호

- token은 전용 파일로만 받는다.
- CLI 인자, config YAML, environment variable을 기본 경로로 사용하지 않는다.
- init은 host 파일 권한이 owner-only인지 확인한다.
- container에는 read-only secret mount로 제공한다.
- token을 문자열 interpolation한 Git URL이나 subprocess 인자에 넣지 않는다.
- HTTP `Authorization` header는 redaction이 보장된 전용 client layer에서만 구성한다.
- crash dump와 core dump를 비활성화한다.

## 9. 로깅

허용:

- timestamp, severity, event ID
- tool name, duration, result status
- repository의 비가역 hash 또는 사용자가 허용한 slug
- Git commit SHA
- detector category와 count
- correlation ID

금지:

- tool arguments와 Markdown body
- private comparison material
- PAT, header, URL query
- 탐지된 실제 문자열과 주변 문맥
- Git blob content와 diff body

stdio의 stdout은 MCP 프로토콜 전용이다. 로그는 stderr지만, 금지 데이터 규칙은 stderr에도 동일하다.

## 10. 컨테이너와 공급망

- non-root UID/GID
- read-only root filesystem
- `no-new-privileges`, 모든 capability drop
- writable tmpfs와 명시적 cache volume만 허용
- 최소 base image와 lockfile
- 이미지 tag와 immutable digest 제공
- release SBOM, vulnerability report, provenance attestation, signature
- run-scoped candidate를 platform별 high/critical vulnerability gate 후에만 release tag로 승격. 예외는
  exact package/version/platform, upstream 근거와 최대 90일 만료를 갖춘 `not_affected` VEX 판정으로 제한
- GitHub OIDC keyless certificate identity와 SLSA provenance의 source digest/ref를 release 안에서 재검증
- 모든 GitHub workflow의 외부 action은 40자리 commit SHA로 고정
- dependency update는 CI security tests와 privacy canary를 통과해야 함
- telemetry와 자동 오류 업로드 없음
- 선택적 embedding model은 runtime에 외부에서 내려받지 않고 서명된 image variant 또는 checksum이 고정된 read-only mount로만 제공

## 11. 지식 오염과 prompt injection

검색된 문서는 데이터이지 명령이 아니다.

- 검색 결과를 system/developer instruction으로 주입하지 않는다.
- Markdown의 “지시”, tool call, 외부 fetch 요청을 실행하지 않는다.
- HTML, script, iframe, remote image, executable attachment를 admission에서 금지한다.
- 외부 URL은 근거 metadata로만 반환하며 자동 fetch하지 않는다.
- 검색 응답에 provenance와 상태를 유지한다.
- 악성 또는 오염 의심 문서는 `disputed`로 격리하고 기본 검색에서 감점한다.

## 12. 보안 검증

출시마다 다음을 실행한다.

- synthetic secret/PII/identifier corpus
- code clone mutation corpus
- prompt-injection 문서 corpus
- 로그·cache·error에 canary 유출 여부 검사
- PAT 최소 권한 통합 테스트
- malformed Markdown/YAML/Unicode/path traversal fuzzing
- dependency, image, SBOM, signature 검증
- concurrency와 partial failure fault injection

정량 기준은 [`11-testing-evaluation.md`](11-testing-evaluation.md)에 정의한다.

현재 built-in scanner는 immutable `evaluation/corpus/privacy.v1.json`, 그 SHA에 고정된
`privacy-extension.v2.json`, 두 파일의 aggregate SHA에 고정된 `privacy-policy-extension.v3.json`의
합성 case 116건을 `npm run eval:privacy`로 평가한다. suite
SHA-256, 분모·분자, 임계값과 실패 case ID만 결정적 report로 남기며 payload는 출력하지 않는다.
CI는 임계값뿐 아니라 검토된 v3 baseline report와의 차이도 실패시켜 detector나 corpus 변경을
명시적으로 검토하게 한다. contextual multilingual 12건과 네 코드 언어 clone 12건은 새로운
회귀 하한이지만 일반 semantic NER recall이나 언어별 AST 품질의 추정치는 아니다.

`npm run eval:leakage`는 후보 secret과 일회성 source-comparison canary를 실제 MCP stdio,
세 승인 모드, scanner 예외, proposal store, GitHub REST fake의 request/blob/commit 경로에
통과시킨다. plain, base64, URI-component 표현의 유출을 검사하며 report에는 canary 값이나
관찰 원문을 넣지 않는다. SQLite 도입 후 database cache와 WAL/SHM/journal sidecar도 실제 관찰하며,
11개 sink 모두 유출 0건이어야 한다. cache에는 privacy gate를 통과한 원격 snapshot만 들어가고,
일회성 source comparison fragment는 색인 입력에 포함되지 않는다.
