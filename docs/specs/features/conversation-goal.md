# 기능 명세: 대화 목표

사람이 일반 작업 대화에 켠 목표는 기준을 충족하거나 허용한 횟수에 닿을 때까지 작업과 판정을 잇는다. 대화는 회차별 결과, 판단한 역할, 근거와 사용량을 보존한다. 목표를 켜거나 읽거나 횟수를 소진하면서 사람에게 확인을 요청하지 않는다. 그래프에 작성한 승인 단계는 그대로 적용한다. 일반 요청의 기본 기준, 회의, 비교, 포크, 재실행, 가져온 기록은 목표를 생성하거나 물려받지 않는다.

## 입력과 읽기

Studio와 CLI의 명시적인 새 요청 동작은 같은 `parseGoalCommand(text)`를 쓴다. 앞뒤 공백을 버린 뒤 첫 단어가 정확히 `/goal`이면 인자가 없을 때 조회, 단독 인자 `clear`일 때 지움, 그 외에는 줄 단위 기준으로 설정한다. 이 파서는 사람의 새 텍스트에만 적용한다. 첨부·인용이 있는 요청, 조향, 대기열 재전달, Run 입력, 가져온 메시지의 내용에는 명령 해석을 적용하지 않는다. 파서 반환은 `{kind:"show"}`, `{kind:"clear"}`, `{kind:"set",criteria}` 또는 일반 글의 null이다. 서버는 `brief`를 명령으로 해석하지 않는다.

| 동작 | 계약 |
|---|---|
| 설정 | 기존 `POST /api/v1/runs/auto`의 명시적인 `goal: {criteria: string[], expectedGoalRevision: number, maxContinuations?: number}`. 1–20개의 비어 있지 않은 기준은 각 1–200자다. `maxContinuations`는 첫 회차 뒤 허용한 **논리 회차** 수로 0–20의 정수, 기본 5다. 범위·형식 위반은 `SCHEMA_INVALID`다. 시작 시 기존 `{runId, receipt, autoRoute}`를 반환한다. 앞선 요청이 있으면 202 `{runId:null, receipt, goalId}`로 순서를 예약하며 같은 명령의 영수증에서 최초 Run을 읽는다. 직접 보낸 일반 `brief`는 어떤 문자열이든 보통 요청이다. |
| 조회 | `GET /api/v1/sessions/:sessionId` → 기존 세션에 `goalRevision, goalSeq, goal`. 처음은 `0, 0, null`이다. 읽기는 모델·작업·사건을 만들지 않는다. |
| 중지·지움 | `POST /api/v1/sessions/:sessionId/goal/commands`에 `{type:'stop_goal' 또는 'clear_goal', commandId, goalId, expectedGoalRevision}` → `{receipt,runId}`. 작업 Run이 없으면 null이다. |
| 기록·영수증 | `GET /api/v1/sessions/:sessionId/goals/:goalId` → `{head,events}`. `GET /api/v1/sessions/:sessionId/goal/commands/:commandId` → `{receipt,runId}`. 내부 이어가기 영수증도 이 읽기에서만 노출한다. |

설정은 앞선 요청의 순서를 보존하면서 목표 ID, 기준 판, 허용 횟수와 하나의 최초 시작 예약을 함께 고정한다. 최초 접수 검증의 거절은 작업·회차를 남기지 않는다. 대기 중이라면 거절 사유와 영수증을 남기고 소유권을 해제한다. 대화의 활성 목표에 다른 목표나 지금 시작을 요청하면 `RUN_ALREADY_ACTIVE`와 `owner:{kind:'operation',operationKind:'goal',id:goalId,sessionId,state:'active'}`를 돌려준다. 종료 목표를 교체하려면 현재 판이 필요하다. 같은 명령 ID·본문은 전이 뒤에도 기존 영수증으로 돌아가고 다른 본문은 `IDEMPOTENCY_CONFLICT`다. 잘못된 범위는 `TARGET_NOT_FOUND`, 오래된 판은 `REVISION_CONFLICT`, 닫힌 목표의 새 제어는 `TARGET_TERMINAL`이다. 종료한 목표의 현재 판으로 이력은 두고 머리를 지울 수 있다.

