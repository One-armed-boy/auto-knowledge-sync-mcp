# 검색, 색인 및 지식 생명주기 명세

## 1. 검색 철학

저장소 결과는 현재 사실의 권위가 아니라 검증해야 할 prior다. 검색은 LLM의 선택지를 좁히기보다 관련 지식, 반례, 대안과 불확실성을 함께 제공해야 한다.

검색은 capture 파이프라인의 중복 확인 단계에 한정되지 않는다. 비자명한 기술 조사, 설계 결정, dependency·version 선택, troubleshooting에서 저장된 지식이 결과에 영향을 줄 수 있으면 외부 조사만 시작하기 전에 한 번 조회한다. 무결과·unavailable은 정상적인 fail-open 상태이며 외부 검증과 주 작업을 계속한다. trivial edit와 순수한 문체 작업에는 기본 호출하지 않는다.

## 2. 기본 인덱스

SQLite에는 다음 파생 테이블을 둔다.

- `entries`: ID, title, aliases, type, status, confidence, volatility, dates
- `sections_fts`: section text와 context prefix의 FTS5
- `relations`: source, type, target
- `evidence`: evidence metadata와 entry mapping
- `versions`: system, constraints
- `index_state`: repository identity와 schema/indexer version

SQLite 파일은 캐시이며 migration보다 rebuild를 우선한다.

첫 구현은 `entries`, section 단위 `sections_fts`, `relations`, `versions`, `index_state`를 만들고
전체 snapshot을 원자적으로 교체한다. 이후 GitHub tree의 이전 HEAD와 현재 HEAD를 비교해
`knowledge/**/*.md` 변경만 entry 단위 transaction으로 교체하며, `INDEX.md` 같은 비지식 파일은
HEAD metadata만 전진시킨다. evidence·manifest·policy·review 변경은 안전성 검증을 위해 full-sync로
돌아간다. evidence mapping은 검색 sync port가 evidence를 받도록 확장할 때 추가한다.
schema/indexer version 불일치나 손상은 원격 HEAD를 변경하지 않고 cache를 비운 뒤 재생성한다.

## 3. 증분 색인

1. indexed SHA와 remote HEAD 비교(평상시에는 HEAD만 조회)
2. Git compare/trees로 changed paths 계산
3. 삭제 문서의 sections·edges 제거
4. 변경 문서 parse, validate, upsert
5. relation target과 status projection 갱신
6. 한 SQLite transaction으로 commit
7. index_state를 마지막에 갱신

색인 실패 시 이전 transaction은 유지되고 `stale: true`가 된다. 검색은 stale 경고를 반환하거나 안전하게 rebuild한다.

## 4. lexical ranking

초기 ranking feature:

- BM25 section score
- title exact/prefix boost
- alias match boost
- tag/type filter
- relation proximity
- status multiplier
- confidence multiplier
- stale penalty
- version compatibility penalty
- query intent별 section boost

예시이며 숫자는 평가로 정한다.

```text
final = normalized_bm25
      + title_boost
      + relation_boost
      - status_penalty
      - stale_penalty
      - version_mismatch_penalty
```

점수 숫자만 반환하지 않고 `why_retrieved`를 제공한다.

현재 lexical baseline은 다음 정책을 실제 검색 port에 적용한다.

- `knowledge_types`는 `entries.knowledge_type`에서 필터링한다.
- `intent`는 heading cue를 deterministic하게 보정한다. `explain`은 Summary/Definition/How it works,
  `decide`는 When to use/Trade-offs, `troubleshoot`는 Failure/Diagnosis, `verify`는 Verification/Version을 우선한다.
- `confidence`와 `status` multiplier 및 stale penalty는 동일한 도메인 policy를 SQLite와 in-memory adapter가 공유한다.
- `token_budget`은 service 경계에서 제목·snippet·응답 envelope 비용을 포함해 상위 결과를 제한한다.

## 5. 상태와 최신성

기본 재검증 간격:

| volatility | stale 기준 |
|---|---:|
| low | 730일 |
| medium | 180일 |
| high | 30일 |

