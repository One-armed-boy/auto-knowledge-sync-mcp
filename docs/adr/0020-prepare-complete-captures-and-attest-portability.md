# ADR-0020: 완결성은 유지하고 capture 준비와 이식성 판단을 명시한다

Status: Accepted  
Date: 2026-08-22

## Context

첫 `capture_knowledge` 호출은 frontmatter, 순서가 고정된 13개 섹션, evidence card와 독립 예제 계약을 모두 알아야 한다. 호스트가 이 구조를 오류 응답으로 하나씩 발견하면 왕복과 토큰 비용이 커지고, 작업 종료 시점에는 지식을 아예 남기지 않을 가능성이 높다.

완화된 `provisional` 초안을 먼저 커밋하는 대안은 포착률을 높이지만, 이 프로젝트의 핵심 불변식인 “나중에 원문 세션 없이 1차 이해가 가능한 완결 지식만 SSOT에 저장한다”와 충돌한다. 또한 deterministic scanner는 조직 고유 설정·수치·토폴로지의 모든 의미를 검출할 수 없는데, 기존 입력에는 호스트가 이식성 판단을 명시하는 필드가 없었다.

## Decision

- read-only `prepare_capture`를 추가한다. 도구는 UUIDv7, timestamp, 13개 섹션, verification basis별 evidence card, source context와 portability skeleton을 한 번에 반환하며 어떤 저장소에도 쓰지 않는다.
- 반환값의 `{{...}}` 표식은 entry, evidence와 attestation 어디에 남아 있어도 admission을 거부한다.
- `provisional`도 완결성·evidence 요구를 그대로 지킨다. 이 상태는 초안이 아니라 검증 확실성과 후속 계획을 나타낸다.
- 호스트 지침은 결론이 생긴 즉시 `prepare_capture`를 호출하고, 가능한 경우 skeleton 작성을 서브에이전트에 맡기도록 한다. 작업 종료 시 누락 점검은 보조 경로다.
- capture와 완결된 challenge revision은 `portability_attestation`을 요구한다. 조직 고유 사실 제거와 source-context 독립성을 선언하고 40~1,000자의 이유를 쓴다.
- private context가 최종 주장에 실질적으로 영향을 줬으면 `derivation`은 반드시 `generalized-private-context`다. 그렇지 않으면 public, synthetic, mixed verification basis 중 하나를 쓴다.
- attestation은 privacy scan, proposal digest, 승인 diff와 apply 직전 재검사에 포함하지만 canonical knowledge frontmatter에는 중복 저장하지 않는다.

## Consequences

- 첫 capture 전에 전체 계약을 한 번에 알 수 있고, 미완성 문서를 GitHub SSOT에 넣지 않는다.
- 작성 비용을 세션 종료에 몰지 않고 조기에 분리할 수 있다.
- 승인자는 “왜 이 지식이 원래 환경 밖에서도 참인가”를 직접 검토할 수 있다.
- attestation은 의미 기반 기밀 탐지의 증명이 아니다. 거짓 선언이나 패턴에 없는 proprietary semantics를 MCP가 완전히 판별하지 못하므로 조직 정책과 사람 검토가 계속 필요하다.
- capture/challenge 입력 계약은 0.x minor release에서 breaking change로 공지한다. repository schema와 기존 canonical 문서는 변경하지 않으므로 원격 migration은 필요 없다.
