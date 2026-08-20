# ADR-0008: 저장소 migration은 순차적이고 원자적으로 자동 실행한다

Status: Accepted  
Date: 2026-08-20

## Context

사용자가 Docker image를 교체할 때 지식 저장소 파일을 수동으로 편집하면 upgrade가 어렵고 손상 위험이 있다.

## Decision

ordered immutable migration, manifest version, ledger와 Git atomic commit을 사용한다. mechanical migration은 자동 실행하고 의미·정보 손실 가능 변경은 승인한다.

## Consequences

- image release마다 모든 지원 version의 migration test가 필요하다.
- 실패는 ref update 전까지 원격을 바꾸지 않는다.
- 구 image는 새 schema에 write하지 않는다.
- cache는 migration보다 rebuild를 우선한다.

