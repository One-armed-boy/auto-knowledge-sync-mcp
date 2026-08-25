# MCP API 명세

## 1. 공통 규칙

서버 이름의 작업 기본값은 `auto-knowledge-sync`다. 모든 도구는 JSON 입력을 받고 MCP structured content와 사람이 읽을 수 있는 짧은 요약을 함께 반환한다.

### 발견과 호출 지침

초기화 응답의 `instructions`는 full tool schema가 지연 로딩되는 호스트에서도 먼저 보이는 짧은 계약이다. 기술 조사, 설계 결정, dependency·version 선택, troubleshooting에서 저장된 지식이 영향을 줄 수 있으면 `search_knowledge`를 조기에 호출하도록 안내한다. 검색 실패나 무결과는 주 작업을 차단하지 않으며, 결과는 최신 권위가 아닌 prior knowledge이므로 변동 가능한 주장은 현재의 권위 있는 공개 출처로 다시 확인한다.

Claude Code에는 `search_knowledge` 하나만 `_meta["anthropic/alwaysLoad"]: true`로 노출한다. 이는 발견성 최적화이지 보안·정확성 계약이 아니며 다른 MCP client의 동작을 전제하지 않는다. 쓰기는 별도 흐름으로 유지하고 완결 문서가 아닌 candidate note는 받지 않는다.

### 공통 요청 메타데이터

```json
{
  "request_id": "optional caller UUID",
  "idempotency_key": "required for mutations",
  "expected_head": "optional Git commit SHA"
}
```

- mutation의 `idempotency_key`는 필수다.
- 같은 key와 같은 canonical input digest는 같은 결과를 반환한다.
- 같은 key와 다른 digest는 `IDEMPOTENCY_CONFLICT`다.
- `expected_head`가 현재 HEAD와 다르면 쓰기 전에 reconciliation을 다시 수행한다.

### 공통 성공 envelope

```json
{
  "ok": true,
  "status": "completed",
  "request_id": "...",
  "repository": {
    "slug": "owner/repo",
    "branch": "main",
    "head": "commit-sha"
  },
  "warnings": [],
  "data": {}
}
```

### 공통 실패 envelope

```json
{
  "ok": false,
  "status": "rejected",
  "request_id": "...",
  "error": {
    "code": "PRIVACY_REJECTED",
    "message": "Candidate contains blocked material",
    "retryable": false,
    "remediation": "Rewrite the candidate without the flagged category",
    "details": []
  }
}
```

오류 응답은 PAT, 원문, 탐지된 실제 secret을 반복하지 않는다. 탐지 내용은 category와 안전한 위치 정보만 반환한다.

## 2. `search_knowledge`

목적: 정본의 파생 인덱스를 이용해 관련 지식, 반례와 대안을 찾는다.

이 도구는 read-only다. 비자명한 기술 조사·설계·버전 판단·트러블슈팅의 초기에 호출하되, trivial edit나 저장된 지식이 결과에 영향을 줄 수 없는 작업에는 호출하지 않는다.

입력:

```json
{
  "query": "How should optimistic concurrency prevent lost updates?",
  "intent": "explain",
  "limit": 8,
  "statuses": ["verified", "provisional", "disputed"],
  "knowledge_types": [],
  "version_context": [{"system": "generic", "version": "current"}],
  "include_contradictions": true,
  "include_deprecated": false,
  "retrieval_mode": "auto",
  "token_budget": 4000
}
```

제약:

- `query`: 1~2,000자
- `intent`: `explain | decide | troubleshoot | verify | explore`
- `limit`: 1~20, 기본 8
- `retrieval_mode`: `auto | lexical | hybrid | relation`
- `hybrid`는 벡터 기능이 비활성화되면 lexical로 안전하게 축소되고 warning을 반환한다.

결과 항목:

```json
{
  "entry_id": "...",
  "title": "...",
  "knowledge_type": "mechanism",
  "snippet": "...",
  "score": 0.82,
  "status": "verified",
  "confidence": "high",
  "volatility": "medium",
  "verified_at": "2026-08-20T10:00:00Z",
  "stale": false,
  "stale_reason": null,
  "version_compatible": null,
  "version_reason": null,
  "why_retrieved": ["lexical:fts5-bm25", "section:How it works"]
}
```

