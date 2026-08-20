# ADR-0007: 유지보수는 MCP 호출에 의해 진행된다

Status: Accepted  
Date: 2026-08-20

## Context

중앙 daemon은 원하지 않지만 지식은 stale, conflict, duplicate 상태를 계속 점검해야 한다.

## Decision

모든 관련 호출에서 200ms 이내의 경량 검사를 수행하고, 심층 challenge·재구성은 명시 호출, 작업 종료 또는 host subagent로 미룬다.

## Consequences

- 사용하지 않는 기간에는 자동 외부 검증이 없다.
- stale 필요성은 원격 metadata에서 언제든 재계산한다.
- 로컬 영속 작업 큐가 필요 없다.
- optional GitHub Actions는 후속 기능이며 v1 핵심이 아니다.

