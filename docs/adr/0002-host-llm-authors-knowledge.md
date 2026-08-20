# ADR-0002: 호스트 LLM이 지식을 작성한다

Status: Accepted  
Date: 2026-08-20

## Context

현재 Codex·Claude Code가 작업 맥락을 가장 잘 알고 있다. MCP가 별도 LLM을 호출하면 API key, 비용, 모델 설정과 새로운 데이터 경계가 생긴다.

## Decision

호스트 LLM이 완결된 문서와 독립 예제를 작성한다. MCP는 결정적 검사, reconciliation, 승인과 저장을 담당한다.

## Consequences

- 별도 모델 credential과 중앙 inference가 없다.
- 작성 품질은 host와 instruction에 영향을 받는다.
- MCP schema와 admission gate가 host 편차를 흡수해야 한다.
- 무거운 작성은 host가 지원할 때 서브에이전트로 위임할 수 있다.

