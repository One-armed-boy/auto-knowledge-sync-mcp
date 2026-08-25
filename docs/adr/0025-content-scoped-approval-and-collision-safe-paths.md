# ADR-0025: 승인 내용과 저장소 동시성을 분리하고 canonical path를 충돌 불가능하게 만든다

- 상태: Accepted
- 날짜: 2026-08-25

## 맥락

실제 dogfooding에서 한국어 제목 두 개가 ASCII slug를 만들지 못해 모두 `knowledge-entry`가 됐고,
같은 약 65초 구간에 생성된 UUIDv7의 앞 8자리도 같아 apply 단계에서 근거 경로가 충돌했다. 충돌은
proposal 승인 뒤에야 발견되어 완결 문서를 다시 제출해야 했다.

또한 single-entry proposal digest가 base HEAD를 포함하고 기본 TTL이 30분이어서, 승인 내용이 같아도
TTL 만료나 무관한 선행 commit 뒤에는 새 digest 승인이 필요했다. base HEAD는 lost update를 막는
동시성 조건이지만 사용자가 승인하는 지식 내용 자체는 아니다.

## 결정

1. 새 canonical path slug는 NFKC 정규화 후 모든 Unicode 문자와 숫자를 보존한다.
2. 지식, 근거와 review 경로에는 UUID prefix가 아니라 전체 immutable UUID를 넣는다.
3. 기존 short-prefix managed path는 repository tree의 실제 path로 유지한다. artifact가 수정될 때만 새
   path로 이동하고 `INDEX.md`는 수정되지 않은 기존 artifact의 실제 path를 계속 링크한다.
4. repository adapter는 mutation batch의 read-only preflight를 제공한다. application service는
   proposal 생성 전에 schema·privacy 검증과 함께 managed-path collision을 검사하며 commit 직전에도
   같은 검사를 반복한다.
5. single-entry `proposal_digest`는 content, evidence, review, regression case, portability attestation과
   계산된 risk를 포함하고 base HEAD는 포함하지 않는다. digest scope는 명시적인 versioned 문자열로
   응답한다.
6. base HEAD와 apply expected HEAD는 별도 optimistic-concurrency 조건으로 유지한다. HEAD가 바뀌면
   최신 snapshot에서 proposal을 다시 생성하고 모든 gate를 다시 실행한다. content나 risk가 달라지지
   않으면 기존 승인 digest를 재사용할 수 있고, 달라지면 digest도 바뀌어 새 승인이 필요하다.
7. 기본 proposal TTL은 24시간으로 늘린다. proposal은 계속 프로세스 메모리에만 존재하고 재시작 시
   사라지므로 원격 SSOT 원칙은 변하지 않는다.
8. structural proposal은 impact plan 자체가 특정 repository HEAD에 의존하므로 기존처럼 plan과 HEAD에
   결합된 별도 digest scope를 유지한다.

## 결과

- 비ASCII 제목과 같은 시점에 생성된 여러 UUIDv7 artifact를 한 batch에 안전하게 제출할 수 있다.
- 경로 충돌은 사람 승인 전에 발견되며 apply 단계의 방어도 유지된다.
- 무관한 commit이나 proposal 재생성 때문에 같은 내용을 반복 승인할 필요가 줄어든다.
- 동시 수정, risk 변화, 관계·근거 충돌은 최신 snapshot 재검증과 HEAD compare-and-swap으로 계속
  fail-closed한다.
- 기존 repository 파일을 일괄 rename하는 migration은 필요하지 않으며 수정된 artifact만 점진적으로
  새 경로 규칙으로 이동한다.