현재 구현은 SQLite FTS5 lexical baseline이다. `version_context`가 주어지면 호환되지 않음이
확정된 문서만 결과에서 제외하고 `warnings`에 그 사실을 남긴다. 과거 버전에서 저장된 해석 불가
constraint는 결과를 숨기지 않고 `version_compatible: null`,
`version_reason: version:unknown-constraint:<system>`으로 반환하며 정규화·외부 검증 경고를 함께 준다.
오래된 결과는 `stale`/`stale_reason`으로 표시되며,
`include_deprecated=true`일 때만 deprecated/superseded 후보를 추가한다.

lexical 상위 결과를 seed로 한 1-hop 관계 결과는 본문 순위와 섞지 않고 별도 lane으로 반환한다.

```json
{
  "relation_lanes": {
    "contradictions": [
      {
        "entry_id": "...",
        "seed_entry_id": "...",
        "relation_type": "contradicts",
        "direction": "outbound",
        "lane": "contradictions"
      }
    ],
    "alternatives": [],
    "related": []
  },
  "relation_result_count": 1,
  "retrieval_mode_requested": "auto",
  "retrieval_mode_effective": "lexical+relation"
}
```

`include_contradictions=false`는 contradiction lane을 확장 전에 차단한다. `retrieval_mode=lexical`은
관계 확장을 생략하고, `hybrid`는 vector adapter가 아직 없으므로 lexical+relation으로 축소하면서
warning을 반환한다. vector `score_components`는 해당 adapter가 평가를 통과할 때 추가한다.

검색 결과가 비어도 `ok: true`다. 응답은 “저장소에 관련 결과가 없음”만 뜻하며 사실의 부재를 뜻하지 않는다.

## 3. `get_knowledge`

목적: ID로 정본 문서와 신뢰·관계·변경 정보를 읽는다.

입력:

```json
{
  "entry_id": "uuid",
  "include": ["body", "evidence", "reviews", "relations", "revision_summary"],
  "at_commit": null
}
```

- 기본은 현재 HEAD다.
- `at_commit`은 감사와 과거 이력 비교용 read-only 기능이다.
- 원문 Git diff 전체 대신 구조화된 revision summary를 기본 반환한다.

## 4. `prepare_capture`

목적: 저장이나 원격 접근 없이 `capture_knowledge`의 완전한 입력 skeleton을 한 번에 만든다. 첫 호출에서 필수 필드와 섹션을 오류로 하나씩 발견하지 않게 하는 read-only 도구다.

입력:

```json
{
  "title": "Optimistic concurrency for repository writes",
  "knowledge_type": "mechanism",
  "verification_basis": "mixed-public-and-synthetic",
  "private_context_influenced": false,
  "contained_source_code": false,
  "example_kind": "conceptual",
  "content_language": "auto"
}
```

결과는 UUIDv7, timestamp, 순서가 고정된 본문 13개 섹션, verification basis에 맞는 evidence card, `source_context`, `portability_attestation`를 포함하는 `capture_payload`다. `persisted: false`, `canonical: false`, `next_tool: capture_knowledge`를 명시한다. `{{...}}` 표식은 호스트가 채워야 하며 하나라도 남으면 admission gate가 거부한다. `version_scope`에는 `>=1.0` 기계 문법 예시가 포함된다. 적용 시스템과 범위로 바꾸거나 진정으로 버전 독립적인 경우 배열을 비운다.

`content_language` 기본값 `auto`는 MCP 서버가 대화를 읽는다는 뜻이 아니다. 호스트 LLM이 마지막 실질적인 사용자 메시지의 언어를 감지해 모든 사람이 읽는 title·claim·attestation·본문을 그 언어로 채운다. 특정 문서만 다른 언어로 작성할 때는 `ko`, `en`, `ja`, `ko-KR` 같은 BCP 47 태그를 전달한다. 명시적인 사용자 언어 요청이 자동 감지나 전달된 태그보다 우선한다. canonical section heading, enum, ID, version constraint, code identifier는 번역하지 않는다.

