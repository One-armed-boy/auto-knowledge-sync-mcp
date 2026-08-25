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

`INDEX.md`는 frontmatter에서 결정적으로 재생성하는 인간용 목차다. 성능 인덱스가 아니며 검색 정확성의 근거로 사용하지 않는다. 렌더러는 현재 시각·HEAD·입력 배열 순서·호스트 locale에 의존하지 않는다. 항목은 NFKC 정규화 후 소문자화한 제목의 UTF-16 code-unit 순서로 정렬하고, 동률이면 원본 제목·knowledge type·status·전체 immutable ID 순으로 비교한다. 기존 artifact는 repository tree에서 읽은 실제 managed path를 유지하고, 새로 쓰거나 수정하는 artifact만 현재 path 규칙을 적용한다. 출력은 고정된 설명 문구와 마지막 LF를 사용한다.

`evals/regression-cases/*.json`은 canonical 지식 변경과 함께 저장되는 검색 회귀 계약이다. 각 case는 query, 대상 entry ID,
기대 entry ID, 금지 entry ID와 검색 filter를 포함하며, 새·수정 entry를 최소 하나 이상 target으로 가리켜야 한다.
구조적 merge/split/reclassify/deprecate commit은 최소 한 case를 반드시 동반한다. case와 변경 entry는 같은 Git
commit에 저장되고, JSON 본문에는 사용자 프로젝트명·private query·민감정보를 넣지 않는다. 로컬 SQLite 인덱스는
이 case를 저장하지 않으며, 필요할 때 원격 snapshot에서 재생성해 평가한다.

조직명·사내 도메인 같은 사용자별 privacy deny rule은 원격 `policies/`에 넣지 않는다. 이 규칙은 로컬 설정 파일로만 제공한다.

## 3. 파일과 식별자

- ID: UUIDv7 소문자 문자열. 생성 후 변경 금지.
- 지식 파일: `knowledge/<type-directory>/<unicode-slug>--<full-uuid>.md`
- 근거 파일: `evidence/<kind>/<unicode-slug>--<full-uuid>.md`

slug는 NFKC 정규화 후 Unicode 문자와 숫자를 보존하므로 한국어처럼 ASCII가 아닌 제목도 읽을 수 있다.
전체 immutable UUID를 경로에 넣어 같은 제목과 같은 UUIDv7 시간 prefix를 가진 batch도 충돌하지 않게 한다.
slug는 UTF-8 180 byte에서 code point 경계를 보존해 자르므로 전체 filename도 일반적인 255 byte component
제한 안에 남는다.
과거 short-prefix 경로는 문서를 수정할 때까지 그대로 유효하며 `INDEX.md`도 실제 기존 경로를 링크한다.
- review 파일: `reviews/<kind>/<yyyy>/<uuid>.md`
- 관계는 경로나 제목이 아닌 전체 ID를 참조한다.
- 파일 이동·제목 변경은 ID와 관계에 영향을 주지 않는다.
- 모든 텍스트 파일은 UTF-8, LF, 마지막 newline을 사용한다.
- 파일명은 ASCII kebab-case로 생성하며 정보 식별자를 넣지 않는다.

사람이 읽는 title·claim·attestation·본문은 capture 당시 마지막 실질적인 사용자 메시지의 언어를 기본으로 한다. 명시적인 사용자 언어 요청이 있으면 이를 우선한다. 문서의 13개 level-two heading, evidence heading, enum, ID, version constraint, 독립 예제의 구조 표식은 validator와 migration이 locale에 의존하지 않도록 영어 machine key로 고정한다. 대화 transcript와 감지 근거는 정본에 저장하지 않는다.

## 4. 지식 문서 frontmatter

기계 스키마의 정본은 [`spec/schemas/knowledge-entry.schema.json`](../spec/schemas/knowledge-entry.schema.json)이다.

