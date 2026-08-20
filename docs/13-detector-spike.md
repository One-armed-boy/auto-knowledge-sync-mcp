# Detector 후보 비교 spike

기준일: 2026-08-20

## 1. 질문과 결론

현재의 결정적 TypeScript detector를 외부 secret scanner, 로컬 PII/NER 모델 또는 AST
fingerprint로 교체하거나 기본 이미지에 추가해야 하는가?

결론은 다음과 같다.

- built-in detector를 무설정 hard-gate 기본값으로 유지한다.
- Betterleaks와 Gitleaks는 현재 policy corpus에서 recall gate를 통과하지 못했으므로 포함하지 않는다.
- PII/NER 모델은 모델 크기와 multilingual·사내 식별자 gold corpus 부재 때문에 기본값으로 채택하지 않는다.
- Tree-sitter JS/TS AST는 비용이 작고 초기 결과가 좋지만 표본이 5 clone/3 benign뿐이므로 실험 후보로만 유지한다.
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

현재 corpus는 email·phone·resource identifier 같은 결정적 case이지 사람 이름, 조직명, 한국어
주소처럼 span-level gold label이 필요한 semantic PII corpus가 아니다. 따라서 모델을 내려받아 숫자만
만드는 것은 유효한 비교가 아니며 실행하지 않았다.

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

Tree-sitter JS/TS 결과:

- 선택 runtime 2,179,582 bytes; npm 설치 tree 전체 56,111,559 bytes
- runtime init 16.025ms, 두 grammar load 25.392ms
- parse p50 0.067ms, p95 0.218ms
- clone 5/5, independent benign 0/3 false block
- RSS 증가 관찰값 47,366,144 bytes

AST 결과는 유망하지만 현재 threshold는 작은 corpus에 과적합될 수 있다. JavaScript/TypeScript 외
언어, 작은 함수, boilerplate가 유사한 독립 예제, statement insertion/deletion/split/merge를 포함한
확대 corpus 전에는 security hard gate로 승격하지 않는다.

## 5. 재현

후보 binary와 Tree-sitter package는 저장소나 제품 이미지에 포함하지 않는다. 공식 checksum으로
검증해 임시 경로에 준비한 뒤 다음 harness를 사용한다.

```bash
BETTERLEAKS_BIN=/absolute/path/betterleaks \
GITLEAKS_BIN=/absolute/path/gitleaks \
npm run eval:detector-spike

TREE_SITTER_MODULE_ROOT=/absolute/path/node_modules \
npm run eval:ast-spike
```

두 명령은 payload를 report에 포함하지 않는다. 후보 실행 오류도 원문 오류를 출력하지 않고 실패
폐쇄한다.

## 6. v2 확장 이후 남은 승격 gate

- semantic PII: v2의 레이블 기반 영어·한국어·일본어 12건을 넘어 unlabelled span을 포함한 synthetic/public gold set
- AST: 언어별 clone 50건과 independent control 50건 이상
- 비용: cold start, warm scan, RSS, image bytes를 동일 release 환경에서 재측정
- 안전: 모델과 grammar는 checksum·license가 고정된 별도 image variant만 허용
- 품질: 기존 hard gate recall을 낮추지 않고 false block 목표를 유지해야 함

`privacy-baseline.v2`는 built-in token baseline에 Python·Go·Java·Rust clone 12건과 independent
control 12건을 추가했지만, 이는 각 언어 50/50 gate가 아니며 grammar 기반 AST 후보를 재측정하지
않았다. 따라서 이 문서의 Tree-sitter 후보 상태와 기본 이미지 결정은 바뀌지 않는다.
