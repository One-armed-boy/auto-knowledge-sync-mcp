# Detector 후보 비교 spike

기준일: 2026-08-20

## 1. 질문과 결론

현재의 결정적 TypeScript detector를 외부 secret scanner, 로컬 PII/NER 모델 또는 AST
fingerprint로 교체하거나 기본 이미지에 추가해야 하는가?

결론은 다음과 같다.

- built-in detector를 무설정 hard-gate 기본값으로 유지한다.
- Betterleaks와 Gitleaks는 현재 policy corpus에서 recall gate를 통과하지 못했으므로 포함하지 않는다.
- Fastino GLiNER2 PII는 외부 7개 언어 350행 gold snapshot에서 의미 있는 incremental recall을 보였지만 크기·CPU·RSS·언어·precision 근거가 기본값 기준을 충족하지 못해 experimental로 유지한다.
- Tree-sitter AST는 JS/TS 초기 결과에 이어 Python·Go·Java·Rust 언어별 50/50 확대 gate도 통과했지만 token baseline 대비 추가 이득이 없어 실험 후보로 유지한다.
- 외부 detector는 향후에도 baseline을 대체하지 않고 검증된 경우에만 additive layer가 된다.

Machine-readable 측정치는
[`evaluation/results/detector-spike.arm64.2026-08-20.json`](../evaluation/results/detector-spike.arm64.2026-08-20.json)에 있다.

## 2. 공식 자료 조사

### Secret scanner

