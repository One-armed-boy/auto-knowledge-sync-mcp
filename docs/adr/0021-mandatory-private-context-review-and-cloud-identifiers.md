# ADR-0021: private-context 검토는 생략할 수 없고 cloud 식별자는 결정적으로 차단한다

Status: Accepted  
Date: 2026-08-22  
Refines: ADR-0005, ADR-0020

## Context

`portability_attestation.private_context_influenced: true`는 결정적 scanner가 완전히 판별할 수 없는
조직 맥락에서 최종 주장이 유래했음을 뜻한다. 이 항목을 일반 품질 신호와 같은 medium risk로 두면
`approval_mode: never`에서 사람 검토 없이 commit될 수 있다. 이는 승인 설정이 privacy 방어를
약화하지 않아야 한다는 fail-closed 원칙과 맞지 않는다.

한편 ARN과 Azure resource path는 이미 차단하지만, 터미널과 connection string에서 더 흔히 복사되는
AWS resource ID·관리형 endpoint와 다른 provider의 구조화 식별자는 통과했다. 의미 기반 판단은 사람
검토가 필요하지만 provider가 정의한 고유 형식은 값싼 결정적 규칙으로 앞단에서 제거할 수 있다.

## Decision

- private context가 최종 주장에 영향을 준 capture는 신규 문서라도 high risk다.
- `private_context_influenced: true`와 일관성 검사를 통과한 `generalized-private-context`는
  `approval_mode`와 무관하게 항상 proposal을 만들고 사람 승인을 요구한다.
- built-in `cloud-resource-identifier`는 AWS resource ID·RDS 계열 endpoint·EC2 hostname, Azure
  resource별 PaaS hostname, GCP resource path·Cloud SQL connection name, NAVER Cloud NRN과 OCI
  OCID를 추가로 차단한다.
- 일반 provider API hostname이나 제품명만으로는 차단하지 않는다. 알려지지 않은 provider·조직 DNS는
  additive local deny rule로 보강한다.
- immutable v1/v2 corpus는 바꾸지 않는다. exact v2 aggregate digest에 결합된 v3 policy extension이
  cloud identifier 8/8 recall과 일반명 false block 0/6을 별도 metric으로 고정한다.

## Consequences

- `never`는 낮은 위험의 자동 commit 편의만 제공하며 private-context 사람 검토를 끄는 옵션이 아니다.
- 패턴으로 검출 가능한 cloud 식별자는 승인자의 주의력에 의존하지 않고 privacy hard gate에서 거부된다.
- provider 형식 변화와 미지원 형식은 여전히 존재하므로 이 규칙이 임의의 인프라 사실을 모두 탐지한다고
  주장하지 않는다. 새 형식은 별도 versioned corpus와 benign control을 함께 추가한다.
