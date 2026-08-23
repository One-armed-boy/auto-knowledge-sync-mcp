# ADR-0022: version constraint는 strict-write하고 legacy unknown은 검색에 유지한다

Status: Accepted  
Date: 2026-08-23  
Refines: ADR-0004, ADR-0005, ADR-0017

## Context

canonical schema는 `version_scope[].constraint`를 자유 문자열로 허용했지만 검색기는 제한된 숫자 문법만
해석했다. 파싱 실패와 실제 비호환을 모두 `false`로 축약하면서 유효한 기존 지식이 본문 검색과 relation
lane에서 조용히 제외됐다. 또한 comparator 정규식이 `8.x` 접미사를 소비해 wildcard 분기에 도달하지
못했다.

## Decision

- admission과 검색이 하나의 version constraint parser를 공유한다.
- 새 knowledge/evidence mutation은 `all versions`, exact, comparator, caret, tilde, `N.x`, `N.M.x`
  문법만 허용하고 산문·축약을 즉시 거부한다.
- 검색 호환성은 `true | false | null`이다. 파싱 실패를 `false`로 만들지 않는다.
- 과거 저장소의 해석 불가 constraint는 repository read를 막거나 자동 변환하지 않는다. 검색 결과와
  relation lane에 `null`로 유지하고 정확한 warning을 반환한다.
- `prepare_capture`, MCP schema description, canonical JSON Schema와 versioned evaluation corpus가 같은
  허용 문법과 예시를 제공한다.

## Consequences

- 잘못된 신규 constraint는 저장 시점에 한 번의 명확한 오류로 고칠 수 있다.
- 이미지 업그레이드가 기존 SSOT를 차단하거나 의미를 추측해 rewrite하지 않는다.
- legacy unknown 결과는 버전 호환이 증명된 것으로 취급할 수 없으므로 소비자가 외부 최신 출처를
  확인하고 다음 수정에서 정규화해야 한다.
