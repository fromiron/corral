# 기능 명세: 대화 목표

- 상태: proposed
- 적용 대상은 일반 작업 세션에서 사람이 명시적으로 켠 목표다. 회의, 비교 실행, 단계 포크, 요청 다시 실행, 결과 설명은 목표를 만들거나 물려받지 않는다.

## 사용자 관측 동작

`/goal <기준>`은 그 기준으로 첫 작업을 바로 시작한다. 첫 Run이 끝나면 지정된 역할이 **그 회차의 결과**를 판정한다. 예를 들어 첫 결과에 검사 증거가 빠졌으면 같은 대화에서 다음 Run이 그 결과와 판정을 받아 검사를 보완할 수 있다. 이전 Run과 그 산출물은 각자의 기록으로 남는다.

`/goal`은 대화 머리와 같은 읽기다. 모델 호출, 새 메시지, Run, 확인 요청을 만들지 않는다. 머리에는 목표 글, 기준 판, 판정 역할, 현재 회차와 전체 허용 회차, 가장 최근 판정과 실제 판정자, 멈춘 까닭이 있다. 판정 전에는 판정 대기라고 읽는다. 완료는 해당 역할이 어떤 근거로 내린 판정인지를 함께 읽는다. 일반 Run의 성공이나 지적이 없는 기준 줄에서 목표 달성을 추론하지 않는다.

목표 중지는 마지막 상태와 회차 이력을 남긴다. `/goal clear`는 머리의 목표를 지우며 이미 사용한 기준과 회차 이력은 남긴다. 둘 다 작업 중, 판정 중, 다음 회차를 시작하기 전에도 가능하다. 멈춘 목표를 다시 하려면 사람이 새 목표를 켠다.

## 계약

### 명령과 읽기

| 입력 | Coordinator 경계와 결과 |
|---|---|
| `/goal <기준>` | 새 요청과 같은 `POST /api/v1/runs/auto`가 세션의 `set_goal`을 접수한다. `sessionId`, `commandId`, `brief`와 기존 `choice`, `mode`, 팀의 역할/흐름 선택 등 시작 설정을 받는다. 목표에만 선택적인 `goalOptions: { expectedGoalRevision, maxContinuations? }`를 받는다. 생략한 `expectedGoalRevision`은 0이다. 응답은 기존 첫 Run의 `{runId, receipt, autoRoute}`다. |
| `/goal` | 기존 `GET /api/v1/sessions/:sessionId`의 `goalRevision`, `goal`을 읽는다. 처음은 `0, null`이다. |
| 중지, `/goal clear` | `POST /api/v1/sessions/:sessionId/goal/commands`에 `{type: 'stop_goal'\|'clear_goal', commandId, goalId, expectedGoalRevision}`. 응답 `{receipt, runId}`의 Run은 중지 대상이 있으면 그 ID, 없으면 null이다. 영수증은 접수 사실이고 실제 작업 종료는 그 Run의 정리 기록으로 확인한다. |
| 지난 목표 | `GET /api/v1/sessions/:sessionId/goals/:goalId` → `{head, events}`. 지운 뒤에도 해당 세션에서 읽을 수 있다. 머리에서 이력을 다시 계산할 필요가 없다. |

처음부터 끝까지 사람의 새 요청인 일반 텍스트에만 명령을 해석한다. 앞뒤 공백을 버리고 첫 단어가 정확히 `/goal`이어야 한다. 나머지 글을 줄 단위로 나누어 세션 기준과 동일하게 1~20개의 비어 있지 않은 줄(각 1~200자)로 검증한다. 단독 인자 `clear`는 제어다. 첨부와 섞은 명령은 `SCHEMA_INVALID`다. 조회·지움을 작업 시작 API로 직접 보내면 `COMMAND_NOT_SUPPORTED`로 거절한다. 인용, 모델 출력, 조향, 대기 요청 재생, 내부 이어가기의 본문은 목표를 설정하는 입력이 아니다.

