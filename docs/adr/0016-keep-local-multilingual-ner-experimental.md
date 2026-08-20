# ADR-0016: local multilingual NER를 기본 이미지에 승격하지 않는다

- 상태: Accepted
- 결정일: 2026-08-20
- 선행 결정: ADR-0009, ADR-0011, ADR-0015

## 맥락

현재 built-in scanner는 secret·결정적 identifier·source clone을 작은 무설정 TypeScript 계층으로
차단하지만 사람 이름, 주소, 계정 식별자 같은 일반 semantic PII 전체를 찾는 NER은 아니다.
ADR-0015는 이 차이를 추측이 아니라 동일한 checksum-pinned span snapshot에서 비교하도록 요구했다.
후보를 기본 이미지에 넣으려면 추가 recall뿐 아니라 상업적 이용 가능 라이선스, 지원 언어, 설치
크기, CPU latency, RSS, 재현 가능한 dependency 경계가 모두 제품의 로컬·간편 설치 목표에 맞아야 한다.

## 후보 선정

[Fastino GLiNER2 Privacy Filter PII Multi](https://huggingface.co/fastino/gliner2-privacy-filter-PII-multi)를
실행 후보로 선정했다. Apache-2.0, 명시적 character span, 42개 PII label, English·French·Spanish·
German·Italian·Portuguese·Dutch 지원을 공식 card가 명시한다. Gretel의 7개 lane 중 Swedish는 공식
지원 범위 밖이며 그대로 별도 lane으로 측정한다.

대안은 다음 이유로 제외했다.

- Piiranha v1은 CC-BY-NC-ND-4.0이므로 사내·상업 기본 경로에서 reject
- `urchade/gliner_multi_pii-v1`은 Apache-2.0이지만 지원 snapshot 언어가 더 적고 더 오래된 후보라
  이번 실행에서는 not-selected

모델 revision은 `c153999…84d7`, weight SHA-256은 `0280f6…79b6`, tokenizer SHA-256은
`f6df10…c4b5`로 고정했다. 모델과 prediction payload는 저장소에 넣지 않는다.

## 재현성에서 발견한 문제

공식 `gliner2` 1.3.2 metadata는 Python 3.8 이상을 선언하지만 실제 `model.py`의 evaluated type
annotation은 Python 3.9 import에서 실패했다. 그 환경이 선택한 Transformers 4.57.6은 checkpoint의
v5 형식 `extra_special_tokens`도 읽지 못했다. 평가에서는 소스나 checkpoint를 고쳐 결과를 만들지
않고 Python 3.11.13, GLiNER2 1.3.2, Transformers 5.15.1, PyTorch 2.13.0을 새 격리 환경에 고정했다.
이 조합은 정상 추론했지만 upstream dependency가 Python·Transformers 호환 범위를 충분히 고정하지
않았다는 운영 위험은 승격 판단에 포함한다.

## 동일 snapshot 측정

Gretel의 동일 SHA-256 `7ec92c…fe26` snapshot 350문서·1,756 gold span을 threshold 0.5,
batch 1, 4 threads로 평가했다. gold→model label mapping이 가능한 범위는 1,303/1,756(74.20%)다.

- model exact span recall: 757/1,756(43.11%)
- model overlap span recall: 867/1,756(49.37%)
- mapped exact span recall: 757/1,303(58.10%)
- mapped overlap span recall: 867/1,303(66.54%)
- built-in 단독 overlap recall: 113/1,756(6.44%)
- built-in + model 합집합 overlap recall: 887/1,756(50.51%)
- built-in 대비 새로 맞춘 gold span: 774개, 전체 gold의 +44.08%p

모델 단독 대비 built-in 합집합의 추가 span은 20개다. 따라서 두 계층은 상호 대체재가 아니며
built-in의 결정적 탐지를 유지한 채 model이 semantic coverage를 보강하는 형태만 타당하다. 모델이
공식 지원하지 않는 Swedish도 overlap 123/250(49.20%)이 관찰됐지만 이를 지원 보장으로 승격하지
않는다. 지원 언어 lane의 overlap도 47.06%~53.74%로 낮지 않은 차이가 있어 전체 평균만으로
language coverage를 주장하지 않는다.

모델은 337/350문서에서 2,899개 span을 냈고 그중 gold와 매칭되지 않은 prediction은 2,032개다.
upstream dataset card가 누락·오류 label 가능성을 밝히므로 이 2,032개를 false positive 또는
precision 분모로 자동 해석하지 않는다. 반대로 이 benchmark만으로 운영 precision이 충분하다고
주장할 수도 없다.

공유 Linux arm64 4-core CPU 환경의 관찰 비용은 다음과 같다.

- model directory 1,244,459,689 bytes
- 평가에서 단순 해석된 venv 4,860,774,571 bytes, 별도 Python runtime 90,124,319 bytes
- 첫 관찰 process(model init + 짧은 1회 추론) 107.02초, RSS 3,233,996KiB
- 전체 run model init 20.724초, document p50 6.328초, p95 14.057초, 최대 23.507초
- 350건 순수 inference 2,511.338초, process wall time 2,540.76초
- 최대 RSS 3,403,024KiB(약 3.25GiB)

venv 크기는 PyPI에서 해결된 PyTorch가 이 CPU 평가 환경에서도 CUDA dependency를 포함한 관찰값이지
최적화된 CPU-only image의 이론적 하한은 아니다. 그럼에도 model artifact만 1.24GB이고 p95가
inline maintenance 목표 200ms를 약 70배 초과하므로 기본 경로에 대한 결론은 바뀌지 않는다.

측정기는 source text나 matched value를 출력하지 않는다. 외부 prediction에는 record ID, 언어,
code-point 좌표, label, confidence와 timing만 있고 aggregate 후 폐기할 수 있다. dataset 원본과
prediction은 어느 것도 product state나 GitHub knowledge SSOT가 아니다.

## 결정

Fastino GLiNER2 후보를 제품 기본 이미지, 기본 hard gate 또는 자동 설치 dependency로 승격하지
않는다. 비교 harness와 provenance manifest만 experimental·external-only 평가 자산으로 유지한다.
기존 built-in scanner는 항상 실행되는 fail-closed 하한으로 남고, NER 결과가 이를 대체하거나
완화하지 않는다.

추가 semantic recall 44.08%p는 의미 있는 연구 결과다. 그러나 전체 overlap recall은 여전히
50.51%이고, 독립 precision을 계산할 수 없으며, 한국어·일본어 지원 근거가 없다. 여기에 1.24GB
model, 약 3.25GiB RSS, 수초 단위 document latency, 4.86GB의 단순 runtime footprint와 실제
dependency 호환성 문제가 결합된다. 이는 “대부분 사용자가 별도 설정 없이 쓰는 작은 로컬 MCP”의
기본값으로는 비용이 지나치게 크다. 실험 자산을 남기는 이유는 품질 이득이 분명해 향후 quantized
runtime이나 더 작은 후보의 비교 기준으로 가치가 있기 때문이다.

## 재검토 조건

다음 조건을 모두 충족하는 새 후보나 배포 형태가 나올 때만 별도 ADR로 재검토한다.

- Apache-2.0 등 사내·상업 사용 가능한 명확한 라이선스와 immutable artifact checksum
- 한국어·일본어를 포함한 목표 언어별 독립 human-reviewed span 평가
- 현재 built-in과의 합집합 recall 개선 및 label별 precision 검토
- 4 CPU·8GiB release 환경에서 MCP inline overhead 목표를 해치지 않는 지연과 RSS
- model/runtime를 default image에 넣지 않아도 되는 opt-in variant 또는 충분히 작은 검증된 artifact
- Python·inference runtime·tokenizer compatibility를 lockfile 수준으로 재현 가능하게 고정

## 근거

- `evaluation/local-ner-candidates.v1.json`
- `evaluation/results/local-ner-span.fastino-gretel.arm64.2026-08-20.json`
- `src/evaluation/run_gliner2_span_inference.py`
- `src/evaluation/local-ner-span-evaluation.ts`
- [GLiNER2 official repository](https://github.com/fastino-ai/GLiNER2)
- [GLiNER2 PII model card](https://huggingface.co/fastino/gliner2-privacy-filter-PII-multi)
