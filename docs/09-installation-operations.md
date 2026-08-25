# 설치, 설정 및 운영 명세

## 1. UX 목표

PAT 파일과 저장소 주소를 준비한 사용자가 5분 안에 연결할 수 있어야 한다. 기본 사용자는 config YAML을 직접 편집하지 않는다.

필수 입력:

1. `owner/repository`
2. fine-grained PAT 파일

나머지는 안전한 기본값이다.

## 2. 배포물

- public source repository, Apache-2.0
- GHCR multi-architecture image
- immutable semantic version tag와 digest
- SBOM, provenance attestation, vulnerability report, signature
- release notes와 migration compatibility table
- source build instructions

현재 source checkout에서는 다음 명령으로 release와 같은 runtime stage를 로컬 빌드할 수 있다.

```sh
docker build --tag auto-knowledge-sync-mcp:local .
DOCKER_IMAGE=auto-knowledge-sync-mcp:local npx vitest run test/docker-image.test.ts
```

### 2.1 자격 증명 없는 평가

release의 `image-digest.txt`를 내려받으면 repository, PAT, config 없이 실제 stdio 계약을 먼저 확인할 수 있다.

```sh
curl -fsSL \
  https://github.com/One-armed-boy/auto-knowledge-sync-mcp/releases/latest/download/image-digest.txt \
  --output /tmp/auto-knowledge-sync-image-digest.txt
IMAGE_REF="$(tr -d '\r\n' < /tmp/auto-knowledge-sync-image-digest.txt)"

claude mcp add --transport stdio --scope user auto-knowledge-sync-preview \
  -- docker run --rm -i "$IMAGE_REF" serve --stdio --memory
```

`--memory`는 GitHub API, PAT, migration, local SQLite를 사용하지 않는다. 프로세스 종료 시 데이터가 사라지는 평가 전용 adapter이며 SSOT가 아니다. `repository_status`, 9개 tool discovery, `prepare_capture`, capture proposal/apply/read/search/audit 계약을 확인한 뒤 preview 등록을 제거한다. Codex에서는 같은 Docker command를 `codex mcp add auto-knowledge-sync-preview -- ...` 뒤에 전달한다.

### 2.2 Fresh-install gate

source checkout에서 다음 gate를 실행하면 원격 repository나 PAT 없이 최소 설치 계약을 확인한다.

```sh
npm run gate:fresh-install
```

gate는 임시 directory에 최소 config를 생성하고 owner-only 권한, Codex·Claude Code 명령 생성,
immutable image와 read-only Docker flags, PAT 회전·image digest 변경 뒤에도 동일한 stable runtime 등록
명령이 유지되는지, in-memory MCP initialize/tool discovery를 검사한다. 결과는
비밀과 원문 없이 JSON으로 출력하며 `setup_seconds`, `within_five_minute_budget`,
`remote_repository_gate: not_run`을 포함한다. 이 gate는 GitHub에 commit하거나 PAT를 읽지 않는다.

### 2.2.1 STDIO client smoke gate

Codex와 Claude Code의 사용자 설정 파일을 자동으로 수정하지 않는 protocol-level gate도 제공한다.
이 gate는 실제 stdio child process를 시작해 initialize, 9개 tool discovery, prepare, capture proposal/apply,
read-after-write, search-after-write를 순서대로 검증한다.

```sh
npm run gate:client-smoke
```

`generated_client_contracts`는 두 client에 대해 생성된 등록 명령의 계약을 나타내고,
`external_client_processes`는 의도적으로 `not_run`이다. 실제 Codex/Claude Code 설치에서의 `mcp add/get/list`,
tool discovery와 read/write 확인은 사용자의 client 설정을 변경할 수 있으므로 release 전 수동 gate로
실행한다. 결과 schema는 [`client-smoke-gate-report.schema.json`](../spec/schemas/client-smoke-gate-report.schema.json)이다.

호스트별 계약은 [`spec/fresh-install-matrix.json`](../spec/fresh-install-matrix.json)에 고정한다.

| profile | 실행 환경 | 추가 전제 |
|---|---|---|
| linux | Linux + Docker Engine | Docker daemon 실행 |
| macos | macOS + Docker Desktop | Docker Desktop 실행, file sharing 허용 |
| windows | Windows + Docker Desktop | Docker Desktop 실행, absolute Windows path |
| wsl | WSL2 + Docker Desktop integration | WSL distribution 안에서 실행 |

```sh
node scripts/fresh-install-gate.mjs --profile linux
node scripts/fresh-install-gate.mjs --profile macos --static
node scripts/fresh-install-gate.mjs --profile wsl --static
```

