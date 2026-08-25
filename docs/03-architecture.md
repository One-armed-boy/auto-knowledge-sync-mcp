# 시스템 아키텍처

## 1. 컨텍스트와 신뢰 경계

```text
┌──────────────────────────────────────────────────────────┐
│ Host: Codex / Claude Code                                │
│ - 업무 문맥 보유                                         │
│ - 지식 판단·작성                                         │
│ - 외부 공식 자료 검증                                    │
│ - 선택적 서브에이전트                                    │
└───────────────────────┬──────────────────────────────────┘
                        │ local stdio / JSON-RPC
                        ▼
┌──────────────────────────────────────────────────────────┐
│ Local Docker MCP                                         │
│ - 입력·출력 계약                                         │
│ - 프라이버시·완결성·근거 게이트                          │
│ - 중복·충돌·위험 판정                                    │
│ - GitHub adapter                                         │
│ - 파생 검색 인덱스                                       │
│ - migration runner                                      │
└───────────────┬───────────────────┬──────────────────────┘
                │ HTTPS             │ local named volume
                ▼                   ▼
┌──────────────────────────┐  ┌────────────────────────────┐
│ Private GitHub repository│  │ Disposable cache          │
│ ONLY durable knowledge   │  │ repo/branch + HEAD/version│
└──────────────────────────┘  └────────────────────────────┘
```

MCP 컨테이너는 임의 웹사이트를 조회하지 않는다. 외부 최신 자료 검색은 이미 사용자 문맥을 가진 호스트 LLM의 책임이며, MCP의 네트워크 목적지는 GitHub API로 제한한다.

## 2. 책임 분리

### 호스트 LLM

- 비자명한 기술 조사·설계·troubleshooting 초기에 read-only 지식 검색
- 검색 결과의 상태·version·근거 확인과 최신 공개 자료 재검증
- 지식 후보 식별
- 완결된 Markdown 작성
- 공개 근거 검색과 내용 판단
- 새로운 예제 설계
- MCP가 반환한 누락·충돌을 보완
- 사용자 승인 확인 후 `apply_proposal` 호출

MCP server instructions가 최소 read-first 규칙을 전달하고, 선택적 Agent Skill과 client별 advisory hook이 긴 세션에서 이를 재노출한다. 이 활성화 계층은 도구 호출을 강제하거나 원본 세션·query·지식 본문을 저장하지 않는다. write lane의 완결성·privacy gate는 read lane과 독립적이다.

작성 언어도 호스트 경계에서 결정한다. 기본 `auto`는 마지막 실질적인 사용자 메시지의 언어를 사용하고 명시적 사용자 요청을 우선한다. MCP는 대화 transcript나 별도 언어 모델을 받지 않으며, 선택된 언어로 완성된 payload만 검사한다. canonical heading과 enum 같은 기계 구조는 locale에 무관하게 고정한다.

### MCP

- 스키마와 구조 검증
- 보안·프라이버시 hard gate
- 원본과 예제의 유사성 검사
- 저장소 동기화, 검색, 중복·충돌 탐지
- 승인 정책과 위험 분류
- 원자적 Git commit과 마이그레이션
- 로컬 파생 인덱스 관리

### GitHub

- 지식, 근거, challenge, 평가 자료의 SSOT
- 변경 감사 이력
- 복구 기준

## 3. 논리 컴포넌트

```text
MCP transport
  └─ Tool handlers
      └─ Application use cases
          ├─ Capture / Challenge / Maintenance
          ├─ Search / Read / Status
          └─ Migration gate
              ├─ Domain policies
              │   ├─ Admission
              │   ├─ Privacy
              │   ├─ Lifecycle
              │   └─ Risk
              └─ Ports
                  ├─ KnowledgeRepository
                  ├─ SearchIndex
                  ├─ PrivacyScanner
                  ├─ ProposalStore
                  ├─ Clock / IdGenerator
                  └─ Diagnostics
```

어댑터:

