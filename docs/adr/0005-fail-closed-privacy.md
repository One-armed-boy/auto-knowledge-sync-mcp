# ADR-0005: privacy hard gate는 fail-closed다

Status: Accepted  
Date: 2026-08-20

## Context

사내 개발 맥락에서 민감정보 유출 비용은 지식 하나를 놓치는 비용보다 크다. 사람 승인과 탐지 모델 모두 완벽하지 않다.

## Decision

secret, deny rule, source similarity, 필수 privacy scanner 오류와 불확실한 기밀 의미는 쓰기를 차단한다. 승인 설정은 hard gate를 우회하지 않는다.

## Consequences

- 일부 유용한 지식이 오탐으로 차단될 수 있다.
- false-block rate를 별도 품질 지표로 관리한다.
- 조직 정책 승인을 제품이 대신하지 않는다.
- “100% 모든 기밀 탐지”를 마케팅 주장으로 사용하지 않는다.

