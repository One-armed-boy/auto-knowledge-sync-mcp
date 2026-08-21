# ADR-0019: 안정적인 Compose 런타임 디스크립터를 client 등록 경계로 사용한다

Status: Accepted  
Date: 2026-08-21

## Context

Codex와 Claude Code의 local stdio 등록은 실행 command와 args를 저장한다. `docker run` 명령에 image
digest를 직접 넣으면 안전하게 pin할 수 있지만 image를 올릴 때마다 두 client를 다시 등록해야 한다.
PAT는 파일 경로를 유지하면 교체할 수 있으므로 image에도 같은 안정적인 간접 계층이 필요하다. 별도 daemon,
중앙 control plane 또는 로컬 지식 SSOT를 도입해서는 안 된다.

## Decision

권장 설치 경로는 owner-only Docker Compose runtime descriptor 한 개를 생성하고 client에는 다음과 같은
고정 명령만 등록한다.

```sh
docker compose --file /absolute/path/to/runtime.compose.yaml run --rm --no-deps --no-TTY mcp
```

descriptor는 immutable digest image, owner-only host config/PAT 파일의 read-only bind mount, 재생성 가능한
cache volume, read-only root, capability drop, no-new-privileges와 제한된 tmpfs를 선언한다. PAT 값은 descriptor에
들어가지 않는다. `runtime init`은 기존의 다른 파일을 덮어쓰지 않고 `runtime update-image`만 descriptor의
image digest를 원자적으로 교체한다. image 교체는 별도의 `upgrade --check`와 signature/provenance 검증 뒤
`--verified-release`를 명시한 경우에만 운영 절차상 허용한다.

직접 `docker run` 등록은 개발·호환 경로로 남지만 image 교체 시 재등록이 필요하다.

## Consequences

- PAT는 동일 파일을 owner-only 방식으로 교체하고 image는 descriptor만 갱신하므로 client 재등록이 없다.
- container가 종료되어도 인증 상태가 아니라 host PAT 파일과 GitHub SSOT만 남으므로 재인증이 필요 없다.
- runtime descriptor와 cache는 지식 SSOT가 아니며 삭제 후 재생성할 수 있다.
- Compose v2와 Docker daemon이 prerequisite다.
- descriptor를 임의 편집한 경우 strict parser가 후속 자동 갱신을 거부한다.