- `GitHubKnowledgeRepository`: REST Git Database API
- `SqliteSearchIndex`: FTS5, metadata, typed edges
- `LocalVectorIndex`: 선택적, 버전이 고정된 로컬 모델
- `LayeredPrivacyScanner`: 패턴, entropy, PII, deny rules, similarity
- `InMemoryProposalStore`: 승인 대기 제안, TTL 적용

도메인 계층은 MCP SDK, GitHub, SQLite, Docker를 import하지 않는다. 저장소와 검색 백엔드는 port를 통해 교체할 수 있어야 한다.

## 4. 쓰기 상태 머신

```text
RECEIVED
  → NORMALIZED
  → PRIVACY_CHECKED
  → ADMISSION_CHECKED
  → RECONCILED_WITH_HEAD
  → PROPOSED
      ├─ REJECTED
      ├─ APPROVAL_REQUIRED → EXPIRED
      └─ APPROVED
          → HEAD_REVALIDATED
          → COMMITTED
          → INDEXED
```

불변식:

- `PRIVACY_CHECKED` 이전 데이터는 로그·디스크·응답 diff에 남지 않는다.
- `COMMITTED` 이전에는 성공으로 응답하지 않는다.
- `INDEXED` 실패는 commit을 되돌리지 않는다. 캐시를 stale로 표시하고 재생성한다.
- 동일 idempotency key와 동일 입력 digest는 같은 commit 결과를 반환한다.
- 동일 key에 다른 digest가 오면 충돌 오류다.

## 5. 읽기 상태 머신

```text
request
  → ensure repository compatibility
  → fetch/verify current HEAD
  → incrementally sync index if needed
  → execute lexical/filter/relation retrieval
  → optional vector fusion
  → apply lifecycle/staleness policy
  → add contradictions and caveats
  → bounded response
```

## 6. 프로세스와 데이터 수명

| 데이터 | 위치 | 수명 | 정본 여부 |
|---|---|---:|---|
| 원본 비교 자료 | 프로세스 메모리 | 단일 호출 | 아니오, 영속 금지 |
| 승인 대기 제안 | 프로세스 메모리 | 기본 24시간 | 아니오 |
| FTS/관계/벡터 인덱스 | Docker volume | 버전 일치 동안 | 아니오 |
| 동기화 metadata | Docker volume | 캐시와 동일 | 아니오 |
| 설정 | 호스트 파일, read-only mount | 사용자 관리 | 지식 정본 아님 |
| PAT | 호스트 secret file, read-only mount | 사용자 관리 | 비밀 |
| 지식·근거·평가 | GitHub private repo | 영속 | 예 |

## 7. 기술 스택

- TypeScript, ESM, strict mode
- 지원 중인 Node.js LTS를 이미지 digest로 고정
- `@modelcontextprotocol/server` v2, `serveStdio`
- Zod 기반 tool contract
- GitHub REST API client
- SQLite FTS5
- 선택적 ONNX 호환 로컬 embedding adapter
- YAML 설정, JSON Schema 명세
- 비-root multi-stage Docker image

공식 MCP TypeScript SDK의 stdio transport는 stdout을 프로토콜 전용으로 사용하므로 모든 로그는 stderr 또는 로컬 진단 sink로 보낸다. [공식 stdio 가이드](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/stdio.md)

## 8. 패키지 경계 제안

```text
src/
  domain/
  application/
  ports/
  adapters/
    github/
    search/
    security/
    config/
  mcp/
  migrations/
  cli/
  composition-root.ts
```

의존 방향은 `mcp/adapters → application → domain/ports`다. `domain`은 외부 패키지의 구체 타입을 노출하지 않는다.

## 9. 실패 처리 원칙

- 인증·권한·스키마 오류는 재시도하지 않고 정확한 조치와 함께 반환한다.
- 네트워크 429·5xx는 GitHub의 지시를 존중하는 제한된 지수 backoff를 사용한다.
- 쓰기 결과가 불명확하면 HEAD와 idempotency metadata를 조회해 확인한 뒤 재시도한다.
- 보안·완결성 거부는 자동 완화하지 않는다.
- 캐시 오류는 캐시 격리 후 재생성한다.
- 예상하지 못한 오류에도 원문이나 PAT를 포함하지 않는 correlation ID만 반환한다.