`--static`은 Docker daemon이 없는 환경에서 파일·명령·설정 계약만 확인한다. hosted CI는 Linux,
macOS, Windows에서 gate를 실행하지만 WSL2의 distribution 설치와 재부팅은 자동화하지 않는다. 따라서
실제 WSL2 실행은 release 전 수동 gate이며, 결과를 임의로 통과 처리하지 않는다.

### 2.3 실제 private repository round-trip gate

M2의 실제 GitHub 쓰기·복구 검증은 일반 지식 저장소가 아니라 새로 만든 disposable private repository에서만
실행한다. 다음 명령은 repository를 실제로 초기화하고 built-in synthetic entry와 evidence를 승인·커밋한다.

```sh
npm run gate:github-private -- \
  --repository owner/disposable-gate \
  --token-file /absolute/path/to/github_pat \
  --confirm-disposable-repository owner/disposable-gate
```

`--confirm-disposable-repository`는 `--repository`와 정확히 일치해야 한다. gate는 다음 경계 중 하나라도
충족하지 않으면 GitHub write 전에 실패한다.

- repository가 private이고 GitHub가 contents write 권한을 보고함
- 완전히 empty이거나 이미 bootstrap됐지만 canonical artifact가 0건임
- 또는 이 gate가 이전에 남긴 단일 synthetic probe와 정확히 일치함

다른 knowledge/evidence/review/regression case가 하나라도 있으면 일반 사용자 저장소로 간주해 거부한다.
첫 실행은 approval-required proposal의 digest를 적용하고, 새 local cache와 새 application instance로
GitHub HEAD만 읽어 `get`과 `search`를 다시 검증한다. probe는 remote commit history에 남으므로 이 gate는
삭제 가능한 전용 test repository에서만 실행한다. 재실행은 동일 probe를 검증만 하며 중복 commit하지 않는다.

stdout report에는 repository·branch·HEAD의 짧은 SHA-256 fingerprint, aggregate condition과 check만
들어간다. repository slug, PAT 값·경로, GitHub URL, request/response body, entry/evidence 본문은 기록하지
않는다. 실패 report도 raw exception 대신 bounded code와 일반 remediation만 출력한다. 결과 계약은
[`private-repository-gate-report.schema.json`](../spec/schemas/private-repository-gate-report.schema.json)이다.

이 gate는 secret이 없는 pull request CI에서 자동 실행하지 않는다. 실행 결과를 release evidence로 채택할
때는 disposable repository 생성 시점, fine-grained PAT permission 화면, JSON report를 함께 사람이 검토하되
PAT 값과 repository URL은 artifact에 넣지 않는다.

Dockerfile은 Node 24 build image와 shell·package manager가 없는 distroless Node runtime을 digest로 고정하고 build dependency와 production dependency를 분리한 뒤,
최종 stage에 `dist`, production dependency, package metadata만 복사한다. 최종 process는 numeric non-root 사용자로
실행하며 daemon healthcheck를 두지 않는다. Docker build context도 package metadata, TypeScript 설정,
`src`만 허용하는 allowlist라서 작업 디렉터리의 임의 secret/config 파일을 daemon에 전달하지 않는다. CI는 `--read-only`, capability 전체 제거,
`no-new-privileges`, 제한된 `/tmp` tmpfs 조건에서 in-memory stdio MCP를 시작하고 initialize 및 tool
discovery를 수행한다. GitHub mode에서는 아래 런타임 명령처럼 PAT read-only mount와 cache volume이
추가로 필요하다. multi-architecture publish, installer 입력용 digest pinning metadata와 supply-chain
gate는 아래 release workflow가 담당한다.

### 2.4 Multi-architecture release

GitHub Release를 publish하면 `.github/workflows/release-image.yml`이 release tag의 source를 checkout해
`linux/amd64`와 `linux/arm64`를 하나의 GHCR candidate manifest로 build한다. release tag는 `v`와
`package.json` version을 결합한 값과 정확히 같아야 하므로, 예를 들어 package version `0.4.0`은
`v0.4.0`만 허용한다. workflow는 `latest` tag를 만들지 않고 semver tag와 commit SHA tag만 만든다.

candidate는 먼저 run/attempt 범위의 임시 tag로만 push된다. registry manifest에서 두 platform digest를
각각 해석하고 SPDX JSON SBOM을 생성한 뒤 Grype로 모두 검사한다. fix 유무와 관계없이 high 또는 critical
finding은 기본적으로 정식 tag 승격, 서명, 최종 artifact 생성을 중단한다. 예외는
`security/release-vulnerability-policy.json`에 CVE, package name/type/version, 적용 platform, upstream
advisory, OpenVEX `not_affected` justification과 실행 경로 분석이 모두 정확히 기록된 경우뿐이다. 정책은
검토일로부터 최대 90일 안에 만료해야 하며, package version이 달라지거나 예외 finding이 사라져 stale이
되거나 새 finding이 생기면 gate가 실패한다. 전체 미수정 finding을 일괄 제외하는 `only-fixed` 완화는 쓰지
않는다. 실패 보고서는 `candidate-security-<release-tag>-<attempt>` artifact로 남는다.

