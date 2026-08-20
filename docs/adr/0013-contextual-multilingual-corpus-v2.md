# ADR-0013: contextual multilingual과 multi-language token corpus를 v2로 확장한다

- 상태: Accepted
- 날짜: 2026-08-20

## 맥락

기존 57건 corpus는 영어 중심 identifier와 JavaScript/TypeScript clone에 편중되어 있었다.
반면 로컬 NER 모델과 언어별 AST grammar를 기본 이미지에 넣기에는 public/span gold set,
언어별 50/50 clone control, 이미지 크기와 실행 비용 근거가 아직 부족하다.

## 결정

v1 corpus는 불변 base로 유지하고 그 정확한 ID와 SHA-256을 요구하는 v2 extension을 추가한다.
v2는 영어·한국어·일본어에서 명시적인 사람, 고객 조직, 내부 프로젝트, 서비스 field label 뒤의
값을 `contextual-sensitive-identifier`로 차단한다. 레이블이 없는 문장의 named entity를 탐지한다고
주장하지 않는다.

Python, Go, Java, Rust에는 identifier·literal 변형 clone과 독립 control을 추가한다. 현재 제품의
결정적 token normalization gate를 평가하며 AST candidate의 성능 주장으로 사용하지 않는다.
전체 지표와 별도로 contextual identifier, multi-language clone, expanded benign 지표를 1.0,
1.0, 0.05 기준으로 고정한다.

## 결과

- 기본 이미지나 중앙 서비스 없이 세 자연어와 네 코드 언어의 알려진 회귀 하한이 넓어진다.
- v1 변경 시 v2 merge가 실패하므로 부모 corpus 변경을 명시적으로 검토한다.
- contextual regex의 12/12는 일반 semantic PII recall이 아니다.
- 12 clone/12 code control은 언어별 AST 승격 조건 50/50을 충족하지 않는다.