`maxContinuations`는 **최초 Run 뒤** 허용하는 추가 Run 수다. 설정 명령의 필드로 고정하며 기본 5이며 0 이상의 정수여야 한다. 최초 회차를 포함한 총 회차도 안전한 정수로 표현할 수 있어야 한다. 0이어도 첫 작업과 판정 하나가 있으며 기본은 최대 여섯 회차다. 부적합한 값이나 일반 요청의 `goalOptions`는 `SCHEMA_INVALID`다. 활성 목표 또는 다른 작업 소유자가 있으면 설정은 `RUN_ALREADY_ACTIVE`이고 기존 소유자를 돌려준다. 이미 설정한 목표를 조회하는 행위는 작업을 중단하지 않는다. 종료한 목표는 현재 `goalRevision`을 제시한 새 설정만 대체한다.

목표 등록, 기준 판과 설정 영수증, 첫 회차의 Run 접수는 한 단위다. 시작 검증에 실패하면 켜진 목표나 사용한 회차가 남지 않는다. 첫 Run은 명령 접두사를 제외한 기준 글을 과제로 받고 그 줄들을 `definition.input.criteria`와 `criteriaVersionId`에 고정한다. 보통 요청의 세션 기준·팀 기본 기준은 별개다. 이후 세션 기준 또는 저장 팀 편집은 활성 목표나 이전 기록을 바꾸지 않는다. 목표 Run에서 기준을 바꾸는 Reins 패치는 `CRITERIA_CHANGE_REQUIRES_NEW_RUN`이다. 사람이 목표를 지우고 새 기준으로 시작할 수 있다.

### 판정과 근거

첫 Run에 고정한 정의의 `nodes` 순서에서 처음 만나는 scheduled 작업 노드 중 역할의 `outputContract === 'review'`인 것을 판정자로 고른다. 없으면 Coordinator가 별도의 읽기 전용 목표 판정자를 쓴다. 이 판정자는 첫 Run에서 대화의 주 작업에 고정된 모델 프로필·모델 스냅샷을 사용한다. 주 작업은 `run_input`의 `brief`를 받는 첫 scheduled 작업 노드, 그것이 없으면 첫 scheduled 작업 노드다. 후보가 없으면 설정을 `CAPABILITY_DENIED`로 거절한다. 선택한 `judge: {kind: 'crew_review'|'goal_reviewer', roleId: Identifier|null, modelProfile: Identifier}`를 목표에 고정한다. 전용 판정자의 `roleId`는 null이다. 팀에 노드를 추가하거나 Outrider에게 판정·작업 권한을 주지 않는다.

회차 하나는 독립된 작업 한 차례와 최대 한 번의 판정 호출이다. 복구가 없는 회차에서는 작업 Run도 하나다. 성공한 작업의 효과와 파일 쓰기가 정리된 뒤 Coordinator가 판정할 증거를 고정한다. 판정자는 작업자의 자기 선언 및 통상 review의 `pass`를 재사용하지 않고 결과와 근거를 직접 읽는다. 판정에는 모델 호출 이외의 도구, 파일 쓰기, 검사 시작, 대화의 권한 부여, Task 완료, 다음 Run 접수 권한이 없다.

