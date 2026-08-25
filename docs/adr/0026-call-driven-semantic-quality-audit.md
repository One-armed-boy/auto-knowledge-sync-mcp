# ADR-0026: 의미 품질 감사는 호출 기반 triage와 challenge로 수행한다

Status: Accepted  
Date: 2026-08-25

## Context

기존 admission과 maintenance는 문서 구조, 민감정보 패턴, evidence graph, stale, 중복, 관계 같은
결정적 invariant를 잘 지킨다. 그러나 근거가 주장 전체를 실제로 뒷받침하는지, 운영 관찰을 합성
재현으로 과장했는지, 범위가 과도한지, 문장이 손상됐는지 같은 의미 품질은 저장 후에도 나빠지거나
새 근거로 달라질 수 있다.

상시 daemon이나 별도 품질 데이터베이스를 두면 서버리스·원격 SSOT 원칙과 충돌한다. 반대로 MCP가
근거 없이 사실을 자동 수정하면 정본의 신뢰를 더 떨어뜨린다.

## Decision

read-only `audit_knowledge`를 추가한다.

- `scan`은 원격 snapshot에서 evidence, retrieval regression, 언어, 검증 상태, 문자 무결성, version
  scope 신호를 결정적으로 계산하고 entry ID와 finding만 반환한다.
- `inspect`는 entry 한 건의 정본, 연결 근거, challenge 이력, retrieval regression과 검토 rubric을
  bounded audit packet으로 반환한다.
- finding은 triage 신호이며 사실 판정이 아니다. 호스트 LLM은 변동 가능한 주장을 현재의 권위 있는
  공개 출처로 다시 확인한다.
- 수정·범위 축소·dispute·deprecate·확인은 기존 `challenge_knowledge → apply_proposal`의 완결 문서,
  privacy, portability, 정확한 digest 승인 계약을 통과해야 한다.
- 불확실한 사실은 MCP가 보충하지 않는다. 근거가 부족하면 주장을 좁히거나 disputed로 표시한다.
- 감사 결과와 cursor는 영속 저장하지 않는다. GitHub Markdown과 review 이력이 유일한 SSOT다.

원격 snapshot을 가져오는 시간은 scan 연산 budget과 분리해 측정한다. 느린 GitHub fetch가 5초였다는
이유로 실제 entry 검사를 0건 수행하는 동작을 허용하지 않는다.

## Consequences

- 저장소를 사용할 때마다 필요에 따라 다시 감사할 수 있고 이미지 재시작 후에도 결과를 재현한다.
- 의미 검토와 최신 공개 자료 확인에는 호스트 모델의 시간과 토큰이 든다.
- 자동 수정 속도보다 근거 추적, 승인, rollback 가능성을 우선한다.
- 새로운 repository schema나 로컬 영속 migration은 필요하지 않다.