## 소유권과 진행

한 대화의 활성 목표는 대기열에서 한 자리를 차지한다. 그 앞에 있던 작업과 대기 요청은 먼저 처리한다. 뒤의 일반 요청은 작업 Run이 잠시 없어도 대기한다. 대기 항목을 `queueSteeringOffers`로 현재 작업에 합류시키면 해당 항목은 그 회차에 전달한 조향으로 소비되고 고정 기준은 그대로다. 목표 소유자는 지금 시작·보관·삭제에도 보인다. 소유권 해제와 대기열을 깨울 단 하나의 예약은 같은 커밋에 남는다. 호스트는 재시작 때 보내지 못한 깨우기도 처리하며 대기 항목 자체의 명령 영수증을 따른다. 목표에 연결된 작업에는 일반 사용량 제한 재전송을 적용하지 않는다.

| `phase` | 소유자·다음 전이를 깨우는 조건 |
|---|---|
| `queued` | 최초 시작 예약이 순서와 명령 ID를 소유한다. 등록·앞선 작업 종료·앞선 항목 소비·호스트 재시작 시 대기열이 같은 예약을 확인한다. 이미 시작한 선행 작업은 그 작업의 실행·복구·승인 경계를 따른다. 순번이 되면 작업을 접수하거나 `admission_refused`로 닫는다. |
| `working` | 회차의 현재 작업 Run과 그 실행 시도가 소유한다. 정상 실행·작성된 승인·작업 마감이 깨운다. 부팅 때 살아 있는 소유자에게 연결하고, 이미 마감한 작업은 마감 관찰부터 전달하고, 끊긴 소유자는 복구 예약으로 넘긴다. |
| `recovering` | 중단된 작업의 단일 복구 예약이 소유한다. 생성·부팅·원 소유권 정리가 깨운다. 현재 소유권과 효과를 확인해 바로 접수하거나 사유를 기록하고 거절한다. 미확정 writer나 효과는 성공으로 돌리지 않는다. |
| `judging` | 고정된 증거와 하나의 논리 판정 및 현재 호스트 시도가 소유한다. 슬롯 반환, 현재 시도의 응답, 부팅, 저장된 절대 기한 중 먼저 온 사건이 깨운다. 요청 기록 시각부터 5분으로 슬롯 대기를 포함한다. 응답을 수용할 때도 `now < deadlineAt`이어야 한다. |
| `continuing` | 이전 회차의 단일 다음 회차 예약이 소유한다. 마감 커밋 직후와 부팅 때 소비한다. 다른 소비자가 먼저 끝냈으면 영수증을 읽는다. 대상 변경·접수 거절·중지 시 예약을 닫는다. |
| `stopped` | 활성 목표 소유자가 없다. 미완인 범위 취소와 대기열 깨우기만 커밋·부팅 시 처리한다. 지움 뒤에는 세션 머리가 null이고 이력에 마지막 상태가 남는다. |

최초·이어가기·복구의 즉시 실행 가능한 접수 예약은 내구성 있는 작업이다. 생성 때 고정한 `admissionDeadlineAt`(접수 가능한 순서가 된 시점부터 5분)에 다시 깨우며 응답 없는 접수도 적용한다. 마감 시각 이상인 접수 콜백도 효과 없이 끝낸다. 최초·이어가기는 `admission_refused`, 복구는 `recovery_unavailable`과 세부 사유 `admission_refused`로 닫는다. 이미 일반 대기열의 자동 시작이 꺼져 선행 항목이 사람을 기다리면 설정 접수를 거절하고 그 대기 항목을 식별한다. 작업 자체에는 이 기한을 적용하지 않는다. 저장한 시계로 부팅 때 지난 기한을 먼저 처리한다. 모든 활성 목표에는 살아 있는 소유자나 깨울 조건이 있는 저장된 작업이 있다.

