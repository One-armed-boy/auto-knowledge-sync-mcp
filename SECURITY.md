# Security policy

## 지원 범위

보안 수정은 최신 release와 `master`에 우선 적용한다. release image는 immutable digest로 사용하며,
mutable tag를 운영 설정에 넣지 않는다. 지원되는 저장 방식은 사용자가 관리하는 private GitHub
repository와 로컬 Docker stdio runtime이다.

## 신고 방법

공개 issue에 취약점 내용을 올리지 않는다. repository의 GitHub private security advisory 기능을
사용하거나, maintainer가 별도로 제공한 private contact channel로 최소 재현 정보만 보낸다.

신고에는 다음만 포함한다.

- 영향을 받는 release, image digest, OS/runtime 정보
- 재현 단계와 보안 영향
- 로그가 필요하면 PAT·URL query·private path·Markdown 본문을 제거한 redacted excerpt

다음은 절대 첨부하지 않는다.

- PAT, credential, cookie, private key
- 사내 원문, source comparison material, private repository clone/diff
- 실제 secret/PII 문자열과 주변 문맥

자격 증명이 노출됐다면 먼저 해당 credential을 revoke/rotate하고 노출 사실과 영향을 신고한다.

## 처리 원칙

maintainer는 신고를 확인한 뒤 영향 범위와 수정 release를 협의한다. 공개 disclosure 시점은 수정
release, migration/rollback 안내, 영향받는 digest와 함께 조정한다. 보안 gate를 우회하는 설정이나
임시 mutable image tag는 권장하지 않는다.
