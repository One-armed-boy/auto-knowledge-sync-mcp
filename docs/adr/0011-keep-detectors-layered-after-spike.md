# ADR-0011: detector spike 이후에도 built-in baseline을 유지한다

- 상태: Accepted
- 날짜: 2026-08-20

## 맥락

ADR-0009는 외부 secret scanner, PII/NER와 AST parser를 corpus recall, false block, CPU,
크기와 라이선스로 비교한 뒤 승격하도록 요구했다. 무설정 로컬 컨테이너, 외부 전송 금지와 빠른
MCP 호출 경로를 유지하면서 semantic 탐지와 코드 독립성을 강화할 필요가 있다.

## 결정

결정적 TypeScript scanner를 계속 필수 기본값으로 사용한다. Betterleaks와 Gitleaks는 현재 policy
corpus의 known-secret gate를 통과하지 못했으며 프로세스 시작 비용과 binary가 추가되므로 제품
이미지에 포함하지 않는다. 향후 사용하더라도 baseline을 대체하지 않는 additive opt-in만 허용한다.

OpenAI Privacy Filter, GLiNER PII와 Presidio는 기본 이미지에 포함하지 않는다. 대표성 있는 한국어·
영어·조직 식별자 span corpus 없이 모델 recall을 주장하지 않으며, 모델을 runtime에 자동 다운로드하지
않는다. 승격되는 모델은 checksum과 license를 고정한 별도 image variant여야 한다.

Tree-sitter WASM JS/TS fingerprint는 확대 평가 후보로 유지하지만 hard gate에는 연결하지 않는다.
언어별 clone과 independent control을 각각 50건 이상 평가하고 기존 token baseline보다 유의미한
추가 차단을 보이면서 false block 기준을 지킬 때 새 ADR로 승격한다.

## 결과

현재 사용자는 이미지 크기, Python sidecar, 모델 download나 native addon 설정을 부담하지 않는다.
외부 scanner 장애가 기본 admission 경로를 막지 않는다. 의미 PII와 AST의 잠재 이득은 아직 제품
보장이 아니며, 확대 corpus가 준비될 때까지 known limitation으로 남는다.
