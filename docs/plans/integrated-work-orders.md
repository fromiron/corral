# Corral 통합 개선 작업 계획

이 문서는 2026-12-11 작업 인계 기록이다. 원래 검토 기준은 `fromiron/corral`의 `develop` 커밋 `125815c0434cb0f48bf2e960a7a31047b2972bac`이다. 후속 작업은 각 PR의 원격 브랜치에서 이어간다.

| 묶음 | 작업 | 상태 | 검증 및 다음 단계 |
| --- | --- | --- | --- |
| 0 | C0 공유 [API 계약](../specs/api-contract.md)과 [ACP 분류](../specs/features/acp-adapter.md) | [#413](https://github.com/fromiron/corral/pull/413) 병합 | 반례 5개 실패 후 통과, 계약 테스트 159개·스키마 일치·전체 타입 검사·린트 통과. Windows 작업 사본·Trace 대조 결과는 PR에 기록 |
| 1 | R0 [보호 경계](../specs/execution-and-safety.md), R1 [입력 예산](../specs/llm-runtime.md), A1 [비교 왕복](../specs/features/compare.md), B1 [판정과 근거](../specs/features/proof-brief.md) | [R0 #415](https://github.com/fromiron/corral/pull/415) `411f7393d` → [R1 #416](https://github.com/fromiron/corral/pull/416) `473ce0cb5` → [A1 #414](https://github.com/fromiron/corral/pull/414) `374072c77` 순서로 develop에 병합 | [B1 #417](https://github.com/fromiron/corral/pull/417)이 세 변경을 통합한다. 이 PR에서 실제 검사 분모와 390px 가이드, 미관측 근거의 한·영 스크린리더 문구를 확인하고 배치 1을 마감한다. |
| 2 | R2 [중단 복구](../specs/features/interrupted-work.md), R3 [시도 묶음](../specs/features/compare.md), A2A4 [세션](../specs/features/session-panel.md)·[작성](../specs/features/composer-flow.md), A3A5A6 [워크벤치와 적용](../specs/workbench.md) | [R2 #419](https://github.com/fromiron/corral/pull/419), [A2A4 #420](https://github.com/fromiron/corral/pull/420), [A3A5A6 #418](https://github.com/fromiron/corral/pull/418) 초안 | 다음 순서는 R2 검증과 병합, R3 착수다. 두 UI 초안은 독립 검증 가능 |
| 3 | R4 [회의 예산](../specs/features/meeting-whiteboard-plan.md), R5 [ACP 수명](../specs/features/acp-adapter.md), B2 [실행 근거](../specs/features/execution-monitor.md), PRC [회의 기록](../specs/features/meeting-whiteboard-plan.md)과 [용어](../specs/glossary.md) | 4개 모두 미착수 | 묶음 2의 스트림 복원·부작용 재실행 방지·적용 트리 검증 후 진행. B2는 R5의 원격 병합 이후 착수 |

## R1 입력 예산 추가 검증

`develop` `910e2ee`에 남아 있던 SDK 입력 예산 회귀를 별도 브랜치 `codex/wo-r1-context-follow-up`에서 수정했다. 같은 16K 프로필·256개 파일·실제 서버와 모의 모델에서 첫 턴은 8,000 입력 한도 안에 들어갔고(5,862 추정), 3턴의 체크포인트는 재시작 후 재요약 없이 쓰였다. 저장 승인이 없는 체크포인트와 단순 실행 내부 재시도는 분리했다. 이 후속 작업은 R2 중단 복구 PR과 별도로 검토한다.

## 다음 회차 시작점

| PR과 브랜치 | 확인한 동작 | 이어서 할 일 |
| --- | --- | --- |
| R2 [#419](https://github.com/fromiron/corral/pull/419) · `codex/wo-r2-stream-retry` · `109056022` | HTTP/SQLite와 Studio 스토어에서 늦은 첫 구독 `ABC`, 재연결 `ABCDE`를 복원했다. 400/404/422·효과 불확실·전송 전 종료는 자동 재실행을 막고 503은 복구했다. 집중 검사 19/19 | Coordinator 연결을 지시서의 15줄 이내로 정리한다. 동시 활성 호출 2개의 브라우저 복구와 최종 계약·전체 패키지 검사를 끝낸 후 병합한다. 기존 저장 스냅샷을 재사용한다. 이 초안에는 0097이 없다. |
| A2A4 [#420](https://github.com/fromiron/corral/pull/420) · `codex/wo-a2a4-session-intent` · `a4ca25463` | 수동 고정, 실행 종료 시 Join 재확인, 첨부만 있는 초안 보존을 포함해 반례 6개가 수정 전 실패했다. Windows 집중 검사 12/12, 분리한 Studio 타입 검사 통과 | 실제 서버에서 실행 1→2 자동 추종, 1 고정 이후 3으로 전환, 입력 중 Join 종료, 첨부 초안 재개, 네 진입점 Replay를 검증한다. 한·영, 1440/1080/390px, 키보드를 대조한다. |
| A3A5A6 [#418](https://github.com/fromiron/corral/pull/418) · `codex/wo-a3a5a6-workbench` | 한·영 Chromium에서 B 크루 초안, 빠른/전체 편집 Undo, 실행 중 보관 거절과 종료 뒤 보관·복원·초안 보존을 확인했다. 채팅/Review 양쪽에서 전체 워크트리 계획, 영수증 재조회, 원본 파일 세 개의 SHA-256, 외부 편집을 보존한 Revert를 확인했다. | 최종 develop과 결합한 헤드에서 Studio·서버 전체 및 공통 대조군을 실행한다. A2A4와 합칠 때 `newSessionDraft.ts`의 작성 초안과 크루 선택 조건을 둘 다 유지한다. 기존 직접 `/sessions/:id/review`는 패널이 닫힌 채 도착했던 경우가 있다. 실제로 검증한 진입은 명령 팔레트 → 변경 → Review다. |

위 초안들은 같은 통합 작업 사본 `a98977460`에서 분리했다. 공유 파일을 함께 확인할 수 있는 [통합 소스 체크포인트](https://github.com/fromiron/corral/tree/cd6415df592730a97f5f4a754d50967e1212967f)와 각 PR이 있다. 개별 PR 본문에는 검증 대상 커밋·결과·미검증 범위를 적었다. Linux 검증 환경은 Node 26.14.0, pnpm 12.26.0, Git 2.56.0이었다. 테스트 입력은 합성 데이터였고, 서버·SQLite·Git·디스크 동작은 실제 로컬 구현을 사용했다.

고정된 Node와 pnpm으로 `pnpm install --frozen-lockfile`을 실행한 뒤 각 브랜치에서 다음 명령으로 재개한다. `vitest --project`는 실제 테스트를 실행하는 저장소 진입점이다.

```sh
# R2
pnpm contracts:generate
pnpm contracts:check
pnpm exec vitest run --project adapter-pi --project core --project server
# A2A4
pnpm exec vitest run --project studio
# A3A5A6
pnpm exec vitest run --project studio --project server
pnpm --filter @corral/studio build
pnpm --filter @corral/studio exec playwright test --config playwright.extended.config.ts e2e/server/file-recovery.spec.ts --project=server --workers=1
# 각 브랜치 공통
pnpm lint
pnpm typecheck
```

R3는 요청 3건 중 시작 2건·거절 1건과 원래 실행↔이어진 실행을 같은 그룹에서 검증한다. 묶음 3에서는 R4의 메시지별 합산 예약, R5의 활동 중 프로세스 보존 및 증거 주체, B2의 중첩 호출 선택, PRC의 질문·답변 단일 이력과 회의·인계 용어가 남는다. 수락 검증에는 정상 적용·복원, 503 회복, 스트림 하단 고정, 단일/비교 검토 범위, 대화·초안 보존과 패키징된 Desktop 스모크를 포함한다.
