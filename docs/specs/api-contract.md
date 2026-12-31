# HTTP, 이벤트와 외부 클라이언트

실제 경로와 인증은 [서버 등록](../../apps/server/src/app.ts), 입력과 결과 형식은 [계약 타입](../../packages/contracts/src/)과 [생성한 스키마](../../packages/contracts/generated/)가 정한다. 클라이언트 메서드나 데모 대역만으로 서버 지원을 판단하지 않는다. 계약을 변경하면 `pnpm contracts:check`로 생성 결과와 대조한다.

## 접속과 명령 재시도

아래 상대 경로는 `/api/v1` 기준이다. 로컬 서버도 Host와 Origin을 확인한다. 연결 상태 조회와 세션 발급을 제외한 API는 유효한 세션을 요구한다. 변경 요청은 세션에 맞는 `X-Corral-CSRF`를 보낸다. URL의 쿼리에 토큰이나 비밀을 넣지 않는다. 인증 실패와 로컬 요청 빈도 제한을 모델의 사용량 한도로 처리하지 않는다.

- [요청 준비](../../packages/contracts/src/commands.ts)는 선택한 실행에 필요한 자원만 확인한다. `POST /runs/prepare`의 통과는 자원 예약, 실행 또는 승인으로 이어지지 않는다. `POST /runs`에서 접수할 때 대상을 다시 확인한다.
- 같은 명령 ID에는 정규화한 동일 입력을 쓴다. 실행 시작과 회의 메시지 전송에서 이미 접수한 명령 ID를 같은 범위에서 다른 입력으로 재사용하면 `409 IDEMPOTENCY_CONFLICT`다. 승인·취소·작업 시작에 대한 브라우저 시간 초과는 서버 실패의 증거가 아니다.
- 시작은 `GET /start-commands/:commandId`, Run 제어는 `GET /runs/:runId/commands/:commandId`에서 먼저 확인한다. 미확정 상태에서 새 ID를 발급해 같은 효과를 반복하지 않는다. 작업 공간마다 복구 기록을 분리하고, 다른 탭의 수정으로 기준 판이 달라졌으면 다시 읽는다.
- 요청 전체의 [중지와 결과 채택](execution-and-safety.md)은 해당 요청에, 실행 중 지시는 현재 시도에 적용한다. `POST /work-requests/:requestId/commands`와 `POST /runs/:runId/commands`의 대상은 서로 대체할 수 없다. HTTP 접수만으로 적용·전달·종료를 표시하지 않는다.

## 혼동하기 쉬운 경계