회차마다 현재 작업 소유자는 하나, 논리 판정은 최대 하나, 다음 회차 예약은 최대 하나다. `continue_goal`은 내부 명령이다. 서버가 발급한 `commandId`와 `{sessionId,goalId,expectedGoalRevision,sourceRoundNo,sourceRunId,judgementId,judgeAttemptNo,criteriaVersionId,evidenceHash}`에 묶인다. **예약 소비, 새 Run 삽입과 시작 사건, 회차 연결, 같은 명령의 영수증은 한 거래다.** 최초 Run 예약도 같은 규칙이다. 커밋 뒤의 스케줄러는 저장된 예약에서 내부 작업 `{kind,commandId,run}`을 복원한다. `first|recover|judge|continue|cancel|release`의 run은 현재 소유권을 확인해 소비한다. 스케줄러 알림 자체는 권한이나 완료 증거가 아니다. 커밋 전에는 작업을 발송하지 않는다. 경쟁 소비·응답 유실·서버 재시작은 동일 영수증과 Run으로 수렴한다. 중간 삽입 실패는 모두 롤백되어 같은 예약이 남는다.

## 끊긴 작업과 취소

회차의 `maxRecoveries`는 3이다. 수동 재개와 자동 복구는 `{sessionId,goalId,roundNo,interruptedRunId,ownerAttemptNo}`로 같은 복구 소유권과 영수증을 차지한다. 새 복구 소유자를 내줄 때만 `recoveriesUsed`가 1 증가한다. 살아 있는 작업 재연결, 동일 주문 재전달, 커밋 전 실패는 소비하지 않는다. 회차는 복구 전후 하나이며 `workRunIds`에 물리 Run을 남긴다. 이 복구 예약·소유권 교체는 목표 밖의 중단 작업도 쓸 수 있는 Run 단위 경계다.

1. 작업을 시작할 때 기존 체크포인트 규칙을 적용한다. 부팅 정리 **전에** 활성 소유자의 선택된 runtime manifest, context 및 전이적으로 필요한 본문을 보유한다. 기존 단일 작업 역할·그래프·하네스·파일 스냅샷·효과 검증이 모두 맞으면 기존 체크포인트 재개로 인계한다. 후임이 필요한 본문을 소유하는 커밋 뒤에만 이전 보유를 푼다. 비공개 복구 입력은 세션 조회·공개 사건·archive에 싣지 않는다.
2. 체크포인트 재개를 지원하지 않는 다단계 크루, 직접 폴더, 읽을 수 없는 체크포인트는 기존 대상·효과·권한의 새 작업 접수를 통과하면 **같은 회차의 새 Run**으로 잇는다. 에이전트에게 원 요청과 고정 기준, 확인 가능한 선행 결과, “앞선 명령이 끝났거나 아직 실행 중일 수 있다. 상태를 바꾸는 작업을 반복하기 전에 실제 상태를 확인하라”는 재개 지시를 준다. 호스트는 선행 도구 효과를 재전송하지 않는다. 새 직접 모드 Run은 첫 명령 전에 자기 `before_run`을 남긴다. 이어진 지시의 `before_request` 경계도 유지한다.
3. 복구 횟수 소진, 대상 소실, 안전 접수 거절만 `recovery_unavailable`로 종료한다. 세부 사유는 `recovery_limit|target_gone|admission_refused`다. 미정리 효과가 상태 변경을 막으면 기존 거절·소유 상태를 함께 보존한다. 옛 작업의 늦은 제출은 결과나 회차를 바꾸지 않는다.

`stop_goal`, `clear_goal`, 현재 작업 Run의 일반 취소는 같은 울타리를 통한다. 목표 판을 닫고 남은 예약을 무효화하며 현재 Run·실행 또는 판정의 정확한 ID, 시도, 범위, 제어 판에 묶인 취소 의도와 대기열 깨우기를 **함께** 보존한다. 취소 의도는 커밋 뒤에 전달하고 부팅 때 남은 항목을 다시 확인한다. 후임·다른 대화 작업은 취소할 수 없다. 실제 정리 확인 전 writer 소유권은 기존 안전 규칙대로 남는다. `continuing`에서 멈추면 미소비 예약을 폐기하고 새 Run을 시작하지 않는다.

