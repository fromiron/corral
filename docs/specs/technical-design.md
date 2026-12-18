# Corral — 상태·전이·통신 상세 설계

현재 [구조](architecture.md)와 [실행 경계](execution-and-safety.md)를 설명하는 상세 계약이다. 인터페이스 코드 블록은 책임을 설명하는 개념 예시이며 설치된 Pi API나 그대로 컴파일할 코드가 아니다. 실제 타입·호출은 해당 패키지의 현재 소스·문서에서 확인한다.

[하네스 계약](harness-contract.md)은 도구와 권한을, [Desktop 계약](desktop-contract.md)은 호스트·명령·동시성을, [Workbench](workbench.md)는 화면의 동작을 정한다.

## 1. 아키텍처 결정

Coordinator가 요청의 각 회차를 시작하고 결과를 확정한다. Pi와 ACP는 작업을 실행하고 관측을 전달한다. 일시정지와 승인 대기 중에도 취소를 접수한다. 서버는 확정한 사건을 SQLite에 저장하고 Studio에 전달한다.

### 1.1 구성도

```mermaid
flowchart TB
  UI[Corral Studio: Session / Reins / Run views]
  API[Fastify: commands / queries / SSE]
  C[Run Coordinator: serial command admission]
  DB[(SQLite: events + projections + artifacts)]
  H[Host model transport]
  FX[Effect dispatcher]
  P[Pi workers]
  T[Registered tools]
  M[Model providers]
  UI --> API --> C
  C --> DB
  DB -->|committed events| API
  C --> FX
  FX --> A[ACP driver]
  A -->|observations| C
  FX --> P
  P -->|tool and context RPC| C
  P --> H --> M
  FX --> T
  P -->|observations| C
  T -->|results| C
```

### 1.2 상태 소유 표

| 데이터 | 쓰기 권한 | 캐시/사본 | 금지 |
|---|---|---|---|
| 작업 방식 | 파일 저장 서비스 | 편집 초안 | 진행 중인 요청에 덮어쓰기 |
| 요청·Run·Task·Execution·Approval | Coordinator | SQL 투영, UI 투영 | 어댑터에서 직접 종료 확정 |
| event seq·controlRevision | Coordinator | UI watermark | timestamp로 seq 대체 |
| 외부 요청 permit·사용량 기록 | Coordinator | worker의 단회성 permit | worker가 자체 사용량 원장 만들기 |
| 대화 컨텍스트 | 요청 전 Coordinator가 스냅샷 확정, Pi는 실행용 사본 | Pi 세션 | 과거 요청 snapshot 수정 |
| 스트리밍 텍스트 | worker 관측 → 스트림 채널 | UI buffer | 토큰 delta로 도메인 완료 추론 |
| 산출물 본문·버전 | ArtifactService, Coordinator tx 내부 | 읽기 전용 UI | 동일 version UPDATE |

이벤트 로그가 영속 이력의 기준이며, 현재 상태용 SQL projection은 같은 트랜잭션에서 갱신한다. 별도 event store 서비스나 분산 CQRS 플랫폼은 도입하지 않는다. projection을 replay해 동일 상태가 되는지 검사한다.

## 2. 모노레포와 의존 방향

실제 패키지 지도와 상태 owner는 [구조](architecture.md)에 한 번만 관리한다. `contracts/core`는 DOM·React에 의존하지 않는다. Studio는 DB·Pi·credential 저장소에 직접 접근하지 않으며 Repository·adapter 경계를 따른다. 내부 workspace 패키지의 존재는 공개 SDK 호환성이나 npm 배포를 뜻하지 않는다.

## 3. 식별자·revision·시간