- `evidence = {throughSeq, resultVersionIds, worktree, checks}`. `throughSeq`는 원본 Run 기록을 읽은 마지막 seq다. `resultVersionIds`는 해당 Run이 최종 제출한 불변 산출물 판 ID들이다. `worktree`는 그 Run의 끝에서 확정한 `{workspaceRef, copyGeneration, tree}` 또는 null이다. `checks[]`의 각 항목은 저장된 `VerificationReport`의 `verificationId, commandId, configRevision, fingerprint, tree, verdict`를 인용한다. 같은 세션·Run의 유효한 실행 시도가 소유하고, 같은 확정 tree에서 실제로 끝난 검사만 해당한다. 다른 작업 사본, 다른 tree, 미정리 검사, 종료되지 않은 시도의 판정은 빌리지 않는다. 확인할 수 없는 tree는 null이고 검사 없음은 빈 목록이다. 회차의 판정·근거·산출물 판과 해시는 보존한다. 산출물 본문의 열람 가능 여부는 기존 [본문 보관 수명](../api-contract.md)을 따른다.
- `evidenceHash`는 `{sessionId, goalId, criteriaVersionId, roundNo, runId, evidence}`의 정규 JSON SHA-256이다. Coordinator가 선택한 `judgeExecutionId, judgeAttemptNo`는 작업자의 시도와 별개다. `goalJudge.assess(input, signal)`은 주입 가능한 호스트 경계다. `input`은 `{sessionId, goalId, goalRevision, roundNo, runId, criteriaVersionId, criteria, judge, judgeExecutionId, judgeAttemptNo, modelCallId, deadlineAt, evidence, evidenceHash, results}`다. 호출 ID와 절대 기한은 호스트가 호출 전에 고정한다. Coordinator는 호출을 보내기 전에 판정 시도·호출 ID, 절대 기한과 변경되지 않는 근거를 한 번 기록한다. 호스트는 `results[]: {artifactVersionId, contentHash, text}`로 근거에 속한 판의 읽기 전용 본문을 전달한다. 일반 컨텍스트 한계 안에서 읽을 수 없는 본문은 `text: null`이다. 필요한 내용을 읽을 수 없으면 그 ID만으로 충족을 판정하지 않는다. 본문을 사건에 복사하지 않는다. 호스트 포트의 반환은 `{assessment, usage: {modelCallId, inputTokens, outputTokens}}`다. `assessment`인 모델의 제안은 `{verdict: 'met'|'unmet'|'undetermined', summary, openCriterionIds, artifactVersionIds, verificationIds}`다. 판정자는 어느 기준과 증거를 썼는지 밝힌다. 번호는 고정된 판의 `c1…cN`, 증거 ID는 요청받은 묶음의 부분집합이어야 한다.
- `met`에는 열린 기준이 없고 인용한 근거가 적어도 하나 있어야 한다. 글로 평가할 수 있는 목표는 작업 사본 없이도 제출한 산출물로 판정한다. 파일이나 검사에 의존하는 주장은 해당 tree와 그 검사 통과 근거를 인용해야 한다. 필요한 근거가 빠지면 판정자는 `undetermined`와 보완할 기준을 낸다. Coordinator는 귀속·판·해시·인용의 유효성을 확인하며, 자연어 또는 검사 개수만으로 `met`을 만들지 않는다. 잘못된 근거·형식은 판정 불가로 기록한다.
- `usage = {work, judge}`. `work`는 `throughSeq`에서의 기존 Run `UsageTotals`, `judge`는 호스트가 관측한 `{modelCallId, inputTokens, outputTokens}`다. 각 수치는 미보고면 null이고 호출 전에는 ID도 null이다. 호스트 관측과 모델의 판정 본문은 별도다. 판정 호출은 Coordinator의 모델 admission/슬롯과 사용량 기록을 한 번 거친다. 재전달·늦은 사용량은 기존 호출 ID에만 보충하며 회차, 작업 결과, 판정은 바꾸지 않는다.
- 판정은 별도 논리 기한 60초에 묶인다. 호스트 실패·기한·잘못된 판정은 한 번의 `undetermined`와 `judgement_unavailable`로 목표를 종료한다. 정리 확인이 없는 효과의 상태는 그대로 미확정이다. 구조가 유효한 `unmet`과 `undetermined`는 잔여 횟수 안에서만 보완할 수 있다. 작업 Run 실패/중단은 판정 모델을 부르지 않는다. 복구 중인 Run의 중단 표시는 이 실패에 해당하지 않는다. 복구가 불가능하다는 확정 또는 복구한 작업의 최종 실패가 있어야 마감한다. 그 회차의 판정란에는 `undetermined`, 실제 판정자 null, 사유와 그때까지의 근거·사용량이 남는다.

