# 용어집

화면 문구·파일명·패널명이 같은 개념을 같은 이름으로 부르도록 정한 기준이다(#92). 화면 이름은 `packages/react/src/messages/{en,ko}.json`의 현재 값이다. 코드·URL 이름은 저장된 주소와 데이터 호환을 위해 그대로 두며, 화면에는 쓰지 않는다.

| 개념 | 화면 이름 (EN / KO) | 코드·URL 이름 | 화면에 쓰지 않는 이름 |
|---|---|---|---|
| 요청과 그 실행을 담는 작업 단위 | Conversation / 대화 | `session`, `/sessions/$id` | 세션·session(이 뜻으로), 채팅방, 작업 보드, Task board, 백로그 |
| 요청 하나로 시작한 처리 | Run / 실행. 국문에서 세는 말은 "개"다(실행 2개) | `run`, `/runs/$id` | Execution(이 뜻으로), 작업, 잡, 실행 2회(실행의 수를 셀 때) |
| 실행 안의 역할별 처리 | Execution / 실행 단위 | `execution` | 실행·Run(이 뜻으로) |
| 저장해 두고 다시 쓰는 역할 구성 | Corral / Corral | `corral`, `/library/teams` | 팀·team(저장한 구성의 이름으로), 워크플로 |
| 여러 역할이 함께 일하는 구성을 이르는 보통명사, 그래프에서 단계를 묶는 상자 | team·Team / 팀 | 상자 `team` | — |
| 편집기의 단계 종류 | 팔레트의 이름 그대로. Loop는 두 언어 모두 Loop | `TeamEditor.kinds` | 루프, 국문 문장 속의 Team·Join·Output |
| 역할이 쓰는 스킬·확장·도구 선택 묶음 | Harness / Harness | `harness`, `HarnessProfile` | Work style, 작업 방식, 작업 스타일, 하네스 |
| 모든 프로젝트의 기본 Harness | Personal default Harness / 개인 기본 Harness | `defaults`, scope `personal` | Default Harness(한정사 없이) |
| 한 프로젝트의 기본 Harness | Project default Harness / 프로젝트 기본 Harness | `project-defaults`, scope `project` | Default Harness(한정사 없이) |
| Harness가 정해지는 순서 | 개인 기본값 → 프로젝트 기본값 → Corral 역할 → 이번 실행 | `ScopeLadder` | 3단 설명, 팀 역할 |
| 실행 결과물 | Results / 결과 | 패널 `artifacts`, 슬래시 `/results` | Artifacts |
| 대화의 실행이 원본 폴더 대신 쓰는 격리 사본 | Paddock / Paddock | `worktree`, scope `session` | Conversation working copy, working copy, 대화 작업 사본, 작업 사본, 세션 작업 사본, 세션 복사본, 작업 복사본 |
| 한 세션의 Paddock에서 갈라 나온 세션 | Sub-session / 서브세션 | `parentSessionId`, `sub-sessions` | Child session, 하위 세션, 자식 세션, branch(대화에서 갈라 만든 세션과 섞어) |
| Paddock이 없는 대화에서 변경 탭의 Paddock 준비 화면을 여는 동작 | Set up a Paddock / Paddock 준비 | 패널 `changes` | Set up file work / 파일 작업 준비, Link a folder / 폴더 연결, Trust the folder / 폴더 신뢰, Make a Paddock / Paddock 만들기(가기만 하는 버튼의 이름으로) |
| Paddock을 실제로 만드는 동작 | Make a Paddock / Paddock 만들기. 준비 화면의 버튼은 시작하는 커밋을 붙인다(Make a Paddock from {커밋} / {커밋}에서 Paddock 만들기) | `createWorktree`, 슬래시 `/copy` | Set up a Paddock / Paddock 준비(만드는 버튼의 이름으로) |
| 새 Paddock마다 한 번 도는, 프로젝트에 적어 둔 셸 명령 | Setup command / 준비 명령 | `setupCommand`, operation `setup`, 환경 변수 `CORRAL_SOURCE_DIR`, [준비 명령](features/paddock-setup.md) | 사본 준비(서브세션의 사본을 만드는 일), 설치 명령, 초기화 스크립트, bootstrap, hook · 훅, 검사 |
| 연결한 원래 폴더 | Project source folder / 프로젝트 원본 폴더. 프로젝트 안의 화면에서는 source folder / 원본 폴더로 줄여 쓴다 | `binding`, scope `project` | Linked folder / 연결된 폴더, 꾸미는 말 없는 folder / 폴더와 repository / 저장소(이 폴더를 가리킬 때) |
| 프로젝트 지침·메모리 기록 | Instructions & memory / 지침·메모리 | `materials`, `ProjectMaterials.tsx` | Project documents, 프로젝트 문서 |
| 파일 하나를 연 패널의 탭 | 문서 탭 | 패널 `document` | 파일 탭(이 뜻으로), 창 |
| 저장 팀의 그래프를 고치는 패널의 탭 | 팀 그래프 탭(탭 이름은 팀 이름) | 패널 `graph` | 도킹 탭, 설계 창 |
| 대화 옆에서 탭을 하나씩 열고 닫는 자리 | Panel / 패널 | 주소 `panel`, [세션 패널](features/session-panel.md) | 창, 도구 패널 |
| 대화와 패널 아래에서 터미널 탭과 디버그 탭을 여는 자리 | Bottom dock / 하단 도크(자리와 상단 줄의 버튼), Toggle bottom dock / 하단 도크 여닫기(명령 팔레트), Move to bottom dock / 하단 도크로 옮기기 · Move to panel / 패널로 옮기기(터미널의 ⋯ 메뉴) | 주소 없음, 단축키 `view.dock`, [세션 패널](features/session-panel.md#하단-도크) | 패널, 창, 터미널 창, 터미널 버튼 |
| 응답이 필요한 항목 모음 | Needs you / 확인 필요 | `inbox` | 알림 |
| 실행이 사람의 답을 기다리는 상태 | Waiting for you / 응답 대기 | run status `awaiting_user` | 결정 대기, Response needed / 응답 필요, Waiting for your answer / 답변을 기다리고 있습니다, 내 답변 대기, 답을 기다리는 중, 사용자를 기다리는 중 |
| 그 상태에 답하러 가는 동작 | Respond / 응답하기 | 대화 안내, 실행 기록 머리, 확인 필요 | Check now / 확인하기, Go to the request / 요청으로 이동 |
| 다시 쓰는 팀·템플릿·리소스 모음 | Library / 라이브러리 | `/library`, `features/library.md` | 자료실 |
| 예약 실행 화면 | Automation / 자동화 | `/schedules`, `ScheduledPage` | 스케줄러 |
| 프로젝트 대화 탭의 상태별 배치 | Needs attention / 확인 필요, Review / 검토, In progress / 진행 중, No run yet / 실행 전, Completed / 완료, Cancelled / 취소됨, Empty conversation / 빈 대화 | `sessionGroups` | Task status, To do, In review, Done |
| 대화의 일이 끝났다고 볼 조건 목록 | Completion criteria / 완료 기준 | `WorkSession.criteria`, run input `criteria` | Definition of done, 체크리스트, 기준 충족, 한정사 없는 Criteria / 기준(팀 설정의 칸 이름으로) |
| 새 템플릿과 새로 넣는 출력 단계의 기본 이름 | Final result / 최종 결과. 둘째부터는 번호를 붙인다(Final result 2). 단계의 종류 이름은 팔레트대로 Output이다 | `TeamTemplates.labels.output`, `TeamDraft.wording.labels.output` | 기본 이름으로서의 Output / 출력 |
| 팀 실행에 주는 요청 글 | Request / 요청 | run input `brief`, `TeamEditor.fields.brief` | Brief, Run brief, 브리프, 지시문, 실행 지시문, 요청서 |
| 샘플 데이터로 보이는 미구현 흐름 | Feature preview / 기능 미리보기 | `/preview`, `feature-preview` | 데모(시뮬레이션 실행과 구분) |
| 프로젝트의 원본 폴더·Paddock 보기 | Environment / 환경 | 프로젝트 탭 `environment` | 작업 환경 설정 |
| 경로로 파일 찾아 열기 | Quick open / 빠른 열기 | `quickOpen` | 파일 검색(내용 검색과 구분) |
| 대화의 검사 명령 기록 | Checks / 검사 | `verifications` | 검증됨(통과 보장처럼 읽힘) |
| 내용을 보았다는 기록. Paddock 전체를 지금까지 읽었다고 남기는 기준점과, 다른 비교에서 이미 본 파일의 표시 | Mark all read up to now / 지금까지 모두 읽음(남기는 동작), Since marked read / 읽음 기록 이후(그 뒤만 보는 비교 범위), Unread file writes / 읽지 않은 파일 쓰기(읽음 기록 뒤의 쓰기를 알리는 확인 필요 항목), Read in another comparison / 다른 비교에서 읽음(파일의 표시) | `POST /sessions/:id/reviewed`, `reviewedAt`, 범위 `review`, inbox `unreviewed` | 검토함 · Reviewed, 확인함, 승인(이 뜻으로) |
| 한 비교에서 파일 하나의 변경을 검토했다는, 이 브라우저의 표시 | Reviewed / 검토함, Mark reviewed / 검토함 표시 | `changeReviewKey` | 읽음, 승인(이 뜻으로) |
| 변경 전체에 내리는 사람의 판단 | Approve these changes / 이 변경 승인, Mark as needing changes / 수정 필요로 표시 | `ReviewService`의 decision | 검토함, 읽음(이 뜻으로) |
| 실행 상태를 한 줄로 보이고, 펼치면 역할·계획·일시정지·재개·중지가 있는 컴포저 위의 줄 | Activity bar / 활동 바 | `ActivityBar` | 실행 조작 알약, 한 줄 상태, 진행 중 실행 제어 |
| 달리는 실행을 다루는 자리(지시, 일시정지·재개·중지, 실행 단위의 취소·다시 시작) | Reins / Reins | `reins`, 메시지 `Reins`, [Reins 상태 계약](features/reins.md) | Run controls / 실행 조작(이름표로), Give instruction / 지시하기(영역의 제목으로. 그 영역을 여는 동작의 이름으로는 쓴다), Steer |
| Run 전체를 끝내는 조작 | Stop the run / 실행 중지(버튼 자리가 좁으면 Stop / 중지) | 명령 `cancel`(Run 범위) | 이 뜻으로: 실행 전체 취소, 실행 중단, Cancel whole run. 취소 · Cancel은 실행 단위 하나를 끝내는 조작의 이름이다 |
| 앱 전체의 색 구성 선택 | Appearance / 화면 테마 | `theme`(밝기), `palette`(이름 있는 테마) | 스킨, 컬러 스킴 |
| Corral이 함께 싣는 색 구성 | Built-in theme / 내장 테마 | `builtin:<id>` | 프리셋, 기본 테마(시스템·라이트·다크와 구분) |
| 이 기기에서 만든 색 구성 | Personal theme / 개인 테마 | `custom:<id>` | 커스텀 테마, 사용자 정의 테마, 내 테마 |
| 모델의 사고량 | Reasoning effort / 추론 노력 | `reasoning` | — |
| 자동 추론 요청의 수준을 판정 엔진이 고르는 설정 | Effort mode / 추론 판정 | `EffortRoutingSettings` | Automatic reasoning, 추론 노력 자동 선택 |
| Git index에 올리기 / 내리기 | Stage / 스테이지, Unstage / 스테이지 해제 | `git.stage`, `git.unstage` | add, 추가(화면 문구) |
| Git 기록 만들기 | Commit / 커밋 | `git.commit` | 저장(문서 저장과 구분) |
| 원격에서 받기 / 반영 / 보내기 | Fetch / 가져오기, Pull / 당겨오기, Push / 올리기 | `git.fetch`, `git.pull`, `git.push` | 동기화(범위가 다름) |
| 사람이 시작한 package script 실행 | Task / 작업 | 메시지 `DevTasks`, operation `task` | 명령(Run이 실행한 명령과 구분) |
| task·배포 작업·사본 명령을 다루는 패널의 탭 | Tasks / 작업 | 패널 `tools` | Running commands, 도구, 작업·미리보기 |
| 웹 페이지 하나를 여는 패널의 탭 | Browser / 브라우저 | 패널 `browser`, 슬래시 `/browser`, [브라우저 탭](features/browser-tab.md) | 웹뷰, 브라우저 창 |
| preview lease로 연 브라우저 탭의 페이지 | Preview / 미리보기 | 미리보기 페이지, preview lease | 관리형 미리보기 |
| 브라우저 탭의 페이지에서 요소를 짚어 단 글과 바꿔 본 스타일 | Annotate / 주석(켜는 버튼), Note / 주석(칸과 칩) | 단축키 `browser.annotate`, 첨부 `annotation.json`, [브라우저 주석](features/browser-annotate.md) | 코멘트, 피드백, 요소 캡처. 코드의 주석(comment)과는 다른 것이다 |
| 주석을 보내지 않고 번호를 붙여 입력창에 모으는 스위치 | Collect / 모아 두기 | — | 큐, 쌓기 |
| 검사·task 출력의 위치 목록 | Problems / 문제 | 패널 `problems`, 슬래시 `/problems` | Diagnostics, 진단 |
| 현재 의도가 싣지 않는 항목 | Applies to a new request only / 새 요청에만 적용 | `heldForNew` | 항목별 개별 안내 |
| 진행 중인 실행 단위의 다음 모델 요청에 실리는 전송 | Join / 합류 | 지시 `delivery: next_request`, intent `steer` | 대화 화면의 지시·Instruction(실행 기록의 Reins 영역은 Instruction / 지시를 쓴다), Steer |
| 흐르는 응답을 끊고 바로 실리는 전송 | Interrupt / 끼어들기 | 지시 `delivery: interrupt` | 중단(실행을 끝내는 것과 구분), 강제 전달 |
| 진행 중인 실행이 끝난 뒤 시작할 전송 | Next request / 다음 요청 | intent `queue`, 항목 state `queued` | 큐, 예약 |
| 합류·끼어들기가 향하는 실행 단위 | Target / 대상 | `targetExecutionId` | 수신자(회의의 수신자와 구분) |
| 그 메시지를 실은 요청이 시작됨 | Read / 읽힘 | 지시 상태 `delivered` | 전달됨(대화 화면에서), 반영됨, 적용됨 |
| 읽히지 못하고 끝난 메시지나 조언 | Not delivered / 전달되지 않음 | 지시 상태 `expired`·`not_delivered` | 전달 안 됨 |
| 읽히지 못한 합류 메시지를 서버가 대기 요청으로 바꾸는 일 | Carried over / 넘겨받음 | `carriedFrom` | 재전송(사람이 누르는 다시 보내기와 구분) |
| 타임라인 끝의 응답 자리 | Needed now / 지금 필요한 것 | `PendingTray` | 대응 필요 알림, 응답 영역(실행 기록에서) |
| 실행·실행 단위·대화가 화면에 보이는 상태 | — (낱말은 [표시 상태](features/presence.md)의 표) | `presence`, 메시지 `Presence` | — |
| 다른 역할을 지켜보다가 조언하는 역할 | Outrider / Outrider | `invocation: observer`, 메시지·코드의 `advisor` | Advisor, 감독, 워치독, 리뷰어(검토 Decision과 구분), 감시자 |
| Outrider가 대상에게 하는 말 | Advice / 조언 | `advice`, 지시 `origin: advice` | 경고, 피드백 |
| 조언의 심각도 | Note / 참고, Concern / 우려, Blocker / 중단 권고 | `nit`, `concern`, `blocker` | — |
| 답변의 일부를 골라 요청에 싣는 일 | Quote / 인용 | 첨부 출처 `reply`, 단축키 `reply.quote` | 발췌, 스니펫 |
| 사람이 계속할지 정하는 응답 | Continue? / 계속 여부 | 회의 `hold` | 한도 초과(끝난 것처럼 읽힘) |

화면에 보이는 문장은 두 언어의 메시지 파일에 있다. 서버나 core가 거절한 까닭은 코드가 있으면 Studio가 그 코드의 문장으로 말하고, 영어 원문을 그대로 보이지 않는다: 다른 곳에서 저장된 Corral, 한꺼번에 몰린 요청(HTTP 429, "Too many requests at once. Try again in a moment." / "요청이 한꺼번에 너무 많았습니다. 잠시 뒤 다시 시도하세요."), 예약 화면의 거절([Workbench](workbench.md#전역-셸과-화면-틀))이 그렇다.

기본 프로젝트의 표시 이름은 예약 선택기와 프로젝트 탐색에서 같은 지역화 값을 사용한다. 실행 비교의 복귀 링크는 실제 이동 대상인 프로젝트 홈을 가리킨다. 반영 뒤 외부에서 바뀐 파일을 되돌리지 않은 결과는 변경 시점과 보존한 이유를 함께 설명한다.

## 파일명

- `workbench/harness/McpConnection.tsx`는 MCP 서버 한 개의 연결 위젯이고, `pages/harness/McpSettingsPage.tsx`가 설정 화면이다.
- `workbench/ProjectMaterials.tsx`는 서버의 지침·메모리 기록을 다루며 작업 폴더 파일과 무관하다.

## 고유한 이름

Corral이 지어 부르는 이름은 Corral, Harness, Reins, Paddock, Outrider 다섯이다. 모두 말과 울타리의 비유 하나에서 나온다. 역할을 울타리(Corral) 안에 모으고, 마구(Harness)를 채우고, 고삐(Reins)로 다루고, 울타리 친 풀밭(Paddock)에서 일하게 하며, 곁에서 함께 달리는 이(Outrider)가 지켜본다.

- 고유한 이름은 제품이 새로 만든 것에만 붙인다. 어느 도구에나 있는 것(대화, 실행, 파일, 결과)은 보통 낱말로 부른다.
- 두 언어 모두 로마자 그대로 쓰고 첫 글자를 대문자로 쓴다. 영문의 복수형은 Corrals, Harnesses, Paddocks, Outriders이고 Reins는 형태가 바뀌지 않는다.
- 국문의 조사는 소리에 맞춘다. Corral(코랄)과 Paddock(패덕)은 받침이 있는 말로("Corral이", "Corral로", "Paddock을", "Paddock으로"), Harness(하니스)·Reins(레인스)·Outrider(아웃라이더)는 받침이 없는 말로 다룬다("Harness가", "Reins를", "Outrider는").
- 한 개념에는 이 이름 하나만 쓴다. 문장 속에서도 풀어 쓴 이름(작업 방식, 작업 사본, 감독)으로 바꿔 부르지 않는다.
- 동작과 상태의 낱말은 보통 낱말로 둔다(지시하기, 일시정지, 조언, 반영).
- 모델에게 보내는 글은 화면 이름의 대상이 아니다. 역할의 임무 글(팀 템플릿의 임무 포함)과 도구 설명, 서버가 내는 거절 사유는 모델의 도구 설명이 쓰는 낱말(working copy, 작업 사본)을 그대로 쓴다.
- 이름의 뜻은 아래 "설명이 붙는 용어"의 자리에서 보인다.
- 빈 화면은 제목 한 줄과 첫 동작만 둔다. 그 한 줄은 이 비유의 말투로 써도 된다: 제품을 장소나 주어로 부른다("Corral이 조용합니다"). 기능을 설명하거나 할 일을 권하는 둘째 줄은 두지 않는다.
- 새 고유 이름은 이 비유 안에서만 더하고, 더할 때 이 절과 위 표를 함께 고친다.

## 설명이 붙는 용어

제품이 지은 이름이라 낱말만으로 뜻을 알 수 없는 용어다. 화면은 아래 자리에서 뜻을 한 문장으로 보인다. 형태와 동작은 [용어 설명](features/term-hints.md)이 정하고, 이름과 뜻의 문구는 메시지 `Terms`에 있다.

| 용어 (EN / KO) | 메시지 | 설명이 붙는 자리 |
|---|---|---|
| Corral / Corral | `Terms.corral` | 라이브러리의 Corral 탭(툴팁), 컴포저 도구 줄의 Corral 선택(툴팁) |
| Execution / 실행 단위 | `Terms.execution` | 편집기 실행 창의 실행 단위 목록 제목(아이콘) |
| Harness / Harness | `Terms.harness` | 설정의 Harness 화면 제목(아이콘), 편집기 Inspector의 Harness 이름표(아이콘) |
| Reins / Reins | `Terms.reins` | 활동 바를 펼친 곳의 조작 줄 이름표(아이콘), 실행 기록과 편집기 실행 창의 Reins 영역 제목(아이콘) |
| Paddock / Paddock | `Terms.paddock` | 변경 창의 Paddock 제목(아이콘. Paddock이 없으면 그 빈 상태의 제목이 자리다), 프로젝트 환경 탭의 Paddock 목록 제목(아이콘) |
| Outrider / Outrider | `Terms.outrider` | 컴포저 도구 줄의 Outrider 버튼(툴팁) |

Loop와 편집기의 다른 단계 종류는 팔레트가 이름 옆에 뜻을 보이므로 여기에 넣지 않는다(팔레트의 Outrider도 같다).

## 남은 불일치

- "Corral"은 제품의 이름이면서 저장한 역할 구성의 이름이다. 제품을 가리킬 때는 문장의 주어나 장소로만 쓰고("Corral은 녹음을 저장하지 않습니다"), 저장한 구성을 가리킬 때는 고르고 만들고 지우는 대상으로 쓴다.
- "Join / 합류"는 편집기의 단계 종류이면서 컴포저의 전송 방식이다. 두 이름은 다른 화면에서만 나온다.
- 아래는 한 개념에 이름이 여럿이거나 한 이름에 뜻이 여럿인 채로 남아 있다. 이름을 정하면 이 표에 행을 더하고 여기서 지운다.
  - Decision: 국문이 판정·판단·결정으로 갈린다(그래프의 판단 노드, 검토의 판단, 승인의 결정이 섞인다).
  - 하위 실행 단위: child execution·helpers·sub-tasks·delegated tasks, 하위 실행·보조 실행·하위 작업·위임한 작업.
  - 기다리는 요청: Queued·queue, 대기열·대기 중·대기 요청. "Next request / 다음 요청"과의 경계가 정해지지 않았다.
  - Output / 출력: 출력 단계의 종류 이름, 실행의 Output 탭, 출력 계약, 검사·프로세스·터미널의 출력. 출력 단계의 기본 이름은 위 표의 최종 결과다.
  - Instructions: 역할의 프롬프트, 실행 단위에 보내는 지시, 프로젝트 지침.
  - `Docking.conversation`과 `Docking.chat`은 같은 값을 가진 두 키다.
  - 저장하지 않고 쓰는 자동 구성: 컴포저는 "Auto / 자동", 새 대화 만들기와 대화 메뉴는 "Default chat / 기본 대화"라고 부른다.
  - 프로젝트 원본 폴더: 영문의 반영 문구(`Review.integrateHeading`, `Review.integrateNote`, `Hunks.planOriginal`, `Hunks.applyOriginal`)는 아직 꾸미는 말 없이 "the folder"라고 쓴다. 같은 자리의 국문은 "원본 폴더"다. 설정의 신뢰 스위치(`Files.trust`)는 그 폴더가 Git 저장소일 때 "Trust this repository / 이 저장소를 신뢰"라고 쓴다.
- 실행 상태의 낱말은 [표시 상태](features/presence.md)의 것 하나로 쓰지만, 문구 키는 `Presence`·`RunStatus`·`Status`·`RunPage`·`RunReasons`·`Events` 네임스페이스에 나뉘어 있다. 낱말을 바꿀 때는 이 여러 곳을 함께 고친다.