응답의 `authoring_language`는 `mode: current-conversation | explicit`, 선택값, 고정 구조 정책을 반환한다. 언어 감지를 위해 대화 transcript를 tool input이나 원격 저장소에 넣지 않는다. 자연어는 코드·제품명과 섞이므로 admission gate가 언어를 확률적으로 추정해 차단하지 않고, server instructions·tool schema·Agent Skill의 host authoring 계약으로 집행한다.

`prepare_capture`는 초안을 SSOT에 넣지 않는다. 세션에서 가치 있는 결론이 안정된 즉시 호출하고, 가능한 호스트에서는 반환된 skeleton 작성만 서브에이전트에 맡길 수 있다. `provisional` skeleton도 완결성 요구는 동일하며 상태는 검증 확실성만 나타낸다.

## 5. `capture_knowledge`

목적: 새 문서 또는 기존 문서 보강 제안을 검사하고 승인 정책에 따라 반영한다.

입력:

```json
{
  "idempotency_key": "uuid",
  "entry": {
    "frontmatter": {},
    "markdown_body": "..."
  },
  "evidence": [
    {
      "frontmatter": {
        "schema_version": 1,
        "id": "uuid-v7",
        "title": "Two-writer conditional update experiment",
        "evidence_type": "reproducible-experiment",
        "created_at": "2026-08-20T10:00:00Z",
        "updated_at": "2026-08-20T10:00:00Z",
        "version_scope": [{ "system": "generic", "constraint": "all versions" }],
        "supports_claims": ["A complete technical claim supported by this experiment."],
        "environment": [{ "system": "synthetic store", "constraint": "1" }],
        "result": "passed"
      },
      "markdown_body": "# Two-writer conditional update experiment\n\n## Problem\n..."
    }
  ],
  "source_context": {
    "contained_source_code": true,
    "private_comparison_fragments": []
  },
  "portability_attestation": {
    "private_context_influenced": false,
    "independent_of_source_context": true,
    "organization_specific_facts_removed": true,
    "justification": "The claims are fully established by public documentation and a fresh synthetic example that contains no source-environment fact."
  },
  "expected_head": null
}
```

`evidence`는 URL 나열이 아니라 완결된 canonical evidence card 배열이다. 기존 카드 ID는 배열에 다시 보내지 않아도 되지만 현재 HEAD에 실제로 존재해야 한다. 새 카드와 수정 카드는 지식 문서가 참조해야 하며, 두 파일은 하나의 Git commit에 원자적으로 반영된다. `regression_cases`를 보내면 query·기대/금지 entry·filter가 같은 commit에 저장되고, case target은 이번에 변경되는 entry여야 한다. 승인 proposal digest와 idempotency fingerprint에는 카드와 regression case 전체 내용이 포함된다.

새 `entry`와 수정본은 knowledge document `schema_version: 2`를 사용한다. 원격의 v1 문서는 읽기·검색할 수 있지만 mutation 입력으로 제출하면 완결된 v2 독립 예제로 갱신할 때까지 거부된다.

`entry.frontmatter.version_scope`, evidence `version_scope`, 재현 evidence `environment`의 constraint는
`all versions | * | 8.4.0 | >=8.0 | ^8.0 | ~8.4 | 8.x | 8.4.x` 형태만 허용한다. 해석할 수 없는
산문은 저장 후 조용히 검색에서 빠지지 않도록 mutation 입력 단계에서 즉시 거부한다.

`source_context`:

- `contained_source_code`는 필수이며 호스트가 현재 작업 맥락을 기준으로 설정한다.
- 원래 맥락과 결과 문서 양쪽에 코드가 있으면 `private_comparison_fragments`가 필수다.
- 비교 자료가 없으면 `SOURCE_COMPARISON_REQUIRED`로 저장을 차단한다.
- 단일 호출 메모리에서만 사용한다.
- response, log, proposal, cache, GitHub에 포함하지 않는다.
- 기본 총량 한도 200KiB다.
- 원래 맥락에 코드가 없으면 빈 배열이 허용되며 일반 secret·identifier·유사성 검사는 계속한다.
- MCP는 호스트가 거짓으로 `contained_source_code: false`를 선언하는 것을 독립적으로 증명할 수 없으므로 client instruction과 사용자 승인도 방어선으로 유지한다.

`portability_attestation`:

