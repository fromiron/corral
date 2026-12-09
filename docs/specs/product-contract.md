# Corral 제품·실행 상세 계약

초기 v0.1 스펙에서 유효한 상세 규칙을 이관하고 후속 승인 범위를 연결했다. 이 문서는 구현 완료 보고서나 실행 계획이 아니다.

## 0. 적용 범위와 변경 근거

사용자 확정 요구와 이 문서군에 따라 제품·기능·기술 계약을 해석한다. 기본 대화, Desktop·동시 Run·명령·Hashline, 추론 적용은 초기 설계 이후 추가된 현재 계약이다. 복수 모델 Ultra는 제거됐다. 과거 제외 목록을 근거로 현재 기능을 제거하지 않는다.

D&D·협업·Loop·Reins와 Coordinator 소유권은 유지한다. 상세 상태와 스키마는 [기술 설계](technical-design.md), [API 원본](api.md), [기능 명세](features/)를 함께 확인한다. 날짜나 코드의 존재만으로 계약 충돌을 해소하지 않는다.

## 1. 제품 목표와 사용자

### 1.1 핵심 사용자 경험

사용자가 **코드나 YAML 편집 없이** 조사·작성·검토 팀을 구성한다. 조사자가 자식 에이전트를 호출하고, 작성자가 조사자에게 질문하며, 검토 반려가 다음 반복의 수정 작업으로 이어진다. 사용자는 그 도중 지시·미래 모델 설정·한도를 바꾸거나 일부 작업을 멈출 수 있다. 화면에서 각 변경의 접수·적용·결과 연결을 확인한다.

세 가지 제품 질문을 동등하게 검증한다.

1. **설계:** 내가 만든 노드·연결·역할 설정이 실제 실행을 바꾸는가?
2. **협업:** 작업·질문·자식 실행·산출물의 연결을 이해할 수 있는가?
3. **개입:** 바꾼 지시가 누구에게 언제 적용되는지 신뢰할 수 있는가?

### 1.2 대상과 환경

주 대상은 자신만의 LLM 에이전트 팀을 구성하려는 개발자·파워유저다. Bell의 프런트엔드 포트폴리오로서 편집 UX, 실시간 상태 관리, 접근성, 성능, 오류 복구 설계를 드러낸다. 코딩 전용 제품으로 제한하지 않지만, MVP 실사용 시나리오는 조사→작성→검토 하나로 검증한다.

**배포 형태:** 브라우저 Studio + 로컬 Node.js 서버 + SQLite 및 Electron Desktop. 한 Run 안의 병렬 작업과 과거 Run 보관을 지원한다. 모든 시작 입구의 admission, host 전체 모델·worker·process 상한, `(hostId, runId)`별 제어·SSE·사용량·자료 소유를 함께 구현해야 하며, 같은 Paddock의 동시 writer를 허용한다는 뜻은 아니다.

**포트폴리오 모드:** 동일한 편집기·상태 투영·Reins를 사용하되 실행 어댑터만 결정론적 mock으로 바꾼 정적 웹 데모를 제공한다. 실제 LLM처럼 가장하지 않으며 `Demo / Simulated agents`를 항상 표시한다.

### 1.3 성공과 비성공

성공은 단순히 최종 문서가 나오는 것이 아니다. 사용자가 화면으로 “이 버전이 왜 생겼는가”, “지금 누구를 기다리는가”, “내 지시는 전달되었는가”, “남은 추가 실행은 얼마나 허용되는가”에 답할 수 있어야 한다.

멀티에이전트가 단일 에이전트보다 항상 싸거나 정확하다는 목표는 두지 않는다. 비용·지연·품질 개선은 실제 비교 실험으로 별도 평가한다. ‘모델의 내면을 모두 보여준다’는 표현을 쓰지 않는다. 표시하는 것은 요청·응답·도구·작업·메시지·설정 등 관측 가능한 기록이다.

## 2. 이름·단위·UI 용어의 확정

### 2.1 은유는 제품 이해를 돕는 곳에만 사용한다

**Corral은 제품명인 동시에, 팀·작업 그래프·도구 권한을 감싸는 실행 경계다.** Loop와 같은 의미로 사용하지 않는다. 팀 하나가 여러 번 반복될 수 있으므로 팀의 경계와 반복 제어는 분리해야 한다.

캔버스 전체가 하나의 Corral이다. 그 안에 Loop·Team 상자와 Agent·Decision·Join·Output을 배치한다. Team 상자는 같은 정의 안의 묶음이거나 저장된 다른 Corral의 고정 revision이며, 실행할 때는 하나의 Corral 안으로 펼쳐진다. 그래서 Team은 새 실행 경계를 만들지 않는다. 규칙은 [팀 그래프 모델](features/team-graph.md)을 따른다.