| 필드 | 의미 |
|---|---|
| `requestId` | 접수한 WorkRequest ID |
| `revision` | 해당 요청의 제어·결정을 보호하는 판 |
| `round` | 같은 요청의 최초 회차 1부터 시작하는 번호 |
| `runId` | 한 회차의 실행 ID |
| `controlRevision` | 사용자가 패치/개입 정책을 변경할 때의 revision. token delta마다 바뀌지 않음 |
| `runSeq` | 모든 영속 RunEvent의 순서, Run 내부에서 단조 증가 |
| `purpose` | 실행이 맡은 일과 허용 범위 |
| `taskId` | 완료 대상 업무 |
| `executionId` / `attemptNo` | 실제 시도 / 동일 업무의 시도 번호 |
| `parentExecutionId` | 하위 실행의 취소·소유 계보 |
| `modelCallId` / `toolCallId` | 요청/도구 실행. retry는 새 ID |
| `commandId` | 클라이언트가 생성하는 멱등 명령 ID |
| `effectId` | 외부 효과의 단회 실행 ID |
| `contextSnapshotId` | 그 요청이 실제로 사용한 입력·지시·설정 |
| `directiveId` / `patchId` | 자연어 지시 / 설정 변경 |
| `criteriaVersionId` | 완료 기준의 불변 버전 |

ID는 주입 가능한 UUID 생성기로 만들고 순서는 ID가 아니라 runSeq로 판단한다. wall 시각은 ISO UTC, timeout은 monotonic clock을 사용한다. UI에서 로컬 시간으로 변환한다. 테스트는 Clock/ID provider를 주입한다.

명령 입력은 정규화한 JSON을 해시한다. 객체 키를 정렬하고 순서가 의미 있는 배열은 보존한다. `NaN`, 함수 등 JSON으로 표현할 수 없는 값은 거절한다. 사용자 비밀은 사본에 넣지 않는다. 모델과 단가·기능 해석은 실행 당시 값으로 고정한다.

## 4. 실행 입력

