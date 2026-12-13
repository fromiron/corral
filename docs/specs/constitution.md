# Corral 제품 헌장

- 상태: 동결 (2026-10-15). 아래 항목을 바꾸려면 먼저 이 문서와 해당 기능 명세를 고친다.

제품의 장기 방향과 설계 원칙은 [VISION](../../VISION.md)에 둔다.

## 1. 해석 순서

사용자가 확정한 목표 → 명세 → 기능별 수용 기준 → 기술 계약 → 구현 순서로 해석한다. 테스트가 실패한다는 이유로 명세를 약화하지 않는다. 라이브러리 편의를 이유로 아래 비협상 항목을 빼지 않는다.

## 2. MVP 비협상 항목

| 항목 | 의미 |
|---|---|
| D&D 편집 | 팀 편집기는 팀 구성으로 열리고, 흐름 그래프는 팀 구성 목록 머리의 **흐름 편집**으로 한 번에 연다. 흐름 그래프의 빈 캔버스에서 노드를 드롭·연결하면 실제 실행 순서가 바뀐다 |
| 협업 | 질문·답변·제출, 동적 자식 호출(기본 깊이 2) |
| 제한된 Loop | 여러 Loop와 중첩, Loop마다 회차 상한·정체 감지·한도 정책, 다 쓰면 `exhausted` 경로나 Run 실패 |
| Run controls (코드명 Reins) | 실행 중 지시 접수, pause/resume, 전체·개별 취소, 미래 설정 patch, 승인·반려 |
| 단일 확정자 | 도메인 상태는 Coordinator만 확정한다. Pi·GraphRunner·UI store는 확정하지 않는다 |
| 불변 산출물 | `artifactId + version`은 바뀌지 않고, 제출 버전만 다음 단계로 간다 |
| 정직한 표시 | 접수≠적용, 전달≠준수, 취소 요청≠취소 확정, 미확인 usage≠0 |

효율화를 적용해도 필수 입력을 빠뜨리거나 원문 접근을 막거나 권한을 넓혀서는 안 된다. 관측하지 못한 범위는 계속 표시한다.

현재 경계는 [제품 계약 §3](product-contract.md)을 따른다. 초기 계획의 제외·단일 Run·도입 예정 문구로 후속 기능을 되돌리지 않는다.

## 3. 동결한 상태 집합

값의 이름과 의미는 [기술 설계 §6](technical-design.md)과 [API 계약](api-contract.md)을 따른다. 여기서는 값의 집합만 고정한다. 구현은 `packages/contracts`의 Zod enum이 이 목록과 같아야 한다.

| 대상 | 값 |
|---|---|
| Run | `created`, `validating`, `running`, `pausing`, `paused`, `awaiting_user`, `cancelling`, `succeeded`, `failed`, `cancelled`, `interrupted` |
| Execution | `queued`, `ready`, `active`, `waiting_children`, `waiting_message`, `waiting_approval`, `pausing`, `paused`, `cancelling`, `succeeded`, `failed`, `cancelled` |
| Execution activity | `model`, `tool`, `finalizing` |
| Task | `queued`, `in_progress`, `blocked`, `submitted`, `completed`, `failed`, `cancelled` |
| Directive 전달 | `accepted`, `queued`, `attached_to_request`, `delivered`, `not_delivered`, `expired`, `rejected`, `delivery_unknown` |
| Command receipt | `accepted`, `queued`, `applied`, `rejected`, `superseded`, `expired`, `cancelled` |
| Review verdict | `pass`, `revise`, `inconclusive` |

종료 상태에서 다른 상태로 돌아가는 전이는 없다. 늦게 도착한 결과는 `observation.late`로만 기록한다.

## 4. 접수·전달·종료의 뜻

실행 제어에서 쓰는 세 단어는 [실행 제어 기능 명세](features/reins.md)에서 정의한다. 다른 문서와 UI 문구는 그 정의를 따른다.

## 5. 완료 조건

1. 변경한 동작이 이 문서와 기능 명세의 수용 기준을 만족한다.
2. 새 동작과 데이터·권한·취소 경계의 대표 반례는 구현 전에 테스트로 실패를 확인하고, 최소 구현으로 통과시킨다.
3. 실행한 명령과 결과를 PR에 남긴다. 실행하지 않은 검사는 통과로 적지 않는다.
4. 외부 호출·시간·ID는 주입하며, 일반 테스트는 네트워크 없이 통과한다.
