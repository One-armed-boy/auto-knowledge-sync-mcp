# ADR-0023: 완결성 저하 없이 계층형 host activation을 제공한다

- 상태: Accepted
- 날짜: 2026-08-23

## 맥락

MCP 연결과 tool contract가 정상이어도 호스트가 도구를 적시에 인식하지 못하면 지식 저장소는 사용되지 않는다. Claude Code의 기본 tool search는 MCP schema를 지연 로딩하고 이름과 server instructions만 먼저 노출한다. 기존 서버는 instructions를 보내지 않았고, 배포한 `CLAUDE.md`/`AGENTS.md`도 사용자가 직접 복사하는 산문일 뿐 실제 Agent Skill이 아니었다.

쓰기 지침은 privacy·완결성·승인 규칙이 많아 read-only 검색까지 억제하는 인상을 줄 수 있다. 긴 세션에서는 시작 시점의 산문 지침만으로 적시 호출을 보장하기도 어렵다. 반면 두 줄짜리 candidate inbox는 작성 마찰을 낮추지만 미완성·미정제 사내 맥락을 저장하고 `provisional`을 draft로 바꾸므로 기존 제품 원칙과 충돌한다.

## 결정

1. MCP 초기화 응답에 2KB 이하의 server instructions를 제공한다. 기술 조사·설계·버전 선택·트러블슈팅 전에 `search_knowledge`를 조기에 사용하고, 결과는 최신 권위가 아닌 prior knowledge로 취급하도록 가장 앞에 명시한다.
2. `search_knowledge` description에도 호출 조건과 최신 공개 근거 재검증 의무를 넣는다. Claude Code에서는 이 도구 하나만 `anthropic/alwaysLoad` 메타데이터로 표시한다. 다른 클라이언트는 알 수 없는 namespaced metadata를 무시할 수 있다.
3. 공용 Agent Skill을 제공하고 read lane과 write lane을 분리한다. Skill description에는 실제 자동 호출 trigger를 넣고 본문은 검색, 완결 capture, challenge 순서만 간결하게 설명한다.
4. 훅은 선택적인 fail-open 보조 장치다. Claude Code는 첫 `WebSearch`/`WebFetch` 전에 세션당 한 번 리마인드하고, 이미 knowledge search를 수행했으면 침묵한다. Codex의 hosted web search는 tool hook 대상이 아니므로 startup과 compaction에서만 짧은 context를 다시 주입한다.
5. 훅은 검색이나 외부 도구를 차단·자동 실행하지 않는다. 임시 marker에는 session ID의 SHA-256 filename과 빈 내용만 두며 SessionEnd에서 제거한다. 지식, query, tool input, 결과는 저장하지 않는다.
6. candidate inbox와 완화된 provisional 문서는 도입하지 않는다. 결론이 안정되면 `prepare_capture`를 일찍 호출하고 가능한 호스트에서 완결 skeleton 작성을 subagent에 위임한다.
7. release gate는 server instructions, focused preload metadata, Skill trigger, read/write 분리, 훅의 once-per-session·fail-open 동작을 결정적으로 검사한다.

## 결과

- MCP만 연결해도 별도 설정 없이 도구 category와 검색 시점이 호스트에 노출된다.
- Skill과 훅은 호출 확률을 더 높이지만 설치하지 않아도 핵심 기능은 동작한다.
- Claude Code와 Codex의 서로 다른 hook 범위를 숨기지 않고 각 클라이언트에 맞게 처리한다.
- 검색 활성화를 높이면서도 완결성, privacy hard gate, GitHub SSOT를 약화하지 않는다.
- Claude 전용 preload metadata와 선택적 훅은 호스트 버전별 회귀 검증이 필요하다.