| 요청 | 외부 계약 |
|---|---|
| `GET /model-profiles`, `GET /model-catalog` | 프로필은 저장 순서를 유지하고 연결 모델은 공급자별로 [최근 모델부터](llm-runtime.md#연결과-선택) 반환한다. 프로필과 판정 후보의 선택적 `releaseDate`는 정렬용 연월 또는 날짜다. |
| `GET /model-config` | 설정의 `revision`, 끈 모델 쌍인 `disabledModels`와 판정 키를 지원하는 `decisionProviders`를 포함한다. 각 항목은 공급자와 표시 이름, 판정 모델 목록 `models`(ID와 표시 이름), 전용 키 등록 여부(`dedicated`), 일반 API 키 연결 여부(`shared`), 저장 키 이동 지원 여부(`canMove`)만 노출한다. |
| `PUT /model-availability` | `revision`, `provider`, 비어 있지 않은 모델 ID 배열 `models`, `enabled`를 보낸다. 모르는 모델이 있거나 설정 버전이 바뀌면 전체 변경을 거절한다. 성공하면 새 `revision`과 `disabledModels`를 반환한다. 끈 모델의 프로필은 `disabled: true`, `available: false`로 남는다. |
| `PUT`, `DELETE /model-auth/:providerId/decision-key` | `decisionProviders`에 있는 공급자별 [판정 전용 키](llm-runtime.md#연결과-선택)를 등록·교체하거나 해제한다. PUT에 `{ key }` 또는 `{ move: true }`를 보낸다. Cloudflare Workers AI는 키와 함께 32자리 16진수 `accountId`를 보낼 수 있다. 지원하지 않는 공급자는 404, 잘못된 입력은 400, 이동할 저장 키가 없거나 전용 키가 이미 있는 경우의 이동은 409다. 응답에 키나 계정 ID를 싣지 않는다. |
| `PATCH /external-agents/:agentId` | `modelAvailability: { modelId, enabled }`로 등록된 [ACP 에이전트](llm-runtime.md#acp-외부-에이전트)의 명시적 모델 선택을 제어한다. 에이전트의 `disabledModels`는 끈 모델 ID 목록이다. |
| [`GET /meeting-judges`](../../apps/server/src/meeting-routes.ts) | 연결된 채팅 모델과 전용 판정 모델을 [판정 방식](../../packages/contracts/src/meeting.ts)별로 반환한다. 로컬 방식은 연결이 필요 없다. |
| `GET`, `PUT /settings/meeting-judge` | 새 회의 기본값을 읽거나 저장한다. 저장할 때 `choice`와 작업공간 설정의 `expectedRevision`을 보낸다. `null`은 로컬 방식이다. |
| `PATCH /sessions/:sessionId` | `expectedRevision`과 함께 `advisor: { modelProfile, reasoning? }`을 보내 [어드바이저의 모델과 추론](llm-runtime.md#추론과-호환성)을 저장한다. `null`은 끄기이며 생략하면 기존 설정을 유지한다. |
| `PUT /sessions/:sessionId/meeting/judge` | `judge`와 해당 세션의 `expectedRevision`을 보낸다. `null`로 로컬 방식으로 돌아간다. 새 회의 기본값은 바뀌지 않는다. |
| [`POST /sessions/:sessionId/prompt-suggestion`](../../apps/server/src/prompt-suggestion.ts) | 본문에는 `kind`(`run` 또는 `round`)와 해당 실행 또는 회차의 `id`만 보낸다. 프롬프트·초안·모델 지정 등 다른 필드는 400으로 거절한다. [제안 조건](llm-runtime.md#다음-메시지-제안)을 충족하면 `{ text: string }`, 대상이 없거나 제안할 수 없으면 `{ text: null }`을 반환한다. 응답은 `private, no-store`이며 실행이나 대화 항목을 만들지 않는다. |
| `POST /runs/branch/preview` | [MessageBranchPoint](../../packages/contracts/src/session-continuity.ts)로 원래 요청 시작점이나 결과 버전 하나를 고른다. 사본을 만들거나 실행하지 않는다. |
| `POST /runs/branch` | 검토한 지점에 명령 ID와 미리보기의 `expectedHash`를 함께 보낸다. 기준이 바뀌면 새로 확인한다. |
| `POST /sessions/:sessionId/compare-launch` | [CompareLaunchRequest](../../packages/contracts/src/commands.ts)의 `choices`에 두 개 이상의 모델 선택을 순서대로 보낸다. 일부 후보만 시작했다면 같은 명령 ID와 입력으로 [재시도](../../apps/server/src/compare-launch.ts)한다. 서버는 시작 영수증이 있는 후보의 기존 결과를 돌려주고, 누락된 대화 항목은 같은 실행 ID로 다시 기록한다. 이미 접수한 명령 ID로 입력을 바꾸면 `409 REVISION_CONFLICT`다. |
| `GET /sessions/:sessionId/shared-config` | 실행 대상의 공유 설정을 조회한다. 검토한 [해시](../../packages/contracts/src/repo-config.ts)로 `POST /sessions/:sessionId/shared-config/trust`를 호출한다. `POST /sessions/:sessionId/shared-config/revoke`는 현재 범위의 신뢰를 거둔다. |
| `GET /projects/:projectId/workspace` | 연결된 폴더의 `bindingId`와 함께 프로젝트 도구의 최신 설정 버전을 `checksRevision`으로 돌려준다. 저장한 설정이 없으면 0이다. |
| `GET /projects/:projectId/workspace/check-candidates` | 세션 없이 [연결된 원본의 검사 후보](workbench.md#저장소가-제공하는-실행-내용)를 읽는다. 응답은 `bindingId`, `checksRevision`, `packageManager`, `candidates`다. 원본이 연결되지 않았으면 404다. 파일을 읽지 못하거나 패키지 관리자를 확인할 수 없으면 `packageManager`는 `null`이고 `candidates`는 빈 배열이다. `reason`은 각각 `manifest_unavailable`, `manager_ambiguous`다. |
| `PATCH /projects/:projectId/workspace` | `verifyCommands`로 [로컬 검사](../../packages/contracts/src/project-tools.ts) 목록 전체를 교체할 때는 빈 목록이라도 `expectedBindingId`와 `expectedChecksRevision`을 함께 보낸다. 누락하면 400, 폴더 연결이나 등록 설정 버전이 달라지면 어떤 설정도 쓰기 전에 `409 REVISION_CONFLICT`로 거절한다. 목록을 생략하면 기존 검사를 유지한다. 준비 명령의 `setupRevision`과 검토한 내용의 `expectedHash`는 별도로 검사한다. |
| `GET /sessions?view=sidebar` | `readState.latestRunId`의 종료 시점 파일에 대해 [작업 현황](../../apps/server/src/workspace-status.ts)에서 검사 실패를 확인한 행에만 `checksFailed: true`를 포함한다. 현재 파일을 캡처하거나 응답 대기 항목을 만들지 않는다. |
| `GET /notifications/run-completions` | [완료 알림](../../packages/contracts/src/conversation-signals.ts)의 `destination: "brief"`는 해당 `sessionId`와 `runId`로 종료된 실행의 근거를 연다. `runId`가 없는 협업 실패에는 목적지를 붙이지 않는다. 목적지가 없는 기존 알림은 대화를 연다. |
| `GET /sessions/:sessionId/proof-brief` | `readOnly=true`로 [브리프](features/proof-brief.md)를 조회하면 공개 기록, 읽은 지점과 저장소를 바꾸지 않고 모델을 호출하지 않는다. 이때만 `includeDetails=true`로 로컬 비교에 쓰는 파일, 발췌와 출처를 함께 받을 수 있다. 일반 사본의 통합 비교에는 `details.presentation.recentEdits`로 최근 수정의 실행 ID와 대화 내 실행 번호를 함께 보낼 수 있다. 화면 관련 변경에는 `details.captureCandidateAvailable`로 새 캡처 후보 유무를 알린다. 필드가 없으면 후보 유무를 판단하지 않는다. 현재 작업 사본과 최신 실행의 보존된 비교가 일치하면 로컬 응답에 `details.target`을 포함한다. 고정한 과거 실행, PR 비교, 공개 기록과 내보내기에는 이 필드를 넣지 않는다. 두 옵션과 `runId`를 함께 보내면 그 실행에 고정한 비교를 읽는다. 보존된 비교를 찾지 못하면 404를 반환한다. `readOnly`를 생략하면 실행에 연결한 공개 브리프가 직전 기록과 다를 때 저장한다. |
| `GET /sessions/:sessionId/proof-brief/capture-options` | 비교할 두 tree, 사본 세대, `fingerprint`, 저장 가능 여부와 [실행 후보](features/proof-brief.md#시각-비교와-로그인-상태)를 최대 32개 반환한다. 답변에서 연 승인 카드가 `runId`를 지정하면 해당 실행의 시작과 종료 tree를 사용한다. 서비스를 시작하거나 의존성을 설치하지 않는다. |
| `POST /sessions/:sessionId/proof-brief/capture-once` | [요청](../../packages/contracts/src/proof-brief.ts)에 `operationId`, `fingerprint`, `candidateId`, 경로(`route`), 화면 크기(`viewports`), 테마(`themes`), 준비 조건(`readiness`)을 보낸다. 컴포넌트(`component`)와 저장할 이름(`saveAs`)은 선택 사항이다. 승인 카드의 **이번만 비교**에 `runId`를 지정하면 서버가 프로젝트의 최신 제안, 대화, 후보와 현재 사본의 종료 tree를 대조한다. 이때 `saveAs`는 허용하지 않는다. 서버가 후보와 비교를 다시 확인하고 바뀌었으면 409를 반환한다. 명령 문자열과 로그인 프로필은 받지 않는다. |
| `POST /sessions/:sessionId/proof-brief/capture` | 등록된 `scenarioId`를 실행한다. [로그인 상태](features/proof-brief.md#로그인한-로컬-앱-비교)를 쓰려면 이 경로에서 명시적으로 선택한다. |
| `GET /sessions/:sessionId/runs/:runId/result-bundle` | `scope=run`은 지정한 실행의 기록만 읽고 현재 작업 사본을 캡처하지 않는다. 이때 `sessionReview`는 `null`이다. [관측한 명령](features/proof-brief.md#실행-중-관측한-명령)은 로컬 Studio에서 사용자가 선택한 실행을 조회할 때만 제공한다. |
| `POST /sessions/:sessionId/comments` | 저장 시점에 공개된 대화에만 검토 의견을 추가한다. 삭제됐거나 아직 공개되지 않은 대화에는 `404 TARGET_NOT_FOUND`를 반환한다. |
| `POST /sessions/:sessionId/entries`, `PATCH /sessions/:sessionId/entries/:entryId` | 실행 연결은 생략할 수 있다. 지정한 실행이 그 대화에 없거나 실행 단위가 해당 실행에 없으면 `404 TARGET_NOT_FOUND`로 거절한다. 대기 요청은 자동 시작 후에도 같은 명령 ID와 원래 입력으로 재시도하면 기존 항목을 반환한다. |
| `POST /sessions/:sessionId/feedback` | 검토 의견의 전송 결과를 기록한다. 실행 중 지시나 다음 실행에 쓴 `commandId`를 함께 보내면 같은 요청을 재시도할 때 최초의 `201 { batchId }`를 돌려준다. 의견 ID의 순서와 중복은 무시한다. 새 배치에서 대화나 의견을 찾을 수 없거나, 지정한 실행이 그 대화에 속하지 않거나 실행 단위가 해당 실행에 속하지 않으면 `404 TARGET_NOT_FOUND`로 거절하고 명령 ID를 사용하지 않는다. 같은 작업 공간에서 같은 명령 ID로 세션, 의견 ID 집합, `intent`, `runId`, `executionId`, `text`, `sent`, `detail` 중 하나라도 바꾸면 `409 IDEMPOTENCY_CONFLICT`다. `commandId`를 생략하면 호출마다 새 배치를 만든다. |
| `GET /runs/:runId/evidence` | 명령의 `changedFiles`는 확인한 변경 파일 수다. 변경이 없으면 0이고 실행 후 기록이 없거나 저장소나 비교 결과를 확인하지 못하면 `null`이다. |
| `GET /sessions/:sessionId/snapshot-verifications` | [직접 모드 검사](../../packages/contracts/src/verification.ts)의 `{ target, records }`를 반환한다. 직접 모드로 확인한 경우에만 `target`에 `bindingId`, `identity`, `checksRevision`이 있고 그 밖에는 `null`이다. 폴더를 캡처하지 않는다. 최근 50건을 최신순으로 돌려주며 각 기록에 당시 명령, `tree`, `capturedAt`, `report`, `output`과 해당 명령의 등록 변경 여부 `configChanged`를 담는다. |
| `POST /sessions/:sessionId/snapshot-verifications` | `operationId`, `commandId`와 조회한 대상의 `expectedBindingId`, `expectedIdentity`, `expectedChecksRevision`을 보낸다. 접수하면 `202 { verificationId }`다. 응답을 잃으면 같은 세션에서 같은 본문을 재전송한다. 이미 접수한 작업은 기존 ID를 돌려주고 입력을 바꾸면 `409 IDEMPOTENCY_CONFLICT`다. 새 요청에서 대상이나 등록 설정 버전이 바뀌면 `409 REVISION_CONFLICT`다. [캡처 조건](workbench.md#직접-모드의-스냅숏-검사)을 충족해야 한다. |
| `POST /sessions/:sessionId/verifications/:verificationId/cancel` | 같은 세션에 속한 수동 검사와 직접 모드 스냅숏 검사를 취소한다. 204는 취소 요청을 받았다는 뜻이다. 종료와 정리 여부는 해당 검사 보고서에서 확인한다. |
| `GET /sessions/:sessionId/verifications/:verificationId/preparation-output` | 인증한 로컬 요청에만 `Cache-Control: private, no-store`로 응답한다. 세션과 검사 ID가 함께 일치하지 않으면 404다. 일치하면 보관 중인 `{ available: true, text, truncated }` 또는 `{ available: false }`를 반환한다. |
| `POST /sessions/:sessionId/verifications` | 의존성 준비를 거절할 때는 `CAPABILITY_DENIED`와 [사유](../../packages/contracts/src/verification.ts)를 돌려준다. 지원하지 않거나 Git이 추적하지 않는 입력은 `preparation_inputs_unsupported`, 격리 설정과 충돌하면 `preparation_isolation_unsupported`, 필요한 pnpm을 확인하지 못하면 `runtime_unavailable`이다. 등록한 명령의 실행 파일을 찾지 못하면 `404 CHECK_COMMAND_NOT_FOUND`와 명령 이름을 돌려준다. 실행 경로와 인자는 오류에 넣지 않는다. [자동 검사 기록](harness-contract.md#등록-검사와-회귀-근거)은 결과 묶음에서 읽는다. |
| `GET /sessions/:id/permission-grants` | 실제 대화의 허용만 조회한다. [개별 철회](../../apps/server/src/permission-settings.ts)는 `DELETE /sessions/:id/permission-grants/:originRunId/:approvalId`이며 반복해도 204다. |
| `POST /runs/:runId/secret-responses` | 전용 요청의 슬롯과 일치해야 한다. 최초 영수증은 값 접수, 이후 실행 기록은 실제 주입을 증명한다. |
| `POST /documents/import` | 텍스트 문서의 제목이나 본문에 짝이 맞지 않는 UTF-16 서로게이트가 있으면 문서 ID를 만들기 전에 `400 SCHEMA_INVALID`로 거절한다. |
| `GET /documents/:documentId/source` | 등록된 웹 자료의 원문과 출처를 인증된 JSON으로 제공한다. HTML을 실행하지 않는다. 동일 주소에서 다시 수집해도 과거 자료를 덮지 않는다. |

[준비 진단](../../apps/server/src/files/check-output.ts)은 설치 출력에서 비밀과 사본·원본·도구·전용 경로를 가리고 검사 출력과 같은 크기 제한을 적용한다. 서버 메모리에 최근 사용한 64건만 남긴다. 세션 삭제 시 해당 세션의 진단을, 서버 종료 시 전부 지운다. DB·검사 보고서·도구 결과·실행 근거·이벤트·첨부·수정 요청·PR·내보내기에 포함하지 않는다.

[배포 결과](../../apps/server/src/files/deployment-tasks.ts)는 명령이 0으로 끝난 것만으로 확정하지 않는다. 종료 정리와 온전한 결과를 확인하고 작업 ID, 환경, 소스 tree와 커밋, 기존에 확인한 배포 ID를 실제 조회값과 대조한다. 출력이 잘렸거나 다른 작업을 가리키면 미확정으로 둔다. 원래 작업을 조회한 뒤에만 다음 조치를 결정한다.

## 기록과 재연결

[이벤트 정의](../../packages/contracts/src/events.ts)와 [전체 이벤트 스키마](../../packages/contracts/generated/run-event.schema.json)를 함께 사용한다. 생성한 결과 버전과 부모 버전, 승인 대상 버전과 완료 기준 버전을 구분한다. 요청 분기의 출처는 `branchedFrom`에 남는다. 늦은 관측은 `observation.late`의 원래 이벤트 종류, 참조와 무시한 이유를 보존한다. 승인이나 취소의 효과를 뒤집지 않는다.

1. `GET /runs/:runId/events`에서 비어 있지 않은 `Last-Event-ID`가 `after`보다 우선한다. 커서는 0부터 현재 확정 순번까지다. 잘못된 커서를 다른 기준으로 조용히 다시 해석하지 않는다.
2. 중복은 버리고 틈이 생기면 스냅샷과 저장 이벤트로 복구한다. 과거 이벤트로 새 스냅샷을 덮지 않는다. 해석할 수 없는 이벤트는 무한 재시도하지 않는다. 연결 해제로 Run을 취소하거나 열려 있는 승인에 답하지 않는다.
3. [부분 출력](../../packages/core/src/partial-output.ts)은 호출별 접두부와 다음 청크 번호로 잇는다. 호출마다 최대 1,048,576 UTF-16 단위와 16,384청크를 보존한다. 비밀 입력·비공개 추론·압축 요청은 제외한다. 호출별 위치를 영속 이벤트 커서에 쓰지 않는다.
4. [느린 수신자](../../apps/server/src/sse.ts)는 일반 대기 데이터가 1MiB를 넘기 전에 기록을 내보내고 재접속시킨다. 단일 대형 이벤트는 나누어 전송해도 완전한 프레임을 조립해야 순번이 전진한다. 요청 본문 한도를 수신 이벤트 크기의 상한으로 쓰지 않는다.

[사용자 터미널](../../packages/contracts/src/terminal.ts)의 입력 확인은 호스트 수신만 뜻한다. 16KiB씩 보낼 수 있어도 대기 한도 64KiB를 넘는 붙여넣기는 일부만 보내지 않는다. 크기 변경과 출력의 원래 순서를 유지한다. [재생](../../apps/server/src/processes/pty.ts)은 처음부터 최대 4MiB, 종료 뒤 5분까지다. 앞부분을 잃은 ANSI 출력으로 새 화면을 복원했다고 표시하지 않는다.

## 산출물 본문 수명

[본문을 읽을 권리](../../packages/core/src/artifact-retention.ts)와 파일이 저장돼 있다는 사실은 다르다. 취소 접수나 Run 종료만으로 승인·작업 정리에 필요한 자료를 지우지 않는다. 실행과 효과 정리, 필요한 복구 결정이 끝난 뒤 해당 Run의 본문을 정리한다.

- 최종 결과, 완료된 모델 답변, 검사 출력과 결과 근거는 보존한다. 후속 대화는 원래 요청과 대표 답변으로 이어 간다. 모든 중간 출력을 대화 본문으로 복제하지 않는다.
- 도구 결과, 외부 자식의 비공개 보고와 조립한 맥락은 [공유 보존 예산](../../apps/server/src/evidence/recorder.ts)을 쓴다. 세션 전체에 기본 2GiB이며 동일 Run을 중복 계산하지 않는다. 세션을 삭제하면 다른 실행의 예약량을 유지하면서 삭제한 세션의 사용량을 돌려준다. 세션이 없거나 예산이 부족하면 해당 자료를 보존하지 못할 수 있다. 실행 중이거나 복구 결정을 기다리는 세션, 최근 30일 안에 활동한 세션은 오래된 기록 정리에서 보호한다.
- 회의 참가자의 최근 성공 답변을 잇는 데 필요한 맥락은 운영용이다. 같은 참가자의 뒤이은 답변이 블라인드가 아니고 성공했으며 이어서 쓸 수 있는 체크포인트가 있을 때만 이전 맥락을 정리한다. 이를 내보내거나 임의 산출물로 제공하지 않는다. 보존된 체크포인트 기록만으로 재개할 수 있다고 판정하지 않는다.
- 본문이 해제돼도 버전과 관계를 유지한다. 이미 알려진 버전의 `bodyAvailable: false`를 빈 문자열이나 새 출력으로 대체하지 않는다. [검색](../../apps/server/src/session-search.ts)도 같은 열람 범위를 지킨다. 도구 결과, 내부 호출 내용과 해제된 발췌를 별도로 보관해 검색으로 되살리지 않는다.

## 공개 실행 기록

[공개 형식](../../packages/core/src/public-history.ts)은 `corral-history`, `formatVersion: 1`이다. 공개 실행 기록은 순번에 따른 재열람용이다. 입력을 되살려 도구를 실행하지 않는다. `POST /history/import`는 지원하지 않는 버전, 빈 이벤트 목록과 중복 이벤트 ID를 거절한다. 전체 공개 기록은 재생 결과가 선언한 상태와 실행 단위·산출물·모델 호출 수에 모두 일치해야 한다. 순번·종류·시각만 담은 이전 이벤트 목록은 메타데이터로만 읽는다.

[내보내기](../../packages/core/src/history.ts)는 사용자 메시지, 로컬 경로, 자격 증명, 원문 바이트와 도구 인자를 공개하지 않는다. 가린 본문과 이미 해제한 본문을 구분한다. 회의 결정은 버전 해시와 연결·제외한 기준 수만 싣는다. 비공개 기록은 같은 공개 범위를 보장하지 않으므로 공유용으로 사용하지 않는다.

실행에 연결해 저장한 마지막 [공개 브리프](../../packages/core/src/public-event.ts)를 쓴다. 없으면 없는 상태를 유지한다. [공개 보기](../../packages/contracts/src/proof-brief.ts)에서 인증 프로필과 비공개 캡처, 기준 출처, 내부 검토 지침·비교 정보를 제외한다. 로컬 결과를 조회하거나 원본에 반영하는 일만으로 해당 자료를 공개하지 않는다.

## CLI와 외부 에이전트

[`GET /external-agents`](../../apps/server/src/acp-registry/routes.ts)는 등록한 에이전트와 내장 프리셋을 돌려준다. `?onPath=1`을 붙인 경우에만 각 프리셋의 `onPath`에 서버의 `PATH`에서 실행 파일을 찾았는지 표시한다. [내장 명령](../../packages/adapter-acp/src/provider.ts)만 확인하며 찾지 못하거나 확인에 실패하면 `false`다. 이 확인은 실행 파일 경로나 환경 변수 값을 돌려주지 않고 명령 실행·등록·모델 선택도 하지 않는다.

[CLI 사용법](../../packages/cli/README.md)과 [MCP 도구](../../packages/cli/src/mcp.ts)는 같은 작업 공간에 대한 접근 권한을 전제로 한다. 표준 입출력 MCP는 stdout에 JSON-RPC 메시지만 내보낸다. 읽기와 작업 요청의 권한을 구분한다.

- [관측](../../packages/cli/src/observe.ts)은 Studio가 닫혀 있어도 가능하다. 상태와 공개 근거를 보되 요청·답변, 검사 원문, 명령과 경로는 노출하지 않는다. 클라이언트의 대기 취소, 시간 초과나 연결 해제는 작업 중지가 아니다.
- [외부 작업](../../packages/cli/src/outside-work.ts)을 새로 맡길 때는 실행 중인 서버와 이미 선택한 모델이 필요하다. 새 사본은 프로젝트의 마지막 커밋에서 시작한다. 기존 대화로 보낸 후속 요청은 해당 대기열의 시작 조건을 따른다. 사람의 승인이나 질문은 Studio에서 처리한다.
- 응답을 잃으면 `work_status`에 원래 `workId`를 보낸다. 외부에서 맡긴 작업만 중지하거나 최종 답을 읽는다. 자격 증명과 경로를 가리고 40,000자에서 잘리면 표시한다. 완료는 해당 요청의 검사·검토·보완까지 포함한다.
- `run_checks`는 등록한 검사만 받는다. 결과 대기를 다시 시작할 때는 같은 `checkRunId`를 보내고 새 검사를 만들지 않는다. MCP 대기는 한 번에 최대 50초다.
