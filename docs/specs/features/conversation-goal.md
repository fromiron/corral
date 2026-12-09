# 대화 목표

사람이 일반 작업 대화에서 `/goal <기준>`을 보내면 그 목표로 첫 Run을 시작한다. `/goal`은 현재 목표를 조회하고, 중지는 이어가기를 끝내며, `/goal clear`는 목표를 대화 머리에서 지운다. 종료된 회차의 작업과 판정 기록은 남는다. 보통 요청에 붙은 완료 기준은 목표를 켜지 않는다.

## 명령과 대화 머리

Studio와 CLI는 명시적으로 새 요청을 보낼 때 같은 `parseGoalCommand`를 사용한다. 첫 단어가 정확히 `/goal`인 글에서 인자가 없으면 조회, 단독 `clear`는 지움, 그 밖의 인자는 줄 단위 기준이다. 첨부·인용이 붙은 글과 가져온 글, 이미 저장된 대기 요청은 그대로 전달한다. Studio의 컴포저는 실행 중에도 조회와 지움을 명령으로 받는다. 실행 중이라 조향이나 대기 요청이 될 설정은 보내지 않고 글을 입력란에 둔 채 "목표는 새 요청으로 시작합니다. 실행이 끝난 뒤에 보내세요."(A goal starts as a new request. Send it when the run ends.)를 말한다. CLI는 `corral exec auto --text`에서 이 파서를 쓴다. 조회와 지움은 `--session <id>`로 대화를 고르며, 설정은 기존 대화나 새 대화에서 할 수 있다. 서버는 메시지 본문을 명령으로 파싱하지 않는다.

| 동작 | 계약 |
|---|---|
| 설정 | `POST /api/v1/runs/auto`에 기존 입력과 `goal:{criteria:string[],expectedGoalRevision:number,maxContinuations?:number}`를 보낸다. 기준은 1–20줄, 줄마다 1–200자다. 첫 Run 뒤 이어갈 횟수는 0–20의 정수이며 기본은 5다. 기존 시작 영수증을 사용한다. |
| 조회 | `GET /api/v1/sessions/:sessionId`의 `goalRevision,goal`을 읽는다. 목표가 없으면 goal은 null이다. |
| 중지·지움 | `POST /api/v1/sessions/:sessionId/goal/commands`에 `{type:'stop_goal' 또는 'clear_goal',commandId,goalId,expectedGoalRevision}`을 보낸다. 응답은 `{receipt,runId}`다. 목표가 작업 중이면 그 Run을 취소한다. 대기 중이면 그 이어가기만 취소한다. |
| 이력 | `GET /api/v1/sessions/:sessionId/goals/:goalId`에서 `{head,events}`를 읽는다. 지운 목표도 이력에 남는다. |

한 세션에는 활성 목표가 하나다. 머리는 `goalId,criteria,maxContinuations,roundNo,phase,judge,currentRunId,latestResultRunId,lastJudgement,stopReason`을 제공한다. 총 허용 회차는 `1 + maxContinuations`다. 가장 최근 판정은 회차·결과 Run·실제 판정자·verdict·summary로 읽는다. 목표 설정·중지·지움은 대상과 현재 판을 확인한다. 잘못된 형식은 `SCHEMA_INVALID`, 다른 세션의 목표는 `TARGET_NOT_FOUND`, 활성 목표 중 새 설정은 `RUN_ALREADY_ACTIVE`, 오래된 판은 `REVISION_CONFLICT`다. 동일 시작·제어 명령의 재전송은 기존 결과를 읽는다.

## 대화 머리의 목표 줄

목표가 있는 일반 작업 대화는 대화 열의 맨 위에 목표 줄 하나를 보인다. 대화가 스크롤돼도 줄은 제자리에 있다. 목표가 없으면 줄도 없다. 분기 출처로 돌아가는 줄이나 회의 인계 줄과 같은 줄에 서지 않는다.

줄은 왼쪽부터 이름 "목표"(Goal), 기준 글, 회차, 상태이고, 끝나지 않은 목표에서만 끝에 "중지"(Stop)가 선다.