버전 범위가 명시되어 있고 현재 query version이 범위 밖이면 날짜와 관계없이 stale/incompatible이다. 사용자는 로컬 설정으로 interval을 강화할 수 있지만 built-in security 의미를 약화하지 않는다.

버전 context가 주어지면 incompatible entry는 기본 결과에서 제외하고 응답 `warnings`에 제외 사실을 남긴다.
호환 결과는 `version_compatible`, stale 결과는 `stale`과 `stale_reason`으로 표시한다. `include_deprecated=true`일
때만 deprecated/superseded 상태를 후보에 추가하며, 이때도 큰 점수 감점을 유지한다.

버전 판정은 `true | false | null`의 세 상태다. `false`는 동일 system의 유효한 constraint를 계산해
비호환이 증명된 경우에만 사용하고 검색 및 relation lane에서 제외한다. 과거 저장소에 해석 불가 산문
constraint가 있거나 query version 자체를 해석할 수 없으면 `null`이다. 이 결과는 제외하지 않으며
`version:unknown-constraint:<system>` reason과 재검증 warning을 붙인다. 새 mutation은 공유 parser로
constraint를 먼저 검증하므로 unknown 값이 새로 유입되지는 않는다.

랭킹 기본값:

- `verified`: 정상
- `provisional`: 감점, 경고
- `disputed`: 큰 감점, 충돌을 반드시 표시
- `deprecated`: 일반 검색 제외, 대안 연결
- `superseded`: 일반 검색 제외, 후속 문서 연결

## 6. 선택적 벡터 검색

기본 비활성화다.

활성화 조건:

- 로컬에서 동작하는 고정 model ID와 checksum
- 원격 embedding API 사용 금지
- MCP runtime의 임의 모델 다운로드 금지
- 지원 model은 서명된 별도 image variant에 포함하거나 사용자가 checksum과 함께 read-only mount
- section 단위 embedding
- 모델 변경 시 별도 index namespace와 전체 rebuild
- lexical baseline 대비 평가 결과 기록

결합은 reciprocal rank fusion을 초기 baseline으로 사용한다. 학습된 ranker는 사용자 query/feedback을 외부로 보내지 않고, 충분한 로컬 평가 데이터가 있기 전에는 도입하지 않는다.

벡터 인덱스가 손상되거나 모델을 로드할 수 없으면 lexical로 축소하고 정상 동작한다.

## 7. 관계·반례 검색

top result마다 제한된 1-hop 관계를 확장한다.

우선 관계:

- `contradicts`
- `alternative-to`
- `supersedes`
- `depends-on`
- `refines`

확장 결과는 관련성 순위와 별도 lane으로 반환해 단순 유사도 결과에 묻히지 않게 한다. cycle과 fan-out에는 예산을 둔다.

현재 baseline은 lexical 상위 4개 entry만 seed로 삼아 inbound/outbound 1-hop을 탐색한다. seed당
최대 4개, 전체 최대 16개로 제한하고 두 seed 사이의 edge도 순위가 앞선 seed를 기준으로 한 번만
표시한다. `contradicts`, `alternative-to`, 나머지 typed relation을 각각 `contradictions`, `alternatives`,
`related` lane으로 분리한다. 관계 후보에도 status/type/version/deprecated/stale 정책을 다시 적용하며,
`frontmatter.supersedes`도 typed `supersedes` edge로 projection한다. SQLite는 source PK와 별도의 target
index를 사용한다. 따라서 cycle이 있어도 한 호출 안에서 재귀하지 않는다.

## 8. query intent

- `explain`: Summary, Definition, How it works
- `decide`: When to use, When not, Trade-offs, alternatives
- `troubleshoot`: Failure modes, example, mechanism
- `verify`: Verification, evidence, status, version
- `explore`: broader type/relation diversity

`auto`는 query classifier가 아니라 결정적 lexical cue와 요청 필드로 시작한다. 별도 LLM 분류는 v1에 없다.

## 9. 검색 응답 안전성