[작업 방식](features/playbook.md)의 원본과 [요청·회차](llm-runtime.md#요청과-회차)의 실행 사본을 분리한다. 작성창과 CLI의 준비 확인은 같은 입력을 해석한다. 대기열에 저장한 뒤 원본을 편집해도 접수한 지침을 바꾸지 않는다. 실행 직전 허용 범위를 잃었으면 멈춘다.

Coordinator는 각 실행 목적에 맞게 `ExecutionSpec`을 만든다. 일반 대화와 회의는 주 작업 하나로 시작한다. 검사에 모델 설정이나 프롬프트가 필요하지 않다. 위임과 질문은 실제로 요청을 접수했을 때만 작업과 실행을 만든다.

## 5. Coordinator 명령 처리

### 5.1 원자적 경계

Coordinator는 요청과 그 회차별 명령을 직렬로 처리한다. 네트워크와 작업자 종료를 기다리는 동안 명령 처리를 막지 않는다. 오래 걸리는 작업은 효과로 넘기고, 완료 관측은 새 명령으로 돌아온다.

```text
1. 세션/actor/대상/명령 스키마 확인
2. commandId + payloadHash 조회: 동일 재전송은 기존 receipt 반환
3. expectedControlRevision / target epoch 확인
4. 순수 decide(state, command) → events + effect intents + receipt
5. SQLite transaction:
   command 기록, seq 배정, events INSERT,
   projection 적용, artifact 본문 INSERT, effect intents INSERT
6. commit 성공 후 UI로 영속 events를 publish
7. commit된 effect만 dispatcher에 전달
8. effect result를 새 observation command로 처리
```

commit 실패 시 외부 효과를 시작하지 않는다. storage가 쓰기 불가면 admission을 닫고 활성 효과를 best-effort 취소한다. 영속 기록을 남길 수 없는데 정상 계속하지 않는다.

### 5.2 event와 command

command는 의도, event는 확정된 사실, effect는 프로그램 밖에서 수행할 일이다. `cancel_requested`는 사실이지만 `cancelled`와 다르다. 모델이 “완료”라고 말한 메시지는 관측이며 Task completion 확정 명령을 대체하지 않는다.

`commandId`가 같고 payload가 다르면 HTTP 409 `IDEMPOTENCY_CONFLICT`. controlRevision이 오래되었으면 409 `STALE_CONTROL_REVISION`. 취소는 같은 scope에 멱등이며 급한 전체 취소를 불필요한 revision 충돌로 막지 않는다. 대상 runId/executionId 존재·권한은 반드시 검사한다.

### 5.3 외부 효과의 보장

로컬에서 `effect.admitted`를 확정하는 순간이 신규 실행 허용의 선형화 지점이다. 취소 fence 이후 대상 scope의 새 effect를 admit하지 않는다. 취소 이전에 이미 허가된 worker 요청의 실제 network 시작 관측이 나중에 도착할 수 있으므로 시간순 start 이벤트만으로 위반을 오판하지 않는다.

분산 공급자의 ‘정확히 한 번 실행’은 보장하지 않는다. timeout으로 성공 여부가 불명확한 요청을 조용히 자동 재시도하지 않는다. 읽기 성격의 안전한 요청에만 명시된 재시도 정책을 적용하고 매번 새 modelCallId와 사용량을 기록한다.

프로세스 중단 뒤 미확정 효과를 자동 재발행하지 않는다. [중단된 작업 이어가기](features/interrupted-work.md)는 같은 요청 안에서 원래 실행의 관측과 종료를 확인한 뒤 별도의 후속 실행을 접수한다.

### 5.4 Admission gate와 observer

모델 요청·도구 승인·도구 실행 검사는 Coordinator 생성 시 등록한 gate 목록으로 수행한다.

| stage | 시점 | 기본 gate (등록 순서) | 거절 결과 |
|---|---|---|---|
| `model.request` | 모델 슬롯을 잡기 전 | 없음(설정한 gate만) | `limit.reached` 후 승인 대기, 반려 시 실행 실패 |
| `tool.pre_boundary` | 안전 경계 대기 전 | `question_open@1` | reply는 `observation.late` + `TARGET_TERMINAL`, 그 밖은 `tool.blocked` |
| `tool.authorize` | 경계에서 제안 시 | 도구 허용 범위, 한도 | `tool.blocked`, 필요 시 `limit.reached` |
| `tool.execute` | 실행 직전 재검사 | 도구 허용 범위, 한도 | 실행 거절 |

도구 이름·인자 형식·목적별 허용 범위·소유·읽기 범위를 확인한 뒤 위임·상주 용량·질문 수·산출물 크기 한도를 확인한다. 요청별 출력 상한은 Coordinator가 모델 능력과 남은 컨텍스트로 계산한다.

gate는 읽기 전용 view를 받는 동기 순수 함수다. 첫 거절에서 멈추고, 예외는 `POLICY_ERROR` 거절이다. view는 깊은 읽기 전용 proxy이며 쓰기는 예외가 된다. commit된 사실은 frozen이라 proxy는 같은 종류의 빈 shadow를 감싸고 실제 값을 읽어 온다(frozen 속성에 다른 객체를 돌려줄 수 없는 Proxy 불변식 때문). observer(`model.prepared`, `model.finished`, `tool.finished`)는 commit 뒤 비동기로 실행되며 Coordinator가 fence를 확인한 sink로만 기록한다. 안전 경계·슬롯·승인 생성·ID·commit은 gate가 아니다.

## 6. Run·Execution·Task 상태

### 6.1 Run

`created → validating → running`. 일반 제어 상태는 `running / pausing / paused / awaiting_user / cancelling`. 종료 상태는 `succeeded / failed / cancelled / interrupted`.

자식이 메시지를 기다리는 동안 다른 실행은 일할 수 있다. 사람의 답을 기다리는 승인이 열리면 Run은 `awaiting_user`다. 그 응답을 기다리는 실행만 멈춘다. 일시정지와 취소는 명시적 제어 상태다. Run의 종료만으로 상위 [요청](llm-runtime.md#요청과-회차)의 완료를 추론하지 않는다.

```mermaid
stateDiagram-v2
  [*] --> created
  created --> validating
  validating --> running
  validating --> failed
  running --> pausing: pause
  pausing --> paused: effects drained
  paused --> running: resume
  running --> awaiting_user: explicit approval or input
  awaiting_user --> running: resolved
  running --> cancelling: cancel
  pausing --> cancelling: cancel
  paused --> cancelling: cancel
  awaiting_user --> cancelling: cancel
  cancelling --> cancelled: all owned effects settled
  cancelling --> failed: termination unconfirmed
  running --> succeeded: output verified
  running --> failed: unrecoverable error
```

프로세스 종료 후 비종료 상태에서 interrupted로 전이하는 복구 규칙은 별도이며 diagram의 정상 경로와 구분한다. 이미 종료한 Run은 재시작되지 않는다.

### 6.2 Execution

`queued / ready / active / waiting_children / waiting_message / waiting_approval / pausing / paused / cancelling / succeeded / failed / cancelled`.

`active`와 함께 `activity=model|tool|finalizing`을 표시한다. 논리 생명주기와 현재 활동을 구분하면 tool-start 이벤트 하나 때문에 전체 Task 상태가 뒤집히는 일을 피할 수 있다. UI 표시 상태는 두 필드를 조합한다.

WaitingOn에는 `kind, targetIds, reasonCode, since, deadline, required`를 둔다. 단순한 자유문장만 저장하지 않아 재접속·로컬라이징·취소 전달에 사용할 수 있게 한다.

### 6.3 Task

Task는 수행할 업무와 부모 관계를 고정한다. `activeExecutionId`는 시도마다 바뀔 수 있다. 작업을 취소하면 현재 시도와 소유한 후손을 취소한다. [범위 취소](features/reins.md#필수-작업의-범위-취소)를 확정한 뒤에 부모의 대기를 푼다.

## 7. Pi Adapter와 worker 프로토콜

### 7.1 채택 범위

기본 실행은 Pi **agent-core + pi-ai**를 사용한다. 실행에 고정된 하네스는 worker 안에서 **coding-agent SDK**를 사용한다. [어댑터 의존성](../../packages/adapter-pi/package.json)에서 Pi 라이브러리의 버전을 함께 고정한다. 프로젝트 자동 탐색과 내장 셸·파일 도구는 끄고, 핀 고정 리소스와 Corral broker만 제공한다. SDK provider가 받은 최종 context를 기록하고 요청마다 host permit을 받는다. agent-core는 request 준비, 도구 전후 훅, 이벤트, 취소 연결점을 제공한다. 정확한 호출 순서는 잠근 버전의 소스로 contract test한다.

broker의 `read`는 Pi가 줄 단위로 나눠 보여줄 수 있게 파일 전체 본문을 worker에 넘긴다. `edit`는 바꿀 원문을 정확히 제시하므로 같은 내용의 파일을 일부라도 읽었으면 허용하고, 파일 전체를 바꾸는 `write`와 `write_file`은 모든 범위를 읽은 뒤에만 허용한다. 읽은 뒤 파일이 바뀌면 둘 다 거부한다.

호스트는 실행 상태와 [인증·요청 전송](llm-runtime.md#request-ownership-and-transport)을 소유한다. 작업자는 실행 컨텍스트와 허용된 도구만 갖는다. 별도 프로세스는 종료·장애를 격리한다. 신뢰하지 않은 확장 코드를 실행할 보안 경계로 쓰지 않는다.

### 7.2 Corral 포트

```ts
interface AgentAdapter {
  start(input: AgentStartInput, host: AgentHost): Promise<AgentHandle>;
}
interface AgentHandle {
  cancel(reason: string): Promise<void>;
  waitForSettlement(): Promise<AgentSettlement>;
  pushDirective?(directive: DeliveredDirective): void; // 다음 요청에 실을 지시가 생겼음을 알린다
  interrupt?(directive: DeliveredDirective): void; // 진행 중인 모델 응답을 끊고 지시를 다음 요청에 싣게 한다
  requestCompaction?(commandId: string): void;
}
interface AgentHost {
  prepareModelRequest(record?: ModelRequestRecord, preparation?: RequestPreparation): Promise<RequestPermit>;
  modelRequestDispatched?(modelCallId: string): Promise<void>;
  pendingDirectives?(): DeliveredDirective[];
  authorizeTool(proposal: ToolProposal): Promise<ToolAuthorization>;
  executeTool(toolCallId: string): Promise<ToolOutcome>;
  invokeTool(proposal: ToolProposal): Promise<ToolOutcome>;
  observe(observation: AgentObservation): Promise<void>;
  streamText(delta: TextDelta): void;
}
```

정본은 `packages/contracts/src/ports.ts`다. 일시정지는 핸들의 동작이 아니다. Coordinator가 다음 요청의 허가를 내주지 않아 안전한 경계에서 멈춘다. `interrupt`가 없는 어댑터에서 끼어들기는 다음 요청 전달로 낮아진다([Reins](features/reins.md)).

지시 큐는 worker 내부의 유일한 비가시 상태로 두지 않는다. Coordinator가 directive 상태를 보관하고 request permit을 발급할 때 실제 요청 snapshot을 확정한다. Pi의 steering hook은 이 확정된 지시를 전달하는 수단이지 command 성공의 근거 자체가 아니다.

### 7.3 요청 생명주기

`request.proposed → admission/context snapshot → worker dispatch → response stream → finalized usage/message → tool proposals → next request`.

독립된 조사 실행은 병렬로 진행할 수 있다. 각 실행 안에서 작업자 관측과 실제 도구 실행을 구분한다. Pi의 `tool_execution_start`가 먼저 오더라도 Corral이 승인하고 시작하기 전에는 실행됐다고 기록하지 않는다. 차단된 도구에는 성공 기록이 생기지 않는다.

### 7.4 IPC

worker→host는 `prepare_request`, `invoke_tool`, `observe`, `settled`; host→worker는 `permit`, `tool_result`, `pause`, `cancel`을 제공한다. 각 프레임에 protocolVersion, executionId, requestId를 넣고 schema 검증한다. 실행자의 instanceId나 권한을 모델이 보내는 인자로 신뢰하지 않는다. 해당 worker 채널의 바인딩으로 결정한다.

stderr와 stdout을 프로토콜로 혼용하지 않는다. 구조화 IPC 채널을 쓰고 diagnostic log는 별도로 수집·마스킹한다. worker의 예기치 않은 exit는 실패 관측이며 active Task를 조용히 completed로 바꾸지 않는다.

### 7.5 취소와 강제 종료

cancel은 먼저 Coordinator의 admission fence를 기록하고, worker에 Abort를 전달하며 backend tool fetch도 abort한다. 10초 안에 정리되지 않은 worker는 종료시킨다. child의 child를 worker가 직접 만들지 않고 모든 spawn을 host가 수행하므로 후손 registry가 완전해야 한다.

작업자가 종료된 뒤에도 원격 처리 여부는 모를 수 있다. 사용량은 미확인으로 남기고 원인을 기록한다.

## 8. 스케줄링·협업 프로토콜

### 8.1 슬롯

모델 호출 semaphore와 tool 호출 semaphore를 구분한다. 준비 대기 중 Task나 child 종료를 기다리는 parent가 모델 슬롯을 잡지 않는다.

resident worker는 총 활성/대기 instance 12개로 제한한다. 동적 spawn/ask는 자식 worker 용량을 먼저 원자적으로 예약하고, 부족하면 전체 요청을 `RESOURCE_CAPACITY`로 거절한다. 부모를 먼저 waiting으로 바꾼 뒤 worker를 무기한 queue에 넣지 않는다. 모델 호출 permit 대기는 FIFO queue로 처리해도 되지만 resident process 용량 대기와 혼동하지 않는다. spawn batch는 용량 예약 전 일부만 생성하지 않는다. 기다리는 부모가 process 슬롯을 채워 자식을 시작할 수 없게 되는 반례를 테스트한다.

호스트가 소유하는 프로세스 묶음(worker, 명령, 터미널, 언어 서버, 등록 검사)은 자리 12개를 함께 쓰고, 차면 기다리지 않고 바로 거절한다. [자동 검사](harness-contract.md#h5-등록-검사)는 이 12개를 쓰지 않고 따로 센 자리 2개만 쓴다. 자동 검사가 자리를 다 써도 12개는 그대로이고, 12개가 찬 것은 자동 검사를 막지 않는다.

### 8.2 프로토콜 도구

| 도구 | 입력 요약 | 서버 측 효과 |
|---|---|---|
| `spawn_subagents` | title과 조사할 내용 목록 | [병렬 조사](features/delegation-view.md) 범위와 한도 내에서 자식 작업·실행 생성 |
| `await_tasks` | 소유 child taskId 목록 | all 완료 또는 구조화된 실패/취소 결과 |
| `ask` | 허용한 수신자, 질문과 근거 참조 | 해당 질문에 대한 응답 대기 |
| `reply` | questionId, body, evidence | 열린 질문/담당 검증 후 단회 응답 |
| `read_artifact` | scope 안의 artifactId/version | 해석된 버전과 read event |
| `submit_review` | [독립 검토](llm-runtime.md#독립-검토)의 판정과 근거 | 검토 시도와 고정한 대상에 귀속 |
| `run_check` | 등록 검사 참조 | [해당 실행의 검사 기록](features/proof-brief.md#필수-검사-근거) |

실행 목적별로 필요한 도구만 제공한다. 요청과 실행 소유자, 시도와 권한은 호스트가 고정한다. 모델이 전달한 인자로 이를 바꿀 수 없다.

### 8.3 질문 응답

질문에는 한 번만 응답한다. 응답에 별도 실행이 필요하면 질문자의 자식으로 기록한다. 응답 실행에는 질문과 명시적으로 허용한 근거만 전달한다. 다른 실행의 비공개 대화나 권한을 상속하지 않는다.

`reply`가 먼저, cancel이 나중에 확정되면 답변 결과는 보존하되 이후 Task 상태 정책을 적용한다. cancel/timeout이 먼저 확정되면 늦은 reply는 `message.reply_ignored` 감사 기록으로만 남긴다. 동일 답변을 두 번 submit해도 질문자가 두 번 깨어나지 않는다.

### 8.4 진행 없음

새 메시지 자체는 진전이 아니다. 완료한 child task, 새 제출 산출물, 승인 해결, 검토 기준의 충족 변화를 관측한다. 동일 내용 hash의 연속 산출물은 경고다. 자동 판단이 잘못될 수 있으므로 no_progress는 실행을 멈추거나 끝내지 않고 경고로 남긴다([LLM 런타임](llm-runtime.md)).

## 9. Context·산출물·검토

### 9.1 ContextSnapshot

컨텍스트에는 실행과 호출 ID, 목적과 지침 해시, 설정과 기준 버전, 순서대로 실은 지시와 메시지, 해석된 산출물 참조, 실제 모델, 허용한 도구와 입력 요약의 해시를 기록한다. 요청 본문은 로컬 비공개 기록으로 보관하고 기본 공개 내보내기에서 제외한다.

directive 내용은 snapshot에서 역추적 가능해야 한다. 스냅샷은 새 모델 호출마다 불변으로 만든다. provider가 입력을 처리했다는 확정이 없으면 delivered/unknown 구분을 남긴다. 모델이 실제로 지시를 지켰다는 증거는 별도의 평가다.

### 9.2 버전과 결과

접수한 입력과 지시, 명시적으로 허용한 자료, 확정된 자식 작업의 제출과 답변만 각각의 입력 경계에서 해석한다. 읽은 버전은 해당 실행 시도와 함께 기록한다. ‘최신’으로 조회했더라도 다음 호출에서 같은 버전을 가정하지 않는다. 보완은 직전 회차에서 확정한 버전과 실패 근거를 읽는다.

산출물 초안은 제출과 구별한다. [최종 답변](llm-runtime.md#publication)은 Coordinator가 원래 호출을 참조하는 불변 결과로 확정한다. 그 뒤 필요한 [독립 검토](llm-runtime.md#독립-검토)와 [결과 채택](features/reins.md#요청-제어와-결과-채택)은 해당 버전과 그 기준에만 귀속된다.

## 10. 사용량·patch·경합

### 10.1 사용량 기록

사용량은 model call마다 공급자가 반환한 usage로 기록하며, 상한이나 예약은 없다. 사용량을 모르는 채 끝난 요청은 미확인으로 남긴다. 나중에 같은 modelCallId의 usage가 확인되면 한 번만 기록한다.

modelCallFinished 이벤트 재전송이 비용을 두 번 더하지 않는다. input/cached/reasoning tokens는 공급자 의미가 다르므로 rawUsage와 normalizedUsage를 함께 저장한다. 모든 토큰 수를 무조건 합산해 청구 토큰이라고 부르지 않는다.

금액은 출처 있는 rate card로만 추정한다. rate card가 없으면 금액은 null과 이유를 반환한다.

### 10.2 패치 충돌

미래 설정 변경은 현재 대상과 `expectedControlRevision`을 확인한다. 같은 대상의 설정을 두 창에서 동시에 바꾸면 먼저 확정된 것만 적용하고 나머지에는 충돌을 알린다.

아직 활성화하지 않은 실행의 설정은 `execution.activated` 시점에 고정한다. 이미 시작한 실행은 모델이나 권한을 바꾸지 않고 새 지시를 다음 모델 요청에 받을 수 있다. 확정한 입력·결과와 기준을 덮어쓰지 않는다.

### 10.3 경합 표

| 경합 | 먼저 확정된 사실 | 다음 처리 |
|---|---|---|
| steer vs request prepare | snapshot 먼저 | 지시는 그다음 요청 대상 |
| steer vs execution finish | finish 먼저 | TARGET_TERMINAL, 새 작업/다음 회차 안내 |
| cancel vs tool completion | cancel 먼저 | 감사·usage만 허용, Task 부활 금지 |
| reply vs question timeout | timeout 먼저 | late reply ignored |
| 결과 채택과 대상 변경 | 대상 변경 먼저 | 현재 대상 재확인 요구, 승인 미기록 |
| 범위 취소 뒤 늦은 결과 | 확인된 현재 시도의 취소 우선 | 원래 시도의 사용량과 관측만 기록 |
| 작업 방식 편집과 실행 | 별개 버전 | 대기 또는 실행 중인 요청의 사본 유지 |

## 11. SQLite 데이터 모델

DB는 로컬 디스크에 둔다. 네트워크 파일시스템의 WAL 지원을 가정하지 않는다. `foreign_keys=ON`, WAL, 적절한 busy timeout, 강한 동기화 설정을 명시하고 실제 driver 테스트를 한다. SQLite의 트랜잭션/WAL 기능을 사용하되, 외부 모델 호출까지 DB 원자성이 확장된다고 해석하지 않는다.

새 프로필의 빈 DB에서 시작한다. 기존 사용자 데이터나 작업 폴더를 변경하지 않는다. 독립 서버의 기본 사본은 사용자 데이터 디렉터리 안의 `playbook-profile/worktrees`에 둔다. 명시한 `worktreeRoot`는 그대로 쓴다. [작업 방식](features/playbook.md)의 편집 원본은 Markdown 파일이다. 검색 색인과 승인한 버전, 접수한 사본은 서로 다른 수명을 갖는다.

영속 기록에는 요청과 회차의 귀속, 요청 revision, 실행별 스냅샷, 작업과 시도, 부모 실행, 명령 ID와 내용 해시·영수증, 순번이 있는 사건, 효과와 소유자, 모델 호출과 컨텍스트, 지시, 승인과 대상, 불변 산출물 버전이 포함된다. 같은 명령의 재전송과 같은 회차의 재진입은 기존 기록을 가리킨다. 원본과 현재 투영을 같은 트랜잭션에서 갱신한다. 테이블과 제약은 [SQLite 저장소](../../packages/storage-sqlite/src/database.ts)가 정한다.

## 12. HTTP·SSE 계약

### 12.1 전송과 적용

경로, 스키마와 영수증은 [API 계약](api-contract.md)을 따른다. UI는 명령을 보낸 뒤 대기 표시를 하고 [실행 제어](features/reins.md)의 확정 사실을 읽어 일시정지·취소·완료 상태를 갱신한다.

### 12.2 SSE 재연결

영속 domain event에는 SSE `id`로 runSeq를 사용한다. snapshot을 읽어 watermark N을 받고 `after=N`으로 구독한다. replay 쿼리와 live 구독 사이 누락이 없도록 서버가 구독 버퍼를 만든 뒤 high watermark까지 DB에서 전송하고 버퍼를 중복 제거한다.

UI는 중복 seq를 무시하고 기대 seq에 gap이 있으면 복구 쿼리를 한다. 알 수 없는 schemaVersion을 받으면 표시를 중지하고 갱신 필요를 알린다. snapshot의 seq보다 오래된 이벤트를 적용하지 않는다.

텍스트 delta는 별도의 비영속 `stream_frame`이며 modelCallId+chunkIndex로 구분한다. 기본 replay의 기준은 최종 메시지 스냅샷이다. 모든 토큰을 SQLite 이벤트로 저장하지 않는다. 스트림 gap에는 최종 메시지 조회로 복원하고, 근거 없는 텍스트를 이어 붙이지 않는다.

slow client queue가 상한을 넘으면 무제한 메모리 축적 대신 연결을 끊고 재동기화를 요청한다. domain event는 DB에서 다시 읽을 수 있고, delta는 최종 텍스트로 복구한다.

## 13. 프런트엔드 상태·상호작용

### 13.1 데이터 소유

작성창과 [작업 방식](features/playbook.md) 편집기는 초안을 소유한다. 실행 화면은 서버에서 확정한 기록을 읽고, Reins는 보낼 명령과 접수 상태를, 스트림 버퍼는 아직 끝나지 않은 텍스트를 보관한다. 같은 실행의 상태를 여러 캐시에서 독립적으로 고치지 않는다.

### 13.2 렌더링과 접근성

[실행 기록](features/execution-monitor.md)은 관측된 실행 단위와 위임 관계, 검사, 회차를 표시한다. 긴 기록은 보이는 범위 위주로 그린다. 화면 갱신을 묶어도 영속 순서와 명령 영수증을 잃지 않는다.

작업 방식 선택과 편집, 실행 제어는 키보드만으로도 조작할 수 있다. Escape로 제어 영역을 닫으면 원래 실행 항목에 초점을 돌린다. IME 조합 중 Enter로 저장하거나 전송하지 않는다. 상태 설명은 중요한 전이만 읽어 준다. 색과 움직임 외의 구분을 제공하며 움직임 줄이기를 따른다.

## 14. 보안 경계와 자료 읽기

모델 provider와 검색 API는 고정된 설정의 endpoint만 사용한다. 사용자 문서 본문이나 모델 응답에서 endpoint/key를 바꾸게 하지 않는다. model profile은 server side capability registry로 해석하고 client export에는 secret ref도 최소화한다.

local bootstrap token의 수명과 교환은 [API 인증 계약](api-contract.md)을 따른다. 로그/URL query에 secret을 남기지 않는다. UI·API same-origin을 기본으로 하며 CORS wildcard는 금지한다. state-changing request는 session+CSRF+Origin 검증을 수행한다. DNS rebinding을 고려해 Host allowlist를 둔다.

외부 문서 fetch는 HTTPS, URL canonicalization, 모든 A/AAAA 주소 검사, private/link-local/loopback/metadata 차단, 리다이렉트 hop마다 재검사, 실제 연결 주소 pinning, 응답 크기·압축 해제 크기·time limit, 허용 MIME을 적용한다. 사용자가 승인한 URL이어도 네트워크 안전 검증을 건너뛰지 않는다.

MVP 자료는 등록한 text/Markdown와 안전하게 추출한 HTML text다. PDF·Office parser·OCR는 제품 runtime에는 넣지 않는다. source import 과정에서 script·외부 리소스를 실행하지 않는다. jsdom/Readability를 사용하면 resource loading과 script execution을 켜지 않으며 파서 기능이 보안 sandbox를 대체하지 않는다.

등록 문서 검색은 로컬에서 실행한다. [공개 웹 검색](features/web-research.md)은 Corral 서버가 관리하는 Ketch CLI에서 실행하고, 결과 검증과 본문 수집은 입력 레지스트리가 맡는다.

## 15. 모델과 도구의 적용 경계

`AgentAdapter`는 모델·도구 관측을 [실행 제어](features/reins.md)에 연결한다. [ACP](features/acp-adapter.md)의 내부 작업처럼 볼 수 없는 값은 미확인으로 남긴다.

비동기 준비와 마지막 동기 검증·커밋을 분리한다. 관찰자는 요청을 변경하지 않는다. 고정된 모델 기능과 실행 목적별 권한을 요청 permit, 두 Pi worker와 최종 payload 검증까지 전달한다.

### 리소스 관리

스킬·Hook·MCP 관리 화면을 분리한다. 별도 관리 메타데이터와 요청 receipt는 실행 snapshot을 변경하지 않는다. 기본 Harness 편집은 profile/default CAS를 원자적으로 반영하며 MCP 연결 시험은 고정 설정·인증·워크트리에 묶는다.