## 작업과 판정의 증거

첫 작업 정의의 scheduled 노드 순서에서 `outputContract='review'`인 첫 역할의 모델을 고른다. 없으면 `run_input.brief`를 받는 첫 scheduled 작업(없으면 첫 scheduled 작업)의 고정 모델을 쓴다. 후보가 없으면 `CAPABILITY_DENIED`다. `judge={kind:'crew_review'|'goal_reviewer',roleId,modelProfile}`과 모델 스냅샷은 최초 접수 시 고정한다. 전용 판정은 역할의 원래 도구·대화·제공자 스레드를 계승하지 않는다.

작업이 끝날 때 마지막 작업 Run이 **쓰기 경계를 보유한 동안** [결과 묶음](proof-brief.md)의 종료 관찰을 남긴다. 목표가 별도 스냅샷을 만들지 않는다. 결과 묶음에서 목표가 쓰는 서버 내부 읽기 계약은 다음과 같다.

| 연산 | 결과 |
|---|---|
| `readRunEndEvidence({sessionId,runId})` | 마지막 작업 소유자의 `observationId,sessionId,runId,target,baseTree,endTree,availability`. `target`은 접수 때의 파일 모드·프로젝트·workspaceRef·사본 세대(직접 모드는 원본 식별, PR은 검토 head 포함)를 식별한다. 캡처할 수 없으면 그 까닭과 `unavailable`을 보존한다. |
| `readPinnedChanges({observationId,maxFiles,maxBytes})` | 반환은 `{status,files,reason}`이다. 각 파일은 저장된 전후 tree에서 얻은 observation 소속 evidenceId·경로·상태·전후 hash와 일반 텍스트 발췌를 갖는다. status는 `complete|truncated|unavailable`이다. 최대 32개 파일, UTF-8 본문 합계 32 KiB와 기존 컨텍스트 한계 중 작은 값이다. 직접 모드에서는 해당 Run의 이어진 명령 전후 관찰만 쓰고 그 밖은 불완전으로 표시한다. 비밀·제외 경로는 읽지 않는다. |
| `withCurrentRunEndTarget(observationId,commit)` | 현재 쓰기 경계 안에서 Paddock·PR은 접수한 식별·세대·tree, 직접 모드는 원본 바인딩·폴더 식별과 관찰된 경로의 끝 상태를 재확인한 뒤에만 커밋한다. 직접 모드의 미관찰 파일은 근거 없음으로 판정할 수 있고 충족의 근거로 인용할 수 없다. 파일 대상이 없는 글 작업은 접수한 모드를 확인한다. 실제 변화는 `target_changed`다. 검증 자체가 불가능하면 판정은 `judgement_unavailable`, 후속 접수는 `admission_refused`로 닫는다. |

`evidence={throughSeq,observationId,target,worktree,changes,resultVersionIds,inputs,checks}`를 회차에 고정한다. `inputs[]`에는 실제로 보낸 본문마다 `kind,ref,contentHash,byteLength,truncated`를 남기며 읽지 못한 참조는 사유를 남긴다. `checks[]`에는 마지막 작업 Run과 유효한 실행 시도·workspaceRef·세대·endTree가 모두 일치한 완료 검사의 `verificationId,executionId,attemptNo,commandId,configRevision,fingerprint,tree,verdict`만 둔다. 근거 해시는 `{sessionId,goalId,criteriaVersionId,roundNo,runId,evidence}`의 정규 JSON SHA-256이다. 비공개 입력·diff 본문은 해당 판정의 제한된 컨텍스트에만 들어간다. 종료 후 변경된 현재 파일로 증거를 다시 만들지 않는다.

