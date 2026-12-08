# Corral 작업 계획 (SSOT): Harbor 선별 기능 통합 (Stage 1 · Stage 2)

이 문서는 Harbor 비교 분석(43개 항목)과 Fable 5.2(`xhigh`) · Astra 6.2(`xhigh`) 이중 리뷰를 거쳐 확정된 **Stage 1(Wave 4) · Stage 2(Wave 5) 통합 실행 계획**이다. 동작의 단일 정본은 [docs/specs/README.md](../specs/README.md)이며, 각 슬라이스는 **명세 선행 개정 → 실패하는 반례 테스트 확인 → 최소 구현 → 결정적 검증** 순서를 따른다. 각 슬라이스의 명세가 병합되면 이 문서의 세부 계약은 해당 명세 링크로 치환하고, 모든 단계가 끝나면 이 문서를 삭제한다.

---

## 0. 전제 · 오너 승인(2026-12-08) · 헌장 및 핫스폿 규율

### 오너 확정 결정 (2026-12-08)
- **Stage 1(Wave 4) 및 Stage 2(Wave 5) 통합 추진 승인.**
- 다음 3개 기존 비목표의 **조건부 제한 해제**를 승인하며, 각 명세 개정 시 경계를 명시한다:
  1. **Lease 가드 푸시(`--force-with-lease`)**: [workbench.md](../specs/workbench.md)의 범용 `force push` 금지는 유지하되, **Corral이 기록한 리베이스 이후·기본 브랜치 제외·리베이스 전 원격 이력 고정** 조건에서만 허용한다.
  2. **첨부 포함 프롬프트 보관함**: [transparent-context.md](../specs/features/transparent-context.md)의 첨부·이미지 보관 비목표를 해제하고, 브라우저 IndexedDB 기반 로컬 보관함으로 확장한다.
  3. **Crew 병렬 쓰기 분기의 워크트리 격리**: [team-graph.md](../specs/features/team-graph.md)의 "분기마다 사본을 나누지 않는다" 및 [canvas.md](../specs/features/canvas.md)의 승인 단계 비목표를 Join 단위 격리·승인에 한해 해제하되, **단일 Coordinator 소유·자동 합치기 금지(명시적 사람 승인 유지)** 원칙을 지킨다.
- **보류 유지**: `Connections` UI 동결 예외(실패 화면 설치 명령 복사 줄)는 이번 계획 범위에서 제외한다.

### 보편 글래스박스 · 설계 규율 (전 슬라이스 필수)
1. **단일 확정자 & 정직한 표시**([constitution.md](../specs/constitution.md)): 도메인 상태와 오류 코드는 Coordinator 및 `packages/contracts/src/errors.ts`의 정본만 사용한다. 화면 출처 표시는 기존 어휘(`관측 · <sha>`, `낡음`, `관측 시각`, `에이전트 보고`, `Corral 미관측`)만 쓰고 새 용어를 만들지 않는다.
2. **표면 예산 · 킷 우선 조합 · 화면 용어**([DESIGN.md](../../DESIGN.md), [glossary.md](../specs/glossary.md)): 새 사이드바 주 메뉴·전역 토스트·자동 패널 열기를 추가하지 않는다. `@corral/react/components`를 우선 조합하고, 한 화면 1회 표시·한국어 `합니다`/`하세요` 문체를 지킨다. **명세 본문은 Paddock을 쓸 수 있으나 화면 문구는 모두 `워크트리`와 `환경 변수`(띄어쓰기)를 사용한다.**
3. **공유 워크스페이스 식별자 선행 설계**: W4A(소유자 식별), W4D(명령 바인딩), W5D(분기 워크트리 라우팅)가 단일 Run = 단일 워크트리 가정에 갇히지 않도록, Wave 4 시작 시 `WorkspaceRef`(`session_paddock` | `run_arm_paddock`) 인터페이스를 먼저 고정한다.
4. **핫스폿 단일 소유**: `packages/core/src/coordinator.ts`, `packages/core/src/runner.ts`, `apps/server/src/files/service.ts`, `packages/storage-sqlite/` 마이그레이션, `packages/contracts/generated/`, `packages/react/src/messages/{en,ko}.json`, `tools/lint/*.baseline.json`은 슬라이스별로 직렬 통합하며 린트 베이스라인 순증가를 금지한다.
5. **외부 호출 주입**: `gh`, Git, 프로세스 소켓 조회, 시계, ID는 모두 주입 가능하게 설계하며 일반 테스트는 네트워크 없이 통과한다.

### 제외 확정 (이번 계획 범위 밖)
- **Stage 3(Later, 수요 확인 후)**: ACP `tool_call` 관측 레인 및 어댑터 보고 서브에이전트, 다층 스택 리베이스 안내, 읽기 전용 `corral mcp` stdio 서버, 패널 탭 기반 다중 턴 곁질문, ACP 네이티브 세션 가져오기.
- **영구 제외**:
  - MCP Apps(기존 Tier 2 정적 격리 캔버스와 근본적으로 다른 양방향 런타임이며 [execution-and-safety.md](../specs/execution-and-safety.md)의 실행 소유권·permit 경계 충돌), 대화 스누즈(`정리됨`+워터마크 복귀로 충족), 자동 pull(receipt 없는 원본 변경), 인플레이스 되감기(불변 산출물 충돌), 서버 크래시 자동 재개(부작용 위험).
  - 기존 Wave 1–3 통합 Cut List 승계: 브라우저 쿠키 가져오기, 키 입력 오버레이 녹화, 정리 시 자동 서비스 종료, 도구 호출 숨기기/Zen 모드·자동 패널 열기·다음 프롬프트 제안, 중복 사이드바 Working/Settled 섹션, 클라우드 릴레이·다중 머신 부하분산·미푸시 워크트리 머신 인계·실시간 게스트 링크, 모바일 앱·푸시·기기 스트리밍, 별도 TS 워크플로 엔진·일반 예약·공개 웹훅, MDM/GPO, 수 GB 로컬 TTS, 다중 CLI 사용량 스크래핑, 8개 Git 호스트·10개 개별 CLI 전용 드라이버, 다중 저장소 프로젝트.
- **이연 중인 1.0 인간 실사용 게이트 승계** (실기기·유료 모델·외부 파일럿이 필요해 본 코드 스프린트 이후 사람이 수행): 기준선 멀티파일 PR 2건 실측 · UI/백엔드/의도적 실패 PR 3건 Proof Brief 판정 · 회의→화이트보드→Brief 완주 PR 2건 · Codex ACP 읽기 전용 반증 PR 2건 · 내부 도그푸딩 10 PR(`lsp_query` Kill Test 포함) · 외부 메인테이너 5명 파일럿 · macOS 실기기 서명·공증.

---

## 1. 진행 표 · 의존성 · 실행 순서

