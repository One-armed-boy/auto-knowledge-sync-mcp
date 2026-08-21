# ADR-0017: 재생성 가능한 Node SQLite FTS5 캐시를 기본 lexical index로 사용한다

- 상태: Accepted
- 결정일: 2026-08-20
- 선행 결정: ADR-0001, ADR-0004, ADR-0008, ADR-0012

## 맥락

GitHub Markdown 정본을 매 검색마다 전부 순회하면 문서 수가 늘 때 latency와 API 비용이 커진다.
반면 별도 검색 서버나 native addon은 중앙 서버 없는 단일 Docker image와 최소 설정 목표를 해친다.
로컬 인덱스는 유실·손상·image upgrade가 발생해도 원격 정본만으로 복구할 수 있어야 한다.

Node.js 24의 [`node:sqlite`](https://nodejs.org/download/release/v24.14.0/docs/api/sqlite.html)는
별도 runtime dependency 없이 SQLite를 제공하고, 현재 고정 runtime의 SQLite build는 FTS5를 포함한다.
다만 Node 24에서 이 module은 stability 1.1(active development)이므로 정본 저장이나 migration
ledger에는 사용하지 않는다.

## 결정

- GitHub 실행 경로의 기본 검색 adapter는 `node:sqlite` 기반 FTS5다.
- Markdown `##` section 단위로 title·alias·tag·heading·context·body를 색인한다.
- 전체 snapshot 교체와 `index_state` 갱신은 하나의 `BEGIN IMMEDIATE` transaction에서 수행한다.
- cache schema/indexer version 불일치나 파일 손상은 migration하지 않고 해당 cache만 재생성한다.
- 기본 경로는 `/var/lib/auto-knowledge-sync`의 repository/branch별 hash namespace다.
- 파일과 디렉터리는 각각 `0600`, `0700`으로 제한하고 extension loading을 금지한다.
- query는 Unicode token으로 다시 구성해 prepared parameter로 전달하며 FTS 문법을 직접 수용하지 않는다.
- vector search는 계속 비활성 기본값이다.
- 평상시 검색은 remote HEAD만 확인하고, HEAD가 바뀌면 Git tree changed-path delta를 계산한다.
- knowledge 문서 변경은 entry 단위 incremental transaction으로 반영한다. evidence·manifest·policy·review
  변경은 전체 snapshot validation과 full rebuild로 안전하게 축소한다.
- 검색 policy는 SQLite와 in-memory adapter가 공유하는 deterministic domain 함수로 적용한다. type filter,
  intent cue, confidence/status multiplier, volatility별 stale 표시, version incompatibility exclusion을
  FTS 결과 뒤에 적용하며 deprecated/superseded는 명시적으로 opt-in할 때만 후보에 넣는다.
- lexical 상위 4개 seed에서 inbound/outbound typed relation을 1-hop으로만 확장한다. contradiction,
  alternative, related lane을 본문 순위와 분리하고 seed당 4개·전체 16개 fan-out 제한을 둔다.
  target 방향 조회는 별도 SQLite index를 사용하며 관계 후보에도 동일한 lifecycle policy를 적용한다.

## 결과

- 사용자는 기존 Docker named volume 외에 새 필수 설정이 없다.
- cache와 WAL sidecar가 실제 sink가 되었으므로 leakage canary가 두 파일군을 직접 관찰한다.
- 동기 API는 MCP process의 event loop를 점유한다. 10k-document SLO에서 cold build와 query latency를
  측정하고, 예산을 넘을 때 worker 분리나 다른 adapter를 재검토한다.
- Node 24 module 안정성 위험은 고정 image version, 작은 adapter 경계, 손상 시 rebuild로 제한한다.
- v1 성능 harness는 query serial의 zero-padding 누락으로 empty lookup을 측정할 수 있어 supersede했다.
  수정한 10,000문서·50,000 section·10,000 relation baseline 네 차례에서 full rebuild
  918.53~1,533.25ms, warm lexical p95 0.82~1.48ms, relation p95 55.76~69.14ms,
  single-document incremental update 27.18~35.95ms를 관찰했다. remote-inclusive SLO 측정은 별도 gate다.
