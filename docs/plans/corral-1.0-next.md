# Corral 작업 계획 (SSOT): 1.0 인간 게이트 & Harbor × Glass-Box ADE 통합

이 문서는 Corral의 단일 활성 작업 계획이다. 동작의 정본은 [명세](../specs/README.md)이며, 이 문서는 명세를 되풀이하지 않고 결정된 경계·진행 상태·단계별 실행 순서·핫스폿 통합 규율·검증 게이트만 기록한다. 완료된 작업은 Git 이력에 남기고 이 계획이 모두 끝나면 이 문서를 삭제한다.

---

## 0. 전제 · 보편 글래스박스 규칙 · 통합 규율

- **핵심 제품 체인**: `멀티 LLM 블라인드 회의 + 타입화 화이트보드 → 결정적 Plan 컴파일 → 자율 실행·크루 그래프·Reins → 유리상자 실행 모니터·시점 포크 → 1분 Visual Proof Brief(Observed · <sha>) → 증빙 PR 머지`.
- **보편 글래스박스 수용 규칙 (전 Wave 필수)**:
  1. 이식하는 모든 UI·기능은 **정보 출처**(호스트 관측 `Observed · <sha>` · 에이전트 설명 `Agent summary` · GitHub 시점 조회 · 외부 미관측 `External agent unobserved` · `Imported · not observed by Corral`)와 **기준 시점(`sha` 또는 시각)**을 명시한다. 추측으로 사실을 합성하지 않는다.
  2. 새 UI는 3대 무대 표면 예산(① 회의+화이트보드, ② 작업 세션 대화+패널+도크, ③ 변경+Proof Brief)과 [DESIGN.md](../../DESIGN.md)의 킷 우선 조합·한 화면 1회 표시·한국어 `합니다`/`하세요` 문체를 지킨다.
  3. 각 Wave는 Harbor의 일상 편의성과 함께 **Harbor에 없는 Corral 고유 글래스박스·시각화 가치**를 최소 1개 이상 출하한다.
- **오너 확정 결정 (2026-12-07)**:
  - **자식 PR `base` 선택 허용**: [풀 리퀘스트](../specs/features/pull-requests.md)의 "자식 PR base = 기본 브랜치 고정" 규칙 개정을 승인했다. 기본값은 저장소 기본 브랜치를 유지하되, 사용자가 게시된 부모 브랜치를 명시적으로 선택하면 초안·diff·Proof Brief·캡처 동의(`consentFingerprint`)·제출·응답 유실 복구가 동일한 `(repo, base, head, mergeBase)` 비교에 고정된다.
  - **모델 연결 UI 동결 정책**: [모델 연결](../specs/features/model-connections.md)의 UI 동결은 Wave 3B의 **UI-only 통합 공급자 추가 + 4상태 관측 + 선택 시점 `External agent unobserved area` 고지**([DESIGN.md](../../DESIGN.md) `Connections` 단일 대화상자 재사용)에 한해 해제한다. [ACP 어댑터](../specs/features/acp-adapter.md)의 무부작용 `initialize` 전용 진단(`probe.ts`)은 그대로 유지하고, 인증 기반 카탈로그 발견은 별도 opt-in 공급자 작업과 주입 가능한 결정적 테스트로 구현한다.
- **핫스폿 단일 통합 규율**:
  - `packages/core/src/coordinator.ts`, `apps/server/src/files/service.ts`, `packages/react/src/messages/{en,ko}.json`, `packages/contracts/generated/`, `tools/lint/*.baseline.json`은 통합 담당자가 단일 소유한다.
  - 계약 스키마 변경 시 수동 병합 대신 `pnpm contracts:generate && pnpm contracts:check`로 재생성·검증한다.
  - `tools/lint/` 베이스라인(`effects.baseline.json`, `comments.baseline.json`, `feature-folders.baseline.json`)은 파일별·전체 순증가 금지(net-zero-or-lower)를 원칙으로 한다.
  - 불필요한 설명 주석·TODO·FIXME·주석 처리 코드·죽은 코드를 추가하지 않고 정리한다.

---

## 1. 기준선 (1.0 · Phase 2 완료분 및 잔여 인간 게이트)

`develop` (`c3a8d7c5`) 기준으로 Corral 1.0(Sprint 0–4) 및 Phase 2(`.corral/` 공유 구성, Harness Diff/Eval, 멀티 ACP 레지스트리·중개 쓰기, 390px `/review/$sessionId`, 회의 결정·화이트보드 흐름)의 엔지니어링 구현과 자동 검증이 완료되어 있다.

**이연 중인 인간 실사용 게이트** (실기기·유료 모델·외부 파일럿이 필요해 본 코드 스프린트 완료 후 사람이 수행):
- 기준선 멀티파일 PR 2건 실측 · UI/백엔드/의도적 실패 PR 3건 Proof Brief 판정 · 회의→화이트보드→Brief 완주 PR 2건 · Codex ACP 읽기 전용 반증 PR 2건 · 내부 도그푸딩 10 PR(`lsp_query` Kill Test 포함) · 외부 메인테이너 5명 파일럿 · macOS 실기기 서명·공증.

---

## 2. 실행 진행 표 (Wave 1 → Wave 3)