| Wave | 슬라이스 | 핵심 산출물 | 개정/신규 명세 | 의존성 | 상태 | 다음 단계 |
|---|---|---|---|---|---|---|
| **W4A** | 포트 후보 자동 감지 | 소유 명령·작업(1단계) 및 Linux PTY(2단계) 출력에서 루프백 HTTP 포트 후보 추출 + 소켓 소유권 검증 | `workbench.md`, `session-panel.md`, `browser-tab.md` | 없음 | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W4B** | GitHub `#N` 통합 고정 (이슈+PR) | `#N` 단일 행에서 선택 시 이슈/PR 자동 판별(`gh api`), 가리기·잘림·실림 증명 | `transparent-context.md` | 없음 | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W4C** | 외부 PR 검토 세션 (Proof Brief) | 같은 저장소 PR을 detached 워크트리(merge-base 고정)로 열어 수동 준비·무감시·Brief 검토 | `pull-requests.md`, `proof-brief.md`, `paddock-setup.md`, `workbench.md` | 없음 | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W4D** | 비공개 시크릿 요청 카드 | `run_command` 승인 결합형 `RequestCard` + 메모리 일회성 전달 + 출력 억제 | **신규** `features/secret-requests.md`, `DESIGN.md`, `inbox.md`, `composer-flow.md` | 없음 | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W5A** | 프로젝트 `풀 리퀘스트` 탭 | GitHub origin 프로젝트 5번째 탭(온디맨드 필터 조회, 1행 1행동, W4C 연결) | `pull-requests.md`, `workbench.md` | **W4C** | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W5B** | Lease 가드 푸시 | `/worktree/git/operations` `push` 확장, 리베이스 전 원격 OID 고정 `--force-with-lease` | `workbench.md`, `pull-requests.md` | **W4C** | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W5C** | 첨부 포함 프롬프트 보관함 | IndexedDB(`v3`), `pinTokens`·정규화 PNG `Blob`·공유 초안 revision·만료 블롭 정리 | `transparent-context.md` | **W4B** | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |
| **W5D** | Crew 분기별 워크트리 격리 | `Join.branchWorktrees: 'isolated'`, 분기 arm별 워크트리, `merge-tree` 사전 검사, `ApprovalPanel` 합류 승인 | `team-graph.md`, `canvas.md`, `execution-and-safety.md`, `execution-monitor.md`, `workbench.md` | 없음 (착수 전 `WorkspaceRef` 확정) | 완료 (Fable 승인 · Sol Max 검증 완료) | PR 병합 및 인간 실사용 게이트 |

> **직렬 실행 순서**: `W4A → W4B → W4C → W4D` (Wave 4 검증·통합) → `W5A → W5B → W5C → W5D` (Wave 5 검증·통합).

---

## 2. Stage 1 (Wave 4 — MVP) 상세 설계

### W4A. 소유 프로세스 기반 포트 후보 자동 감지

#### 목표 및 범위
- 사용자가 개발 서버 포트를 직접 입력하지 않고도 기존 미리보기 흐름으로 열 수 있게 한다.
- **전역 포트 스캐너와 백그라운드 폴링을 두지 않는다.** Corral이 소유한 프로세스의 출력 스트림에서 후보를 추출하고, 기존 소켓 소유권 검증을 통과한 경우에만 미리보기 lease를 연다.
- **단계 구분 (같은 슬라이스 내 명시적 분리)**:
  - **W4A-1**: `commandRuntime`(에이전트 명령)과 `taskRuntime`(작업 탭 개발 task) — 기존 `attestCommandConnection`([files/service.ts:5980](../../apps/server/src/files/service.ts))과 `attestProcessConnection`([connection-owner.ts](../../apps/server/src/processes/connection-owner.ts)) 사용.
  - **W4A-2**: **Linux PTY 터미널** — PTY 생성이 Linux 전용([pty.ts:182](../../apps/server/src/processes/pty.ts))이며 대화형 작업은 별도 process group을 가질 수 있으므로, 셸의 boot ID · PID · start ticks · **SID**를 소켓 소유 프로세스에 바인딩하고 검사 전후 신원을 재확인한다([pty-session.ts:65](../../apps/server/src/processes/pty-session.ts)). Windows/macOS PTY 자동 감지는 플랫폼 자격 검증 전까지 비활성으로 둔다.

#### 아키텍처 및 계약
1. **전송 범위 제한**: 현재 미리보기 프록시([preview/proxy.ts:19](../../apps/server/src/preview/proxy.ts))는 IPv4 루프백 HTTP(`1024–65535`)만 지원하므로, 후보도 **IPv4 루프백 HTTP 및 `1024–65535` 포트**만 허용한다(`0.0.0.0`·`localhost`·`127.0.0.1`만 인정, HTTPS 및 IPv6 전용 주소는 프록시 지원 전까지 제외).
2. **스트리밍 파서**: 청크 경계 이월(chunk carry), ANSI CSI/OSC 이스케이프 제거(예: Vite 색상 출력), 엄격한 authority 검증을 수행하는 **선형 시간(ReDoS 불가) bounded 파서**를 사용한다. 저장하는 정보는 숫자 `port`, 호스트 소유자 식별자(`ownerKind`, `ownerId`, `ownerLabel`), `copyGeneration`, `observedAt`뿐이며 명령줄 원문은 저장·노출하지 않는다.
3. **수명·복구·재검증**:
   - 세션당 최대 8개 후보, `(ownerId, port)` 기준 중복 제거. 프로세스 종료·정리·워크트리 세대 변경·서버 재시작 시 즉시 무효화한다.
   - 기존 작업공간 SSE 이벤트로 무효화·갱신을 알리고, 재접속/새로 고침 시 목록 복구 API로 현재 살아 있는 후보를 읽는다.
   - 후보 클릭 시 기존 `startService` 경로로 lease를 열고, **모든 HTTP 및 WebSocket 연결 시점마다** `attestProcessConnection` / `attestTerminalConnection`으로 소유권을 계속 검증한다. 소유권 미확인 시 `CAPABILITY_DENIED`로 거절한다.

#### UI / UX ([DESIGN.md](../../DESIGN.md), [workbench.md](../specs/workbench.md), [session-panel.md](../specs/features/session-panel.md))
- **기본 자리**: **작업 탭 › 미리보기**([workbench.md:332](../specs/workbench.md))의 기존 포트 입력칸 아래에 선택 가능한 후보 제안 줄로 표시한다(누르면 포트와 소유자가 채워져 바로 미리보기 시작).
- **보조 자리**:
  - 데스크톱 세션 패널 **`+` 목록**에 `실행 중 미리보기`와 **별도 구분 구역**으로 표시한다(`현황` 위젯에는 표시하지 않는다). 이미 같은 `(ownerId, port)`의 활성 lease가 있으면 후보 줄을 숨긴다.
  - W4A-2(Linux PTY) 완료 시 해당 **터미널 탭의 `⋯` 메뉴**에 `미리보기 열기 (:<port>)` 항목을 추가한다.
- **행 표기**: `localhost:<port>`와 소유자 이름(`package.json` 스크립트 이름, `터미널 n`, `실행 #N`)만 표시한다. 명령줄 원문과 `감지됨` 수식어는 쓰지 않는다.
- **웹 모드**: 열 수 없는 항목은 `+` 목록에 두지 않는다([session-panel.md:55](../specs/features/session-panel.md)).
- **금지**: 토스트, 배너, 터미널 탭 마크, 컴포저 활동 바 칩, 자동 브라우저/패널 열기.

#### 대표 반례 테스트 (구현 전 실패 확인)
- ANSI 색상 코드로 감싼 Vite 출력(`\x1b[36mhttp://localhost:5173/\x1b[0m`)과 청크 경계에서 잘린 URL에서 포트 `5173`이 정확히 추출된다.
- 외부 IP(`http://192.168.1.10:3000`), `https://localhost:5173`, `1024` 미만 포트, `javascript:` 문자열은 후보가 되지 않는다.
- 소유 프로세스가 `localhost:5173`을 출력했지만 실제 리스너가 다른 프로세스이면 열기 및 WebSocket 업그레이드 시 소켓 소유권 검증 실패(`CAPABILITY_DENIED`)로 거절된다.
- 프로세스 종료 또는 워크트리 세대 변경 직후 후보가 제거되며, 늦게 도착한 열기 요청은 거절된다.
- 후보가 추가되어도 패널 상태·선택 탭·포커스는 변하지 않는다.

---

### W4B. GitHub `#N` 통합 고정 (이슈 + 풀 리퀘스트)

#### 목표 및 범위
- 별도 이슈 브라우저를 두지 않고, 기존 [transparent-context.md](../specs/features/transparent-context.md)의 `#N` 고정 참조로 **이슈와 풀 리퀘스트를 한 번에** 고정한다.