- 기준 글은 첫 기준이고 넘치면 한 줄에서 줄인다. 기준이 여러 줄이면 나머지 수를 "+N"으로 붙인다. 기준 글은 버튼이다. 누르면 줄 아래에 모든 기준과 끝난 회차의 기록(회차, 판정, 판정의 요약)이 기록 순서대로 열린다. 판정이 없는 회차는 끝난 까닭을 말한다. 끝난 목표의 기록은 맨 아래에 "목표 지우기"(Clear goal)를 둔다. 대화는 밀리지 않는다.
- 회차는 "지금 회차/총 허용 회차"다.
- 목표의 상태는 화면에 이 줄에서 한 번만 말한다. 컴포저와 실행 행은 목표의 상태를 되풀이하지 않는다.

| 머리 | 줄의 상태 | 줄의 동작 |
|---|---|---|
| `working` | 진행 중 (Working). 목표의 지금 Run이 사람을 기다리거나 일시정지됐거나 중단돼 이어가기 결정을 기다리면 그 Run의 상태(응답 대기, 일시정지됨, 중단됨) | 중지 |
| `judging` | 판정 중 (Judging) | 중지 |
| `queued` | 다음 회차 대기 (Next round queued) | 중지 |
| `stopped` · `met` | 달성 (Met) | 없음 |
| `stopped` · `continuation_limit` | 횟수를 다 씀 (Out of rounds) | 없음 |
| `stopped` · `judgement_unavailable` | 판정 못 함 (Not judged) | 없음 |
| `stopped` · `work_failed` | 작업 실패 (Work failed) | 없음 |
| `stopped` · `stopped` | 멈춤 (Stopped) | 없음 |

"중지"와 "목표 지우기"는 같은 자리에 서지 않는다. 목표가 끝나는 순간에 "중지"를 누르려던 손이 목표를 지우지 않는다. "중지"의 접근 이름은 "목표 중지"(Stop goal)다. 둘 다 묻지 않고 그 목표와 읽은 판으로 명령 하나를 보낸다. 답이 오기 전에는 다시 눌리지 않는다. 중지가 받아들여지면 키보드 초점은 줄의 기준 글로 간다. 지우면 기록이 닫히고 줄이 사라지며 초점은 입력란으로 간다. 그사이 목표의 판이 바뀌어 거절되면 대화를 다시 읽는다. 같은 목표가 누를 때와 같은 쪽(끝나지 않음 또는 끝남)이면 새로 읽은 판으로 새 명령을 한 번 보내고, 이미 끝났거나 지워졌으면 보내지 않는다. 그 밖의 거절과 답을 잃은 명령은 누른 버튼 곁(중지는 줄 아래, 지우기는 기록 안)에 "목표가 받아들이지 못했습니다. 다시 해 보세요."(The goal did not take that. Try again.)를 말한다. 답을 잃은 뒤 다시 누르면 같은 명령을 다시 보낸다.

서버에 연결된 Studio는 컴포저의 `/` 목록에 `/goal`("목표 정하기", Set a goal)을 둔다. 고르면 입력란에 `/goal `이 놓이고, 보내기 키는 `/goal`로 시작하는 글을 목록이 열려 있어도 보낸다. `/goal`만 보내면 그 줄의 기록이 열린다. 목표가 없는 대화에서는 입력란 아래에 "목표가 없습니다"(No goal is set)를 말한다. 목표를 바꾸려면 끝난 목표가 있는 대화에서 새 `/goal <기준>`을 보낸다. 진행 중인 목표가 있을 때 보낸 새 설정은 서버가 거절하고 그 요청의 메타 줄이 이유를 말한다.

줄은 대화가 읽은 목표의 머리를 보인다. 대화는 목표의 판이 바뀌면 요청 기록이 바뀔 때와 같이 다시 읽는다. 회차의 기록은 목표의 판이 바뀔 때, 그리고 끝나지 않은 목표에서는 5초마다 다시 읽는다. 브라우저 데모에는 목표가 없고 `/goal`은 보통의 글로 간다.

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
