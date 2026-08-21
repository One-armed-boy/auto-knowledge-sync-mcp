# GitHub 저장, 동시성 및 복구 명세

## 1. 저장 백엔드

v1은 GitHub.com private repository 하나만 지원한다. repository 생성과 소유권 관리는 사용자 책임이며, MCP는 지정된 repository content만 관리한다.

## 2. 인증과 권한

fine-grained PAT 설정:

- Resource owner: 대상 repository 소유자
- Repository access: `Only select repositories`, 정확히 한 곳
- Repository permissions:
  - `Contents: Read and write`
  - `Metadata: Read`는 GitHub가 제공하는 기본 read 권한
- 필요하지 않음: Administration, Actions, Issues, Pull requests, Workflows, Secrets

GitHub는 fine-grained token에서 필요한 최소 repository를 선택하도록 안내하며, Git tree 생성에는 `Contents: write`가 필요하다. REST 요청은 `X-GitHub-Api-Version: 2026-03-10`을 명시한다. [PAT 지침](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens), [Git tree 권한](https://docs.github.com/en/rest/git/trees)

init은 실제 API 호출로 다음을 검증한다.

- repository metadata read
- default branch read
- current tree read
- empty repository에서는 실제 bootstrap으로 쓰기 권한 확인
- non-empty repository에서는 기본적으로 첫 실제 mutation 전까지 쓰기 권한을 확정했다고 표시하지 않음

검증을 위해 임시 파일을 커밋했다가 삭제하는 방식은 사용하지 않는다. 사용자가 `doctor --verify-write`를 명시하면 branch를 바꾸지 않는 비민감 unreachable blob 생성으로 `Contents: write`를 확인할 수 있으며, 이 동작을 사전에 표시한다.

## 3. empty repository bootstrap

GitHub Git reference API는 branch가 없는 empty repository에 새 ref를 만들 수 없다. GitHub가 권장하는 Contents API를 사용해 최초 manifest 파일로 repository를 초기화한 뒤 Git Database API로 전체 구조를 만드는 두 번째 원자적 commit을 수행한다. [Git database 가이드](https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database)

bootstrap 순서:

1. repository가 정말 empty인지 다시 확인
2. `PUT /contents/.knowledge-repo/bootstrap.lock`으로 최초 commit
3. 생성된 HEAD를 기준으로 전체 초기 tree 생성
4. bootstrap lock을 제거하고 manifest, schema, INDEX, policy와 eval placeholder를 한 commit으로 추가
5. 중간 종료 후 lock만 존재하면 같은 repository ID와 초기화 계획으로 재개

비어 있지 않은 저장소는 충돌 파일을 검사하고, 관리 경로 밖의 기존 파일을 자동 삭제하지 않는다. 관리 경로가 이미 다른 용도로 쓰이면 초기화를 거부한다.

## 4. 원자적 다중 파일 commit

일반 쓰기 알고리즘:

1. `GET ref`로 `base_commit_sha` 획득
2. base commit/tree와 필요한 blobs 읽기
3. 메모리의 repository model에서 변경 tree 계산
4. 전체 tree에 admission·relation·schema 검사
5. 지식 문서와 새·수정 evidence card 및 challenge review의 변경 파일별 blob 생성
6. base tree 위에 새 tree 생성
7. parent가 base commit인 commit 생성
8. remote ref가 아직 base인지 다시 확인
9. `force=false`로 ref 갱신
10. ref가 새 commit을 가리키는지 확인

GitHub의 tree 변경은 commit을 생성하고 branch reference를 갱신해야 비로소 repository에 반영된다. [Git trees API](https://docs.github.com/en/rest/git/trees)

blob과 tree object가 orphan으로 남는 것은 정본 변경이 아니다. ref 갱신 전 실패하면 사용자 repository의 보이는 HEAD는 변하지 않는다.

## 5. 낙관적 동시성

ref update가 non-fast-forward로 실패하거나 HEAD가 달라지면:

1. 새 HEAD를 fetch
2. 같은 ID·경로·관계가 바뀌었는지 분석
3. 독립적인 신규 문서면 새 tree에서 최대 2회 자동 재계산
4. 같은 문서 또는 의미 관계가 바뀌었으면 `HEAD_CONFLICT`
5. 사용자의 승인 대상 diff를 새 HEAD 기준으로 다시 생성

자동 text merge는 하지 않는다. 지식 문서의 syntactic merge가 semantic correctness를 보장하지 않기 때문이다.

## 6. commit 규약

```text
knowledge(capture): add optimistic concurrency mechanism

Entry-IDs: 0198cafe-...
Evidence-IDs: 0198cafe-...
Review-IDs: 0198cafe-...
Operation-ID: <uuid>
Schema-Version: 1
Tool-Version: 1.2.0
Risk-Level: low
```

규칙:

- commit 한 개는 하나의 논리 작업이다.
- 지식 문서가 새 근거를 참조하면 두 파일은 같은 commit에 있어야 하며 dangling evidence reference를 허용하지 않는다.
- disputed 전이·해결은 해당 challenge review와 같은 commit에 있어야 한다.
- retrieval regression case는 변경 entry와 같은 commit에 있어야 하며 commit message의
  `Regression-Case-IDs`에 식별자만 기록한다.
- author/committer는 사용자 설정 또는 명시적인 MCP bot identity다.
- 업무 프로젝트, client, ticket 이름을 message에 넣지 않는다.
- idempotency metadata는 비밀이 아닌 random ID와 digest만 포함한다.
- GPG commit signing은 v1 필수가 아니며 후속 확장점이다.

## 7. 직접 커밋 정책

v1은 PR을 생성하지 않는다. 검토는 MCP의 proposal/diff 단계에서 수행한다.

- 승인된 변경은 configured branch에 직접 commit
- force push 금지
- branch deletion 금지
- Git history rewrite 금지
- GitHub Actions workflow 파일 생성·수정 금지
- 관리 경로 밖 파일 변경 금지

구성된 branch에 PR 필수, 서명 필수 또는 PAT가 충족할 수 없는 ruleset이 적용되어 있으면 MCP가 이를 우회하거나 repository 설정을 바꾸지 않는다. `doctor`는 직접 commit 불가를 보고하고 사용자가 같은 repository 안의 전용 writable branch를 지정하도록 안내한다. v1은 branch protection을 우회하기 위해 권한을 확대하지 않는다.

## 8. 삭제와 롤백

- 지식 제거는 기본적으로 `deprecated` 또는 `superseded` 상태 전이다.
- 실제 파일 삭제는 destructive operation이며 항상 명시 승인한다.
- rollback은 과거 SHA로 ref를 되돌리는 방식이 아니라 inverse change를 담은 새 commit이다.
- 이후 변경이 과거 변경에 의존하면 단순 revert 대신 영향 분석과 forward repair를 제안한다.
- rollback 후 전체 schema, relation, INDEX와 search regression을 다시 검증한다.

`maintain_knowledge(mode=repair-plan)`은 되돌릴 target commit을 현재 HEAD의 조상으로 확인한 뒤
target의 단일 부모 snapshot, target snapshot, 현재 snapshot을 비교한다. 비교 대상은 knowledge,
evidence, challenge review, retrieval regression case의 canonical ID와 내용 digest이며, 응답에는
원문 대신 변경·의존 artifact ID만 반환한다.

- target 이후 같은 artifact가 바뀌지 않았고 새 의존성이 없으며 삭제가 필요하지 않으면 `revert`
- 이후 수정·relation/evidence/review/regression 의존성 또는 물리 삭제 요구가 있으면 `forward-repair`
- root/merge/non-ancestor commit 또는 200 commit ancestry 한도 초과는 blocker
- 두 전략 모두 현재 HEAD에서 시작하는 새 non-force atomic commit만 허용
- planner 자체는 read-only이며 의미 내용이나 inverse 문서를 자동 작성하지 않음

## 9. 재시도와 불확실한 성공

network timeout이 commit/ref update 이후 발생할 수 있다. 즉시 같은 쓰기를 반복하지 않는다.

1. idempotency key를 가진 최근 commit 조회
2. 현재 ref와 proposed commit 비교
3. 반영됐으면 기존 성공 결과 복구
4. 반영되지 않았고 HEAD가 그대로면 재시도
5. HEAD가 다르면 concurrency 경로 진입

retry:

- 429: `Retry-After`/rate-limit reset 준수
- 5xx/network: bounded exponential backoff + jitter
- 401/403/404/422: 자동 반복하지 않고 분류

## 10. 로컬 동기화와 복구

캐시 identity:

```text
SHA256(repository-node-id | branch | commit-SHA | repo-schema | indexer-version | embedding-model-version)
```

시작 시:

- manifest와 HEAD 확인
- 동일 identity 캐시가 있으면 재사용
- 이전 HEAD 캐시가 있으면 changed paths만 증분 적용
- 검증 불가능하거나 schema/model이 다르면 격리 후 재생성

복구 시험은 cache volume을 삭제한 빈 컨테이너가 GitHub만으로 동일한 검색 문서 수, ID, 관계, 상태를 재생성하는지 확인한다.

## 11. API 제한과 크기

- 단일 문서·근거 파일 크기 상한을 둔다. v1 기본은 512KiB다.
- mutation 하나의 변경 파일 기본 상한은 100개다. 초과 시 batch migration/maintenance 경로를 사용한다.
- repository 전체 크기와 API rate budget을 `repository_status`에 표시한다.
- 큰 tree는 GitHub API의 truncated 응답을 신뢰하지 않고 subtree 단위로 조회한다.