#### 아키텍처 및 계약
1. **단일 `#N` 해석으로 오선택 제거**:
   - 입력창에서 `#` 뒤에 숫자를 입력하면 기존처럼 **`#N` 한 줄**만 표시한다(입력 중 GitHub 호출 금지).
   - 선택 시 서버 `POST /sessions/:id/context-pin`에 `{ kind: 'github_number', number }`를 보낸다(기존 `{ kind: 'pull_request', number }` 하위 호환 유지, 명시적 `{ kind: 'issue', number }`도 지원).
   - **PR/이슈 판별**: 설치된 `gh`에서 `gh issue view --json isPullRequest`는 지원되지 않으므로, `gh api graphql`의 `repository.issueOrPullRequest(number)`(`__typename`)로 1회 요청에서 이슈/PR 판별과 메타데이터·최근 10개 댓글(`comments(last: 10)`)을 함께 조회한다.
     - `__typename === 'PullRequest'`이면 기존 PR 핀(`pull_request` provenance) 경로로 고정한다.
     - `__typename === 'Issue'`이면 `issue` provenance로 고정한다.
   - 명시적 `kind: 'issue'`로 PR 번호를 요청하거나 `kind: 'pull_request'`로 이슈 번호를 요청한 경우에는 `CAPABILITY_DENIED` + 명확한 사유로 거절한다.
2. **계약 확장**(`packages/contracts/src/attachments.ts`, `apps/server/src/context-pins.ts` exhaustive dispatch):
   - `TextAttachmentProvenance`에 `issue: { repository, number, state, updatedAt, observedAt, truncated }` 추가.
   - 오류 코드 구분: 존재하지 않는 번호는 `TARGET_NOT_FOUND`; 비-GitHub 저장소·`gh` 미설치·로그아웃·레이트 리밋·시간 초과·상위 읽기 실패는 `CAPABILITY_DENIED`(typed reason)로 반환하며, **레이트 리밋이나 시간 초과를 "존재하지 않음"으로 오인하지 않는다.**
   - 첨부 이름(제목 포함), 라벨, 본문, 댓글 등 **모든 사용자 제어 필드를 `redact.ts`로 가린 뒤** 최종 UTF-8 텍스트를 24 KiB 코드 포인트 경계에서 자르고 `truncated: true`와 `sha256`을 계산한다.
3. **실린 첨부 증명**: 기존 `model.attachments_sent` SHA-256 매칭과 `ContextInspector` 3상태(`실림 · 시각`, `제안함 · 찾지 못함`, `제안함 · 기록 없음`)를 그대로 사용한다.

#### UI / UX
- `#42` 선택 후 고정된 첨부 줄은 이슈 아이콘(PR 아이콘과 구분) + 가린 제목 + 둘째 줄 **`<상태> · 관측 시각`**(+ `잘림`)을 표시한다.
- 실패 시 기존 [transparent-context.md:19](../specs/features/transparent-context.md)와 같이 입력창 알림 한 줄로 이유를 말하고 해당 자리의 `#N`만 제거한다.

#### 대표 반례 테스트
- `#42` 입력 중 `gh`가 호출되지 않는다.
- `#42`가 이슈이면 `issue` provenance, PR이면 `pull_request` provenance로 정확히 고정된다(`gh issue view --json isPullRequest`를 호출하지 않는다).
- `gh` 레이트 리밋 또는 30초 시간 초과 시 `TARGET_NOT_FOUND`가 아니라 `CAPABILITY_DENIED`로 실패한다.
- 이슈 제목·본문·댓글의 토큰과 로컬 경로가 가려진 뒤 24 KiB 경계에서 잘리고 `sha256`이 계산된다.

---

### W4C. 같은 저장소 외부 PR 검토 세션 (Visual Proof Brief 확장)

#### 목표 및 범위
- **Wave 4의 Corral 고유 글래스박스 핵심 가치.** 팀원이 같은 저장소에 올린 PR을 Corral 검토 세션으로 열어, 기존 **Proof Brief · 시각적 리뷰 가이드 · 비교 검색**으로 검토한다.
- 비목표 유지: 포크 PR, GitHub 리뷰 댓글 작성·승인 제출·머지, 원격 PR base 변경, 검토 세션에서의 push·PR 열기·원본 폴더 반영.

#### 아키텍처 및 계약
1. **세션 출처 및 식별**:
   - `WorkSession.reviewPrOrigin`: `{ repository, number, headRefName, headSha, baseRefName, baseSha, mergeBase, observedAt } | null`.
   - **세션 이름**: 생성 시 `PR #N · <가린 제목>`([transparent-context.md:68](../specs/features/transparent-context.md) 가리기 규칙 적용)으로 이름을 확정한다. 이름이 있으므로 "빈 대화"로 취급되지 않으며 **새 대화**가 이 세션을 재사용하지 않는다([workbench.md:9](../specs/workbench.md)).
   - 생성 API: `POST /api/v1/projects/:projectId/pr-review-sessions`, 본문 `{ commandId, number }`.
   - 멱등성·유일성: `(projectId, commandId, requestHash)`로 예약하고, 같은 `(projectId, repository, number)`의 활성(미보관) 검토 세션이 이미 있으면 새로 만들지 않고 기존 세션을 `{ session, created: false }`로 반환한다. Git 생성과 DB 게시 사이 크래시 시 원래 예약 ID로 조정·복구한다.
2. **양쪽 커밋 고정 · 검증 · Detached 체크아웃**:
   - `gh pr view N --repo <r>`로 canonical `baseRepository`, `headRepository`, `baseRefName`, `baseRefOid`, `headRefName`, `headRefOid`, `title`, `state`를 읽는다. `headRepository`가 `<r>`과 다르면(포크 PR) `CAPABILITY_DENIED`로 거절한다.
   - 원본 저장소에서 **operation-private refs**로 `refs/pull/<N>/head`와 `baseRefName`을 fetch한다(shallow 저장소는 제한 깊이 deepening 시도, 유일한 `mergeBase`를 구할 수 없으면 명시적 `Comparison unavailable` 오류로 거절).
   - fetch한 두 커밋 OID가 GitHub 관측 `headRefOid`/`baseRefOid`와 일치하는지 확인한 뒤에만 세션을 게시한다.
   - **체크아웃 모델 확정**: 검토 워크트리는 **`headSha`의 detached HEAD**로 생성한다([workbench.md](../specs/workbench.md)의 "Worktree는 만들 때 자기 브랜치를 갖는다" 규칙에 `reviewPrOrigin` 예외 명시). 체크아웃 구체화 중 저장소 checkout filter(`smudge`/external filter)는 비활성화한다.
   - **비교 트리 분리 고정**: `session_worktrees`에서 `checkout_commit = headSha`와 `comparison_base_commit = mergeBase`를 분리해 저장하고, `base_tree = <mergeBase의 tree>`, `pinned_head_tree = <headSha의 tree>`를 함께 고정한다. Proof Brief는 PR 비교에 이 고정 쌍을 사용하며, 작업 트리가 `pinned_head_tree`와 달라지면(수동 준비 명령이나 로컬 편집) `낡음`으로 표시한다.
   - **서버 쓰기 가드**: `reviewPrOrigin !== null`인 세션에서는 Git push, PR 열기, **원본 폴더 반영**([DecisionPanel.tsx:236](../../apps/studio/src/pages/changes/DecisionPanel.tsx))을 서버가 `CAPABILITY_DENIED`로 거절한다.
