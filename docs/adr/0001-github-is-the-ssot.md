# ADR-0001: GitHub repository가 유일한 지식 SSOT다

Status: Accepted  
Date: 2026-08-20

## Context

로컬 MCP는 언제든 종료·삭제될 수 있고 여러 개발 세션이 같은 지식에 접근해야 한다. 사용자는 별도 중앙 서버를 운영하지 않기를 원한다.

## Decision

private GitHub repository의 구성된 branch HEAD만 정본으로 인정한다. 로컬 SQLite/vector/cache/proposal은 모두 재생성 가능하거나 수명이 짧다.

## Consequences

- Git 이력과 복구가 기본 제공된다.
- offline write는 v1에서 지원하지 않는다.
- GitHub 장애 시 read cache는 사용할 수 있어도 정본 갱신은 할 수 없다.
- 후속 backend도 같은 repository port와 SSOT 불변식을 지켜야 한다.

