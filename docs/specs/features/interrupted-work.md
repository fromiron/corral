# 중단된 작업 이어가기

사람이 이미 보낸 요청이 서버 재시작이나 확인된 일시 장애로 끊기면 같은 대화에서 작업을 잇는다. 대화마다 마지막으로 실제 시작한 작업이 대상이다. 중단된 Run의 결과와 사용량을 보존하고, 후속 작업은 새 Run으로 기록한다. 서버는 대화나 선택된 탭을 바꾸지 않는다.

## 중단의 경계

Coordinator는 종료 정리 전에 원래 Run의 소유 시도, 마지막 이벤트 순번, 대화의 정리·보관 상태, 사람에게 기다리는 것, 자식과 효과의 상태를 고정한다. 서버 재시작 원인 `server_restart`는 새 서버 세션이 생긴 경계다. 같은 서버에서 끊긴 경우에는 어댑터·브로커가 구조화한 `provider_stream_cut`, `adapter_worker_lost`, `host_slot_lost`와 이전 소유자의 종료 증거가 있어야 한다. 슬롯 대기, 일반 실패 문구, 사람의 중지, 모델의 작업 실패는 이 증거가 될 수 없다. 어댑터는 종료 보고의 `interruption.kind`에 원인을 싣는다. Coordinator는 해당 시도와 `terminationMode`, 모델 호출·슬롯 소유자의 실제 정산 기록을 함께 검증한다. 호출의 전달 여부·사용량을 확정하지 못하면 그 시도에 그대로 기록한다.

[모델 요청 재시도](../llm-runtime.md)는 전송 전 거절이나 재전송이 안전한 실패만 같은 논리 호출 안에서 최대 두 번 다시 시도한다. 그래프에 작성한 오류 경로와 단계 재시도를 먼저 따른다. 같은 호출의 재시도가 소진된 것을 새 호출로 속여 되풀이하지 않는다. 현재 요청·워커·슬롯이 끝났고 미확인 효과 없이 새로운 대화 턴으로 일을 이을 수 있을 때만 한 번 접수한다. 앞선 시도의 확정 비용과 미확정 비용 예약은 계보 전체에 남고 후속 Run은 남은 예산을 쓴다.

승인·답변·비밀·확장 입력·사람이 둔 중단점과 일시정지는 원래 대기와 대상 참조를 기록하고 자동으로 답하거나 실행하지 않는다. 여전히 응답 가능한 대상은 그 자리에서 열고, 만료된 단발 승인·비밀은 기록에서 새 요청으로 돌아간다. 자식만 기다리던 부모는 해당 작업자의 종료를 확인한 뒤 한 번 깨운다. 부모의 새 입력에는 `background_stopped` 메모와 종료된 자식의 `taskId, executionId, attemptNo` 및 실제 결과만 있다. 동시에 사람의 답을 기다렸다면 그 대기가 우선한다. Coordinator가 기록한 자식 목록·시도·정산과 대조한 읽기 전용 `await_tasks` 대기는 종료할 수 있다. 자식이 시작한 별도 효과의 결과는 각각 확인한다.

한 분기만 끝났고 다른 경로가 살아 있으면 기존 Run이 [그래프 합류 규칙](../team-graph.md)을 따른다. `any`는 도착할 수 있는 arm을 쓰고 `all`은 필수 arm의 부재를 그 합류에 전파한다. 사람이 멈춘 필수 작업은 `cancel.confirmed`와 영수증이 확정된 뒤에만 부모에 전달한다. 이 분기 결과 자체는 Run 단위의 복구 원인이 아니다. 그래프에서 확정한 취소·기본 선택·패자·닫힌 Loop는 그대로다. 취소 확인 전에는 정리나 부모 깨우기를 진행하지 않는다. 부분 적용·불확실한 Join과 봉인 소유권은 기존 브로커가 보존한다. 후속 요청은 이미 한 분기를 다시 실행하거나 취소한 자식을 생성하지 않는다.

## 판정과 접수

`assessInterruptedRun({sourceRunId, ownerAttemptNo, expectedSourceSeq})`는 중단 시점의 순번과 현재 대상·소유자 증거를 읽고 `eligible {mode: checkpoint | fresh, stoppedChildren}` 또는 `refused {reason, nextAction}`를 반환한다. 이는 실행 권한을 예약하지 않는다. 재시작 스캔, 일시 장애 처리, 수동 체크포인트 재개, 목표 라운드와 일정이 모두 `claimInterruptedRun({sourceRunId, ownerAttemptNo, expectedSourceSeq, origin, commandId, owner})`를 호출한다. `origin`은 `boot | transient | manual | goal | schedule`이다. 수동 요청은 선택한 체크포인트 ID와 manifest hash도 검증한다. 이미 다른 체크포인트로 접수한 경우 원래 접수를 가리키는 충돌을 돌려준다.