3. **준비 명령 수동 게이트 & 고정 트리 `.corral/` 신뢰 검토**:
   - 일반 생성 경로([app.ts:3148](../../apps/server/src/app.ts))의 `setupNewCopy` 자동 호출을 `reviewPrOrigin` 세션에서는 건너뛴다(실행 이력 없음 = 미실행 상태; 새 상태 단어 추가 없음).
   - 기존 `SharedConfigReview`([app.ts:1275](../../apps/server/src/app.ts))는 원본 폴더만 읽으므로, 검토 세션에서는 **고정된 `pinned_head_tree`의 `.corral/` 설정과 digest를 별도 검사·신뢰 승인**하기 전까지 준비 명령·로컬 검사·시각 캡처를 실행하지 않는다.
4. **PR 감시 완전 차단 & 수동 최신 커밋 가져오기**:
   - `reviewPrOrigin !== null`인 세션은 **PR 감시를 시작하지 않는다**: 2분 주기 폴링, 재시작 복구 폴링, 깨우기 큐 등록, `pull_request` 확인 필요 항목 생성을 모두 호스트에서 차단한다([watch.ts:503](../../apps/server/src/pull-requests/watch.ts)).
   - 번호 기반 **관측 전용 PR 읽기**는 변경 탭이 화면에 나타날 때와 `새로 고침`을 눌렀을 때만 실행한다.
   - 원격 PR의 `headSha` 또는 `baseRefName`/`baseSha`가 달라지면 `낡음`(`<고정 head> → <GitHub head>`)을 표시한다.
   - **`최신 PR 커밋 가져오기`**: 사람 operation receipt로 실행한다. 커밋하지 않은 변경이 있으면 거절하고, 새 `copyGeneration`과 새 비교 트리 쌍으로 갱신한다. 이전 비교의 리뷰 가이드와 판정은 덮어쓰지 않고 `낡음`으로 남는다.

#### UI / UX ([DESIGN.md](../../DESIGN.md), [pull-requests.md](../specs/features/pull-requests.md), [proof-brief.md](../specs/features/proof-brief.md))
- **진입 경로 (W4C)**: **명령 팔레트 전용**. 팔레트에 `#N`을 입력하면 `PR #N 검토 열기` 행이 나타나며(입력 중 GitHub 호출 없음), 실행 시 검토 세션의 **변경 탭 › 브리프**로 이동한다. (`#N` 첨부 칩 액션은 두지 않으며, 목록 진입은 W5A가 맡는다.)
- **PR 줄**: [pull-requests.md](../specs/features/pull-requests.md) "자리"에 `reviewPrOrigin` 예외를 추가해 detached 상태에서도 번호·상태·검사·리뷰 결정·`관측 · <sha>`(툴팁에 읽은 시각)·**GitHub에서 보기**만 표시한다. `올리기`, `PR 열기`, `깨우기 기록`, `+N 커밋`, 컴포저 작업 칩은 두지 않는다.
- **준비 명령**: PR 줄에 두지 않고 기존 **변경 창 워크트리 머리**와 **환경 탭**([paddock-setup.md:36-41](../specs/features/paddock-setup.md))에 **`준비 명령 실행`** 버튼을 둔다.
- **판단 막대**: 기존 판단 범위 자리에 한 문장 `이 판단은 Corral에만 기록됩니다. GitHub에는 리뷰를 남기지 않습니다.`를 표시한다. `criteria_matrix`는 일반 규칙을 따르며 Run이 없을 때만 비워 둔다.

#### 대표 반례 테스트
- 포크 PR 번호 요청 시 `CAPABILITY_DENIED`로 거절되고 워크트리가 생성되지 않는다.
- 변경 파일 3개인 PR로 검토 세션을 열면 `base_tree === mergeBaseTree`이며 Proof Brief가 "아직 판단할 변경이 없습니다"를 표시하지 않는다.
- 프로젝트에 `paddock-setup`이 있어도 검토 세션 생성 시 자동 실행되지 않으며, PR head의 `.corral/` 변경이 신뢰 승인 전이면 준비·검사·캡처가 차단된다.
- 검토 세션을 열고 새로 고침해도 2분 감시 폴링, 깨우기 요청, `pull_request` 확인 필요 항목이 생성되지 않는다.
- 검토 세션 생성 직후 **새 대화**를 눌러도 해당 검토 세션이 재사용되지 않는다.
- 원격 PR head 또는 base가 변경되면 `낡음`이 표시되고, 로컬에 미커밋 변경이 있는 상태에서 `최신 PR 커밋 가져오기`는 거절된다.
- 검토 세션에서 push·PR 열기·원본 폴더 반영 API 호출은 모두 `CAPABILITY_DENIED`로 거절된다.

---

### W4D. 비공개 시크릿 요청 카드 (단일 승인 명령 환경 변수 한정)

#### 목표 및 범위
- 에이전트가 실행 중 단발성 비밀값(API 키, 임시 토큰, 키 쌍 등)을 필요로 할 때 채팅창에 평문으로 붙여넣지 않고 격리된 카드로 전달한다.
- **범위 확정**: 하나의 `run_command` 도구 호출에 선언된 **1~4개 환경 변수 슬롯**에 한해, 해당 단일 명령의 승인 겸 일회성 전달 카드로 동작한다(AWS 키 쌍 등 2개 값 조합 수용; 1Password `op://` 및 영구 비밀 보관함은 비목표).

#### 아키텍처 및 계약
1. **신규 명세 및 개정**: `docs/specs/features/secret-requests.md` 신설 + `DESIGN.md:158-159`, `docs/specs/features/inbox.md:36`, `docs/specs/features/composer-flow.md` 개정.
2. **계획된 단일 명령에 직접 결합 (호스트 바인딩)**:
   - 실제 명령 실행 경로(`run_command` → `planCommand` → 권한 결정 → `requestToolApproval` → Coordinator 경계 → `runCommand` → spawn 직전 replan, [coordinator.ts:12586](../../packages/core/src/coordinator.ts), [files/service.ts:5674](../../apps/server/src/files/service.ts))에 비밀 환경 변수 요구를 통합한다.
   - `run_command` 호출이 `requiredSecretEnvVars: string[]`(1~4개)를 선언하면, 호스트는 프로젝트 설정에 선언된 허용 환경 변수 슬롯(선언이 없으면 POSIX 식별자 `^[A-Z_][A-Z0-9_]*$` 중 `PATH`/`LD_PRELOAD`/`DYLD_*`/`NODE_OPTIONS`/`HOME`/`SHELL` 차단 목록 제외)을 검증한 뒤 **이 단일 명령의 승인 카드 자체를 비밀 값 요청 카드로 발급**한다(두 번째 `ApprovalPanel` 카드를 띄우지 않는다).
   - **일회성 강제**: 권한 모드가 `auto`이거나 Run 전체 명령 승인이 있더라도 비밀 값이 필요한 명령은 **항상 일회성 사람 결정을 요구**하며 "이 실행에서 항상 허용" 옵션을 제공하지 않는다.
   - **엄격한 바인딩**: 요청은 `(host, workspaceRef, copyGeneration, runId, executionId, attemptNo, effectId, operationId, planFingerprint, envSlots, revision)`에 고정한다. 카드에는 호스트가 해석한 실제 명령, 셸, 작업 경로(상대 경로/가린 경로)를 그대로 표시한다.
