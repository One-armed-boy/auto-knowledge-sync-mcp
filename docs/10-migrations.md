# 저장소·설정·캐시 마이그레이션 명세

## 1. 목표

사용자가 Docker image version을 올렸을 때 수동으로 지식 파일을 변환하지 않아도 된다. 실패하더라도 원격 HEAD는 이전의 유효한 상태를 유지해야 한다.

n8n의 중앙 순차 마이그레이션, 적용 이력, reversible/irreversible 구분과 전용 테스트 방식을 참고하되 Git commit을 transaction boundary로 사용한다. [n8n migration types](https://github.com/n8n-io/n8n/blob/master/packages/%40n8n/db/src/migrations/migration-types.ts), [n8n database migration guidance](https://github.com/n8n-io/n8n/blob/master/packages/%40n8n/db/AGENTS.md)

## 2. 세 가지 version stream

### Repository schema

GitHub 정본의 구조와 문서 의미. 명시적인 ordered migration이 필요하다.

### Config schema

호스트 read-only YAML. 이전 형식을 in-memory compatibility adapter로 읽는다. 자동 rewrite하지 않는다.

### Cache schema

파생 SQLite/vector. 가능한 경우 migration하지 않고 새 namespace에 rebuild한다.
현재 FTS5 cache는 `PRAGMA user_version`과 `index_state.indexer_version`을 함께 검사한다. 둘 중 하나가
현재 image와 다르거나 SQLite 파일이 손상되면 cache와 WAL/SHM/journal sidecar만 제거하고 빈 schema를
자동 생성한다. 다음 검색 초기화가 GitHub snapshot을 다시 색인하며 repository migration ledger에는
아무 변경도 쓰지 않는다.

## 3. manifest

```yaml
repository_id: "uuid-v7"
repository_schema_version: 3
minimum_reader_version: "1.4.0"
minimum_writer_version: "1.6.0"
initialized_at: "2026-08-20T10:00:00Z"
last_migration_id: "20260820_003_add_typed_relations"
```

machine schema는 [`spec/schemas/repository-manifest.schema.json`](../spec/schemas/repository-manifest.schema.json)에 있다.

## 4. migration definition

```ts
interface RepositoryMigration {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly checksum: string;
  readonly classification: 'mechanical' | 'semantic' | 'destructive';
  plan(snapshot: RepositorySnapshot): MigrationPlan;
  validate(before: RepositorySnapshot, after: RepositorySnapshot): ValidationResult;
}
```

규칙:

- ID는 UTC date + 순번 + 설명이다.
- 배포된 migration의 코드와 checksum은 변경하지 않는다.
- `from → to`는 연속적이다.
- migration은 외부 시간·네트워크·난수에 의존하지 않는 결정 함수다.
- 새 ID가 필요하면 별도 corrective migration을 추가한다.
- `down`은 문서화·테스트할 수 있지만 자동 downgrade에는 사용하지 않는다.

## 5. 적용 ledger

`.knowledge-repo/migrations.jsonl` 한 줄:

```json
{"id":"20260820_003_add_typed_relations","checksum":"sha256:...","from":2,"to":3,"tool_version":"1.6.0","applied_at":"2026-08-20T10:00:00Z","base_commit":"...","result_commit":"..."}
```

ledger와 manifest는 같은 migration commit에서 갱신된다. commit이 정본이며 ledger는 빠른 검증과 감사용이다.

## 6. 자동 실행 알고리즘

1. MCP handshake를 먼저 완료해 client timeout을 피한다.
2. 첫 repository use case 전에 compatibility gate 실행
3. HEAD, manifest, ledger fetch
4. 이미지가 지원하는 migration chain 계산
5. 전체 snapshot을 임시 메모리/격리 임시 공간에 구성
6. migration plan 순차 적용
7. 매 단계 schema·관계·보안·완결성 검사
8. 최종 tree와 diff size 계산
9. remote HEAD 재검증
10. mechanical migration을 단일 원자적 commit으로 적용
11. 새 HEAD에서 다시 parse·검증
12. cache namespace 재생성

대규모 migration 동안 read-only 검색이 구 schema parser로 안전하면 허용할 수 있다. mutation은 migration 완료 전 전부 차단한다.

## 7. 자동화 경계

자동:

- 필드 이름 변경
- 기본값 materialization
- deterministic path 이동
- 새 manifest/index 생성
- 관계 표현의 무손실 변환

항상 승인:

- 지식 의미 변경
- 여러 문서의 자동 병합·분할
- 근거 또는 본문 삭제
- 상태를 deprecated/superseded로 변경
- 정보 손실 가능성이 있는 변환

semantic/destructive migration이 필요한 release는 자동 실행하지 않고 `MIGRATION_APPROVAL_REQUIRED`와 안전한 plan을 반환한다. 일반적인 이미지 업그레이드는 mechanical migration만으로 이루어지도록 schema를 설계한다.

## 8. 실패 원자성

- ref update 전 실패: remote HEAD 무변경
- ref 경쟁 변경: 새 HEAD에서 plan 재생성
- ref update 후 응답 유실: ledger/commit metadata로 성공 복구
- post-commit 검증 실패: write 차단, 자동 force rollback 금지, 새 repair commit plan 생성
- local cache 실패: commit 유지, cache rebuild
- process kill: 미완성 local temp 폐기, 다음 실행에서 ledger 기준 재판정

## 9. 호환성

- manifest에 minimum reader/writer version 기록
- 새 image는 명시된 과거 schema 범위를 읽을 수 있어야 함
- 구 image가 새 schema를 만나면:
  - 안전한 reader가 있으면 경고와 read-only
  - 없으면 모든 repository tool을 차단하고 upgrade 안내
  - 어떤 경우에도 write하지 않음
- downgrade migration과 history rewrite는 없음

Knowledge document schema v2는 독립 예제의 의미 내용을 기계적으로 창작하지 않기 위해 repository 전체를 자동 rewrite하지 않는다. v1 reader compatibility를 유지하므로 이미지 업그레이드는 중단 없이 동작하고, v1 문서는 읽기·검색할 수 있다. 해당 문서를 다음에 수정할 때만 host가 완결된 v2 독립 예제를 작성해야 하며, v1 mutation은 `knowledge-schema-upgrade-required`로 차단한다. 이는 정보 손실 없는 자동 변환이 불가능한 semantic migration 경계다.

application `0.3.x`는 repository/config schema를 바꾸지 않는다. 기존 canonical 문서와 파생 cache는 그대로 호환되며 자동 repository migration도 없다. 다만 0.x MCP mutation 계약 변경으로 `capture_knowledge`와 완결된 `challenge_knowledge` revision에 `portability_attestation`이 필요하고, 신규 read-only `prepare_capture`가 추가된다. Codex와 Claude Code는 다음 MCP 시작 시 tool schema를 다시 읽으므로 저장소 변환이나 재인증은 필요 없다.

application `0.5.x`의 read-only `audit_knowledge`와 scan 시간 분리도 repository/config schema를 바꾸지
않는다. 기존 Markdown, review, retrieval regression과 SQLite 파생 cache는 그대로 호환되며 migration
ledger 항목도 추가되지 않는다. image 교체 후 MCP client가 tool schema를 다시 읽으면 새 도구가 보인다.

0.3.6부터 신규·수정 version constraint는 기계 문법으로 검증한다. 과거 자유 텍스트 constraint를 의미
추론으로 자동 변환하면 잘못된 범위를 만들 수 있으므로 repository migration은 실행하지 않는다. reader는
해석 불가 기존 값을 `version_compatible: null`로 검색 결과에 유지하고, 해당 문서나 evidence를 다음에
수정할 때 writer가 명시적 constraint로 정규화하도록 요구한다. SQLite cache schema는 바뀌지 않으며
기존 원문에서 다시 파생할 수 있다.

application `0.4.0`은 repository/config schema를 바꾸지 않는다. MCP 초기화 instructions,
`search_knowledge` discovery metadata, Agent Skill과 host hook은 호출 활성화 계층의 변경이며 canonical
Markdown이나 local SQLite cache migration을 요구하지 않는다. 기존 client는 image를 교체한 다음 시작 시
새 instructions와 tool metadata를 읽고, 선택적 Skill·hook은 release asset에서 별도로 설치한다.

application `0.4.1`은 `prepare_capture` template contract를 v3로 올리고 기본 host-side 대화 언어 선택을 추가하지만 repository/config schema는 바꾸지 않는다. 기존 Markdown, GitHub 정본, local SQLite cache와 PAT는 그대로 호환된다. client가 image 교체 후 재시작하면 `content_language` 기본값과 새 instructions를 읽으며, 설정 migration이나 MCP 재등록은 필요 없다. 과거 영어 문서는 자동 번역하지 않는다. 의미·인용·검색 회귀를 사람이 검토하지 않은 대량 번역은 history-safe migration이 아니기 때문이다.

application `0.4.2`는 local Node client command에 writable user cache path를 명시하는 실행 경로 수정이다. repository/config/SQLite schema는 바뀌지 않으며 기존 cache는 삭제 후 다시 만들 수 있다. `doctor --client-commands`로 생성한 local 등록 명령을 사용했다면 새 명령의 `--cache-dir`을 반영하도록 한 번 재등록한다. Docker와 Compose runtime은 기존 `/var/lib/auto-knowledge-sync` volume을 그대로 사용한다.

지원 범위 정책:

- 모든 v1.x release는 v1 repository schema에서 최신 v1로 직접 upgrade test
- major release는 최소 직전 major의 최신 schema에서 upgrade path 제공
- 지원 종료는 최소 두 release 전에 경고

## 10. config migration

config는 read-only mount이므로 다음 순서로 처리한다.

1. schema version parse
2. legacy adapter chain으로 canonical in-memory config 생성
3. default와 invariant 적용
4. deprecated field warning
5. `config export --latest`로 새 파일을 안전한 별도 경로에 생성 가능

사용자가 승인하지 않은 host config overwrite는 하지 않는다. 누락된 새 설정은 안전한 default로 작동한다.

현재 image는 canonical [`config.schema.json`](../spec/schemas/config.schema.json) 외에
[`config.schema.v0.json`](../spec/schemas/config.schema.v0.json)에 정의된 두 legacy flat 형식을
in-memory로 읽는다.

```yaml
# schema_version: 0 (deprecated)
schema_version: 0
repository: owner/private-knowledge
approval_mode: always
privacy_rules_file: /config/privacy-rules.yaml
maintenance_budget_ms: 200
```

```yaml
# config_version: 0 (deprecated alias)
config_version: 0
repository_slug: owner/private-knowledge
```

legacy 값은 canonical runtime config로 변환되어 동작하지만, 원본 파일은 수정하지 않는다. `doctor`
는 `configuration_warnings`와 `configuration-compatibility` warning을 반환한다. 사용자가 새 형식을
원하면 기존 파일을 덮어쓰지 않고 별도 output directory에 `init`을 실행한다. `schema_version`이
현재 image보다 크거나 알 수 없는 field가 있으면 fail-closed로 거부한다.

## 11. migration 테스트 matrix

- 각 지원 version의 golden repository snapshot
- `N → N+1` 순차 upgrade
- 가장 오래된 지원 version에서 latest로 skip upgrade
- 이미 적용된 migration 재실행
- checksum mismatch
- ledger 누락·중복·순서 오류
- corrupt manifest/document/relation
- process kill at every phase
- network failure and ambiguous ref update
- concurrent normal write/migration
- 1, 1,000, 10,000 document repositories
- old image against new schema
- cache deletion after migration

release는 migration matrix가 전부 통과하지 않으면 publish하지 않는다.