제품의 파일·검사 주장을 판정할 때 해당 부분의 읽을 수 있는 고정 파일 근거·해당 검사가 필요하다. 해시·경로·작업자의 완료 선언만으로 이를 충족할 수 없다. 글 목표는 실제 제출한 판의 내용으로 판정할 수 있다. 제안은 `{verdict:'met'|'unmet'|'undetermined',summary,openCriterionIds,artifactVersionIds,fileEvidenceIds,verificationIds}`다. 기준·증거 인용은 제공한 범위 안이어야 한다. 유효한 `met`에는 열린 기준이 없고 읽은 근거가 있다. 파일 기준의 충족에는 읽은 변경의 `fileEvidenceIds`, 검사 기준에는 해당 검사 ID가 필요하다. 허용된 파일 관찰이 불완전해 해당 기준의 충족을 알 수 없으면 `undetermined`다.

## 호스트 판정과 새 Run의 권한

판정은 작업 Run 마감 뒤 **호스트 모델 작업**으로 수행한다. 기존 모델 슬롯과 물리 호출 사용량 원장을 이용한다. `ModelRequestIntent.owner={kind:'goal_judge',id:judgeExecutionId,sessionId,runId,modelCallId}`, `purpose='goal_judgement'`다. 사용한 역할의 모델로 새 컨텍스트에 고정 기준과 정확한 증거만 준다. 도구 레지스트리, 확장 디스패처, 이전 제공자 스레드는 연결하지 않는다. 제공자 본문은 제안이며, 현재 목표 판·회차·논리 판정·시도·근거를 차지한 **라이브 호스트 호출의 반환**만 Coordinator가 받아 결과를 기록한다. 같은 식별자를 아는 작업 도구·확장·일반 Run 명령·가져온 archive·HTTP 호출은 판정이나 예약을 쓸 수 없다. 공개 제어 스키마에 `record_goal_judgement`, `continue_goal`이 없다.

요청을 기록할 때 `judgementId,judgeExecutionId,judgeAttemptNo,modelCallId,requestedAt,deadlineAt,evidenceHash`를 고정한다. 기한은 첫 기록부터 300,000ms다. 부팅 때 결과가 커밋되어 있으면 그것을 읽는다. 제공자에게 보내지 않은 것이 확정된 슬롯 대기는 같은 시도·호출 ID로 다시 깨운다. 전달을 확정할 수 없는 시도는 원 시도를 먼저 무효화하고 남은 기한·회차 복구 횟수 안에서 **한 번만** 새 `judgeAttemptNo,modelCallId`로 같은 근거를 다시 묻는다. 같은 논리 판정·원래 절대 기한을 유지한다. 호스트·SDK의 일반 전송 재시도를 이 작업에 중첩하지 않는다. 두 번째 응답까지 유실되면 `judgement_unavailable`, 이미 복구 횟수를 소진했으면 `recovery_unavailable/recovery_limit`이다. 목표 기록은 두 물리 호출을 구별한다. 늦게 온 사용량은 원래 호출에만 보충하고 옛 판정은 받아들이지 않는다.

모든 제안은 수용하기 직전 live target을 재확인한다. 판정 중 같은 세대의 편집이나 같은 바이트의 다른 사본으로 교체되면 `target_changed`로 끝난다. 수신한 제안은 당시 증거에 붙은 과거 평가로 남길 수 있지만 유효 판정과 새 Run은 없다. 예약을 소비하기 직전에도 같은 검증을 한다. 유효한 `met`은 종료한다. 유효한 `unmet`·`undetermined`는 남은 이어가기 한 번을 사용하고, 없으면 `continuation_limit`으로 끝난다. 타임아웃·디스패치 불가·잘못된 판정은 `judgement_unavailable`이다. 작업이 실패하면 `work_failed`와 원인·실제 사용량을 보존한다. `router_unresolved` 또는 `check_unverified`로 유효 Output 없이 끝난 Run은 판정하지 않는다. 다른 가지가 살아 유효 Output에 도달하면 그 결과를 판정한다.

