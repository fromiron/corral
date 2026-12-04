# alpha.1 QA 남은 이슈: 작업 계획

2026-12-04에 열린 이슈 10건을 모두 다시 보았다. 기준은 `origin/develop` 2facbbba(#348 병합)다. 에이전트가 병렬로 맡는 맥락은 셋(데스크톱 시작, Run 실패 이유, 한국어 고유 이름)이고, 메인 세션은 E2E 툴팁, 디자인 토큰 확인, 저장소 소개, 통합을 맡는다. #303·#322는 다음 릴리스에서 닫는다.

명세: [Desktop 계약](../specs/desktop-contract.md), [시작 실패](../specs/features/startup-failures.md), [LLM 런타임](../specs/llm-runtime.md), [작성란 흐름](../specs/features/composer-flow.md), [Workbench](../specs/workbench.md), [용어집](../specs/glossary.md), [DESIGN.md](../../DESIGN.md), [테스트 운영](../guides/testing.md), [릴리스](../guides/release.md).

## 조사 결과

| 이슈 | 남은 것 | 분류 | 맡는 곳 |
|---|---|---|---|
| #304 시작이 느리거나 흰 창 | 대기 시간과 `server.log` 위치는 보인다(d1e3233e, d5c2e7b0). UI가 로드되어 Ctrl+K가 듣는데 창이 흰 원인은 모른다 | 재현 먼저 | 데스크톱 에이전트 |
| #321 헤드리스 D-Bus 로그 반복 | 저장소에 처리도 안내도 없다 | 출처 확인 후 억제 또는 안내 | 데스크톱 에이전트 |
| #303 libfuse2 없으면 FUSE 오류 | draft 노트(`desktop-release.yml`)와 README에는 안내가 있다. 공개된 alpha.1 노트에는 없다. electron-builder 26.18의 `toolsets.appimage`(베타 1.0.2/1.0.3, "Runtime 20251108")가 libfuse2 의존을 없애는지는 모른다 | D1: 공개 노트는 두고 다음 릴리스에서 닫는다. D4: 런타임은 시험해 보고만 한다 | 데스크톱 에이전트(런타임 시험) |
| #322 노트에 SmartScreen 단계 없음 | draft 노트와 README에는 있다. 공개된 alpha.1 노트에만 없다 | D1: 다음 릴리스에서 닫는다 | 없음 |
| #310 일부 Run 실패에 본문 이유 없음 | 연결 끊김과 빈 응답은 본문 문구가 생겼다(6000bfe5). 제보의 "워커 없음" 경로는 코드에서 찾지 못했고 문구도 없다. HTTP 200 HTML이 `NO_ANSWER`로 가는지 확인하지 않았다 | 재현 먼저 | Run 에이전트 |
| #292 E2E Paddock 설정 버튼 툴팁 | `apps/studio/e2e/server/guidance.spec.ts:71`이 이 기기에서 12-02부터 늘 실패한다. 같은 커밋이 11-30에는 통과했다. 원인 미진단 | 원인 진단, 단독 측정 | 메인 |
| #238 디자인 토큰 이름과 값 | 1·2단계는 끝났다(10fb9d75, 2fa2ee84, 설계 가드 포함). 남은 `rounded-lg fill-group` 20줄은 패널 안 코드 블록과 행으로 의도된 8px다. 3단계: `SafeMarkdown.tsx:83`이 대화 본문 14/22를 `--fs-subtitle`/`--lh-title`에서 빌려 쓴다. 4단계: DESIGN.md가 744/696/736/672를 적어 열린 문제는 닫혔다. 이슈가 요구한 라이트·다크 브라우저 확인 기록이 없다 | 확인 뒤 닫기, 필요하면 작은 수정 | 메인 |
| #343 용어와 빈 화면 문구 | README에 용어 단락과 용어집 링크, Pi와 D&D 설명이 있다. 남은 지적은 "Corral이 조용합니다", "Corral이 아직 없습니다"와 제품명과 팀 이름이 같다는 점이다. D3에 따라 한국어 화면은 제품명 Corral만 라틴 표기로 두고 나머지 고유 이름을 현지화한다 | 고침 | 한국어 이름 에이전트 |
| #325 저장소 소개·토픽 비어 있음 | description `""`, topics 없음 | D2: 승인된 초안으로 설정 | 메인 |
| #345 추적 이슈 | 위 7건의 체크박스 | #303·#322만 남으면 그 둘을 적고 열어 둔다 | 메인 |

범위 밖: 현재 체크아웃의 `fix/meeting-responder-selection`(faa225ba, develop에 없음)은 건드리지 않는다. `corral-alpha1/` 아래 지난 워크트리도 그대로 둔다.

## 결정 (2026-12-04, 사용자)

| | 질문 | 결정 |
|---|---|---|
| D1 | 공개된 alpha.1 노트에 FUSE 2와 SmartScreen 안내를 지금 넣을지 | 넣지 않는다. 안내가 실린 다음 릴리스에서 #303·#322를 닫는다 |
| D2 | 저장소 소개문과 토픽 | 아래 초안 그대로 설정한다 |
| D3 | #343의 이름과 빈 화면 문구 | 한국어 화면에서 앱 이름 Corral만 라틴 표기로 두고, 나머지 고유 이름은 현지화한다 |
| D3-1 | 현지화 범위와 표기 | 다섯 모두, 흔한 외래어 표기: 팀 Corral → 코랄, Harness → 하네스, Paddock → 패독, Reins → 레인즈, Outrider → 아웃라이더. 영어 화면과 모델에게 가는 문구는 그대로 |
| D4 | AppImage 런타임 교체(`toolsets.appimage` 베타) | 시험하고 결과만 보고한다. 채택은 결과를 보고 정한다 |

D2 초안:

- description: `A local-first AI workbench. Start work in a conversation, design the team of agents you need as a graph, and steer its runs with Reins.`
- topics: `ai-agents`, `multi-agent`, `agent-orchestration`, `llm`, `local-first`, `desktop-app`, `electron`, `typescript`

## 실행 구성

### 준비 (메인)

1. `corral-alpha1/integrate` 워크트리에서 `develop`을 `origin/develop`으로 fast-forward하고 그 커밋을 기준 커밋으로 이 표 아래에 적는다.
2. 기준 커밋에서 통합 브랜치 `fix/alpha1-qa-rest`를 만들어 integrate 워크트리를 그리로 옮긴다. 이 계획 파일을 그 브랜치에 커밋한다.
3. 기준 커밋에서 워크트리 셋을 만든다. `/home/bell/Toys/corral-qa2/desktop`(`fix/qa2-desktop`), `/home/bell/Toys/corral-qa2/run`(`fix/qa2-run-failure`), `/home/bell/Toys/corral-qa2/names`(`fix/qa2-ko-names`). 각 워크트리에서 `pnpm install --frozen-lockfile --offline`.

기준 커밋: `2facbbba` (origin/develop, #348 병합)

### 맥락 A: 데스크톱 시작 (에이전트, Opus 5.5, effort high)

이슈: #304, #321, #303 런타임 시험.
파일: `apps/desktop/src/main.ts`, `startup.{html,js,css}`, `apps/desktop/scripts/{package,packaging}.ts`, `apps/desktop/package.json`의 빌드 설정, `docs/specs/desktop-contract.md`, 필요하면 README(.ko)의 Download 단락.

1. 로컬 AppImage를 빌드한다(`~/.local/share/fnm/fnm exec --using 26.13.1`, 출력 `release/`).
2. #304: 새 프로필(HOME/XDG/`--data-dir` 격리), 세션 D-Bus 없는 xvfb, 첫 실행 추출이 있는 조건에서 띄워 첫 화면이 칠해지는 시각과 흰 창 구간을 잰다. 흰 창이 나오면 렌더러가 로드됐는데 칠하지 않는 원인을 좁힌다(창 표시 시점, `backgroundColor`, 시작 화면에서 Studio로 넘어가는 `loadURL`, GPU·합성). 재현되면 동작이 바뀌는 만큼 명세를 먼저 고치고, 표현 가능한 테스트를 실패로 먼저 쓴 뒤 고친다. 재현되지 않으면 시도한 조건과 측정을 남기고 닫기를 제안한다. 시간 측정에는 그때 다른 에이전트가 빌드나 테스트를 돌리고 있었는지 함께 적는다.
3. #321: 반복되는 "Failed to connect to the bus" 줄이 Chromium의 어떤 기능에서 나오는지 찾는다. 기능을 잃지 않고 끄는 스위치가 확실할 때만 끄고, 아니면 무해하다는 안내 한 줄을 README의 Linux 단락에 둔다. 추측성 우회는 넣지 않는다.
4. #303: `toolsets.appimage`를 1.0.3으로 빌드해, libfuse2가 없는 환경에서 실행되는지와 `--appimage-extract-and-run`이 그대로 되는지 확인한다. 결과만 보고하고 채택은 사용자가 정한다.

### 맥락 B: Run 실패 이유 (에이전트, Opus 5.5, effort medium)

이슈: #310.
파일: `packages/adapter-pi/src/`(request-retry, adapter, worker 기동), 필요하면 `packages/core/src/coordinator.ts`, `packages/react/src/components/FailureNotice.tsx`, `packages/react/src/messages/{en,ko}.json`, `docs/specs/llm-runtime.md`·`composer-flow.md`, 관련 테스트(`request-failure-class.test.ts`, `failure-notice.test.tsx`).

1. 가짜 OpenAI 호환 서버로 제보의 네 경우(연결 끊김, HTTP 200 HTML, 빈 choices, 워커 없음)를 재현하고, 본문에 문구 없이 Failed만 남는 경우를 고른다. "워커 없음"이 무엇을 말하는지(Pi 워커 프로세스 기동 실패 등)부터 정한다.
2. 남는 경우마다 명세 한 줄 → 실패하는 테스트 → 원인 분류와 en/ko 문구(원인 한 줄, 다음 행동 한 줄). 기존 `provider.*`/`recovery.*` 구조를 따른다.
3. 재현되지 않는 경우는 증거를 남기고 닫기를 제안한다.
4. adapter-pi의 재시도·분류 경로나 Coordinator를 바꾸면 Astra(xhigh) 리뷰, 그 지적은 Sol이 검증한다.

### 맥락 C: 한국어 고유 이름 (에이전트, Opus 5.5, effort medium)

이슈: #343.
파일: `docs/specs/glossary.md`, `packages/react/src/messages/ko.json`, `packages/react/test/coined-names.test.ts`, `apps/studio/src/workbench/MarkdownAgentImport.tsx`의 인라인 한국어, `README.ko.md`의 용어 단락, `docs/guides/models.ko.md`, `docs/specs/features/term-hints.md`와 한국어 라벨을 인용한 명세, 한국어 문자열을 쓰는 테스트와 E2E(약 35개 파일).

1. 용어집을 먼저 고친다. 용어집은 영어 문서이므로 영어로 쓴다. "Coined names"의 "Both languages write the names in Latin letters" 규칙을 "영어는 라틴 표기, 한국어는 D3-1의 표기, 제품명 Corral은 두 언어 모두 라틴 표기"로 바꾸고, 조사 규칙을 새 표기에 맞춘다(코랄이, 하네스가, 패독을, 레인즈를, 아웃라이더는). 표의 한국어 열을 고치고, 쓰지 않는 말 열에서 `하네스`를 뺀다. "Terms with an explanation" 표와 "Remaining inconsistencies"의 Corral 항목(한국어에서는 풀린다)도 고친다.
2. `coined-names.test.ts`의 기대값과 머리 주석을 새 규칙으로 바꾸고, 바꾼 테스트가 지금 코드에서 실패하는지 먼저 본다.
3. `ko.json`에서 Corral이 제품을 말하는지(문장의 주어나 장소, 예: "Corral이 조용합니다", "Corral은 녹음을 저장하지 않습니다") 팀을 말하는지(고르고 만들고 지우는 대상, 예: "Corral이 아직 없습니다" → "코랄이 아직 없습니다") 줄마다 키와 쓰임으로 가른다. 판단이 갈리는 줄은 목록으로 보고한다. 나머지 네 이름은 모두 바꾸고 조사도 함께 고친다. `MarkdownAgentImport.tsx`의 인라인 한국어도 같은 기준으로 고친다.
4. 모델에게 가는 문구(`apps/server/resources/builtin/`, 프롬프트, `coined-names.test.ts`의 MODEL_FACING), 코드 식별자, 영어 화면은 바꾸지 않는다.
5. `apps/desktop/src`의 한국어(트레이, 시작 화면, 원격 호스트, 마이크)는 맥락 A의 파일이다. 지금 본 줄은 모두 제품 Corral이라 그대로 두지만, 팀을 뜻하는 줄을 찾으면 고치지 말고 보고한다.
6. 한국어 문자열을 쓰는 단위 테스트와 `apps/studio/e2e`의 한국어 선택자를 함께 고친다. Studio를 띄워 화면을 보지는 않는다(메인이 통합 뒤에 본다).

### 메인 세션 (에이전트가 도는 동안)

- #292: Studio를 빌드하고 `guidance.spec.ts:71`만 한 워커로 돌린다. hover 좌표의 `document.elementFromPoint`, 툴팁이 DOM에 생겼다 닫히는지, 모델 없는 서버와 Vite로 손으로 할 때 뜨는지 본다. 지금은 매번 실패하므로 진단은 부하와 무관하게 할 수 있다. 통과 횟수 측정은 에이전트가 모두 멈춘 뒤에 한다.
- #238: 대화 본문 14/22가 키트의 chat prose 규칙대로인지 보고, 이름 있는 토큰이 필요하면 작게 고친다. 컴포저 메뉴, `fill-group` 패널, 배지, 포커스 링의 라이트·다크 화면 확인은 통합 4단계에서 한다(에이전트가 도는 동안 서버를 하나 더 띄우지 않는다).
- #325: `gh repo edit`로 D2 초안을 그대로 설정하고 결과를 `gh repo view`로 확인한다.

### 통합 (메인, 에이전트가 모두 멈춘 뒤)

1. `fix/qa2-desktop`, `fix/qa2-run-failure`, `fix/qa2-ko-names`, 메인의 커밋을 `fix/alpha1-qa-rest`에 `--no-ff`로 병합한다. 병합마다 건드린 테스트를 다시 돌린다.
2. `pnpm lint`, `pnpm typecheck`, `pnpm test`(실패한 파일은 단독으로 다시 돌리고, 기준 커밋에서도 같은지 비교), 계약을 바꿨으면 `pnpm contracts:check`.
3. 병합한 트리에서 Studio를 다시 빌드한다(server 프로젝트 E2E는 `dist`를 서빙한다). 조용한 상태에서 #292를 `--repeat-each`로 재고, 건드린 화면의 E2E만 돌린다. 긴 E2E 묶음은 돌리지 않는다.
4. 한국어 화면 확인: 라이브러리 빈 화면, 변경 패널의 패독, 레인즈 영역, 작성란의 아웃라이더를 ko로 열어 스크린숏을 남긴다. #238의 라이트·다크 확인도 이때 함께 한다.
5. 리뷰: 메인이 Opus 5.5인 동안 일반 코드 리뷰와 화면·문구 판단은 Fable 5.2 몫이다. Fable 5.2 에이전트 하나에 A·C(와 엔진 밖의 B) diff와 4의 스크린숏을 주고 읽힌다. B가 adapter-pi 재시도·분류 경로나 Coordinator를 바꿨다면 그 부분은 Astra와 Sol이 맡는다. 확인된 지적은 그 맥락의 에이전트가 5분 안이면 이어서, 아니면 메인이 고친다.
6. develop으로 가는 PR 하나. 본문은 10건 각각을 "고침 / 증거와 함께 닫기 제안 / 결정대로 처리 / 다음 릴리스에서 닫음"으로 적는다. 이 계획 파일은 그 PR에서 지운다.

## 에이전트 브리프에 넣을 규칙

- 모든 명령 앞에 `cd <워크트리> &&`. `git stash` 금지(모든 워크트리가 한 스택을 쓴다). 커밋하거나 패치를 스크래치패드에 저장한다.
- rebase와 reset은 기록된 기준 커밋에만. `develop`을 기준으로 삼지 않는다.
- 단위마다 커밋하고 `pnpm lint`, `pnpm typecheck`, 건드린 테스트를 돌린다. push와 PR은 하지 않는다.
- Playwright 묶음은 돌리지 않는다(메인이 조용할 때 돈다). 유료 모델 호출 없이 가짜 서버만 쓴다.
- `ko.json`은 B와 C가 함께 고친다. B는 `Failure` 아래 새 키만 더하고 기존 줄을 바꾸지 않는다. B의 한국어 문구에 고유 이름이 들면 D3-1 표기를 쓴다. 병합은 B 다음 C 순서로 하고, 병합 뒤 JSON이 읽히는지와 메시지 키 테스트를 다시 돌린다.
- README는 A가 Download·Linux 단락만, C가 `README.ko.md`의 용어 단락만 고친다. `glossary.md`는 C만, `apps/desktop/src`는 A만 고친다.
- 에이전트가 도는 동안 서버는 A(AppImage), B(가짜 모델 서버), 메인의 #292 진단(E2E 한 개, 한 워커)만 띄운다. C는 서버를 띄우지 않는다.
- 끝에 보고: 고친 것, 실행으로 확인한 것과 못 한 것, 재현 실패면 시도한 조건과 측정.

## 진행

- 준비 끝: 기준 커밋 `2facbbba`, 통합 브랜치 `fix/alpha1-qa-rest`, 워크트리 `corral-qa2/{desktop,run,names}`. 맥락 A·B·C 에이전트가 돈다.
- #325: 저장소 소개와 토픽을 D2 초안대로 설정했다(`gh repo view`로 확인).
- #238 3단계: 대화 본문이 `text-chat`(14/22) 역할을 쓴다(853e7350). 라이트·다크 화면 확인은 통합 4단계에서 한다.
- #292: 원인은 실행 상태가 바뀔 때마다 `useFolderAccess`가 `unknown`으로 돌아가 폴더 버튼이 다시 마운트되는 것이었다. hover 직후 다시 마운트되면 툴팁이 열리지 않았다(고치기 전 5번 중 3번 통과). 고친 뒤 부하 평균 13–16에서 10번 모두 통과(fc243943). 조용한 상태의 측정은 통합 3단계에서 한다.
- 다음: 에이전트 보고를 받아 B → C → A 순서로 병합한다.