두 scan이 통과하면 manifest digest에 GitHub OIDC 기반 Cosign keyless signature와 GitHub SLSA build
provenance를 생성하고, platform별 SBOM도 해당 platform digest에 attest한다. workflow 자체가 다음을
재검증한 뒤에만 동일 digest를 semver와 commit SHA tag로 승격한다.

- Cosign certificate identity가 정확한 repository, workflow와 release tag ref를 가리킴
- OIDC issuer가 `https://token.actions.githubusercontent.com`
- provenance signer workflow, source commit과 source tag ref가 현재 release와 일치함
- runner가 GitHub-hosted runner임

BuildKit image에도 SPDX SBOM과 `mode=max` provenance를 포함한다. 외부 action은 모두 40자리 commit SHA로
고정한다. 최종 성공 run은 `verified-release-<release-tag>` artifact에 다음 immutable reference와
전체 검증 evidence를 90일간 보관한다. signature와 registry attestation은 image digest와 함께 유지된다.

```text
ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<manifest-digest>
```

artifact에는 `release-manifest.json`, platform digest, platform별 SBOM과 원본 vulnerability JSON,
machine-readable gate 결과, OpenVEX 문서, 적용된 예외 정책, Cosign/GitHub 검증 결과, signed Sigstore
bundle 세 개와 `release-evidence-checksums.txt`도 들어간다. release manifest는
application version, source revision, immutable image reference, 지원 repository/config schema 범위와
`linux/amd64`·`linux/arm64` platform, 취약점 정책 ID/digest/만료 시각을 담는다. `upgrade --check`는 이 bounded JSON 파일을 입력으로
사용하며 symlink, 상대 경로, mutable image tag, malformed digest를 거부한다.

성공한 workflow는 설치에 필요한 `image-digest.txt`, `release-manifest.json`,
`release-evidence-checksums.txt`와 감사용 `vulnerability-gate.json`, `release.openvex.json`을 GitHub
Release asset으로도 첨부한다. 따라서 신규 사용자는 Actions artifact 권한이나 source build 없이 latest
release의 immutable image reference와 취약점 판정 근거를 내려받을 수 있다.

상세 결정과 실패 candidate 처리 경계는 [ADR-0018](adr/0018-gate-release-tags-on-platform-supply-chain-evidence.md)에 기록한다.

이미지 tag만 복사하지 않고 installer가 선택한 version의 digest를 stable runtime descriptor에 기록한다.
현재 `upgrade --check`는 어떤 파일·repository·client 설정도 바꾸지 않는 preflight이며 실제 digest 변경은
검증 후 `runtime update-image --verified-release`로 수행하는 별도 명시적 작업이다.

## 3. 호스트 파일

호스트에서 권장하는 기본 위치 (init은 이 중 `config.yaml`만 생성):

```text
~/.config/auto-knowledge-sync/
├─ config.yaml
└─ secrets/
   └─ github_pat
```

cache는 host path가 아니라 Docker named volume `auto-knowledge-sync-cache-v1`을 기본 사용한다.

config 파일은 편의를 위한 생성물이다. `serve --repository owner/repo`를 사용하면 config 없이도 모든 built-in default로 실행할 수 있다. 고급 설정이 필요해질 때만 config mount를 추가한다.

권한:

- directory: `0700`
- config: `0600`
- PAT: `0600`
- symlink·directory·device를 PAT 파일로 허용하지 않는다.

macOS·WSL의 실제 mount 동작 때문에 container 내부 mode는 host와 다를 수 있으므로, host init 단계와 container read 단계에서 각각 검증한다.

## 4. 최소 설정

init이 생성하는 최소 YAML:

```yaml
schema_version: 1
repository:
  slug: owner/private-knowledge
```

내부 기본값:

```yaml
repository:
  branch: auto-detect
publishing:
  approval_mode: always
privacy:
  fail_closed: true
search:
  lexical: true
  vector:
    enabled: false
maintenance:
  inline_budget_ms: 200
logging:
  level: info
  content: never
```

세부 형식은 [`spec/schemas/config.schema.json`](../spec/schemas/config.schema.json)에 있다.

설정 해석 우선순위는 제한적으로 `--repository` 같은 비민감 CLI 식별자, config, built-in default 순이다. approval/privacy를 환경변수로 조용히 완화하는 경로는 제공하지 않는다.

## 5. 선택 설정

