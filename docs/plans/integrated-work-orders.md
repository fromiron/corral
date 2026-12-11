# Corral 통합 개선 작업 계획

이 문서는 2026-12-11 작업 인계 기록이다. 원래 검토 기준은 `fromiron/corral`의 `develop` 커밋 `125815c0434cb0f48bf2e960a7a31047b2972bac`이다. 후속 작업은 각 PR의 원격 브랜치에서 이어간다.

| 묶음 | 작업 | 상태 | 검증 및 다음 단계 |
| --- | --- | --- | --- |
| 0 | C0 공유 [API 계약](../specs/api-contract.md)과 [ACP 분류](../specs/features/acp-adapter.md) | [#413](https://github.com/fromiron/corral/pull/413) 병합 | 반례 5개 실패 후 통과, 계약 테스트 159개·스키마 일치·전체 타입 검사·린트 통과. Windows 작업 사본·Trace 대조 결과는 PR에 기록 |
| 1 | R0 [보호 경계](../specs/execution-and-safety.md), R1 [입력 예산](../specs/llm-runtime.md), A1 [비교 왕복](../specs/features/compare.md), B1 [판정과 근거](../specs/features/proof-brief.md) | [R0 #415](https://github.com/fromiron/corral/pull/415) `411f7393d` → [R1 #416](https://github.com/fromiron/corral/pull/416) `473ce0cb5` → [A1 #414](https://github.com/fromiron/corral/pull/414) `374072c77` → [B1 #417](https://github.com/fromiron/corral/pull/417) `910e2eedd` 순서로 develop에 병합 | B1 최종 검증 커밋 `95c8ef583`과 병합 트리 일치. core·React·Studio 9,451/9,451, 관련 서버 142/142 및 Windows 390px 한글 리뷰 가이드 통과. R0 전체 중 시간 초과 1건의 단독 7/7 결과와 B1 전후에 재현된 Windows 추가 검사의 실패는 각 PR에 기록했다. |
| 2 | R2 [중단 복구](../specs/features/interrupted-work.md), R3 [시도 묶음](../specs/features/compare.md), A2A4 [세션](../specs/features/session-panel.md)·[작성](../specs/features/composer-flow.md), A3A5A6 [워크벤치와 적용](../specs/workbench.md) | [R2 #419](https://github.com/fromiron/corral/pull/419), [A2A4 #420](https://github.com/fromiron/corral/pull/420), [A3A5A6 #418](https://github.com/fromiron/corral/pull/418) develop 병합. [R3 #422](https://github.com/fromiron/corral/pull/422) develop 병합 | R3: 부분 거절과 이어진 실행의 원본 증거를 실제 서버 재시작 및 Chromium으로 확인했다. R2 병합 당시의 미검증 14개는 [#419](https://github.com/fromiron/corral/pull/419)에 별도로 남아 있다. |
| 3 | R4 [회의 예산](../specs/features/meeting-whiteboard-plan.md), R5 [ACP 수명](../specs/features/acp-adapter.md), B2 [실행 근거](../specs/features/execution-monitor.md), PRC [회의 기록](../specs/features/meeting-whiteboard-plan.md)과 [용어](../specs/glossary.md) | R4 구현·검토 중 | 회의 예산은 아래 실측 결과 참조. R5와 PRC는 별도 검증하고, B2는 R5의 원격 병합 이후 착수 |

## R5 ACP 수명과 관측

[#422](https://github.com/fromiron/corral/pull/422) 병합본 `0d1610081`을 기준으로 15분 유휴 회수, 등록 해제 시 활성 요청 보존, 대화 삭제와 서버 종료 정리, 시작 지연·중단·취소·도구 실패·권한 거절의 구별을 [ACP 명세](../specs/features/acp-adapter.md)에 반영했다. 로컬 에이전트와 SQLite로 회수 후 세션 재개 및 저장된 보고 횟수를 확인했다. 호스트가 직접 확인한 기록과 에이전트가 보고한 호출은 합산하지 않는다. B2의 호출 상세와 선택 동작은 이 변경의 병합 이후에 진행한다.

## R1 입력 예산 추가 검증

`develop` `910e2ee`에 남아 있던 SDK 입력 예산 회귀를 별도 브랜치 `codex/wo-r1-context-follow-up`에서 수정했다. 같은 16K 프로필·256개 파일·실제 서버와 모의 모델에서 첫 턴은 8,000 입력 한도 안에 들어갔고(5,862 추정), 3턴의 체크포인트는 재시작 후 재요약 없이 쓰였다. 저장 승인이 없는 체크포인트와 단순 실행 내부 재시도는 분리했다. 이 후속 작업은 R2 중단 복구와 분리한 [PR #421](https://github.com/fromiron/corral/pull/421)이며, #418을 포함한 develop `7162837` 위에서 검증한다. 기존 재현 수치와 최종 통합 검사 결과는 PR 본문에 구분해서 남긴다.

## 앞선 초안의 인계 기록

| PR과 브랜치 | 확인한 동작 | 이어서 할 일 |
| --- | --- | --- |
| R2 [#419](https://github.com/fromiron/corral/pull/419) · `codex/wo-r2-stream-retry` · `109056022` | HTTP/SQLite와 Studio 스토어에서 늦은 첫 구독 `ABC`, 재연결 `ABCDE`를 복원했다. 400/404/422·효과 불확실·전송 전 종료는 자동 재실행을 막고 503은 복구했다. 집중 검사 19/19 | Coordinator 연결을 지시서의 15줄 이내로 정리한다. 동시 활성 호출 2개의 브라우저 복구와 최종 계약·전체 패키지 검사를 끝낸 후 병합한다. 기존 저장 스냅샷을 재사용한다. 이 초안에는 0097이 없다. |
| A2A4 [#420](https://github.com/fromiron/corral/pull/420) · `codex/wo-a2a4-session-intent` | 이전 반례 6건에 더해 390px 대화 자식 링크의 상세에서 ‘실행 재생’이 보이지 않는 문제를 한·영 Chromium으로 재현했다. 자식 작업·그래프의 원래 위치와 재생 버튼 포커스까지 복구한다. | 로컬 HTTP/SQLite 및 Chromium 8건 통과: 실행 자동 추종→명시 고정→복귀, Join 작성 중 종료·새 실행·새로고침, 첨부만 있는 초안, 실행 0건 직접·팔레트, 한·영 자식 링크·그래프(390px)·트레이스(1440px)·단독 실행(1080px)의 키보드 재생. 컴포저 전체 160건 통과. 실제 공급자 미사용. |
| A3A5A6 [#418](https://github.com/fromiron/corral/pull/418) · `codex/wo-a3a5a6-workbench` | 한·영 Chromium에서 B 크루 초안, 빠른/전체 편집 Undo, 실행 중 보관 거절과 종료 뒤 보관·복원·초안 보존을 확인했다. 채팅/Review 양쪽에서 전체 워크트리 계획, 영수증 재조회, 원본 파일 세 개의 SHA-256, 외부 편집을 보존한 Revert를 확인했다. | 최종 develop과 결합한 헤드에서 Studio·서버 전체 및 공통 대조군을 실행한다. A2A4와 합칠 때 `newSessionDraft.ts`의 작성 초안과 크루 선택 조건을 둘 다 유지한다. 기존 직접 `/sessions/:id/review`는 패널이 닫힌 채 도착했던 경우가 있다. 실제로 검증한 진입은 명령 팔레트 → 변경 → Review다. |

위 초안들은 같은 통합 작업 사본 `a98977460`에서 분리했다. [세 초안과 최종 B1을 함께 담은 통합 소스](https://github.com/fromiron/corral/tree/1121ca7689bbd91d5057b0b23bcba5256370f17c)에서 공유 파일을 대조할 수 있다. 개별 PR 본문에는 검증 대상 커밋·결과·미검증 범위를 적었다. Linux 검증 환경은 Node 26.14.0, pnpm 12.26.0, Git 2.56.0이었다. 테스트 입력은 합성 데이터였고, 서버·SQLite·Git·디스크 동작은 실제 로컬 구현을 사용했다.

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

R3 검토 브랜치에서는 3건 중 시작 2건·거절 1건을 원래 대화의 같은 그룹으로 다시 열고, 서버 재시작 뒤에도 원래 실행과 이어진 실행을 구분한다. 부분·전체 거절과 원본 근거 보존은 [시도 묶음 명세](../specs/features/compare.md)에 연결했다. 묶음 3에서는 R4의 메시지별 합산 예약, R5의 활동 중 프로세스 보존 및 증거 주체, B2의 중첩 호출 선택, PRC의 질문·답변 단일 이력과 회의·인계 용어가 남는다. 수락 검증에는 정상 적용·복원, 503 회복, 스트림 하단 고정, 단일/비교 검토 범위, 대화·초안 보존과 패키징된 Desktop 스모크를 포함한다.

## R4 회의 호출 예산

`develop` `0d1610081`을 기준으로 `codex/wo-r4-meeting-budget`에서 [회의 예산](../specs/features/meeting-whiteboard-plan.md)을 검증했다. 합성 회의에서 총 4회로 제한해도 18회 호출되던 멘션 연쇄는 4회에서, 동시 1회로 제한해도 2회가 겹치던 요청은 1회에서 멈췄다. 참여자와 비서의 503 재시도도 같은 예산에서 차감하며, 두 SQLite 연결과 재시작에서 잔여량을 확인했다. 중단 안내에서 화이트보드로 이동해도 다음 발언 초안은 남는다. 실제 유료 모델이나 패키징된 Desktop의 검증 결과는 아니다.