[Betterleaks](https://github.com/betterleaks/betterleaks)는 MIT 라이선스이며 stdin, redacted
report와 Linux arm64 단일 바이너리를 제공한다. 공식 문서는 직접 upstream default를 상속하기보다
production rule set을 고정·검토하도록 권고한다. [Gitleaks](https://github.com/gitleaks/gitleaks)는
MIT이지만 README에서 기능 개발을 종료하고 보안 수정 중심으로 전환했음을 명시한다. 두 도구 모두
repository secret 검색에는 유용하지만 이 프로젝트의 부분 credential, split token, generic assignment,
entropy-only policy 전체를 자동으로 충족한다고 가정할 수 없다.

### PII/NER

[OpenAI Privacy Filter](https://github.com/openai/privacy-filter)는 Apache-2.0 로컬 token
classifier이고 런타임 operating point를 조정할 수 있다. 공식
[model card](https://huggingface.co/openai/privacy-filter)는 주로 영어이며 in-domain 평가와 다층
방어를 요구한다. 게시 저장소는 약 17.4GB, 주 weight는 2.8GB다.

[GLiNER multi PII](https://huggingface.co/urchade/gliner_multi_pii-v1)는 Apache-2.0이며 게시
저장소 크기는 약 1.16GB다. [Presidio](https://github.com/data-privacy-stack/presidio)는 MIT이고
regex·NER·context recognizer를 조합하지만 Python과 spaCy/Transformers/Stanza 중 하나가 필요하다.
Presidio 역시 자동 탐지가 모든 민감정보를 찾는다고 보장하지 않는다고 명시한다.

초기 corpus는 semantic PII span 평가에 부적합했으므로 당시에는 실행하지 않았다. 이후
ADR-0015에서 Apache-2.0 Gretel source와 7개 언어 350행 snapshot checksum을 고정했고,
[Fastino GLiNER2 Privacy Filter PII Multi](https://huggingface.co/fastino/gliner2-privacy-filter-PII-multi)를
동일 snapshot에서 실행했다. 이 후보는 Apache-2.0이고 English·French·Spanish·German·Italian·
Portuguese·Dutch 및 42개 PII label을 공식 명시한다. Swedish는 공식 지원 밖인 상태로 별도 측정했다.

### AST

[Tree-sitter](https://tree-sitter.github.io/)는 MIT의 incremental concrete syntax tree parser이며
Node와 WASM binding을 제공한다. 공식 [WASM 문서](https://github.com/tree-sitter/tree-sitter/blob/master/lib/binding_web/README.md)는
언어별 grammar가 필요하고 Node native binding보다 WASM이 느리다고 설명한다. 이번 spike는 native
addon 빌드 차이를 피하기 위해 `web-tree-sitter` 0.26.9와 공식 JavaScript/TypeScript WASM grammar를 사용했다.

## 3. 측정 방법

- 환경: Linux arm64, Node.js 24.14.0 공유 개발 호스트
- corpus: 당시의 `privacy-baseline.v1`, SHA-256으로 결과와 결합; v2 수치는 이 과거 결과에 소급하지 않음
- secret: known-secret 14건과 benign 24건을 case별 새 프로세스로 stdin scan
- 외부 출력: 완전 redaction 후 폐기하며 exit code만 관찰
- AST: identifier text를 보존하지 않는 named-node/subtree multiset fingerprint
- AST parse: JS/TS case 8개를 200회씩, 총 1,600 parse
- binary release는 upstream checksum으로 검증하고 `/tmp`에서만 실행

외부 CLI latency는 매 admission마다 새 프로세스를 시작하는 보수적 비용이다. 공유 호스트 측정이므로
release SLO가 아니며 후보 간 대략적인 비용 비교에만 사용한다.

## 4. 결과

| Secret detector | Recall | Benign false block | p50/p95 | 추가 binary |
|---|---:|---:|---:|---:|
| built-in TypeScript | 14/14 | 0/24 | 0.028/1.931ms | 0 |
| Betterleaks 1.8.1 | 5/14 | 0/24 | 655.064/1185.82ms | 22,479,032 bytes |
| Gitleaks 8.30.1 | 3/14 | 0/24 | 758.41/943.29ms | 20,775,096 bytes |

외부 scanner의 낮은 수치는 제품 전체의 secret 탐지력이 낮다는 뜻이 아니라 이 프로젝트의 더 넓은
hard-gate policy를 단독으로 대체할 수 없다는 뜻이다. 반대로 built-in 14/14도 작은 합성 corpus
내부 결과일 뿐 알려지지 않은 credential 전체의 recall 주장이 아니다.

초기 Tree-sitter JS/TS 결과:

- 선택 runtime 2,179,582 bytes; npm 설치 tree 전체 56,111,559 bytes
- runtime init 16.025ms, 두 grammar load 25.392ms
- parse p50 0.067ms, p95 0.218ms
- clone 5/5, independent benign 0/3 false block
- RSS 증가 관찰값 47,366,144 bytes

이후 Python·Go·Java·Rust를 대상으로 언어별 clone 50건/control 50건, 총 400건을 평가했다.
10개 알고리즘 family와 5개 rename·literal·comment·format mutation을 조합했으며 모든 입력은
이 프로젝트를 위해 새로 작성한 합성 코드다.

| Detector | Clone block | Control false block |
|---|---:|---:|
| Tree-sitter AST | 200/200 | 0/200 |
| built-in token baseline | 200/200 | 0/200 |

네 grammar의 선택 runtime은 2,546,216 bytes, 관찰 RSS 증가는 32,808,960 bytes였다. 4,000 parse의
p50은 0.084ms, p95는 0.150ms였고 runtime init 36.135ms와 grammar load 59.421ms가 관찰됐다.
AST 자체 품질은 좋았지만 token baseline이 같은 결과를 냈으므로 incremental detection gain은 0이다.
따라서 기본 이미지나 hard gate로 승격하지 않는다. 상세 결과와 결정은
[`ast-multilanguage.arm64.2026-08-20.json`](../evaluation/results/ast-multilanguage.arm64.2026-08-20.json)과
[ADR-0014](adr/0014-keep-multilanguage-ast-experimental.md)에 기록한다.

Local NER 결과:

| Detector | 전체 overlap recall | Built-in 대비 추가 gold | p50/p95 | 최대 RSS | model directory |
|---|---:|---:|---:|---:|---:|
| built-in TypeScript | 113/1,756 (6.44%) | — | inline baseline | 기존 process | 0 |
| Fastino GLiNER2 | 867/1,756 (49.37%) | 774 model-only | 6.33s/14.06s | 3,403,024KiB | 1,244,459,689 bytes |
| 둘의 합집합 | 887/1,756 (50.51%) | 774 | 별도 측정 없음 | 별도 측정 없음 | 별도 측정 없음 |

model과 built-in이 함께 맞춘 span은 93개, model-only는 774개, built-in-only는 20개다. 따라서
합집합은 built-in 대비 774개, model 단독 대비 20개를 추가한다. 평가에서 해결된 Python environment는 4.86GB였고 model
artifact만 1.24GB다. 전체 recall은 50.51%에 그치며 unmatched prediction을 이용한 precision은
annotation 한계 때문에 계산하지 않았다. 상세 provenance·언어·label별 수치와 dependency 문제는
[machine-readable report](../evaluation/results/local-ner-span.fastino-gretel.arm64.2026-08-20.json)와
[ADR-0016](adr/0016-keep-local-multilingual-ner-experimental.md)에 기록한다.

## 5. 재현

후보 binary와 Tree-sitter package는 저장소나 제품 이미지에 포함하지 않는다. 공식 checksum으로
검증해 임시 경로에 준비한 뒤 다음 harness를 사용한다.

```bash
BETTERLEAKS_BIN=/absolute/path/betterleaks \
GITLEAKS_BIN=/absolute/path/gitleaks \
npm run eval:detector-spike

TREE_SITTER_MODULE_ROOT=/absolute/path/node_modules \
npm run eval:ast-spike

TREE_SITTER_MODULE_ROOT=/absolute/path/node_modules \
npm run eval:ast-multilang
```

두 명령은 payload를 report에 포함하지 않는다. 후보 실행 오류도 원문 오류를 출력하지 않고 실패
폐쇄한다.

## 6. v2 확장 이후 남은 승격 gate

- semantic PII: 한국어·일본어 포함 human-reviewed precision/recall corpus와 quantized CPU 후보 재평가
- AST: token detector가 놓칠 수 있는 reorder, extraction/inlining, loop/recursion 변환의 독립 corpus
- 비용: cold start, warm scan, RSS, image bytes를 동일 release 환경에서 재측정
- 안전: 모델과 grammar는 checksum·license가 고정된 별도 image variant만 허용
- 품질: 기존 hard gate recall을 낮추지 않고 false block 목표를 유지해야 함

외부 dataset 후보는 [`external-datasets.v1.json`](../evaluation/external-datasets.v1.json)에
license와 immutable upstream revision을 기록한다. Gretel은 source와 7개 언어 350행 snapshot의
SHA-256을 고정해 exploratory 실행 자격을 얻었고, Kiji는 Apache-2.0 후보지만 snapshot이 없어
아직 실행 불가다. Meddies는 CC BY-NC, AI4Privacy 400K는
custom redistribution/commercial restriction 때문에 기본 사내 경로에서 reject했다. KLUE NER는
CC BY-SA와 일반 NER 범위 때문에 conditional external-only다. 이 manifest는 dataset payload를
포함하지 않으며, 후보 검토와 실행 자격을 분리한다. Gretel baseline과 해석은
[ADR-0015](adr/0015-admit-checksum-pinned-external-span-snapshot.md)에 기록한다.