```yaml
---
schema_version: 2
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
    constraint: "all versions"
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
- `provisional`은 완결된 설명 안에 불확실한 부분과 검증 계획을 적는다. 미완성 초안 상태가 아니다.
- `disputed`는 열린 challenge 또는 conflict review가 필요하다.
- `deprecated`는 이유와 권장 대안을 제공한다.
- `superseded`는 하나 이상의 후속 문서 ID가 필요하다.
- `updated_at >= created_at`, `verified_at <= updated_at`다.
- `confidence`는 문서의 문장 유창성이 아니라 근거의 강도를 나타낸다.
- `volatility`는 재검증 주기와 검색 경고에 사용한다.
- relation target은 같은 HEAD에서 존재해야 한다. migration 중의 원자적 생성은 예외다.

### `version_scope.constraint` 문법

`constraint`는 산문이 아니라 검색기가 결정적으로 해석하는 기계 문법이다. 허용 형식은 다음과 같다.

| 의미 | 형식 예시 |
|---|---|
| 모든 버전 | `all versions`, `any version`, `every version`, `*` |
| 정확히 일치 | `8`, `8.0`, `8.4.0` |
| 비교 | `>=8.0`, `<9`, `=8.4.0` |
| 호환 범위 | `^8.0`, `~8.4` |
| wildcard | `8.x`, `8.4.x` |

`8.0`은 `8.0.0` 정확히 일치하며 “8.0 이상”이 아니다. 그 의미에는 `>=8.0`을 사용한다.
`8.0+`, `8.0 and later`, `8.0 이상` 같은 자연어·축약 표기는 신규 또는 수정 mutation에서
`invalid-version-constraint`로 거부된다. 버전과 무관한 문서는 빈 배열 또는 `generic` +
`all versions`를 사용한다. 동일 문법은 evidence card의 `version_scope`와 재현 실험의 `environment`에도
적용된다.

### `derivation` 선택 규칙

`derivation`은 지식을 처음 떠올린 장소가 아니라 **최종 주장의 주된 유래**를 기록한다. private context가 최종 주장에 실질적으로 영향을 줬는지가 최우선 판정 기준이다.

| 값 | 선택 기준 | 통과 예 | 경계·거부 예 |
|---|---|---|---|
| `public-source` | 최종 주장과 근거가 공개 자료만으로 완결됨 | 사내 작업에서 검색 계기를 얻었지만 vendor 공식 문서만으로 주장 전체를 다시 구성 | 공개 문서가 사내 관찰의 핵심 부분을 뒷받침하지 못함 |
| `synthetic-reproduction` | 새 합성 환경의 직접 재현이 최종 근거의 전부임 | 업무 코드와 무관한 최소 프로그램에서 동작을 재현 | 합성 입력·토폴로지가 원래 시스템을 역추론하게 함 |
| `mixed-public-and-synthetic` | 공개 자료와 새 합성 재현이 함께 최종 주장을 완결함 | 공식 명세의 규칙과 독립 실험의 관찰을 각각 evidence card로 연결 | private 관찰이 둘 사이의 증명되지 않은 결론을 채움 |
| `generalized-private-context` | private 관찰이 일반화된 최종 주장에 실질적으로 영향을 줌 | 공개 근거가 없는 사내 관찰에서 일반 원리를 추출하되 조직 사실을 모두 제거하고 독립 예제로 검증 | 조직 고유 수치·설정·토폴로지·운영 절차가 조금이라도 남음 |

capture/challenge 입력의 `portability_attestation.private_context_influenced`는 마지막 값과 정확히 일치해야 한다. 즉 private influence가 `true`면 반드시 `generalized-private-context`, `false`면 나머지 세 값 중 evidence basis에 맞는 값을 쓴다. 이 선언은 proposal 검토용이며 canonical frontmatter를 중복하지 않는다.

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
- schema v2의 `Independent example`은 아래의 결정적 계약을 따른다. 실행 가능하거나 실행 불가능한 이유와 검증 절차를 반드시 명시한다.
- 예제의 조직명, 경로, 도메인, 식별자는 합성 값만 사용한다.
- `Verification and evidence`는 근거 ID와 각 근거가 지지하는 주장을 연결한다.
- 단순히 “공식 문서 참고”라고 쓰지 않는다.
- 섹션을 채울 내용이 없다면 생략하지 말고 적용되지 않는 이유를 설명한다.

`Independent example` 형식:

```markdown
## Independent example
Origin: independently-authored-synthetic
Example kind: runnable-code | illustrative-code | conceptual