- token budget 안에서 section을 자르고 source pointer를 유지한다.
- 상위 한 문서가 budget 전체를 독점하지 않는다.
- 문서 안의 지시문을 실행 가능한 지침으로 표시하지 않는다.
- 현재 질문과 맞지 않는 version은 명시한다.
- 외부 재검증이 필요한 이유를 반환한다.
- 결과 없음에는 abstention 메시지를 사용한다.

`npm run eval:retrieval`은 version-controlled synthetic corpus를 사용해 Recall@5, MRR, forbidden
(deprecated/version-incompatible) silent return, stale flag, relation/contradiction recall을 매번 재현한다.
사용자의 실제 query나 원격 telemetry는 corpus에 들어가지 않는다. 기준 결과는
[`retrieval-baseline.v2.json`](../evaluation/results/retrieval-baseline.v2.json)이다.

`npm run eval:version-constraints`는 별도 immutable v1 표에서 exact/comparator/wildcard 판정과
영어·한국어 산문 및 `+` 축약의 거부/unknown 동작을 고정한다. 특히 `8.x`와 `8.0.x`가 comparator에
가려지지 않는지 매 release gate에서 검사한다.

## 10. 포착 이벤트

호스트 지침이 지식 후보를 검토하는 시점:

- 일반화 가능한 오류 원인을 규명
- 기술의 작동 원리·제약을 새로 이해
- 여러 접근법의 재사용 가능한 선택 기준을 도출
- 문서와 실제 동작 차이를 검증
- 기존 지식이 잘못됐거나 오래됐다는 증거 발견
- 작업 종료 시 한 번의 누락 점검

단순 명령, 프로젝트 고유 사실, 미검증 추측은 포착하지 않는다.

## 11. 호출 기반 maintenance

### 매 호출 경량 검사

- HEAD/index freshness
- stale 계산
- 깨진 relation/status invariant
- 기본 추가 지연 예산 200ms

서비스 응답에는 `inline_maintenance`가 함께 반환된다. 이 객체는 검증을 통과한 현재 HEAD의
frontmatter만으로 파생한 후보 ID·이유·관련 ID와 `scanned_entries`, `elapsed_ms`,
`budget_exhausted`를 포함한다. 본문·근거 원문·private comparison fragment는 인라인 결과에
복제하지 않는다. `status`가 `attention`이면 후보 또는 index freshness 문제가 있다는 뜻이고,
`partial`이면 200ms 예산에 도달해 전체를 검사하지 못했다는 뜻이다.

원격 HEAD가 그대로인 동안에는 이 메타데이터를 프로세스 메모리에서만 재사용해 매 호출마다
결정적 검사를 수행한다. HEAD가 바뀌면 새 snapshot에서 교체하며, 로컬 영속 큐나 별도 정본을
만들지 않는다. 따라서 GitHub가 유일한 SSOT이고, 컨테이너 재시작·캐시 삭제 후에도 같은
검사를 다시 파생할 수 있다. `npm run eval:inline-maintenance`는 10,000개 synthetic
frontmatter에 대한 이 검사 비용의 p95가 200ms 이내인지 측정한다.

### 관련 문서 challenge

- search 시 contradiction/alternative lane
- capture 시 nearest lexical/vector candidate 비교
- 외부 근거 충돌 시 challenge 후보

### 심층 maintenance

- merge/split/reclassify/status transition
- 명시적 tool 호출 또는 작업 종료 위임
- diff와 영향 범위를 제시
- 항상 승인

### 의미 품질 감사

`audit_knowledge(mode=scan)`은 구조 invariant와 별도로 evidence coverage, retrieval regression,
human-readable 언어, 검증 준비도, 문자 무결성, version scope의 품질 신호를 계산한다. 저장소를 바꾸지
않고 후보 ID만 찾으며, `inspect`는 한 후보의 정본·근거·review·regression을 검토 rubric과 함께 제공한다.

