# ADR-0009: 결정적 로컬 admission baseline을 먼저 적용한다

- 상태: Accepted
- 날짜: 2026-08-20

## 맥락

M3는 secret·식별자 탐지, 코드 독립성, 완결성, 상태 전이와 관계 무결성을 커밋 전 hard gate로 요구한다. 외부 scanner sidecar나 로컬 NER·AST 도구는 탐지력을 높일 수 있지만 이미지 크기, 라이선스, CPU 비용과 실패 모드가 아직 평가되지 않았다.

## 결정

제품의 무설정 baseline은 다음 결정적 로컬 계층으로 구성한다.

- canonical Markdown와 frontmatter invariant validator
- 알려진 credential·식별자 패턴과 entropy detector
- 메모리에서만 수행하는 identifier/literal 일반화 및 token n-gram 코드 비교
- additive local exact/regex deny file
- 새로운 Git HEAD별 전체 snapshot 재검사와 커밋 직전 후보 재검사

사용자 deny file과 private comparison fragment는 GitHub SSOT에 기록하지 않는다. scanner 오류는 fail-closed다. HEAD 검증 결과 캐시는 재생성 가능하며 HEAD가 바뀌면 무효화한다.

## 결과

외부 모델이나 상시 서비스 없이 즉시 실행 가능한 보안 하한을 얻는다. 다만 이 baseline을 의미 기반 기밀 탐지나 AST clone detection과 동등하다고 주장하지 않는다. 외부 scanner, 최소 로컬 NER와 언어별 AST 도구는 corpus recall·false block·CPU·이미지 크기·라이선스를 비교한 뒤 별도 ADR로 승격 여부를 결정한다.
