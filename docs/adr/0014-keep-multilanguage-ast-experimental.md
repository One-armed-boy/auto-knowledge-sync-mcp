# ADR-0014: 확대 평가 후 multilingual AST를 experimental로 유지

- 상태: accepted
- 일자: 2026-08-20

## 맥락

ADR-0011은 Tree-sitter AST 후보를 기본 detector로 올리기 전에 언어별 clone 50건과 independent
control 50건 이상을 요구했다. 또한 외부 PII gold set은 provenance와 license가 검토된 입력만
사용해야 한다. 무설정 이미지에 새 runtime을 넣으려면 단순한 절대 정확도가 아니라 현재 token
baseline 대비 추가 탐지 이득이 비용을 정당화해야 한다.

## 결정

Python, Go, Java, Rust 각각에 대해 10개 구조 family와 5개 identifier·literal·comment·format
mutation을 조합한 완전 합성 corpus를 사용한다. 언어마다 clone 50건과 independent control 50건,
전체 400건이다. exact npm version·integrity와 source commit이 고정된 MIT Tree-sitter WASM
runtime/grammar를 저장소 밖 임시 경로에서 실행한다.

확대 결과 AST와 token baseline은 모두 clone 200/200, control false block 0/200이었다. AST는
선택 runtime 2,546,216 bytes, 관찰 RSS 32,808,960 bytes, runtime init 36.135ms, 네 grammar load
59.421ms가 추가되었지만 이 corpus에서 token baseline 대비 추가 탐지 이득은 0이었다. 따라서 AST를
기본 이미지나 hard gate로 승격하지 않고 checksum-pinned experimental evaluator로 유지한다.

외부 span dataset은 `evaluation/external-datasets.v1.json`의 admission manifest로 관리한다.
upstream review를 통과해도 immutable revision만으로 실행할 수 없고, bounded snapshot의 SHA-256과
record count가 추가되어야 evaluator 입력 자격을 얻는다. payload는 이 저장소에 복제하지 않는다.

## 결과

- 현재 무설정 설치 크기와 admission latency는 변하지 않는다.
- AST 후보는 성능 부족이 아니라 incremental value 부재로 승격되지 않았다.
- control은 구조가 다른 합성 알고리즘이며 현실 코드 전체의 오탐 추정치로 해석하지 않는다.
- AST 재평가는 token baseline이 놓치는 statement reorder, extraction/inlining, loop/recursion 변환
  같은 구조 변형 corpus가 생겼을 때 수행한다.
- 한국어·일본어 span dataset은 현재 기본 상업·사내 경로에서 admissible한 후보가 확정되지 않았다.
  라이선스를 낮추거나 payload를 가져와 숫자를 만드는 방식으로 해결하지 않는다.

## 근거

- 기계 결과: `evaluation/results/ast-multilanguage.arm64.2026-08-20.json`
- corpus 생성기: `src/evaluation/multilanguage-ast-corpus.ts`
- 외부 dataset 검토: `evaluation/external-datasets.v1.json`
- [Tree-sitter](https://github.com/tree-sitter/tree-sitter)
- [Python grammar](https://github.com/tree-sitter/tree-sitter-python)
- [Go grammar](https://github.com/tree-sitter/tree-sitter-go)
- [Java grammar](https://github.com/tree-sitter/tree-sitter-java)
- [Rust grammar](https://github.com/tree-sitter/tree-sitter-rust)
- [Gretel synthetic PII finance multilingual](https://huggingface.co/datasets/gretelai/synthetic_pii_finance_multilingual)
- [Kiji PII training data](https://huggingface.co/datasets/DataikuNLP/kiji-pii-training-data)
- [Meddies PII](https://huggingface.co/datasets/Meddies/meddies-pii)
- [AI4Privacy license](https://huggingface.co/datasets/ai4privacy/pii-masking-400k/blob/main/LICENSE)
- [KLUE](https://github.com/KLUE-benchmark/KLUE)
