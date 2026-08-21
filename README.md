# Auto Knowledge Sync MCP

개발 세션에서 얻은 일반화 가능한 기술 지식을 안전하고 완결된 문서로 정리해 private GitHub 저장소에 축적하고, 이후 검색·검증·보강·재구성할 수 있게 하는 로컬 MCP 서버입니다.

이 저장소는 현재 **M6 배포 후보 구현 중·M2 실저장소 검증 대기 단계**입니다. 구현의 기준은 아래 문서이며, 코드가 문서와 다르면 명세 변경 또는 ADR이 먼저 필요합니다.

> GitHub REST 경로와 원자적 writer는 구현됐지만 이 checkout에는 사용자의 private test repository와 PAT가 없으므로 실제 GitHub 통합 gate는 아직 실행되지 않았습니다. 이 gate 전에는 production-ready로 간주하지 않습니다. `--memory`는 테스트 전용이며 프로세스 종료 시 데이터가 사라집니다.

## 핵심 원칙

- GitHub private repository가 지식의 유일한 SSOT다.
- 로컬 MCP에는 재생성 가능한 캐시와 수명이 짧은 제안만 둔다.
- 호스트 LLM(Codex 또는 Claude Code)이 지식의 작성자다.
- MCP는 보안 게이트, 스키마 검증기, 검색기, 저장소 관리자다.
- 원본 업무 자료와 원본 코드는 원격에 저장하지 않는다.
- 코드 예시는 원본의 변형이 아니라 처음부터 새로 작성한다.
- 지식은 권위가 아니라 재검증해야 하는 선행 지식으로 사용한다.
- 기본 설정은 안전하며, 대부분의 사용자는 YAML을 수정하지 않는다.
- 중앙 서버, 운영 데이터베이스, 텔레메트리는 없다.

## 문서 지도

| 문서 | 내용 |
|---|---|
| [제품 명세](docs/01-product-spec.md) | 목표, 사용자 흐름, 요구사항, v1 범위 |
| [연구 근거](docs/02-research-basis.md) | 채택한 설계 원칙과 연구의 한계 |
| [시스템 아키텍처](docs/03-architecture.md) | 컴포넌트, 경계, 데이터 흐름 |
| [지식 저장소 명세](docs/04-knowledge-repository.md) | 디렉터리, 문서, 근거, 관계 스키마 |
| [MCP API 명세](docs/05-mcp-api.md) | 7개 도구의 계약과 오류 모델 |
| [보안·프라이버시](docs/06-security-privacy.md) | 위협 모델, fail-closed 파이프라인 |
| [보안 신고 정책](SECURITY.md) | 취약점 신고와 공개 정책 |
| [GitHub 저장·동시성](docs/07-github-storage.md) | PAT, 원자적 커밋, 충돌, 복구 |
| [검색·지식 생명주기](docs/08-search-lifecycle.md) | 색인, 랭킹, challenge, 유지보수 |
| [설치·운영](docs/09-installation-operations.md) | Docker, Codex, Claude Code, 설정 |
| [마이그레이션](docs/10-migrations.md) | 이미지 업그레이드와 스키마 호환 |
| [테스트·평가](docs/11-testing-evaluation.md) | 출시 게이트, 벤치마크, 회귀 검사 |
| [구현 로드맵](docs/12-roadmap.md) | 마일스톤, 의존성, 완료 조건 |
| [Detector 비교 spike](docs/13-detector-spike.md) | secret·PII/NER·AST 후보 측정과 채택 결정 |
| [ADR 목록](docs/adr/README.md) | 주요 의사결정과 결과 |

기계 판독 가능한 초안 스키마는 [`spec/schemas`](spec/schemas)에 있습니다. 스키마는 구현 중 발견되는 사실에 따라 호환 가능한 방식으로 구체화하되, 제품 원칙을 임의로 완화해서는 안 됩니다.

## v1 한 줄 정의

별도 중앙 서버 없이 Codex와 Claude Code가 개발 과정에서 발견한 기술 지식을 로컬에서 정제해 private GitHub 저장소에 축적하고, 다시 안전하게 검색·검증·진화시키는 Docker 기반 stdio MCP입니다.

## 상태