감사 finding은 사실 판정이 아니다. 호스트는 최신 권위 출처와 독립 재현으로 주장 범위를 검증하고,
`challenge_knowledge`로 확인·수정·범위 축소·dispute·deprecate를 제안한다. 모든 변경은 기존 privacy,
portability, 완결성, exact digest 승인과 Git commit 이력을 거친다. 감사 상태를 별도 DB나 로컬 큐에
저장하지 않으므로 GitHub가 계속 유일한 SSOT다.

명시적 `maintain_knowledge(mode=scan)`과 `audit_knowledge`의 budget은 원격 snapshot fetch 이후부터
측정한다. `snapshot_elapsed_ms`와 실제 scan 시간을 분리해 원격 API 지연이 검사 건수를 0으로 만들지
않는다.

impact planner는 source/target ID만으로 incoming/outgoing relation, evidence 합집합, open review,
default-search visibility 변화를 계산한다. merge는 여러 source와 한 target, split은 한 source와 여러
target, reclassify는 동일 ID와 새 knowledge type, deprecate는 존재하는 권장 대안을 요구한다. open
review, missing source, invalid arity, source/target overlap은 blocker다. plan은 내용을 합성하거나 commit을
만들지 않으며 모든 structural change에 `atomic_commit_required=true`를 반환한다.

구조 proposal은 현재 HEAD와 impact plan을 묶은 digest를 요구한다. impact에 포함된 모든 entry와 선택적
evidence/review를 한 batch로 재검증하며, 승인 후에만 canonical 문서와 `INDEX.md`를 하나의 Git commit으로
적용한다. 로컬에는 proposal TTL 동안의 일시 데이터 외에 별도 정본이나 영속 maintenance queue를 두지 않는다.

repair planner는 target commit을 곧바로 checkout하거나 과거 내용을 응답에 복사하지 않는다. 부모→target의
managed artifact 변화와 target→현재의 후속 수정·새 의존성을 ID 수준에서 비교한다. 안전한 inverse가
가능하면 `revert`, 후속 작업 보존이 필요하면 `forward-repair`를 선택하며, 어느 쪽이든 현재 HEAD 위에
새 commit을 작성해야 한다. 과거 의미 내용을 현재 schema/timestamp로 재작성하는 책임은 호스트의 완결된
challenge 또는 structural proposal에 남고 planner는 자동 합성하지 않는다.

유지보수 큐를 로컬 정본처럼 저장하지 않는다. stale, relation, status metadata에서 다시 계산한다.

초기 `maintain_knowledge` scan은 entry ID와 frontmatter metadata만 사용한다. stale은 search와 같은
volatility window를 재사용하고, duplicate는 NFKC 정규화·소문자화한 정확한 title만 후보로 삼으며,
taxonomy는 tag가 없는 문서만 보수적으로 표시한다. broken relation scan은 write/search 전에 fail-closed될
repository corruption을 진단할 수 있지만 수정하거나 본문을 반환하지 않는다. 후보와 이유는 ID 순으로
결정적으로 정렬되고, 최대 20개만 반환한다.

## 12. challenge 해결

1. 대상 문서와 claim 범위 식별
2. 새 근거의 source class, 날짜, version 검증
3. 기존 근거와 병렬 비교
4. `confirm-existing | revise | narrow-scope | mark-disputed | deprecate | supersede` 중 결정
5. disputed 진입이면 새 open review를 작성하고, 해소라면 기존 open review의 같은 ID를 resolved로 갱신
6. 기존 evidence를 보존하면서 관련 문서, evidence, review, status를 한 commit으로 변경
7. 검색 회귀 사례 추가

기존 결론이 틀린 경우에도 과거 문서를 즉시 삭제하지 않는다. 후속 문서와 review가 현재 권장을 명확히 가리키게 한다.

## 13. 성능 확장점

규모가 커질 때 고려 순서:

1. FTS query/section tuning
2. selective vector index
3. typed relation traversal
4. hierarchy/community summary의 파생 인덱스
5. GitHub Actions 기반 선택적 prebuild artifact

각 단계는 이전 baseline보다 검색 품질 또는 비용이 유의미하게 개선된 경우만 기본값이 된다. 파생 artifact가 생겨도 Markdown 정본을 대체하지 않는다.