| 단계 | 수직 슬라이스 | 핵심 산출물 | 상태 |
|---|---|---|---|
| **Phase 0** | SSOT 통합 | `feat/harbor-glassbox-ade` 브랜치 및 단일 작업 계획 확정 | 완료 |
| **Wave 1A** | 수동 채팅 작업 진입점 · 부모 크럼 · PR 감시 출처 | 비확인(non-acknowledging) PR 상태 읽기 · 활동 바 변경 칩 확장 · 경로 바 부모 크럼(0-커밋 포함) · 서브세션 PR 상속 커밋/비교 구분 고지 · PR 감시 깨우기 출처 로그 | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 1B** | 로컬 외부 에디터 열기 | 메인 프레임 IPC 가드 + 클릭 시점 신뢰·실경로·`bindingId`·`copyGeneration` 재검증 + allowlist 고정 실행파일/argv(원본 폴백 금지) + Split-Button | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 1C** | 시각적 PR 코드 리뷰 가이드 | [Proof Brief의 리뷰 가이드](../specs/features/proof-brief.md#시각적-리뷰-가이드) · 호스트 검증 파일 연결·양쪽 파일 문맥 마스킹·호스트 계산 커버리지·비교별 신선도 | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 2A** | 스택 PR 계보 레일 & 자식 PR `base` 선택 | 선형 체인 기반 계보 레일(`unknown` 폴백 포함) + `pull-requests.md` 개정 · `OpenPullRequest` base 바인딩 · 복구·Brief·`consentFingerprint` 일괄 정렬 | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 2B** | 위임 출처 추적 · 질문 파일 첨부 · 2모델 `/compare` | 위임 `sourceTask/run/attempt` 영속화 · 부모 복귀 앵커 · 자식 응답 포인터 · `UserAnswers` 첨부(비공개 저장·공개 export 차단·headless 호환) · 2모델 병렬 서브세션→`/compare` | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 2C** | 증거 기반 정리(Settle) · 회수 후보 · 검색/입력 마감 | PR 머지·Brief 판정·부모 합치기 기반 파생 정리 + 이벤트 워터마크 복귀 · `removalPlan()` 읽기 전용 회수 후보 · `lastObservedBranch+copyGeneration` 검색 · 잔여 문자 한도 붙여넣기 자동 첨부(≤64 KiB) · 마스킹 진단→조사 초안 · 이벤트 기반 실행 중 미리보기(`live worktree`) · 재시작 복구 표시 | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 2D** | 투명한 컨텍스트 확장 | [명세](../specs/features/transparent-context.md): revision/hash 고정 `@thread`/`#PR` 칩(`request-inputs`·`ContextInspector` 제안 vs 실주입 분리) · 읽기 전용 곁질문(`/runs/explain` + `reply-citation`) · 프롬프트 보관함 · 다중 파일 비교 검색 | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 3A** | 사람↔에이전트 브라우저 제어권 인계 | Electron 미리보기 탭과 모델 Playwright 도구의 단일 격리 타깃 통합 · `SessionControl` 소유/epoch/drain/fresh snapshot · `AgentLanes` 사람 제어 구간 시각화 | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 3B** | 통합 공급자 추가 & opt-in ACP 카탈로그 발견 | `Connections` 단일 추가 대화상자 · 선택 시점 4상태(설치·인증·카탈로그·실행 가능) + `External agent unobserved area` 고지 · `probe.ts` 보존 + 별도 opt-in 카탈로그 발견(`Reported ≠ Applied`) | 완료 (Astra · Fable 승인 · 통합 완료) |
| **Wave 3C** | 공급자 인계 · CLI 대화 가져오기 · 사전 한도 | [공급자 인계와 읽기 전용 가져오기](../specs/features/provider-handoff-import.md) · [공급자가 보고한 한도 조회](../specs/features/model-connections.md#공급자가-보고한-한도) | 완료 (Astra · Fable 승인 · 통합 완료) |

---

## 3. 명시적 제외 (Cut List)

- **이미 Corral에 구현됨**: 파일 확인 완료(`reviewMarks.ts`), `.corral/` 신뢰 비교(`SharedConfigReview.tsx`), 답변 인용(`reply-citation.md`), `↑` 이전 요청 복원, 활동 밀도, 시점 포크, 같은 Run 내 `waiting_children`, 단축키 커스터마이징, 인라인 diff 코멘트.
- **글래스박스·보안·표면 예산 충돌**: 브라우저 쿠키 가져오기, 키 입력 오버레이 녹화(`browser-tab.md:463`), 정리 시 자동 서비스 종료(`browser-tab.md:171`), 도구 호출 숨기기/Zen 모드·자동 패널 열기·다음 프롬프트 제안, 중복 사이드바 Working/Settled 섹션.
- **로컬 우선 ADE 대비 과잉 인프라**: 클라우드 릴레이·다중 머신 부하분산·미푸시 워크트리 머신 인계·실시간 게스트 링크, 모바일 헤드리스 Chromium 스트리밍·푸시·Live Activities, 별도 TS 워크플로 엔진·일반 예약 실행·공개 웹훅, 모바일 기기 스트리밍·Simlock, MDM/GPO, 수 GB 로컬 TTS, 7개 CLI 로그 스크래핑 비용 허브, 8개 Git 호스트·10개 개별 CLI 전용 드라이버, 커스텀 CSS 주입·기본 브라우저 등록·Wayland WM 변조(SnapShot).

---

## 4. 완료·리뷰 게이트

- 모든 수직 슬라이스는 **명세 개정 → 실패하는 반례 테스트 → 최소 구현 → 결정적 검증(`pnpm lint`, `pnpm typecheck`, `pnpm contracts:check`, 관련 단위·통합·UI 테스트)**을 마친다.
- 기술·아키텍처·보안·성능 검수는 **Astra(Technical Reviewer)**가, UI/UX·시각 일관성 검수는 **Opus가 캡처한 스크린샷을 근거로 Fable(Visual Design Reviewer)**이 수행한다.
- 모든 Wave 통합 후 전체 `pnpm lint`, `pnpm typecheck`, `pnpm contracts:check`, 관련 테스트 스위트 통과 및 이 SSOT 문서의 최신 상태 반영으로 마감한다.
