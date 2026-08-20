# ADR-0010: 독립 예제 계약은 schema v2로 도입하고 v1을 읽기 호환한다

- 상태: Accepted
- 날짜: 2026-08-20

## 맥락

단순한 `Independent example` 자유 서술은 예제가 합성인지, 실행 가능한지, 무엇을 관찰해야 하는지를 결정적으로 검증하지 못한다. 새 필수 구조를 기존 schema v1 문서에 즉시 적용하면 Docker 이미지 업그레이드만으로 과거 저장소가 읽히지 않는다. 반대로 MCP가 기대 결과와 검증 절차를 자동 생성해 migration하면 사용자의 지식 의미를 창작하게 된다.

## 결정

Knowledge document schema v2는 다음을 필수로 한다.

- `Origin: independently-authored-synthetic`
- `Example kind: runnable-code | illustrative-code | conceptual`
- `Synthetic scenario`, `Example`, `Expected result`, `How to verify` 하위 섹션
- kind별 실행 또는 비실행 이유와 관찰 가능한 pass condition
- 지식 문서의 code fence를 독립 예제 안으로 제한

Schema v1 parser와 기본 완결성 검사는 유지한다. v1 정본은 읽기·검색·복구할 수 있지만 새 capture나 update에는 사용할 수 없다. 다음 수정 시 호스트가 의미를 검토해 v2 문서를 완성해야 한다. MCP는 v1 본문을 자동으로 의미 변환하지 않는다.

코드 맥락의 source comparison 자료가 없거나 비교하기에 너무 짧으면 독립성을 추정하지 않고 실패 폐쇄한다. 결정적 baseline은 정규화 token n-gram, 긴 공통 run과 token multiset 유사도를 사용하며 AST 비교와 동등하다고 주장하지 않는다.

## 결과

일반적인 이미지 업그레이드는 기존 저장소를 계속 읽으므로 중단되지 않는다. 새 지식은 더 강한 완결성과 코드 독립성 계약을 갖는다. 과거 문서를 수정할 때는 의미 검토 비용이 발생하지만, 자동 migration이 사실이나 예제를 창작하는 위험을 피한다.
