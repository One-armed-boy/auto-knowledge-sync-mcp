# ADR-0012: 유출 gate는 전체 sink 목록과 명시적 N/A를 사용한다

상태: Accepted

## 맥락

detector recall만으로는 차단된 입력이나 일회성 private comparison material이 응답, 오류,
proposal, 로그 또는 GitHub 쓰기 경로에 남지 않는다고 증명할 수 없다. 구현되지 않은 cache나
temp sink를 자동 통과로 취급하면 이후 writer가 추가될 때 검사가 조용히 누락될 수 있다.

또한 기존 proposal은 최종 재검사를 위해 `private_comparison_fragments` 원문을 보관했다. 이는
comparison material을 단일 호출에서만 사용한다는 보안 경계와 충돌했다.

## 결정

versioned leakage gate는 고정된 전체 sink inventory를 사용한다. MCP stdout/stderr와 두 응답
표현, application error, proposal store, GitHub request/blob/commit message는 필수 sink다.
필수 sink는 누락하거나 N/A로 표시할 수 없다. 현재 writer가 없는 local artifact cache와 temp는
구체적 사유가 있는 `not-applicable`로 기록하고 pass 수에 포함하지 않는다.

plain canary뿐 아니라 base64와 URI-component 표현도 검사한다. report에는 canary나 관찰 원문을
남기지 않고 sink별 상태와 유출 개수만 기록한다. 새 sink 또는 기존 N/A writer를 구현하는 변경은
같은 gate에 실제 관찰을 추가해야 완료된다.

proposal에는 비교 fragment 대신 `containedSourceCode`만 저장한다. 코드 맥락 proposal은
`apply_proposal`에서 comparison material을 다시 일회성 제출해야 하며 누락 시 fail-closed한다.

## 결과

- 승인 대기 중에도 원본 비교 자료가 proposal lifetime만큼 보관되지 않는다.
- 세 승인 모드와 scanner 오류가 동일한 유출 회귀 계약을 공유한다.
- sink가 없는 상태와 실제 유출 0건을 구분해 해석할 수 있다.
- 코드가 있는 승인 제안은 apply 때 comparison material을 다시 제공해야 한다.