3. **저장 경로 완전 우회 & 메모리 일회성 보관**:
   - 전용 호스트 엔드포인트: `POST /api/v1/runs/:runId/secret-responses` (기존 인증·origin/CSRF 경계, 본문 `{ commandId, requestId, expectedRevision, decision: 'provide' | 'decline', values?: Record<string, string> }`).
   - 값은 **호스트 프로세스 메모리의 일회성 맵**에만 `(runId, executionId, attemptNo, requestId)`로 보관하고, **절대 디스크(`credentials.json`, SQLite `run_events`, `UserAnswerRecords`, `UserAnswerFile`, 진단 로그, 공개 export)와 `localStorage`/`unsentAnswers`에 쓰지 않는다.**
   - `CommandRuntime`([processes/runtime.ts:103](../../apps/server/src/processes/runtime.ts))의 직렬화 deduplication 키 및 보존 입력 객체에서 비밀 값을 완전히 분리해, spawn 직전 검증 후 단 1회만 `env`에 주입하고 즉시 메모리 참조를 삭제한다.
   - Coordinator 이벤트와 receipt에는 `{ requestId, envSlots, outcome: 'provided' | 'declined', injected: boolean }`만 기록해 **접수(`accepted`)와 주입(`injected`)을 구분**한다(값·길이·해시 모두 제외).
   - 중복 `commandId` 제출은 원래 receipt를 반환하고, 취소·만료·타깃 변경·시도 교체·서버 재시작 시 미사용 값을 즉시 폐기·만료 처리한다.
4. **출력 유출 차단 (`CheckOutput` 원시 해시·길이 우회 해결)**:
   - 기존 `CheckOutput`([files/check-output.ts:28](../../apps/server/src/files/check-output.ts))은 마스킹 전에 원시 바이트 수와 SHA-256을 계산하므로, 비밀 값만 출력하는 명령이 길이·해시 오라클이 될 수 있다.
   - 따라서 v1에서는 **비밀 값이 주입된 명령에 대해 stdout/stderr 보존·실시간 출력 스트리밍·원시 digest·바이트 수·포트 후보 감지·출력 파생 아티팩트를 모두 억제**하고, 종료 코드와 정리 확인(`cleanupConfirmed`)만 기록한다.
   - 입력 값은 단일 줄(개행 불가)로 제한한다.

#### UI / UX ([DESIGN.md](../../DESIGN.md), [inbox.md](../specs/features/inbox.md))
- **컴포넌트**: `UserQuestionPrompt`(내부 함수)나 킷의 `PermissionRequest`를 쓰지 않고, 공용 **`RequestCard` 틀(`RequestCardHead` / `RequestCardFoot`)** 위에 새 전용 카드를 구성해 컴포저 위 **지금 필요한 것** 트레이와 `/inbox`의 `decision` 묶음 상세에 배치한다. 입력 값은 컴포넌트 로컬 state에만 두고 제출·닫기·언마운트 시 즉시 비우며 `unsentAnswers`에서 제외한다.
- **화면 문구 및 구성**:
  - 머리: `<역할> · 비밀 값 요청` (머리에 역할이 있으므로 `Agent summary` 라벨을 중복하지 않는다).
  - 사유: 모델이 쓴 사유를 일반 텍스트로 표시.
  - 호스트 블록(고정폭): `<ENV_VAR>` → `<실제 해석된 명령 · 셸>`.
  - 사전 고지: `이 명령에 한 번만 전달합니다. 대화 기록에 남기지 않고 명령이 끝나면 지웁니다. 명령은 이 값을 읽을 수 있습니다.`
  - 입력란: 슬롯별 라벨(`값` 또는 `<ENV_VAR>`), `Input(type="password", autoComplete="off", spellCheck={false})` + 표시/숨김 버튼(`aria-pressed`).
  - 버튼: **`전달`**(`primary`, 필수 슬롯이 비어 있으면 비활성) · **`거절`**(`secondary`, 거절 시 명령 미실행). **`Enter` 제출 및 `Escape` 거절 금지.**
- **응답 후 표시**: 성공 receipt 후 접힌 줄은 길이·점 개수 없이 **`값을 전달했습니다`** / **`요청을 거절했습니다`**만 표시한다. `/inbox` 목록 행은 기존 규칙대로 **`실행 #N`**만 유지한다.

#### 대표 반례 테스트
- 비밀 값 전달 후 SQLite `run_events`, `UserAnswerRecords`, `credentials.json`, `CommandRuntime` 보존 입력, 대화 검색 색인, 공개 export, `unsentAnswers`/컴포저 초안, 헤드리스 `UserAnswerFile` 어느 곳에서도 원문이 발견되지 않는다.
- 비밀 값만 `echo $SECRET_VAR`로 출력하는 명령을 실행해도 명령 보고서·실시간 출력 엔드포인트·아티팩트에 원문, 바이트 수, 원시 해시가 전혀 남지 않는다(종료·정리 상태만 기록).
- `auto` 권한 모드나 Run 전체 명령 허용이 켜져 있어도 비밀 환경 변수 명령은 자동 실행되지 않고 일회성 사람 결정을 요구한다.
- 모델이 `reason`에 다른 명령을 적어 피싱을 시도해도 카드의 호스트 블록은 실제 `planFingerprint`에 바인딩된 명령과 환경 변수 슬롯만 표시한다.
- 명령 계획 변경·시도 교체·Run 취소·서버 재시작 후 제출은 `REVISION_CONFLICT`로 거절되고 메모리 값은 즉시 폐기된다.
- 입력란에서 `Enter`/`Escape`를 눌러도 제출·거절 명령이 전송되지 않는다.

---

## 3. Stage 2 (Wave 5 — 확장) 상세 설계

### W5A. 프로젝트 `풀 리퀘스트` 탭 (5번째 탭)

#### 목표 및 범위
- W4C의 외부 PR 검토 세션을 프로젝트 전체 PR 목록에서 탐색·진입할 수 있게 한다.
- 프로젝트의 원본 `origin`이 `github.com` 저장소일 때만 노출한다.

#### 아키텍처 및 계약
1. **조회 API**: `GET /api/v1/projects/:projectId/pull-requests?filter=all|review_requested|mine`:
   - **필터 선적용 + 절단 판정**: `gh pr list --repo <r> --state open --limit 51`에 필터별 인자(`review_requested`는 `--search "review-requested:@me"`, `mine`은 `--author @me`)를 **제한(limit) 전에 적용**하고, 51번째 행 존재 여부로 `truncated: true`를 정확히 판정해 최대 50건을 반환한다.
   - 최소 필드 집합(`number,title,url,isDraft,author,headRefName,headRefOid,baseRefName,headRepositoryOwner,headRepository,statusCheckRollup,reviewDecision,updatedAt`)만 요청한다.
   - **동시 요청 병합 & 감시 부작용 차단**: `(repository, filter, account)` 키로 동시 조회를 병합하고, 레이트 리밋 실패 시 마지막 관측 결과를 유지하며 오류를 알린다. 행별 `gh` 호출 및 세션 PR 감시 등록은 절대 실행하지 않는다.
2. **세션 매칭 규칙 (`linkedSession`)**:
   - 현재 프로젝트의 미보관·유효 `copyGeneration` 세션 중 canonical repository와 PR 번호(또는 head 브랜치)가 일치하는 세션을 찾는다.
   - **우선순위 확정**: 명시적 검토 세션(`reviewPrOrigin` 일치)이 최우선, 그다음 해당 PR의 head 브랜치를 가진 작성 세션(보관되었거나 사본이 교체된 세션 제외).

#### UI / UX ([DESIGN.md](../../DESIGN.md), [workbench.md](../specs/workbench.md))
- 프로젝트 작업공간 툴바 탭(`Tabs` `tabStripList`): `세션 · 실행 · 환경 · 지침·메모리` 뒤에 5번째 **`풀 리퀘스트`** 탭 추가(비-GitHub 프로젝트에서는 숨기며, 저장된 선택 탭이 `풀 리퀘스트`였는데 origin이 비-GitHub로 바뀌면 `세션`으로 복귀).
- **사이드바 주 메뉴·`/inbox` 항목 추가 없음.**
- 툴바: **`Select variant="chip"`**(`열린 PR 전체 · 내 리뷰 요청 · 내 PR`, Tabs 아래 Tabs 금지 [DESIGN.md:179](../../DESIGN.md)), `새로 고침` 버튼, **`관측 · <시각>` 1회 표시**(절단 시 기존 `일부만 읽음` 표식).
- 행 구성: `#N`, 제목, 작성자, 검사 `Badge`, 리뷰 `Badge`, 우측 **행동 1개만**(행별 `Observed · <sha>` 반복 금지):
  - 같은 저장소 PR: `linkedSession`이 있으면 그 세션 이름 버튼, 없으면 **`검토 열기`** 버튼(W4C 호출).
  - 포크 PR: 외곽선 `Badge` **`포크`**(툴팁·접근 설명: `포크에서 연 PR은 여기서 검토 세션을 열 수 없습니다.`), 행동은 **`GitHub에서 보기`** 링크.