### 이어가기와 경합

성공 판정의 수용, 작업 완료와 사용량 계상은 Coordinator 명령을 통한다. `Coordinator.recordGoalJudgement(command)`는 호스트 전용 `record_goal_judgement` 명령의 영수증을 돌려준다. `{type, commandId, sessionId, goalId, expectedGoalRevision, roundNo, runId, judgeExecutionId, judgeAttemptNo, criteriaVersionId, evidenceHash, assessment}`를 고정된 요청과 대조한다. 같은 호출 ID로 호스트가 계측한 사용량을 이 명령과 함께 기록한다. 클라이언트가 보낸 판정이나 사용량을 접수하지 않는다. 일치하는 현재 시도에서만 회차를 마감한다. 이미 처리한 동일 명령은 늦게 다시 도착해도 같은 영수증만 읽는다. 다음 회차가 진행 중일 때 이전 회차 판정을 새 ID로 제출하면 `REVISION_CONFLICT`다.

`met`이면 끝난다. 보완이 필요하고 이미 `roundNo === 1 + maxContinuations`이면 `continuation_limit`으로 끝난다. 그 밖에는 회차 마감과 다음 `continue_goal` 예약을 같은 커밋에 쓴다. 이 명령의 소유자는 마감된 **원본 판정 시도**다. 예약된 본문은 `{type:'continue_goal', commandId, goalId, expectedGoalRevision, sourceRoundNo, sourceRunId, judgeExecutionId, judgeAttemptNo, criteriaVersionId, evidenceHash}`이고 세션은 경로로 고정한다. Coordinator가 발급한 같은 ID와 본문으로 발송하며, 같은 세션 명령 API로도 그 예약만 재전달할 수 있다. 임의로 판정·횟수·모델을 지정하는 시작 API가 아니다.

접수 시에 활성 목표, 원본 판정 시도와 근거, 대화 머리, 작업 사본 세대와 tree, 정리된 소유권을 다시 확인한다. 다른 사람이 이미 작업을 시작했거나 tree·권한 경계가 바뀌면 새 Run을 만들지 않고 `target_changed` 또는 `admission_refused`로 끝낸다. 대기 중인 사람의 새 요청을 앞지르지 않는다. 이어가는 Run에는 첫 회차의 그래프·역할·모델·하네스·유효 권한과 출처를 고정한다. 현재 호스트의 실행·저장소 정책과 명시적 승인은 매번 적용한다. 전 회차 `throughRunId`의 대화와 다음 입력 `goalContext: {goalId, criteriaVersionId, criteria, roundNo, maxContinuations, previousRunId, previousJudgement, evidenceHash}`가 들어간다. 작업자는 원래 과제와 아직 열린 기준, 앞선 증거에서 이어서 무엇을 보완할지 받는다. 새 Run과 작업 시도는 새 ID를 쓰고 과거 결과·파일을 되감거나 사람의 메시지를 꾸며 내지 않는다.

예약 소비, 새 Run·회차 연결, 영수증은 원자적이다. 같은 세션 명령 ID/본문은 현재 상태 검사에 앞서 원래 영수증과 Run을 반환한다. 같은 ID/다른 본문은 `IDEMPOTENCY_CONFLICT`다. 다른 ID는 같은 회차를 다시 차지하지 못한다. 범위 밖 목표는 `TARGET_NOT_FOUND`, 다른 판/시도/근거 또는 예약과 다른 내용은 `REVISION_CONFLICT`, 이미 닫힌 목표의 새 판정·중지·이어가기는 `TARGET_TERMINAL`이다. 머리에 남아 있는 종료 목표는 현재 판으로 지울 수 있다. 영수증을 잃으면 같은 ID를 조회·재전달한다.

