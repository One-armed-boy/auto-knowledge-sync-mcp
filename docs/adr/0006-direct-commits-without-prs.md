# ADR-0006: v1은 PR 없이 직접 commit한다

Status: Accepted  
Date: 2026-08-20

## Context

개인 private repository에서 MCP proposal 승인과 PR review가 중복된다. PR은 권한·branch·merge 복잡성을 추가한다.

## Decision

승인된 변경은 구성된 단일 branch에 원자적으로 직접 commit한다. base SHA와 non-force ref update로 동시성을 제어한다.

## Consequences

- PAT에 Pull requests 권한이 필요 없다.
- 변경 전 review는 MCP diff 단계가 담당한다.
- 롤백은 새 inverse commit이다.
- 팀 협업이 필요해지면 optional PR adapter를 새 ADR로 검토한다.