- 빈 상태는 제목 한 줄만 표시한다. `gh` 미설치 문구는 목록 맥락에 맞게 `GitHub CLI(gh)를 설치하면 여기서 풀 리퀘스트 목록을 볼 수 있습니다`로 표시한다.

#### 대표 반례 테스트
- 비-GitHub 프로젝트에서는 탭이 보이지 않고 API가 `CAPABILITY_DENIED`를 반환하며, 저장된 탭 상태가 자동으로 `세션`으로 돌아간다.
- 51개 이상 열린 PR이 있을 때 `--author @me` 필터가 `--limit`보다 먼저 적용되고, 51번째 행이 있으면 `truncated: true`(`일부만 읽음`)가 반환된다.
- 같은 PR에 작성 세션과 검토 세션이 공존할 때 검토 세션이 결정적으로 우선 매칭된다.
- 탭을 열거나 새로 고침해도 PR 감시 폴링이나 확인 필요 항목이 생성되지 않는다.

---

### W5B. Lease 가드 푸시 (`--force-with-lease`)

#### 목표 및 범위
- 스택 PR 작업에서 부모 브랜치 변경 후 로컬 리베이스([workbench.md:326](../specs/workbench.md))를 마쳤을 때, 팀원의 원격 커밋을 덮어쓰지 않는 범위에서 원격 PR 브랜치를 갱신한다.
- 블라인드 `--force`는 계속 금지한다.

#### 아키텍처 및 계약
1. **기존 Git 명령 경로 확장**: 새 `/git/push` 엔드포인트를 만들지 않고, 기존 `/worktree/git/operations`([app.ts:3389](../../apps/server/src/app.ts))의 `GitWriteCommand` `push` 변형에 선택 필드 `lease: { expectedRemoteOid, submittedHead }`를 추가한다.
2. **리베이스 소유 기록**:
   - Corral Git 보기가 리베이스(시작 또는 마지막 `continue`)를 완료하면 해당 워크트리 메타데이터에 `lastCorralRebase: { operationId, copyGeneration, branch, beforeHead, afterHead, ontoCommit, canonicalPushDestination, incorporatedRemoteOid, completedAt }`를 기록한다.
   - `incorporatedRemoteOid`는 리베이스 직전 로컬 `refs/remotes/origin/<branch>`가 가리키던 OID 중 `beforeHead`의 조상임이 확인된 값이다.
3. **실행 시점 불변 검증 (터미널 우회·팀원 커밋 덮어쓰기 방지)**:
   - 모든 쓰기 전 실제 브랜치, 현재 HEAD, sequencer 상태, authoritative 기본 브랜치, 유효 push URL(별도/다중 push URL 포함)을 다시 읽는다.
   - 다음 조건을 모두 만족해야 허용하며 하나라도 어기면 `CAPABILITY_DENIED` 또는 `REVISION_CONFLICT`:
     1. 신뢰한 프로젝트의 일반 워크트리(`reviewPrOrigin === null`, 기본 브랜치 아님), 진행 중 sequencer·불확실 writer 없음.
     2. `lastCorralRebase`가 같은 `copyGeneration`·`branch`에 존재하고, **`afterHead`가 `submittedHead`의 조상이며 `beforeHead`는 `submittedHead`의 조상이 아님**(리베이스 이후 추가 로컬 커밋은 허용하되 터미널 reset/재리베이스로 역사가 끊기면 차단).
     3. **`expectedRemoteOid`가 `lastCorralRebase.beforeHead`와 같거나 그 조상임** — 리베이스 이후 팀원이 원격에 새 커밋을 올렸고 나중에 `fetch`로 관측했더라도, 그 새 원격 OID는 `beforeHead`의 조상이 아니므로 **`CAPABILITY_DENIED`(`원격에 이 워크트리에 없는 커밋이 있습니다. 먼저 가져오세요.`)로 반드시 거절**한다.
     4. 지원되는 단일 `origin` push URL이며 태그·mirror·암묵적 태그 푸시가 아님. 기존 hook 동의 정책 유지.
4. **명령 실행 및 응답 유실 조정**:
   - 실행 명령: `git push --force-with-lease=refs/heads/<branch>:<expectedRemoteOid> origin <submittedHead>:refs/heads/<branch>`.
   - 응답 유실 시 기존 코드([files/service.ts:4069](../../apps/server/src/files/service.ts))처럼 당시 로컬 HEAD가 아니라 **`submittedHead`와 원격 ref의 정확한 OID를 대조**해 판정한다. 귀속이 불가능하면 `uncertain`으로 기록하고 절대 자동 재시도하지 않는다.

#### UI / UX ([DESIGN.md](../../DESIGN.md), [workbench.md](../specs/workbench.md), [pull-requests.md](../specs/features/pull-requests.md))
- **Git 보기("브랜치·원격")**: 조건 충족 시 **`다시 쓴 이력 올리기`**(`Push rewritten history`, `tone="warning"`) 버튼 노출(세션 횡단 마법사 없음).
- **PR 줄 연결**: 열린 PR이 있고 리베이스로 이력이 갈라져 `낡음`일 때도 기존 **`Git 보기에서 맞추기`** 동작을 노출해 막다른 길을 없앤다.
- **확인 대화상자 (`Dialog`)**:
  - 제목: `원격 브랜치의 이력을 바꾸시겠습니까?`
  - 본문(고정폭): `origin/<branch> <expected> → <HEAD>` + `원격의 커밋 N개가 리베이스한 커밋으로 바뀝니다.` (검사나 Proof Brief 갱신을 거짓으로 약속하지 않는다.)
  - 버튼: **`그대로 두기`**(초기 포커스) · **`이력 바꿔 올리기`**.

#### 대표 반례 테스트
- Corral 리베이스 후 팀원이 원격 브랜치에 커밋을 올리고 로컬에서 `fetch`를 실행해도, `expectedRemoteOid`가 `beforeHead`의 조상이 아니므로 `CAPABILITY_DENIED`로 거절된다.
- 기본 브랜치, `reviewPrOrigin` 검토 세션, Corral 리베이스 기록이 없는 갈라진 브랜치에서는 거절된다.
- 확인 대화상자를 연 사이 원격이 바뀌면 `--force-with-lease`가 원격을 덮어쓰지 않고 거절한다.
- 응답 유실 후 로컬에 새 커밋을 더해도 조정 로직이 `submittedHead`를 기준으로 정확히 판정한다.

---

### W5C. 첨부·고정 참조 포함 프롬프트 보관함

#### 목표 및 범위
- [transparent-context.md](../specs/features/transparent-context.md)의 프롬프트 보관함이 텍스트뿐 아니라 첨부 파일·정규화 이미지·고정 참조(`@thread`, `#N`)와 `pinTokens` 매핑까지 일괄 보관·복원하게 한다.

