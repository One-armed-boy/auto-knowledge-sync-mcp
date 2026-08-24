# ADR-0024: 호스트가 대화 언어를 감지해 지식을 작성한다

- 상태: Accepted
- 날짜: 2026-08-24

## 맥락

`prepare_capture`의 지침과 placeholder가 영어이므로 별도 요청이 없을 때 호스트 LLM이 한국어 대화에서도 사람이 읽는 지식을 영어로 작성할 수 있었다. 설치 시 언어를 필수로 받으면 최소 설정 원칙을 깨고, 한 사용자가 대화마다 다른 언어를 쓰는 경우에도 맞지 않는다.

MCP 서버는 전체 대화를 보지 않는다. 서버가 자동 감지를 직접 수행하려면 transcript 전송, 별도 언어 모델, 새 privacy 경계와 추론 비용이 필요하다. 이는 호스트 LLM이 이미 가진 대화 맥락을 중복 전달하는 구조다.

## 결정

1. `prepare_capture.content_language` 기본값은 `auto`다. 이는 호스트 LLM이 마지막 실질적인 사용자 메시지의 언어를 선택한다는 계약이며 서버 측 transcript 감지를 뜻하지 않는다.
2. 명시적인 사용자 언어 요청이 항상 우선한다. 세션별 override가 필요하면 호스트가 `ko`, `en`, `ja`, `ko-KR` 같은 BCP 47 태그를 전달한다.
3. title, alias, claim, portability attestation, evidence summary와 본문 prose는 선택 언어로 작성한다.
4. canonical section/evidence heading, enum, ID, version constraint, code identifier와 독립 예제 구조 표식은 validator·migration·검색 도구가 locale에 의존하지 않도록 그대로 유지한다.
5. server instructions, MCP tool schema, 공용 Agent Skill과 fallback template에 같은 규칙을 싣는다. `prepare_capture`는 선택 mode를 응답하지만 대화 transcript나 감지 근거를 받거나 저장하지 않는다.
6. admission gate는 자연어 언어를 추정해 차단하지 않는다. 기술 용어·코드·다국어가 섞인 문서에서 확률적 감지를 hard gate로 사용하면 정상 문서를 거부할 수 있기 때문이다. 계약 테스트는 auto 기본값, 명시 태그, transcript 비전송과 고정 machine structure를 검증한다.
7. 과거 영어 문서는 자동 번역하지 않는다. 번역은 의미, 인용, 검색 회귀와 revision history를 바꾸므로 일반 challenge/revision 흐름에서 검토해 수행한다.

## 결과

- 대부분의 사용자는 언어를 설정하지 않아도 현재 대화 언어로 지식을 얻는다.
- MCP에 새로운 원문 전송이나 모델 credential·추론 비용이 생기지 않는다.
- 저장소 하나에 여러 자연어 문서가 공존할 수 있으며 기계 구조는 동일하다.
- 호스트가 지침을 무시할 가능성은 남으므로 실제 Codex·Claude Code smoke test로 동작을 확인해야 한다.
