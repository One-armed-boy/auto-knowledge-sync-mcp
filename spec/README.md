# Machine-readable specification drafts

이 디렉터리는 상세 설계를 구현 계약으로 옮긴 JSON Schema 초안을 포함합니다.

- [`knowledge-entry.schema.json`](schemas/knowledge-entry.schema.json): Markdown frontmatter
- [`evidence-card.schema.json`](schemas/evidence-card.schema.json): canonical evidence frontmatter와 Markdown body
- [`challenge-review.schema.json`](schemas/challenge-review.schema.json): disputed lifecycle의 canonical review
- [`config.schema.json`](schemas/config.schema.json): 로컬 최소·고급 설정
- [`repository-manifest.schema.json`](schemas/repository-manifest.schema.json): GitHub 정본 manifest
- [`private-repository-gate-report.schema.json`](schemas/private-repository-gate-report.schema.json): 실제 private GitHub round-trip gate의 비식별 결과
- [`client-smoke-gate-report.schema.json`](schemas/client-smoke-gate-report.schema.json): STDIO client protocol smoke gate 결과

MCP runtime의 입·출력 검증은 `src/mcp/schemas.ts`의 Zod schema가 source of truth입니다. 이 디렉터리의 JSON Schema는 원격 저장소 형식과 설정 형식의 언어 독립 계약입니다. 양쪽의 공통 필드는 후속 golden test로 drift를 차단하고, 생성 방향을 ADR로 고정합니다.
