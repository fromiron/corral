# Glossary

This is the standard that makes screen text, file names and panel names call one concept by one name. Screen names are the current values in `packages/react/src/messages/{en,ko}.json`. Code and URL names stay as they are, for compatibility with stored addresses and data, and never appear on screen. Korean screen names and the Korean words to avoid are data and stay in Korean.

| Concept | Screen name (EN / KO) | Code and URL name | Names not used on screen |
|---|---|---|---|
| The product | Corral / Corral. Korean writes it in Latin letters too (Corral이, Corral은) | `corral` (package and app names) | 코랄 |
| The unit of work that holds a request and its runs | Conversation / 대화 | `session`, `/sessions/$id` | 세션·session (in this sense), 채팅방, 작업 보드, Task board, 백로그 |
| The processing started by one request | Run / 실행. Korean counts runs with "개" (실행 2개) | `run`, `/runs/$id` | Execution (in this sense), 작업, 잡, 실행 2회 (when counting runs) |
| One role's processing within a run | Execution / 실행 단위 | `execution` | 실행·Run (in this sense) |
| A saved, reusable composition of roles | Crew / 크루. English writes Crew with a capital letter inside a sentence too (Choose a Crew) and Crews in the plural | `corral`, `/library/teams`, message `Terms.corral` | Corral, 코랄, 팀·team (as the name of a saved composition), 워크플로 |
| The common noun for a composition of roles working together; the box that groups steps in the graph; the editor's list view | team·Team / 팀, Team composition / 팀 구성 (the list view) | box `team` | — |
| Step kinds in the editor | The palette's names as they are. Loop is Loop in both languages | `TeamEditor.kinds` | 루프; Team·Join·Output inside a Korean sentence |
| The selection of skills, extensions and tools a role uses | Harness / 하네스 | `harness`, `HarnessProfile` | Work style, 작업 방식, 작업 스타일 |
| The default Harness for every project | Personal default Harness / 개인 기본 하네스 | `defaults`, scope `personal` | Default Harness (without a qualifier) |
| The default Harness for one project | Project default Harness / 프로젝트 기본 하네스 | `project-defaults`, scope `project` | Default Harness (without a qualifier) |
| The order in which a Harness is resolved | Personal default → Project default → Crew role → This run / 개인 기본값 → 프로젝트 기본값 → 크루 역할 → 이번 실행 | `ScopeLadder` | 3단 설명, 팀 역할 |
| What a run produces | Results / 결과 | panel `artifacts`, slash `/results` | Artifacts |
| The isolated Git working copy a conversation's runs use instead of the source folder | Worktree / 워크트리. English writes worktree in lowercase inside a sentence (Make a worktree) | `worktree`, scope `session`, message `Terms.paddock`, code names with `Paddock` | Paddock, 패독, Sandbox, 샌드박스, Conversation working copy, working copy, 대화 작업 사본, 작업 사본, 세션 작업 사본, 세션 복사본, 작업 복사본 |
| A conversation branched from another conversation's worktree | Sub-session / 서브세션 | `parentSessionId`, `sub-sessions` | Child session, 하위 세션, 자식 세션, branch (mixed up with a conversation branched from a conversation) |
| In a conversation without a worktree, the action that opens the worktree setup view of the Changes tab | Set up a worktree / 워크트리 준비 | panel `changes` | Set up file work / 파일 작업 준비, Link a folder / 폴더 연결, Trust the folder / 폴더 신뢰, Make a worktree / 워크트리 만들기 (as the name of a button that only navigates) |
| The action that actually makes a worktree | Make a worktree / 워크트리 만들기. The setup view's button adds the starting commit (Make a worktree from {commit} / {커밋}에서 워크트리 만들기) | `createWorktree`, slash `/copy` | Set up a worktree / 워크트리 준비 (as the name of the making button) |
| The composer's choice of where a run works, in a conversation on a linked source folder without a worktree | Where the run works / 실행이 일하는 곳, with the values Worktree / 워크트리 and Source folder / 원본 폴더 | `Composer.workPlace`, [Composer flow](features/composer-flow.md) | 작업 모드, 직접 모드 (as a screen label); Read only / 읽기 전용 (as the name of the value: commands there can change the folder) |
| A shell command written in the project that runs once for each new worktree | Setup command / 준비 명령 | `setupCommand`, operation `setup`, environment variable `CORRAL_SOURCE_DIR`, [Setup command](features/paddock-setup.md) | 사본 준비 (making a sub-session's copy), 설치 명령, 초기화 스크립트, bootstrap, hook · 훅, 검사 |
| The original folder that was linked | Project source folder / 프로젝트 원본 폴더. Inside a project's screens it is shortened to source folder / 원본 폴더 | `binding`, scope `project` | Linked folder / 연결된 폴더; folder / 폴더 and repository / 저장소 without a qualifier (when pointing at this folder) |
| The project's instructions and memory records | Instructions & memory / 지침·메모리 | `materials`, `ProjectMaterials.tsx` | Project documents, 프로젝트 문서 |
| A repository's `.corral/` folder of Crews, skills, checks and scenarios, loaded into a project only after a person trusts one version of it. Trusting loads and runs nothing | Shared config / 공유 구성 | `repo-config`, message `SharedConfig` | 저장소 설정, 레포 설정, 공유 설정, Repo config (on screen) |
| The panel tab that opens one file | 문서 탭 | panel `document` | 파일 탭 (in this sense), 창 |
| The panel tab that edits a Crew's graph | 팀 그래프 탭 (the tab's name is the Crew's name) | panel `graph` | 도킹 탭, 설계 창 |
| The place beside a conversation that opens and closes tabs one at a time | Panel / 패널 | address `panel`, [Session panel](features/session-panel.md) | 창, 도구 패널 |
| The place below the conversation and panel that opens terminal tabs | Bottom dock / 하단 도크 (the place and the button in the top bar), Toggle bottom dock / 하단 도크 여닫기 (command palette), Move to bottom dock / 하단 도크로 옮기기 · Move to panel / 패널로 옮기기 (the terminal's ⋯ menu) | no address, shortcut `view.dock`, [Session panel](features/session-panel.md#하단-도크) | 패널, 창, 터미널 창, 터미널 버튼 |
| The collection of items that need a response | Needs you / 확인 필요 | `inbox` | 알림 |
| The state of a run waiting for a person's answer | Waiting for you / 응답 대기 | run status `awaiting_user` | 결정 대기, Response needed / 응답 필요, Waiting for your answer / 답변을 기다리고 있습니다, 내 답변 대기, 답을 기다리는 중, 사용자를 기다리는 중 |
| The action that goes to answer that state | Respond / 응답하기 | conversation notice, run record header, Needs you | Check now / 확인하기, Go to the request / 요청으로 이동 |
| The collection of reusable Crews, templates and resources | Library / 라이브러리 | `/library`, `features/library.md` | 자료실 |
| The state groups of a project's conversations tab | Needs attention / 확인 필요, In progress / 진행 중, No run yet / 실행 전, Completed / 완료, Cancelled / 취소됨, Empty conversation / 빈 대화 | `sessionGroups` | Task status, To do, In review, Done |
| The list of conditions under which a conversation's work counts as done | Completion criteria / 완료 기준 | `WorkSession.criteria`, run input `criteria` | Definition of done, 체크리스트, 기준 충족; Criteria / 기준 without a qualifier (as a field name in team settings) |
| The default name of a new template's and a newly added output step | Final result / 최종 결과. From the second one on, a number is added (Final result 2). The step kind's name is Output, as in the palette | `TeamTemplates.labels.output`, `TeamDraft.wording.labels.output` | Output / 출력 as a default name |
| The request text given to a team run | Request / 요청 | run input `brief`, `TeamEditor.fields.brief` | Brief · 브리프 in this sense (they name the proof view in the next row), Run brief, 지시문, 실행 지시문, 요청서 |
| The view of a change's proof: completion criteria with their review findings, checks on base and head, before-and-after captures, each with its provenance | Brief / 브리프 (the Changes tab's view, its replay summary and the button that opens it) | `ProofBrief`, address `panel=changes` with `brief`, reader address `/review/$sessionId`, [Proof Brief](features/proof-brief.md) | Proof Brief as a screen name, 증명 브리프, 요약 |
| A Base capture and a Head capture of one visual scenario at one viewport and theme, compared in the Brief and, with the person's consent, uploaded with a pull request | Capture pair / 캡처 쌍. The project setting that uploads them is Captures in pull requests / PR에 올리는 캡처 쌍 | `VisualCapturePair`, draft `proofImages`, `/api/v1/projects/:projectId/pr-images`, [Pull requests](features/pull-requests.md#캡처-게시) | Screenshot, 스크린샷, image pair, 이미지 쌍, proof images |
| The view of a project's source folder and worktrees | Environment / 환경 | project tab `environment` | 작업 환경 설정 |
| Finding and opening a file by path | Quick open / 빠른 열기 | `quickOpen` | 파일 검색 (kept apart from content search) |
| A conversation's record of check commands | Checks / 검사 | `verifications` | 검증됨 (reads like a guarantee of passing) |
| A saved case from a run's intervention or a review finding: where it started, what went wrong and when it passes. Saving it does not claim that any update fixes it | Regression eval / 회귀 평가 | message `Evals`, `harness-diff` | 테스트 케이스, 평가 세트, 회귀 테스트 |
| A record of having seen content: the point up to which the whole worktree was read, and the mark on a file already seen in another comparison | Mark all read up to now / 지금까지 모두 읽음 (the action that records it), Since marked read / 읽음 기록 이후 (the comparison range after it), Read in another comparison / 다른 비교에서 읽음 (the file's mark) | `POST /sessions/:id/reviewed`, `reviewedAt`, range `review` | 검토함 · Reviewed, 확인함, 승인 (in this sense) |
| This browser's mark that one file's change in one comparison was reviewed | Reviewed / 검토함, Mark reviewed / 검토함 표시 | `changeReviewKey` | 읽음, 승인 (in this sense) |
| A person's judgment on the whole change | Approve these changes / 이 변경 승인, Mark as needing changes / 수정 필요로 표시 | the decision of `ReviewService` | 검토함, 읽음 (in this sense) |
| The line above the composer that shows the run state in one line and, expanded, holds roles, plan, pause, resume and stop | Activity bar / 활동 바 | `ActivityBar` | 실행 조작 알약, 한 줄 상태, 진행 중 실행 제어 |
| The place that handles a run in motion (instructions, pause, resume and stop, and cancelling or restarting an execution) | Reins / 레인즈 | `reins`, message `Reins`, [Reins state contract](features/reins.md) | Run controls / 실행 조작 (as a label), Give instruction / 지시하기 (as the area's title; it is used as the name of the action that opens that area), Steer |
| The control that ends the whole run | Stop the run / 실행 중지 (Stop / 중지 where the button's space is narrow) | command `cancel` (run scope) | In this sense: 실행 전체 취소, 실행 중단, Cancel whole run. 취소 · Cancel is the name of the control that ends one execution |
| Choosing the app's color scheme | Appearance / 화면 테마 | `theme` (brightness), `palette` (named theme) | 스킨, 컬러 스킴 |
| A color scheme Corral ships | Built-in theme / 내장 테마 | `builtin:<id>` | 프리셋, 기본 테마 (kept apart from system, light and dark) |
| A color scheme made on this device | Personal theme / 개인 테마 | `custom:<id>` | 커스텀 테마, 사용자 정의 테마, 내 테마 |
| How much a model thinks | Reasoning effort / 추론 노력 | `reasoning` | — |
| Adding to or removing from the Git index | Stage / 스테이지, Unstage / 스테이지 해제 | `git.stage`, `git.unstage` | add, 추가 (screen text) |
| Making a Git record | Commit / 커밋 | `git.commit` | 저장 (kept apart from saving a document) |
| Receiving from, integrating from and sending to a remote | Fetch / 가져오기, Pull / 당겨오기, Push / 올리기 | `git.fetch`, `git.pull`, `git.push` | 동기화 (a different scope) |
| A package script run started by a person | Task / 작업 | message `DevTasks`, operation `task` | 명령 (kept apart from commands a run executed) |
| The panel tab that handles tasks, deployment jobs and copy commands | Tasks / 작업 | panel `tools` | Running commands, 도구, 작업·미리보기 |
| The panel tab that opens one web page | Browser / 브라우저 | panel `browser`, slash `/browser`, [Browser tab](features/browser-tab.md) | 웹뷰, 브라우저 창 |
| The page of a browser tab opened with a preview lease | Preview / 미리보기 | preview page, preview lease | 관리형 미리보기 |
| Text attached by pointing at an element of a browser tab's page, and styles tried on it | Annotate / 주석 (the button that turns it on), Note / 주석 (the field and the chip) | shortcut `browser.annotate`, attachment `annotation.json`, [Browser annotate](features/browser-annotate.md) | 코멘트, 피드백, 요소 캡처. It is not a code comment |
| The switch that collects notes, numbered, in the message box instead of sending them | Collect / 모아 두기 | — | 큐, 쌓기 |
| The list of locations in check and task output | Problems / 문제 | panel `problems`, slash `/problems` | Diagnostics, 진단 |
| Items the current intent does not carry | Applies to a new request only / 새 요청에만 적용 | `heldForNew` | 항목별 개별 안내 |
| A send that rides on the next model request of an execution in progress | Join / 합류 | instruction `delivery: next_request`, intent `steer` | 지시·Instruction in the conversation screen (the Reins area of the run record uses Instruction / 지시), Steer |
| A send that cuts off the streaming response and rides at once | Interrupt / 끼어들기 | instruction `delivery: interrupt` | 중단 (kept apart from ending a run), 강제 전달 |
| A send that starts after the execution in progress ends | Next request / 다음 요청 | intent `queue`, item state `queued` | 큐, 예약 |
| A request saved to start at set times | Schedule / 예약; a run it started is marked Scheduled / 예약 | `schedule`, each firing an occurrence (`ScheduledOccurrence`), [scheduled runs](features/scheduled-runs.md) | 크론, 자동화, 트리거, 예약 실행 (in the settings list) |
| The execution that a join or an interrupt is aimed at | Target / 대상 | `targetExecutionId` | 수신자 (kept apart from a meeting's recipients) |
| The request carrying that message has started | Read / 읽힘 | instruction status `delivered` | 전달됨 (in the conversation screen), 반영됨, 적용됨 |
| A message or advice that ended without being read | Not delivered / 전달되지 않음 | instruction status `expired`·`not_delivered` | 전달 안 됨 |
| The server turning an unread join message into a waiting request | Carried over / 넘겨받음 | `carriedFrom` | 재전송 (kept apart from a person pressing send again) |
| The response place at the end of the timeline | Needed now / 지금 필요한 것 | `PendingTray` | 대응 필요 알림, 응답 영역 (in the run record) |
| The state in which a run, an execution or a conversation shows on screen | — (the words are in the table of [Presence](features/presence.md)) | `presence`, message `Presence` | — |
| A role that watches another role and advises it | Outrider / 아웃라이더 | `invocation: observer`, `advisor` in messages and code | Advisor, Guard, 가드, 감독, 워치독, 리뷰어 (kept apart from a review Decision), 감시자 |
| What an Outrider says to its target | Advice / 조언 | `advice`, instruction `origin: advice` | 경고, 피드백 |
| The severity of advice | Note / 참고, Concern / 우려, Blocker / 중단 권고 | `nit`, `concern`, `blocker` | — |
| An ACP agent outside Corral that Corral launches to run a role or a conversation, with its own sandbox and approval rules | External agent / 외부 에이전트 | `external_acp`, message `ExternalAgents`, driver `acp`, [ACP adapter](features/acp-adapter.md) | 외부 모델, 서드파티 에이전트, 플러그인 |
| Who runs a role: Corral or a registered external agent | Run by / 실행 주체 | `Inspector.runBy` | 실행자, 런타임, 엔진 |
| A tool call, command or file read that an external agent reported and Corral neither ran nor saw | Agent-reported / 에이전트 보고 | tool `management: driver_reported`, observation level `driver_reported`, PR file origin `agent_reported` | 관측됨 (for these rows), 미확인, 자가 보고 |
| The part of a pull request body that Corral writes and rewrites, between two marker comments | Evidence block / 증거 절 (the pull request row's "Add evidence block" / "증거 절 넣기"); its sections keep their English names in both languages: Testing, Proof Brief, Corral evidence | `PR_BLOCK_START`, `PR_BLOCK_END`, `renderPrBlock`, `PrBlockInput`, [Corral 블록](features/pull-requests.md#corral-블록) | Corral 블록 (on screen), 증빙 블록, 증거 블록, 리포트 |
| The project settings pane that turns each part of the evidence block on or off | Pull requests / 풀 리퀘스트 | settings section `pull-requests`, `PrBodySettings`, message `PullRequestBody` | PR 설정, 공개 설정 |
| Picking part of a reply and carrying it in a request | Quote / 인용 | attachment source `reply`, shortcut `reply.quote` | 발췌, 스니펫 |
| The response in which a person decides whether to continue | Continue? / 계속 여부 | approval `limit`, presence need `continue` | 한도 초과 (reads as if it ended) |

The sentences on screen are in the message files of both languages. When the server or core refuses with a code, Studio says it in that code's sentence and never shows the English original as is. Examples: a Crew saved elsewhere, too many requests at once (HTTP 429, "Too many requests at once. Try again in a moment." / "요청이 한꺼번에 너무 많았습니다. 잠시 뒤 다시 시도하세요.").

The display name of the default project uses the same localized value in project navigation. The return link of a run comparison points at the project home, the actual destination. A result that did not revert files changed outside after integration explains when they changed and why they were kept.

## File names

- `workbench/harness/McpConnection.tsx` is the connection widget of one MCP server, and `pages/harness/McpSettingsPage.tsx` is the settings screen.
- `workbench/ProjectMaterials.tsx` handles the server's instruction and memory records and has nothing to do with work-folder files.

## Coined names

Corral's own names come from one metaphor of horses and fences. The product is the fence where the work is gathered (Corral). A role is fitted with tack (Harness), a run in motion is handled with reins (Reins), and a role can be watched by someone riding alongside (Outrider). The saved composition of roles is the Crew that works there. The isolated copy a run works in is not coined: it is Git's own word, worktree.

- A coined name goes only on something the product made new. What every tool has (conversation, run, file, result, worktree) is called by its ordinary word.
- English writes Corral, Harness, Reins, Outrider and Crew in Latin letters with a capital first letter, inside a sentence too. The English plurals are Harnesses, Outriders and Crews; Reins does not change form. Worktree is an ordinary word: it is capitalized only where a sentence or a label starts (Worktree, Worktrees) and is lowercase inside a sentence (Make a worktree).
- Korean writes the names in the common loanword spelling: 하네스, 레인즈, 아웃라이더, 크루 and 워크트리. Korean has no plural form for them. This holds for Korean screens and Korean user documents (README.ko.md, the Korean guides); Korean specs name the concepts in Latin letters (Harness, Reins, Outrider, Crew, Worktree) and quote a Korean screen label as the screen shows it.
- The product name Corral is written in Latin letters in both languages and means only the product. A saved composition of roles is never called Corral or 코랄.
- Korean particles follow the final sound of the name. The product name Corral ends in ㄹ ("Corral이", "Corral은", "Corral을", "Corral로"); 크루, 워크트리, 하네스, 레인즈 and 아웃라이더 end in a vowel ("크루가", "크루를", "크루로", "워크트리가", "워크트리를", "워크트리로", "하네스가", "레인즈를", "아웃라이더는").
- One concept uses only this one name. Even inside a sentence, do not call it by a paraphrase (작업 방식, 작업 사본, 감독).
- Words for actions and states stay ordinary words (지시하기, 일시정지, 조언, 반영).
- Text sent to a model is not subject to screen names. A role's mission text (including the missions in team templates), tool descriptions and refusal reasons from the server use the words the model's tool descriptions use (working copy, 작업 사본) as they are.
- The meaning of each name shows in the places listed under "Terms with an explanation" below.
- An empty screen has only a one-line title and a first action. That line may use the voice of this metaphor: it calls the product a place or a subject ("Corral이 조용합니다"). There is no second line that explains a feature or suggests what to do.
- A new coined name is added only within this metaphor, and adding one updates this section and the table above together.

## Terms with an explanation

The word alone does not tell what these names mean in Corral. The screen shows the meaning in one sentence in the places below. [Term hints](features/term-hints.md) defines the form and behavior, and the name and meaning texts are in the `Terms` messages.

| Term (EN / KO) | Message | Where the explanation appears |
|---|---|---|
| Crew / 크루 | `Terms.corral` | The Library's Crew tab (tooltip), the Crew choice in the composer's tool line (tooltip) |
| Execution / 실행 단위 | `Terms.execution` | The title of the execution list in the editor's run pane (icon) |
| Harness / 하네스 | `Terms.harness` | The title of the Harness settings screen (icon), the Harness label in the editor's Inspector (icon) |
| Reins / 레인즈 | `Terms.reins` | The label of the control row in the expanded activity bar (icon), the title of the Reins area in the run record and in the editor's run pane (icon) |
| Worktree / 워크트리 | `Terms.paddock` | The worktree title of the Changes pane (icon; without a worktree, the title of that empty state is the place), the title of the worktree list on the project's Environment tab (icon) |
| Outrider / 아웃라이더 | `Terms.outrider` | The Outrider button in the composer's tool line (tooltip) |

Loop and the editor's other step kinds are not listed here, because the palette shows their meaning beside the name (the palette's Outrider too).

## Remaining inconsistencies

- Many specs still write Paddock for the worktree and Corral for the Crew in their prose. Code, URL and message key names keep those words on purpose (the table above), so stored addresses and data stay readable.
- "Join / 합류" is both a step kind in the editor and a send mode of the composer. The two names appear only on different screens.
- The following still have several names for one concept or several meanings for one name. When a name is decided, add a row to the table above and remove it from here.
  - Decision: Korean splits into 판정·판단·결정 (the graph's decision node, a review's judgment and an approval's decision are mixed).
  - Child executions: child execution·helpers·sub-tasks·delegated tasks, 하위 실행·보조 실행·하위 작업·위임한 작업.
  - Waiting requests: Queued·queue, 대기열·대기 중·대기 요청. The boundary with "Next request / 다음 요청" is not decided.
  - Output / 출력: the name of the output step kind, a run's Output tab, the output contract, and the output of checks, processes and terminals. The default name of an output step is Final result in the table above.
  - Instructions: a role's prompt, instructions sent to an execution, and project instructions.
  - `Docking.conversation` and `Docking.chat` are two keys with the same value.
  - An automatic composition used without saving: the composer calls it "Auto / 자동", and new-conversation creation and the conversation menu call it "Default chat / 기본 대화".
  - Project source folder: the English integration texts (`Review.integrateHeading`, `Review.integrateNote`, `Hunks.planOriginal`, `Hunks.applyOriginal`) still say "the folder" without a qualifier. The Korean in the same places is "원본 폴더".- Run-state words use the single set in [Presence](features/presence.md), but their message keys are split across the `Presence`, `RunStatus`, `Status`, `RunPage`, `RunReasons` and `Events` namespaces. Changing a word means changing all of these places together.