중단 기록 하나는 실제 원래 Run과 소유 시도 번호에 고유하다. `expectedSourceSeq`는 이때 고정한 순번이다. 재시작 횟수와 호출자의 명령 ID는 이 기록의 키가 아니다. `admitContinuation`은 Coordinator 명령 경로에서 소유자·revision·취소·권한·쓰기 증거를 다시 확인한다. 같은 트랜잭션에서 원래 작업의 claim, 새 Run ID와 dispatch 예약, 소유자 교체, 남은 예산, 원래 Run에 연결된 접수 receipt를 확정한다. 작업자는 커밋 뒤에만 출발한다. 전달 직전 다시 쓰기나 취소가 발견되면 예약을 닫고 미전달을 기록한다. 이 경우 후속 Run은 효과를 내지 않고 원래 Run의 최종 결정은 거절이다. 전달 확인 전에는 계속했다고 기록하지 않는다. 접수 순서가 된 시각부터 5분 안에 안전하게 전달할 수 없으면 같은 예약을 확인해 미전달은 `admission_refused`, 전달 미확인은 `delivery_unknown`으로 닫는다. 같은 소스·소유 시도·중단 순번의 부팅과 수동 명령이 경합하면 같은 `claimId`·후속 Run·결정 receipt를 돌려준다. 같은 명령 ID의 바뀐 본문은 `IDEMPOTENCY_CONFLICT`다. 다른 소유 시도·낡은 수정·취소·늦은 모델 응답은 후속 Run에 적용되지 않는다.

한 부팅에서 각 중단된 작업에 후속 Run은 최대 하나다. 다시 부팅하면 미전달이 증명된 같은 예약을 잇는다. 이전 서버의 늦은 전달은 저장한 서버 세대와 소유 시도 검사에서 막힌다. 전달 여부가 불분명하면 새로 보내지 않는다. 후속 Run이 실제로 일을 시작하고 새 복구 경계를 남긴 뒤에야 다음 중단으로 센다. 같은 요청 계보에서 연속 세 번까지 이어가며, 다섯 분 안의 연결된 재개도 최대 세 번이다. 경계 시각을 포함하며 시간이 지나는 것만으로 아직 끝나지 않은 같은 요청의 연속 중단 횟수는 초기화되지 않는다. 세 번째 후속 Run도 끊기면 다음 사람 요청을 기다린다. 같은 claim을 읽는 수동 명령은 횟수를 더하지 않는다.

`checkpoint`는 단일 역할 런타임이 지원하고 고정된 모델·하네스·manifest·문맥·전이 의존 본문과 파일 증거가 모두 검증될 때 쓴다. 원래 권한 방식·출처와 현재의 신뢰·거부 조건을 적용한다. `fresh`는 동결된 실행 지점을 사용할 수 없는 crew·직접 폴더 등에서 원래 요청, 고정 입력, 확인된 결과 참조와 서버가 작성한 `continuation_note` 입력을 사용한다. 메모는 중단된 동작을 다시 하기 전에 실제 결과를 확인하도록 한다. 새 모델 턴에는 미결 호출, 과거 대화 런타임과 이미 소비한 효과를 넣지 않는다. 이전 그래프의 진입부터 실행하면 확정된 외부 효과를 되풀이하게 되는 경우에도 거절한다. 파일 대상이 있으면 별도의 새 `before_run` 복원 지점을 먼저 만든다. 현재 설정으로 권한을 풀고, 원래 허용 범위를 넓히는 선택이나 범위를 비교할 수 없는 조합은 거절한다. 비밀·단발 승인·이전 프로세스 lease를 넘겨주지 않는다.

## 쓰기와 효과의 증거

파일 브로커는 실제 쓰기 대상 단위로 `writeEpoch`를 저장한다. 같은 대상에 쓰는 다른 대화·사람·터미널·에이전트도 이 경계를 공유한다. 중단 전의 마지막 검증된 대상과 부팅 시의 관측을 비교하며, 쓰기를 받기 전에 부팅 경계를 세운다. 파일 변경·되돌리기·HEAD나 index 변경·세대 교체를 포함한 쓰기는 시작하기 전에 경계를 올린다. 원래 내용으로 복원해도 쓴 사실은 남는다. 후속 접수와 첫 실행 직전에 동일한 대상의 writer 예약 안에서 소유자·epoch·내용을 다시 확인한다. 그 사이에 새 쓰기가 있으면 전달을 거절한다.