```yaml
schema_version: 1
repository:
  slug: owner/private-knowledge
  branch: main

publishing:
  approval_mode: on_risk

privacy:
  custom_rules_file: /config/company-policy.yaml
  require_source_comparison_for_code_context: true

search:
  vector:
    enabled: false

maintenance:
  inline_budget_ms: 200
```

- custom privacy rule은 built-in을 약화할 수 없다.
- 현재 release image는 lexical 검색만 지원하므로 `search.vector.enabled: true`는 거부된다. vector adapter가
  별도 release로 지원될 때에만 해당 옵션과 `model_id`를 사용한다.
- `require_source_comparison_for_code_context`는 명시성을 위한 고정 true 값이며 false로 완화할 수 없다.
- PAT 값은 config에 둘 수 없다.
- unknown field는 오타를 숨기지 않도록 기본적으로 오류다.
- 이전 schema는 호환 adapter로 읽으며, read-only config를 자동 덮어쓰지 않는다.
- legacy config를 읽으면 `doctor`가 warning을 표시하며, 새 config 생성은 별도 output directory에서만 수행한다.

## 6. Docker-only init

문서상의 placeholder는 release tooling이 실제 owner, version, digest로 치환한다.

```sh
PAT_FILE=<ABSOLUTE_PAT_FILE>
CONFIG_DIR=<ABSOLUTE_CONFIG_DIR>

docker run --rm -it \
  --mount type=bind,src=${PAT_FILE},dst=/run/secrets/github_pat,readonly \
  --mount type=bind,src=${CONFIG_DIR},dst=/output \
  ghcr.io/<owner>/auto-knowledge-sync-mcp@sha256:<digest> \
  init --repository owner/private-knowledge --output-dir /output
```

위 명령은 host의 `${CONFIG_DIR}/config.yaml`을 생성한다. PAT는 `/run/secrets/github_pat`로
읽기 전용 마운트되며 config에 복사되지 않는다. host PAT는 먼저 regular file과 `0600` 권한으로
만든다. 기존 config가 다르면 init은 실패하고 덮어쓰지 않는다. source checkout에서 실행할 때도
같은 동작이며, `--output-dir`를 생략하면 `~/.config/auto-knowledge-sync`에 생성한다.

승인 모드, custom privacy rule을 바꾸는 경우에만 추가 옵션을 명시한다.

```sh
PAT_FILE=<ABSOLUTE_PAT_FILE>
CONFIG_DIR=<ABSOLUTE_CONFIG_DIR>
PRIVACY_FILE=<ABSOLUTE_PRIVACY_RULES_FILE>

docker run --rm -it \
  --mount type=bind,src=${PAT_FILE},dst=/run/secrets/github_pat,readonly \
  --mount type=bind,src=${CONFIG_DIR},dst=/output \
  --mount type=bind,src=${PRIVACY_FILE},dst=/config/privacy-rules.yaml,readonly \
  ghcr.io/<owner>/auto-knowledge-sync-mcp@sha256:<digest> \
  init --advanced --repository owner/private-knowledge --output-dir /output \
  --approval-mode on_risk --privacy-rules-file /config/privacy-rules.yaml
```

init:

1. PAT 파일 존재·권한 검사
2. GitHub repository metadata와 권한 확인
3. empty repository면 schema bootstrap
4. config 생성
5. 생성된 config 경로와 다음 `serve` 명령 출력

기본 init은 저장소와 PAT 외 설정을 요구하지 않는다. `init --advanced`에서만 승인 모드와
custom policy 같은 선택 설정을 명시할 수 있다. vector는 현재 image에서 지원하지 않는다.

자동 감지한 기본 branch가 직접 쓰기를 금지하면 init은 임의로 ruleset을 변경하지 않는다. 사용자가 같은 repository의 writable knowledge branch를 지정해야 하며, PR-only repository는 v1 write 대상으로 사용할 수 없다.

## 7. 권장 stable Compose 런타임

Codex와 Claude Code에는 image digest 자체가 아니라 owner-only runtime descriptor 경로를 등록한다.
먼저 host CLI에서 descriptor를 한 번 생성한다. config와 PAT는 기존 absolute path의 owner-only regular
file이어야 하며 descriptor directory는 `0700`, 파일은 `0600`으로 생성된다. 기존 내용이 다르면 덮어쓰지
않는다.

```sh
auto-knowledge-sync runtime init \
  --runtime-file /absolute/path/to/runtime.compose.yaml \
  --image-ref ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<64-hex-digest> \
  --host-config-file /absolute/path/to/config.yaml \
  --host-token-file /absolute/path/to/github_pat
```

