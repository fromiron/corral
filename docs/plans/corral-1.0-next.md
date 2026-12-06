# Corral 1.0 전환 계획: 결정에서 증빙 머지까지

이 문서는 Corral 1.0의 단일 작업 계획이다. 유리상자 1–7단계의 결과는 [실행 기록](../specs/features/execution-monitor.md), [시점 포크](../specs/features/fork-and-breakpoints.md), [요청 입력](../specs/features/request-inputs.md), [기준과 검토](../specs/features/criteria-links.md), [PR 증빙](../specs/features/pull-requests.md)에서 찾을 수 있다. 남은 8단계는 Sprint 1A, 9단계는 Sprint 3에서 마친다. 동작의 정본은 [명세](../specs/README.md)다. 이 문서는 명세를 되풀이하지 않고 경계·순서·개정 목록·병렬 통합 규율·검증 기준만 적는다.

## 0. 전제 · 표면 예산 · 병렬 AI 통합 규율

- **제품 핵심 체인**: `멀티 LLM 동시 회의 + 타입화 보드 → 결정/계획 편집 → 자율 실행·크로스-프로바이더 공방 → 1분 Visual Proof Brief(이상 시 10% 유리상자·시점 포크 수술) → 증빙 PR 머지`.
- **실행 모델 (AI 고속 스프린트 × 인간 실사용 게이트)**: 멀티 AI 병렬 투입(Claude Ultra · GPT Pro · Gemini)으로 구현·테스트 속도는 병목이 아니다. 진짜 병목은 **실제 멀티파일 PR의 인간 판정 검증, 인지 부하, 보안·계약 정합성**이다. 매 스프린트 게이트는 **사람이 직접 조작·승인·판정한 실제 PR**만 인정한다(에이전트 단독 탐색 실행은 게이트로 세지 않는다).
- **표면 예산 (3대 무대 집중)**: 새 최상위 화면을 늘리지 않는다. 모든 추가 기능은 ① `Meeting + Typed 보드`, ② `Work Session(Chat + Panel)`, ③ `Changes / Visual Proof Brief` 안에 둔다.
- **병렬 AI 충돌 방지 규율 (매 스프린트 필수)**:
  - 핫스폿 파일(`packages/core/src/coordinator.ts`, `apps/server/src/files/service.ts`, `packages/react/src/messages/{en,ko}.json`, `packages/contracts/generated/`, `tools/lint/` 베이스라인)은 **스프린트마다 단일 통합 담당자(integration owner)**가 관리한다.
  - 거대 파일에 병렬 작업을 뿌리기 전에, 해당 스프린트가 건드릴 경계만 **동작 보존 커밋 1건으로 먼저 추출**한다.
  - `packages/contracts/generated/`는 수동 병합하지 않고 스키마 통합 후 `pnpm contracts:generate`로 재생성한다.
  - `tools/lint/` 베이스라인은 **순증가 금지(net-zero-or-lower)**를 원칙으로 하며 테스트 통과용 상향을 금지한다.
  - 고정 하네스의 도구 스키마가 바뀌면 이전 메시지에서 갈라 나오기와 체크포인트 복구가 자원 불일치로 거절될 수 있다. 도구 인자 변경은 스프린트 경계에 묶는다. [하네스 계약](../specs/harness-contract.md#역할의-스킬-선택)

## 1. 착수 전 선행 조건 · 오너 결정 (Pre-Flight)

- **브랜치와 진행 상태.** `feat/corral-1.0`은 `feat/glass-box`의 `5ec30b58`에서 갈라졌다. `4f133b22`에서 대화 입력창이 선택한 팀의 흐름으로 요청을 보내도록(`flow: true`) 했고, `5ec30b58`에서 이 선택이 쓰지 않는 모델·Outrider 컨트롤을 숨겼다. 세션 실행 정책과 최대 3회 공방 템플릿도 들어 있다. [대화 입력 흐름](../specs/features/composer-flow.md) · [런타임](../specs/llm-runtime.md) · [라이브러리](../specs/features/library.md)
- **확정된 오너 결정.** 제품과 팀의 용어 정리(`Crew / 크루`, `Worktree / 워크트리`), D&D 기본 보기를 팀 구성/Plan으로 전환(`Edit flow / 흐름 편집` 1클릭), 오래된 루트 파일과 작업 계획 정리, 네 번째 권한 모드 `accept_checks`(`Accept edits & checks` / `편집·검사 허용`; 작업명 `verify_auto`에서 Design Leader 권고에 따라 확정) 도입을 승인했다. ACP 읽기 실험의 유료 호출 승인은 `claude-haiku-5-5`, `gpt-6-luna`, `gemini-3.8-flash`에 한정한다. 실험을 시작할 때 목적과 지켜볼 담당자를 정한다. [실행 지침](../../AGENTS.md#implementation-boundaries)
- **Sprint 0 코드 변경 전 남은 일.** 현재 런타임으로 Corral 저장소의 멀티파일 PR 2건(그중 1건은 논쟁적 설계 변경)을 사람이 진행해 기준 SHA, 승인 응답자, 반복 설명, 수동 개입, 능동적 리뷰 시간을 기록한다. Sprint 1A의 회차 작업은 한 담당자가 맡아 예약 실행 삭제와 공유하는 파일의 변경 순서를 맞춘다.
- **배포 준비.** macOS 서명·공증에 쓸 Apple 계정과 실제 Mac의 준비 여부는 별도 확인이 필요하다.

## 2. 진행 표

| 스프린트 | 핵심 내용 | 필수 인간 실사용 게이트 | 상태 |
|---|---|---|---|
| **Pre-Flight** | 기준 브랜치·오너 결정 확인 · 이전 계획 통합 | 기준선 멀티파일 PR 2건 실측 | 문서·브랜치 완료(인간 실측 PR 대기) |
| **Sprint 0** | 삭제 스윕 · 헌장/용어 1회 개정 · 4번째 `PermissionMode` · Auto-Paddock(접수 시점) · 브라우저 사전 진단 · ACP 읽기 스파이크 · macOS 서명 착수 | 삭제/개정 후 `release:gate` 통과 + ACP 읽기 스파이크 보고서 | 구현·자동/E2E 검증 완료(2026-12-06, macOS 실기기 서명 트랙 제외) |
| **Sprint 1A** | 8단계 공방 루프 완결 · 증거 계약 고정 · Proof Brief v1(`criteria_matrix`, `checks_compare`, `visual_compare`) · 임시 사본 Base/Head 페어 캡처 · PR 증빙 확장 | UI 1건 + 백엔드 1건 + 의도적 검사 실패 1건 = PR 3건 1분 판정 검증 | 구현·자동/브라우저/E2E 검증 완료(인간 PR 3건 게이트 대기) |
| **Sprint 1B** | 챗뷰 & 브리프 시각화 확장(`Recharts` + `Mermaid` 호스트 검증 클릭) · 탑재 스킬 2종(`corral-visual-blocks`, `corral-review-brief`) | 챗뷰 탐색 차트 + 리팩터링 구조 도식 PR 실검증 | 구현·Storybook/Studio 배선·단위 검증 완료(인간 PR 실검증 대기) |
| **Sprint 2** | Meeting Blind 동시 응답 + 코드 읽기 도구(출판 가드 해제 포함) · Typed 화이트보드 · `MeetingDecisionVersion` 하위 호환 확장 · 결정적 로컬 Plan 컴파일러 · Brief↔회의 카드 역링크 | 논쟁적 멀티파일 PR 2건을 `회의 → 보드 채택 → 실행 → Proof Brief`까지 재입력 없이 완주 + 구 SQLite 열기/재실행 호환 테스트 | 구현·SQLite 호환/단위/P1 검수 반영 완료(인간 PR 2건 게이트 대기) |
| **Sprint 3** | Tier 2 분리 오리진 격리 HTML 캔버스 · 외부 ACP 1종 통합(기본 읽기 전용 반증, 쓰기는 별도 스파이크 게이트) · 9단계 버전드 리플레이 내보내기 · 0-key 샘플 온보딩 | 패키징 앱 CSP/네비게이션/IPC 탈출 테스트 통과 + ACP 포함 PR 2건 + 외부인 리플레이 열람 | 구현·패키징 보안 11항목/리플레이·P1 검수 반영 완료(ACP PR 2건·외부 열람 대기) |
| **Sprint 4** | Proof Brief `extraBlocks` 실제 조립 · macOS arm64 CI/조건부 서명/업데이트 피드 매니페스트 · README/Quickstart 1.0 개편 · 내부 PR 10건(`lsp_query` Kill Test) · 외부 메인테이너 5명 파일럿 | 5명 중 ≥3명 2번째 PR 자발 재사용 · 범위 명확 PR 판정 중앙값 1분대 · 의도적 낡은/누락 증빙 100% 탐지 | 엔지니어링·자동 검증 완료(2026-12-06; 인간 PR 10건·외부 파일럿·실기기 macOS 서명 검증은 추후 검증으로 이연) |
| **Phase 2 확장** | `.corral/` 공유 구성 신뢰 상태기계 & 헤드리스 CLI · Harness Diff 1클릭 제안 & 회귀 Eval · 멀티 ACP 레지스트리 & 브로커 경유 쓰기 게이트 · 390px `/review/$sessionId` 브리프 리더 | 독립 보안 감사(P0 0, P1 4건 수정) + Design Leader 최종 UI 검수(P0 0, P1 8건 수정) + `release:gate --core` | 구현·보안/디자인 P1 마감·자동 검증 완료(2026-12-06; 실기기 390px/브라우저·외부 ACP 실바이너리/호스트 네트워크 정책은 추후 검증) |

---

## 3. 범위 규율: 삭제 · 동결 · 유지 · 이연

### 삭제 (Sprint 0)

| 대상 | 위치 | 조치 |
|---|---|---|
| 예약 실행(Schedules) | `apps/server/src/schedules/`, `apps/studio/src/pages/schedules/`, 사이드바·알림·팔레트 | 미래 트리거와 진입점 제거. 과거 실행 기록·receipt 조회는 유지 |
| `@corral/runner-langgraph` | `packages/core/src/runner.ts`, `apps/server/test/server.test.ts` | 완료. 서버의 순차 실행·Loop 상한·취소·병렬 Join을 교체 전후 검증하고 래퍼와 의존성을 제거했다 |
| `/preview` 샘플 라우트 | `apps/studio/src/pages/preview/`, `feature-preview/` (~1.8K LOC) | 제거(관리형 `PreviewService`는 유지). 0-key 체험은 Sprint 3에서 실제 리뷰 UI의 녹화 실행 1건 리플레이로 대체 |
| 에디터 문서 탭 언어 세션 | `LanguageSessions`, `LanguageConnection`, `workbench/language/` | 제거("Corral은 코드 편집 IDE가 아니다"). 공유 유틸(`lsp-edits.ts`, `lsp-results.ts`)은 유지 |

### 유지 및 동결

- **커스텀 테마 편집기**: 유지(기능 확장 동결). 보드·브리프·`Recharts`·`Mermaid`가 기존 테마 CSS 토큰을 그대로 사용한다.
- **D&D 팀 그래프 편집기**: 삭제하지 않고 동결. 기본 보기를 **팀 구성 / Plan**으로 전환하고 그래프는 구성 요약 행에서 1클릭(`Edit flow` / `흐름 편집`) 거리에 둔다.
- **에이전트용 `lsp_query` / `LspProposals`**: 동결 + **Kill Test**. Sprint 4까지 내부 PR 10건 동안 등록·사용되지 않으면 삭제한다.
- **`packages/local-intelligence`**: 동결. Blind 동시 응답과 서기 모델 구조화로 우회하며, 임베딩 기반 카드 클러스터링은 추가하지 않는다.
- **모델 연결·하네스 설정·라이브러리 UI**: 현 기능 동결.

### 기존 작업에서 이어받는 검증

- 팀 구성 기본 보기로 전환할 때 기존 주소·세션 초안·Undo·키보드 그래프 편집을 보존한다. 첫 사용자 5명이 안내 없이 팀을 만들어 예상한 결과를 열고, 스킬 저장 후 배정 취소와 한 팀 사본 수정의 영향을 구별하는지 본다. 요청형 자문에서 호출이 없는 경우, 필수 검토가 소진된 경우의 제출 여부, 누가 고쳐 어느 버전을 내는지도 묻는다. 기존 제안 기준은 5명 중 4명의 정확한 예측이다. 걸린 시간·도움·복구를 기록하며 실측 전에는 미검증으로 둔다. [팀 구성](../specs/features/team-composition.md) · [팀 편집기](../specs/features/canvas.md)
- 직접 모드는 연결 폴더의 쓰기를 되돌릴 체크포인트가 마련되기 전까지 읽기 중심으로 유지한다. Auto-Paddock과 미리보기를 바꿀 때 직접 실행의 대상 고정, 사본의 공유 쓰기와 등록 검사 사본의 격리를 각각 확인한다. [Workbench](../specs/workbench.md) · [실행 안전](../specs/execution-and-safety.md)
- 유리상자의 미확인 경로는 해당 화면을 바꿀 때 확인한다. 가지 대화에서 후속 요청과 사본 준비 대기, 위임·압축 시 요청 기록, 실행 중 기준을 바꾼 직후와 다음 회차의 판정이 그 대상이다. [서브세션](../specs/features/sub-sessions.md) · [요청 입력](../specs/features/request-inputs.md) · [기준과 검토](../specs/features/criteria-links.md)
- 샘플 조사에서 지원 출처를 찾지 못한 잔여 한도 표시, 코딩 기록에서 빈도를 입증하지 못한 무행동 응답 판정은 보류한다. 세션·편집기 사용성 조사의 충돌 후 초안 보존, 읽기 실패와 빈 결과 구별, 포크 거절과 응답 유실 구별은 해당 흐름이 바뀔 때 현재 명세와 실제 경로를 대조한다. [모델 연결](../specs/features/model-connections.md) · [시점 포크](../specs/features/fork-and-breakpoints.md)

### 이 계획 밖 및 Phase 2 구현 현황 (인간 실사용 게이트는 추후 검증으로 이연)

- 별도 Mission Control 대시보드: 여전히 범위 밖(기존 `Needs you` 인박스와 세션 그룹 유지)
- `.corral/` Git 공유 포맷 및 CLI/CI 동기화: 구현·보안 P1 마감 완료([공유 구성 명세](../specs/features/repo-config.md), `corral config inspect`·`verify`·`proof`·`eval list`)
- 개입/포크 → Harness Diff 1클릭 제안 및 회귀 Eval(`not_run`) 플라이휠: 구현·검수 완료([하네스 제안 명세](../specs/features/harness-diff.md))
- 모바일/좁은 폭 Proof Brief 리더(`/review/$sessionId` + `ProofBriefPanel` 컨테이너 쿼리): 구현·검수 완료([Proof Brief 명세](../specs/features/proof-brief.md))
- 멀티 ACP 레지스트리 및 브로커 경유 쓰기 게이트(`packages/adapter-acp` + 서버 런타임 바인더 + Settings › Models UI): 구현·보안 P1 마감 완료([ACP 어댑터 명세](../specs/features/acp-adapter.md); 실 프로바이더 네트워크/자격증명 정책 및 호스트 쓰기 검증 콜백 연결은 추후 검증)

---

## 4. 스프린트별 명세 개정 목록 (코드 착수 전 반영)

| 적용 시점 | 개정 대상 명세 | 변경 내용 |
|---|---|---|
| **Sprint 0** | [constitution.md](../specs/constitution.md), [glossary.md](../specs/glossary.md), [architecture.md](../specs/architecture.md), [technical-design.md](../specs/technical-design.md), `README.md`, `AGENTS.md` | `runner-langgraph` 제거, D&D 기본 보기(`팀 구성`) 전환 및 `Edit flow / 흐름 편집` 1클릭, 1회 용어 정리(`Corral` 제품/팀 분리: `Crew / 크루`, `Paddock → Worktree / 워크트리` — `Sandbox` 금지, `Outrider` 조언 성격 유지 — `Guard` 금지, 저장 식별자·URL 보존) |
| **Sprint 0** | [harness-contract.md](../specs/harness-contract.md) (H5), [execution-and-safety.md](../specs/execution-and-safety.md) | 4번째 `PermissionMode` (`accept_checks`: `Accept edits & checks` / `편집·검사 허용`, 등록 검사·소유 워크트리 미리보기 사전 허용)의 허용 경계, 실행 단위 고정(보고서는 트리 고정 유지), 허용 근거 기록 규칙 |
| **Sprint 1A** | [criteria-links.md](../specs/features/criteria-links.md) (:4, :19), [harness-contract.md](../specs/harness-contract.md) (:88), [execution-and-safety.md](../specs/execution-and-safety.md) (:25), [pull-requests.md](../specs/features/pull-requests.md) | `criteria_matrix`의 기준별 판정과 `VerificationReport` 구분(검사 ID만으로 기준 통과를 주장하지 않음), 임시 검증 사본에서의 Base/Head 미리보기 캡처 예외, PR head/base 트리 재대조 |
| **Sprint 1B** | [chat-widgets-contract.md](../specs/chat-widgets-contract.md) (:58, :69) | 검증된 선언적 시각화 블록(`Recharts` · `Mermaid`)과 패키지 추가 허용 및 `Observed · <sha>` vs `Agent Summary` 구분 계약 |
| **Sprint 2** | [criteria-links.md](../specs/features/criteria-links.md), [meeting 관련 명세/계약](../specs/README.md) | `MeetingDecisionVersion` 안정 `itemId` 보조 맵(구 `string[]` 하위 호환), 회의 참가자 읽기 도구 허용 후 최종 답변 출판 허용, 포크/재실행의 결정 출처 보존 |
| **Sprint 3** | [execution-and-safety.md](../specs/execution-and-safety.md) (:15, :21, :39), [harness-contract.md](../specs/harness-contract.md) (H2 :9–10), [chat-widgets-contract.md](../specs/chat-widgets-contract.md) (§1.3), `AGENTS.md` | Tier 2 분리 오리진 `interactive_canvas` 격리 경계, ACP 어댑터의 미관측 요청·미보고 usage·단일 writer 경계 |

---

## 5. 스프린트별 상세 실행 계획

### Sprint 0: 삭제 스윕 · 권한 경계 · Auto-Paddock · ACP 스파이크

- **삭제 & 개정**: 위 3절의 4개 대상 제거 및 4절의 Sprint 0 명세 1회 개정.
- **4번째 `PermissionMode` (`ask | accept_edits | accept_checks | auto`)**:
  - 화면 라벨: `Accept edits & checks` / `편집·검사 허용` (`verify_auto` 대신 `accept_checks` 확정 — `auto`·Auto 팀 및 금지어 "검증됨"과의 혼선 방지).
  - 사전 탐색(`run_17c9fa49a0d24d90bdf7a25990bc44e4`)의 승인 타임아웃 16건 감사 완료: **16/16건 전부 `run_command`**(미등록 `node server.js` 서비스·`node --check` 등)였고 `run_check`·`preview_app` 타임아웃은 0건이었다. 따라서 `accept_checks`는 ① 파일 편집, ② 고정된 `trusted` 등록 `run_check`(호출 직전 트리 재검증), ③ 소유 워크트리의 `preview_app`/`preview_action`, ④ 접수 시점에 호스트가 확정한 등록 미리보기 서비스 전용 경로만 자동 허용하며, 임의 `run_command`에는 절대 열지 않는다. 자동 허용 근거를 별도 기록한다.
  - `accept_edits`(매 `run_check`·`preview_*`마다 승인 요청, [tool-policy.ts:69](../../packages/core/src/tool-policy.ts#L69))와 `auto`(임의 `run_command`까지 전부 통과) 사이에 명시적 모드를 둔다.
  - **안전 경계**:
    - 사람이 **모든 시작 입구**(대화 입력창, 팀 흐름, `MeetingHandoffRequest` 포함 — 현재 `permissionMode` 필드 부재 보완)에서 직접 고르며 실행에 고정한다. **모델이나 `PlanExecutionOptions`가 이 모드를 제안·상향할 수 없다.**
    - 허용 대상 ①: 등록된 `trusted` `run_check` 명령(고정된 `configRevision`·`fingerprint` 기준; 호출마다 트리 스냅샷과 직전 재검증을 유지하고 실행·시도에 바인딩). 미신뢰 검사는 기존 승인을 요구한다.
    - 허용 대상 ②: 현재 실행 소유 Paddock의 `preview_app` · `preview_action`. 관리형 미리보기 서버를 `run_command`로 띄워야 하는 경우, **접수 시점에 호스트가 최종 실행 명령·인자·환경·Paddock을 확정할 수 있는 등록 서비스**만 허용하며 상위 거부 정책과 호출 직전 재검증을 유지한다. 확정 불가한 임의 `run_command`와 직접 모드([execution-and-safety.md:25](../../docs/specs/execution-and-safety.md#L25))는 절대 포함하지 않는다.
    - 자동 허용된 모든 호출은 근거 정책을 기록한다([harness-contract.md:11](../../docs/specs/harness-contract.md#L11)). 같은 실행 허용이 파일 수정 뒤에도 남는 기존 규칙과 검증 통과를 혼동하지 않는다.
- **Auto-Paddock (접수 시점 명시 결정)**:
  - 직접 모드는 쓰기 도구가 없으므로 "편집 권한 추론"의 순환 정의를 피하고, 신뢰된 Git 프로젝트의 대화·계획 시작 시 명시적 작업 모드 토글(기본값: 격리 Worktree, 읽기 전용/비-Git 폴더는 직접 모드)로 **접수 직전**에 worktree를 생성한다.
  - 준비 명령(`setupCommand`) 실행 비용을 UI에 드러내고, 준비 실패 시 요청 초안을 보존하며 원인을 보인다. 이미 직접 모드로 시작한 실행을 실행 도중에 worktree로 몰래 전환하지 않는다.
- **브라우저 사전 진단 ([apps/server/src/preview/tools.ts:330](../../apps/server/src/preview/tools.ts#L330))**:
  - Linux 기본 탐색에 `/usr/bin/google-chrome-stable`을 추가하고(이 머신에서 실제 기동·`browser_snapshot`·lease 정리 확인), macOS Chrome/Chromium 경로(`/Applications`, `~/Applications`)와 `browser-launcher.ts`·`mcp-transport.ts`의 Darwin 플랫폼 경로를 함께 정비한다(실제 Mac 기동은 미검증). 브라우저가 필요한 흐름은 접수 전 실행 가능 확인 + loopback 기동/스냅샷/종료 정리 사전 진단으로 실패 단계(`찾기`/`기동`/`테스트 페이지`/`종료 확인`)를 구체적으로 안내한다.
- **ACP 1일 읽기 전용 스파이크 (완료)**: `@agentclientprotocol/codex-acp@2.13.0` + `gpt-6-luna`(`mode=read-only`, `reasoning_effort=low`)로 실측 완료. ACP v1 핸드셰이크, 고정 스냅샷 `package.json` 정확 읽기(내부 실행, `session/request_permission` 0건), 턴 합계 토큰 보고(28,871토큰; 비용·요청 본문 미제공), `session/cancel` 뒤 12ms 내 `stopReason=cancelled` 및 잔여 프로세스 0건 종료를 확인했다. Sprint 3 1차 대상은 **Codex ACP(읽기 전용 반증 역할)**로 확정하며, 워크스페이스 접근 전 스냅샷 밖 파일 읽기 차단을 별도 검증한다.
- **macOS arm64 빌드·서명·`electron-updater` 피드**: 병렬 인프라 트랙으로 Sprint 0에서 착수한다.

### Sprint 1A: 8단계 완결 · 증거 계약 고정 · Visual Proof Brief v1

- **직렬 선행 커밋 1건 (팬아웃 전 필수)**: 시각화 블록 스키마 + `Observed · <short-tree-sha>` 호스트 증거 레코드 + Base/Head 페어 캡처 계약을 먼저 고정한다. 이후 8단계 완결, 임시 사본 캡처기, PR 증빙 확장, Brief UI를 병렬 진행한다.
- **8단계 공방 루프 완결**
  - 백엔드·계약 구현 완료. 회차마다 `StepStart`에 그 회차가 받은 파일 체크포인트와 직전 회차 결과 버전을 기록한다. 고른 회차에서 그 입력과 파일로 별도 Paddock을 열고, 원래 실행은 보존한다. 필요한 기록이 없는 과거 실행에는 회차 포크를 제시하지 않는다. 요청 재실행과 복구에서 원래 고정한 실행 정책을 유지한다. [시점 포크](../specs/features/fork-and-breakpoints.md) · [런타임](../specs/llm-runtime.md)
  - 남은 UI 작업. 회차 화면에서 실패한 동작, 반증 근거, 판정, 다음 회차에서 달라진 결과를 연결한다. 개입이 필요할 때는 대기 중인 승인과 답할 시한을 먼저 보인다.
  - 실제 멀티파일 변경을 대화의 흐름 선택에서 시작한다. 사람이 승인을 맡고 브라우저 탭과 실행 탭에서 Pi의 서로 다른 공급자가 구현·반증·판정을 끝까지 수행하는지 확인한다. 잘못된 인계를 찾아 직전 파일에서 갈라 지시를 고치고 원본과 비교한 뒤, 선택한 결과의 검사 기록으로 PR을 여는 데 원시 이벤트 검색이나 수동 폴더 복사가 필요한 곳을 기록한다.
- **임시 검증 사본 기반 Base/Head 페어 캡처 (`apps/server/src/files/verification.ts` 확장)**:
  - *"Paddock 생성 시 Base 1회 캡처"는 채택하지 않는다*(생성 시점 트리가 `setupCommand` 이전이고, `base_tree` 재기록 및 실행 중 서비스의 Paddock writer 점유와 경합하기 때문).
  - 대신 `apps/server/src/files/verification.ts:108,270`의 **임시 검증 사본(disposable writable copy) 패턴**으로 선택된 `baseTree`와 `headTree` 양쪽을 각각 독립 포트·선언된 픽스처·동일 뷰포트/테마·readiness 어서션·종료 확인 정리로 캡처한다.
  - 저장소별 **옵트인 등록 시나리오 1종**부터 지원하며, 빌드 실패·픽스처/자격증명 불일치·소스 드리프트 시 거짓 성공 대신 **`Comparison unavailable (사유)`**를 정직하게 기록한다.
- **Visual Proof Brief v1 (`apps/studio/src/pages/changes/` & 세션 완료 Hero 뷰)**:
  - 핵심 3블록:
    1. `criteria_matrix`: 7단계 기준 보드(`criteriaVersionId`) × 8단계 반증 지적 × 등록 검사 요약. **원칙**: 어떤 `VerificationReport`도 기준별 통과 판정을 자동 대체하지 않으며(검토 판정·관측 검사·에이전트 요약을 컬럼/배지로 분리), 실패 항목 클릭 시 해당 실행 단계/Loop 회차 유리상자로 점프한다.
    2. `checks_compare`: 선택된 Base/Head 트리의 `CheckPlan` / `VerificationReport` 대조.
    3. `visual_compare`: Base/Head 페어 캡처 커튼 슬라이더 · 나란히 보기 · 픽셀 Diff · 뷰포트/테마 탭.
  - **`Observed · <short-sha>` 정직성 계약**: 호스트 발급 불변 ID(`verificationId`, `checkpointId`, `captureId`, `artifactVersionId`)와 현재 대상 트리 일치가 확인된 블록만 `Observed · <sha>`를 표시하고, 불일치/낡음은 `Stale`, 미바인딩/모델 생성 블록은 `Agent Summary`로 표시한다.
- **PR 본문 자동 삽입 ([apps/server/src/pull-requests/evidence.ts:42](../../apps/server/src/pull-requests/evidence.ts#L42) 확장)**:
  - 기존 PR 초안과 서버 소유 증빙 섹션을 확장하되, PR 열기 시점의 커밋된 `head`와 선택된 PR 비교 `base`를 다시 대조해 **브리프와 PR이 서로 다른 트리를 설명하지 못하게** 막는다.
- **Sprint 1A 게이트**: UI 변경 PR 1건 + 백엔드 전용 PR 1건 + 의도적 검사 실패 PR 1건 = **총 3건**을 Proof Brief로 인간 판정(의도적 실패 PR은 정상 반려를 합격으로 센다).

### Sprint 1B: 챗뷰 & 브리프 시각화 확장 (`Recharts` + `Mermaid` + 스킬 2종)

- Sprint 1A의 3-PR 게이트를 막지 않도록 분리해 실행한다.
- **`recharts` + shadcn Chart 스타일 래퍼** (`packages/react/src/artifacts/charts/`, `pnpm deps:record`): 커스텀 테마 CSS 변수 자동 연동. `data_chart`(챗뷰 탐색·토큰/로그 분석)와 `metric_compare`(구조화된 등록 검사/측정 JSON 출력 바인딩 시에만 `Observed`, 단일 노트북 추정치 금지).
- **`mermaid` + 안전한 클릭-투-코드 래퍼** (`packages/react/src/artifacts/diagrams/`): Mermaid `securityLevel`을 완화하지 않고, 렌더된 SVG 노드에 **호스트가 검증한 노드→파일 경로 맵**으로 클릭 핸들러를 붙여 해당 파일/diff로 이동한다.
- **탑재 Skill 2종**: `corral-visual-blocks`(스키마 카탈로그 · 비례성 규칙 · `Observed`/`Agent Summary` 분리) · `corral-review-brief`(변경 유형별 핵심 블록 조립).

### Sprint 2: Meeting + Typed 화이트보드 → 결정/Plan 통합 → 작업 위임

- 백엔드 계약과 회귀 검증은 [회의 화이트보드와 실행 계획](../specs/features/meeting-whiteboard-plan.md)을 따른다. 다음 단계는 Studio 연결과 아래 두 사례의 종단 게이트다.

- **단일 아티팩트 + 하위 호환 계약 (`MeetingDecisionVersion` 중심)**:
  - 별도 5번째 계획 스키마를 만들지 않는다. 기존 `MeetingState`가 쓰기마다 strict 파싱되고 구 기록의 `DecisionLines`가 `string[]`([meeting.ts:182](../../packages/contracts/src/meeting.ts#L182))이므로, 기존 배열 형태를 깨지 않는 **선택적 보조 맵(optional side metadata: 호스트가 발급한 안정 `itemId` + 선택적 `MeetingAnswerReference` 출처)**을 추가한다.
  - 서기(Secretary)의 기존 엄격 JSON 출력 형식([meeting-decisions.ts:30](../../packages/core/src/meeting-decisions.ts#L30))은 유지하고, `itemId`는 호스트가 채택·재시도·재정렬 전반에서 안정적으로 발급·매칭한다. 구 SQLite 세션 열기와 원래 `MeetingAdoptDecisionRequest` 재전송 회귀 테스트를 필수로 둔다.
- **Meeting 엔진 2대 업그레이드 (`packages/core/src/meeting.ts`, `packages/core/src/coordinator.ts`)**:
  1. **Blind 동시 응답 모드**: 이미 동일 스냅샷 병렬 배치를 지원하는 `meeting.ts:858` 위에 "전원 선택 + 상호 비공개 응답 → 서기 합의/이견 종합" 정책을 추가한다(`local-intelligence` 비활성 상태에서도 완전 동작).
  2. **참가자 코드 읽기 도구**: 신뢰된 폴더/worktree에 한해 읽기 전용 도구(`list_files`(검색 포함), `read_file` — 주의: `search` 도구는 Brave 웹 검색을 탈 수 있으므로([worker-tools.ts:40](../../packages/adapter-pi/src/worker-tools.ts#L40)) 코드 탐색에는 포함하지 않는다)를 부여하고, **도구 호출 뒤 일반 회의 최종 텍스트 출판을 거절하는 [coordinator.ts:10713](../../packages/core/src/coordinator.ts#L10713)의 가드**를 승인된 읽기 도구에 한해 해제한다. 수용 기준: 참가자가 실제 파일을 읽고 인용한 뒤 답변 출판 성공.
- **Typed 화이트보드 UI (`apps/studio/src/pages/meeting/`)**:
  - `MeetingMinutesDocument` 항목을 카드로 다루는 타입화 보드(레이아웃 좌표는 표현 데이터, 카드 ID와 `MeetingAnswerReference`는 도메인 사실, 자유 드로잉 없음).
  - **4대 조작**: ① 발언 핀 고정 ② 대안 묶기 ③ 카드 지목해 선택 참가자에게 반론 요청 ④ `MeetingDecisionContent` 기준·범위로 채택 또는 `rejectedAlternatives`로 기각.
- **인터랙티브 Plan 편집 & 결정적 로컬 컴파일러**:
  - `PlanExecutionOptions` `[신규 확장]`은 Meeting 인계와 일반 대화의 Plan 모드 양쪽에서 결정 ID 없이도 동작한다. 기존 [team-draft.ts:76](../../packages/core/src/team-draft.ts#L76)의 `draftFromPlan`과 저장된 팀 revision 고정 계약을 재사용한다.
  - 모델은 닫힌 파라미터(패턴, 단계 포함, 슬롯 모델, 검토 회차, `finalApproval`/중단점, Outrider 여부, 옵트인 증빙 시나리오, 대안 ID)만 제안하고, 호스트의 결정적 로컬 컴파일러가 즉시 검증·컴파일한다(권한 모드 상향 불가, 충돌 조합 비활성화·설명 + 마지막 유효 초안 보존, 범위 밖 수정만 부분 AI 재계산).
  - **기준 개수 상한 충돌 해결**: `MeetingDecisionContent`(최대 100개 · 4,000자)와 `TeamPlan`(최대 6개 · 200자, [team-plan.ts:34](../../packages/contracts/src/team-plan.ts#L34)) 차이에 대해 **조용한 잘라내기를 금지**하고, 명시적 선택/거절 규칙을 컴파일러에 고정한다.
- **역추적 연속성**:
  - `MeetingHandoffReceipt`에 `itemId ↔ 기준 줄 위치(c<n>)` 맵을 저장하고, 실행 중 기준 변경 규칙과 포크/재실행 시 `MeetingHandoffOrigin` 보존을 구현한다. Proof Brief의 실패 기준에서 원래 회의 카드·잔여 이견으로 바로 점프한다.
- **탑재 Skill**: `corral-interactive-plan`.
- **게이트**: 논쟁적 멀티파일 PR **2건**을 `Blind 회의(코드 읽기 인용) → 화이트보드 채택 → Plan 옵션 조정 → 실행 → Proof Brief → 회의 카드 역링크`까지 재입력 없이 완주 + 구 SQLite 호환 테스트 통과.

### Sprint 3: Tier 2 격리 HTML 캔버스 · 외부 ACP 1종 · 9단계 버전드 리플레이

- **Tier 2 엄격 격리 동적 HTML 캔버스 (`interactive_canvas`)**:
  - `srcdoc`/`blob:`는 부모 CSP(`script-src 'self'`, [apps/server/src/security.ts:11](../../apps/server/src/security.ts#L11)) 상속 및 헤더 부재 문제가 있으므로 사용하지 않는다.
  - **안전 렌더링 경계**: 앱 오리진과 완전히 분리된 **자격증명 없는 전용 오리진/제한 프로토콜**([preview/service.ts:164](../../apps/server/src/preview/service.ts#L164) 선례 참고, 절대 앱 오리진 금지 — [apps/desktop/src/security.ts:15](../../apps/desktop/src/security.ts#L15)의 `trustedSender` 우회 방지)에서 HTTP 응답 헤더 `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;`로 서빙한다.
  - Electron 격리 세션: preload 0개, 기본 요청 거부, **`will-frame-navigate` 핸들러 신설** 및 `setWindowOpenHandler` 차단([apps/desktop/src/main.ts:1054](../../apps/desktop/src/main.ts#L1054)은 현재 메인 프레임만 가드), `frame-src`에서 에이전트 프리뷰 서버와 분리.
  - **필수 패키징 앱 보안 테스트**: 자체 네비게이션, `meta refresh`, 링크 클릭, `formaction`, 팝업, 다운로드, CSS/외부 리소스 요청, WebRTC, `dns-prefetch`, 무한 루프, 부모 `postMessage`/IPC 시도.
  - 브라우저 Studio와 오프라인 리플레이 뷰어는 각자 동일 격리를 증명하기 전까지 비활성(inert) 폴백만 표시한다. 화면 상단에 **"모델 생성 인터랙티브 미리보기 (실행 증빙 아님)"** 고정 배지 표시.
- **외부 ACP 에이전트 1종 통합 (`packages/adapter-acp`, `AgentAdapter` 구현)**:
  - **기본 모드는 읽기 전용 반증/검토 역할**로 시작한다(기존 Pi 구현자 결과의 고정 스냅샷을 검토).
  - **쓰기 가능 ACP는 별도 쓰기 스파이크 게이트 통과 시에만 개방**: 모든 파일 쓰기의 브로커 경유, 두 번째 쓰기 실행 거절, 취소 시 프로세스 종료 확인 전 writer 해제 금지, 연결 단절 시 `uncertain` 상태 유지 증명 필수. 증명 실패 시 읽기 전용으로 유지한다.
  - **정직한 비가시성 계약**: `prepareModelRequest` 미경유와 미보고 usage를 nullable(미확인 ≠ 0)로 유지하고, 늦은 usage는 원래 시도에만 귀속하며, 가짜 물리 요청을 합성하지 않는다.
- **9단계 실행 기록 내보내기 & 0-key 첫 실행 체험**:
  - 내보내기 파일에 **스키마 포맷 버전**(또는 내장 뷰어)을 넣어 이후 이벤트 스키마 변경으로 기존 샘플·리플레이 파일이 깨지지 않게 한다. 서버 없이 Studio 뷰어에서 파일을 열고 기록의 시점을 이동할 수 있어야 한다. 해제된 본문은 누락 상태로 표시한다. 해시·크기만 남긴 요청 구획의 본문을 복원하지 않는다. 요청·모델 출력·도구 이벤트에서 로컬 경로, 비밀, 사용자 메시지 본문을 제거한다. 이 단계는 로컬 파일 생성까지이며 외부 게시·공유 링크 생성은 별도 승인을 받는다. [브라우저 데모](../specs/features/demo-release.md) · [공개 내보내기 규칙](../../AGENTS.md#implementation-boundaries)
  - 삭제된 `/preview` 대신 첫 실행에서 실제 녹화 실행 1건(회의 결정 → 공방 → 포크 비교 → Visual Proof Brief)을 실제 리뷰 UI에서 바로 탐색할 수 있게 제공한다.
- **게이트**: 패키징 앱 Tier 2 보안 테스트 전 항목 통과 + ACP 포함 PR 2건 완주 + 외부인 1명이 내보낸 리플레이 파일 단독 열람 성공.

### Sprint 4: 배포 완성 · 내부 10 PR 마감 · 외부 메인테이너 파일럿

- **배포**: macOS(Apple Silicon arm64) 서명·공증 빌드 + Windows/Linux `electron-updater` 자동 업데이트 릴리스 + 실행·증빙 중심 영문 README/가이드 개편.
- **내부 Dogfooding 누적 10건 완주**: Meeting 출발 · UI 변경 · 백엔드 전용 · 의도적 검사 실패 케이스 포함. 이 시점에 에이전트용 `lsp_query` Kill Test 판정.
- **외부 메인테이너 5명 파일럿 (다음 확장 투자 게이트)**:
  - ① 5명 중 **3명 이상이 권유 없이 두 번째 PR 자발 재사용**, ② 범위 명확 PR의 **능동적 리뷰 판정 시간 중앙값 1분대**, ③ 의도적으로 넣은 **낡은/누락 증빙을 승인 전 100% 탐지**, ④ 수동 개입 횟수·총 소요 시간·모델 비용 함께 계측.

---

## 6. 의도적으로 열어 둔 결정

1. **PR 본문의 캡처 호스팅 (확정·구현 완료)**: 프로젝트별 3모드 설정(`올리지 않음`(기본) · `이 GitHub 저장소의 브랜치` · `다른 GitHub 저장소`)을 `ProjectToolConfig`·`.corral/` 밖에 독립 저장하고, GitHub `gh api` Git Data API로만 게시한다. PR 열기 대화상자에서 Base/Head 썸네일과 공개/비공개 안내를 보인 뒤 기본 체크 상태로 명시적 동의를 받아 `consentFingerprint`·정확한 캡처 ID 쌍·원격 트리 재대조를 거쳐 업로드하며, `## Proof Brief` 제목을 지우면 업로드하지 않는다. [풀 리퀘스트](../specs/features/pull-requests.md) · [Proof Brief](../specs/features/proof-brief.md)
2. **확정된 디자인 결정 (Design Leader 확정 반영)**: 4번째 권한 모드 `accept_checks`(`Accept edits & checks` / `편집·검사 허용`), 저장 팀 `Crew / 크루`, 격리 사본 `Worktree / 워크트리`, 그래프 이동 `Edit flow / 흐름 편집`, `criteria_matrix` 기준별 통과 칸 미표시, `theme.css`의 `--chart-1..5` 파생 토큰, 세 번째 ACP 프리셋 표시명 `Antigravity ACP`(`agy-acp` / `agy acp`).
3. **Sprint 3 첫 ACP 대상 (확정)**: Sprint 0 읽기 스파이크 실측 결과에 따라 **Codex ACP(`@agentclientprotocol/codex-acp`)**를 1차 대상(읽기 전용 반증 역할 기본)으로 확정했다. 쓰기 가능 확장은 별도 쓰기·취소 스파이크 통과 조건부로 유지한다.