| 제품/UI 용어 | 코드의 정식 타입·단위 | 의미와 경계 |
|---|---|---|
| **Corral Studio** | `apps/studio` | 설계·실행·협업·개입을 제공하는 웹 앱 |
| **Corral** | `CorralDefinition` | 하나의 팀, 그래프, 권한, 상한을 묶는 저장 가능한 정의 |
| Workspace | `Workspace` | Corral 정의·자료·실행 이력을 보관하는 로컬 디렉터리 |
| Agent | `AgentNode` / `AgentRole` | 노드는 배치, Role은 책임·프롬프트·허용 도구의 정의 |
| Loop | `LoopNode` / `LoopIteration` | 반복 범위와 특정 회차. Corral의 별명이 아님 |
| Decision | `DecisionNode` | 규칙·검토 결과·사람 승인 분기 |
| Run | `CorralRun` | 특정 정의 버전과 입력으로 시작한 실행 한 번 |
| Agent execution | `ExecutionInstance` | 특정 역할의 실제 실행 시도. 노드와 1:N |
| Task | `Task` | 목표·담당·완료 기준을 가진 업무. 실행 시도와 구분 |
| **Reins** | `ReinsPanel` 외 여러 조작 | 실행 중 사람의 개입과 그 상태 표시 전체. 범위는 [헌법](constitution.md)의 Reins, 상태 단어는 [Reins 기능 명세](features/reins.md)가 정한다. `ReinsPanel`은 그 일부를 담은 컴포넌트 이름일 뿐이다 |
| **Steer** | `SteeringDirective` | 새로운 지시를 앞으로의 모델 요청에 전달하는 조작. 화면의 이름은 [용어집](glossary.md)의 Join / 합류와 Give instruction / 지시하기다 |
| Run settings change | `RunPatch` | 해당 Run의 미래 실행에만 적용되는 설정 변경 |
| Approval | `ApprovalRequest` | 특정 작업·버전·변경 제안에 대한 사람의 결정 |
| Task Board | `TaskProjection` | 공유 작업판. `Hitching Post`로 API를 부르지 않음 |
| Artifacts | `ArtifactVersion` | 제출물·초안·검토 결과의 불변 버전 |
| Timeline | `RunEvent` | 실행·메시지·개입의 시간순 기록 |
| Collaboration | `CollaborationMessage` | 질문·답변·제출의 업무상 교환 |

`Wrangle`는 소개 문구의 동사로만 사용한다. UI의 조작에는 `Give instruction`, `Pause`, `Resume`, `Stop`, `Cancel`, `Change settings`, `Approve`, `Reject`처럼 행동이 분명한 라벨을 쓴다. 화면에 쓰는 이름과 Corral이 지은 고유한 이름(Corral, Harness, Reins, Paddock, Outrider)은 [용어집](glossary.md)이 정한다. `Reins`는 달리는 실행을 다루는 자리의 이름으로 서고, 그 안의 조작은 위의 라벨을 쓴다. `Reins mode`처럼 별도의 숨은 조작 모드를 만들지 않는다. `Trough`·`Hitching Post`는 문서/DB/API의 정식 이름으로 채택하지 않는다.

**패키지와 CLI:** 모노레포 내부에서 `@corral/core`, `@corral/react` 등을 사용한다. npm scope, `corral` 실행 파일명, 도메인·상표의 독점 사용 가능 여부는 확인하지 않았다. 내부 패키지는 `private: true`로 시작하며 공개 발행 직전에 충돌을 확인한다. 이 문서는 이름을 확보했다는 의미가 아니다.

## 3. 범위

### 3.1 MVP 필수

| 영역 | 필수 제공 |
|---|---|
| 편집 | 실제 노드 D&D·연결·삭제·속성 편집·저장·불러오기·복제·Undo/Redo |
| 그래프 | Agent / Decision / Loop / Team / Join / Output. 정의와 실행 규칙은 [팀 그래프 모델](features/team-graph.md). 실행 입력은 Corral 설정 |
| 협업 | 고정 담당 작업, 질문·답변·결과 제출, 명시된 상대 역할, 동적 자식 호출 |
| 산출물 | Markdown/일반 텍스트와 구조화된 JSON 검토 결과. 불변 버전·diff·읽은 버전 기록 |
| 관찰 | 설계 그래프의 상태 겹침, 실제 실행 트리, 협업 로그, 대기 대상, 사용량 |
| Reins | 실행 중 지시 접수, 전체 pause/resume, 전체·개별 cancel, 미래 설정 변경, 승인·반려 |
| 제한 | 공유 소환·깊이·질문 제한, 신규 효과 실행 전 검사 |
| 연결 | Pi worker와 서버 model profile. 현재 인증·provider·호환 엔드포인트의 범위는 [모델 안내](../guides/models.md)를 따름 |
| 저장 | 정의·자료·실행 로그·산출물·변경 기록. 실행 종료 후 외부 호출 없는 재열람 |
| 품질 | mock 통합 시나리오, 실모델 계약 스모크, 접근성·부하·취소 경합 테스트 |
| 공개 데모 | API 키 없는 모의 팀. D&D와 Reins에 실제로 반응하는 데모 |

개인 하네스 확장 범위: 역할별 Pi 표준 스킬·신뢰한 네이티브 확장, broker 코딩 도구·자동 검증·제한된 개선, 제한된 항목 반복·MCP·codemode·LSP 변경 제안. 관리 경로는 Coordinator가 허가·기록하며, 네이티브 확장 코드의 직접 filesystem/network/process 효과는 통제하지 않는다. OS 격리를 제공한다고 표시하지 않는다.

### 3.2 현재 경계와 별도 후속 범위

