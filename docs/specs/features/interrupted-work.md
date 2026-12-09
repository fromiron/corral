# 중단된 작업 이어가기

서버가 다시 시작되거나 진행 중인 공급자 스트림·어댑터 작업자·호스트 슬롯이 끊기면, 이전 작업자의 종료를 확인한 뒤 같은 대화에서 작업을 한 번 잇는다. 작업공간 설정 `autoResumeInterruptedRuns`의 기본값은 true다. 사람이 보낸 요청과 이전 Run의 기록은 남는다. 새 Run은 서버가 시작하며 선택한 탭은 그대로다.

## 계속할 때

실제로 시작한 가장 최근 작업이 대상이다. 부팅 시 작업자와 자식 대기가 모두 끝나 서버의 뒷정리만 남은 실행은 중단된 턴으로 세지 않는다. 지원하는 runtime 체크포인트가 있으면 부팅 중 본문 정리를 미뤄 문맥을 넘기고 원래 권한 방식과 출처를 쓴다. 그 밖에는 원래 입력과 현재 권한 설정으로 새 Run을 시작한다. 파일을 다루는 새 Run은 자기 `before_run` 지점을 갖는다. 두 경로 모두 다음 안내를 에이전트에게 준다.

> Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.

끊길 때 실행 중이던 명령이나 그 뒤의 파일 편집이 있어도 이어간다. 호스트가 이전 도구 호출을 다시 보내지 않는다. 자식만 기다리던 부모에게는 멈춘 자식 작업을 `background_stopped`로 한 번 알린다. 사람의 답도 기다리고 있었다면 사람이 기다리는 원래 항목을 우선한다. 살아 있는 Run의 분기와 합류는 [그래프 규칙](../team-graph.md)을 따른다.

이전 작업자의 종료를 확인한 뒤, 원래 Run이 같은 대화·같은 Worktree 세대에서 잡고 있는 미확인 writer 예약은 후속 Run의 접수와 같은 거래에서 그 후속 Run에 넘긴다. 원래 명령 receipt의 미확인 결과는 그대로 읽힌다. 그 예약의 새 소유자는 후속 실행이고, 원래 실행의 결정에서 연결된다. 다른 실행·작업·사람 터미널이 잡은 예약에는 기존 파일 접수 규칙을 적용한다. 같은 중단의 수동 재개와 자동 이어가기는 같은 후속 Run과 영수증을 반환한다. `POST /api/v1/runs/:id/resume-runtime`은 `commandId, expectedSourceSeq`로 그 중단을 잇는다. 특정 체크포인트를 고르면 `checkpointId, manifestHash`를 함께 보낸다. 이어가기 결정을 기다리는 동안 체크포인트 목록의 `ready`도 같은 접수 조건을 따른다.

원래 Run마다 후속 Run은 하나다. 같은 부팅 작업을 다시 전달하거나 접수 도중 서버를 다시 시작해도 같은 원래 Run의 결정을 읽는다. 이어진 계보에서 이번 중단 시각까지 최근 5분 안에 세 번 이어갔으면 다음 요청을 기다린다. 창의 시작 시각을 포함한다. [모델 호출의 두 번 재시도](../llm-runtime.md)는 기존 논리 호출 안에서 처리한다.

파일 쓰기 응답이 유실된 뒤 작업자가 종료되면 원래 Run은 중단으로 기록된다. 자동 이어가기가 꺼져 있으면 확인되지 않은 writer 예약은 기존 확인 절차로 풀 수 있다.

## 기록과 설정

원래 Run에는 `run.recovery_decided`, 후속 Run의 `run.started`에는 `recoveryOf: {sourceRunId, mode}`가 남는다. `mode`는 `checkpoint | fresh`다. 결정에는 `sourceRunId, trigger, status`가 있고, `continued`에는 `successorRunId, mode`, `refused`에는 `reason`이 있다. `trigger`는 `server_restart | provider_stream_cut | adapter_worker_lost | host_slot_lost`다. 인증된 `GET /api/v1/runs/:id/recovery`는 `{recovery}`를 반환한다. 값은 중단 기록이 없으면 null, 접수 전이면 원래 Run·원인과 `status: pending`, 결정 후에는 결정 이벤트와 같은 내용이다.

`GET /api/v1/settings/recovery`는 `{autoResumeInterruptedRuns, revision}`을 반환하고 CSRF 보호된 `PUT`은 `{autoResumeInterruptedRuns, expectedRevision}`을 받는다. 켠 뒤에 끊긴 작업부터 이어간다. 재시작하면 이전 인증은 만료된다. 데스크톱은 작업공간을 다시 열고 웹은 새 서버의 시작 링크로 인증해 기록을 읽는다.

| reason | 다음 행동 |
|---|---|
| `disabled` | 필요하면 작업공간에서 자동 이어가기를 켠다. |
| `waiting_for_person` | 원래 승인·답변·비밀·중단점 또는 일시정지 기록을 연다. |
| `stop_requested` | 사람이나 부모가 멈춘 작업을 확인하고 필요하면 새 요청을 보낸다. |
| `conversation_settled` / `conversation_archived` | 필요하면 대화를 다시 연다. |
| `superseded` | 이후에 보낸 요청을 본다. |
| `retry_owned` | 사용 한도 재전송 등 이미 맡은 재시도를 확인한다. 시작 전 대기 항목과 일정은 각자의 접수 경로에 남는다. |
| `recovery_limit` / `unsupported_interruption` | 중단 기록을 보고 새 요청을 보낸다. |
| `target_gone` | 없어진 폴더나 사본을 다시 연결한다. |
| `admission_refused` | 현재 모델·작업자·대상 등 일반 실행 접수 조건을 확인한다. |

이어가기 결정은 받은 편지함에 새 조치를 만들지 않는다. 기존 확인 대상과 과거 사용량은 각자의 기록에 남는다.