Worktree는 사본 세대·HEAD·index·작업 트리와 미정리 writer를 확인한다. 직접 모드는 물리 폴더의 동일성, 직접 체크포인트가 포괄하는 파일의 내용, 외부 쓰기의 관측 범위를 확인한다. 부팅 직후부터 실제 접수까지 외부 쓰기를 배제하거나 누락 없이 관측할 수 있는 브로커에서만 진행한다. 이 증거를 제공하지 않는 호스트의 직접 폴더는 `target_unverified`다. 양쪽 모두 중단 당시 기준, 부팅 이후 관측의 연속성, 쓸 수 있는 전체 범위의 증거가 필요하다. 두 번의 같은 tree, 빈 runtime 파일 스냅샷 또는 조용한 터미널만으로는 충분하지 않다. 관측 공백·초과·제외 경로에 쓸 수 있는 작업자·종료를 확인할 수 없는 외부 writer가 있으면 자동 접수를 거절한다. 쓰기 대상이 없는 작업은 실제 파일 접근 권한이 없음을 확인한다.

전달되었을 수 있는 모델 요청, 종료 미확인 프로세스·PTY, 파일·Git·Join·배포 등 외부 효과에 대해 미실행 또는 정산된 실제 결과를 증명해야 한다. `uncertain_write`·`uncertain_terminal`은 그대로 보존한다. 이전 작업자를 정리했다는 것만으로 그 작업자의 쓰기나 외부 효과를 확정하지 않는다. 정산된 읽기와 결과가 검증된 로컬 쓰기는 새 턴이 그 결과를 사용할 수 있다.

## 예약 소유권

중단 저장소의 `run_interruptions` 행이 `(sourceRunId, ownerAttemptNo)`별 중단·claim·유일한 `successorRunId`를 소유한다. 행은 `logicalWorkId`, 원래 서버 세션, 중단 순번·시각·원인, 소유자 참조, 대기·대상 증거 참조, 결정·전달 상태를 보관한다. `run_recovery_holds`는 일반 본문 정리 전에 붙잡은 manifest·문맥·전이 의존 본문과 고정 입력을 비공개로 유지한다. 후속이 필요한 본문을 인수하거나 거절이 확정되면 해제한다. 부팅 중 다시 끊겨도 보존과 인수의 사이에 본문이 사라지지 않는다. `recovery_target_writes`는 물리 대상의 영속 쓰기 경계와 부팅 관측을 소유한다. 작업공간 설정은 `run_recovery_settings`의 단일 행이 값과 revision을 소유한다.

목표는 목표·criteria revision, 라운드·예산·시작/평가/계속 예약과 목표 이벤트를 소유한다. 중단된 라운드는 `owner: {kind: goal, sessionId, goalId, roundNo, interruptedRunId, ownerAttemptNo, expectedGoalRevision}`으로 같은 `claimInterruptedRun`을 호출한다. 목표 쪽 복구 예약은 이 중단 기록을 가리킨다. 목표 소유자는 `current(sourceRunId)`로 실제 현재 라운드를 읽고 `replace(tx, owner, successorRunId, claimId)`로 기대한 라운드·판의 작업 소유자를 교체한다. 두 번째 연산은 공통 접수 트랜잭션을 쓰며, 기대와 다르면 거래 전체를 되돌린다. 라운드 소유자 교체, 예약 소비, `goal.round_resumed`는 공통 접수와 함께 커밋한다. `goal.round_resumed.claimId`는 공통 접수와 같은 값이다. 라운드별 `recoveriesUsed`는 그 라운드에 귀속된 공통 접수 건수다. 세 번의 한도는 라운드 전체에 적용한다. 수동으로 먼저 이어도 같은 라운드·같은 claim이며 새 평가·후속 라운드 예산을 쓰지 않는다. 거절은 목표의 `recovery_unavailable`에 `recovery_limit`, `target_gone`, 또는 `admission_refused`를 연결하고 상세 사유는 원래 중단 기록에서 읽는다.

