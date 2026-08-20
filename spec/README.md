# Machine-readable specification drafts

이 디렉터리는 상세 설계를 구현 계약으로 옮긴 JSON Schema 초안을 포함합니다.

- [`knowledge-entry.schema.json`](schemas/knowledge-entry.schema.json): Markdown frontmatter
- [`config.schema.json`](schemas/config.schema.json): 로컬 최소·고급 설정
- [`repository-manifest.schema.json`](schemas/repository-manifest.schema.json): GitHub 정본 manifest

M1 MCP runtime의 입·출력 검증은 `src/mcp/schemas.ts`의 Zod schema가 source of truth입니다. 이 디렉터리의 JSON Schema는 원격 저장소 형식과 설정 형식의 언어 독립 계약입니다. M2에서는 양쪽의 공통 필드를 생성하거나 golden test로 비교해 drift를 CI에서 차단하고, 생성 방향을 ADR로 고정합니다.