#### 아키텍처 및 계약
1. **저장소 이관 (IndexedDB `v2`)**:
   - Studio의 host/origin과 Electron 파티션에 스코프된 IndexedDB(`corral-prompt-stash-v2`, 키 `(sessionId, id)`)를 사용한다.
   - 개발 단계 무마이그레이션 원칙에 따라 첫 `v2` 초기화 시 구 `corral:prompt-stash:v1:*` `localStorage` 키는 삭제한다.
   - 세션 삭제 시 해당 세션의 IndexedDB 레코드를 제거하며, 다른 창/클라이언트에서 삭제된 세션은 다음 권위 있는 세션 목록 동기화 시 고아 레코드를 정리한다.
2. **레코드 구조 및 컴포저 일치 한도**:
   - 항목: `{ id, text, textAttachments: TextAttachment[], pinTokens: Record<string, string>, images: { name, sha256, mime: 'image/png', blob: Blob, expiresAt }[], createdAt }`.
   - **컴포저 실제 한도와 일치**([packages/contracts/src/attachments.ts:184](../../packages/contracts/src/attachments.ts)): 항목당 제한은 컴포저가 허용하는 범위 그대로(텍스트 첨부 5개 × 64 KiB, 이미지 3개 × 1 MiB)를 따르고 불필요한 256 KiB / 8 MiB 중간 상한을 두지 않는다. 세션당 최대 **20개**, 세션 전체 합계 최대 **32 MiB**를 IndexedDB 트랜잭션 안에서 원자적으로 검사한다.
   - 7일 만료는 보관함의 로컬 이미지 `Blob` 복사본에만 적용되며(서버 이미지 행 [apps/server/src/images.ts:82](../../apps/server/src/images.ts) 수명과 분리), 만료된 이미지는 복원 시 제외하고 정직하게 알린다.
3. **손실 없는 보관 · 복구 가능 꺼내기(Handoff)**:
   - **보관**: `지금 초안 보관`은 텍스트·첨부·이미지·`pinTokens`를 모두 보관하고 쓰기 커밋 후에만 컴포저를 비운다. **`/stash 글`은 기존 의미(명령 뒤 텍스트만 보관, 첨부 유지)**를 유지한다.
   - **복원**: 기존 `"입력창으로 가져오기"` 병합 로직([composer-flow.md:115](../specs/features/composer-flow.md))을 재사용해 텍스트·첨부·이미지·참조 칩·중복 키·컴포저 상한(텍스트 5개·이미지 3개)을 먼저 검증한다.
   - **비파괴적 핸드오프**: 기존 즉시 삭제([promptStash.ts:86](../../apps/studio/src/workbench/promptStash.ts))로 인한 초안 유실을 막기 위해, `(entryId, draftRevision)`으로 복원을 적용하고 컴포저 상태가 확정된 뒤에만 보관함 항목을 소비한다. 저장소 차단(프라이빗 모드)·용량 초과·세션 전환·동시 편집 충돌 시 보관함과 현재 초안 **어느 쪽도 손실 없이 보존**한다.
   - 복원된 `@thread` 첨부는 기존 freshness 검사를 수행해 원본 변경 시 `원본이 변경됨`을 표시한다.

#### UI / UX
- 액션 이름: `지금 글 보관` → **`지금 초안 보관`**, 빈 초안 알림: **`보관할 내용이 없습니다.`**.
- 텍스트 없는 첨부 전용 항목은 첫 번째 첨부 이름으로 줄 제목을 표기하고 **`첨부 N개`** `caption`을 덧붙인다(만료된 이미지가 있으면 `이미지 N개 만료`).

#### 대표 반례 테스트
- 텍스트 없이 이미지·`@thread` 첨부만 있는 초안을 보관·복원할 때 `pinTokens`와 `sha256`·고정 시점이 그대로 유지된다.
- 현재 컴포저에 텍스트 첨부 4개가 있을 때 첨부 2개가 든 보관함 항목을 꺼내면(합계 6 > 5) 컴포저와 보관함 모두 변경 없이 거절된다.
- IndexedDB 쓰기 차단 또는 꺼내기 중 세션 전환 시 보관함 항목과 현재 초안 어느 쪽도 유실되지 않는다.
- 7일 경과 이미지는 제외되고 텍스트·텍스트 첨부만 복원되며 만료 안내가 표시된다.

---

### W5D. Crew 분기별 워크트리 격리 (병렬 쓰기 안전화)

#### 목표 및 범위
- [team-graph.md:103](../specs/features/team-graph.md)의 "같은 Paddock에 쓰는 병렬 분기" 경고를 해소해, 하나의 Run 안에서 병렬 쓰기 분기들이 서로의 파일을 훼손하지 않고 실행되게 한다.
- **비목표 유지**: 리드 모델이 임의 독립 서브세션을 여는 것([sub-sessions.md:4](../specs/features/sub-sessions.md)), 사람 승인 없는 자동 합치기.

#### 아키텍처 및 계약
1. **격리 단위 확정 — Join 단위 분기 arm 격리**:
   - Agent 노드가 아니라 **Join 노드**에 `branchWorktrees?: 'shared' | 'isolated'`(기본 `'shared'`)를 둔다.
   - `branchWorktrees === 'isolated'`이면 해당 분기 포트에서 갈라져 이 Join으로 모이는 **모든 분기 arm 전체**가 각자의 격리 워크트리에서 실행된다(부분 격리 금지). 한 arm 안의 순차 노드(예: 작성자 A1 → 작성자 A2), 재시도, Loop, callable 자식은 모두 같은 arm 워크트리를 상속한다.
   - **v1 중첩 제한**: 격리된 arm 안에 또 다른 `isolated` Join을 두면 컴파일 오류로 거절한다(단일 깊이 격리 확정).
   - **컴파일러 쓰기 판정 확장**: 기존 `write_file`/`delete_file`/`move_file`뿐 아니라 **`run_command` 도구를 가진 역할도 쓰기 가능 분기로 집계**한다([compiler/index.ts:913](../../packages/core/src/compiler/index.ts)). 병렬 쓰기 경고는 `Join.branchWorktrees === 'isolated'`일 때만 해제한다. 격리 arm에서는 격리 실행기(confined executor)로 검증된 명령만 허용하고, cwd 외부 쓰기를 막을 수 없는 비제한 네이티브 명령은 접수 시 `CAPABILITY_DENIED`로 거절한다.
2. **Coordinator `WorkspaceRef` 전파 & Run 스코프 워크트리 수명**:
   - `runner.ts`([packages/core/src/runner.ts:389](../../packages/core/src/runner.ts))의 `joined()`와 실행 컨텍스트가 동적 분기 인스턴스(`splitActivationId`)와 `armIndex`를 보존하도록 확장한다.
   - Coordinator가 `(runId, splitActivationId, armIndex)`마다 내구성 있는 `WorkspaceRef`를 발급하고, 파일 읽기/쓰기, 명령 계획·실행, 검사, 미리보기, 체크포인트, 준비, 정리 전체가 `runId` 단일 조회([files/service.ts:5452](../../apps/server/src/files/service.ts), [workbench-migration.ts:7](../../packages/storage-sqlite/src/workbench-migration.ts)) 대신 **`(runId, workspaceRef)`**를 기준으로 동작하게 한다. Run은 계속 유일한 예산·Reins·취소 소유자다.
   - **분기 시작 스냅샷 & 준비 명령**: 분기 진입 시 세션 워크트리의 공통 스냅샷 트리(추적 변경 + Git 무시 대상 제외 미추적 파일 포함)를 고정하고 합성 커밋을 기록한다. 각 새 arm 워크트리는 해당 프로젝트의 신뢰된 `paddock-setup`을 **arm 생성 시 1회 실행**하며, arm 내부의 순차 단계·Loop 회차에서는 같은 arm 워크트리를 재사용한다.
   - **저널링·`any` Join·크래시 복구**: 파일시스템 생성 전 `run_branch_worktrees` 테이블에 저널을 먼저 기록한다. `any` Join은 승리한 `armIndex`를 명시 전달하고 패자 분기의 취소를 요청하며 패자 승인 회수·늦은 효과 차단·소유 프로세스 종료 확인이 끝난 뒤에만 패자 워크트리를 정리한다([coordinator.ts:6149, 7893](../../packages/core/src/coordinator.ts)). 종료 미확인 owner와 ref는 재시작 후에도 유지한다.