- 요구사항 인터뷰: 완료
- 상세 설계: 완료
- M1 실행 가능한 골격: 완료
- M2 GitHub SSOT 구현과 fake 계약 gate: 완료
- M2 실제 private repository gate runner·fake 계약: 완료, 실제 실행은 자격 증명 대기
- M3 admission·privacy·approval 기반 수직 슬라이스: 완료
- M3 canonical evidence card 원자적 저장·복구·존재 invariant: 완료
- M3 disputed challenge review 원자적 저장·해결 invariant: 완료
- M3 independent-example schema v2 admission·v1 read compatibility: 완료
- M3 versioned privacy·clone 정량 corpus gate: 완료
- M3 detector 후보 secret·PII/NER·AST spike: 완료, 기본값 승격 없음
- M3 전체 sink leakage canary gate: 완료, SQLite cache/WAL을 포함한 11개 sink 유출 0건
- M3 contextual multilingual identifier·multi-language clone corpus v2: 완료
- M3 checksum-pinned local multilingual NER 350문서 비교: 완료, 기본값 비승격
- M4 SQLite FTS5 section index·원자적 full-sync·lexical search: 완료
- M4 Git changed-path delta·SQLite incremental update·10k index baseline: 완료
- M4 검색 정책(type/intent/version/stale/deprecated)과 token budget: 완료
- M4 deterministic retrieval 평가(Recall@5/MRR·안전성): 완료
- M4 typed 1-hop relation·contradiction/alternative lane: 완료
- M4 GitHub remote-inclusive performance harness: 완료 (실제 private test repository baseline 대기)
- M4 deterministic `INDEX.md` generation: 완료
- M5 `challenge_knowledge` lifecycle·open/resolved review invariant: 완료
- M5 stateless `maintain_knowledge` scan (stale/duplicate/relation/taxonomy): 완료
- M5 merge/split/reclassify/deprecate read-only impact planner: 완료
- M5 plan-digest-bound atomic multi-entry structural proposal writer: 완료
- M5 commit별 retrieval regression case 연결: 완료
- M5 200ms bounded inline maintenance: 완료 (`inline_maintenance`, ephemeral validated-frontmatter cache)
- M5 revert/forward-repair history impact planner: 완료 (new commit only, history rewrite/force push 금지)
- M5 repeated consolidation regression suite: 완료 (merge → reclassify → deprecate → split → merge, 각 단계 atomic commit·retrieval 검증)
- M6 multi-stage non-root read-only Docker image: 완료 (CI image build·stdio discovery smoke test)
- M6 multi-architecture release build: 완료 (GHCR amd64/arm64 manifest·immutable digest artifact)
- M6 minimal `init`, optional `init --advanced`: 완료
- M6 `doctor` text/JSON output: 완료
- M6 Codex·Claude Code command generator: 완료
- M6 config compatibility adapter: 완료 (legacy read-only, no overwrite)
- M6 Codex·Claude Code instruction template: 완료
- M6 image digest pinning·read-only upgrade check: 완료
- M6 SBOM·keyless signing·provenance·platform vulnerability CI: 완료
- M6 설치·문제해결·보안 정책과 local fresh-install gate: 완료 (실제 private repo·WSL 수동 gate 대기)
- M6 stable Compose runtime·PAT 회전·원자적 image digest 교체: 완료 (client 재등록 불필요)
- M6 STDIO client smoke gate: 완료 (실제 사용자 client 설정을 변경하지 않는 protocol-level gate)
- 다음 단계: M2 실제 disposable private repository gate와 M4 remote latency baseline 실행
- 라이선스 목표: Apache-2.0

## 회사 Mac에서 처음 실행하기

현재 가장 빠른 검증 경로는 source checkout과 Docker Desktop을 사용하는 직접 Docker 모드입니다.
이 경로는 로컬 image tag를 허용하며, 실제 GitHub private repository와 PAT를 사용해 end-to-end를 확인할 수
있습니다. 운영 배포에서는 아래의 immutable GHCR image와 stable Compose 모드를 사용합니다.

### 1. 사전 준비

- macOS와 Docker Desktop
- Node.js 24 이상, Git
- 지식 저장소로 사용할 **disposable private GitHub repository**
- 그 repository 하나만 대상으로 한 fine-grained PAT
  - `Metadata: Read-only`
  - `Contents: Read and write`
  - Pull requests, Actions, Administration 권한은 부여하지 않음

회사 정책상 사내 자료를 개인 GitHub로 보낼 수 있는지 먼저 확인하십시오. 첫 테스트에는 실제 업무 자료가
아닌 synthetic/public 기술 내용만 사용하십시오.

