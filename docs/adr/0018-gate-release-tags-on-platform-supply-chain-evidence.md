# ADR-0018: platform별 공급망 gate를 통과한 digest만 release tag로 승격한다

- 상태: Accepted
- 결정일: 2026-08-21
- 선행 결정: ADR-0008

## 맥락

multi-architecture image를 semver tag로 먼저 publish한 뒤 취약점 검사와 서명을 수행하면 후속 단계가
실패하는 동안에도 사용자가 unsigned 또는 취약한 image를 정식 release로 가져갈 수 있다. manifest
index만 검사하면 platform별 package 차이를 놓칠 수 있고, mutable action tag는 release pipeline 자체의
공급망 위험을 키운다.

## 결정

- build는 먼저 `candidate-<run-id>-<attempt>` tag에 `linux/amd64`·`linux/arm64` manifest를 push한다.
- BuildKit의 SPDX SBOM과 max-level provenance attestation을 image에 포함한다.
- manifest에서 두 platform digest를 정확히 하나씩 해석하고 각각 독립 SPDX JSON SBOM을 생성한다.
- Grype는 두 SBOM 모두를 `only-fixed: false`로 검사한다. high 또는 critical finding은 기본적으로 gate를
  실패시키며, 정확한 CVE·package name/type/version·platform에 한정된 `not_affected` VEX 판정만 허용한다.
  VEX 판정은 upstream advisory, 표준 justification, 실행 경로 impact statement와 최대 90일의 만료를
  가져야 한다. 새 finding, package version drift, 만료 정책, 실제 scan에서 사라진 stale 예외는 모두
  gate를 실패시킨다. 두 원본 scan 결과와 gate 결과는 evidence에 함께 남긴다.
- 통과한 manifest digest는 GitHub OIDC 기반 Cosign keyless signature와 GitHub SLSA provenance를 받고,
  각 platform digest의 SBOM도 별도로 attest한다.
- workflow 안에서 certificate identity, OIDC issuer, source digest/ref, signer workflow를 다시 검증한다.
- vulnerability, VEX/gate 결과, 적용 정책, SBOM, signed bundle, verification output과 checksum manifest가 모두 생성된 뒤에만 같은
  digest를 semver와 commit SHA tag로 승격한다. `latest`는 만들지 않는다.
- 모든 workflow의 외부 GitHub Action은 검토된 release의 40자리 commit SHA로 고정하고, action이 설치하는 Syft와
  Grype version도 workflow에 명시한다.

## 결과

- 실패한 candidate layer는 GHCR에 남을 수 있지만 정식 semver/commit tag를 얻지 못한다.
- 예외 정책은 전체 `wont-fix` 또는 `not-fixed` finding을 숨기는 수단이 아니다. exact-match와 만료 검증을
  통과한 비도달 실행 경로만 허용하고 원본 finding JSON도 보존하므로 판정을 재감사할 수 있다.
- vulnerability database는 release 시점의 최신 관측값이므로 bit-for-bit 결정적이지 않다. scanner/action
  version과 결과 JSON을 release evidence에 남겨 판정 시점을 감사 가능하게 한다.
- source repository가 private/internal이면 GitHub artifact attestation 사용 가능 plan이 필요하다. 해당
  기능을 사용할 수 없는 환경에서 attestation을 생략하지 않고 release를 실패시킨다.
- 로컬 `upgrade --check`는 외부 verifier를 내장하지 않으므로 계속 경고한다. 사용자는 설치 전에
  Cosign과 GitHub CLI로 identity-bound verification을 별도로 수행한다.