JSON 결과의 `client_commands`에 Codex와 Claude Code 등록 명령이 함께 나온다. 생성된 descriptor는 다음
고정 command를 실행하며 image digest, config/PAT bind와 cache volume은 descriptor 안에서 관리한다.

```sh
docker compose --file /absolute/path/to/runtime.compose.yaml \
  run --rm --no-deps --no-TTY mcp
```

descriptor에는 PAT 값이나 지식 원문이 들어가지 않는다. PAT 회전은 동일 경로의 파일 내용을 안전하게
교체하는 것으로 끝나고, 검증된 image upgrade는 descriptor만 원자적으로 갱신한다. 두 경우 모두 client
등록 command는 바뀌지 않는다. 이미 실행 중인 MCP container는 종료·재시작해야 새 PAT inode 또는 image를
사용한다. 이는 client 설정 삭제·재등록이 아니라 해당 client의 MCP process 재시작이다. container와 local
cache가 사라져도 GitHub SSOT에는 영향이 없다.

```sh
auto-knowledge-sync runtime update-image \
  --runtime-file /absolute/path/to/runtime.compose.yaml \
  --image-ref ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<new-64-hex-digest> \
  --verified-release
```

`--verified-release`는 검증을 대신하지 않는다. 먼저 `upgrade --check`, Cosign signature와 GitHub
provenance 검증을 완료했다는 명시적 확인이다. mutable tag는 거부된다. descriptor를 임의로 확장하거나
권한을 완화하면 strict reader가 자동 image update를 거부한다.

### 7.1 직접 Docker 등록 호환 경로

stdio에는 TTY를 할당하지 않는다.

```sh
docker run --rm -i \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --mount type=bind,src=<ABSOLUTE_CONFIG_FILE>,dst=/config/config.yaml,readonly \
  --mount type=bind,src=<ABSOLUTE_PAT_FILE>,dst=/run/secrets/github_pat,readonly \
  --mount type=volume,src=auto-knowledge-sync-cache-v1,dst=/var/lib/auto-knowledge-sync \
  ghcr.io/<owner>/auto-knowledge-sync-mcp@sha256:<digest> \
  serve --stdio --config-file /config/config.yaml
```

config를 생략하는 최소 경로는 config mount를 제거하고 마지막에 `--repository owner/private-knowledge`를 추가한다.
컨테이너의 cache 경로는 별도 설정 없이 `/var/lib/auto-knowledge-sync`다. Docker 밖의 local client command
generator는 컨테이너 전용 경로를 재사용하지 않고 `~/.cache/auto-knowledge-sync`를 실제 absolute path로
확장해 `--cache-dir`에 항상 넣는다. 직접 Node 명령을 작성할 때도 writable absolute cache path를 명시해야
한다. 상대 경로와 최종 symlink directory는 거부한다.

이 직접 명령은 개발·호환용이며 image digest가 command에 포함되므로 upgrade 때 client 재등록이 필요하다.
MCP 설정의 command/args는 shell expansion을 보장하지 않으므로 installer는 `~`와 `$HOME`이 아닌 실제 absolute path를 출력한다.

## 8. Codex 등록

현재 CLI 형태의 기준:

```sh
codex mcp add auto-knowledge-sync -- docker compose \
  --file /absolute/path/to/runtime.compose.yaml run --rm --no-deps --no-TTY mcp
```

확인:

```sh
codex mcp get auto-knowledge-sync
codex mcp list
```

release 테스트는 지원 Codex 버전에서 실제 `mcp add/get/list`, tool discovery와 한 번의 read-only call을 수행한다. 제품 문서의 정적 명령보다 init이 현재 감지한 client 버전에 맞춰 출력한 명령을 우선한다.

## 9. Claude Code 등록