### 2. 소스 checkout과 로컬 검증

```bash
git clone <YOUR_REPOSITORY_URL> auto-knowledge-sync-mcp
cd auto-knowledge-sync-mcp
npm ci
npm run check
npm run gate:fresh-install -- --profile macos --static
npm run gate:client-smoke
docker build --tag auto-knowledge-sync-mcp:local .
```

`gate:client-smoke`는 실제 사용자 client 설정을 변경하지 않고 STDIO initialize, tool discovery,
capture/apply, read, search를 검증합니다.

### 3. PAT 파일과 최소 config 생성

PAT를 shell command line이나 config에 직접 넣지 마십시오. 아래처럼 파일을 만든 뒤 편집기로 PAT를 입력합니다.

```bash
CONFIG_DIR="$HOME/.config/auto-knowledge-sync"
PAT_FILE="$CONFIG_DIR/secrets/github_pat"
CONFIG_FILE="$CONFIG_DIR/config.yaml"

mkdir -p "$CONFIG_DIR/secrets"
umask 077
touch "$PAT_FILE"
chmod 600 "$PAT_FILE"
${EDITOR:-nano} "$PAT_FILE"

node dist/cli.js init \
  --repository <GITHUB_OWNER>/<PRIVATE_KNOWLEDGE_REPOSITORY> \
  --token-file "$PAT_FILE"
```

`init`은 기본 설정을 `CONFIG_FILE`에 만들고 private repository를 bootstrap합니다. 기존 config가 다르면
덮어쓰지 않고 실패합니다. PAT 파일의 권한이나 repository 권한이 잘못되면 `doctor`의 remediation을 따르십시오.

### 4. Docker를 Codex와 Claude Code에 연결

source checkout에서 만든 local image는 아직 immutable release digest가 아니므로 직접 Docker mode를
사용합니다. `doctor`가 현재 absolute path를 포함한 두 client 등록 명령을 출력합니다.

```bash
node dist/cli.js doctor \
  --config-file "$CONFIG_FILE" \
  --token-file "$PAT_FILE" \
  --client-commands \
  --image-ref auto-knowledge-sync-mcp:local \
  --host-config-file "$CONFIG_FILE" \
  --host-token-file "$PAT_FILE" \
  --json
```

출력된 `client_commands.codex` 또는 `client_commands.claude` 한 줄을 해당 client의 터미널에서 실행합니다.
등록 후 다음으로 연결을 확인합니다.

```bash
codex mcp list
codex mcp get auto-knowledge-sync
claude mcp list
claude mcp get auto-knowledge-sync
```

client 안에서 `repository_status`와 `search_knowledge`를 먼저 호출한 뒤, synthetic entry로
`capture_knowledge → apply_proposal → get_knowledge`를 한 번 실행하십시오. 승인 모드 기본값은 `always`이므로
capture 뒤에 반환된 proposal을 명시적으로 apply해야 합니다.

### 5. release image와 재등록 없는 upgrade

GHCR release가 생성되면 release manifest의 **검증된 full digest**를 사용합니다. mutable tag는 사용하지
않습니다.

```bash
node dist/cli.js runtime init \
  --runtime-file "$CONFIG_DIR/runtime.compose.yaml" \
  --image-ref ghcr.io/<OWNER>/auto-knowledge-sync-mcp@sha256:<64-HEX-DIGEST> \
  --host-config-file "$CONFIG_FILE" \
  --host-token-file "$PAT_FILE"
```

이 명령의 JSON 결과에 stable Codex·Claude 등록 명령이 포함됩니다. 이후에는 PAT 파일 내용을 같은 경로에서
교체하고, 검증된 release를 다음처럼 적용합니다.

```bash
node dist/cli.js runtime update-image \
  --runtime-file "$CONFIG_DIR/runtime.compose.yaml" \
  --image-ref ghcr.io/<OWNER>/auto-knowledge-sync-mcp@sha256:<NEW-64-HEX-DIGEST> \
  --verified-release
```

client 등록 명령은 바뀌지 않습니다. 이미 실행 중인 MCP process는 새 PAT 또는 image를 읽도록 재시작해야
하지만 client를 삭제하거나 재등록할 필요는 없습니다.

PAT, config, private Markdown, 업무 코드가 Git working tree나 Docker build context에 들어가지 않았는지
push 전에 반드시 확인하십시오.

## 개발 및 검증