일정은 이미 시작한 occurrence의 ID·dueAt와 최초 Run 소유권을 유지하고 같은 중단 기록에 후속 Run을 연결한다. 아직 시작하지 않은 occurrence는 일정의 접수 계약을 따른다. 대기열의 보낸 지시나 `steer_queued_entry`를 재생하지 않는다. `delivery_unknown` 항목은 자동 시작에서 제외하고, 중단 이후의 새 요청·지시는 원래 요청보다 우선한다. 사용 한도 재전송은 [자체 예약과 resetAt](usage-limit-resend.md)을 따른다. 이 복구와 대기열·목표·일정 시작도 같은 대화의 시작 관문을 통과한다. 일반 후속 요청이 먼저 접수됐으면 중단된 이전 요청은 끝난다.

## 조회와 다음 행동

인증된 `GET /api/v1/settings/recovery`는 작업공간의 `{autoResumeInterruptedRuns, revision}`을 반환한다. 기본값은 true다. CSRF 보호된 `PUT`은 `{autoResumeInterruptedRuns, expectedRevision}`을 받는다. 자동 접수 직전에도 설정을 확인한다. 설정·소유자·효과 증거를 읽을 수 없으면 보내지 않고, 복구를 거절할 수 있는 즉시 사유를 남겨 비공개 보존을 푼다. 끄면 자동 복구를 중지하며, 별도로 유효하게 보유 중인 체크포인트는 같은 소유권·안전 조건으로 시도할 수 있다. 다시 켜면 그 뒤에 끊기는 작업부터 적용한다.

`run.interrupted`가 중단 경계를 남긴다. `run.recovery_decided`는 원래 Run에 한 번 기록하며 `interruptionId, sourceRunId, ownerAttemptNo, sourceSeq, trigger, status, nextAction`을 싣는다. 계속했으면 `claimId, successorRunId, mode`를, 거절했으면 `reason`을 싣는다. 원래 소유 시도와 순번에 대한 명령 receipt에는 같은 `claimId`가 있다. 후속 `run.started.recoveryOf`는 `{interruptionId, claimId, sourceRunId, mode}`다. 인증된 `GET /api/v1/runs/:id/recovery`는 같은 연결과 `pending | continued | refused`를 반환한다. 응답 본문은 `{recovery}`이며 중단이 없는 Run은 `{recovery:null}`이다. 중단된 작업의 실제 기록을 열 수 있고 거절로 새 받은 편지함 항목을 만들지 않는다. 공개 이벤트와 내보내기에는 원문 메모, 요청·명령·경로·지문을 넣지 않는다. 내보낼 때 연결된 참조는 일관되게 치환한다.

| reason | nextAction | 사람이 할 수 있는 일 |
|---|---|---|
| `disabled` | `review_settings` | 설정을 확인하거나 유효한 체크포인트를 직접 고른다. |
| `waiting_for_person` | `open_wait` | 기존 승인·답변·비밀·중단점을 연다. |
| `conversation_settled` / `conversation_archived` | `open_conversation` | 필요하면 대화를 다시 열고 요청한다. |
| `stop_requested` / `recovery_limit` / `unsupported_interruption` | `new_request` | 기록을 확인하고 새 요청을 보낸다. |
| `superseded` | `open_current_work` | 더 최근 요청·지시를 본다. |
| `effect_unconfirmed` / `delivery_unknown` | `verify_effect` | 기존 쓰기·터미널·전달 기록과 실제 결과를 확인한다. |
| `effect_would_repeat` | `new_request` | 이미 일어난 동작을 뺀 요청을 보낸다. |
| `target_written` / `target_unverified` | `inspect_changes` | 실제 파일과 복원 지점을 비교한다. |
| `target_gone` | `select_target` | 폴더·사본을 다시 연결한다. |
| `permission_changed` / `admission_refused` | `review_admission` | 현재 권한·신뢰·모델·예산·접수 상태를 확인한다. |
| `retry_owned` | `open_current_work` | 사용 한도 재전송이나 대기열의 기존 요청을 본다. |

계속한 경우의 `nextAction`은 `open_successor`다. 설정이 꺼진 경우에는 자동 claim을 소비하지 않으며, 이후 수동 접수는 별도의 명령 receipt로 같은 중단에 연결한다. 같은 중단의 자동 결정 이벤트는 추가하지 않는다. 이때 조회값은 자동 판정과 뒤이은 수동 receipt를 구별한다. 재시작 시 기존 연결·인증·시작 링크가 만료된다. 데스크톱에서는 작업공간을 다시 열고 웹에서는 현재 서버의 새 시작 링크로 인증한 후 이 기록을 읽는다. 서버가 응답으로 시작 토큰을 제공하거나 열린 탭을 바꾸지 않는다.
