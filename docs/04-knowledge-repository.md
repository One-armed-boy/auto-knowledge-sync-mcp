# 지식 저장소 명세

## 1. 정본 정의

private GitHub repository의 구성된 기본 브랜치 HEAD가 유일한 지식 정본이다. 로컬 clone, SQLite, vector, graph projection, 승인 제안은 정본이 아니다.

정본에는 다음만 들어갈 수 있다.

- 완결된 지식 문서
- 공개 근거 카드와 독립 합성 재현
- 완결된 challenge·충돌 검토 기록
- 일반적인 admission·retrieval 정책
- 합성·비식별 평가 데이터
- 저장소 manifest와 migration ledger
- 사람이 GitHub에서 탐색하기 위한 결정적 `INDEX.md`

## 2. 디렉터리 구조

```text
/
├─ .knowledge-repo/
│  ├─ manifest.yaml
│  └─ migrations.jsonl
├─ knowledge/
│  ├─ concepts/
│  ├─ mechanisms/
│  ├─ patterns/
│  ├─ failure-modes/
│  └─ decision-guides/
├─ evidence/
│  ├─ public-sources/
│  └─ reproducible-experiments/
├─ reviews/
│  ├─ challenges/
│  └─ conflicts/
├─ schemas/
├─ policies/
│  ├─ admission.yaml
│  └─ retrieval.yaml
├─ evals/
│  ├─ queries/
│  ├─ expected-results/
│  └─ regression-cases/
└─ INDEX.md
```

`INDEX.md`는 frontmatter에서 결정적으로 재생성하는 인간용 목차다. 성능 인덱스가 아니며 검색 정확성의 근거로 사용하지 않는다.

조직명·사내 도메인 같은 사용자별 privacy deny rule은 원격 `policies/`에 넣지 않는다. 이 규칙은 로컬 설정 파일로만 제공한다.

## 3. 파일과 식별자

- ID: UUIDv7 소문자 문자열. 생성 후 변경 금지.
- 지식 파일: `knowledge/<type-directory>/<slug>--<uuid-prefix>.md`
- 근거 파일: `evidence/<kind>/<slug>--<uuid-prefix>.md`
- review 파일: `reviews/<kind>/<yyyy>/<uuid>.md`
- 관계는 경로나 제목이 아닌 전체 ID를 참조한다.
- 파일 이동·제목 변경은 ID와 관계에 영향을 주지 않는다.
- 모든 텍스트 파일은 UTF-8, LF, 마지막 newline을 사용한다.
- 파일명은 ASCII kebab-case로 생성하며 정보 식별자를 넣지 않는다.

## 4. 지식 문서 frontmatter

기계 스키마의 정본은 [`spec/schemas/knowledge-entry.schema.json`](../spec/schemas/knowledge-entry.schema.json)이다.

```yaml
---
schema_version: 1
id: "0198cafe-7b21-7a10-8f42-4a1d0ad22d91"
title: "Optimistic concurrency with immutable base revisions"
aliases:
  - "compare-and-swap update"
knowledge_type: mechanism
status: verified
confidence: high
volatility: low
created_at: "2026-08-20T10:00:00Z"
updated_at: "2026-08-20T10:00:00Z"
verified_at: "2026-08-20T10:00:00Z"
version_scope:
  - system: "generic"
    constraint: "not-version-specific"
derivation: synthetic-reproduction
tags:
  - concurrency
  - distributed-systems
relations:
  - type: depends-on
    target_id: "0198cafe-70dd-73ee-8e12-c681af54fd11"
evidence_ids:
  - "0198cafe-88ae-78c4-b967-9373bc92e2ab"
supersedes: []
superseded_by: []
---
```

### 필드 불변식

- `verified`는 `verified_at`과 하나 이상의 유효한 근거가 필요하다.
- `provisional`은 불확실한 부분과 검증 계획을 본문에 적는다.
- `disputed`는 열린 challenge 또는 conflict review가 필요하다.
- `deprecated`는 이유와 권장 대안을 제공한다.
- `superseded`는 하나 이상의 후속 문서 ID가 필요하다.
- `updated_at >= created_at`, `verified_at <= updated_at`다.
- `confidence`는 문서의 문장 유창성이 아니라 근거의 강도를 나타낸다.
- `volatility`는 재검증 주기와 검색 경고에 사용한다.
- relation target은 같은 HEAD에서 존재해야 한다. migration 중의 원자적 생성은 예외다.

## 5. 본문 필수 구조

제목은 frontmatter의 `title`과 일치한다.