요구 사항은 Node.js 24 이상입니다.

```bash
npm ci
npm run check
npm run gate:fresh-install
# 실제 disposable private repository와 fine-grained PAT가 있을 때만 실행
npm run gate:github-private -- --repository owner/disposable-gate \
  --token-file /absolute/path/to/github_pat \
  --confirm-disposable-repository owner/disposable-gate
npm run eval:privacy
npm run eval:leakage
npm run eval:retrieval
```

처음 한 번 private repository를 초기화합니다. PAT 파일은 regular file, `0600`, 16KiB 이하이어야 합니다.

```bash
npm run build
node dist/cli.js init \
  --repository owner/private-knowledge \
  --token-file /absolute/path/to/github_pat
```

기본 init은 `~/.config/auto-knowledge-sync/config.yaml`을 생성하며 기존 파일을 덮어쓰지 않습니다.
승인 모드나 custom privacy rule처럼 추가 설정이 필요할 때만 `--advanced`를 붙입니다. PAT는
생성된 config에 복사되지 않고 지정한 파일에서만 읽습니다.

진단 후 stdio MCP를 실행합니다.

```bash
node dist/cli.js doctor \
  --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat

# 자동화용 JSON 또는 Codex·Claude Code 등록 명령
node dist/cli.js doctor \
  --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat --json --client-commands

node dist/cli.js serve --stdio \
  --config-file /absolute/path/to/config.yaml \
  --token-file /absolute/path/to/github_pat
```

Docker를 Codex·Claude Code에 연결할 때는 digest를 client 명령에 직접 넣지 않고 stable Compose runtime을
한 번 생성하는 경로가 권장됩니다. 이 명령의 JSON 결과에 두 client의 등록 명령이 포함됩니다.

```bash
node dist/cli.js runtime init \
  --runtime-file /absolute/path/to/runtime.compose.yaml \
  --image-ref ghcr.io/owner/auto-knowledge-sync-mcp@sha256:<64-hex-digest> \
  --host-config-file /absolute/path/to/config.yaml \
  --host-token-file /absolute/path/to/github_pat
```

PAT는 동일 파일 경로에서 교체하고, 검증된 release image는 `runtime update-image --verified-release`로
descriptor만 갱신하므로 MCP를 재등록하지 않습니다. 상세 절차와 직접 `docker run` 호환 경로는
[설치·운영 문서](docs/09-installation-operations.md)를 따릅니다.

GitHub 없이 M1 fake를 실행하는 개발 전용 명령은 다음과 같습니다.

```bash
node dist/cli.js serve --stdio --memory
```

승인 모드는 `always`가 기본이며 필요할 때만 `on_risk` 또는 `never`로 바꿀 수 있습니다. `high`와 `destructive` 작업 및 모든 보안 hard gate는 설정과 관계없이 자동 적용되지 않습니다.

조직·프로젝트별 식별자는 GitHub가 아닌 로컬 파일에 additive deny rule로 둘 수 있습니다.

```bash
node dist/cli.js serve --stdio \
  --repository owner/private-knowledge \
  --token-file /absolute/path/to/github_pat \
  --privacy-rules-file /absolute/path/to/privacy-rules.yaml
```

형식 예시는 [`examples/privacy-rules.yaml`](examples/privacy-rules.yaml)에 있습니다. 설정하지 않으면 built-in detector만 사용합니다.

현재 등록되는 도구는 `search_knowledge`, `get_knowledge`, `capture_knowledge`, `challenge_knowledge`, `apply_proposal`, `maintain_knowledge`, `repository_status`입니다. 모든 mutation은 완결성·민감정보·코드 독립성 검사를 거치며, 기본 승인 모드는 `always`입니다.

`npm run check`는 lint, strict typecheck, 단위·MCP·GitHub 계약 테스트, 프로덕션 빌드와 102건의 versioned privacy suite를 실행합니다. v2는 정확한 v1 SHA에 한국어·영어·일본어 contextual identifier와 Python·Go·Java·Rust clone/benign control을 추가합니다. `npm run eval:leakage`는 같은 테스트 묶음에 포함된 전체 현재 sink canary gate만 따로 실행합니다. `npm run eval:inline-maintenance`는 10,000개 synthetic frontmatter에 대한 호출 기반 metadata 검사 p95가 200ms 이내인지 측정합니다. 평가 report에는 payload가 아니라 안전한 case ID·category·집계 지표만 포함됩니다.