중지·지움은 현재 목표 ID와 판을 확인한 뒤 **먼저 목표를 닫고 예약을 무효화**한다. Coordinator는 그 목표가 소유한 현재 Run/실행 시도만 기존 취소 경로로 정리한다. 전혀 다른 작업은 취소하지 않는다. 기존 Run 중지로 현재 목표 Run을 취소해도 같은 울타리를 적용한다. 이미 나간 판정의 늦은 응답은 새 판정·새 Run·추가 차감이 될 수 없다. 서버 재시작은 목표를 끄거나 횟수를 쓰지 않는다.

- 작업 중이면 목표는 `active: true, phase: recovering`으로 같은 논리 회차를 보존한다. 살아 있는 작업은 다시 연결하고, 끊어진 작업은 기존 [Run 복구](../execution-and-safety.md#재접속복구와-비밀)의 체크포인트, 소유권·효과 확인 및 원래 권한으로 이어간다. 복구가 읽을 수 있는 체크포인트는 작업 소유권을 넘길 때까지 진행 중인 작업의 컨텍스트로 다룬다. 이미 해제된 본문이나 불확실한 효과를 재생하지 않는다. 복구가 새 Run을 만들면 기존 `resumedFrom`과 `goal.round_resumed`로 같은 `roundNo`에 연결한다. 복구를 기다리는 동안 목표가 다른 작업을 시작하지 않는다. 확정적 복구 거절은 그 회차의 `recovery_unavailable` 실패로 한 번 마감한다. 중단됐다는 상태 하나만으로 거절을 확정하지 않는다.
- `workRunIds`는 최초 작업 Run부터 복구 Run까지 순서대로 고정한다. 마지막 소유 Run의 결과·tree로 판정하고 `usage.work`에는 이 계보의 실제 호출별 사용량을 한 번씩 합한다. 이전 소유자의 늦은 결과를 받더라도 회차를 다시 닫거나 다음 Run을 만들지 않는다.
- 판정 중이면 저장한 시도·호출 ID·절대 `deadlineAt`로 이미 도착한 응답을 읽거나 그 호출에 다시 연결한다. 새 판정 호출로 바꾸지 않는다. 확인할 수 없는 응답은 남은 기한까지만 기다려 정상적인 판정 불가 규칙으로 마감한다.
- 마감 뒤에는 `goal.continuation_reserved`의 ID와 본문을 그대로 재전달한다. 이미 시작한 다음 Run이 있으면 그 영수증을 읽는다. 중지·지움·종료된 목표에 새 일을 예약하지 않는다.

### 회차 기록과 대화 머리

세션 안에서 `goalSeq`는 사건마다 증가한다. `goalRevision`은 목표를 설정·종료·지우는 전이 하나마다 1 증가하고 회차 진행 동안은 같다. 활성 목표를 지우는 명령 하나가 남기는 마감·종료·지움 사건은 같은 새 판을 쓴다. 따라서 사람이 진행 중인 **같은 목표**를 멈출 때 회차만 바뀌었다는 이유로 대상이 달라지지 않는다. 각 사건은 `{goalSeq, type, sessionId, goalId, goalRevision, commandId, recordedAt, payload}`다.

| 사건 | `payload` |
|---|---|
| `goal.set` | `criteria, criteriaVersionId, judge, maxContinuations` |
| `goal.round_started` | `roundNo, runId, previousRunId, criteriaVersionId`. 그 Run의 `run.started.goalRound`도 `{goalId, roundNo, previousRunId, criteriaVersionId}`를 가리킨다. 최초 이전 Run은 null이다. |
| `goal.round_resumed` | `roundNo, fromRunId, runId, checkpointId, criteriaVersionId`. 같은 복구 영수증에는 한 번만 적는다. |
| `goal.judgement_requested` | `roundNo, runId, criteriaVersionId, judgeExecutionId, judgeAttemptNo, modelCallId, evidence, evidenceHash, deadlineAt` |
| `goal.round_finished` | `roundNo, runId, workRunIds, criteriaVersionId, judgedBy, judgeExecutionId, judgeAttemptNo, judgement, evidence, evidenceHash, usage, stopReason`. `judgement`는 제안과 같은 모양에 `reasonCode: 'assessed'|'missing_evidence'|'judge_failed'|'judge_timeout'|'invalid_evidence'|'work_failed'|'stopped'|'cleared'|'recovery_unavailable'`를 더한다. 실제 유효한 제안이 없으면 `judgedBy`는 null이다. 시도를 시작하지 않았으면 시도 ID와 번호도 null이다. |
| `goal.continuation_reserved` | `command`에 위의 완전한 `continue_goal` 본문을 보관한다. |
| `goal.stopped` | `roundNo, runId, stopReason`. 종료 사유는 `met, continuation_limit, judgement_unavailable, work_failed, stopped, cleared, recovery_unavailable, target_changed, admission_refused` 중 하나다. |
| `goal.cleared` | `{}`. 이력과 접수한 Run은 보존한다. |

`goal.round_finished`는 시작한 회차당 하나다. 같은 커밋에서 끝낼 때는 `stopReason`을 싣고 계속할 때는 null이다. 마감 후 예약을 소비하기 전에 멈췄으면 연결된 `goal.stopped`가 최종 사유다. `WorkSession.goal`과 이력의 `head`는 `{goalId, criteriaVersionId, criteria, judge, active, phase, roundNo, maxContinuations, currentRunId, lastJudgement, stopReason, goalSeq}`다. `phase`는 `working|recovering|judging|continuing|stopped`, `active`는 종료 전 네 상태에서 참이다. `lastJudgement`는 최근 `goal.round_finished`의 `{roundNo, runId, judgedBy, judgement, evidenceHash}` 또는 null이다. 종료 머리의 `currentRunId`는 null이다. 지운 뒤에는 `WorkSession.goal = null`이고 증가한 세션의 `goalRevision`은 보존한다. 이미 종료한 목표를 지우면 원래 종료 사유와 각 회차의 기록이 남는다.

## 수용 시나리오

- 기준이 있는 보통 요청은 한 Run에서 끝나고 판정 호출이나 목표가 없다. 명시한 목표는 첫 결과가 미달이면 같은 기준 판과 돌아볼 근거로 이어가며, 충족이면 즉시 멈춘다.
- 증거가 부족하다는 유효한 판정만 받아도 기본 최대 여섯 회차에서 끝난다. 허용 횟수 0, 판정 호출 실패, 응답 없는 판정에서도 확인 카드를 만들지 않는다. 팀에 의도적으로 둔 작업 승인은 그대로 작동한다.
- 지움이 작업 또는 판정과 경합하면 과거 시도의 응답이 이후 목표를 바꾸지 못한다. 중지한 목표는 재시작 뒤에도 멈춰 있다. 활성 목표의 작업 도중 재시작하면 같은 회차를 복구하고 이전 시도의 늦은 결과와 중복 발송 뒤에도 다음 회차는 하나다.
- 중복 예약 전송과 응답 유실은 하나의 다음 Run으로 수렴한다. 다른 본문, 다른 세션, 바뀐 근거로는 같은 영수증을 차지하지 못한다. 기록 저장이 실패하면 해당 커밋에 딸린 판정·다음 작업을 발송하지 않는다.

## 보안·성능·접근성

목표와 증거는 기존 세션 읽기 권한에 묶인다. 이력에는 증거 식별자와 해시를 두고, 비밀·로컬 절대 경로·검사 원본 출력은 복사하지 않는다. 목록은 회차 상한에 묶이고 매 회차 전체 대화를 다시 평가하지 않는다. 판정, 실제 판정자와 종료 사유는 텍스트로 구별한다. 횟수 소진은 대화의 결과이며 확인 필요 항목이나 계속 승인 요청을 만들지 않는다.
