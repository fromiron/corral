# 기능 명세: 예약 실행

- 상태: accepted
- 비목표: 웹훅 실행.

## 사용자 관측 동작

사람은 로컬 호스트에서 요청의 제목·본문·모델, 프로젝트와 대화 대상, 반복 시간을 정한다. 예약은 켜진 채로 만들어진다. 목록에서 다음 시각을 보고 예약을 일시정지하거나 다시 켜고, 설정을 고치거나 지운다. 지금 실행은 일시정지한 예약에서도 회차 하나를 만든다. 이미 시작한 Run은 그 뒤의 편집·일시정지·삭제에 영향받지 않는다.

기본 대상은 매번 새 대화와 새 작업 사본이다. 새 대화를 원본 폴더에서 시작하거나, 정해 둔 대화의 현재 폴더와 대화 기록을 이어 쓸 수도 있다. 새 대화는 Run이 시작될 때 공개된다. 다른 대화의 허용을 물려받지 않는다. 새 대화의 첫 모델은 예약에서 고른 모델이다. 고정 대화는 회차가 시작될 때 그 대화에서 선택한 모델과 추론 설정을 쓰고, 선택한 모델이 없으면 예약의 선택을 쓴다. 고정된 대화에서는 그 대화에 남아 있는 유효한 허용만 쓸 수 있다. 이전 회차의 Run이나 고정 대화의 다른 Run이 진행 중이면 이번 회차를 건너뛴다. 승인 또는 질문을 기다리는 Run도 진행 중이다. 예약은 진행 중인 턴에 끼어들거나 대기 메시지를 만들지 않는다.

회차는 시작 시점의 [권한 방식](../execution-and-safety.md)과 [실행 내용 검토](repo-config.md)를 따른다. 폴더·실행 내용의 신뢰나 필요한 대상이 없어서 시작할 수 없으면 회차 기록에서 이유와 복구 동작을 읽는다. 이미 시작한 Run의 승인·질문·비밀 값 요청은 일반 Run과 같이 기다린다. 시작한 회차만 대화에 요청과 Run 링크를 더한다. 끝난 Run의 읽지 않음 표시는 보통 대화와 같다. 건너뛰거나 막힌 회차는 예약 기록에서만 보인다. 회차의 완료나 건너뜀이 받은편지함 항목을 만들지 않는다.

## 계약

