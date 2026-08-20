# ADR-0004: Markdown 정본과 파생 인덱스를 분리한다

Status: Accepted  
Date: 2026-08-20

## Context

사람과 LLM이 읽을 수 있는 장기 형식, 빠른 검색, backend 이식성을 동시에 만족해야 한다. 특정 vector DB를 정본으로 삼으면 재구성과 감사가 어려워진다.

## Decision

완결된 Markdown과 typed metadata를 정본으로 저장한다. FTS, vector, graph, hierarchy는 commit SHA와 version에서 파생하는 캐시다.

## Consequences

- cache를 언제든 삭제·재생성할 수 있다.
- 첫 cold build 비용이 있다.
- 증분 색인과 named volume으로 일상 비용을 낮춘다.
- 검색법은 정본 변경 없이 평가·교체할 수 있다.

