# ADR-0003: 로컬 Docker stdio와 파일 PAT를 사용한다

Status: Accepted  
Date: 2026-08-20

## Context

상시 서버와 OAuth callback 운영을 피하면서 Codex·Claude Code에서 같은 설치 흐름을 제공해야 한다.

## Decision

호스트가 Docker 컨테이너를 stdio MCP로 시작한다. GitHub 인증은 한 repository에 제한된 fine-grained PAT 파일을 read-only mount한다.

## Consequences

- 컨테이너 재시작 때 재인증하지 않는다.
- Docker가 필수 prerequisite다.
- PAT 회전은 파일 교체로 끝난다.
- token을 environment와 command line에 넣지 않는다.