3. **결정적 사전 병합 검사 (`git merge-tree --write-tree`)**:
   - 각 arm의 쓰기·소유 프로세스가 모두 정지한 뒤 최종 트리를 봉인해 공통 분기 스냅샷에서 파생된 커밋을 숨김 ref(`refs/corral/run/<runId>/arm/<splitActivationId>/<armIndex>`)에 기록한다(Loop마다 일반 로컬 브랜치를 자동 생성하지 않는다).
   - Git 2.38+ `git merge-tree --write-tree` 지원 여부를 feature-probe하고, 외부 filter/merge driver를 끈 상태에서 arm들을 **고정 arm 순서**로 접는다(3개 이상 arm은 각 깨끗한 병합 뒤 두 부모를 가진 중간 커밋을 생성해 다음 arm과 병합).
   - Git 헬퍼([files/git.ts:67](../../apps/server/src/files/git.ts))가 exit `1`에서 stdout을 버리지 않고 제한된 구조화 충돌 목록을 반환하게 보완한다. exit `1`은 충돌, 그 외 비정상 종료나 symlink/submodule/경로 충돌은 수동 병합 필요(indeterminate)로 분류한다.
4. **Join 승인 게이트 & 공유 호스트 적용 계약 (`ApprovalPanel`)**:
   - **게이트 컴포넌트**: `DecisionInbox`나 `InteractionPanel`이 아니라, 기존 **`ApprovalPanel`**에 선택지가 있는 새 승인 종류(`route` 승인 패턴, [projection.ts:209-213](../../apps/studio/src/workbench/execution/projection.ts))로 구현한다. 승인은 `(splitActivationId, armTrees, mergedTreeHash, controlRevision)`에 고정한다.
   - **대기 범위**: 헌장 §3의 기존 `awaiting_user` 상태와 [technical-design.md:168](../specs/technical-design.md)·[team-graph.md:181](../specs/features/team-graph.md)를 따라 **해당 Join 단계만 대기**하고 독립된 다른 활성 분기는 계속 실행한다.
   - **공유 개발 호스트의 정직한 적용 계약**: 공유 개발 모드([workbench.md:337](../specs/workbench.md))에서는 파일시스템 적용 중 외부 편집기·터미널 쓰기를 OS 수준에서 원자적으로 잠글 수 없다. 따라서 "원자적 적용"이라고 주장하지 않고, Corral의 기존 체크포인트 복원([files/service.ts:2855](../../apps/server/src/files/service.ts))과 동일한 **사전 체크포인트 + `(copyGeneration, HEAD, index, workingTreeHash)` 검증 + `applied` / `partial` / `uncertain` 결과 기록**(사용자 이후 편집 위로 자동 재시도·자동 롤백 금지) 계약으로 적용한다.
   - **선택지 확정 (v1 — `특정 분기 채택` 제외, 경쟁 비교는 `compare.md#두-모델로-실행` 사용)**:
     1. 주 버튼 **`워크트리에 적용하고 계속`**: 현재 세션 워크트리와의 3-way 병합이 깨끗하고 활성 writer 충돌이 없을 때만 활성. 충돌 시 비활성화하고 `충돌하는 파일 N개: Git 보기에서 합치세요.`를 표시한다.
     2. 보조 버튼 **`적용하지 않고 계속`**: 세션 워크트리를 바꾸지 않고 숨김 `refs/corral/run/…`만 남긴 채 다음 단계로 진행한다.
     3. 이동 링크 **`Git 보기에서 합치기`**: 클릭 시에만 사람이 요청한 로컬 브랜치를 구체화하고 변경 탭 Git 보기를 열며 Join 승인은 열린 상태로 유지한다.

#### UI / UX ([DESIGN.md](../../DESIGN.md), [canvas.md](../specs/features/canvas.md), [execution-monitor.md](../specs/features/execution-monitor.md))
- **팀 편집기(`canvas.md`)**: Join 노드 설정 시트에 `Switch` **`분기마다 별도 워크트리`** 추가(Agent 노드 스위치 없음). 켜면 병렬 쓰기 경고가 사라진다.
- **실행 기록 관찰(`execution-monitor.md`)**: 분기 행은 각 분기의 **첫 단계 이름**으로 표시한다("부모"·"사본" 용어 미사용). Join 승인 카드는 대화의 **지금 필요한 것** 트레이와 `/inbox`의 `decision` 묶음에 기존 `ApprovalPanel` 틀로 표시한다.

#### 대표 반례 테스트 (릴리스 게이트)
- 한 arm에 순차 쓰기 역할 2개(A1 → A2)가 있을 때 A2가 A1의 변경을 그대로 읽고 이어서 수정하며, 형제 arm B의 변경과 격리된다.
- 중첩 `any` Join에서 패자 분기의 프로세스 종료가 미확인일 때 패자 워크트리와 lease가 조기 해제되지 않고 재시작 후에도 유지된다.
- Join 적용 도중 사람이 세션 워크트리 파일을 수정하면 `REVISION_CONFLICT` 또는 `partial`/`uncertain`으로 안전하게 보고하고 사람 편집을 덮어쓰지 않는다.
- 두 분기가 같은 줄을 수정하면 `merge-tree`가 충돌 파일 목록을 반환하고 `워크트리에 적용하고 계속` 버튼이 비활성화된다.
- 격리된 arm 안에 중첩 `isolated` Join을 두면 컴파일러가 오류로 거절한다.
- Git 워크트리가 없는 프로젝트에서 `isolated` Join 팀을 실행하면 접수 시 `CAPABILITY_DENIED`로 거절된다.

---

## 4. 검증 게이트 및 최종 완료 기준

모든 슬라이스(W4A–W4D, W5A–W5D)는 다음 게이트를 통과한 뒤 다음 슬라이스로 넘어간다:
1. **명세 선행**: 대상 `docs/specs/` 문서 개정 또는 신규 작성 완료(본 문서의 해당 절을 명세 링크로 축약).
2. **대표 반례 테스트 선행**: 구현 전 실패 확인 → 최소 구현으로 통과. 특히 아래 **4대 릴리스 게이트 반례**를 필수로 통과한다:
   - W5D: 한 arm 내 순차 쓰기 2단계 + 종료 미확인 패자가 있는 `any` Join
   - W5D: 세션 워크트리 적용 중 사람 편집 개입 시 사용자 데이터 보존 및 `partial`/`uncertain` 정직 보고
   - W4D: 전달된 비밀 값만 stdout으로 출력하는 명령의 원문·길이·원시 해시 비노출
   - W5B: 리베이스 후 팀원 원격 푸시 + `fetch` 이후 lease 푸시 차단
3. **계약·정적 검증**:
   - 스키마 변경 시 `pnpm contracts:generate && pnpm contracts:check`
   - `pnpm lint` (구조 규칙·`effects`/`comments`/`feature-folders` 베이스라인 순증가 없음)
   - `pnpm typecheck`
4. **대상 테스트**: 변경 패키지의 단위·통합·UI 테스트 통과(실제 GitHub·교차 플랫폼 PTY·Electron 저장소·크래시 복구는 구현 인수 테스트로 별도 명시·검증).
5. **UI/시각 점검**: 라이트/다크 테마, 좁은 폭(390px/1024px), 키보드 포커스, 한국어 `합니다`/`하세요` 문체 및 `워크트리`/`환경 변수` 용어 일관성 확인.
