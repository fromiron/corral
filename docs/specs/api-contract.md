# Corral — HTTP·이벤트·오류 계약

현재 타입·생성 schema의 위치는 [API 원본 안내](api.md)를 따른다. 아래 표는 기능별 계약을 설명하며 전체 endpoint 자동 생성 목록이 아니다. 변경할 경로는 `apps/server/src/app.ts`·기능별 routes·`packages/client`와 함께 확인한다.

## 실행 판정과 비교 복귀

`RunVerdictSummary`는 Coordinator의 실행 상태와 그 실행에서 확인한 근거를 함께 읽는 계약이다. 같은 호출이 재시도 끝에 성공했는지, 해결을 확인하지 못한 도구 실패가 몇 건인지, 변경 파일이 몇 개인지를 따로 기록한다. 파일 변경을 관측하지 못했으면 개수는 `null`이다. 사용량은 집계 중·일부 미보고·집계 완료·시뮬레이션을 구분한다. 근거의 출처는 [ACP 관측](features/acp-adapter.md#관측)을 따른다. 다음 행동은 변경 검토·실패 확인·질문에 답하기·변경 적용·없음 중 하나다. 이 안내가 실행 상태나 변경 적용을 확정하지 않는다.

`ChecksRollup`은 검사 미설정, 설정됐지만 미실행, 진행 중, 평가됨을 구분한다. 진행 중에는 완료 수와 전체 수를 담는다. 평가한 결과가 하나 이상이면 통과 수와 실제 평가한 수, 검사를 설정하지 않은 형제 후보 수를 따로 담는다. 미설정·미실행에는 분모가 없다.

`CompareReturnEnvelope`는 비교에서 Trace, 변경 검토, 브리프 또는 검사로 이동할 때 URL이나 세션에 보관할 수 있는 값이다. 출발 대화와 시도 묶음은 명시된 ID만 담는다. Run을 직접 고른 비교는 원래 후보 목록의 순서를 `sourceRunIds`에 보존한다. `pickedRunIds`는 그중 기준 A와 비교 B에 놓은 서로 다른 Run을 슬롯 순서로 담으며, 비어 있는 선택도 유효하다. 결과 차이를 보는지와 검색어 원문도 함께 보존한다.

## 산출물 본문 수명

산출물 기록의 목적은 생성자·소비자·결정 근거·결과의 관계와 시점을 보여주는 것이다. 버전 메타데이터와 관계 이벤트는 유지하지만 과거 본문 복원·재사용을 위한 아카이브는 제공하지 않는다.

실행 중에는 실행·승인·취소 정리에 필요한 본문을 유지한다. 도구 결과와 런타임 체크포인트도 실행 중에는 그대로 쓴다. Run이 종료되고 모든 실행과 effect가 정리되면 그 Run의 본문만 정리한다: 아래 A 묶음과 보존 예산이 받아 준 B 묶음, 운영 본문을 남기고 나머지 중간 산출물과 내부 실행 본문을 해제한다. 같은 세션의 다른 Run이 나중에 끝나도 앞선 Run이 남긴 본문은 해제하지 않는다. 중단으로 끝난 Run이 답을 받지 못한 에이전트 질문의 본문은 [기다리던 질문](features/interrupted-work.md#기다리던-질문)으로 답할 수 있게 유지하고 조회할 수 있다. 단계 결과는 노드마다 마지막으로 완료 제출한 버전, 파일 체크포인트가 있는 Loop 회차에 전달한 직전 결과와 [포크](features/fork-and-breakpoints.md#포크)가 복사해 온 버전이다. 기본 길의 근거로 연결된 버전은 이후에도 비공개 기록에서 읽을 수 있다. 바이너리 산출물에도 같은 규칙을 적용한다.

| 묶음 | 본문 | 언제까지 |
|---|---|---|
| A | 최종 결과, 단계 결과, 기본 길이 가리키는 비공개 근거(취소된 작업의 초안 포함), 완성된 모델 응답(압축 요약 포함), 검사 출력 | 세션을 지울 때까지 |
| B | 도구 결과 본문, 조립한 맥락(런타임 체크포인트와 그 의존 본문, 가지·이어가기 Run의 시작 맥락) | 정착 때 보존 예산이 받아 주면 세션을 지울 때까지 |

- **보존 예산.** 세션마다 남긴 B 바이트를 세고 모든 세션의 합이 2 GiB를 넘지 않게 한다. 예산을 넘으면 그 Run의 B 본문을 정착 때 남기지 않는다. 예산은 Run마다 한 번 답한다: 이미 답을 받은 Run을 다시 물으면 앞선 답을 그대로 주고 바이트를 다시 세지 않는다. 남긴 B 본문은 합이 예산을 넘을 때 마지막 활동이 가장 오래된 세션부터 Run 하나씩 해제한다. 30일 안에 활동한 세션, 실행 중인 Run이 있거나 이어가기 결정을 기다리는 세션은 해제하지 않고, 도는 Run이 있는 동안에는 해제를 시작하지 않는다.
- **세션이 없는 Run**은 A 묶음을 남기고 B 묶음은 정착 때 해제한다. 셀 세션이 없기 때문이다.
- **회의.** 참여자마다 성공한 가장 최근 답의 마지막 실행 컨텍스트 하나와 그 의존 본문은 다음 발언에 쓸 운영 본문으로 남고 보존 예산에 세지 않는다. 같은 참여자의 더 새 답이 성공해 정착하면 앞선 컨텍스트는 그때 B 묶음이 되어 보존 예산에 묻고(그 Run이 이미 답을 받았으면 그 답을 따른다), 받아 주지 않으면 해제한다. 예산 해제도 참여자별 최신 컨텍스트는 남긴다. 이 운영 컨텍스트를 산출물 조회·export로 제공하지 않는다. 회의 기록은 산출물 보관과 분리한다. 종료된 회의 Run마다 정리 전에 그 답변 텍스트 하나를 회의 기록으로 저장하고, 회의 화면은 이 저장한 답변을 보여 준다. 참여자에게 보낸 라운드 지시는 저장하지 않는다.

[중단된 작업 이어가기](features/interrupted-work.md)에 사용할 runtime 본문은 부팅 때 이어가기 결정을 마치고 정리한다. 체크포인트 목록(`GET /runs/:id/runtime-checkpoints`)은 Run이 아직 본문을 쥐고 있거나 이어가기 결정을 기다리는 동안만 체크포인트를 보인다. 정리 뒤 B 묶음으로 남은 체크포인트는 기록이지 이어 갈 자리가 아니어서 목록에 나오지 않고 `resume-runtime`도 거절한다. 이어 갈 수 없는 Pi 실행은 `model.request_prepared`에 `observedContextBytes`를 남긴다. 이때 모델 호출 ID로 열람용 기록을 열며 기록기는 본문을 실행 요청과 별도로 쓴다. 이어 가기 목록·분기의 후보와 파일 체크포인트에는 포함하지 않는다. 남은 조립한 맥락은 요청 줄에서 `GET /runs/:id/runtime-checkpoints/:checkpointId/context`로 읽기 전용으로 열린다. 산출물 조회·검색·내보내기로는 열리지 않는다.

본문 해제는 불변 본문 수정의 예외가 아니라 명시적인 수명 종료이며, 해제된 ID는 다시 저장할 수 없다. 정착 때의 해제는 `artifact.content_released` 이벤트에 해제된 산출물 ID와 사유를 기록하며 메타데이터·hash·생성/전달 관계를 삭제하지 않는다. 보존 예산에 따른 해제는 Run 이벤트를 쓰지 않고 해제 기록(`evidence_releases`: 세션, Run, 본문 ID, 바이트, 시각, 사유 `evidence_budget`)으로 남는다. 화면은 이 기록을 읽어 "보관 한도로 해제됨 · 날짜"라고 적는다. 본문 조회·복사·export는 해제된 본문을 반환하지 않고, 클라이언트는 이전에 캐시한 본문도 표시하지 않는다. 본문에서 파생된 전문 검색 행도 같은 트랜잭션에서 폐기하며, 다음 검색은 현재 조회 가능한 결과와 일반 대화만 다시 색인한다. 이전 버전의 검색 복사본은 스키마 갱신 시 비우고 원본 일반 대화 항목은 유지한다. 현재 실행의 유효한 입력·승인 대상과 현재 최종 결과는 계속 조회할 수 있다.

일반 대화의 연속성은 산출물 보관과 분리한다. 종료된 일반 Run마다 원래 요청과 대표 답변 한 개만 대화 차례로 저장한다. 모든 산출물·버전·모델 응답을 대화로 복사하지 않는다. 후속 대화는 이 요청·답변을 기존 크기 제한 안에서 사용하며 산출물 본문 복구 수단으로 노출하지 않는다.

본문을 복사한 파생 검색 인덱스도 같은 수명을 따른다. 본문 검색에 동의한 경우 현재 열람 가능한 결과와 일반 대화의 요청·대표 답변, 회의 기록의 답변을 검색하며, 해제된 산출물·내부 응답을 검색 발췌로 보관하거나 재색인하지 않는다. 끝난 Run의 모델 응답·도구 결과·조립한 맥락은 남아 있어도 색인하지 않는다. 메타데이터 검색과 일반 세션 메시지는 유지한다.

## 1. 명령과 조회

주소는 로컬 same-origin `/api/v1` 기준이다. 인증 세션, workspace binding, Host/Origin 검사 후 처리한다. API key는 이 API의 응답에 포함하지 않는다.

| Method/path | 요청 | 응답·효과 |
|---|---|---|
| GET /corrals | cursor? | 정의 목록(각 `projectId` 포함); 본문은 필요 시 조회 |
| POST /corrals | `{ definition, projectId?, createId? }` | 없거나 보관한 프로젝트는 `TARGET_NOT_FOUND`, 프로젝트를 생략하면 기본 프로젝트다. `createId`가 없으면 새 id를 발급하고, 있으면 [팀 편집기의 첫 저장 규칙](features/canvas.md#계약)을 따른다. 형식이나 정의 id가 맞지 않으면 `SCHEMA_INVALID`, 기존 팀과 충돌하면 `REVISION_CONFLICT`다. |
| GET /corrals/:id | — | 현재 definition/revision |
| GET /corrals/:id/revisions/:revision | — | 그 revision의 저장된 definition. 없는 팀·revision은 `TARGET_NOT_FOUND` |
| PUT /corrals/:id | If-Match definition revision,definition | conflict 검사 후 저장; 실행 중 Run 원본에는 영향 없음 |
| POST /corrals/validate | 현재 draft definition | diagnostics + executable IR summary; side effect 없음 |
| POST /runs | commandId,corralId,definitionRevision,input,mode,startFrom?,sessionId?,conversation?,references?,forkFrom?,breakpoints? | runId+receipt; validation 완료 전 모델 호출 없음. `startFrom {runId, artifactVersionId}`는 그 버전 본문을 브리프 뒤에 붙이고 `run.started.startedFrom`에 남김. 없는 Run·다른 Run의 버전은 `TARGET_NOT_FOUND`, 산출물 크기 한도 초과는 `LIMIT_REACHED`. `conversation {throughRunId}`는 같은 세션의 끝난 Run까지의 요청·답을 Coordinator 기록에서 복사해 대화 차례로 보내고 `run.started.conversation`에 출처·hash를 남김. 세션 없음·없는 Run·다른 세션·끝나지 않은 Run은 `TARGET_NOT_FOUND`, 산출물 크기 한도를 넘는 오래된 차례는 빠지고 그 수를 기록. `references`(최대 20)는 file·folder·run·role을 포인터로 나열하고(권한 없음) result는 그 버전 본문을 복사. 없는 대상 `TARGET_NOT_FOUND`, 결과 합계 초과 `LIMIT_REACHED`. `forkFrom {runId, nodeId}`와 `breakpoints`는 [포크와 중단점](features/fork-and-breakpoints.md#계약)을 따른다 |
| POST /runs/fork/preview | 그때 파일로 가를 시작 요청 | [회차 포크 가능 여부와 거절 원인](features/fork-and-breakpoints.md#loop-회차에서-그때-파일로-포크) |
| GET /runs/:id/snapshot | — | read model + snapshotSeq |
| GET /runs/:id/conversation-turn | — | 종료된 일반 Run의 원래 요청·대표 답변 한 차례. `runId`, `request`, `answer`, `status`, `artifactVersionId`와 선택적 `answerOmitted`. 기존 인증·Host/Origin 경계를 유지하고 private/no-store로 응답한다. 없는 Run·미확정 차례·회의 Run은 `TARGET_NOT_FOUND`. 임의 산출물 ID를 선택하거나 해제된 본문을 복구하는 API가 아니다 |
| GET /model-attempts | `ownerId?`, `runId?`, `sessionId?`, `before?`, `limit?` (1–100; 기본 50) | `{items,nextCursor}`. 물리 시도·nullable usage·subscription/unknown 가격 상태. private/no-store. 본문·자격 증명 제외 |
| GET /runs/:id/events?after=N | cursor | commit된 domain events의 SSE; token frames 별도 type |
| GET /runs/:id/artifact-versions/:versionId | — | 현재 조회 가능한 본문은 `{text}`. 끝난 Run의 모델 응답과 도구 결과도 조회할 수 있는 ID다. 기록된 ID지만 본문 수명이 끝났거나 본문이 남지 않아 조회할 수 없으면 HTTP 200 `{text:null, bodyAvailable:false}`를 반환한다. 실행 중 발견한 참조가 조회 전에 해제돼도 정상적인 부재로 처리하며, 없는 Run·다른 Run·알 수 없는 ID는 404다 |
| GET /runs/:id/runtime-checkpoints/:checkpointId/context | — | 그 체크포인트의 조립한 맥락을 읽기 전용으로 돌려준다: `{checkpointId, executionId, attemptNo, contextBytes, bodyAvailable:true, eventSeq, createdAt, context:{messages, role, criteria, protectedContext, sources?}}`. 본문이 해제됐으면 `{checkpointId, executionId, attemptNo, contextBytes, bodyAvailable:false}`. 없는 Run·체크포인트는 404 |
| POST /runs/:id/commands | `packages/contracts/generated/command.schema.json` | accepted receipt 또는 4xx; HTTP202는 적용 완료가 아님 |
| POST /runs/:id/executions/:executionId/opened | — | 204. 실행 행에서 사람이 조언을 읽은 시각을 기록한다. 결과 묶음의 personRead에 반영하며 모르는 실행 단위는 404다 |
| GET /runs/:id/commands/:commandId | — | command 상태·관련 events·적용 scope |
| GET /runs/:id/artifacts/:artifactId/versions/:version | — | 현재 보관 중인 본문·생성/읽기/지시/검토 경로. 해제된 본문은 조회 불가 |
| GET /model-profiles | — | public profileId·지원 capability·keyConfigured, secret 없음 |
| POST /runs/:id/export | redaction policy | 공개용 bundle. 원문 비공개가 기본 |

구현 중 추가한 주소. 모두 같은 세션·Host/Origin 검사를 거친다. `health`와 `POST /session`만 세션 없이 받는다.

bootstrap 링크는 해당 서버 프로세스가 실행 중인 동안 다른 브라우저·프로필에서도 반복 사용할 수 있다. 유효한 세션 cookie가 있으면 같은 링크를 다시 교환해도 세션과 CSRF token을 유지한다. cookie가 없거나 유효하지 않으면 새 세션을 발급한다. 잘못된 token은 기존 세션이 있어도 거절하며, 서버 재시작은 이전 링크와 세션을 모두 무효화한다.

열린 화면의 인증이 무효화되면 일반 오류 대신 서버 재시작 등으로 연결 인증이 만료될 수 있음을 알리고 현재 서버가 출력한 시작 링크로 재연결하도록 안내한다. 자동 재인증·요청 재전송 없이 초안을 유지한다.

인증된 브라우저 프로필의 같은 호스트·포트에 접속하는 탭은 기존 세션 cookie를 공유한다. 새 탭·새로고침에 bootstrap 재교환을 요구하지 않는다. 같은 탭에서 bootstrap 링크의 fragment만 바뀌어도 인증 초기화를 다시 실행한다. cookie 이름은 실제 수신 포트를 포함해 같은 호스트의 다른 Corral 서버가 인증을 덮어쓰지 않게 한다. 다른 서버의 세션과 CSRF token은 받지 않는다. cookie 이름 분리는 포트 사이의 보안 격리를 뜻하지 않으며 기존 Host/Origin·CSRF 검사를 유지한다.

Studio는 시작할 때 `GET /session`으로 확인한 CSRF 값을 같은 서버 주소와 전송 함수를 쓰는 해당 연결의 클라이언트에만 메모리로 전달한다. 확인을 새로 시작하거나 bootstrap을 교환하면 이전 값을 새 클라이언트에 넘기지 않는다. 별도 연결은 자체 세션을 확인한다. 모델 프로필과 외부 에이전트 목록의 같은 조회가 겹치면 진행 중인 읽기를 공유한다. 응답을 마쳤거나 변경 요청이 시작된 뒤에는 새로 읽는다.

| Method/path | 요청 | 응답·효과 |
|---|---|---|
| GET /health | — | `ok`, schemaVersion, version, backendSessionId, workspaceId(작업공간의 고정 ID), agents(`mock`), `pathEngine: {engine: 'fff'｜'builtIn', reason?: 'loadFailed'｜'noBinary'｜'indexCap'｜'callFailed'｜'timeBudget'}`([파일 경로 검색](features/file-search.md)), `sharedDevelopment`(이 host가 워크트리를 공유하는가: 로컬 host는 true, [공유 개발 모드](workbench.md#공유-개발-모드)). 읽기만 하며 secret·경로 없음 |
| POST /session | `{token}` | 서버 실행 중 유효한 bootstrap token을 교환해 HttpOnly·SameSite=Strict 세션 cookie. 잘못된 token은 401 |
| GET /session | — | 세션 cookie가 유효하면 `{ok:true,csrfToken}`. 모든 변경 요청은 `x-corral-csrf` 헤더로 이 값을 보낸다 |
| GET /runs | — | 실행 이력(최신 먼저): runId, status, corralId, startedAt, projectId(시작할 때의 프로젝트), sessionId. 세션의 응답 트레이에 열린 승인이나 질문이 있으면 `hasPendingInteractions: true`를 싣는다. `POST /runs`는 `sessionId?`를 받고 팀 프로젝트의 세션이 아니면 `TARGET_NOT_FOUND` |
| GET /model-catalog | — | 내장 provider·엔드포인트와 모델 목록, provider별 연결 방법(`oauth`·`apiKey`). 엔드포인트의 모델은 `limits`(contextWindow·maxOutput·reasoning·imageInput 각각 `{value, source}`; source는 `config`·`known`·`response`·`catalog`·`default`)를 가진다. 자격 증명·상태 없음 |
| GET /model-config | — | `modelProfiles`, `modelProviders`, `modelContextWindows`, `usingDefaults`, `revision`(설정 파일 내용 해시) |
| POST /team-assistant | `TeamAssistantRequest` | `{ reply, model }`. 한 번 보낼 때 모델에 팀 구성 질문이나 제안을 한 번 요청한다. 저장이나 실행은 하지 않는다. [허용된 응답과 멱등 규칙](features/team-assistant.md#계약)을 따른다. |
| PUT /model-config | revision, modelProfiles, modelProviders | 두 키만 교체해 저장·즉시 반영. 검사 실패 `SCHEMA_INVALID`(필드 이름만), 다른 revision `REVISION_CONFLICT` |
| PUT /model-context-window | revision, provider, model, contextWindow(정수 또는 지울 때 `null`) | [모델 단위 컨텍스트 창](features/model-connections.md#모델-단위-컨텍스트-창) 한 쌍을 적거나 지우고 즉시 반영. `modelContextWindows`와 새 `revision`을 준다. 다른 키는 그대로. 모르는 공급자·모델 `TARGET_NOT_FOUND`, 관계를 어기는 값 `SCHEMA_INVALID`, 다른 revision `REVISION_CONFLICT` |
| GET /runs/:id | — | RunSnapshot: 실행에 쓴 정의·definitionHash·출처 revision·criteriaVersionId·mode |
| GET /runs/:id/artifact-versions/:artifactVersionId | — | 불변 본문 `{text}`. 이 run의 산출물 버전과 기준 버전만 |
| GET /runs/:id/artifact-versions/:artifactVersionId/preview | — | 산출물 버전이 HTML 문서일 때만 `text/html` 본문. 응답 CSP `sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:` 등, `frame-ancestors 'self'`. 그 밖에는 `TARGET_NOT_FOUND` |
| POST /corrals/:id/duplicate | `{name}` | 새 id의 사본(revision 1), 원본과 같은 프로젝트 |
| PUT /corrals/:id/project | `{projectId}` | 팀을 다른 프로젝트로 이동(revision 그대로). 지난 Run은 원래 프로젝트에 남음. 없거나 보관한 프로젝트는 `TARGET_NOT_FOUND` |
| GET /projects | — | 프로젝트 목록: 기본 프로젝트 먼저, 보관 포함(`archivedAt`) |
| GET /projects/:projectId/agents | — | 프로젝트의 [에이전트 원본](features/agent-library.md#원본-레코드) 목록을 보관한 항목까지 반환한다. |
| POST /projects/:projectId/agents | `{role, operationId}` | 원본을 만들고 201로 반환한다. 생성 재전송은 [원본 저장 규칙](features/agent-library.md#저장소와-http)을 따른다. |
| GET /projects/:projectId/agents/:agentId | — | 프로젝트에 속한 원본 하나를 반환한다. 없거나 다른 프로젝트의 원본이면 `TARGET_NOT_FOUND`다. |
| PATCH /projects/:projectId/agents/:agentId | `{role?, archived?, expectedRevision}` | 역할과 보관 여부 중 하나 이상을 받아 원본을 고치고 반환한다. |
| POST /sessions/search | `SessionSearchRequest` | `SessionSearchResult`; 50개 접힌 결과 단위 페이지. 원문 `excerpt`, 원문 UTF-16 `excerptMatches`, 세션 기준 `runNumber`, 접힌 `sources`의 정확한 entry/run/artifact/sequence ID. 검색·동의·중복 기준은 [세션 목록과 검색](workbench.md#세션-목록과-검색)을 따른다. |
| POST /sessions/search/rebuild | — | 파생 검색 캐시만 비움; 원문 기록 변경 없음 |
| GET /sessions?projectId= | — | 프로젝트의 작업 세션(고정 먼저, 최근 활동 순), 각 `entries` 포함 |
| GET /sessions?view=navigation | — | 활성 프로젝트의 보관하지 않은 대화를 한 번에 조회한다. 제목·목적·고정·읽음·정리·위임 계층과 실행 대기 상태 등 탐색용 정보만 포함한다. 요청 본문·첨부·회의록·실행 인자는 제외한다. |
| GET /sessions?view=inventory | — | 임시 보관함의 생존 확인과 실행 귀속을 위한 `{sessionId, projectId}[]`. 보관된 항목도 남기며 제거된 프로젝트와 아직 공개되지 않은 분기 초안은 두 목록 모두에서 제외한다. |
| POST /sessions | `{operationId?, projectId, title, objective?, criteria?, corralId?, autoTitle?, meeting?:MeetingConfig}` | 새 세션. 제목은 앞뒤 공백을 뺀 1~120자이고(`SESSION_TITLE_MAX`), 넘으면 400과 그 한도를 말하는 메시지다. `meeting`이 있으면 회의, 없으면 기존 work 세션이며 이후 종류 변환은 하지 않는다. 제목이 비면 목적 첫 줄. `autoTitle:true`는 표시용 임시 제목을 첫 저장된 next/queue 요청으로 한 번 확정하며 수동 제목 저장 시 해제한다. 기본 false로 기존 호출을 보존한다. `operationId`를 보내면 세션과 생성 결과를 함께 저장한다. 같은 키와 같은 생성 입력으로 재시도하면 같은 세션의 최신 상태를 돌려준다. 같은 키에 다른 입력을 쓰면 409, 이미 삭제한 세션이면 404로 거절한다. 키가 없으면 매번 새로 만든다. |
| GET·PATCH /sessions/:id | `{title?, objective?, criteria?, corralId?, auto?, pinned?, archived?, autoStart?, advisor?, expectedRevision}` | 세션 읽기·수정(revision 검사). `pinned`와 정리 상태는 [대화 정리](#대화-정리검색과-작업공간-조회) 규칙에 따라 함께 바뀐다. `autoStart`(기본 true)는 Run이 끝나면 서버가 맨 앞 대기 요청을 시작할지다([대화 입력 흐름](features/composer-flow.md#대기-요청과-넘겨받기)). `advisor`는 `{modelProfile}` 또는 null이며 다음 요청부터 대화에 [Outrider](features/advisor.md)를 붙인다. `criteria`는 0~20줄(줄마다 1~200자)의 [세션 완료 기준](workbench.md#세션-완료-기준)이다. 빈 목록은 기준 없음이고, 회의 세션에 비어 있지 않은 기준을 주면 400이다. `corralId:null`은 auto이며 명시 팀 조회 실패와 구별한다. `auto`는 모델 프로필·추론 설정 |
| GET /sessions/:id/goals/:goalId · POST /sessions/:id/goal/commands | 이력 조회 또는 중지·지움 | [대화 목표](features/conversation-goal.md)의 머리·회차 기록·명령. 세션 조회에 goalRevision과 goal이 실리고, /runs/auto의 명시적 goal 필드가 첫 회차를 시작한다. |
| POST /sessions/:id/sub-sessions | `SubSessionRequest` `{commandId, title, delegationOrigin?}` | 그 세션의 워크트리에서 서브세션을 열고 201(같은 명령의 재전송은 200)과 `{sessionId}`를 돌려준다. 시작 상태·출처·멱등성은 [서브세션](features/sub-sessions.md#계약) |
| POST /sessions/:id/compare-launch | `CompareLaunchRequest` `{commandId, prompt, mode, permissionMode?, references?}`와 `modelProfiles` 또는 `choices` | 같은 요청을 시작한 형제 서브세션의 결과 `{ sides }`. `modelProfiles`는 Pi 프로필 ID, `choices`는 ACP를 함께 선택할 수 있는 `AutoModelChoice`의 배열이다. 선택은 둘 이상이고 `sides`는 같은 순서다. 참조·시작·재전송은 [실행 비교](features/compare.md#계약)를 따른다. |
| GET /sessions/:id/attempt-groups | — | 그 세션이 부모이거나 구성원인 시도 묶음 `AttemptGroup[]`. 읽을 때 계산하며 아무것도 쓰지 않는다. 세션이 없으면 `TARGET_NOT_FOUND`. [실행 비교](features/compare.md#계약) |
| GET /sessions/:id/parent-merge | — | 서브세션의 브랜치를 부모에 합칠 때 들어갈 것의 읽기 전용 요약 `{parentSessionId, branch, commits, parentPaddock}`. 부모가 없으면 `TARGET_NOT_FOUND`. [서브세션](features/sub-sessions.md#계약) |
| GET /sessions/:id/pull-request | 질의 `remote=1`(GitHub도 읽기) 또는 `passive=1`(수동 읽기) | `PullRequestView`: 세션 워크트리 브랜치의 PR과 열 수 있는 행동. [풀 리퀘스트](features/pull-requests.md#계약) |
| GET /sessions/:id/pull-request/detail | `expectedRepository`, `number` | [PR 상세와 본문 동기화 상태](features/pull-requests.md#상세-조회) |
| GET /sessions/:id/pull-request/timeline | [PR과 페이지](features/pull-requests.md#상세-조회) | 리뷰와 댓글 스레드 |
| GET /sessions/:id/pull-request/diff | [PR과 페이지·파일](features/pull-requests.md#상세-조회) | 변경 파일 목록 또는 선택한 파일의 비교 |
| POST /sessions/:id/pull-request/evidence-block | `{number}` | [본문에 증거 절 넣기](features/pull-requests.md#본문-동기화) |
| POST /sessions/:id/pull-request/evidence-block/refresh | [갱신 대상과 작업 ID](features/pull-requests.md#본문-동기화) | 기존 블록 갱신 결과와 동기화 상태·사유 |
| POST /sessions/:id/pull-request/merge | `{operationId, target}` | [세션 PR 병합](features/pull-requests.md#세션-pr-병합) |
| POST /sessions/:id/pull-request/delete-branch | `{operationId, target}` | [병합한 PR의 원격 브랜치 삭제](features/pull-requests.md#세션-pr-병합) |
| POST /sessions/:id/pull-request/draft | `{operationId, base?}` | PR 제목·본문 초안 `{title, body, head, base, repository, mergeBase, source}`. 모델 요청은 같은 작업 ID로 한 번만. [풀 리퀘스트](features/pull-requests.md#계약) |
| POST /sessions/:id/pull-request | `{operationId, title, body, head, base, repository, mergeBase}` | `gh pr create`로 PR을 연다. 열린 PR이 이미 있으면 그것을 돌려준다. [풀 리퀘스트](features/pull-requests.md#계약) |
| POST /sessions/:id/pull-request/push-check | `{head, base, repository, mergeBase}` | push 전에 초안의 비교가 아직 맞는지 확인한다. 아무것도 쓰지 않는다. [풀 리퀘스트](features/pull-requests.md#계약) |
| GET /sessions/:id/deletion | — | 이 세션을 지우면 잃는 것의 읽기 전용 요약. 세션이 없으면 `TARGET_NOT_FOUND`. `runs`는 실행 수, `messages`는 저장된 요청과 회의에서 사람이 쓴 메시지 수, `unfinishedRunIds`는 끝나지 않은 실행, `generatedMedia`는 생성된 이미지 수, `inputImages`는 입력 이미지 수, `handoffs`는 인계(`commandId`, `direction`이 `outgoing` 또는 `incoming`, `otherSessionId`, `otherTitle`, `otherDeleted`)다. `checkpoints`는 워크트리 쪽 준비된 파일 체크포인트 수, `sourceCheckpoints`는 원본 폴더의 준비된 체크포인트 수, `revertibleIntegrations`는 원본 폴더에 쓴 파일이 아직 남은(파일 결과가 applied·uncertain·revert_conflict) 반영 수, `reviewDecisions`는 검토 판단 수, `reviewComments`는 초안을 뺀 검토 의견 수(초안은 `workingCopy.draftComments`), `verifications`는 검사 결과 수다. 살아있는 워크트리가 있으면 `workingCopy`는 사본 삭제 요약과 같고, 없으면 null이다. 브라우저 초안은 넣지 않는다. 범위는 [세션 삭제](workbench.md#세션-삭제) |
| DELETE /sessions/:id | `{expectedRevision, copyGeneration?}` | 요약을 읽은 revision으로 세션을 지운다. 성공은 204. 없으면 `TARGET_NOT_FOUND`. revision이 다르거나, 살아있는 사본인데 `copyGeneration`이 없거나 다르면 `REVISION_CONFLICT`이며 세션은 남는다. 끝나지 않은 실행이 있으면 `RUN_ALREADY_ACTIVE`이며 세션과 사본은 남는다. 사본이 있으면 기존 사본 삭제의 확인을 먼저 하고, 그 확인이 거절하거나 폴더가 남으면 세션은 지워지지 않는다. 확인한 삭제의 반복으로 온 `TARGET_NOT_FOUND`는 클라이언트가 끝난 것으로 본다 |
| GET · POST /settings/permission-mode · /projects/:id/permission-mode · /sessions/:id/permission-mode | POST `{permissionMode, expectedRevision}`. 방식은 `PermissionMode` 또는 상속을 뜻하는 `null` | 응답의 `permissionMode, revision`은 저장된 선택이다. 개인의 `inherited: ResolvedPermissionMode`는 대화에 적용할 내장값, 프로젝트의 `inherited`는 프로젝트 선택을 지웠을 때의 값이다. 세션의 `effective`는 실제 적용값, `default`는 같은 대상에서 대화 선택만 지웠을 때의 `{mode, source}`다. GET과 POST 응답은 같은 형식이다. `?target=worktree`는 두 값에 같은 예정 사본을 적용한다. 처음 revision은 0. 같은 revision의 쓰기는 한 번만 적용. 잘못된 본문은 400 `SCHEMA_INVALID`, 없는 대상은 404 `TARGET_NOT_FOUND`, 오래된 revision은 409 `REVISION_CONFLICT`. 설정 클라이언트는 인증·출처·스키마·대상·revision 거절 코드를 보존한다. revision 충돌에서는 현재 값을 다시 읽고 원래 거절 코드를 돌려준다. 세션의 현재 기본값과 Run 시작은 [같은 권한 계약](execution-and-safety.md#실행-권한의-기본값과-허용-근거)을 사용 |
| GET /sessions/:id/permission-grants | 본문 없음 | 200 `{grants: ConversationGrant[]}`. [도구 승인의 범위](#도구-승인의-범위) |
| DELETE /sessions/:id/permission-grants/:originRunId/:approvalId | 본문 없음 | 그 대화에서 준 허용을 거둔다. 성공·같은 허용의 재호출은 204. [도구 승인의 범위](#도구-승인의-범위) |
| POST /sessions/:id/entries | `{intent, text, state, runId?, executionId?, detail?, auto?, start?, attachments?, images?, references?, answerLayout?}` | 요청 기록 추가(본문은 이후 불변). 중단된 질문의 [새 요청 답변](features/interrupted-work.md#기다리던-질문)은 선택적 `answerLayout`에 질문·답변별 본문 길이 쌍(UTF-16 단위, 1~4쌍)만 두어 표시를 구분한다. 첨부·참조 없는 next·queue 항목에서만 허용하며 본문 구분자와 전체 길이가 맞아야 한다. 표시용이며 원래 실행의 응답·승인 근거가 아니다. 텍스트 첨부(`attachments`), 이미지(`images`), 참조(`references`)는 새 요청과 다음 요청 항목에만 실리며 그 밖의 항목에 실으면 거절한다(합류·끼어들기의 텍스트 첨부는 그 지시가 갖는다). 대기 요청의 시작 요청은 참조·텍스트 첨부·이미지 순서로 싣고, 서버가 시작하든 사람이 시작하든 같다. `start`는 그 요청을 시작할 때 쓸 고정된 시작 요청(모델·추론·팀·권한 선택)이고, 새 요청(`next`)과 다음 요청(`queue`) 항목에만 실리며 그 밖의 항목에 실으면 거절한다. 서버는 `start`가 있고 상태가 대기(`queued`)인 항목만 스스로 시작한다. `start`의 권한 방식은 항목의 권한 방식과 같아야 하고 다르면 거절한다. 대기 항목을 더할 때 그 세션에 끝나지 않은 Run이 없으면 서버는 Run이 끝났을 때와 같은 규칙으로 대기열을 바로 살핀다. 항목의 `carriedFrom`(넘겨받은 지시의 ID)은 서버만 적고 이 요청으로는 받지 않는다. `auto`에는 실행별 템플릿·선택 사유·모델·추론·대체 정보를 보존. 텍스트 첨부의 provenance는 `packages/contracts`의 `TextAttachmentProvenance`이고 종류는 `preview`, `page`, `code`, `terminal`, `hunk`, `check`, `reply`다. `page`([브라우저 주석](features/browser-annotate.md#계약)의 일반 페이지 주석: `origin`, `path`, `pickedAt`, `generation`, 선택 `screenshotHash`)는 실행 시작 · 이 항목 · `steer`의 텍스트 첨부 어디에나 실리고, 쿼리나 조각(`#…`)이 든 `path`와 자격 증명이 든 `origin`은 거절한다 준비 명령이 도는 동안 저장한 대기 요청의 `afterSetup`은 [준비 명령](features/paddock-setup.md#계약) |
| PATCH /sessions/:id/entries/:entryId | `{state, runId?, detail?, auto?, dismissal?}` | 기록 상태와 선택 결과 갱신(대기 → 시작 등). 대기 요청을 접을 때 `dismissal: {by, reason}`에 접은 쪽과 사유를 남긴다: 사람(`person`)은 `removed`·`edited`, Corral(`corral`)은 `another_run_ended`(한도 뒤 다시 보낼 요청보다 다른 Run이 먼저 끝남)·`newer_push`·`base_changed`·`watch_ended`(PR 감시의 깨우기 요청). 회의 인계가 취소돼 접힌 요청에는 남기지 않는다. 접힌 요청이 시작한 Run으로 바로잡히면 `dismissal`은 지워진다 |
| POST /sessions/:id/images | query `name`, PNG 본문(`content-type`은 정확히 `image/png`) | 그 세션에 입력 이미지를 저장하고 201과 `ImageAttachment`를 돌려준다. `name`은 `packages/contracts`의 `TextAttachment`와 같은 이름 규칙이고, 앞뒤 공백을 뺀 값으로 적는다. 이 route의 본문은 1 MiB까지다(초과 413). PNG는 서명, IHDR 하나, 청크 1,024개 이하, 길이 0인 IEND로 끝나고 뒤에 남는 바이트가 없는 구조와 CRC를 검사하며, 가로·세로 1~2,048px, 8비트, RGB나 RGBA, 인터레이스 없음만 받는다. 받은 PNG는 8비트 RGBA로 다시 인코딩해 메타데이터를 버리고, 다시 인코딩한 PNG도 1 MiB 이하여야 한다. `imageId`는 `image_` 뒤에 다시 인코딩한 바이트의 SHA-256이고, `bytes`·`sha256`·`width`·`height`도 그 바이트의 값이다. 보관한 세션에도 저장하고(보관한 세션에도 명시적으로 보낼 수 있다, [세션 목록과 검색](workbench.md#세션-목록과-검색)), 한 세션의 입력 이미지는 합쳐 64 MiB까지다. 같은 세션에 같은 `imageId`의 이미지가 이미 있으면 다시 저장하지 않고(64 MiB도 다시 세지 않는다) 그 `imageId`로 201을 돌려준다. `name`·`content-type`·PNG 검사·다시 인코딩한 크기의 거절은 400 `SCHEMA_INVALID`, 세션이 없으면 `TARGET_NOT_FOUND`, 세션의 64 MiB를 넘으면 `LIMIT_REACHED`, 저장소 오류는 `STORAGE_UNAVAILABLE`이다 |
| GET /sessions/:id/meeting | — | `MeetingView`: 저장된 메시지·답·사용량·대기 메시지·회의록·결정·화이트보드와 실시간 정리 상태(`liveNotes`). 내부 `rounds`는 기존 기록/실행 소유권을 위한 응답 묶음이며 UI의 진행 단계가 아니다. 새 레코드의 `order`로 메시지·발언 순서를 표현하며 `replyTo`는 에이전트 멘션의 실제 출처다. 멘션 연쇄가 한도에 닿아 멈춘 응답 묶음은 `chainLimit`에 따르지 않은 멘션을 남긴 답변의 참가자를 갖는다([제품 계약 §9](product-contract.md#9-사용량과-자원-정책)). 메시지별 호출 예약이 처음 거절된 묶음은 `budgetLimit`에 종류(`total` 또는 `concurrent`)와 한도(`limit`)를 담는다([회의](features/meeting-whiteboard-plan.md#메시지별-모델-호출-한도)). 조회·재열기는 모델을 호출하지 않는다 |
| POST /sessions/:id/meeting/rounds | `MeetingRoundRequest` | 사람의 대화 메시지를 즉시 게시한다. 회의록 요청 버튼은 [별도 명령](features/meeting-whiteboard-plan.md#api-계약) `request_minutes`로, 사람의 발언을 만들지 않는다. 답변과 회의록의 입력은 사람이 화이트보드에서 정한 것을 함께 싣는다([회의 화이트보드](features/meeting-whiteboard-plan.md#사람의-결정이-다음-답에-닿는-길)). 응답 묶음은 선택 기록(`selection`: 방법·점수·이유 코드)을 갖는다. 진행 중 답변은 전송을 막지 않고 다음 발언부터 최신 사용자 메시지를 반영한다. 멘션 연쇄가 멈춘 회의에서는 이 메시지가 멈춘 연쇄의 놓친 멘션을 다시 잇는다([제품 계약 §9](product-contract.md#9-사용량과-자원-정책)). 선택한 `TextAttachments`만 고정해 전달한다. 메시지의 `images`는 그 회의 세션에 `POST /sessions/:id/images`로 올린 이미지만 받고, 그 메시지를 받는 참가자 답변 Run의 입력 이미지로 고정한다. 다른 세션의 이미지이거나 identity가 다르면 각 답변이 이유와 함께 거절된다. 동일 명령·본문·대상·모드·첨부·이미지는 기존 응답 묶음, 내용 변경은 conflict. legacy 반론 명령/기록은 호환성을 유지하되 새 UI는 사용하지 않으며 횟수 상한도 요구하지 않는다 |
| POST /sessions/:id/meeting/board | `MeetingBoardRequest` | 화이트보드 명령 하나를 현재 revision에 적용한다: 인용 고정, 대안 묶기·풀기·고르기, 반론 요청, 카드 채택·기각과 되돌리기, 핵심 결정 고정과 해제, 실시간 정리 끄기·켜기. 종류와 재전송 규칙은 [회의 화이트보드](features/meeting-whiteboard-plan.md#api-계약)가 정한다 |
| POST /sessions/:id/meeting/rounds/:roundId/stop | — | 현재 응답 중인 메시지를 중지하면 진행 중·대기 중 발언과 멘션 응답을 함께 취소. 완료된 과거 메시지에 대한 늦은 중지 요청은 새 대화를 취소하지 않는다. 이미 확정한 답은 보존 |
| PATCH·DELETE /sessions/:id/meeting/queued | PATCH: `QueuedMeetingMessage` | 이전 버전에서 저장한 미전송 대기 초안 수정/삭제. 새 메시지는 이 슬롯을 사용하지 않는다. 수정은 현재 queued command ID를 확인 |
| POST /sessions/:id/meeting/queued/send | — | 진행 중 답변이 없을 때 저장된 대기 메시지를 명시 전송 |
| POST /sessions/:id/meeting/decisions | `MeetingAdoptDecisionRequest` | 회의록 후보를 사람이 채택한 불변 버전으로 저장. 수정은 `supersedesVersionId`가 있는 새 버전 |
| POST /sessions/:id/meeting/decisions/withdraw | `MeetingWithdrawDecisionRequest` | 사람의 철회 사유를 별도 기록. 후보·철회/대체된 버전은 새 실행 인계 불가 |
| POST /sessions/:id/meeting/handoffs | `MeetingHandoffRequest` | 채택한 결정의 초안/시작. 같은 프로젝트 일반 세션만 대상, 실행 구성·완료 기준 고정. 자동 구성(`execution.kind: auto`)은 선택 항목 `advisor {modelProfile}`로 그 실행의 [Outrider](features/advisor.md)를 싣는다. 저장된 팀의 `execution`에 `advisor`가 있으면 400. `{handoff:MeetingHandoffReceipt}` |
| GET /sessions/:id/meeting/handoffs/:commandId | — | 저장된 receipt와 기존 시작 결과를 대조. 새 실행은 하지 않음 |
| GET /sessions/:id/meeting-handoffs | — | 출처/대상 양방향 인계 이력 `{handoffs}`와 Run·결과 상태. 한쪽 세션이 지워지면 남은 세션의 이력에 남고, 지워진 쪽은 `sourceDeleted` 또는 `targetDeleted`와 지우기 직전 제목 `sourceTitle`·`targetTitle`로 보인다 |
| POST /sessions/:id/meeting/handoffs/:commandId/start | `MeetingHandoffStartRequest` | 저장된 초안의 동일 항목·실행 구성으로 명시 시작. 대상의 미전송 입력·진행 중 작업을 다시 확인 |
| POST /sessions/:id/meeting/handoffs/:commandId/cancel | — | 취소 의도를 저장하고 시작/Run 취소를 확인. 확인 실패는 uncertain으로 남겨 같은 인계에서 재확인 |
| POST /sessions/:id/meeting/handoffs/:commandId/rediscuss | `{commandId,mode}` | 종료된 결과·출처 ID를 고정해 새 대화 메시지로 보낸다. 자동 토론 없음 |
| POST /runs/explain | `{commandId, sessionId, question, modelProfile, mode, startFrom?, aside?}` | 결과 질문 Run(에이전트 하나). 세션의 프로젝트에 기록. 도구 없는 최종 답 역할로 답한다. `aside: true`는 [곁질문](features/transparent-context.md#곁질문-1)이다: `startFrom` 없이 끝난 마지막 실행까지의 차례를 읽고, 실행 목록과 대화가 이어받는 차례에서 빠지며 파일 접근을 잡지 않는다 |
| POST /sessions/:id/context-pin | `ContextPinRequest` | 같은 프로젝트의 다른 대화나 PR을 한 번 읽어 고정한 텍스트 첨부 `{attachment}`. [고정 참조](features/transparent-context.md#고정-참조) |
| POST /sessions/:id/regenerate-title | `{operationId,expectedRevision}` | 세션 모델을 이용해 제목을 정하고 `{title,revision}`을 돌려준다. 같은 작업을 다시 읽으면 원래 결과다. 빈 대화는 `TARGET_NOT_FOUND/no_messages`, 모델 미설정·생성 실패는 `MODEL_UNAVAILABLE/no_model·generation_failed`, 판 충돌은 `REVISION_CONFLICT`다. |
| GET · POST /projects/:id/tasks | 조회 또는 `{commandId,expectedRevision,name,command}` | 조회는 `{revision,tasks}`, 등록은 `{revision,task:{taskId,name,command}}`다. 명령을 재전송하면 원래 결과를 돌려준다. 사본의 작업 조회는 `candidates.projectTasks`, 명시적 시작은 기존 몸체에 `projectTaskId`를 받는다. |
| POST /projects/:id/commands | `{type:"pin_project",pinned,commandId,expectedRevision}` 또는 `{type:"remove_project",commandId,expectedRevision}` | 같은 명령의 원래 결과인 `{projectId,commandId,type,revision,pinnedAt,deletedAt}`를 읽는다. 고정과 제거는 각각 `project.meta-updated`와 `project.deleted`로 기록된다. 프로젝트 목록은 `pinnedAt`을 포함하고 제거된 프로젝트를 제외한다. |
| POST /cli/runs | `{commandId,mode,definition}` 또는 `{commandId,mode,brief,choice}` | 인증한 CLI가 일반 작업 대화에서 Run을 시작한다. 기존 시작 영수증을 사용한다. 팀 라이브러리에 새 항목을 만들지 않는다. |
| POST /runs/auto | `{schemaVersion, commandId, sessionId, brief, choice, mode, startFrom?, conversation?, references?, team?, goal?}` | 모델이 기본 템플릿을 고른 뒤 `{runId,receipt,autoRoute}`. 같은 ID·같은 내용은 재사용하고 다른 내용은 409. 선택 호출은 실행 사용량에 포함. `team: 'none' \| 'auto' \| {corralId, flow?: true}`를 주면 선택 요청 없이 대화 리드 한 명으로 시작하고 `autoRoute`는 null. none은 명시 요청 때만 부르는 helper, auto는 자동 팀 역할, corralId는 그 크루의 역할을 리드의 위임 대상으로 준다. `flow: true`면 대화 리드 없이 그 크루의 지금 revision을 요청 글을 브리프로 삼아 그대로 실행한다. 없는 크루는 `TARGET_NOT_FOUND` |
| POST /runs/auto/:commandId/cancel | `{sessionId,cancelCommandId}` | 시작 전 취소는 세션 범위의 영구 명령으로 저장하고 선택을 중단한다. 원래 시작 명령을 확인한다. 이미 시작됐으면 기존 Coordinator cancel 경로를 사용하며 `{start,cancellation}` receipt를 돌려줘 UI가 확정된 실행을 놓치지 않게 한다 |
| GET·PUT·PATCH·DELETE /projects/:id/workspace | PUT `{path}`, PATCH `{verifyCommands?}` | 작업 폴더 연결·검증 명령. Corral 데이터 안 폴더는 `CAPABILITY_DENIED`. 준비 명령의 필드는 [준비 명령](features/paddock-setup.md#계약) |
| GET …/git/commits | head?, offset=0, limit=25 | 프로젝트 workspace 또는 세션 worktree에서 `{head,commits:[{sha,subject,committedAt}],nextOffset,truncated}`. 최대 100개, 한 페이지 최대 100개. unborn HEAD는 빈 목록이다. |
| GET …/git/comparison | commit 또는 baseRef 중 하나, ignoreWhitespace=0/1, offset=0, limit=50, path?, from?, to? | 같은 범위에서 고른 커밋 또는 기준 브랜치를 비교한다. `{kind:"files",from,to,files:[{path,status,additions,deletions,binary}],nextOffset}` 또는 한 경로의 `{kind:"patch",from,to,path,patch,truncated,binary}`. 목록 한 페이지 최대 100개, 전체 메타데이터 16 MiB, 파일 패치 256 KiB다. 다음 페이지와 파일 조회에는 첫 응답의 from·to를 함께 보낸다. 바뀌면 409 REVISION_CONFLICT. |
| GET /projects/:id/workspace/git/refs · GET /sessions/:id/worktree/git/refs | offset=0, limit=50(최대 100) | 로컬에 있는 브랜치와 원격 추적 브랜치의 이름순 페이지 `{refs:[{ref,commit}],nextOffset,truncated}`. offset은 10000까지이고 조회 상한에 이어지는 ref가 있으면 truncated가 참이다. 완전한 ref 이름을 쓰고 symbolic ref는 제외한다. 원격을 읽지 않는다. |
| GET·POST·DELETE /sessions/:id/worktree | 생성할 때 선택 사항 `{baseRef}` | 연결한 Git 저장소의 선택한 브랜치에서 워크트리를 만든다. 생략하면 원본 HEAD다. ref는 refs/heads/ 또는 refs/remotes/ 아래 실제 커밋 브랜치다. 표현식은 400 SCHEMA_INVALID, 없어진 브랜치는 404 TARGET_NOT_FOUND다. 응답은 기존 필드에 `bindingId`·`copyGeneration`을 포함하며 같은 session 사본 재생성 시 generation 증가. active/uncertain reader·writer가 있는 사본 제거는 거절. 응답의 `setup`과 준비의 시작·중지는 [준비 명령](features/paddock-setup.md#계약) |
| GET /projects/:id/workspace/files · GET /sessions/:id/worktree/files | `path?` 상대 폴더 | 읽기 전용 파일 목록 `{files:[{path,bytes}],truncated}`. Git ignore 적용, 최대 500개. `.git`·`.corral`·symlink 제외. `..`·`.git`·`.corral`을 지나는 `path`는 403 `CAPABILITY_DENIED` |
| GET /projects/:id/workspace/search · GET /sessions/:id/worktree/search | `q?`(≤200자), `limit?`(1–50, 기본 20) | `@` 참조용 이름 검색 `{items:[{path,kind:'file'\|'folder'}],truncated}`. fuzzy 순위(파일명 우선), Git ignore 적용, 후보 5만 개, 내용은 읽지 않음, symlink 제외. 요청이 끊겨 취소된 검색은 409 `TARGET_TERMINAL` |
| GET /projects/:id/workspace/file · GET /sessions/:id/worktree/file | `path` 상대 파일 | `{path,content}`. content는 text/binary/too_large. UTF-8·1 MiB 제한. 원본·복사본은 등록된 scope로만 선택하며 agent read ledger·권한을 바꾸지 않음. 그 폴더에 없는 파일은 404 `TARGET_NOT_FOUND`, 보통 파일이 아닌 경로(폴더, symlink)와 `..`·`.git`·`.corral`을 지나는 경로는 403 `CAPABILITY_DENIED` |
| GET /projects/:id/workspace/git/status · GET /sessions/:id/worktree/git/status | — | `GitStatus`: 현재 `UserGitTarget`, `head`(oid/branch/upstream·ahead/behind/detached/unborn/shallow), 실제 사용자 index의 `indexHash`, staged/unstaged/untracked·rename/unmerged 목록, `truncated`, `filtersDisabled`, 읽기 전용 `branches`(local, 최대 200)·`remotes`. 원격 목록을 읽으면 `pushRemotes?: { remote: string; defaultBranch: string \| null; firstPushCommitCount: number \| null }[]`가 설정된 원격마다 하나씩 온다. 원격이 없으면 빈 배열이고 목록을 읽지 못하면 이 필드를 생략한다. 두 값의 로컬 ref 기준과 null 조건은 [워크벤치](workbench.md#읽기-전용-git-관찰)를 따른다. 최초 조회는 현재 대상을 발견하며 expected target을 받지 않음 |
| GET /projects/:id/workspace/git/diff · GET /sessions/:id/worktree/git/diff | `target` JSON, `side` staged\|unstaged\|untracked, raw 상대 `path`, `head` OID(빈 문자열은 unborn null), `indexHash` | `GitDiffRequest`의 정확한 target·HEAD/index 및 읽기 전후 기준을 확인. `GitDiff`는 원래 기준과 `filtersDisabled`, 선택적 rename `originalPath`, `kind:diff`의 before/after(text/binary/too_large/absent) 또는 `kind:unsupported`의 reason(symlink/gitlink/unmerged). 변경된 대상·HEAD/index는 409 `REVISION_CONFLICT` |
| POST /sessions/:id/worktree/git/operations | `GitWriteCommand` | 워크트리 쓰기: `stage`/`unstage`(literal 상대 `paths`), `commit`(`message`, 확인한 `staged` 목록, `runHooks`, 선택 `author`). `branch{name}`, `switch{branch}`, `fetch{remote}`, `pull{remote,branch}`(fast-forward만), `push{remote,branch,runHooks}`(force 없음). 업스트림이 없는 브랜치의 일반 push는 성공 시 그 원격의 같은 이름 브랜치를 업스트림으로 설정한다. 실패 `reason`에 `branch_in_use`·`dirty_tree`·`non_fast_forward`·`remote_unavailable` 추가. 공통 `operationId`, session `WorkspaceTarget`, `expect:{head,indexHash}`. 공통 writer 사용. 응답은 `GitOperation` receipt(`git.stage`\|`git.unstage`\|`git.commit`, state, result `applied{head,indexHash,commit?,signed?,hooksRan?}` 또는 `error{code,message,reason?}`). 기준 변경은 receipt의 `REVISION_CONFLICT`, 같은 ID·다른 내용은 409. 원본 폴더 경로는 없음 |
| GET /sessions/:id/worktree/git/ship | commitId, pushId, prId(선택) | 세션이 그 ID로 접수한 `{commit,push,pr}` 영수증 요약. 아직 없는 단계는 null, 있는 단계는 operationId·state·copyGeneration과 그 단계의 확인된 head, PR 번호·URL 또는 오류 코드·사유를 싣는다. 조회는 로컬 기록만 읽는다. |
| GET /sessions/:id/worktree/git/operations/:operationId | — | 원래 receipt. running/uncertain이고 이 host에서 진행 중이 아니면 HEAD·index를 다시 읽어 확인되는 경우에만 succeeded/failed로 정리한다. 자동 재실행 없음 |
| POST /sessions/:id/worktree/git/operations/:operationId/cancel | — | 진행 중인 Git process group(hook 포함)을 종료한다. 결과는 같은 receipt로 조회 |
| GET /sessions/:id/worktree/git/hunks | `GitHunksRequest`: diff와 같은 target JSON·head·indexHash·path, side staged\|unstaged | 워크트리의 실제 index hunk. 불변 `identity`·hunk ID·표시용 patch 또는 미지원 이유. 클라이언트 patch를 쓰기로 받지 않음 |
| GET /sessions/:id/worktree/git/sequence | — | `GitSequenceState`: 현재 대상·HEAD/index·working tree hash, merge/rebase의 identity·원래 HEAD·onto, 충돌 경로와 owner. 조회만으로 실행·소유권 해제하지 않음 |
| POST /sessions/:id/worktree/git/advanced-operations (원격 추적 ref 위로 리베이스) | 기존 rebase 명령에 `branchSource:"remote_tracking",branch:<완전한 refs/remotes 이름>,branchCommit:<확인한 커밋>` | 대상은 sequence의 선택적 `upstream:{ref,commit}` 또는 빨리 감기 실패 영수증 result의 선택적 `rebaseTarget:{ref,commit}`이다. 로컬 추적 ref가 없거나 요청한 pull의 FETCH_HEAD와 다르면 해당 영수증에 대상이 없다. 새 fetch를 하지 않는다. |
| GET /sessions/:id/worktree/git/conflict | `GitConflictRequest`: target JSON·path·head·indexHash·sequenceIdentity(빈 문자열은 null) | 고정한 상태의 base/ours/theirs/current. 텍스트·없음·binary·대용량과 미지원 이유를 구분 |
| POST /sessions/:id/worktree/git/advanced-operations | `GitHunkWrite` 또는 `GitSequenceCommand` | 명시 stage_hunks/unstage_hunks 또는 local merge/rebase/continue/abort. 기존 전체 파일 쓰기와 별도 효과 판별을 쓰지만 공통 operation/writer 원장을 공유. 모든 요청의 operation ID·target·HEAD/index를 고정하고 sequence 명령은 working tree hash·sequence identity도 요구. abort는 `confirmed:true` 필요 |
| GET /sessions/:id/worktree/git/advanced-operations/:operationId | — | 동일 ID의 `GitAdvancedOperation` receipt를 읽음. 실행/불확실 상태를 새 명령으로 재전송하지 않음 |
| POST /sessions/:id/worktree/git/advanced-operations/reconcile | `GitAdvancedReconcile`: target·operationId | 불확실 효과의 명시 재확인. 현재 상태에서 증명할 수 없는 결과는 불확실로 유지 |
| POST /sessions/:id/worktree/git/advanced-operations/:operationId/cancel | `{}` | 소유한 Git 작업의 취소 요청. 실제 효과와 정리는 같은 receipt에서 확인 |
| GET /sessions/:id/worktree/tasks | — | `{candidates:TaskCandidates, tasks:UserTaskView[]}`. 후보는 사본 최상위 `package.json` scripts와 lockfile로 고른 `packageManager`(pnpm\|yarn\|npm\|null)이며 읽기만 한다. 사본이 없으면 빈 후보다. 열린 receipt의 process group이 사라졌으면 이때 정리한다 |
| GET /sessions/:id/worktree/deployments | — | `DeploymentList`: 현재 등록 profiles와 세션 deployment receipt. 등록 목록과 과거 결과를 읽기만 함 |
| POST /sessions/:id/worktree/deployments/inspect | `DeploymentInspect` | target/profileId → `DeploymentPlan`: 환경·명령·credential 환경 변수 이름, configRevision, source commit/tree/dirty, fingerprint. 원래 source/명령/참조를 검토하며 외부 배포하지 않음 |
| POST /sessions/:id/worktree/deployments | `DeploymentStart` | operationId·target/profileId·검토 fingerprint·allowDirty. source/실행 파일/명령/credential 값을 재검증하고, 공유를 허용하지 않는 host에서는 strict writer로, 로컬 host에서는 [공유 개발 모드](workbench.md#공유-개발-모드)대로 다른 작업과 나란히 소유 process를 실행. `DeploymentView`의 phase/exitCode/cleanupConfirmed와 외부 readback은 별개이며 exit 0도 결과 미확인이면 uncertain |
| GET /sessions/:id/worktree/deployments/:operationId | — | 원래 target/plan의 `DeploymentView` 조회. 실행·결과 확인·재배포를 자동으로 하지 않음 |
| POST /sessions/:id/worktree/deployments/:operationId/check | `DeploymentAction`: `{target}` | uncertain이고 소유 프로세스 정리가 확인된 operation에 한해 등록된 결과 확인 명령 실행. 원래 command/credential fingerprint와 응답의 operation/environment/source/deployment identity를 확인. 유효한 결과만 pending/succeeded/failed로 구분하며 미확인은 uncertain 유지 |
| POST /sessions/:id/worktree/deployments/:operationId/stop | `DeploymentAction`: `{target}` | 소유 로컬 프로세스를 중지하고 정리 확인 뒤 예약 해제·terminal cancelled. 외부 배포는 취소하거나 rollback하지 않으며 외부 결과 미확인을 보존. 이후 이 operation의 앱 내 check는 실행하지 않고 대상 서비스에서 수동 확인 |
| POST /sessions/:id/worktree/search-contents | `ContentSearch` | 대상은 `WorkspaceTarget` 또는 직접 작업 대화의 `{kind:"project",id,bindingId}`다. `queryId`·한 줄 검색어·`caseSensitive`를 받아 같은 대상과 `queryId`, 일치한 파일의 SHA-256·UTF-16 범위(1부터), 읽은 수·건너뛴 수·잘림 여부를 돌려준다. 한도는 파일 500개, 파일당 1 MiB, 합계 8 MiB, 일치 200개다. HTTP 연결이 끊기면 멈춘다. 대상 선택과 결과 열기는 [파일 내용 검색](workbench.md#파일-내용-검색)을 따른다. |
| GET /sessions/:id/worktree/edit-proposals | — | 현재 세션의 저장된 변경 제안 요약. 조회는 파일을 적용하거나 uncertain 예약을 해제하지 않음 |
| POST /sessions/:id/worktree/edit-proposals | `FileEditPreview` | `replace` → `{proposals,unavailable: []}`. 안정된 requestId·exact target, 저장된 파일만 불변 before/after/hash로 검토. 32파일·합계 8 MiB, 잘린 검색·명령/파일 resource operation 자동 실행 없음. HTTP 연결 종료는 제안 계산 취소 |
| GET /sessions/:id/worktree/edit-proposals/:proposalId | — | 해당 세션의 고정된 제안 본문·hash·dismissed·operationId. 다른 사본의 제안을 현재 대상으로 승격하지 않음 |
| POST /sessions/:id/worktree/edit-proposals/:proposalId/apply | `FileEditApply` | `{operationId,target,proposalHash}`. `document.batch` 사람 owner, 전체 사전 검사와 파일별 CAS/원자 교체. 동일 ID는 기존 receipt를 반환. 응답 유실 뒤 새 ID로 재적용하지 않음 |
| POST /sessions/:id/worktree/edit-proposals/:proposalId/dismiss | `FileEditDecision` | 확인한 target/hash의 미접수 제안만 닫음. 실제 파일·이미 접수된 효과는 취소하지 않음 |
| POST /sessions/:id/worktree/edit-proposals/:proposalId/inverse | `FileEditInverse` | 확인한 원래 operation의 applied 파일이 현재 afterHash와 같을 때만 역제안을 생성. 별도 diff 검토·적용이 필요하며 자동 rollback하지 않음 |
| GET /sessions/:id/worktree/edit-operations/:operationId | — | `FileEditOperation`: 파일별 applied/unchanged/uncertain 결과. 일부 실패는 성공으로 숨기지 않고 불확실 writer를 조회만으로 풀지 않음 |
| POST /sessions/:id/worktree/edit-operations/reconcile | `FileEditReconcile` | `{target,operationId}`. 불확실 효과의 현재 파일을 명시 재확인하고 모두 before/after 중 하나로 확인됐을 때만 예약을 정리. 파일 쓰기/재실행 없음 |
| POST /sessions/:id/worktree/tasks | `TaskStart` | `operationId`, session `WorkspaceTarget`, `script`. 인간 operation `task`로 접수해 로컬 host에서는 [공유 개발 모드](workbench.md#공유-개발-모드)대로 다른 작업과 나란히 사본을 쓰고, 공유를 허용하지 않는 host에서는 writer를 수명 동안 보유하고 `<pm> run <script>`를 소유 process group으로 실행. 없는 script는 `TARGET_NOT_FOUND`, 활성 writer는 409 `RUN_ALREADY_ACTIVE`. 응답 `UserTaskView`(state, pid, exitCode, cleanupConfirmed) |
| GET /sessions/:id/worktree/tasks/:operationId/output | `offset` | `{text,nextOffset,bytes,truncated}`. 이 host에서 실행한 task의 출력만 있으며 재시작 뒤에는 빈 출력 |
| POST /sessions/:id/worktree/tasks/:operationId/stop | — | process group을 끝내고 정리를 확인한 receipt(`cancelled`, `cleanupConfirmed`). 확인하지 못하면 `uncertain`. preview(`POST /sessions/:id/previews`)의 `operationId`는 실행 중인 사용자 task도 받는다 |
| GET /sessions/:id/worktree/document | `path` 상대 파일 | 워크트리 문서 `{target,path,content,version,writable}`. target은 host의 workspace identity·project/binding/session/copyGeneration. UTF-8 ≤1MiB는 BOM 포함 text와 full SHA-256·bytes·BOM/EOL, binary/too_large는 version:null·writable:false. 새 파일 경로는 absent. 기존 원본 browse는 읽기 전용 유지 |
| POST /sessions/:id/worktree/documents | `DocumentCommand` | save/create(`baseHash:null`), rename(빈 목적지만), delete(`confirmed:true`·원본 hash·복구 checkpoint). 공통 writer와 기존 lease 사용. 접수 후 `DocumentOperation` receipt, 접수 전 잘못된 target/권한/owner는 기존 오류 코드. JSON 표현은 route별 7MiB, 실제 파일은 UTF-8 1MiB 제한 |
| GET /sessions/:id/worktree/document-operations/:operationId | — | 원래 대상과 operation ID의 receipt. pending·완료·실패 모두 상대 path/precondition/제출 hash의 intent를 보존하며 원문 text는 저장하지 않는다. 현재 사본 삭제/재생성 후에도 완료 receipt를 조회한다. 같은 ID/다른 내용은 conflict, uncertain을 자동 재실행하지 않는다 |
| GET /sessions/:id/terminals | — | 현재 target·가용 shell·사용자 터미널 목록. 워크트리가 없어도 과거 terminal 상태/중지 대상은 조회 가능 |
| POST /sessions/:id/terminals | `TerminalCreate` | target·operationId·shellId·초기 cols/rows. 공유를 허용하지 않는 host에서는 공통 writer를, 로컬 host에서는 [공유 개발 모드](workbench.md#공유-개발-모드)대로 다른 작업과 나란히 사본을 잡고, host process permit을 접수하고 starting receipt 반환. 같은 ID/같은 내용은 기존 결과, 다른 내용은 conflict |
| GET /sessions/:id/terminals/:terminalId | — | `TerminalView`: generation·state·size·lastSequence·replayAvailable·controller·선택적 stopped(중지 요청 여부)·foreground. `foreground`는 읽는 때 PTY의 앞쪽 프로세스 그룹이 셸 자신인지다: `idle`은 셸, `busy`는 셸이 띄운 다른 프로세스 그룹, `unknown`은 서버가 알 수 없음. 뒤에서 도는 작업(`&`)은 앞쪽이 아니므로 세지 않는다. 시작 중인 터미널은 셸의 identity가 아직 서지 않아 늘 `unknown`이다. Studio는 실행 중인 터미널의 탭을 닫을 때 이 값으로 물을지 정한다([세션 패널](features/session-panel.md#터미널-탭)). 앞쪽 프로세스의 이름·명령·PID와 OS PID/identity·절대 경로는 공개하지 않음 |
| POST /sessions/:id/terminals/:terminalId/control | `TerminalControllerChange` | target/generation·attachmentId·expectedGeneration·claim/release·명시 takeover. 한 controller만 입력하며 takeover는 같은 attachment에도 generation을 바꿈 |
| POST /sessions/:id/terminals/:terminalId/input | `TerminalInput` | controllerGeneration·sequence·UTF-8 ≤16KiB data. input/resize 공통 순서, 같은 최신 순서/내용만 기존 ack. 자동 stdin 재시도 없음 |
| POST /sessions/:id/terminals/:terminalId/resize | `TerminalResize` | controller의 공통 순서로 cols 2–500, rows 1–500. 성공한 resize도 output sequence에 포함 |
| POST /sessions/:id/terminals/:terminalId/stop | `TerminalIdentity` | target/generation 확인 후 OS 세션 종료 증거에 따라 상태/예약 정리. 불명확하면 uncertain 유지 |
| GET /sessions/:id/terminals/:terminalId/events | generation, after 또는 Last-Event-ID | 인증된 SSE. sequenced output/resize와 unsequenced 현재 status. 화면 detach는 구독 해제만 하며 PTY를 종료하지 않음 |
| GET /sessions/:id/worktree/removal | — | 사본 삭제 전 요약(읽기 전용): bindingId·copyGeneration·missing, 사본의 Git 변경 수(읽지 못하면 null), active/uncertain owner(사람 operation 종류), 미제출 검토 의견·planned/uncertain 쓰기 수, 끝나지 않은 Run |
| DELETE /sessions/:id/worktree?generation= | — | 사본 삭제. generation이 지금 사본과 다르면 `REVISION_CONFLICT`. owner가 있거나 폴더가 남으면 거절하고 삭제로 기록하지 않음 |
| GET /sessions/:id/changes?scope=session\|review\|run&runId= | — | 비교 범위의 from·to tree와 파일 목록(상태·줄 수·바이너리·출처·이전/이후 blob). 출처는 `managed_agent`(Corral의 마지막 적용 쓰기 그대로)·`mixed`(Corral이 바꾼 뒤 다른 쓰기가 섞임)·`external_observed`(Corral의 파일 도구가 쓰지 않음. 실행의 명령이 바꾼 파일도 여기 든다)·`unknown`(작성자를 가릴 수 없음: 결과가 불확실한 파일 쓰기가 남은 파일, `owner_unconfirmed`인 실행 구간의 파일. [공유 개발 모드](workbench.md#공유-개발-모드)). `scope=session`에 `group=run`을 주면 파일마다 `runs`와 `outsideRuns`를 싣는다([변경 검토의 실행별 묶음](features/review-run-groups.md#계약)) |
| GET /sessions/:id/changes/file?from&to&path | — | 두 tree의 파일 내용(text·binary·too_large·absent) |
| POST /sessions/:id/review/search | `ComparisonSearch` | 두 tree 사이에서 바뀐 파일의 양쪽 내용을 글자 그대로 찾는다. 한도와 응답은 [비교 검색](features/transparent-context.md#비교-검색-1) |
| GET /sessions/:id/checkpoints | — | `{checkpoints, restores}`: 세션의 `FileCheckpoint`(kind·label·target·state incomplete/ready/expired·pinned·manifestHash)와 `CheckpointRestore` 기록 |
| POST /sessions/:id/checkpoints | `CaptureCheckpoint`: checkpointId·label·target?(`working_copy`·`original`) | 고정된 수동 `FileCheckpoint`. [사본 관문](#3-오류)을 거친다 |
| POST /sessions/:id/checkpoints/pin | `{checkpointId, pinned}` | ready 체크포인트의 고정을 바꾼다(204). 없으면 404 `TARGET_NOT_FOUND` |
| POST /sessions/:id/checkpoints/prune | `{}` | ready 체크포인트 가운데 최근 50개 밖의 것을, 고정 · runtime · 복원 기록이 가리키는 것 · 30일 안의 것을 빼고 만료해 `{expired}`. [사본 관문](#3-오류)을 거친다 |
| POST /sessions/:id/checkpoints/plan | `{checkpointId, manifestHash}` | `CheckpointRestorePlan`: target·그대로 되돌려 보낼 expectedTree·targetTree·바뀌는 파일. 원본 요청의 제외 경로와 개수는 [원본 폴더의 복원 범위](execution-and-safety.md#동시성과-파일)를 따른다. 체크포인트가 ready가 아니거나 바뀌었으면 409 `REVISION_CONFLICT`. 파일을 바꾸지 않는다 |
| POST /sessions/:id/checkpoints/restore | `RestoreCheckpoint`: operationId·checkpointId·manifestHash·expectedTree | 복원 전 체크포인트를 남기고 되돌린 `CheckpointRestore` receipt(applying·applied·partial·uncertain·refused). 같은 operationId·본문은 기존 receipt, 다른 본문이나 지금 tree가 expectedTree와 다르면 409 `REVISION_CONFLICT`. [사본 관문](#3-오류)을 거친다 |
| POST /sessions/:id/hunks/preview | `HunkRequest`: from·to tree·path | `HunkSet`: patchHash와 hunk의 id·patch. 파일을 바꾸지 않는다 |
| POST /sessions/:id/hunks/plan | `HunkPlanRequest`: 미리보기의 것 + planId·patchHash·hunkIds(1–200)·action(`apply_original`·`revert_working_copy`) | 고른 hunk를 담은 체크포인트(kind `hunk_proposal`)를 만들고 `checkpoints/restore`로 적용할 `CheckpointRestorePlan`. 같은 planId에 다른 내용은 409 `REVISION_CONFLICT`. [사본 관문](#3-오류)을 거친다 |
| POST /sessions/:id/reviewed | 브리프에서는 `{baseTree, headTree, copyGeneration, readTree}`, 기존 메뉴 요청은 본문 생략 가능 | 지금 사본 전체를 읽음 기록으로 남김("읽음 기록 이후" 범위의 기준). 브리프에서 본 사본 세대·전체 비교·직전 읽음 기록이 달라졌거나 쓰기 실행이 있으면 409. 파일 검토·승인과 별개 |
| GET·POST /sessions/:id/shared-config · /trust · /revoke | GET 검토, POST `{expectedHash}` 또는 취소. `armId`로 실행 사본 선택 | [실행 내용](features/repo-config.md#execution-content-and-scope). 받아들이기는 묻지 않는 선택 동작 |
| GET /runs/:runId/registered-executions | 실행한 등록 명령과 거절한 실행의 로컬 기록 | [실행 근거](features/repo-config.md#execution-record) |
| GET·POST /sessions/:id/verifications | POST `{commandId, operationId?}` | 검증 명령 실행(202)과 결과 목록. `stale`은 실행 tree가 현재 사본과 다름, `configChanged`는 그 검사의 등록 명령 정의가 지금과 다르거나 삭제됨(다른 검사 변경은 제외) |
| GET /sessions/:id/file-operations | — | broker가 한 파일 쓰기 기록(planned·applied·failed·uncertain) |
| GET·POST /sessions/:id/comments, PATCH …/comments/:commentId | `{from, to, path, side, startLine, endLine, quote, body}` / `{state}` | 두 tree에 묶인 검토 의견. 초안만 지울 수 있음 |
| POST /sessions/:id/feedback/text, POST /sessions/:id/feedback | `{commentIds}` / 보낸 결과 | 의견 묶음의 본문과, 지시·새 Run으로 보낸 기록 |
| GET·POST /sessions/:id/decisions | `{from, to, decision, note}` | 승인·수정 요청. 워크트리가 바뀌면 `stale`. Studio는 정확한 from/to가 같은 판단만 현재 비교의 판단으로 표시 |
| GET /sessions/:id/integration-plan?decisionId= | — | 파일별 apply·skip·conflict |
| GET /sessions/:id/runs/:runId/result-bundle | — | [끝난 요청의 결과 묶음](features/proof-brief.md#끝난-요청의-결과-묶음) |
| GET /sessions/:id/runs/:runId/checks/:verificationId/changes | 선택적 `path` | [검사가 끝난 뒤 실행 종료까지의 변경](features/proof-brief.md#검사-뒤-변경) |
| GET /sessions/:id/integration-plan[?runId=R] | — | 승인 전 [사본 전체 계획](#실행-범위의-원본-반영) |
| POST /sessions/:id/integrations · GET /sessions/:id/integrations/:operationId | 실행 범위 명령 / — | 한 번에 승인·반영하고 같은 작업 ID로 결과를 읽음 |
| GET·POST /sessions/:id/integrations, POST …/:integrationId/revert | `{decisionId}` | 원본 폴더 반영·되돌리기, 파일별 결과 |
| GET /inbox · GET /projects/:id/inbox | — | [확인 필요](features/inbox.md) 행의 전역 목록 또는 프로젝트 부분집합. 각 행은 `projectId, sessionId, sessionTitle, kind, runId, detail`을 가진다. decision은 runId와 일시정지일 때만 detail='paused', uncertain_write는 detail에 십진 건수, uncertain_terminal만 terminalId를 담는다. 그 밖의 runId·detail은 null이다. |
| GET /projects/:projectId/experience-candidates | `includeDismissed=1` 선택 | [프로젝트 경험 후보](features/harness-diff.md#project-experience-candidates)를 `ExperienceCandidate[]`로 돌려준다. 기본값은 활성 후보만이다. |
| POST /projects/:projectId/experience-candidates/:candidateId/dismiss · /restore | — | 해당 후보를 숨기거나 복원하고 변경한 후보를 반환한다. 다른 프로젝트나 없는 후보는 404다. |
| POST /sessions/:sessionId/harness-proposals | `CreateProposal` | [하네스 제안](features/harness-diff.md) 초안을 만든다. `experience`의 `candidateId`와 `runId`가 해당 대화의 활성 근거와 맞지 않으면 404다. |
| GET /projects/:id/session-evidence | — | 보관하지 않은 세션마다 가장 최근 검사·검토 판단·반영 기록의 요약. 읽기 전용이며 필드와 규칙은 [세션 증거 요약](features/session-evidence.md)이 정한다. 요청 본문·경로·검사 출력·판단 메모를 담지 않는다. |
| POST /projects | `{name, description?}` | 폴더 없는 새 프로젝트(이름 1–80자, 같은 이름 허용) |
| PATCH /projects/:id | `{name?, description?, archived?, expectedRevision}` | 이름·설명·보관. 다른 revision `REVISION_CONFLICT`, 기본 프로젝트 보관·빈 이름 `SCHEMA_INVALID` |
| DELETE /corrals/:id | — | 저장 정의 삭제. 이미 시작한 Run의 snapshot에는 영향 없음 |

Git 읽기의 target은 `{kind:project,hostId,projectId,bindingId}` 또는 `{kind:session,...WorkspaceTarget}`이며 서버의 기존 binding·canonical root·generation 검증과 HTTP 인증을 사용한다. `indexHash`는 해당 대상의 `ls-files --stage -z` 출력 hash이고 index가 없으면 빈 출력 hash다. status 출력 64MiB·목록 2,000개와 본문 1MiB 한도를 적용하며 초과·실패를 clean으로 표시하지 않는다. 공백·한글·개행을 포함한 path는 URLSearchParams와 NUL machine format으로 보존한다. 읽기는 operation 원장 접수·writer 예약·index 변경을 하지 않고 hooks/filter/textconv/extdiff/fsmonitor/lazy fetch를 실행하지 않는다. configured filters가 있으면 `filtersDisabled:true`로 변환 전 원문임을 표시한다. submodule은 gitlink 변경만 관찰하고 내부 dirty 상태를 조사하지 않는다. refresh에서 target이 바뀌면 선택을 해제하며 이전 diff를 새 대상으로 자동 재시도하지 않는다. 기존 내부 snapshot helper와 워크트리 Git 쓰기 실행 허가는 이 API와 별개다. 타입 정본은 `packages/contracts/src/user-git.ts`다.

P8 입력·기록 주소. 문서 도구에는 이 주소에서 받은 ID만 전달하며 로컬 경로나 원시 URL을 전달하지 않는다.

| Method/path | 요청 | 응답·효과 |
|---|---|---|
| GET /documents | — | 등록 입력의 ID, 종류, 제목, MIME, 바이트 수. 원문·원시 URL 없음 |
| POST /documents/import | `{title,mimeType,text}` 또는 `{url}` | `text/plain`·`text/markdown` 문서를 불변 `documentId`로 저장하거나 공개 HTTPS DNS를 확인하고 `sourceId`로 등록. 중복 입력은 같은 ID |
| POST /runs/:id/export | `{privateTranscript?:boolean}` | 기본은 원문 없는 공개 요약. 명시적 `true`는 현재 최종 결과 본문·일반 대화 차례·관계 메타데이터를 포함한 비공개 bundle(format 3). 해제된 본문·내부 컨텍스트는 `unavailableBodyRefs`에 명시 |
| POST /history/import | archive | 검증한 읽기 전용 기록. 실행·effect 재전송·현재 workspace 기록 삽입 없음 |

`POST /session`은 기존 204 응답과 함께 `x-corral-csrf` 헤더도 반환한다. 그 외 API 변경 요청은 세션 cookie, 허용 Origin, 세션 CSRF token을 모두 요구한다. API query string의 credential 키 이름은 거절하며 값은 오류에 반영하지 않는다. 요청 본문은 2 MiB(초과 413), 요청 머리글은 Node HTTP 서버의 한도(초과 431)이며 431의 본문도 다른 오류와 같은 `{error:{code:"SCHEMA_INVALID",message}}`다. 등록 문서는 건당 UTF-8 1 MiB, 직접 가져온 텍스트 문서는 작업공간 합계 32 MiB·1,000개로 제한한다. 공개 웹 주소와 웹에서 수집한 불변 문서·원문은 이 합계에서 제외한다. 로컬 서버 전체에서 일반 읽기는 분당 1,200회, 변경은 bootstrap을 포함해 분당 120회, 동시 SSE는 16개까지 허용한다. 유효한 세션 쿠키로 보내는 프로젝트·크루·실행·대화 목록, 대화 상세와 분류, 프로젝트 인박스, 종료 확인이 필요한 터미널 목록 GET은 별도의 탐색 한도인 분당 3,000회를 함께 쓴다. 같은 경로의 미인증 읽기와 HEAD는 일반 읽기 한도를 쓴다. 한도를 넘으면 429다.

Studio 클라이언트가 프로젝트·대화·워크트리 등의 목록과 상세를 GET으로 탐색할 때, 연결 설정 객체와 전송 함수, 주소(쿼리 포함), 요청 헤더가 모두 같으면 동시에 요청한 유한한 JSON 응답을 한 번만 읽는다. 각 호출은 자기 결과나 오류를 받는다. 마지막 호출이 취소되면 전송을 중단하고, 응답이 끝난 뒤 다시 읽으면 새로 요청한다. 변경 요청과 이벤트·바이너리 스트림은 개별 전송한다.

`read_document`는 `{documentId}` 또는 `{sourceId}`만 받는다. URL 읽기는 live Run에서만 실행하며 각 연결·redirect에서 모든 DNS 주소를 검사하고 검사한 IP로 연결을 고정한다. HTTPS 443·정상 TLS 인증서·최대 3회 redirect·전체 30초·1 MiB·UTF-8 text/Markdown 및 아래의 HTML 본문 추출만 허용한다. 압축 응답·사설/특수 주소·URL 자격 증명은 거절한다. 원격 본문도 불변 documentId로 저장한다.

`search`는 `{query,provider?:"corpus"|"web",limit?:1..10}`이며 등록 문서 검색이 기본이다. `query`는 공백을 뺀 1~500자, `limit`의 기본값은 5다. [공개 웹만 허용한 대화 역할](features/web-research.md)은 `webSourcesOnly`로 표시한다. 이 역할의 모델에는 `provider`를 노출하지 않고 웹 검색만 실행하며 `read_document`는 같은 실행에서 검색한 `sourceId`와 선택적인 `offset`만 받는다. 처음 읽은 불변 문서를 사용해 본문을 최대 8,192자씩 돌려준다. 남은 내용이 있으면 같은 출처에 사용할 `nextOffset`을 제공한다. 위치는 0부터 센 유니코드 문자 단위다. 공개 검색은 live Run과 서버의 명시적 활성화가 필요하다. 기본 검색 횟수에는 상한이 없다. 운영자가 `--search-request-limit`에 양의 안전한 정수를 명시한 경우에만 서버를 시작한 뒤 실행한 검색 수(실패 포함)를 제한한다. 검색 결과는 검증한 `sourceId`, 제목, 출처 호스트, 경로(최대 160자), 페이지 번호가 있으면 그 번호, 짧은 발췌로 반환한다. 다른 쿼리 값은 발췌 경로에 넣지 않는다.

모델 로그인 주소. 응답은 상태와 만료만 담고 token·키·콜백 주소는 담지 않는다.

| Method/path | 요청 | 응답·효과 |
|---|---|---|
| GET /model-profiles | — | 이름 있는 프로필과 연결된 공급자의 모델. 항목마다 profileId, `source`(`profile`·`connection`), provider, modelId, modelName, available, reasoning, contextWindow, maxOutputTokens, method(`oauth`·`api_key`·null), keyConfigured. 연결에서 온 모델의 profileId 규칙은 [모델 연결](features/model-connections.md#모델-참조) |
| GET /model-auth | — | 연결된 provider와 프로필·endpoint가 쓰는 provider별 signedIn, method, subscription, expiresAt, `signInFailed`(저장된 로그인으로 마지막에 토큰을 얻지 못함), `modelCount`(쓸 수 있는 모델 수, 연결되지 않았으면 0), endpoint의 마지막 모델 가져오기 `modelFetch`(`kind`, HTTP `status` 또는 null, `fetchedAt`; 내장 provider와 가져온 적 없는 endpoint는 null), 진행 중 login(state·authUrl·`userCode`·error). `userCode`는 기기 코드 방식 로그인에서 사람이 공급자 화면에 넣는 코드이고 그 밖에는 null |
| PUT /model-auth/:provider/api-key | `{key, revision?}` | Pi가 아는 provider 또는 등록 endpoint에 키 저장. endpoint면 저장 뒤 모델 목록을 가져온다. 모르는 provider는 `TARGET_NOT_FOUND`. 키만으로는 연결되지 않는 provider(계정 ID가 더 필요한 경우)는 저장하지 않고 `COMMAND_NOT_SUPPORTED`. optional config revision 불일치 시 `REVISION_CONFLICT`; 응답은 인증 상태만 포함 |
| POST /model-auth/:provider/login | — | 202. Pi가 아는 provider의 자체 로그인 시작. 사용자가 여는 authUrl을 돌려준다. 모르는 provider는 `TARGET_NOT_FOUND` |
| POST /model-auth/:provider/models/refresh | `{revision}` | 등록된 endpoint의 `/models`에서 모델 목록을 다시 가져온다. 추론·redirect 없음. origin-bound 키만 사용. `kind`, HTTP `status`, `fetchedAt`, `modelCount` 반환. 다른 revision과, 도중에 그 endpoint의 주소·인증 방식이나 자격 증명이 바뀐 늦은 결과는 `REVISION_CONFLICT`, 모르는 provider는 `TARGET_NOT_FOUND`, endpoint가 아닌 provider는 `COMMAND_NOT_SUPPORTED`. 한도와 규칙은 [모델 연결](features/model-connections.md#엔드포인트-모델-가져오기) |
| POST /model-auth/:provider/login/callback | `{url}` | 브라우저의 최종 redirect 주소(자동 콜백이 닿지 않을 때) |
| DELETE /model-auth/:provider/login | — | 진행 중 로그인 취소 |
| DELETE /model-auth/:provider | — | 로그아웃. 저장한 자격 증명 삭제. 설정에서 지운 endpoint의 남은 키도 지운다. provider도 저장된 자격 증명도 없으면 `TARGET_NOT_FOUND` |

로컬 AI 설치. 설치 규칙은 [로컬 AI](features/local-intelligence.md)가 정한다. 로컬 AI가 없는 서버도 GET /local-ai에는 번들의 release·모델 이름과 state `unsupported`를 돌려주고, 설치와 취소는 403 `CAPABILITY_DENIED`다.

| Method/path | 요청 | 응답·효과 |
|---|---|---|
| GET /local-ai | — | release, models(`{meeting}`: 번들이 설치하는 회의 분석 모델의 표시 이름), state(`unsupported`·`missing`·`stale`·`installing`·`idle`·`starting`·`ready`·`error`), downloadBytes(이 환경에서 내려받을 전체 크기, 쓸 수 없으면 null), progress(설치 중 `{received,total}`, 아니면 null), error(마지막 설치 실패나 엔진 오류의 이유, 없으면 null), device(`{requested, actual}`: requested는 `cpu`·`gpu`·`auto`, actual은 준비된 엔진의 `cpu`·`gpu` 또는 null) |
| PUT /local-ai/device | `{device}` `cpu`·`gpu`·`auto` | 회의 분석 엔진의 장치를 저장하고 실행 중인 헬퍼를 끝낸다. 다음 계산이 그 규칙으로 헬퍼를 시작한다. 계산 중에 다른 장치로 바꾸면 409 `RESOURCE_CAPACITY`이며 저장된 장치와 헬퍼는 그대로다([로컬 AI](features/local-intelligence.md)). 응답은 GET /local-ai와 같다. 다른 값은 400 `SCHEMA_INVALID`. 쓸 수 없는 환경과 로컬 AI가 없는 서버는 403 `CAPABILITY_DENIED` |
| POST /local-ai/install | — | 202. 설치를 시작하고 상태를 돌려준다. 진행 중이면 같은 설치, 이미 설치됐으면 현재 상태. 쓸 수 없는 환경은 403 `CAPABILITY_DENIED` |
| DELETE /local-ai/install | — | 진행 중인 설치를 취소하고, 부분 파일을 지운 뒤의 상태를 돌려준다. 설치된 번들은 지우지 않는다 |
| DELETE /local-ai | — | 회의 분석 번들만 제거한다. 규칙은 [로컬 AI](features/local-intelligence.md). 이미 없으면 설치 안 됨. 설치 중·계산 중은 409 `RESOURCE_CAPACITY`이며 파일과 헬퍼는 그대로다. 쓸 수 없는 환경과 로컬 AI가 없는 서버는 403 `CAPABILITY_DENIED`. 응답은 GET /local-ai와 같다 |

SSE는 영속 이벤트(`event: domain`, `id: runSeq`) 외에 모델 출력 조각을 `event: stream`으로 보낸다. 이 frame에는 id가 없어 재접속 cursor를 움직이지 않고, 저장하지 않으며, 나중에 연결한 구독자에게 다시 보내지 않는다. live 실행 전에 로그인이 없으면 `POST /runs`는 403 `CAPABILITY_DENIED`다.

`POST /runs`는 `CreateRunRequest`만 받는다(정의 본문을 직접 보내면 400). 같은 commandId의 재전송은 200과 처음 receipt, 새 Run은 201이다. 두 번째 활성 Run은 409 `RUN_ALREADY_ACTIVE`다. `PUT /corrals/:id`는 `If-Match`에 기준 definition revision이 없으면 400, 다르면 409 `REVISION_CONFLICT`다. 명령 응답의 HTTP 상태는 receipt를 따른다: 거절은 오류 코드의 상태, `accepted`·`queued`는 202, 그 밖은 200이다.

SSE event는 `id: runSeq`, `event: domain`을 가진다. SnapshotSeq 이하 event는 재적용하지 않는다. Last-Event-ID와 after가 충돌하면 서버 계약으로 하나를 선택하고 오류/우선순위를 문서화한다. 첫 구현은 Last-Event-ID가 유효하면 우선한다. 범위 밖 cursor·다른 Run cursor는 400이다.

### 실행 범위의 원본 반영

1. 인증된 `GET /api/v1/sessions/:id/integration-plan?runId=R`은 `{scope:{kind:'whole_copy',runId},target,sourceIdentity,original,baseline,copyTree,originalsHash,planDigest,files}`를 돌려준다. target은 WorkspaceTarget, sourceIdentity는 등록된 사본 폴더의 불투명한 식별자, original은 같은 host·project·binding에 등록한 canonical 폴더의 불투명한 identity다. baseline은 확인된 공통 Git tree다. 부모에게 물려받은 비교 tree와 원본의 공통 기준은 구별한다. 이전에 이 계보에서 반영·되돌리기를 확인한 파일은 실제 마감 상태를 다음 기준으로 쓴다. 원본에만 생긴 변경은 후보가 아니다. runId를 생략하면 현재 워크트리의 같은 계획을 반환하며 scope는 {kind:'whole_copy'}다. 완료된 실행이 없어도 된다. 이 계획에서 현재 사본의 실행은 earlier, 부모 사본의 실행은 inherited다. 원본·사본 식별, 계보, 충돌, 쓰기 예약과 동의 검사는 같다.
2. 파일 행은 `{path,action:'write'|'delete',baseline,before,after,outcome:'apply'|'skip'|'conflict',reason,origins}`다. 상태는 종류·일반 파일 바이트 SHA-256·Git 실행 모드, 없거나 지원하지 않는 종류는 별도로 표시한다. 원본은 디스크의 바이트 그대로, Git tree 쪽(baseline·after)은 원본 폴더에 체크아웃할 형태(줄 끝 변환 등 Git 내장 변환)로 비교한다. 이 변환에서 저장소가 정한 clean·smudge·process 필터는 실행하지 않는다. 원본이 원하는 결과와 같으면 skip, 검증한 기준과 같으면 apply, 기준 미확인·서로 다른 변경·링크 등은 conflict다. 원본 파일시스템에서 같은 파일에 닿는 서로 다른 경로(대소문자 구분이 없는 폴더에서 대소문자만 바꾼 이름 등)는 묶음 전체를 unsupported conflict로 두고 어느 쪽도 쓰거나 지우지 않는다. origins에는 관찰된 실행 각각의 ID와 선택한 실행과의 관계(selected/earlier/later/inherited), 관찰된 outside_run 구간 또는 unknown을 담는다. 사람 편집·복원은 해당 경로와 전후가 일치하는 확정 기록이 있을 때만 표시한다.
3. 원본 상태들의 originalsHash와 전체 계획의 planDigest는 경로 바이트순으로 정렬한 canonical JSON의 SHA-256이다. planDigest는 scope, 양쪽 대상 identity, 공통 기준과 파일별 기준·동작·전후·출처, copyTree를 포함한다. `POST /api/v1/sessions/:id/integrations`는 `{operationId,scope,target,copyTree,originalsHash,planDigest}`를 받는다. 두 쓰기 대상을 마감까지 예약하고 계획을 다시 계산한다. 비교·출처가 달라지거나 접수 전에 연결을 끊으면 동의와 쓰기 전에 거절한다. 충돌만 있는 계획도 충돌 영수증을 남길 수 있다. 빈 계획과 이미 일치하는 계획만 nothing_to_apply이다.
4. 정규화한 요청 지문, 사람의 승인, 보인 계획을 한 트랜잭션에 남긴 뒤 원본 체크포인트를 확보한다. 고정한 tree에서 체크아웃 형태의 바이트를 읽고 각 파일의 종류·내용·실행 비트를 쓰기 직전에 확인한다. 새 파일은 이미 존재하는 파일을 교체하지 않는 방식으로 설치한다. 외부 편집이 이 재확인과 기존 파일 교체 사이에 일어나는 구간은 보호 범위 밖이다. 각 파일의 쓰기 시도와 확인을 따로 기록한다.
5. 최초 접수는 201, 같은 ID와 본문의 재전송 및 `GET /sessions/:id/integrations/:operationId`는 200과 원래 영수증을 반환한다. 소속과 원래 요청 지문을 먼저 확인한다. 접수 후 연결을 끊어도 작업은 끝까지 마감한다. 영수증은 `{operationId,integrationId,approval:{decisionId,approvedAt,...plan},beforeCheckpointId,state,files}`다. state는 applying/applied/partial/conflict/failed/uncertain, 파일 outcome은 pending/unattempted/applied/skipped/conflict/failed/uncertain이다. 체크포인트 실패는 unattempted/checkpoint_failed, 확정 쓰기 실패는 failed/write_failed, 시도 후 마감 실패는 uncertain/interrupted다. 재시작 뒤에도 일치하는 바이트로 성공을 추정하거나 다시 쓰지 않는다. `GET /sessions/:id/integrations` 목록에서 이 명령으로 만든 행은 실행의 runId를 담고, 실행을 고르지 않은 반영은 null이다.
6. `POST /sessions/:id/integrations/:operationId/revert`는 독립된 `{integrationId,state,files}` 되돌리기 결과를 남긴다. 확인된 applied 행만 골라 사후 상태를 다시 검사한 뒤 실제 원본 preimage를 복원한다. 일부 되돌리기에서 남긴 경로는 다음 계획에 포함한다. 원본과 사본이 다르고 원본의 변경을 안전하게 반영할 수 없으면 original_changed 충돌로 보존한다. 외부 편집과 불확실한 파일은 보존한다. 확정된 applied 파일이 하나도 없으면 nothing_to_revert다. `GET /sessions/:id/integrations/:operationId/revert`로 되돌리기 결과를 다시 읽어도 원래 동의·반영 영수증은 그대로다. 아직 되돌리지 않은 반영은 200과 null이다. 하나 이상의 파일을 되돌렸다고 확인한 마감에서 그 반영으로 생긴 승인만 철회한다. 되돌리기 영수증의 approval은 {withdrawnDecisionId,priorDecision,effectiveDecision}이다. priorDecision은 해당 승인 전의 유효한 판단({decisionId,decision}) 또는 null이고, effectiveDecision은 철회 뒤의 판단 또는 null이다. 그사이 사람이 새로 판단했으면 그 판단이 우선한다. 복원이 확인된 파일이 없으면 승인을 철회하지 않고 이 필드를 생략한다. 같은 되돌리기를 다시 요청하면 기록한 결과를 읽는다.
7. `POST /sessions/:id/decisions`의 runId와 expectedCopyGeneration은 승인만 한 비교를 고정한다. 이 판단, 대화의 실행 권한, 저장소 내용 검토는 반영 명령을 승인하지 않는다. 기존 decisionId 방식의 세션 전체 승인·반영은 기존 계약을 따른다.

| HTTP · error.code | 조건과 다음 행동 |
| --- | --- |
| 400 SCHEMA_INVALID | 잘못된 본문·두 범위를 섞은 query. 요청을 고친다. |
| 404 TARGET_NOT_FOUND | 세션에 속하지 않는 Run·영수증. 세션의 기록을 다시 읽는다. 분실 응답의 ID가 아직 없으면 같은 본문·ID로 재전송한다. |
| 403 CAPABILITY_DENIED | 쓰기 권한이 없거나 직접 모드·읽기 전용 PR 사본이다. 원래 대상과 권한을 확인한다. |
| 409 RUN_ALREADY_ACTIVE | 실행 결과가 아직 없거나 쓰기 대상이 사용 중이다. 기존 owner가 있으면 그 상태를 읽고 끝난 뒤 계획을 확인한다. |
| 409 REVISION_CONFLICT | reason은 copy_changed, original_changed, snapshot_unavailable, nothing_to_apply, nothing_to_revert, scope_mismatch 중 하나다. 대상·계획을 다시 읽고 변경 범위를 확인한다. 기록이 없는 과거 tree를 현재 tree로 대체하지 않는다. 이미 같으면 끝이다. |
| 409 TARGET_TERMINAL | 동의를 기록하기 전에 요청을 취소했다. 연결이 끊겼다면 같은 ID의 영수증으로 접수 여부를 확인한다. |
| 409 IDEMPOTENCY_CONFLICT | 같은 ID를 다른 요청에 썼다. 기존 영수증을 읽고 다른 동의에는 새 ID를 쓴다. |
| 503 STORAGE_UNAVAILABLE | 접수 확정 여부를 알 수 없다. 같은 ID로 영수증을 확인한다. 접수 뒤 확정한 파일 실패·충돌은 위 영수증의 결과다. |

### 커밋 메시지 제안

Worktree Git 상태의 `commitMessageModelReady`는 보관하지 않은 대화의 선택 모델을 현재 연결·실행 설정으로 쓸 수 있는지 나타내는 불리언이다. 원본 폴더 상태에서는 생략한다. 메시지가 있으면 기존 커밋 명령을 쓴다. 메시지가 비고 커밋 조건과 이 값이 맞으면 인증된 `POST /api/v1/sessions/:id/worktree/git/commit-message-proposal`에 `{operationId,target:WorkspaceTarget,expect:{head,indexHash}}`를 보낸다. 성공은 200과 `{operationId,target,expect,message}`다. 제안 시점과 답이 왔을 때 사본 세대·HEAD·semantic index hash를 확인한다. 커밋에는 별도의 작업 ID와 제안의 target·expect, 검토한 staged 목록과 메시지를 넣는다. 사이에 stage가 바뀌면 기존 커밋 명령이 거절한다.

모델 입력에는 실제 index의 staged 변경만 쓴다. 변경 파일 이름과 줄 수는 UTF-8 6,000바이트 안에서 행 단위로 싣고, 넘친 행 수와 전체 통계를 알린다. patch는 UTF-8 40,000바이트 이내, 최대 24개 파일이다. 이 한도를 넘거나 비교할 텍스트 blob이 1 MiB를 넘으면 파일 목록·통계만 보낸다. 바이너리·링크·서브모듈은 내용 없이 표시한다. 비교 검색의 민감한 파일명 규칙을 이름 변경 양쪽에 적용해 해당 이름과 내용을 모두 제외하고, 경로와 자격 증명은 모델에 보내기 전에 가린다. HTTP·HTTPS URL의 사용자명과 비밀번호도 파일명·patch·응답에서 가린 뒤 전송하거나 저장한다. 미추적 파일과 stage되지 않은 편집을 보내지 않는다. 모델 출력 한도는 512토큰이다. 제안은 72자 이내 제목과 선택 본문이며 메시지 전체는 2,048자(UTF-16 코드 단위) 이내다. 모델의 기존 draft 요청 이력에 시도와 사용량만 남긴다. patch·파일 목록·생성문은 공개 이벤트나 내보내기에 넣지 않는다.

동일 operationId와 같은 요청은 진행 중인 제안을 공유하고 완료되면 기록된 결과를 돌려준다. 재전송이 모델 요청을 추가하지 않는다. 한 요청 안의 제공자 재시도와 사용량 측정은 [모델 런타임](llm-runtime.md)의 규칙을 따른다. 다른 요청에 같은 ID를 재사용하면 409 `REVISION_CONFLICT`다. 최초 요청의 연결을 중단하면 생성을 취소하고 늦은 답을 폐기한다. 같은 ID로 취소된 제안을 재생성하지 않는다. 사본의 쓰기 잠금은 모델을 기다리는 동안 잡지 않는다. 대화를 삭제하면 그 대화의 제안문과 요청 기록을 지운다. 나중에 도착한 답이 기록을 되살릴 수 없다.

| 오류 | 다음 행동 |
| --- | --- |
| 502 `MODEL_UNAVAILABLE` | reason이 `no_model`이면 모델 연결·선택을 확인한다. `generation_failed`이면 모델 호출에서 쓸 수 있는 제안을 받지 못했다. 시도에 사용량이 들 수 있으며, 직접 입력하거나 사람이 새 ID로 다시 제안한다. |
| 409 `REQUEST_OUTCOME_UNKNOWN` | 제공자 요청이 처리됐는지 또는 서버 중단 전에 접수한 제안의 결과를 확인할 수 없다. 같은 ID를 다시 보내도 추가 모델 호출 없이 미확인 결과를 읽으며 직접 입력할 수 있다. |
| 409 `TARGET_TERMINAL` | 취소했거나 보관된 대화다. 늦은 제안을 버린다. |
| 409 `REVISION_CONFLICT` | 대상·HEAD·index가 바뀌었거나 stage된 것이 없다. 현재 Git 상태를 다시 읽고 새 제안 여부를 결정한다. |
| 403 `CAPABILITY_DENIED` | 미해결 충돌·민감 파일만 있어 제안할 수 없다. 변경을 검토하거나 메시지를 직접 쓴다. |
| 400 `SCHEMA_INVALID` · 404 `TARGET_NOT_FOUND` · 503 `STORAGE_UNAVAILABLE` | 각각 요청 형식, 대화·사본, 같은 작업 ID의 접수 결과를 확인한다. |

### 대화 정리·검색과 작업공간 조회

- `GET /sessions?view=sidebar`는 프로젝트를 넘기지 않아도 현재 프로젝트 목록의 보관하지 않은 대화마다 `{ sessionId, revision, readState, collaborationStatus? }`를 한 번에 반환한다. `projectId`를 함께 주면 그 프로젝트만 읽는다. 협업의 `collaborationStatus`는 대화 탐색용 목록과 프로젝트 세션 목록에서 같은 [표시 상태](features/presence.md)를 준다. 일반 세션 목록과 단건 조회는 `readState: { openedAt, seenRunId, latestRunId, unread }`를 함께 준다. `POST /sessions/:id/opened`는 화면이 보고 있는 완료 Run을 `{ throughRunId }`로 받아 그 대화의 읽음 기준을 앞으로 옮긴다. `null`은 방문만 기록한다. 응답은 갱신한 읽음 상태다. 대화나 해당 대화의 완료 Run을 찾을 수 없으면 `TARGET_NOT_FOUND`다.
- `POST /sessions/:id/unread { throughRunId }`는 지정한 같은 대화의 성공·실패를 다시 읽지 않음으로 표시한다. 이전 방문 시각을 유지하며 `SessionReadState`를 반환한다.
- [협업 답변](features/meeting-whiteboard-plan.md#협업-답변)에서 실행 전에 거절된 실패는 해당 위치의 Run ID를 `null`로 두고 `seenRoundId` 또는 `latestRoundId`에 질문 ID를 준다. 이 항목에 대한 읽음과 읽지 않음 요청은 `{ throughRoundId }`를 사용한다. 유효하지 않은 본문은 `SCHEMA_INVALID`, 대화나 해당 완료를 찾을 수 없으면 `TARGET_NOT_FOUND`다.
- `PATCH /sessions/:id`로 정리한 대화를 고정하면 같은 revision 변경에서 `triage.settled=false`가 되고 이전 정리의 근거와 시각을 보존한다. `pinned=1`과 `triage_json`의 `settled=true`가 함께 남은 기록도 단건과 목록 모두 같은 고정·활성 상태로 정규화한다. 보관 상태는 바꾸지 않는다.
- 고정한 동안 `refreshObserved`는 자동 정리를 적용하지 않는다. 고정 전과 고정 중에 관측한 근거가 고정을 풀자마자 다시 정리하는 근거가 되지 않도록 활동 시각(`triage_watermark`), 활동 순번(`triage_activity_watermark`), 정리 근거 시각(`triage_evidence_at`)의 기준점을 유지하거나 앞으로 옮긴다. 고정을 푼 뒤의 새 근거는 판정 대상이다.
- `PATCH /sessions/:id/triage { settled, expectedRevision }`는 목록 표시 상태를 바꾼다. `settled=true`이면 같은 변경에서 `pinned=false`가 된다. 새로 정리한 응답에는 `undoRevision`이 있다. `POST /sessions/:id/triage/undo { expectedRevision }`는 현재 revision이 그 `undoRevision`과 일치할 때만 직전의 고정 여부, 정리 상태와 위 세 기준점을 모두 복원하고 `{ revision, triage }`를 반환한다. 앞서 표시 상태가 없었다면 `triage`는 null이다. 더 이상 되돌릴 수 없으면 `REVISION_CONFLICT`다. 세션 조회에는 정리와 최근 복귀의 근거·시각이 남는다. 원본 반영을 되돌려 자동 정리의 승인 근거가 사라지고 다른 유효한 근거도 없으면, `triage.settled`는 `false`, `triage.resurfaced.reason`은 `proof_withdrawn`이다. [세션 목록과 검색](workbench.md#세션-목록과-검색)
- `GET /settings/run-notifications`는 `{ mode, revision }`, 같은 경로의 `PUT { mode, expectedRevision }`은 갱신한 값을 반환한다. 오래된 판은 `REVISION_CONFLICT`다.
- `GET /notifications/run-completions[?after=<cursor>]`는 `{ mode, cursor, facts: [{ sessionId, runId, outcome }] }`를 반환한다. 실행 전 거절로 끝난 협업은 `{ sessionId, runId: null, roundId, outcome: "failed" }`로 한 번 알린다. 첫 읽기는 기준점만 주며, 꺼진 동안에도 기준은 나아간다. 호출자는 커서를 불투명한 문자열로 받아 다음 조회에 그대로 보낸다. 기준은 마지막 완료 시각과 그 시각에 본 이벤트 ID들이므로 최근 대화가 삭제되어도 같은 시각의 다른 완료를 놓치지 않는다. [시스템 알림](desktop-contract.md#시스템-알림)
- 같은 완료 조회에 `?inApp=1`을 지정하면 응답에 `facts`와 같은 항목 형식의 `inAppFacts` 배열을 더한다. 첫 조회는 빈 배열과 커서를 준다. 이후 `?after=<cursor>&inApp=1`의 `inAppFacts`는 호출자가 보낸 커서 뒤의 완료를 `notification_mode`와 `notification_after`에 관계없이 담는다. `mode`가 `off`여서 `facts`가 비어도 새 완료는 여기에 실린다. 두 배열은 다음 조회의 커서를 공유한다. 지정 여부로 `facts`의 범위는 바뀌지 않으며 지정하지 않으면 `inAppFacts` 필드는 없다. [앱 내 알림](features/in-app-notifications.md)
- `GET /projects/:id/session-triage`는 보관하지 않은 대화의 정리 및 활성 복귀 이력을 대화 ID·revision·활동 시각과 함께 조회한다. 프로젝트 대화 탭은 기존 확인 필요 갱신 주기에 이 조회를 읽는다.
- `GET /sessions/triage`는 활성 프로젝트 전체에서 같은 정보를 조회한다. 사이드바는 기존 실행 목록 갱신 주기에 이 조회를 읽는다.
- `POST /sessions/search`의 세션 결과는 일치한 브랜치 또는 PR 번호를 표시할 메타데이터를 반환한다. copy generation과 마지막 Git 브랜치 관측, 연결된 PR의 번호와 URL 변경을 색인에 반영한다.
- `GET /projects/:id/worktree-candidates`는 프로젝트 Worktree의 대화 ID·이름, 마지막으로 관측한 브랜치, copy generation, 회수 가능 여부와 보호 이유를 읽는다. [사본 삭제 요약](#1-명령과-조회)을 사용하며 워크트리 제거는 Git 브랜치를 보존한다.
- 인증된 `GET /sessions/:id/previews/events`는 연결될 때와 관리형 미리보기의 준비·종료 때 세션 범위의 `workspace.preview` 변경을 알린다. 목록과 lease 소유권은 인증된 미리보기 조회에서 읽는다. [세션 패널](features/session-panel.md#사용자-관측-동작)을 따른다.

### 등록 구성과 결과 확인

기존 `ProjectToolConfig`에 optional `deployments`를 추가한다. 한 설정 폼이 저장할 때 다른 도구 family를 지우지 않으며 기존 config revision 검사를 유지한다. 배포 명령의 환경 설정은 호스트 변수의 **이름 참조**이며 값을 클라이언트에 돌려주거나 별도 credential 저장소에 복사하지 않는다.

배포·결과 확인 명령에는 원래 `CORRAL_DEPLOYMENT_OPERATION`, `CORRAL_DEPLOYMENT_ENVIRONMENT`, `CORRAL_DEPLOYMENT_COMMIT`(unborn이면 빈 문자열), `CORRAL_DEPLOYMENT_TREE`를 전달한다. 결과 확인 명령은 출력 한도 안의 단일 JSON `DeploymentReadback`을 반환한다: `operationId`, `environment`, `sourceCommit`(unborn이면 null), `sourceTree`, `deploymentId`, `status`(`pending`/`succeeded`/`failed`), `url`(또는 null). command exit 0·출력 잘림 없음·프로세스 정리와 원래 operation/환경/source의 일치를 모두 확인해야 결과로 채택한다. 한 번 확인된 deploymentId가 다른 값으로 바뀐 응답은 대체하지 않는다. URL은 자격 증명·query·fragment가 없는 HTTPS 또는 loopback HTTP만 허용한다.

배포 명령의 로그나 URL처럼 보이는 텍스트만으로 성공을 판정하지 않는다. 명시 종료로 예약을 해제한 뒤에는 같은 operation에서 확인 명령을 재시작하지 않는다. 외부 배포 결과 미확인은 남으며 실제 provider 검증과 로컬 fixture 결과는 별도 증거다.

### 메시지에서 가지 초안 열기

- `GET /api/v1/sessions/:sessionId/branch-points/:runId`는 `{request,answer}`를 돌려준다. 각 값은 null 또는 `{anchor,checkpoint}`다. `anchor`는 `{kind:'request',runId}` 또는 `{kind:'answer',runId,artifactVersionId}`다. 확인된 해당 지점의 `checkpoint`는 `{checkpointId,manifestHash,tree}`, 없으면 null이다. 그 Run이 아직 돌거나 결과를 확인하지 못한 효과가 남아 지금 분기할 수 없으면 두 값 모두 null이다(같은 상태에서 `branch-drafts`는 `RUN_ALREADY_ACTIVE`로 거절한다). 행은 자신의 종류에 맞는 값으로 동작을 고른다.
- `POST /api/v1/sessions/:sessionId/branch-drafts`에 `{commandId,anchor,files?,title?}`를 보낸다. `files`는 기본 `{kind:'current'}` 또는 `{kind:'checkpoint',checkpointId,manifestHash}`다. 처음은 201이고 재전송은 200이다. `GET /api/v1/sessions/:childId/branch-draft`로 같은 자료를 읽는다. 분기 초안이 없는 대화는 200과 null이고, 준비 중인 초안의 대화와 없는 대화는 `TARGET_NOT_FOUND`다.
- 결과는 `{sessionId,projectId,title,sourceSessionId,anchor,inclusive,turns,composer,files}`다. 제목과 프로젝트는 초안을 열 때의 값이다. `turns[]`는 해당 지점까지의 `runId,request,answer,status,artifactVersionId,references`를 보유한다. `composer`는 요청이면 `{text,references}`, 답변이면 null이다. `references` 안의 텍스트와 이미지는 기존 입력 형식과 해시를 유지하고 이미지 본문은 새 세션의 인증된 이미지 읽기로 연다. 초안을 열기 전에 원본이 이미 사라져 다시 붙일 수 없는 참조는 해당 턴 또는 작성창의 `unavailableReferences`에 따로 기록한다. 읽을 수 있는 다른 입력과 요청 본문은 계속 제공한다. 파일 출처는 `kind,source,head,tree`와 그때 파일이면 `checkpointId,manifestHash`를 갖는다. `source`는 `copy|direct|none`이고 파일이 없으면 커밋과 tree도 null이다. 이 읽기는 비공개이며 캐시하지 않는다.
- 서버는 원본 세션과 실제 요청·최종 답변을 대조한다. `TARGET_NOT_FOUND`는 메시지·부모·체크포인트를 다시 읽을 때, `RUN_ALREADY_ACTIVE`는 원본 실행의 종료나 현재 폴더 writer의 정리를 기다릴 때(후자는 owner를 포함), `REVISION_CONFLICT`는 바뀐 파일·참조를 다시 선택할 때, `IDEMPOTENCY_CONFLICT`는 다른 의도에 새 ID가 필요할 때 쓴다. `CAPABILITY_DENIED`는 독립 사본이나 입력을 마련할 수 없는 출처, `LIMIT_REACHED`는 입력·문맥 크기, `SCHEMA_INVALID`는 명령 형식 오류다. 늦은 응답이나 연결 종료 뒤 같은 ID·같은 본문을 보내면 같은 초안을 읽거나 이미 고정한 파일에서 준비를 잇는다. 준비 중인 자식에 대한 외부 조회와 명령은 `TARGET_NOT_FOUND`이고 대화 목록에서도 제외된다. 응답을 기다리다 떠나도 Run을 시작하지 않는다. 가지 대화를 명시적으로 삭제하면 비공개 기록과 입력을 지운다. 삭제 뒤 뒤늦게 도착한 같은 열기 명령은 `TARGET_NOT_FOUND`이고 가지를 되살리지 않는다.

## 2. Receipt

receipt는 commandId, runId, status, acceptedSeq, target, requestedBoundary, relatedEventIds, error를 갖는다. status는 `accepted / queued / applied / rejected / superseded / expired / cancelled`다. 일부 target에만 적용하는 다중 대상 steer는 MVP에 제공하지 않아 부분 적용 모델을 미룬다.

`steer` 명령의 payload는 `targetExecutionId`, `text`, `delivery`(`next_request` 또는 `interrupt`), 선택적 `attachments`(텍스트 첨부만)다. 대상의 어댑터가 끼어들기를 받지 못하거나 Coordinator가 그 실행 단위의 worker를 아직 넘겨받지 못했으면 Coordinator가 `next_request`로 낮추고 receipt의 `requestedBoundary`와 `directive.accepted`의 `delivery`에 실제 방식을 남긴다. 대상이 [Outrider](features/advisor.md)의 실행 단위이면 `CAPABILITY_DENIED`로 거절한다. `submit_advice` 명령은 Outrider 실행 단위의 `advise` 도구만 보내며 사람의 화면은 보내지 않는다([Outrider](features/advisor.md)). 사람이 보낸 `submit_advice`는 저장하지 않고 거절한다(HTTP 403). Outrider의 `submit_advice` receipt는 `advice`에 접수 결과(`admitted`와 `adviceId`·`delivery`) 또는 버린 이유(`suppressed`와 `reason`)를 싣는다. 버려진 조언의 receipt는 오류 없는 `rejected`다. 의미는 [Reins](features/reins.md)가 정한다.

steer receipt의 applied는 입력 dispatch 확인을 의미한다. 품질 준수 여부는 review로 별도 표시한다. 설정 patch의 applied는 policy commit이며, 미래 execution이 실제 사용한 patch.activated와 구분한다.

## 3. 오류

사본을 잡은 것 때문에 거절한 접수는 기존 접수 코드(`RUN_ALREADY_ACTIVE`, 읽기 차단은 `RESOURCE_CAPACITY`)와 함께 그것을 구조화된 `owner {kind, id, sessionId, state: "active" | "uncertain", operationKind?}`로 반환한다. `kind`는 `run`(다른 실행), `task`, `terminal`, 그리고 그 밖의 사람 작업인 `operation`이다. `operation`은 문서 저장, Git 쓰기, 배포 같은 것이고, `kind`가 `operation`일 때만 `operationKind`에 그 작업 receipt의 종류(`document.save`, `git.commit`, `deployment` 같은 것)가 실린다. 공유를 허용하지 않는 host에서는 단독 writer를, 로컬 host에서는 두 번째로 쓰는 실행을 막는 쓰고 있는 실행과, 종료를 확인하지 못해 새 효과를 막는 owner를 댄다([공유 개발 모드](workbench.md#공유-개발-모드)). 체크포인트 복원 · 만들기 · 정리와 hunk 계획이 사본 관문(조건은 [Workbench](workbench.md#공유-개발-모드)의 체크포인트 복원 줄)에 막히면 `RUN_ALREADY_ACTIVE`와 함께 막은 것을 댄다: 쓰는 실행이나 끝나 가는(draining) 실행은 `run`, 종료를 확인하지 못한 owner는 그 owner, 공유를 허용하지 않는 host에서는 사본을 잡은 task · 터미널 · 사람 작업이다. 그 범위에서 복원이 이미 진행 중이면 같은 코드로 거절하고 `owner`는 없다. 화면이 owner를 어떻게 대는지는 [Workbench](workbench.md#공유-개발-모드)가 정한다. `uncertain`은 종료 증명이 없는 보호 상태이며 일반 점유와 다른 안내를 제공한다. 소유권 정보는 시작 receipt·HTTP 오류·세션의 선택적 `refusal` 기록에 보존한다. 세션에 저장하는 오류 문구는 기존 detail과 같은 2,000자 한도를 따른다. 새 오류의 분류·복구 링크는 코드와 owner를 사용하고, 구조화 필드가 없는 과거 기록만 기존 메시지로 호환한다. owner는 진단/탐색 정보일 뿐 종료·쓰기 권한을 부여하지 않는다.

패키지 스크립트 시작이 터미널 점유에 막히면 HTTP 409와 `RUN_ALREADY_ACTIVE`를 돌려준다. `reason`은 터미널이 실행 중이면 `terminal_active`, 종료 미확인이면 `terminal_cleanup_unconfirmed`다. 이 응답은 터미널·세션 ID와 경로를 싣지 않는다. 터미널 제어는 현재 세션에서 연다.

| 코드 | HTTP | 의미 |
|---|---|---|
| SCHEMA_INVALID | 400 | 이해하지 못하는 형식·unknown field |
| GRAPH_INVALID | 422 | 포트·Loop·role·binding 등 의미 불일치 |
| CAPABILITY_DENIED | 403 | 도구/질문/위임 관계가 허용되지 않음 |
| STALE_CONTROL_REVISION | 409 | 준비 중 다른 제어 변경이 발생 |
| IDEMPOTENCY_CONFLICT | 409 | 같은 commandId에 다른 본문을 보냈거나, 한 프로젝트에서 에이전트 원본 생성의 같은 operationId에 다른 역할을 보냈다. |
| TARGET_NOT_FOUND | 404 | 대상 Run·실행·작업이 없음 (구현 중 추가) |
| COMMAND_NOT_SUPPORTED | 501 | 형식은 올바르지만 현재 runtime 단계에서 아직 처리하지 않는 명령. 효과 없음 (구현 중 추가) |
| TARGET_TERMINAL | 409 | 종료된 실행에 지시 등 적용 불가 |
| REVISION_CONFLICT | 409 | 크루 정의나 에이전트 원본 등 저장 대상의 기준 revision이 현재와 다르다. 변경을 적용하지 않는다. |
| RUN_ALREADY_ACTIVE | 409 | workspace에 이미 활성 Run이 있음. 새 Run과 effect 없음 (구현 중 추가) |
| RESOURCE_CAPACITY | 409 | 동적 자식/응답 worker 용량 예약 실패. 부모를 무기한 대기에 넣지 않음. 로컬 번들을 설치 중·계산 중에 제거하려 할 때와 계산 중에 회의 분석 장치를 바꾸려 할 때도 이 코드다([로컬 AI](features/local-intelligence.md)). 파일과 프로세스는 그대로다 |
| CRITERIA_CHANGE_REQUIRES_NEW_RUN | 409 | Loop가 이미 종료되어 완료 기준 변경은 새 Run 필요 |
| APPROVAL_STALE | 409 | 대상/기준 버전 변경 또는 이미 해결 |
| LIMIT_REACHED | 409 | 새 effect admission 불가; 별도 approval/상한 변경 필요 |
| STORAGE_UNAVAILABLE | 503 | 사실 기록이 불가하므로 신규 admission 닫음 |
| SESSION_INVALID | 401 | 세션/부트스트랩 오류 |
| ORIGIN_REJECTED | 403 | 허용하지 않는 Origin/Host/CSRF |
| POLICY_ERROR | 500 | admission gate가 예외로 실패해 요청·도구 호출을 거절함(fail closed). 통과로 처리하지 않음 |
| MODEL_UNAVAILABLE | 502 | Run 밖의 모델 요청(팀 초안)이 실패했거나 응답이 계약에 맞지 않음. 응답 원문은 보내지 않음 |
| REQUEST_OUTCOME_UNKNOWN | 409 | 전송 결과가 확인되지 않은 관리형 요청. 같은 operation ID는 저장된 결과만 조회하며 새 유료 호출을 만들지 않음 |

`POST /team-assistant`의 오류는 대화 본문이나 모델 원문을 포함하지 않는다.

| 코드 | HTTP | 조건 |
|---|---|---|
| SCHEMA_INVALID | 400 | 요청 형식 또는 요청에 지정한 검토 대상이 올바르지 않다. |
| COMMAND_NOT_SUPPORTED | 501 | 서버에 실제 모델 연결 기능이 없다. |
| CAPABILITY_DENIED | 403 | 사용할 모델 프로필이 없거나 연결되지 않았다. |
| REVISION_CONFLICT | 409 | 같은 `operationId`에 다른 요청을 보냈다. |
| REQUEST_OUTCOME_UNKNOWN | 409 | 앞서 보낸 요청의 결과가 확인되지 않았다. 자동으로 다시 보내지 않는다. |
| MODEL_UNAVAILABLE | 502 | 요청이 실패했거나 응답의 형식·대상·질문 횟수·선택이 허용 범위를 벗어나 제안을 만들 수 없다. |

provider/network error는 사용자 키 원문·응답 헤더를 포함하지 않는다. trace용 errorId와 마스킹된 이유를 제공한다. 도구 실행 중 실패는 HTTP success/error와 별개로 ToolOutcome에 structured error를 넣는다.

### 도구 종료 오류 진단

도구 응답의 진단은 에이전트에게 전달한다. 실행 기록의 까닭과 계약 오류 코드는 [도구 이벤트의 까닭](#도구-이벤트의-까닭)을 따른다.

## 4. 이벤트 payload 목록

payload별 검증은 `packages/contracts`의 Zod discriminated union이 맡는다. causal graph는 cause 1개에 한정하지 않는다.

| type | 반드시 기록할 내용 |
|---|---|
| `run.started` | 정의/입력/모델 snapshot과 최초 limits, 권한 방식 `permissionMode`와 출처 `permissionModeSource`. 포크한 Run은 `forkedFrom`. [PR 검토 사본](features/paddock-setup.md#pr-검토-사본)의 준비가 돌고 있었거나 실패했으면 `environment.setup` |
| `breakpoints.changed` | nodeIds. Run의 중단점 목록 전체([중단점](features/fork-and-breakpoints.md#중단점)) |
| `run.state_changed` | from,to,reasonCode |
| `run.interrupted` | previousStatus,backendSessionId |
| `run.recovery_decided` | [중단된 작업 이어가기](features/interrupted-work.md)의 결정. 후속 실행의 `run.started.recoveryOf`로 연결한다. |
| `execution.created` | parentExecutionId,nodeId,taskId,attemptNo,depth,iterationId,advisor(Outrider 실행 단위일 때만 `true`) |
| `execution.state_changed` | from,to,activity,waitingOn |
| `execution.settled` | outcome,terminationMode,error |
| `task.created` | role,node,contract,dependencies,label([작업 이름](features/delegation-view.md#계약), 위임에만) |
| `task.attempt_assigned` | executionId,attemptNo |
| `task.submitted` | artifactVersionIds |
| `task.completed` | completionEvidence |

| `message.question_created` | questionId,taskId,sender,targetRole,body,refs,deadline. 구현: taskId는 이 질문에 답하려고 만든 응답 Task이며, 응답 실행은 질문자의 자식이다. 팀 공통 자문과 정식 리뷰 대상 버전의 선택 표시는 [공통 Outrider](features/shared-outrider.md)를 따른다 |
| `user_input.answered` | requestId,executionId,attemptNo,answerRef,answerHash. 응답 본문이나 첨부 내용은 싣지 않는다. |
| `message.answer_committed` | questionId,responseTaskId,body,refs |
| `message.closed` | questionId,answer|cancel|timeout. 닫힌 뒤의 reply는 `observation.late`(originalEventType `reply`)로만 남는다 |
| `artifact.version_created` | artifactId,version,bodyRef,hash,parentVersion,authorExecutionId,modelCallId,contextSnapshotId |
| `artifact.read` | requestedRef,resolvedVersionId,consumerExecutionId |
| `review.recorded` | reviewVersion,targetVersion,criteriaVersion,verdict,issues |
| `review.stale` | reviewVersion,newCriteriaVersion,cause |
| `loop.iteration_started` | iterationId,no,pinnedCarryInputs,criteriaVersion |
| `loop.iteration_finished` | outcome,submittedVersions |
| `loop.escalated` | loopNodeId,iterationId(걸린 회차),reason(`cap_reached`·`stalled`),policy(`raise_reasoning`·`upper_model`),nodeIds(바뀐 Agent 노드). `raise_reasoning`은 노드별 수준 `levels`, `upper_model`은 `modelProfile`. 의미는 [루프 실행](features/team-graph.md#루프-실행) |
| `workflow.default_selected` | 자리별 타입, 활성화 식별, 원인 및 근거. [기본 길](execution-and-safety.md#흐름의-기본-길) |
| `workflow.joined` | nodeId,policy,iterationId,cancelledNodeIds. Join이 길을 이었다. `any`가 멈춘 분기의 단계를 남긴다([병렬 실행](features/team-graph.md#병렬-실행)) |
| `approval.requested` | approvalId,kind,subjectVersions,criteriaVersion. `breakpoint`는 nodeId |
| `approval.resolved` | decision, actor, subjectVersions. 허용 범위와 이미 기다리던 호출을 닫는 이유는 [도구 승인의 범위](#도구-승인의-범위)를 따른다. 취소·만료·시도 종료는 runtime actor와 cancelled/timeout/execution_ended를 남긴다 |
| `directive.accepted` | directiveId,targetExecutionId,text,delivery(`next_request`·`interrupt`),origin(`user`·`advice`),attachments(선택, 텍스트 첨부 전체). 명령 ID는 envelope에 있다 |
| `directive.attached` | contextSnapshotId,modelCallId |
| `directive.requeued` | directiveId,modelCallId,interruptDirectiveId. 미전송이 확인된 물리 요청에서 다음 요청으로 같은 지시를 넘긴다. 원래 접수와 시도는 보존된다 |
| `directive.dispatched` | modelCallId,executionEpoch |
| `directive.undelivered` | reason |
| `advice.admitted` | adviceId,observerExecutionId,targetExecutionId,severity,delivery(`next_request`·`interrupt`·`preserve`),directiveId(전달될 때),note(`preserve`일 때의 조언 글),criterion(조언이 밝힌 기준 번호와 그때 읽은 기준 버전, 밝혔을 때만) |
| `advice.suppressed` | observerExecutionId,targetExecutionId,severity,reason(`noise`·`duplicate`·`over_budget`·`target_terminal`). 조언의 글은 싣지 않는다 |
| `context.compaction_changed` | executionId,attemptNo,phase,beforeHash,afterHash,modelCallIds,trigger(`manual`·`automatic`). 수동은 명령 ID를, 자동은 worker가 만든 식별자를 갖는다 |
| `patch.committed` | patchId,scope,before,after,controlRevision |
| `patch.activated` | patchId,executionId|iterationId |
| `effect.admitted` | effectId,scope,epoch,modelCallId(모델 요청 효과만) |
| `effect.dispatch_observed` | effectId,providerRequestId |
| `effect.settled` | effectId,outcome |
| `tool.requested` | toolCallId,name,validatedArgs |
| `tool.allowed` | toolCallId,policyVersion |
| `tool.blocked` | toolCallId,reason,errorCode? |
| `tool.authorized` | executionId, attemptNo, toolCallId, fingerprint, target과 허용 근거. 자동 허용은 방식·출처·일치한 규칙을 담는다. [사람이 준 허용의 근거](#도구-승인의-범위)는 그것을 준 승인을 가리킨다 |
| `tool.started` | effectId,toolCallId |
| `tool.finished` | resultRef,error,errorCode? |
| `model.request_prepared` | modelCallId,contextSnapshotId,profile,configRevision,reasoning(선택: 그 요청의 추론 기록. 요청한 선택(`requested`), 적용한 수준(`resolved`, provider default면 null), 출처(`fixed`·`provider-default`). 규칙은 [모델·추론](models-and-resources.md)이 정한다),claimReportOffered(선택: 이 요청이 `report_claims`를 받았으면 `true`) |
| `model.finished` | preparedInput(호스트의 사전 추정이 있으면 estimatedInputTokens와 measurement만),responseRef(완료된 확정 응답일 때만. 끼어들기로 끊겼거나 오류로 끝난 호출은 null이고 받은 글은 [부분 출력](#부분-모델-출력-읽기)으로만 읽는다),rawUsage,normalizedUsage,certainty,interrupted(끼어들기로 끊긴 호출일 때만 true),failed(어댑터가 호출 실패를 관측했을 때만 true. 오래된 기록에서 응답 참조만 없다는 이유로 실패를 추정하지 않는다),outputTiming(선택. `firstTextAt`과 `lastTextAt`은 [트레이스의 Corral 도착 관측](features/execution-monitor.md#트레이스와-요약)이다) |
| `model.usage_reconciled` | executionId,modelCallId,rawUsage,normalizedUsage,certainty. 종료 후 새로 확인된 사용량만 보충하며 응답 본문·실행 상태는 바꾸지 않음 |
| `usage.recorded` | usageId,kind(`auto_route`·`image`),profileId,inputTokens,outputTokens,costMicros. Run의 모델 호출 밖에서 쓴 사용량(팀 선택 호출, 이미지 생성)을 호출마다 기록한다. 모르는 값은 null이며 0으로 두지 않는다. 나중에 확인된 값은 같은 usageId로 null이던 값만 채운다. 시작하지 않은 이미지 호출은 기록하지 않는다 |
| `limit.reached` | limitKind,used,max |
| `cancel.requested` | scope,fenceSeq,reason |
| `cancel.confirmed` | scope,settlementRefs |
| `observation.late` | originalEvent,whyIgnored |
| `output.finalized` | artifactVersionIds,approvalId |

### 도구 이벤트의 까닭

명령의 브로커 계획이 시작된 뒤 사람이 해당 승인을 거절해도 그 호출의 끝은 `tool.blocked(approval_declined, CAPABILITY_DENIED)`다. 시작하지 않은 효과를 닫고, 턴의 실패 수와 작성창의 실패 알림에서 제외하며 로그에는 거절로 남긴다. 취소·시간 초과와 실제 실행 실패는 각자의 종료 기록을 유지한다.

효과를 접수하기 전에 거절한 호출은 `tool.blocked.reason`에, 접수한 호출의 종료 문제는 `tool.finished.error`에 정해진 값 하나를 기록한다. 새 거절·실패 기록은 `errorCode`에 그 경계의 계약 오류 코드를 함께 싣는다. 성공의 `error`는 `null`이다. 에이전트에게는 기존 진단이나 구조화된 결과가 전달된다. 이벤트의 까닭에는 예외 문장, 내부 ID, 경로, URL, 요청 내용을 넣지 않는다. 승인에 답한 사람이 누구인지는 승인 결정 기록이 정한다. 용량이나 신뢰를 다시 확인할 수 있는 네이티브 시작 점검은 같은 호출로 재시도할 수 있다. 이미 끝난 질문에 뒤늦게 도착한 새 응답은 늦은 관측으로 남긴다.

| 이벤트 | 값 | 뜻 |
|---|---|---|
| blocked | `policy_denied` | 유효한 도구 정책이 호출을 막음 |
| blocked | `approval_declined` | 사람이 이름 붙은 묻기 규칙이나 권한 방식·기본 정책이 요구한 승인을 거절함. 네이티브 호출도 시작 전에 같은 차단을 한 번 기록함 |
| blocked | `mode_restricted` | 현재 실행 방식에서는 이 도구를 쓰거나 필요한 승인을 물을 수 없음 |
| blocked | `trust_required` | 필요한 실행 신뢰를 확인할 수 없음 |
| blocked | `invalid_arguments` | 제안한 인자가 도구 계약에 맞지 않음 |
| blocked, finished | `skipped_untrusted` | 에이전트가 부른 저장소 실행 내용을 받아들인 판이 없거나 그 내용이 잘못돼 기다리지 않고 건너뜀. 실행은 이어진다 |
| blocked, finished | `tool_refused` | 역할·대상 범위·정책·승인·사용 한도 또는 제출 조건에서 거절함 |
| blocked, finished | `tool_target_changed` | 대상·계획·등록·승인·실행 소유권이 달라졌거나 대상이 사라짐 |
| blocked, finished | `tool_capacity` | 자원·사본·대기 작업이 이미 사용 중이거나 동시 실행 용량에 도달함 |
| blocked, finished | `tool_cancelled`, `tool_timeout` | 호출·범위가 취소됨, 호출·질문·승인의 기한이 끝남 |
| blocked, finished | `tool_failed` | 작업 또는 결과 전달을 끝내지 못함 |
| finished | `input_refused`, `input_response_failed`, `input_cancelled`, `input_timeout` | 검색·문서 입력의 발송 전 거절, 발송 후 응답 실패, 취소, 기한 만료 |
| finished | `check_not_started`, `check_capacity` | 등록 검사가 시작되지 못함, 호스트 용량 부족으로 시작되지 못함(`RESOURCE_CAPACITY`) |
| finished | `termination_unconfirmed` | 호스트가 프로세스 종료를 확인하지 못함 |

셸이 중지·시간 초과 보고서를 전달하면 `resultRef`는 그 보고서를 가리키고, 종료 까닭은 `tool_cancelled`·`tool_timeout`, 코드는 `TARGET_TERMINAL`이다. 이때 보고서를 전달한 효과는 `succeeded`다. 프로세스의 0이 아닌 종료 코드나 실제로 실행한 검사의 실패 판정은 보고서에 남고 도구 종료의 `error`는 `null`이다. 이미지 요청과 네이티브 도구의 원격 결과를 단정할 수 없으면 효과의 결말을 그대로 기록한다.

`errorCode`는 해당 거절의 계약 오류 코드를 유지한다. 호스트 용량 부족은 `RESOURCE_CAPACITY`다. 셸의 0이 아닌 종료 코드나 검사의 `fail` 판정처럼 도구가 내놓은 실행 결과는 `resultRef`로 전달하고 `error`는 `null`이다.

구현에서 정한 검토·승인 규칙:

- `answer_user`의 `UserAnswers` 각 항목은 기존 답에 선택적으로 `attachments`를 받는다. 첨부는 명령 안에서만 해당 `runId`·`executionId`·`requestId`·`questionId`·`attemptNo`·`schemaHash`·`expectedControlRevision`에 귀속된다. 외부 파일 경로와 저장된 첨부 ID는 입력으로 받지 않는다. Coordinator가 현재 소유권과 스키마를 확인한 뒤 [파일 한도](features/composer-flow.md#지금-필요한-것)를 검사한다. 답변과 첨부 참조를 비공개 본문에, 파일 내용을 별도 비공개 본문에 같은 트랜잭션으로 저장한다. 대기 중인 실행은 응답의 텍스트와 파일 내용을 이어지는 모델 요청으로 받는다. 공개 기록과 export는 첨부 이름·본문·바이트·로컬 경로를 싣지 않는다. 첨부 없는 기존 응답 파일과 명령은 그대로 읽는다.

- 승인은 사람이 넣은 Decision·최종 결과·중단점, 권한·비밀·명시적 한도에 쓰인다. 그래프 기본 길은 승인을 만들지 않는다.
- 그래프의 경로·격리 Join은 사람의 route 승인 응답을 받지 않는다.
- 도구 승인 범위와 근거의 전송 형식은 [도구 승인의 범위](#도구-승인의-범위)를 따른다.
- `resolve_approval`의 `subjectVersionId`는 `subjectVersions[0]`이어야 한다. 검사 순서: 없는 승인 `TARGET_NOT_FOUND` → 이미 해결 `APPROVAL_STALE` → `expectedControlRevision` 불일치 `STALE_CONTROL_REVISION` → 다른 버전 `APPROVAL_STALE`. 같은 commandId 재전송은 처음 receipt를 돌려준다.
- 검토는 검토 시도에 주어진 후보·기준으로 검증한다. 원래 판정과 현재 기준에 대한 신선도를 나누고 잘못된 JSON은 재검토 대상이 아니다. 기본 길은 [검토의 기본 길](features/team-graph.md#검토의-기본-길)을 따른다.
- 거절한 `final_output`·`breakpoint`는 Run을 취소로 끝낸다. 그때 살아 있는 다른 갈래의 실행은 사용자의 Run 취소와 같이 멈추고, Run은 그 실행들이 끝난 뒤에 종료 상태가 된다. 끝난 Run에는 진행 중인 실행이 없고, 종료 상태 뒤에 그 Run의 실행 상태 이벤트가 붙지 않는다. 갈래를 멈추는 동안과 끝난 뒤의 Run 상태 이유는 거절 사유다(사람이 취소를 요청한 것으로 적지 않는다).
- Run이 끝나면(성공·실패·취소) 그때까지 기다리던 승인은 종류와 관계없이 런타임이 닫는다. 승인마다 `approval.resolved`(decision `reject`, runtime actor)를 한 번 남긴다. Run 취소는 요청을 받은 즉시 reason `cancelled`로 닫는다. `cancel.confirmed`보다 앞이고, 취소가 확인되지 않아 Run이 실패로 끝나도 그 기록은 그대로다. 실패와 성공은 종료 상태와 같은 커밋 안에서 그 앞에 reason `execution_ended`로 닫는다. 사람이 승인을 거절해 끝나는 Run은 `cancelled`로 닫는다. 멈출 갈래가 없으면 종료 상태와 같은 커밋 안에서 그 앞에, 있으면 그 갈래를 멈추기 시작할 때 닫는다. 도구·검사 승인은 그 실행 단위가 멈출 때 위 표의 reason으로 먼저 닫히며, 이 규칙은 그때까지 남은 승인에 적용한다. 끝난 Run의 투영에는 `pending` 승인이 없고, 닫힌 뒤의 응답은 `APPROVAL_STALE`이다. 실행 단위 하나를 취소하거나 한 시도가 실패해 다시 시도하는 것은 Run의 승인을 닫지 않는다. 화면은 런타임이 닫은 승인을 사람의 결정으로 적거나 세지 않는다.
- 같은 Agent가 다음 Loop 라운드에 쓴 버전은 같은 artifactId의 다음 version이다. 투영의 `parentVersionId`가 이전 버전을 가리킨다.

보관된 실행은 원래 권한의 값과 출처를 시작 이벤트 및 스냅샷에 함께 갖는다. 명시한 값은 `request`, 생략한 값은 `legacy/builtin`이다. 당시 실행 자체에 기록한 근거로 모든 허용을 복원할 수 있는 Run만 보존한다. 나머지 Run과 이에 종속된 기록은 목록과 대화 기록에서 제외되며 대화와 다른 Run은 계속 열 수 있다. 다른 Run이 같은 입력 첨부를 사용한 경우는 보존한다. 부분 비교의 두 Run은 원래 비교 요청에서 확인한 방식과 출처를 함께 사용한다. 권한 근거 형식이 폐기된 개인 아카이브를 가져오면 HTTP 422 `ARCHIVE_FORMAT_RETIRED`를 반환한다.

예약 목록·편집·지금 실행·회차 기록의 HTTP 계약은 [예약 실행](features/scheduled-runs.md#계약)을 따른다.

### 대기 항목을 실행 중인 시도에 보내기

`POST /api/v1/runs/:runId/commands`의 `steer_queued_entry`는 `schemaVersion`, `commandId`, `runId`, `payload: {entryId, expectedEntryRevision, targetExecutionId, attemptNo}`를 받는다. `GET /api/v1/sessions/:id`는 기다리는 항목이 있는 일반 대화에서 `queueSteeringOffers[entryId]: {entryRevision, reason}`을 함께 돌려준다. `expectedEntryRevision`에는 그 항목의 불투명한 `entryRevision`을 그대로 보낸다. `reason: null`인 기다리는 항목과 같은 대화의 살아 있는 현재 시도를 함께 선택한다. 조향할 수 없는 관찰 역할, 끝난 시도와 취소 중인 대상에는 보내지 않는다. 모델·팀의 시작 선택은 보존하고, 이미지·참조·작업 또는 검증 범위·명시적인 권한이나 하니스 선택·이번 요청에 고른 스킬·예약된 작업은 분리해서 보내지 않는다.

서버는 항목 확보·`directive.accepted`·`status: accepted` 영수증을 함께 확정한 뒤 어댑터에 알린다. 영수증의 `queuedSteering`은 `{sessionId,entryId,entryRevision,executionId,attemptNo,directiveId}`다. 같은 Run에서 같은 명령 ID·본문은 전달 뒤에도 원래 영수증을 반환하고 다른 본문은 `IDEMPOTENCY_CONFLICT`다. 접수 이벤트의 `queueEntry`가 항목과 시도를 지시 ID에 연결한다. `directive.dispatched`의 모델 호출 ID와 `executionEpoch`는 전달을 확정한다. `directive.undelivered`는 미전달 또는 전달 여부 미확인과 그 까닭을 기록한다. 대화 항목의 `steering`에도 같은 명령·지시·실행·시도와 `accepted`, `delivered`, `not_delivered`, `delivery_unknown` 가운데 현재 상태가 남는다. 되돌린 항목은 새 ID로 뒤나 앞으로 복사하지 않는다.

거절은 항목과 대상을 그대로 둔다. 정상 접수는 HTTP 202다. 응답을 잃으면 같은 명령 ID와 본문을 재전송하거나 `GET /api/v1/runs/:runId/commands/:commandId`로 원래 영수증을 읽는다.

| `error.code` | `error.reason` | 다음 동작 |
| --- | --- | --- |
| `TARGET_NOT_FOUND` | `run_missing`, `entry_missing`, `target_missing` | 같은 대화의 대기 항목과 Run을 다시 읽는다. |
| `TARGET_TERMINAL` | `run_finished`, `target_closed` | 살아 있는 시도를 고르거나 대기열에서 시작한다. |
| `REVISION_CONFLICT` | `entry_changed`, `entry_edited`, `entry_removed`, `entry_claimed`, `entry_starting`, `entry_started`, `entry_not_waiting`, `stale_attempt` | 현재 항목·접수 기록·시도를 다시 읽는다. 새 선택은 새 명령 ID로 보낸다. |
| `CAPABILITY_DENIED` | `target_ineligible`, `images_not_supported`, `references_not_supported`, `run_only_request` | 대상 역할을 바꾸거나 원래 요청을 대기열에서 시작한다. |
| `LIMIT_REACHED`, `SCHEMA_INVALID` | 한도는 `text_limit`·`attachment_limit`, 손상된 첨부는 `invalid_attachments` | 기다리는 요청을 편집하거나 손상된 첨부를 다시 붙인다. |

접수 뒤 미전달은 `target_cancelled`, `target_finished`, `target_failed`, `host_restarted`, `adapter_refused`로 구분한다. `not_delivered`는 보통 자동 시작 규칙을 따른다. `delivery_unknown`은 사람이 다시 보내거나 시작할 때까지 자동 시작 대상에서 빠진다.

### 도구 승인의 범위

- 새 `approval.requested.tool`과 대기 승인 조회의 `tool`은 `allowScopes: ['once'] | ['once','conversation']`을 싣는다. 비밀 값은 전용 응답으로만 결정한다. 과거 이벤트에서 이 표시가 없으면 대화 허용을 제공하지 않는다.
- `resolve_approval.payload.scope?: 'once' | 'conversation'`. 생략은 `once`다. 현재 주체 버전의 도구 승인을 승인할 때 제공된 범위만 고른다. 거절이나 다른 종류의 승인에 대화 범위를 보내거나 `run`을 보내면 `SCHEMA_INVALID`다. 비밀 요청에 일반 승인 명령을 보내면 기존 `CAPABILITY_DENIED`다. 사람의 응답은 `approval.resolved.scope`에 남긴다. 현재 시도가 끝났거나 이미 닫힌 승인의 재결정은 `APPROVAL_STALE`이고 같은 명령의 재전송은 원래 영수증을 받는다.
- `tool.authorized`의 공통 필드는 `executionId, attemptNo, toolCallId, fingerprint, target: ToolGrantTarget`이다. 처음 허용한 호출은 `approvalId, basis: {kind:'approval'}`, 재사용한 호출은 `approvalId, basis: {kind:'conversation_grant', originRunId: Identifier}`를 더한다. 두 ID는 사람이 실제 승인한 원본을 가리키고 이벤트 자체의 Run·호출·시도는 이번 실행을 가리킨다. 소유 Run에서도 재사용은 같은 형식이다. 재사용으로 이미 기다리던 승인 카드를 닫으면 `approval.resolved`에 runtime actor와 reason `allowed_for_conversation`을 남긴다. 원본 근거가 커밋되기 전에는 다른 카드를 닫지 않는다.
- 등록된 실행의 내용 근거는 권한 근거와 별도인 `contentEvidence?: {source: 'repository' | 'personal', digest: ContentHash, reviewRef: Identifier}`다. digest는 64자리 SHA-256이고 reviewRef는 내용을 드러내지 않는 검토 참조다. 내용 검토와 현재 도구 권한을 각각 확인한다.
- 규칙으로 허용된 호출의 `basis.matches[]`는 `policyIndex, ruleIndex`와 해당 규칙의 `displayText`를 싣는다. 이 글이 없는 기록도 두 인덱스로 식별한다. 표시는 도구 이름과 조건이 붙은 인자 이름으로 규칙을 식별하며 인자 값·경로·지문은 담지 않는다.
- 명령 승인 본문의 `arguments.workspaceKind`는 최종 계획의 `project_folder`(원본 폴더) 또는 `worktree`(작업 사본)다. `cwd`는 그 위치를 기준으로 한 상대 경로다.
- `ConversationGrant = {originRunId: Identifier, approvalId: Identifier, target: ToolGrantTarget, summary: string, fingerprint: ContentHash, grantedAt: ISODateTime}`. `grantedAt`은 원본 내보내기 근거의 `recordedAt`이다. 목록은 이 세션의 유효한 허용만 최근 순으로 돌려준다(같은 시간은 originRunId, approvalId 오름차순). target과 감사 기록은 원래 요청의 가림 경계를 지킨다. `summary`는 사람이 허용한 호출을 한 줄로 보이는 200자 이내의 자료다. 명령은 승인 카드의 명령에서 자격 증명과 절대 경로를 가린다. 명령 자료가 없으면 기록한 대상 이름이나 도구 이름을 쓴다. 이 요약은 인증된 목록에서 읽고 공개 이벤트에 싣지 않는다. 목록과 재사용 근거의 `fingerprint`는 원래 승인 요청의 `grantFingerprint ?? fingerprint`다. 명령은 기존 실행 지문과 폴더 identity를, 다른 도구는 승인 지문과 재식별 가능한 대상을 대조한다. 적용 조건은 [대화 동안 허용](harness-contract.md#대화-동안-허용)을 따른다.
- 위 두 세션 경로는 로컬 인증을 사용한다. 잘못된 식별자·본문은 400 `SCHEMA_INVALID`, 인증 세션 없음은 401 `SESSION_INVALID`, origin·쓰기 CSRF 실패는 403 `ORIGIN_REJECTED`, 없는 세션 또는 거두려는 원본이 없거나 다른 대화 소유면 404 `TARGET_NOT_FOUND`다. 공통 요청 한도는 429 `LIMIT_REACHED`, 저장 실패는 503 `STORAGE_UNAVAILABLE`이다. 거두기는 Coordinator가 불변인 원본 Run·승인 ID 쌍에만 적용한다. 거둔 뒤 다시 준 허용은 새 쌍이므로 이전 DELETE의 재시도로 사라지지 않는다.
- 실행 기록의 `scope:'run'`, `allowed_for_run`, `basis.kind:'run_grant'`는 원래 뜻으로 조회·재생·내보낸다. 기록에서 활성 허용을 재구성하거나 가져오지 않는다. 활성 목록은 서버가 그 대화에서 검증해 커밋한 내보내기 근거만 소유한다. 원본 Run이나 소유 대화를 지우면 해당 활성 권한도 사라진다. 이후 호출의 감사 기록에는 원래 승인 ID 쌍이 남는다.

## 5. timeout·재연결·다중 탭

브라우저 timeout은 서버 명령 실패와 같지 않다. 같은 commandId로 receipt를 조회/재전송한다. 새 ID로 취소/승인을 재시도하면 이중 의미가 생길 수 있으므로 client SDK가 처리한다.

서버에 연결한 Studio는 `/health`의 작업공간 ID로 브라우저 탭의 Run 명령 복구 기록을 구분한다. `/run-modes` 조회에 실패해도 같은 기록을 사용한다. 첨부가 있는 `answer_user`는 `runId`, `commandId`, 명령 ID를 뺀 요청의 SHA-256만 저장한다. 새로 고친 뒤에는 열린 세션에서 이미 종료된 Run도 미확정 명령의 receipt를 읽는다. 같은 내용을 다시 제출해서 digest가 일치하면 기존 명령 ID를 쓴다. 답변 본문과 파일은 전송과 현재 화면의 명시적 재시도에만 쓴다.

실행 SSE를 열거나 다시 연결하면 구독 등록 뒤 인증된 스냅샷에서 호출별 공개 답변 prefix와 다음 청크 번호를 읽은 다음, 같은 호출의 그 번호부터 실시간 청크를 붙인다. 답변은 호출당 최대 1,048,576 UTF-16 단위·16,384개 청크까지 보존하며 비밀 입력, 비공개 추론과 압축 요청은 포함하지 않는다. 동시에 답하는 호출은 같은 실행에 속하더라도 각자의 접두부와 커서를 사용한다. 도메인 이벤트 커서는 호출별 텍스트 커서와 독립적이다.

workspace의 활성 Run은 하나지만 탭은 여러 개일 수 있다. 탭별 controlRevision 갱신과 conflict UI가 필요하다. SSE가 끊겼다고 Run을 자동 취소하지 않는다. 승인 대기 상태를 유지한다.

SSE의 일반 미전송 데이터는 다음 UTF-8 frame을 포함해 1 MiB로 제한한다. 초과하면 이미 쓴 prefix를 flush하고 연결을 종료하여 재접속 cursor가 앞으로 진행한다. 단일 committed domain event가 1 MiB보다 크면 구독을 먼저 해제하고 기존 prefix를 flush한 뒤, 그 이벤트 하나를 64 KiB 이하의 UTF-8 바이트 조각으로 순차 전송한다. 각 쓰기의 완료를 기다리며, 완전한 frame을 보낸 뒤 연결을 닫는다. 10초 동안 flush되지 않는 소켓은 강제 종료한다. 다음 연결은 완전히 받은 이벤트의 cursor부터 재개한다. 기존에 저장한 큰 이벤트도 생략·축약하지 않는다.

추가 전송 큐는 1 MiB 이내이고, 큰 이벤트 전송·파싱에는 현재 domain record 하나의 직렬화 크기에 비례하는 메모리가 필요하다. HTTP 입력의 2 MiB 제한이 patch의 before+after나 기존 내부 기록의 event 크기를 제한하지는 않는다. 클라이언트는 서버 형식의 domain frame 하나를 끝까지 조립한 뒤 RunEvent schema를 검사한다. 잘못된 domain event는 오류로 중지하고 무한 재시도하지 않는다. 고정 상한 예외는 128자 이내의 서버 형식 domain 헤더에만 적용한다. domain이 아닌 frame·주석·불완전 헤더는 2 MiB UTF-8 이내다. 비영속 텍스트 frame·heartbeat는 큰 domain event의 예외를 사용하지 않는다.


## 등록 웹 문서의 출처

`read_document({sourceId})`는 live Run의 기존 입력 도구 경로에서만 HTTPS를 수집한다. HTML은 plain text로 추출하며 결과에 `sourceId`, 불변 `documentId`, `source` metadata를 포함한다. 원문/본문 hash, 최초·최종 URL, 수집 시각, extractor 버전과 비신뢰 출처 표시를 보존한다. 같은 URL의 새 수집은 기존 문서를 덮지 않는다. 직접 document import는 기존 plain text/Markdown만 허용한다.

인증된 `GET /api/v1/documents/:documentId/source`는 `{ metadata, rawText }` JSON을 반환한다. `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`를 사용하고 HTML로 렌더링하지 않는다. 형식이 잘못된 ID는 400, 등록 출처가 없는 문서는 404다. 원문과 추출 본문은 함께 보존하며 이전 문서를 덮어쓰지 않는다.


## Ultra 제거

Ultra는 제거됐다. `POST /api/v1/runs/auto`, 세션 메시지, `autoRoute`를 싣는 시작 요청과 회의 인계 실행은 `qualityPreset`·`ultra`를 알 수 없는 필드로 400 거절하고 아무것도 시작하지 않는다. `select_candidate`·`cancel_candidate` Run command와 `/runs/:id/candidates…` 경로는 없다(각각 400·404).

Bell의 2026-10-25 결정에 따라 이전 Ultra 기록은 읽지 않는다. `candidate.comparison_changed` event, `execution.created.candidateId`, `autoRoute.qualityPreset`·`autoRoute.ultra`는 어떤 schema에도 없다. 저장소에 Ultra Run이 있어도 서버는 시작한다. snapshot의 `autoRoute`가 `qualityPreset`이나 `ultra`를 가진 Run은 모든 `/api/v1/runs/:runId…` 경로에서 `TARGET_NOT_FOUND`(404)와 "This run used Ultra, which was removed; it cannot be opened."로 거절되고, 그 snapshot·event는 client에 보내지 않는다. 끝나지 않은 Ultra Run은 다른 Run처럼 재시작 때 중단된다. 그 Run의 "다시 요청"과 Ultra를 기록한 회의 인계의 시작·재전송은 거절하며, 사람이 요청을 새로 보낸다. 세션 항목에 저장된 Ultra 선택은 무시한다.


## 사용자 PTY 전송과 복구

정본 schema는 `packages/contracts/src/terminal.ts`다. 기존 Host/Origin/cookie/CSRF 경계를 유지한다. input/resize만 일반 mutation 횟수 대신 host 공통 1초당 120 frames·256KiB 예산을 사용한다. malformed frame도 예산에 포함한다. ack는 host 수신 확인이며 명령 완료가 아니다. UI는 UTF-8 16KiB로 나누되 64KiB 대기 입력을 넘는 전체 붙여넣기는 거절하며, 연결 유실로 확정되지 않은 입력은 자동 재전송하지 않는다. 적용 전 제한에서 반환한 429는 Retry-After(초)만큼 기다린 뒤 원래 입력 순서·프로세스 generation·controller generation으로 재시도할 수 있다. 연속 대기 input은 16KiB 안에서 합치되 resize와 순서를 바꾸지 않고, 64KiB 큐 한도에는 전송 중인 입력도 포함한다.

출력은 최초 크기와 처음부터의 ANSI/resize 순서를 4MiB까지 보관한다. 초과하면 prefix를 폐기하고 replayAvailable=false로 표시한다. 이미 연결된 화면은 이어 읽지만 새 화면이나 cursor gap에 임의 ANSI tail을 주어 복구 성공으로 표시하지 않는다. 종료 후 보관은 5분이며 그 뒤 재생 불가를 명시한다. status metadata는 출력 cursor를 전진시키지 않는다. client는 xterm write callback 완료 후 cursor를 갱신한다. 느린 viewer는 기존 bounded SSE writer로 분리하고 셸은 유지한다.

터미널은 Run과 다른 사용자 owner이고 host 공통 12 process permits를 사용한다. 공유를 허용하지 않는 host에서는 터미널이 워크트리의 writer를 잡아, 터미널을 실행 중인 사본은 파일 저장/새 writer Run을 거절한다. 로컬 host에서는 [공유 개발 모드](workbench.md#공유-개발-모드)대로 다른 작업과 나란히 돈다. 다른 사본의 Run 취소는 이 PTY의 종료 요청이 아니다. Linux는 boot ID/PID/startTicks/SID를 확인하고 동일 session의 실행 중 descendant가 사라진 뒤 예약을 해제한다. host 재시작은 명령을 재실행하지 않으며 uncertain owner를 용량에 복원한다. 저장된 identity를 증명할 수 없는 중단 구간이나 setsid/daemon 이탈은 완전한 OS 격리/자동 회수로 주장하지 않는다.

## 부분 모델 출력 읽기

인증된 Run snapshot 응답은 선택적인 `partialOutputs`를 포함한다. 키는 snapshot의 알려진 모델 호출 ID이고 값은 `{ text, next, truncated }`이다. 완료된 확정 응답이 있는 호출은 포함하지 않는다. 이 데이터는 로컬의 비공개 출력 접두부이며 projection·event·산출물·사용량 판정에 포함되지 않는다. 오래된 저장소 또는 기록에는 필드가 없어도 된다.