```markdown
# Title

## Summary
## Problem
## Definition
## How it works
## Technical significance
## When to use it
## When not to use it
## Trade-offs and alternatives
## Independent example
## Failure modes and misconceptions
## Verification and evidence
## Related knowledge
## Revision notes
```

규칙:

- `Summary`는 3~6문장으로 독립적인 핵심 설명을 제공한다.
- `How it works`는 입력·상태·전이·출력을 설명한다.
- 예제는 실행 가능하거나 실행 불가능한 이유를 명시한다.
- 예제의 조직명, 경로, 도메인, 식별자는 합성 값만 사용한다.
- `Verification and evidence`는 근거 ID와 각 근거가 지지하는 주장을 연결한다.
- 단순히 “공식 문서 참고”라고 쓰지 않는다.
- 섹션을 채울 내용이 없다면 생략하지 말고 적용되지 않는 이유를 설명한다.

### 청크 경계

검색 청크는 문서가 아니라 heading section 단위로 파생한다. 각 청크는 다음 context prefix를 가진다.

```text
<title> | <knowledge_type> | <status> | <section heading>
```

청크만 반환할 때도 문서 ID, 상태, 검증일, 버전 범위와 원문 위치를 함께 반환한다.

## 6. 근거 카드

원본 사내 자료는 근거가 될 수 없다. 허용되는 근거는 다음 두 종류다.

### 공개 자료

필수 필드:

- stable ID
- canonical URL 또는 DOI
- publisher/author
- title
- published/updated/accessed date
- source class: official docs, standard, paper, source code, advisory
- 어떤 주장을 지지·반박하는지에 대한 자체 요약
- version scope
- 짧은 인용이 필요한 경우 저작권 한도 안의 최소 문구

웹페이지 전체 사본은 저장하지 않는다.

### 독립 합성 재현

필수 내용:

- 원래 업무와 독립적인 문제 정의
- 합성 입력과 새로 작성한 코드
- 환경·버전·명령
- 기대 결과와 실제 결과
- 실패·성공 판정 기준
- 재현 한계

실험 결과가 원래 사내 시스템을 역추론하게 만들면 저장하지 않는다.

## 7. 관계 모델

허용 관계:

| 타입 | 의미 | 방향 |
|---|---|---|
| `related-to` | 일반 연관 | 대칭 |
| `depends-on` | 이해·적용에 선행 필요 | 방향 |
| `part-of` | 더 큰 개념의 구성 요소 | 방향 |
| `implements` | 개념을 구현 | 방향 |
| `alternative-to` | 대체 선택지 | 대칭 |
| `contradicts` | 동시에 참일 수 없는 주장 | 대칭 |
| `refines` | 범위·정밀도 보강 | 방향 |
| `supersedes` | 현재 권장 지식으로 대체 | 방향 |

대칭 관계는 validator가 양방향 projection을 만들되 정본에 반대 edge를 중복 기록할 필요는 없다. cycle이 불가능한 `depends-on`, `part-of`, `supersedes`는 cycle을 거부한다.

## 8. 상태 전이

```text
provisional ──verify──> verified
     │                    │
     └──challenge─────────┴──> disputed
                                  │
                         resolve ─┼─> verified
                                  ├─> deprecated
                                  └─> superseded
verified ──obsolete──────────────> deprecated
verified ──replacement───────────> superseded
```

`deprecated`와 `superseded`는 삭제가 아니다. 본문과 근거는 남기고 기본 검색에서 감점 또는 제외한다.

## 9. 저장소 admission gate

순서:

1. YAML·Markdown parse
2. 기계 스키마
3. 필수 heading과 내용 밀도
4. 금지 데이터·시크릿·식별자
5. 코드 독립성
6. 근거 존재와 상태 불변식
7. 관계 무결성
8. 중복·충돌
9. 경로·ID·INDEX 결정성

hard gate 실패는 커밋 불가다. 중복·충돌은 자동 거부가 아니라 기존 문서를 갱신할지 판단하는 reconciliation 입력이다.

## 10. 예시 템플릿

```markdown
---
schema_version: 1
id: "<uuid-v7>"
title: "<specific technical title>"
aliases: []
knowledge_type: concept
status: provisional
confidence: medium
volatility: medium
created_at: "<rfc3339>"
updated_at: "<rfc3339>"
verified_at: null
version_scope: []
derivation: public-source
tags: []
relations: []
evidence_ids:
  - "<evidence-uuid-v7>"
supersedes: []
superseded_by: []
---

# <Title>

## Summary

## Problem

## Definition

## How it works

## Technical significance

## When to use it

## When not to use it

## Trade-offs and alternatives

## Independent example

## Failure modes and misconceptions

## Verification and evidence

## Related knowledge

## Revision notes
```