### Synthetic scenario
### Example
### Expected result
### How to verify
```

- 코드 블록은 이 섹션 안에서만 허용하고 언어 식별자를 요구한다.
- `runnable-code`는 placeholder 없는 완결 코드, `Run:`, `Pass condition:`을 요구한다.
- `illustrative-code`는 `Non-runnable reason:`, `Pass condition:`을 요구한다.
- `conceptual`은 코드 없이 `Procedure:`, `Pass condition:`을 요구한다.
- 코드 맥락에서 private comparison material이 없거나 비교 가능한 토큰이 부족하면 저장하지 않는다.
- schema v1 문서는 이미지 업그레이드 후 계속 읽을 수 있지만 읽기 전용이다. 다음 수정 시 호스트가 내용을 검토해 schema v2 계약으로 올려야 한다.

### 청크 경계

검색 청크는 문서가 아니라 heading section 단위로 파생한다. 각 청크는 다음 context prefix를 가진다.

```text
<title> | <knowledge_type> | <status> | <section heading>
```

청크만 반환할 때도 문서 ID, 상태, 검증일, 버전 범위와 원문 위치를 함께 반환한다.

## 6. 근거 카드

원본 사내 자료는 근거가 될 수 없다. 허용되는 근거는 다음 두 종류다.
기계 계약의 정본은 [`spec/schemas/evidence-card.schema.json`](../spec/schemas/evidence-card.schema.json)이다.
모든 카드는 UUIDv7 ID, 제목, 생성·수정 시각, 버전 범위, 지지하는 완전한 주장 목록과 독립적으로 읽을 수 있는 Markdown 본문을 가진다. 지식 문서의 모든 `evidence_ids`는 같은 HEAD에 실제 카드로 존재해야 한다.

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

필수 본문 순서는 `Source`, `Claims supported`, `Scope and limitations`, `Independent summary`, `Revision notes`다. `canonical_url`은 자격 증명이 없는 공개 HTTPS URL이어야 하며 사내·localhost·IP 주소와 민감한 query key를 거부한다. `Claims supported`에는 frontmatter의 각 주장을 명시적으로 연결한다.

### 독립 합성 재현

필수 내용:

- 원래 업무와 독립적인 문제 정의
- 합성 입력과 새로 작성한 코드
- 환경·버전·명령
- 기대 결과와 실제 결과
- 실패·성공 판정 기준
- 재현 한계

실험 결과가 원래 사내 시스템을 역추론하게 만들면 저장하지 않는다.

필수 본문 순서는 `Problem`, `Claims supported`, `Synthetic setup`, `Procedure`, `Expected result`, `Observed result`, `Interpretation`, `Limitations`, `Revision notes`다. 코드가 필요하면 업무 코드를 변형하지 않고 합성 환경을 위해 새로 작성한다.

공통 불변식:

- 카드 ID, `created_at`, `evidence_type`은 생성 후 변경하지 않는다.
- `updated_at`은 역행할 수 없다.
- 제출된 카드는 같은 mutation의 지식 문서가 참조해야 한다.
- 지식 문서와 새·수정 근거 카드는 같은 Git tree와 commit으로 반영한다.
- privacy·코드 독립성 검사는 지식 본문과 근거 카드 모두에 동일하게 적용한다.
- 원격 GitHub HEAD만 정본이며 로컬 인덱스나 승인 제안은 카드의 대체 저장소가 아니다.

## 7. challenge review

기계 계약의 정본은 [`spec/schemas/challenge-review.schema.json`](../spec/schemas/challenge-review.schema.json)이다. review는 `reviews/challenges/<year>/<unicode-slug>--<full-uuid>.md`에 저장하며 다음 본문을 순서대로 모두 가진다.

```markdown
# Review title

## Challenge summary
## Affected claims
## Evidence assessment
## Proposed resolution
## Decision rationale
## Limitations and follow-up
## Revision notes
```

불변식:

- `disputed` 지식 문서는 정확히 하나의 `open` review를 가져야 한다.
- `open` review의 resolution은 `mark-disputed`다.
- disputed 상태를 해소할 때 기존 open review를 새 ID로 대체하지 않고 같은 ID의 `resolved` revision으로 갱신한다.
- resolved review는 다시 열 수 없다. 새 challenge는 새 review ID를 사용한다.
- review의 target과 evidence ID는 같은 HEAD에 존재해야 한다.
- challenge revision은 기존 지식 문서의 evidence ID를 삭제할 수 없다.
- review를 해결할 때도 review가 기록한 기존 evidence ID를 삭제할 수 없다.
- entry, 새 evidence, review는 같은 Git commit으로 반영하며 모두 동일한 privacy gate를 통과한다.
- review 파일의 이전 revision은 Git history에 남아 open 시점과 해결 근거를 감사할 수 있다.

## 8. 관계 모델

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

## 9. 상태 전이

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

## 10. 저장소 admission gate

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

## 11. 예시 템플릿

```markdown
---
schema_version: 2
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

Origin: independently-authored-synthetic
Example kind: conceptual

### Synthetic scenario

### Example

### Expected result

### How to verify

Procedure: <independent verification steps>
Pass condition: <observable success condition>

## Failure modes and misconceptions

## Verification and evidence

## Related knowledge

## Revision notes
```
