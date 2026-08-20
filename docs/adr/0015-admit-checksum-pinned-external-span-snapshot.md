# ADR-0015: checksum-pinned 외부 span snapshot을 탐색 평가에 허용

- 상태: accepted
- 일자: 2026-08-20

## 맥락

내부 합성 privacy suite는 결정적 hard-gate 회귀에는 적합하지만 이름·회사·주소처럼 일반 문장 안의
PII span recall을 측정하지 못한다. 외부 dataset을 그대로 저장소에 복제하거나 mutable branch에서
매번 내려받으면 라이선스, 재현성, 공급망과 SSOT 경계가 불명확해진다. 또한 외부 gold label 자체도
완전하다고 가정할 수 없다.

## 결정

[Gretel Synthetic PII Finance Multilingual](https://huggingface.co/datasets/gretelai/synthetic_pii_finance_multilingual)의
Apache-2.0 dataset을 다음 경계로 탐색 평가에 사용한다.

- upstream revision `7b844d16738527a04264f50214cb426a4cea0897` 고정
- `combined_test` Parquet 4,998,055 bytes와 LFS SHA-256 `3cd956…c0eb` 고정
- span이 없는 행을 제외하고 실제 7개 언어별 content SHA-256 최저 50행을 선택
- Unicode code-point, end-exclusive offset을 명시한 350행 canonical JSONL 생성
- snapshot 568,116 bytes와 SHA-256 `7ec92c…fe26` 고정
- 원본 Parquet와 JSONL payload는 저장소에 넣지 않고 외부 root 또는 일시 cache에만 둠
- manifest·선택 알고리즘·checksum·집계 report만 version control함

공식 card frontmatter, 본문과 실제 artifact 사이의 언어·행 수 표기가 일치하지 않으므로, 실행 시
card의 요약 숫자 대신 고정 artifact를 직접 파싱한다. 관찰된 source는 5,596행이고 언어 값은
English, Swedish, Italian, Dutch, Spanish, German, `France`다. importer가 이를 en/sv/it/nl/es/de/fr로
명시적으로 정규화한다.

## Baseline 결과

350문서의 gold span은 1,756개다. 현재 built-in policy와 label 의미가 직접 대응되는 email,
phone_number, ipv4, api_key, password는 136개로 전체의 7.74%다.

- 전체 exact span recall: 94/1,756, 5.35%
- 전체 overlap span recall: 113/1,756, 6.44%
- policy-mapped exact recall: 94/136, 69.12%
- policy-mapped overlap recall: 113/136, 83.09%
- 하나 이상의 detector span이 나온 문서: 157/350, 44.86%

이 결과는 built-in 계층이 일반 semantic PII detector가 아님을 정량화한다. 현재 hard gate는 알려진
secret·identifier와 source clone을 fail-closed로 막는 별도 목적이므로 이 exploratory recall을
출시 threshold로 연결하거나 기존 detector를 약화하지 않는다.

## 안전한 해석

- 이름·회사·주소가 0인 것은 의도된 policy coverage 부재이며 detector failure와 구분한다.
- detector span 372개가 gold와 매칭되지 않았지만 이를 false positive로 단정하지 않는다. upstream
  card도 자동 label의 누락·오류 가능성을 밝히고 있고 문서 안 public URL 같은 현재 정책 대상도 있다.
- snapshot은 실제 기업 분포나 한국어·일본어 품질을 대표하지 않는다.
- 다음 NER 후보는 동일 snapshot에서 incremental recall, unmatched-span 표본 검토, CPU·RSS·이미지
  크기·라이선스를 함께 비교해야 한다.

## 운영

고정 Parquet을 manifest의 상대 경로에 둔 뒤 다음 두 명령만 실행한다.

```bash
EXTERNAL_DATASET_ROOT=/absolute/external-evaluation-root npm run eval:span:prepare
EXTERNAL_DATASET_ROOT=/absolute/external-evaluation-root npm run eval:span:external
```

prepare는 source와 생성 snapshot checksum을 모두 검증하고 기존 snapshot이 있으면 재사용한다.
오류나 report에는 dataset 원문·span text를 출력하지 않는다. Parquet reader는 MIT
[hyparquet](https://github.com/hyparam/hyparquet) 1.29.0을 devDependency로만 사용한다.

## 근거

- `evaluation/external-datasets.v1.json`
- `evaluation/results/external-span-baseline.gretel.2026-08-20.json`
- `src/evaluation/gretel-span-snapshot.ts`
- `src/evaluation/external-span-evaluation.ts`