- 모든 capture에 필수다. 단순 checkbox가 아니라 40~1,000자의 구체적 justification을 요구한다.
- `independent_of_source_context`와 `organization_specific_facts_removed`는 반드시 `true`여야 한다.
- 사내·개인 private context가 최종 주장에 실질적으로 영향을 줬으면 `private_context_influenced: true`와 `derivation: generalized-private-context`가 함께 있어야 한다.
- 계기만 private context에서 얻었더라도 최종 주장과 근거가 공개 자료 또는 새 합성 재현으로 독립 완결됐다면 `private_context_influenced: false`이고 evidence basis에 해당하는 derivation을 쓴다.
- justification 자체도 privacy scan, proposal digest, apply 직전 재검사에 포함되며 승인 화면의 `safe_diff.portability_review`에 표시된다. canonical GitHub 문서에는 별도 metadata로 저장하지 않는다.
- 이 선언은 모델이 알아서 의미 기반 기밀을 완벽하게 탐지한다는 보장이 아니다. 호스트에게 판단을 명시적으로 일으키고 승인자에게 검토 대상을 제공하는 강제 장치다.

가능 결과:

- `committed`: 낮은 위험이며 정책상 자동 반영
- `approval_required`: 제안과 안전한 diff 반환
- `rejected`: hard gate 실패
- `needs_revision`: 완결성·근거 보완 가능
- `reconciliation_required`: 기존 문서 갱신·병합 여부를 호스트가 결정해야 함

형식 검증에 실패하면 remediation은 `prepare_capture`를 호출해 한 번에 skeleton을 받도록 안내한다. 응답은 누락 category와 안전한 path만 반환하며 민감한 입력을 되풀이하지 않는다.

## 6. `challenge_knowledge`

목적: 기존 문서의 특정 주장에 최신 근거, 반례 또는 범위 수정을 제안한다.

입력:

```json
{
  "idempotency_key": "uuid",
  "target_entry_id": "uuid",
  "challenge": {
    "review": {
      "frontmatter": {
        "schema_version": 1,
        "id": "review-uuid-v7",
        "review_type": "challenge",
        "title": "Challenge to version-specific behavior",
        "target_entry_id": "uuid",
        "status": "open",
        "resolution": "mark-disputed",
        "affected_sections": ["How it works"],
        "evidence_ids": ["evidence-uuid-v7"],
        "created_at": "2026-08-20T12:00:00Z",
        "updated_at": "2026-08-20T12:00:00Z"
      },
      "markdown_body": "# Challenge to version-specific behavior\n\n## Challenge summary\n..."
    },
    "evidence": []
  },
  "revised_entry": null,
  "portability_attestation": null,
  "expected_head": null
}
```

`proposed_resolution`:

- `confirm-existing`
- `revise`
- `narrow-scope`
- `mark-disputed`
- `deprecate`
- `supersede`

근거만으로 판정할 수 없으면 완결된 open challenge review와 `disputed` 전이 제안을 만든다. 해소할 때는 기존 open review의 같은 ID를 `resolved`로 갱신한다. challenge revision은 기존 evidence ID를 제거할 수 없고, review·entry·새 evidence는 같은 commit에 저장된다. MCP가 review 본문이나 사실 판정을 창작하지 않는다.

`revised_entry`가 있으면 capture와 같은 `portability_attestation`이 필수다. 개정안이 없어서 `needs_revision`만 받는 탐색 호출에서는 `null`이 허용된다.

## 7. `apply_proposal`

목적: 앞선 도구가 만든 승인 대기 제안을 정확히 적용한다.

입력:

```json
{
  "proposal_id": "opaque-id",
  "proposal_digest": "sha256:...",
  "idempotency_key": "uuid",
  "expected_head": "sha",
  "source_context": {
    "contained_source_code": true,
    "private_comparison_fragments": ["ephemeral original-context excerpt"],
    "purpose": "source-independence-check"
  }
}
```

규칙:

- proposal 기본 TTL은 24시간이다. 프로세스 재시작 시 메모리 proposal은 TTL과 무관하게 사라진다.
- digest가 다르거나 TTL이 지나면 거부한다.
- single-entry proposal digest는 승인 대상인 정제된 content와 계산된 risk에 결합하며 base HEAD에는 결합하지 않는다. 응답의 `proposal_digest_scope`는 `single-entry-content-and-risk-v1`이다.
- 원격 HEAD가 바뀌면 기존 proposal을 적용하지 않고 최신 HEAD에서 재생성한다. content와 risk가 같으면 digest도 같으므로 기존 사람 승인을 재사용할 수 있고, risk가 달라지면 새 승인이 필요하다.
- 동일 작업을 재생성할 때 idempotency key도 그대로 재사용할 수 있다. 서버는 같은 content의 오래된 메모리 proposal을 폐기하고 최신 base HEAD의 새 proposal ID를 반환한다.
- `base_head`와 apply의 `expected_head`는 digest와 별개의 optimistic-concurrency 조건이다. apply 직전 admission, evidence graph, privacy, portability와 managed path 검사를 최신 snapshot에서 모두 다시 수행한다.
- canonical managed path 충돌은 proposal을 반환하기 전 read-only preflight에서 검사하고 apply 직전에도 다시 검사한다.
- 제안에는 정제된 결과와 diff만 남는다. private comparison material은 남지 않는다.
- 최초 요청이 코드 맥락이었다면 `safe_diff.source_comparison_required_on_apply`가 `true`다. 이 경우 호스트는 `source_context`를 apply에 다시 제출해야 하며 누락하면 fail-closed한다.
- apply의 `source_context`는 일회성 최종 재검사 입력이다. proposal digest, idempotency state, 응답, 로그, cache, GitHub에 넣지 않는다. 코드 맥락이 아니면 필드를 생략한다.
- 사용자 승인의 진위는 호스트의 도구 승인 UX와 두 단계 호출로 확보한다. MCP는 사람을 가장한 호출을 암호학적으로 구분할 수 없음을 문서화한다.

## 8. `maintain_knowledge`

목적: 저장소 건강도를 분석하거나 명시적인 구조 변경 제안을 검증한다.

입력 예시:

```json
{
  "mode": "scan",
  "scope": {"entry_ids": [], "knowledge_types": []},
  "checks": ["stale", "duplicate", "broken-relations", "taxonomy"],
  "budget_ms": 200,
  "transformation": null,
  "structural_change": null,
  "repair": null,
  "plan_digest": null,
  "structural_transformation": null,
  "idempotency_key": null
}
```

`mode`:

- `scan`: read-only, 제한된 유지보수 후보 반환
- `plan`: merge/split/reclassify/deprecate의 graph·evidence·review·검색 노출 impact 반환
- `propose`: 호스트가 작성한 merge/split/reclassify/deprecate transformation 검증
- `repair-plan`: target commit의 부모·현재 HEAD를 비교해 `revert` 또는 `forward-repair` 영향 계획 반환

구조 변경은 항상 `approval_required`다. `scan`은 재현 가능한 metadata에서 후보를 파생하며 로컬 영속 큐를 만들지 않는다.
`scope.entry_ids`와 `scope.knowledge_types`는 교집합으로 적용한다. 기본 check는 `stale`, exact normalized
`duplicate` title, `broken-relations`, `taxonomy`(tag 누락)다. 결과는 entry ID, reason, 그리고 duplicate의
관련 entry ID만 포함하며 제목·본문·근거 원문을 반복하지 않는다. `budget_exhausted=true`이면 결과는
`partial`이고 재호출해야 한다. scan은 read-only로 malformed relation을 진단할 수 있지만, 그 snapshot은
검색·mutation 경로에서 계속 fail-closed다.

`search_knowledge`, `get_knowledge`, mutation, `repository_status` 응답에는 별도의
`inline_maintenance` metadata가 포함된다. 이는 현재 검증된 HEAD의 frontmatter에서만 파생한
호출 기반 health hint이며 후보 ID·이유·관련 ID, index freshness, 검사 시간과 200ms budget 상태를
반환한다. 본문이나 private fragment는 포함하지 않는다. 같은 HEAD에서는 프로세스 메모리의
일시적 metadata를 재사용하고, HEAD 변경 시 교체한다. 이 캐시는 영속 저장소가 아니며 GitHub
canonical tree를 대체하지 않는다.

`repair-plan`은 다음처럼 호출한다.

```json
{
  "mode": "repair-plan",
  "repair": {
    "target_commit": "<commit-sha>",
    "strategy": "auto"
  }
}
```