- `ScheduleDraft`는 `{title,projectId,destination?,timezone,rule,request}`이다. 대상은 `{kind:'new',target:'worktree'|'direct'}` 또는 `{kind:'existing',sessionId}`다. 생략하면 새 작업 사본이다. 요청은 `{brief,choice,mode,taskScope?,verificationScope?,references?}`다. 권한 방식과 허용·신뢰 결정은 저장할 수 없다.
- `rule`은 `{kind:'once',at}`, `{kind:'interval',everyMs}`(최소 60,000), `{kind:'daily',time}`, `{kind:'weekly',time,weekdays}`다. 고정 시각은 IANA 시간대의 HH:MM, 일요일은 0이다. 존재하지 않는 현지 시각은 건너뛰고 반복되는 시각은 첫 번째만 쓴다. 일시정지하면 다음 시각은 null이고 재개하면 현재 시각 이후부터 계산한다.
- 서버가 늦게 깨어나면 고정 시각은 가장 최근 예약 시각부터 10분 이내에 한 번 실행한다. 오래된 구간은 첫 시각 `dueAt`과 마지막 시각 `missedThrough`를 담은 `missed_window` 한 건으로 남긴다. 일회성이나 간격 예약은 미처리 회차를 한 번만 실행한다. 다음 간격은 실제 발화 시각부터 센다.
- `GET /api/v1/schedules`는 `{schedules}`, `POST /api/v1/schedules`는 초안을 받아 새 예약을 반환한다. `PUT /api/v1/schedules/:id`는 `{expectedRevision,draft}`, `POST .../:id/pause`와 `POST .../:id/resume`은 `{expectedRevision}`을 받아 갱신한 예약을 반환한다. `DELETE .../:id`는 같은 판 확인 뒤 204다. 삭제한 예약의 회차 기록과 이미 시작한 Run은 보존한다.
- `POST /api/v1/schedules/:id/run`은 `{expectedRevision,commandId}`로 회차 하나를 반환한다. 같은 명령과 본문은 편집·삭제·재시작 뒤에도 원래 회차를 돌려준다. 같은 ID로 다른 본문은 `IDEMPOTENCY_CONFLICT`다. 낡은 판은 `REVISION_CONFLICT`, 없는 대상은 `TARGET_NOT_FOUND`, 잘못된 입력은 `SCHEMA_INVALID`다.
- `GET /api/v1/schedules/:id/occurrences`는 최신 회차부터 `{occurrences,nextCursor}`를 반환한다. `limit`은 1–100(기본 100), `before`는 다음 페이지를 읽을 때 앞 페이지가 준 회차 ID다. 회차에는 예약·판·회차·시작 명령 ID, 수동/자동, 예정 시각 `dueAt`, 발화 시각 `firedAt`, `missedThrough`, `outcome`, `reason`, `errorCode`, `runId`, `sessionId`, `permissionMode`, `permissionModeSource`, 실제 폴더 종류 `target`이 있다. 준비 중에는 결과가 null이다. 시작한 Run의 권한과 출처는 고정된 스냅샷과 일치한다. 시작하지 않았으면 확인할 수 있는 당시 설정만 남기고 실행한 대상·링크·확인할 수 없는 값은 null이다.
- 예약에서 시작된 Run의 `run.started.payload.scheduledOccurrence`와 Run projection의 `scheduledOccurrence`는 `{occurrenceId,dueAt}`이다. 호스트의 중단 후에도 최초 Run에서 회차와 원래 예정 시각을 읽는다. 예약 서비스는 이미 시작한 Run을 재개할 회차를 따로 만들지 않는다.
- `started`는 Coordinator가 Run을 수락했다는 뜻이다. `skipped`의 `missed_window`, `previous_running`, `conversation_busy`는 다음 기회를 기다리거나 기존 Run을 여는 경우다. `schedule_paused`, `schedule_edited`, `schedule_deleted`는 변경된 예약을 다시 읽는다. `blocked`의 `project_missing`, `session_missing`, `session_unavailable`, `folder_unavailable`은 대상을 다시 고르고, `folder_untrusted`와 `content_review_required`는 폴더 또는 실행 내용을 검토한다. `setup_failed`, `model_unavailable`, `admission_refused`는 준비 기록·모델 설정·거절 코드를 확인한다. `failed_to_start`의 `host_interrupted`, `start_failed`는 기록을 확인한 뒤 새 명령으로 지금 실행한다.
- 시각과 판을 함께 확인해 회차를 한 번만 확보한다. 준비가 끝나고 Run을 수락할 때까지 예약 판·대상·점유·신뢰를 다시 확인한다. 호스트가 멈춘 경우 원래 시작 명령에 확정된 Run이 있으면 그 Run과 원래 요청을 연결한다. 시작을 확인할 수 없는 회차는 다시 발사하지 않는다. Run 수락 뒤 회차 기록을 저장할 수 없으면 `STORAGE_UNAVAILABLE`(503)이다. 저장소가 복구되면 같은 명령이나 호스트 재시작으로 수락된 Run과 원래 대화 항목을 한 번만 연결한다.

## 수용 시나리오

- 두 서버가 같은 예약 시각을 동시에 보면 회차와 Run은 하나다. 수동 명령의 응답을 잃어도 같은 ID로 두 번째 Run이 생기지 않는다.
- 준비 중 일시정지·편집·삭제가 먼저 확정되면 이전 판은 시작하지 않는다. Run 수락이 먼저면 링크와 원래 요청이 남는다.
- 서버가 여러 날 꺼져 있었으면 오래된 시각을 한 구간으로 기록하고 유예 시간 안의 최근 시각만 실행한다.
- 대화에 다른 Run이 있거나 프로젝트가 없어지거나 신뢰가 취소되면 원래 대화·대기열에 메시지가 생기지 않는다. 새 대화를 선택한 예약도 건너뜀·시작 거절로 대화를 만들지 않는다.
- 권한 기본값을 바꾸고 다음 회차가 시작되면 새 Run의 권한 출처를 기록한다. 더 엄격한 권한 방식에서 실제 도구 승인이 필요하면 그 Run이 기다리고 다음 회차가 겹침을 기록한다.

## 보안·성능·접근성

기존 로컬 인증·Origin·CSRF 검사를 사용한다. 폴더와 실행 내용의 신뢰는 자동으로 승인되지 않는다. 회차 사유는 제한된 코드이며 요청 본문, 명령 인자, 로컬 경로, 비밀 값을 싣지 않는다. 타이머는 다음 예약 시각에 깨어나고 시계와 ID는 주입한다.
