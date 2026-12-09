# 대화 목표

사람이 일반 작업 대화에서 `/goal <기준>`을 보내면 그 목표로 첫 Run을 시작한다. `/goal`은 현재 목표를 조회하고, 중지는 이어가기를 끝내며, `/goal clear`는 목표를 대화 머리에서 지운다. 종료된 회차의 작업과 판정 기록은 남는다. 보통 요청에 붙은 완료 기준은 목표를 켜지 않는다.

## 명령과 대화 머리

Studio와 CLI는 명시적으로 새 요청을 보낼 때 같은 `parseGoalCommand`를 사용한다. 첫 단어가 정확히 `/goal`인 글에서 인자가 없으면 조회, 단독 `clear`는 지움, 그 밖의 인자는 줄 단위 기준이다. 첨부·인용·조향·대기 요청·가져온 글은 그대로 전달한다. CLI는 `corral exec auto --text`에서 이 파서를 쓴다. 조회와 지움은 `--session <id>`로 대화를 고르며, 설정은 기존 대화나 새 대화에서 할 수 있다. 서버는 메시지 본문을 명령으로 파싱하지 않는다.

| 동작 | 계약 |
|---|---|
| 설정 | `POST /api/v1/runs/auto`에 기존 입력과 `goal:{criteria:string[],expectedGoalRevision:number,maxContinuations?:number}`를 보낸다. 기준은 1–20줄, 줄마다 1–200자다. 첫 Run 뒤 이어갈 횟수는 0–20의 정수이며 기본은 5다. 기존 시작 영수증을 사용한다. |
| 조회 | `GET /api/v1/sessions/:sessionId`의 `goalRevision,goal`을 읽는다. 목표가 없으면 goal은 null이다. |
| 중지·지움 | `POST /api/v1/sessions/:sessionId/goal/commands`에 `{type:'stop_goal' 또는 'clear_goal',commandId,goalId,expectedGoalRevision}`을 보낸다. 응답은 `{receipt,runId}`다. 목표가 작업 중이면 그 Run을 취소한다. 대기 중이면 그 이어가기만 취소한다. |
| 이력 | `GET /api/v1/sessions/:sessionId/goals/:goalId`에서 `{head,events}`를 읽는다. 지운 목표도 이력에 남는다. |

한 세션에는 활성 목표가 하나다. 머리는 `goalId,criteria,maxContinuations,roundNo,phase,judge,currentRunId,latestResultRunId,lastJudgement,stopReason`을 제공한다. 총 허용 회차는 `1 + maxContinuations`다. 가장 최근 판정은 회차·결과 Run·실제 판정자·verdict·summary로 읽는다. 목표 설정·중지·지움은 대상과 현재 판을 확인한다. 잘못된 형식은 `SCHEMA_INVALID`, 다른 세션의 목표는 `TARGET_NOT_FOUND`, 활성 목표 중 새 설정은 `RUN_ALREADY_ACTIVE`, 오래된 판은 `REVISION_CONFLICT`다. 동일 시작·제어 명령의 재전송은 기존 결과를 읽는다.

## 회차

| 상태 | 진행 |
|---|---|
| `working` | 기존 Run이 결과를 확정하면 Coordinator가 회차를 처리한다. 실패한 작업은 `work_failed`, 취소된 작업은 `stopped`로 끝난다. 중단된 Run은 [이어가기 결정](interrupted-work.md)을 기다린다. 이어가면 같은 회차가 후속 Run을 가리키고 그 결과를 판정한다. 거절되면 원래 Run의 중단 사유와 함께 `work_failed`로 끝난다. |
| `judging` | 첫 scheduled 검토 역할의 모델을 쓰고, 검토 역할이 없으면 요청을 맡은 리드의 모델을 쓴다. 서버가 새 컨텍스트에서 도구 없는 모델 호출 하나를 보낸다. 기존 호스트 슬롯과 사용량 원장을 거치며 기한은 슬롯 대기를 포함해 5분이다. 서버가 다시 뜰 때 판정을 기다리고 있으면 다시 한 번 묻는다. |
| `queued` | 유효한 `unmet`이나 `undetermined`이고 횟수가 남으면 `continue_goal`이 보통 요청 하나를 같은 대화의 대기열 맨 앞에 넣는다. 목표 이어가기는 자체 Run에서 작업하고 판정받는 항목이므로 조향 제안의 사유는 `run_only_request`다. 이미 실행 중인 요청은 계속 일하고 나머지 일반 항목은 서로의 순서를 유지한다. 대기열의 기존 시작·재전송 동작으로 새 Run이 시작되며 그때의 권한 설정을 따른다. |
| `stopped` | 현재 목표 작업이 끝났다. 사람이 새 목표를 설정할 수 있고 지움은 세션 머리에서만 목표를 제거한다. |

판정 입력은 목표 글, 해당 Run의 결과, 기존 파일 변경 조회가 돌려준 경로·변경 종류·추가/삭제 줄 수의 짧은 목록이다. 결과 텍스트와 변경 목록은 길이를 제한하고 생략·조회 불가를 표시한다. 모델 제안은 `{verdict:'met'|'unmet'|'undetermined',summary}`다. Coordinator가 회차별 결과 Run, 판정, 판정자, 작업 사용량, 판정 호출 ID와 사용량, 종료 사유를 사건에 기록한다. 사용량 미보고는 null이다. 모델 답변이나 화면에서 직접 회차를 마감하지 않는다. 이력에는 `goal.set`, `goal.round_started`, `goal.judgement_requested`, `goal.round_finished`, `goal.stopped`, `goal.cleared`가 기록 순서대로 남는다. 각 사건은 `type,recordedAt,payload`를 제공한다. 일반 메시지와 가져온 기록은 목표를 설정하지 않는다.

| 종료 사유 | 대화에서 이어서 할 수 있는 일 |
|---|---|
| `met` | 마지막 결과와 판정을 읽는다. |
| `continuation_limit` | 마지막 결과와 남은 기준을 읽고 필요하면 새 목표를 보낸다. 횟수 소진으로 사람을 호출하지 않는다. |
| `judgement_unavailable` | 모델을 사용할 수 없었거나 응답이 잘못됐거나 기한이 지난 회차의 결과·사용량을 읽는다. |
| `work_failed` | 실행 또는 대기열 접수에 기록된 원인을 확인한다. |
| `stopped`, `cleared` | 사람이 종료한 목표의 이력을 읽거나 새 목표를 설정한다. |