실행 중 그래프 구조 변경, 임의 역할 생성, 다중 사용자 편집, 과거 산출물 직접 수정, 공유를 허용하지 않는 서버에서 같은 Paddock의 동시 writer(로컬 host는 [공유 개발 모드](workbench.md#공유-개발-모드)로 사본을 사람의 작업과 나눠 쓴다)와 재시작 후 외부 효과 자동 replay는 지원 계약에 포함하지 않는다. 재접속·기록 재열람·checkpoint에서 새 Run 시작과 crash resume은 구별한다. 병렬 분기·Join·여러 Loop·상자 중첩·Team은 정의하고 실행할 수 있다.

일반 명령·service와 Hashline은 승인 범위다. 등록 검사와 일반 명령의 실행 사본, 효과·승인·process lease를 구분하며 미지원 환경의 차단을 유지한다. 세부는 [Desktop 계약](desktop-contract.md)을 따른다.

기본 대화의 자동 팀 선택과 추론 선택의 요청 적용은 현재 계약이다. Ultra는 제거됐다. 초기의 자동 라우팅·추론 적용 제외 문구로 이 범위를 되돌리지 않는다.
코딩 도구·Skill·MCP·LSP는 [하네스 계약](harness-contract.md)을 따른다. 검색·문서 읽기·산출물 쓰기라는 초기 도구 분류가 현재 전체 도구 목록은 아니다.

## 4. Studio 정보 구조와 UX

후속 UX 계약은 일반 사용자의 새 대화와 요청 전송을 기본 입구로 둔다. Corral 제작·템플릿·팀 선택은 선택 사항이며, 기존 auto 실행 경로·명시 Corral·D&D·Reins를 보존한다. 아래 초기 설계 중심 정보 구조가 대화 시작의 선행 조건이 되어서는 안 된다.

### 4.1 화면

프로젝트·세션·컴포저와 설정의 기본 흐름은 [Workbench](workbench.md), 위젯·Todo·실행 활동의 상세는 [채팅 위젯 계약](chat-widgets-contract.md)에 있다. 초기 설계의 경로 제안표를 현재 라우터나 필수 화면 배치로 재사용하지 않는다. 실제 route와 query는 `apps/studio/src/router.tsx` 및 해당 page/service 계약에서 확인한다.

편집기와 Reins는 선택 가능한 기능으로 보존한다. 좁은 화면에서도 핵심 입력·실행·중지·승인·복구에 접근할 수 있어야 한다.

### 4.2 D&D의 완료 조건

팔레트에서 Agent를 드롭할 수 있고, 포트 연결에 따라 실제 순서가 달라져야 한다. 템플릿의 모델 값만 바꾸는 화면은 D&D 완료로 인정하지 않는다. 빈 캔버스에서 유효한 최소 `Agent→Output`을 만들고 저장·실행할 수 있어야 한다.

연결 드래그 중 유효한 대상 포트와 거절 이유를 표시한다. 연결 후 검증도 같은 계약을 사용한다. nodeId는 복제 시 새로 발급한다. 노드 위치는 정의에서 계산하며 저장하지 않는다. 프롬프트·모델·권한·구조 변경은 정의 revision을 변경한다.

`Undo`는 편집기의 아직 실행되지 않은 정의 변경만 되돌린다. 실행 취소, 외부 API 결과, 이미 제출한 산출물을 되돌리는 기능이 아니다.

### 4.3 실행 화면

설계 노드가 여러 회차/자식 호출에 대응하므로 “이 노드=실행 하나”라고 표시하지 않는다. 노드에 활성/대기/완료 인스턴스 수를 집계하고 클릭하면 목록을 연다. 실행 트리는 실제 부모·자식 관계를 표시하고, 협업 메시지는 별도 연결 관계로 보여준다.

완료율은 근거 없이 73% 등으로 계산하지 않는다. 단계명, Loop 회차, 완료된 필수 작업 수, 현재 활성 모델 요청 수를 보여준다. 텍스트 스트리밍과 제어 상태 배지는 서로 독립적으로 갱신한다.

### 4.4 Reins UX

제어 패널 상단에 **대상 / 적용 시점 / 영향 범위**를 항상 표시한다. 선택한 실행의 취소를 Run 전체 중지와 같은 위치·문구로 혼동시키지 않는다([용어집](glossary.md)). 전체 중지는 상단의 고정 동작, 개별 취소는 선택 항목의 조작이다.

예시: `Target: Writer · execution w-02` → `Delivery: next model request` → `Scope: this execution only`.

설정 변경은 `Current → Proposed` diff와 이미 쓴 사용량·미래 대상 수를 보여준 뒤 확인한다. 적용 불가/기한 만료/취소로 미전달 상태도 성공 상태와 동일한 수준으로 보이게 한다.

## 5. 그래프의 실행 의미

노드·포트·상자·병렬과 컴파일·실행 규칙은 [팀 그래프 모델](features/team-graph.md)이 정한다. 이 절은 그 모델에 대한 제품의 약속만 적는다.

### 5.1 노드와 호출

Agent의 `invocation`은 `scheduled`, `callable`, `observer` 중 하나다. callable은 실제 그래프 순서에서 자동 실행하지 않으며, 다른 Agent가 허용된 관계로 호출할 때만 실행한다. observer는 그래프 순서에 들지 않고 `advise` 관계로 이은 Agent가 일하는 것을 지켜보다가 조언한다([Outrider](features/advisor.md)). 둘 다 팔레트상 새 노드 종류가 아니라 Agent의 속성이다. Decision은 이름 있는 분기 결과만 내며 임의 JavaScript를 평가하지 않는다. Output은 필수 작업·판정·승인을 검증한 뒤 최종 버전을 확정한다.

### 5.2 연결 종류

**Control edge:** 다음 단계 실행을 뜻한다. 노드와 상자의 정해진 포트 사이에 연결한다. 한 포트의 연결이 여럿이면 동시에 실행되는 분기다.

**Capability link:** `delegate`, `question`, `advise`를 허용하는 관계다. `advise`는 Outrider Agent가 그 대상을 지켜보고 조언할 수 있다는 뜻이다. 실행 순서를 뜻하지 않는다. 별도 선 모양·핸들·레이어로 표시한다. 실제 호출은 Timeline과 실행 트리에 별도로 나타난다. 허용된 선이 있다는 이유만으로 호출됐다고 표시하지 않는다.

이벤트 스트림과 데이터 산출물의 연결을 control edge에 혼합하지 않는다. 입력 바인딩은 해당 노드 속성에서 선택한다. 범용 타입 설계기는 없지만, `text`, `notes`, `draft`, `review` 등 지원 계약의 호환성 검사는 한다.

### 5.3 Loop

```mermaid
flowchart LR
  R[Research] --> L[Loop: enter]
  L -->|body| W[Writer]
  W --> V[Reviewer]
  V --> D{Review Decision}
  D -->|revise: repeat| L
  D -->|pass: exit| E[Loop completed]
  E -->|next| A{Final approval}
  A -->|approve| O[Output]
```

위 그림의 `Loop completed`는 설명을 위한 상태이며 별도 편집 노드가 아니다. 실제 정의에서는 Decision의 pass가 같은 Loop의 exit 포트로 들어간다. compiler는 이 순환을 **회차 1회 실행 함수 + 상한 검사**로 변환한다. 임의 DFS로 화살표를 따라 무한 순환시키지 않는다. 반복 판단은 구조화된 결과만 쓴다.

### 5.4 실행 전 검증

검사 항목은 [팀 그래프 모델의 구조 규칙](features/team-graph.md#구조-규칙)을 따른다. runtime에서도 같은 한도·권한을 재검사한다. 편집기 검증은 신뢰 경계가 아니다. 버전이나 필드를 이해하지 못하는 import는 조용히 무시하지 않고 오류로 반환한다.

## 6. 대표 협업 시나리오

1. 사용자가 Research, Writer, Reviewer, Review Decision, Loop, Final Approval, Output을 연결한다. Research가 Research Helper를 호출할 수 있도록 capability link를 만든다.
2. Run 시작 시 정의·프롬프트·허용 도구·모델 해석·입력 자료와 [실행 권한 방식 및 출처](execution-and-safety.md#실행-권한의-기본값과-허용-근거)를 고정한다. 사람이 저장한 [대화 동안 허용](harness-contract.md#대화-동안-허용)은 그 대화에서 보고 거둘 수 있다.
3. Research가 Helper 두 개를 병렬 소환한다. 부모는 자식 대기 상태지만 모델 실행 슬롯을 점유하지 않는다.
4. 두 결과를 읽고 Research가 `notes@1`을 제출한다. 단순 초안 쓰기가 아니라 제출이 완료돼야 Writer에 전달한다.
5. 회차 1의 Writer가 특정 근거에 관해 Research 역할에 질문한다. 이미 끝난 Research 실행을 몰래 다시 열지 않고, 질문에 답할 새 작업·응답 실행을 생성한다.
6. 응답자가 답변과 필요한 근거 버전을 제출한다. Writer가 `draft@1`을 제출하고 Reviewer가 그 정확한 버전을 검토한다.
7. `review@1`이 revise이면 수정 작업을 만들고 다음 회차에 `draft@1`과 `review@1`을 전달한다.
8. 사용자가 Writer 노드의 미래 프롬프트에 “1차 자료만 근거로 사용”을 추가한다. 완료 기준도 바꾸는 경우 별도의 criteria 패치를 확정한다. 그 이후의 요청 스냅샷에 포함된 ID가 기록된다.
9. Writer는 `draft@2`, Reviewer는 **이번에 작성된** `draft@2`에 대한 `review@2`를 만든다. 이전 review 입력과 현재 review 출력을 섞지 않는다.
10. 통과한 특정 버전을 사용자가 최종 승인하면 Output이 확정된다. 취소·한도·실패 경로는 같은 정의의 별도 실행 테스트로 검증한다.

이 시나리오에서 모델이 반드시 첫 회차에 반려하고 두 번째에 통과할 것이라고 가정하지 않는다. 고정 데모/테스트는 MockAdapter로, 실제 LLM은 별도의 품질 평가로 검증한다.

## 7. 협업과 산출물 계약

### 7.1 Task와 실행 시도

Task 담당 역할은 한 명이다. 동시에 활성화된 ownerExecutionId도 최대 하나다. 동일한 Task를 재시작하더라도 이전 실행을 덮어쓰지 않고 attemptNo를 증가시킨 새 ExecutionInstance를 연결한다. 자동 재할당·경매·작업 훔치기는 제공하지 않는다.

작업 상태는 `queued / in_progress / blocked / submitted / completed / failed / cancelled`다. submitted는 산출물을 냈다는 사실, completed는 해당 Task의 완료 계약을 충족했다는 사실이다. 그래프 전체의 검토 통과나 Run 성공과 같은 의미가 아니다.

### 7.2 협업 메시지

| 타입 | 필수 필드 | 선택 필드 | 종료 규칙 |
|---|---|---|---|
| question | taskId, senderExecutionId, targetRoleId, questionId, body, deadline | artifactRefs | 답변/취소/타임아웃으로 반드시 종결 |
| answer | questionId, responderExecutionId, taskId, body | evidenceRefs | 열린 질문 하나에 최종 답변 하나. 중복은 멱등 처리 |
| submission | taskId, executionId, artifactVersionIds | comment | 자신이 소유한 작업의 허용 산출물만 제출 |

사람의 지시는 동일한 실행 감사 체계에 남지만 agent answer로 위장하지 않는다. `actor.kind=user`의 별도 command/directive다. Outrider의 조언도 answer가 아니며, 문지기를 통과한 것만 출처가 `advice`인 지시가 된다([Outrider](features/advisor.md)).

`question`은 허용 관계를 검사한 뒤 새로운 응답 Task를 만든다. 그 Task는 질문을 보낸 실행의 소유 하위 작업이므로 취소 전파 경계가 명확하다. 대상 역할의 다른 활성 실행에 임의로 대화를 끼워 넣지 않는다. 질문 생성도 spawnCount와 depth에 포함한다. depth는 control graph 깊이가 아니라 **동적으로 생성한 실행 계보**를 센다.

Markdown import는 delegate link의 명시적 `parentQuestions: true`로
위임한 현재 부모에게 질문할 수 있다. 이 경우 새 응답 Task 없이 같은 부모 execution·attempt에
질문을 고정한다. 부모는 대기 중 도착한 질문에 `reply`하고 대기를 계속하며, 자식은 같은
execution에서 답변을 받아 작업을 이어간다. 질문 수·시간과 현재 시도·scope 검사는
유지하되 새 spawn/depth를 소비하지 않는다. 부모의 답변은 부모 작업 완료가 아니다.
미지정 link와 일반 question link는 위의 기존 새 응답 Task 의미를 유지한다.

### 7.3 대기와 교착

모델 호출 permit은 모델 통신 동안만 점유한다. `ask`, `await_tasks`로 기다리는 부모는 permit을 반환한다. resident worker 수의 한도와 모델 동시성의 한도를 분리한다.

대기 관계는 `{kind, targetIds, since, deadline, reasonCode}`로 저장한다. 신규 wait edge가 순환을 만들면 실패 결과를 반환한다. 새 인스턴스를 계속 만드는 질문 사슬은 단순 순환 탐지로 잡히지 않을 수 있으므로 총 질문/소환/깊이 제한도 병행한다.

### 7.4 산출물

`artifactId + version`은 불변이다. 같은 이름이어도 두 병렬 작업의 결과는 taskId 또는 artifactId로 구분한다. 전역 `notes-part@latest`에 두 helper가 덮어쓰지 않는다.

write는 새 버전을 저장하고 submit은 작업의 공식 출력을 확정한다. 취소된 시도의 미제출 버전은 `unsubmitted/abandoned`로 남길 수 있으나 다음 control 단계에 자동 전달하지 않는다. 생성된 산출물을 취소 때문에 삭제하거나 이전 버전으로 둔갑시키지 않는다.

노드 시작 시 입력 참조를 해석하고 고정한다. 바인딩은 `run_input`, `task_output`, `previous_iteration_output`, `question_answer`, `explicit_version`만 지원한다. 데이터 전달의 세부 형식은 기술 설계 및 예제 JSON을 따른다.

### 7.5 검토

검토 결과에는 `targetArtifactVersionId`, `criteriaVersionId`, `verdict: pass|revise|inconclusive`, `issues[]`, `evidenceRefs[]`를 요구한다. revise에는 최소 하나의 수정 사유가 필요하다. 형식 오류·대상 버전 불일치·기준 버전 불일치는 pass로 처리하지 않는다.

일반 Steer는 완료 기준을 자동 변경하지 않는다. 사용자가 별도의 기준 변경을 확정하면 CriteriaRevision을 새로 만든다. 일반 작성 방식 지시와 완료 기준 수정은 UI에서 구분한다. 기존 검토는 삭제하지 않고 `review_stale` 표시 후 다음 허용 회차의 재검토를 요구한다. 기준 변경은 Loop 종료 전까지만 가능하며 Final Approval 이후에는 새 Run이 필요하다.

## 8. Reins — 실시간 개입 명세

### 8.1 조작과 적용 경계

| 명령 | 기본 대상 | 적용 경계 | 하지 않는 일 |
|---|---|---|---|
| `steer.enqueue` | 선택 실행 1개 | 합류는 다음 모델 요청의 컨텍스트 확정 시점. 끼어들기는 흐르던 응답을 끊은 직후의 요청 | 진행 중 응답의 내용을 순간 수정, 실행 중인 도구의 중단 |
| `run.pause` / `run.resume` | Run 전체 | 신규 효과 접수를 막고 진행 중 요청·도구 정리 후 안전 경계 | OS/프로세스 중단 후 복구 |
| `execution.cancel` | 선택 실행 + 소유 후손 | 신규 효과 차단 후 Abort·종료 확인 | 자동 재할당·이미 수행한 외부 작업 롤백 |
| `run.cancel` | 전체 Run | 모든 활성 범위의 취소 정리 | 즉시 cancelled로 표시 |
| `execution.restart` | 취소된 미완료 Task의 실행 시도 | 기존 시도 종료 확인 후 새 실행 | 완료한 노드를 과거 시점에서 재실행 |
| `run.patch` | nodeId의 미래 활성화 또는 Run 상한 | 명시한 경계 이후 | 실행 중 그래프 구조·도구 권한 확대 |
| `approval.resolve` | 특정 approvalId | 승인 대상 revision 일치 시 한 번 | 다른 승인 대상이나 한도를 승인만으로 우회 |

재시작은 부모가 아직 해당 필수 작업을 기다리고 있고, 그래프가 이미 그 작업 이후로 진행하지 않은 경우만 허용한다. 조건을 만족하지 않으면 새 Run 또는 다음 검토 회차를 사용한다. 새 시도는 같은 taskId에 새 executionId를 받는다. 지시를 덧붙였는지에 따라 어떤 입력을 받는지는 [취소된 작업 다시 시작](features/reins.md#취소된-작업-다시-시작)을 따른다.

### 8.2 지시 전달 상태

`accepted → queued → attached_to_request → delivered`를 기본으로 한다. `delivered`는 해당 입력을 포함한 요청을 로컬 transport가 시작했다는 뜻이며 모델이 이해/준수했다는 뜻이 아니다. 요청 전 취소는 `not_delivered`, 대상 종료는 `expired`, 검증 실패는 `rejected`다. 응답 전 네트워크 단절은 `delivery_unknown`으로 남길 수 있다. 전달 방식(합류·끼어들기), 지시의 출처, 읽히지 못한 지시의 넘겨받기는 [Reins 기능 명세](features/reins.md#2-지시-전달-상태)가 정한다.

두 지시가 같은 요청에 포함되면 순서와 두 ID를 기록한다. MVP에서는 이미 접수한 지시를 과거 기록에서 삭제하지 않는다. 방향을 정정하려면 새로운 명시적 상쇄 지시를 보낸다. 대기 지시 자체의 철회 UI는 후속으로 두되, 취소/종결로 인한 미전달 상태는 표시한다.

### 8.3 설정 패치

설정 변경 대상은 `roleId` 전체가 아니라 **선택한 nodeId의 미래 Execution 활성화**가 기본이다. 같은 Role을 다른 노드에서 재사용해도 그 노드는 바뀌지 않는다. callable 노드 변경은 이후 그 노드를 호출하는 응답/자식 실행부터 적용한다.

Loop 회차의 최초 상한은 `LoopNode.maxIterations` 한 곳에 둔다. `loop_limit` 패치가 해당 nodeId의 다음 회차 진입부터 이를 덮는 run-only 값을 만든다. 전역 limits에 같은 maxIterations를 중복 저장하지 않는다.

한 Run에는 baseDefinitionHash와 단조 증가 controlRevision이 있다. 패치는 이전 revision과 대상·시점·변경 키를 포함한다. 허용 키는 모델 프로필, 역할 프롬프트, 루프 자동 회차, 소환 상한뿐이다. 권한·연결·노드·도구 구현 변경은 거절한다.

소환 상한은 즉시 미래 admission부터 적용한다. 이미 만든 실행 수는 초기화하지 않는다. 설치 정책의 hard cap을 넘기는 변경은 현재 Run에서 허용하지 않는다.

### 8.4 안전한 일시정지

pause 접수 시 새 모델 호출·새 도구·새 Task 소환의 admission을 닫는다. 이미 시작한 모델/도구는 유한 timeout 안에 마무리하거나 사용자 요청에 따라 취소한다. 질문/자식 대기 중인 worker는 안전 경계로 간주할 수 있으며 답변이 올 때까지 전체 정지가 지연되어서는 안 된다.

Run이 실제 `paused`가 되는 조건은 **활성 외부 효과가 0이고, 모든 worker가 경계 또는 종결 상태**인 것이다. `pausing` 동안 지시 접수·취소·로그 열람·설정 patch는 허용한다. 정상 실행 작업은 정지한다. pause와 resume은 멱등 명령이다. resume은 자동 승인을 뜻하지 않는다.

### 8.5 취소의 완료와 한계

취소 의도 접수 직후 대상 scope의 새 admission을 차단한다. 이미 admit된 요청은 취소가 전달될 때까지 잠시 살아 있을 수 있다. 원격 공급자 내부의 처리·청구까지 중단되었음을 보장하지 않는다.

모든 소유 후손 worker, backend tool 요청, 대기 promise가 종료 또는 취소 결과로 정리돼야 `cancelled`를 확정한다. timeout 후 worker를 강제 종료하면 `forced` 여부를 기록한다. 종료 확인을 못한 경우 완료라고 숨기지 않고 `termination_unconfirmed` 실패로 표시한다. 늦게 도착한 사용량은 사용량 기록으로만 보충하고 Task/Run을 부활시키지 않는다.

부분 취소로 필수 Task가 사라지면 `awaiting_user`로 이동한다. 선택지는 **새 시도로 다시 시작** 또는 **Run 취소**다. “없어도 성공한 것으로 진행”은 MVP에 없다. 질문 응답 작업을 취소한 경우에는 질문자에게 구조화된 취소 결과를 전달한다.

### 8.6 인과 기록

산출물에는 생산 modelCallId, contextSnapshotId, 실제 전달된 directiveIds, 적용 configRevision, 읽은 입력 버전 ID를 연결한다. 이것은 **프로그램이 관측한 데이터 경로**이며 특정 문장이 어느 지시 때문에 생겼는지에 대한 심리적 인과를 증명하는 것은 아니다.

사용자 지시가 10:01에 접수됐어도 10:00에 시작한 요청의 10:02 결과에 그 지시를 직접 원인으로 붙이지 않는다. 다음 요청에 실제로 포함된 시점부터 직접 적용 연결을 만든다. 간접 전달은 산출물 참조 경로로 별도 표시한다.

## 9. 사용량과 자원 정책

실행을 조용히 끝내는 사용량 상한은 없다. 출력 토큰, 요청별 출력, 모델 응답 시간, 실행 시간, 이미지 생성 비용에 상한을 두지 않는다. 사용량과 비용은 기록하고 보여 준다. 실행을 멈추는 장치는 Loop 회차 상한, 정체 감지, 같은 도구 반복 9번, 회의 연쇄 확인, 실패 경로, 사람의 승인과 취소다. 무진전은 경고만 남긴다. 모델 요청 수에는 한도를 두지 않는다. 요청 수는 비용도 진척도 아니어서, 그 수로 사람에게 계속 여부를 묻지 않는다. 모델의 물리적 context/output 한도와 동시성·프로세스 자원 정책은 그대로 적용한다.

사람의 메시지 없이 이어지는 구간에는 다음 확인이 있다.

- [대화 목표](features/conversation-goal.md)는 사람이 켠 목표에 정해 둔 횟수만큼만 다음 작업 Run을 시작한다. 마지막 회차에서 미달하거나 판정 근거가 모자라면 그 사유가 대화의 결과다. 이 결과만으로 사람에게 계속 여부를 묻지 않는다. Coordinator는 회차별 작업과 판정의 사용량을 기록한다. 슬롯 대기를 포함한 전용 판정 기한을 넘기면 판정 불가라는 결과를 남긴다.
- **회의 연쇄 확인.** 사람의 메시지 없이 참가자 멘션으로 이어진 응답 묶음이 8개가 되면 다음 응답을 시작하지 않고 계속 여부를 묻는다. 사람이 계속을 고르거나 메시지를 보내면 다시 센다. 계속을 고르면 멈춘 동안 따라가지 못한 멘션을 모두 이어 간다.

| 항목 | 기본값 | 조절·적용 |
|---|---:|---|
| 캔버스 정의 규모 | 고정 개수 상한 없음 | 정의·초안·가져오기·컴파일에서 노드·역할·control edge·capability link와 역할별 설정 맵의 개수만으로 거절하지 않는다. 파일·요청 크기, 각 항목의 내용·권한, Loop 구조·반복 상한과 실행 자원 제한은 유지한다. |
| Loop 수·중첩 | 제한 없음 | 정의와 실행 모두 |
| Loop 회차 상한 | Loop의 `maxIterations`, 또는 없음(`unlimited`) | `loop_limit` 패치로 바꿈. 설치 상한 없음. 닿으면 Loop의 한도 정책을 따르고 사용자에게 묻지 않는다([루프 실행](features/team-graph.md#루프-실행)) |
| 동적 위임 깊이 | 2 | 정의의 `limits.maxDelegationDepth`로 바꿈. 설치 상한 없음. 최초 scheduled agent=0 |
| 동시 모델 요청 | 6 | 양의 정수로 설정. host·Run 자원 admission, 대기는 슬롯 사용 안 함 |
| resident execution | 12 | 대기 worker 포함, 모델 동시성과 별도 |
| 실행당 동적 생성 | 12 | 사용자 패치로 32까지. 정의 값이 설치 상한보다 크면 설치 상한으로 실행([실행 한도](features/team-graph.md#실행-한도)). 질문 응답 생성 포함 |
| 요청별 출력 토큰 상한 | 모델 능력·남은 컨텍스트 | 구독 전송의 미지원 출력 cap은 강제됐다고 표시하지 않음 |
| 실행당 질문 | 6 | 한 실행의 열린 질문 최대 1개 |
| 질문 대기 | 120초 | user pause 동안 논리 질문 타이머 중지 |
| 모델/문서 도구 timeout | 없음 / 30초 | 연결·취소 정리 정책은 별도 |
| 산출물/입력 문서 | 버전당 UTF-8 1 MiB | workspace 총량 제한 별도 |
| 무진전 | 6회 관측 후 경고 | 새로운 파일 범위·도구 근거·산출물·검토 진전으로 갱신. 횟수만으로 멈추거나 종료하지 않음 |
| 같은 도구 반복 | 같은 인자로 3번·6번 연속이면 그 실행 단위에 알림, 9번이면 그 실행 단위를 실패로 끝냄 | 결과와 무관하게 정확히 센다. `await_tasks`는 세지 않는다 |
| 회의 연쇄 | 사람 메시지 없이 8개 응답 묶음 | 닿으면 계속 여부를 물음. 사람의 메시지로 다시 셈 |

사용량은 요청이 끝나면 그 요청에 기록한다. 취소 후 늦은 usage는 원래 요청에만 기록하며 작업·산출물을 되살리지 않는다. 메타데이터 미상 모델의 출력 fallback 4,096은 추정 규격임을 구분한다. 사용량 미상, 가격 미상, 보고된 0, 명시적 무료 단가, 구독 사용량을 구분한다. 금액은 출처 있는 단가 스냅샷으로만 추정하며 공급자 청구서라고 부르지 않는다. 자세한 요청·컨텍스트·복구 계약은 [LLM runtime](llm-runtime.md)을 따른다.

## 10. 기록·보안·비기능 요구

### 10.1 저장과 재열람

SQLite에 정의 revision, 실행 이벤트, Task/Execution 투영, 입력 스냅샷, 산출물, 개입과 승인, usage를 저장한다. 텍스트 산출물도 같은 DB 트랜잭션에서 저장하여 로그만 남고 본문이 사라지는 이중 쓰기를 피한다.

프로세스 재시작 시 남아 있는 running/paused Run은 `interrupted`로 확정한다. 자동 provider 호출·outbox 재전송은 하지 않는다. 기록을 읽는 동작에는 모델·검색 키가 필요하지 않다. 입력·프롬프트 스냅샷을 포함하지 않은 내보내기는 완전한 재구성 파일이라고 부르지 않는다.

### 10.2 기본 보안

localhost만 bind하더라도 임의 웹페이지의 요청을 신뢰하지 않는다. 시작 시 발급한 세션, Host/Origin 검사, 상태 변경 요청의 CSRF 방어, rate/size 제한을 적용한다. API 키와 OAuth 토큰은 backend 환경/서버 측 credential store에서만 읽으며 Corral JSON·SQLite·클라이언트 번들·이벤트 payload·export·로그에 저장하지 않는다. OAuth 로그인은 provider 자체 흐름에서 사용자가 완료한다.

외부 decision provider(v0.2)는 live Run에서 workspace의 명시적 opt-in이 있을 때만 쓴다. mock Run·공개 데모·CI에서는 시작 시 거절한다. 보내는 입력은 정해진 특징 값과 UTF-8 1,500자 이하 발췌로 제한하고, 전송 전에 그 사실을 effect로 기록한다. 이벤트·export에는 발췌 본문 대신 hash만 남긴다.

초기 MVP worker에는 read/write shell 도구가 없었다. 프로세스 소유·정리와 cwd 제한은 OS 파일·네트워크 격리를 뜻하지 않으며 검증된 sandbox 없이 완전한 보안 격리를 주장하거나 strict 요구를 해제하지 않는다.

문서 읽기는 workspace의 등록된 documentId 또는 검증된 HTTPS sourceId만 받는다. 임의 로컬 경로를 받지 않는다. 외부 URL은 SSRF 검증과 크기/타입/redirect 제한을 거친다. Markdown 출력은 HTML 실행 없이 렌더링하고 위험한 URL을 막는다. 원격 이미지 자동 로드는 기본 비활성화한다. [S24]

### 10.3 접근성·성능 목표

표시 상태는 색만으로 구분하지 않는다. 이름·아이콘·텍스트를 함께 사용한다. 키보드로 노드 추가/선택/이동/연결/삭제 및 Reins를 사용할 수 있고, 긴 한국어·일본어 지시 입력 중 IME Enter가 전송을 일으키지 않는다.

측정 목표는 출시 시 검증할 수치이지 이미 달성한 성능이 아니다. production build, 고정된 브라우저·화면·테스트 장비를 기록한다. 20개 설계 노드, 100개 과거 실행 인스턴스, 10,000개 이벤트, 초당 50개의 수신 프레임 부하에서 로컬 제어 접수 p95 200ms, 영속 이벤트 반영 p95 300ms를 목표로 한다. 실제 모델 응답 시간은 제외한다. 캔버스 드래그 중 이벤트 증가로 지속적인 전체 재렌더가 생기면 실패다.

## 11. 수용 기준과 출시 경로

| AC | 검증할 장면 | 연결 요구 |
|---|---|---|
| AC-01 | 빈 캔버스에서 노드를 드롭·연결하고 설정 폼만이 아닌 실제 흐름 변경을 실행 | CAN-001, CAN-004 |
| AC-02 | 바꾸지 않은 정의의 저장/불러오기는 hash·revision 불변, 편집한 정의만 새 revision | CAN-002, CAN-005 |
| AC-03 | 조사자의 두 자식과 depth 2 손자가 실행 트리에 표시 | RUN-002, RUN-004 |
| AC-04 | Writer 질문→응답 작업→답변이 작업·버전 참조로 연결 | COL-002, COL-003 |
| AC-05 | draft@1 반려→다음 회차 draft@2→draft@2 검토를 정확히 연결 | ART-002, ART-003 |
| AC-06 | 화면만으로 대기 이유·원천 입력·생성 경로·usage를 확인 | OBS-001, OBS-004 |
| AC-07 | Loop/소환/모델 호출/토큰 상한이 조용히 넘어가지 않음 | RUN-006 |
| AC-08 | 진행 중 지시는 접수되지만 이전 요청의 결과에는 적용됐다고 표시하지 않음 | RNS-001, RNS-002, RNS-010 |
| AC-09 | 미래 노드 모델·프롬프트 변경이 기존 실행/템플릿을 덮지 않음 | RNS-006, RNS-009 |
| AC-10 | 상한 증가·감소 시 누적값 유지 및 신규 admission 정책 반영 | RNS-007 |
| AC-11 | pause 중 신규 실행 없음, resume 이후 정상 계속, 자동 승인 없음 | RNS-003 |
| AC-12 | 전체 중지가 후손과 backend 도구를 정리하며 종료 전 완료 표시 없음 | RNS-004, SEC-004 |
| AC-13 | 개별 취소로 질문자/부모가 무한 대기에 남지 않음 | COL-004, RNS-004 |
| AC-14 | 조건부 재시작이 새 실행 ID를 사용하고 기존 완료 노드를 재실행하지 않음 | RNS-005 |
| AC-15 | 중복 명령·승인·늦은 결과·설정 revision 충돌을 올바르게 처리 | DEV-001, RNS-008 |
| AC-16 | SSE 재접속·탭 재열기 후 같은 투영. backend 재시작 후 자동 외부 호출 없음 | OBS-002, RUN-007 |
| AC-17 | 악성 import/권한 없는 도구/로컬 접근 URL/렌더링 스크립트 차단 | SEC-001~003 |
| AC-18 | 실제 모델 프로필 두 개(OpenAI OAuth요청·usage·취소 계약 스모크 | DEV-004, OBS-004 |
| AC-19 | 키 없는 공개 데모와 키보드/IME·부하 시험 | DEV-005, UX-001, UX-002 |
| AC-20 | 요구→테스트→태스크 추적과 모든 필수 품질 게이트 통과 | DEV-003, DX-002 |

정상 완료·전체 중지·개별 취소는 각각 독립된 실행으로 검증한다. 하나의 Run이 성공하면서 동시에 중간 취소까지 완성해야 한다는 모순된 수용 기준을 만들지 않는다.

## 12. CLI와 개발자 경험

CLI의 현재 명령·옵션은 [구현](../../packages/cli/src/index.ts)과 [exec/eval 안내](../guides/evaluation.md)를 따른다. 초기 계획의 명령 예시를 지원 목록으로 사용하지 않는다. CLI 실행도 같은 Coordinator의 승인·취소·조회 경로를 사용하며 headless라는 이유로 사람 승인을 자동 허용하지 않는다.

## 13. 확장 범위의 위치

모델 연결은 [모델 안내](../guides/models.md)를 따른다. 초기 v0.2/v0.3 이름으로 새 일정이나 완료 상태를 추정하지 않는다.

### 리소스 관리 확장

설정에서 스킬·Hook·MCP를 추가·편집·선택·제거·복구한다. 사람이 직접 더한 MCP 연결은 저장할 때, 개인 Hook은 설치할 때 그 판을 신뢰한다. [프로젝트 MCP 추가](harness-contract.md#프로젝트-mcp-추가)는 프로젝트의 선택 역할이 실제로 쓸 수 있는지와 남은 인증·검토를 추가 창에 돌려준다. 역할은 자기 정책이 허용하고 선택한 도구만 받는다([하네스 계약](harness-contract.md#역할의-mcp-도구-선택)). 저장소가 공급한 명령은 [실행 내용의 검토와 기록](features/repo-config.md#execution-content-and-scope)을 따른다.