Claude Code는 local stdio server와 user scope를 공식 지원한다. [공식 MCP 연결 문서](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --transport stdio --scope user auto-knowledge-sync \
  -- docker compose --file /absolute/path/to/runtime.compose.yaml \
  run --rm --no-deps --no-TTY mcp
```

확인:

```sh
claude mcp get auto-knowledge-sync
claude mcp list
```

Claude Code 내부에서는 `/mcp`로 연결 상태를 확인한다.

## 10. 호스트 활성화

MCP server instructions가 기본 read-first 규칙을 초기화 응답에 포함하므로 MCP만 연결해도 별도 host 설정 없이 사용할 수 있다. Claude Code의 deferred tool search에서는 `search_knowledge` 하나만 focused preload 대상으로 표시한다. 검색은 쓰기 절차와 분리된 read-only 흐름이며 결과를 최신 권위로 간주하지 않는다.

작성 언어도 별도 초기 설정 없이 동작한다. 기본 `prepare_capture.content_language: auto`에서 호스트는 마지막 실질적인 사용자 메시지의 언어로 사람이 읽는 내용을 작성한다. 사용자가 특정 언어를 요청하면 이를 우선하며, 필요할 때만 BCP 47 태그를 tool input으로 넘긴다. 감지를 위해 대화 원문을 MCP나 hook에 보내지 않고 canonical heading과 machine value는 번역하지 않는다.

호스트의 자동 호출률을 더 높이려면 공용 Agent Skill을 user scope에 복사한다. Skill은 Claude Code와 Codex가 공유하는 `SKILL.md` 형식이며 상세 본문은 trigger 후에만 로드된다.

```sh
INTEGRATION_DIR="$(mktemp -d)"
curl -fsSL \
  https://github.com/One-armed-boy/auto-knowledge-sync-mcp/releases/latest/download/host-integrations.tar.gz \
  --output "$INTEGRATION_DIR/host-integrations.tar.gz"
tar -xzf "$INTEGRATION_DIR/host-integrations.tar.gz" -C "$INTEGRATION_DIR"
mkdir -p "$HOME/.claude/skills" "$HOME/.codex/skills"
cp -R "$INTEGRATION_DIR/integrations/agent-skills/auto-knowledge-sync" "$HOME/.claude/skills/"
cp -R "$INTEGRATION_DIR/integrations/agent-skills/auto-knowledge-sync" "$HOME/.codex/skills/"
```

Skill의 핵심:

- 기술 조사·설계·version 선택·troubleshooting 초기에 read-only 검색
- 결과를 prior knowledge로만 사용하고 변동 가능한 사실 재검증
- read lane과 write lane 분리
- 중요한 기술적 결론이 안정됐을 때만 포착
- 결론이 생긴 즉시 `prepare_capture`로 저장 없는 skeleton 준비
- 마지막 실질적인 사용자 메시지의 언어로 사람이 읽는 내용을 작성하고 명시적 언어 요청 우선
- 작업 종료 시 한 번 누락 점검
- 호스트가 완결된 문서와 독립 예제를 작성
- 민감 원문 최소화
- 무거운 정리는 가능한 경우 서브에이전트로 위임

`runtime init`은 두 client의 권장 stable 등록 명령을 출력한다. 기존 descriptor에서 명령만 다시 확인하려면
`doctor --client-commands --runtime-file /absolute/path/to/runtime.compose.yaml`을 사용한다. 실제 absolute
path만 허용한다. 조직의 managed policy가 user MCP를 금지하면 이를 우회하지 않고 진단만 제공한다.

Agent Skill을 설치할 수 없는 환경에서는 다음 fallback instruction template을 사용자 지침에 추가한다.

- Codex: [`templates/codex/AGENTS.md`](../templates/codex/AGENTS.md)
- Claude Code: [`templates/claude-code/CLAUDE.md`](../templates/claude-code/CLAUDE.md)

template은 MCP 도구를 자동 호출하거나 파일을 덮어쓰지 않는다. 사용자가 검토한 뒤 user-scope
instruction에 복사하며, 기존 지침 파일은 자동으로 수정하지 않는다.

### 선택적 hook

hook은 host 설정을 수정하고 command를 실행하므로 자동 설치하지 않는다. 조직 정책과 파일 내용을 검토한 사용자가 명시적으로 활성화한다.

- Claude Code: [`integrations/claude-code/hooks`](../integrations/claude-code/hooks)의 script를 `$HOME/.claude/auto-knowledge-sync/`에 복사하고 `settings.fragment.json`의 hook 배열을 기존 `$HOME/.claude/settings.json`에 병합한다. 첫 `WebSearch`/`WebFetch` 전에 세션당 한 번만 리마인드하며 knowledge search가 먼저 실행됐으면 침묵한다.
- Codex: [`integrations/codex/hooks`](../integrations/codex/hooks)의 script를 `$HOME/.codex/auto-knowledge-sync/`에 복사하고 `hooks.json` 항목을 기존 `$HOME/.codex/hooks.json`에 병합한다. Codex hosted web search는 `PreToolUse` 대상이 아니므로 startup과 compaction에서만 context를 갱신한다.

두 hook 모두 advisory·fail-open이다. 검색이나 외부 도구를 차단하지 않고 query·tool input·지식 본문을 저장하지 않는다. Claude의 once-per-session marker는 임시 디렉터리에 SHA-256 session filename과 빈 내용만 만들며 SessionEnd에서 제거한다. 기존 settings나 hooks 파일을 template으로 덮어쓰지 않는다.

## 11. `doctor`

현재 doctor는 remote repository와 migration compatibility를 네트워크 read-only 경로로 확인한다.
기본 출력은 사람이 읽는 text이며, `--json`은 schema version이 고정된 자동화용 envelope를 출력한다.

```text
doctor checks
├─ repository private/readable
├─ PAT push permission report
├─ branch and repository schema
├─ repository HEAD
└─ migration compatibility
```

향후 client/runtime smoke test를 추가하더라도 기존 JSON 필드는 유지한다.

```sh
node dist/cli.js doctor --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat

node dist/cli.js doctor --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat --json

node dist/cli.js doctor --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat --client-commands
```

JSON 결과의 핵심 구조는 다음과 같다.

```json
{
  "schema_version": 1,
  "ok": true,
  "status": "pass",
  "checks": [{ "id": "repository-private", "status": "pass", "message": "..." }],
  "diagnostics": {},
  "next_steps": ["Start the MCP server with serve --stdio."]
}
```

기존 계약과의 호환을 위해 `diagnostics` 원본은 비밀 없이 그대로 보존한다. 실패가 있으면 text와
JSON 모두 `status: fail`, 프로세스 exit code `1`을 반환한다. 경고만 있으면 `status: warn`과
exit code `0`이다. config/PAT/auth 같은 startup 실패는 `checks: []`와 함께 `error.code`,
`error.message`, `error.remediation`을 같은 JSON envelope에 담는다.

기본 command generator는 host에 설치된 `auto-knowledge-sync` 실행 파일을 사용한다. 권장 Docker 경로는
stable runtime descriptor를 가리키므로 PAT나 image digest가 client 설정에 들어가지 않는다.

```sh
node dist/cli.js doctor --config-file /home/user/config.yaml \
  --token-file /home/user/github_pat --client-commands \
  --runtime-file /home/user/runtime.compose.yaml
```

직접 Docker 명령이 필요한 호환 경로에서는 mutable tag를 허용하지 않도록 digest와 host mount 경로를
명시한다.

```sh
node dist/cli.js doctor --config-file /home/user/config.yaml \
  --token-file /home/user/github_pat --client-commands \
  --image-ref ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<64-hex-digest> \
  --host-config-file /home/user/config.yaml \
  --host-token-file /home/user/github_pat
```

컨테이너 내부의 `/config/config.yaml`·`/run/secrets/github_pat` 경로를 host 경로로 추정하지 않도록
Docker mode에서는 `--host-config-file`과 `--host-token-file`을 별도로 요구한다. 생성 명령은 PAT
값을 포함하지 않고 read-only root, capability drop, no-new-privileges, cache volume을 유지한다.

```text
planned extensions
├─ Docker/runtime version
├─ cache integrity and free space
├─ MCP stdio protocol smoke test
└─ client registration hints
```

출력은 `PASS | WARN | FAIL`, 안전한 이유와 한 가지 다음 행동을 제공한다. `--json`은 자동화 가능한 stable schema를 사용한다.

## 12. 문제 해결과 보안 운영

### `config path must be absolute` 또는 권한 오류

`~`, `$HOME`, 상대 경로와 symlink를 제거하고 실제 absolute path를 사용한다. config directory는
`0700`, config와 PAT는 `0600`이어야 한다. Windows에서는 NTFS ACL을 owner-only로 설정하고 Docker
Desktop file sharing 대상에 directory를 추가한다.

### Docker가 image를 시작하지 않거나 MCP tool이 보이지 않음

1. `docker version`으로 daemon 연결을 확인한다.
2. `docker image inspect <digest-pinned-image>`로 image와 entrypoint를 확인한다.
3. stdio에 `-t`/`--tty`를 붙이지 않는다.
4. `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, PAT/config read-only mount를 유지한다.
5. `docker run ... serve --stdio --memory`로 GitHub와 무관한 tool discovery를 먼저 확인한다.

WSL에서는 Linux 경로(`/mnt/c/...`)와 Docker Desktop이 노출한 Windows 경로를 섞지 않는다. PAT와
config는 WSL 파일시스템에 두고 Docker Desktop의 해당 경로 공유를 명시한다.

### `doctor`가 PAT 또는 repository 권한을 거부함

PAT 값을 command line, config, issue, log에 넣지 않는다. regular file인지와 `0600`을 확인하고,
fine-grained PAT에 대상 private repository의 Metadata read와 Contents read/write만 부여한다. organization
SSO가 필요한 경우 조직 정책에 따라 PAT를 승인한다. 권한을 넓혀서 오류를 우회하지 않는다.

### `upgrade --check`가 `blocked` 또는 supply-chain WARN을 반환함

candidate의 version·repository·schema 범위를 먼저 확인한다. `supply-chain-verification: WARN`은 실패가
아니라 현재 CLI가 외부 verifier를 내장하지 않는다는 뜻이다. release artifact checksum을 확인한 뒤,
documented Cosign certificate identity와 GitHub attestation signer workflow를 별도로 검증하고서만 digest를
stable runtime descriptor에 반영한다. mutable tag, same-version digest replacement, downgrade는 적용하지 않는다.

### 보안 신고

PAT, private Markdown, source comparison material, raw logs를 신고 내용에 첨부하지 않는다. 안전한
신고 경로와 지원 release 범위는 repository root의 [`SECURITY.md`](../SECURITY.md)를 따른다.

## 13. 업그레이드

1. release notes와 supported schema range 표시
2. GitHub release의 `verified-release-<release-tag>` artifact를 내려받음
3. `upgrade --check`로 version, image repository, digest identity, repository/config schema를 read-only preflight
4. signature와 provenance 검증
5. stable runtime descriptor의 image digest 원자적 갱신
6. 새 이미지 첫 실행에서 자동 migration
7. `repository_status`와 smoke test

host CLI에서 검사하는 예시는 다음과 같다. 이 명령은 현재 repository에 read request만 수행하며 config,
PAT, release manifest, GitHub repository를 수정하지 않는다.

```sh
auto-knowledge-sync upgrade --check \
  --current-image ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<current-digest> \
  --release-manifest /absolute/path/to/release-manifest.json \
  --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat
```

Docker-only 사용자는 현재 digest의 image에 config, PAT와 manifest를 모두 read-only mount한다.

```sh
docker run --rm \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --mount type=bind,src=<ABSOLUTE_CONFIG_FILE>,dst=/config/config.yaml,readonly \
  --mount type=bind,src=<ABSOLUTE_PAT_FILE>,dst=/run/secrets/github_pat,readonly \
  --mount type=bind,src=<ABSOLUTE_RELEASE_MANIFEST>,dst=/release/release-manifest.json,readonly \
  ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<current-digest> \
  upgrade --check \
  --current-image ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<current-digest> \
  --release-manifest /release/release-manifest.json \
  --config-file /config/config.yaml --token-file /run/secrets/github_pat
```

후보가 downgrade이거나, 같은 version이 다른 digest를 가리키거나, image repository가 바뀌거나, schema
범위가 맞지 않으면 `status: blocked`와 exit code `1`을 반환한다. 같은 digest면 `up_to_date`, 안전한 새
digest면 `upgrade_available`이다. `--json`은 동일한 판정을 schema version 1 JSON으로 출력한다.

artifact checksum은 다운로드 오류를 잡지만 신뢰의 원천은 아니다. 알고 있는 source repository와 tag를
기준으로 다음 검증을 별도로 통과시킨다.

```sh
sha256sum --check release-evidence-checksums.txt

cosign verify \
  --certificate-identity \
  "https://github.com/<SOURCE_OWNER>/<SOURCE_REPO>/.github/workflows/release-image.yml@refs/tags/<VERSION_TAG>" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/<SOURCE_OWNER>/<SOURCE_REPO>@sha256:<digest>

gh attestation verify \
  oci://ghcr.io/<SOURCE_OWNER>/<SOURCE_REPO>@sha256:<digest> \
  --repo <SOURCE_OWNER>/<SOURCE_REPO> \
  --signer-workflow github.com/<SOURCE_OWNER>/<SOURCE_REPO>/.github/workflows/release-image.yml \
  --source-digest <40-hex-source-commit> \
  --source-ref refs/tags/<VERSION_TAG> \
  --deny-self-hosted-runners
```

`upgrade --check`는 의도적으로 Cosign/GitHub CLI를 container에 내장하거나 외부 process를 실행하지 않으므로
성공 판정에도 `supply-chain-verification: WARN`을 유지한다. 이 경고는 위 identity-bound verification을
사용자가 완료해야 한다는 의미이며, 경고가 있는 후보를 MCP가 자동 적용하지 않는다.

검증을 마친 뒤 `runtime update-image --verified-release`로 descriptor의 image만 바꾼다. Codex·Claude Code에
등록된 Compose command는 그대로 유지된다. PAT도 동일 경로의 owner-only regular file을 교체하면 재등록할
필요가 없다. 직접 `docker run` command를 client에 등록한 호환 경로만 새 digest로 재등록해야 한다.

구버전 이미지는 남아 있어도 최신 schema에 write할 수 없으므로 잘못된 downgrade를 막는다. 자세한 정책은 [`10-migrations.md`](10-migrations.md)에 있다.

## 14. 운영 원칙

- 별도 daemon 없음
- container는 client stdio lifecycle에 종속
- cache volume이 없어져도 데이터 손실 없음
- PAT 만료는 재발급 파일 교체만 필요, MCP 재등록 불필요
- image가 바뀌어도 config/PAT/cache mount 경로는 안정적으로 유지
- telemetry와 자동 crash report 없음