`strategy`는 `auto | revert | forward-repair`다. planner는 target commit이 현재 HEAD의 조상인지
최대 200개 commit 범위에서 확인하고, target의 단일 부모 snapshot과 현재 snapshot의 managed
artifact를 비교한다. target 이후 같은 artifact가 수정됐거나 새 relation/evidence/review/regression
의존성이 생겼거나 inverse가 실제 파일 삭제를 요구하면 `forward-repair`를 추천한다. 명시적으로
요청한 `revert`가 이 조건을 위반하면 `ready_for_proposal=false`와 `revert_blockers`를 반환한다.

결과에는 artifact ID와 action만 들어가며 과거 본문·commit message·diff 원문은 반환하지 않는다.
planner는 branch ref를 이동하거나 commit을 생성하지 않는다. 실제 복구는 현재 HEAD를 base로 하는
완결된 challenge/structural proposal과 별도 승인을 거쳐 새 non-force atomic commit으로 작성해야 한다.
`history_rewrite`와 `force_push`는 항상 `false`다. merge commit, root commit, 비조상 commit 또는
bounded ancestry를 초과한 이력은 자동 기준점을 추측하지 않고 blocker로 남긴다.

`plan`은 `structural_change`의 source/target ID와 reclassify target type만 받으며 새 문서 내용은 만들지
않는다. 결과에는 incoming relation entry, 보존해야 할 evidence ID, 해결해야 할 open review, 기본 검색에서
사라질 source, 필요한 원자적 변경과 blocker가 포함된다. plan digest는 HEAD의 현재 impact에 대한 식별자일
뿐 승인이 아니며, 실제 변경은 완결된 transformation과 별도의 `propose → apply_proposal`을 거쳐야 한다.
`propose` 구조 변경은 같은 HEAD에서 다시 계산한 `plan_digest`가 일치해야 한다. 호출자는
`structural_transformation.entries`에 impact plan의 모든 affected entry(source, target, incoming relation
owner)를 완결된 문서로 제출하고 선택적으로 evidence/review를 함께 제출한다. 서버는 lifecycle, 전체 graph,
evidence/review 참조, privacy와 구조 변경별 invariant를 resulting snapshot 전체에 대해 검증한다. merge/split은
source evidence를 target 집합에 보존해야 하고 incoming relation은 source를 더 이상 가리킬 수 없다.

검증을 통과해도 항상 `approval_required`이며, `apply_proposal`은 모든 entry/evidence/review blob과 결정적
`INDEX.md`를 하나의 Git tree와 하나의 non-force Git commit으로 만들고 마지막에 ref를 한 번만 갱신한다.
중간 blob/tree/commit 생성 실패나 HEAD 변경은 ref를 바꾸지 않는다. 삭제는 이 API에 포함되지 않으며 과거
문서는 superseded/deprecated 상태로 보존된다.

구조 변경은 `structural_transformation.regression_cases`를 최소 하나 포함해야 한다. case의
`expected_entry_ids`에는 변경 대상이 하나 이상 포함되어야 하며, `forbidden_entry_ids`는 deprecated·superseded
문서의 조용한 재등장을 막는 데 사용한다.

## 9. `audit_knowledge`

목적: 원격 GitHub SSOT의 완결 문서를 변경하지 않고 의미 품질 후보를 찾고, 한 항목의 검토 자료를
bounded packet으로 읽는다.

scan 입력:

```json
{
  "mode": "scan",
  "scope": {"entry_ids": [], "knowledge_types": []},
  "checks": [
    "evidence-coverage",
    "retrieval-coverage",
    "language-consistency",
    "verification-readiness",
    "content-integrity",
    "scope-specificity"
  ],
  "budget_ms": 500,
  "maximum_candidates": 20
}
```

`scan`은 entry ID, severity, finding code, 짧은 설명과 관련 artifact ID만 반환한다. 현재 baseline은
private-context 주장에 대한 공개 근거 부재, retrieval regression 부재, 본문과 근거 주장 언어 불일치,
검토되지 않은 provisional·미검증 high-volatility 항목, encoding 손상, 합성 근거에 섞인 live observation
신호, 변화 가능한 항목의 `all versions` 범위를 점검한다. 이 결과는 결정적 triage이지 해당 주장이
거짓이라는 판정이 아니다.