이어가는 작업은 고정된 그래프·모델·기준, 앞선 작업의 대화 경계와 `goalContext={goalId,criteriaVersionId,criteria,roundNo,maxContinuations,previousRunId,previousJudgement,evidenceHash}`를 받는다. **권한 방식과 출처는 Run별로 고정한다.** 새 회차와 새 작업으로 복구할 때 현재 설정을 다시 해석하고 각 행위가 첫 Run의 권한 범위와 현재 정책 모두에 들어야 자동 허용한다. 모드 이름에 일렬 순위를 매기지 않는다. 체크포인트 재개는 원 Run의 방식·출처와 현재 신뢰 검증을 따른다. 대화 허용은 현재 대상·지문·정책·철회 확인을 통과해야 쓴다. 활성 목표의 기준 Reins 패치는 `CRITERIA_CHANGE_REQUIRES_NEW_RUN`이며 대화 기준 편집은 이후 일반 요청에 적용된다.

## 사건과 대화 머리

세션의 `goalSeq`는 목표 사건마다, `goalRevision`은 설정·종료·지움 전이마다 증가한다. 공개 세션 갱신은 `{sessionId,goalSeq}`를 알린다. 상세 이력은 권한 있는 세션 읽기에 한정한다. 회차 마감은 하나이며 작업 사용량은 `workRunIds`의 실제 작업 호출, 판정 사용량은 각 실제 판정 호출 ID 기준이다. 미보고 사용량은 null이다.

| 사건 | 주요 payload |
|---|---|
| `goal.set` | `criteria,criteriaVersionId,maxContinuations,maxRecoveries`와 최초 예약 ID |
| `goal.round_started` | `roundNo,runId,previousRunId,criteriaVersionId,judge`. 그 Run의 시작 사건과 projection의 `goalRound={goalId,roundNo,previousRunId,criteriaVersionId}` |
| `goal.round_resumed` | `roundNo,fromRunId,runId,recoveryKind,checkpointId,recoveriesUsed`. `recoveryKind='checkpoint'|'fresh'` |
| `goal.judgement_requested` | `roundNo,runId,judgementId,judgeExecutionId,judgeAttemptNo,modelCallId,requestedAt,deadlineAt,evidence,evidenceHash`. 재판정의 새 시도도 자기 호출 ID로 기록한다. |
| `goal.round_finished` | `roundNo,runId,workRunIds,criteriaVersionId,judgedBy,judgement,evidence,evidenceHash,usage,stopReason,cause`. 유효 판정이 없으면 `judgedBy,judgement`는 null이다. `usage={work,judgeAttempts:[{judgeAttemptNo,modelCallId,inputTokens,outputTokens}]}` |
| `goal.continuation_reserved` | `sourceRoundNo,sourceRunId,judgementId,commandId`. 공개 식별자는 영수증 조회용이다. |
| `goal.stopped`, `goal.cleared` | 종료는 `roundNo,runId,stopReason,cause`를 남긴다. 지움은 과거 사건·작업·산출물을 보존한다. |

`WorkSession.goal`과 이력의 `head`는 `{goalId,criteriaVersionId,criteria,judge,active,phase,roundNo,maxContinuations,maxRecoveries,recoveriesUsed,currentRunId,latestResultRunId,latestResultRoundNo,lastJudgement,stopReason,cause,goalSeq}`다. 첫 접수 전은 회차 0, 판정자와 결과는 null이다. 결과 묶음은 마지막으로 마감한 **실제 작업 Run**에 연결한다. `latestResultRunId,latestResultRoundNo`는 판정을 기다리는 동안과 현재 Run이 null인 종료 뒤에도 읽는다. 중단된 선행 Run은 회차의 `workRunIds`에 남는다. `lastJudgement`는 최근 수용한 `{roundNo,runId,judgedBy,judgement,evidenceHash}`다. `stopReason`은 `met|continuation_limit|judgement_unavailable|work_failed|stopped|cleared|recovery_unavailable|target_changed|admission_refused` 또는 null이다. 지운 뒤 세션은 `goal=null`과 증가한 두 판을 유지한다.
