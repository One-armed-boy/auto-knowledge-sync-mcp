# Architecture Decision Records

| ADR | 결정 | 상태 |
|---|---|---|
| [0001](0001-github-is-the-ssot.md) | GitHub repository가 유일한 지식 SSOT | Accepted |
| [0002](0002-host-llm-authors-knowledge.md) | 호스트 LLM이 작성하고 MCP가 검증·저장 | Accepted |
| [0003](0003-local-stdio-docker-and-pat.md) | 로컬 Docker stdio와 파일 PAT | Accepted |
| [0004](0004-canonical-markdown-derived-indexes.md) | Markdown 정본과 파생 인덱스 분리 | Accepted |
| [0005](0005-fail-closed-privacy.md) | privacy hard gate는 fail-closed | Accepted |
| [0006](0006-direct-commits-without-prs.md) | PR 없이 단일 브랜치 원자적 commit | Accepted |
| [0007](0007-call-driven-maintenance.md) | 상시 서버 없는 호출 기반 유지보수 | Accepted |
| [0008](0008-versioned-automatic-migrations.md) | 순차·원자적 자동 migration | Accepted |
| [0009](0009-layered-local-admission-baseline.md) | 결정적 로컬 admission baseline과 HEAD별 재검사 | Accepted |
| [0010](0010-independent-example-schema-v2.md) | 독립 예제 schema v2와 v1 read-only 호환 | Accepted |
| [0011](0011-keep-detectors-layered-after-spike.md) | detector spike 후 built-in baseline 유지 | Accepted |
| [0012](0012-explicit-full-sink-leakage-gate.md) | 전체 sink leakage gate와 명시적 N/A | Accepted |
| [0013](0013-contextual-multilingual-corpus-v2.md) | contextual multilingual·multi-language token corpus v2 | Accepted |
| [0014](0014-keep-multilanguage-ast-experimental.md) | 확대 평가 후 multilingual AST experimental 유지 | Accepted |
| [0015](0015-admit-checksum-pinned-external-span-snapshot.md) | checksum-pinned 외부 span snapshot admission | Accepted |
| [0016](0016-keep-local-multilingual-ner-experimental.md) | local multilingual NER 비승격·external-only 유지 | Accepted |
| [0017](0017-use-rebuildable-node-sqlite-fts5-cache.md) | 재생성 가능한 Node SQLite FTS5 lexical cache | Accepted |
| [0018](0018-gate-release-tags-on-platform-supply-chain-evidence.md) | platform 공급망 gate 후 release tag 승격 | Accepted |
| [0019](0019-stable-compose-runtime-descriptor.md) | stable Compose runtime descriptor로 재등록 없는 PAT·image 교체 | Accepted |
| [0020](0020-prepare-complete-captures-and-attest-portability.md) | 완결성 유지, capture 준비와 이식성 선언 | Accepted |
| [0021](0021-mandatory-private-context-review-and-cloud-identifiers.md) | private-context 의무 검토와 cloud 식별자 차단 | Accepted |
| [0022](0022-strict-version-constraints-with-legacy-unknown.md) | strict version constraint와 legacy unknown 검색 유지 | Accepted |
| [0023](0023-layered-host-activation-without-draft-inbox.md) | draft inbox 없이 server instructions·Skill·보조 hook으로 호출 활성화 | Accepted |
| [0024](0024-host-side-conversation-language-authoring.md) | host-side 대화 언어 자동 선택과 per-capture override | Accepted |
| [0025](0025-content-scoped-approval-and-collision-safe-paths.md) | content-scoped 승인 digest와 canonical path 충돌 방지 | Accepted |
| [0026](0026-call-driven-semantic-quality-audit.md) | 호출 기반 의미 품질 감사와 승인된 challenge 수정 | Accepted |

ADR은 결정 당시의 맥락을 보존한다. 결정을 바꾸려면 기존 ADR을 수정하지 않고 새 ADR로 supersede한다.