`inspect`는 `scope.entry_ids`에 정확히 한 ID를 요구하며 entry, 연결 evidence, challenge review,
retrieval regression과 semantic review rubric을 반환한다. 호스트는 변동 가능한 사실을 현재의 권위 있는
공개 출처로 검증하고, 수정이 필요하면 완결된 `challenge_knowledge` 제안을 작성한다. MCP는 빠진 근거를
발명하거나 사실 결론을 자동 작성하지 않는다.

snapshot fetch·validation 시간은 `snapshot_elapsed_ms`, 실제 감사 시간은 `audit_elapsed_ms`로 분리한다.
`budget_ms`는 후자에만 적용되므로 느린 원격 조회가 실제 scan budget을 소진하지 않는다. 결과는 로컬에
영속 저장하지 않으며 repository schema migration도 만들지 않는다.

## 10. `repository_status`

목적: 설치·동기화·스키마·마이그레이션·캐시 상태를 민감정보 없이 진단한다.

입력:

```json
{
  "checks": ["config", "auth", "permissions", "schema", "index", "migration"],
  "deep": false
}
```

결과:

```json
{
  "server_version": "1.2.0",
  "protocol_era": "negotiated",
  "repository_schema": 3,
  "repository_head": "sha",
  "index": {"head": "sha", "fresh": true, "documents": 1200},
  "migration": {"state": "ready", "pending": []},
  "permissions": {"metadata": "read", "contents": "write"},
  "health": "healthy",
  "actions": []
}
```

## 11. 오류 코드

| 코드 | 재시도 | 의미 |
|---|---:|---|
| `CONFIG_INVALID` | 아니오 | 필수 설정 또는 형식 오류 |
| `AUTH_FAILED` | 아니오 | PAT 무효·만료 |
| `PERMISSION_DENIED` | 아니오 | 대상 repo 또는 Contents 권한 부족 |
| `REPOSITORY_NOT_FOUND` | 아니오 | 대상 저장소를 찾을 수 없음 |
| `SCHEMA_TOO_NEW` | 아니오 | 이미지 업그레이드 필요 |
| `MIGRATION_FAILED` | 조건부 | 원격 미변경, 진단 필요 |
| `PRIVACY_REJECTED` | 아니오 | hard security gate 실패 |
| `INCOMPLETE_ENTRY` | 아니오 | 필수 구조·설명 누락 |
| `EVIDENCE_INSUFFICIENT` | 아니오 | 상태에 필요한 근거 부족 |
| `SOURCE_SIMILARITY_REJECTED` | 아니오 | 원본 코드·텍스트 유사성 과다 |
| `SOURCE_COMPARISON_REQUIRED` | 아니오 | 코드 맥락에서 필요한 비교 자료 누락 |
| `APPROVAL_REQUIRED` | 아니오 | `apply_proposal` 필요 |
| `PROPOSAL_EXPIRED` | 아니오 | 제안 재생성 필요 |
| `HEAD_CONFLICT` | 예 | 최신 HEAD에서 reconciliation 필요 |
| `IDEMPOTENCY_CONFLICT` | 아니오 | 같은 key에 다른 입력 |
| `RATE_LIMITED` | 예 | GitHub 제한 시각 포함 |
| `NETWORK_ERROR` | 예 | 제한된 backoff 가능 |
| `INDEX_UNAVAILABLE` | 예 | 정본은 정상, 캐시 재생성 가능 |

## 12. 도구 설명 작성 기준

호스트 LLM의 정확한 선택을 위해 각 tool description은 다음을 명시한다.

- 호출해야 하는 상황과 호출하지 말아야 하는 상황
- 입력에 민감 원문을 최소화해야 한다는 경고
- mutation, 승인, 원격 영향
- 모든 결과 상태와 다음 행동
- 검색 결과가 현재 권위가 아니라는 주의
- 파괴적 변경은 승인 정책과 무관하게 두 단계라는 규칙

도구 이름과 필수 필드는 1.0 이후 안정 API다. 0.x에서는 breaking contract를 minor version과 compatibility note로 명시한다. 선택 필드 추가는 호환 변경이고, 의미 변경이나 제거는 1.0 이후 major version과 migration/compatibility note가 필요하다.
