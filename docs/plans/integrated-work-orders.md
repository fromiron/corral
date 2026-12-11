# Corral 통합 개선 작업 계획

기준은 `fromiron/corral`의 `develop` 커밋 `125815c0434cb0f48bf2e960a7a31047b2972bac`이다. 각 묶음에 착수할 때 원격 기준과 관련 코드 위치를 다시 확인한다.

| 묶음 | 작업 | 상태 | 검증 및 다음 단계 |
| --- | --- | --- | --- |
| 0 | C0 공유 [API 계약](../specs/api-contract.md)과 [ACP 분류](../specs/features/acp-adapter.md) | [#413](https://github.com/fromiron/corral/pull/413) 병합 | 반례 5개 실패 후 통과, 계약 테스트 159개·스키마 일치·전체 타입 검사·린트 통과. Windows 작업 사본·Trace 대조 결과는 PR에 기록 |
| 1 | R0 [보호 경계](../specs/execution-and-safety.md), R1 [입력 예산](../specs/llm-runtime.md), A1 [비교 왕복](../specs/features/compare.md), B1 [판정과 근거](../specs/features/proof-brief.md) | `9167f974` 기준 구현·로컬 통합. [R0 #415](https://github.com/fromiron/corral/pull/415), [R1 #416](https://github.com/fromiron/corral/pull/416), [A1 #414](https://github.com/fromiron/corral/pull/414), [B1 #417](https://github.com/fromiron/corral/pull/417) | 확인 전 파일 유지·확인 후 사본 제거, 16K 17턴, 검토 범위별 왕복, 동일 후보 슬롯 보호, 실제 검사 분모와 가이드 복원을 확인했다. 전체 패키지 결과와 원격 병합은 각 PR에 기록한다. R0부터 병합한다. |
| 2 | R2 [중단 복구](../specs/features/interrupted-work.md), R3 [시도 묶음](../specs/features/compare.md), A2A4 [세션](../specs/features/session-panel.md)·[작성](../specs/features/composer-flow.md), A3A5A6 [워크벤치와 적용](../specs/workbench.md) | 독립 작업 R2·A2A4·A3A5A6 착수. 원격 `develop` 기준 `9167f974`, 묶음 1의 로컬 통합 코드 `be78a1434` | R2 원격 병합 뒤 R3 착수. 재구독·재시도, 초안 보존, 적용·복원 결과 확인 |
| 3 | R4 [회의 예산](../specs/features/meeting-whiteboard-plan.md), R5 [ACP 수명](../specs/features/acp-adapter.md), B2 [실행 근거](../specs/features/execution-monitor.md), PRC [회의 기록](../specs/features/meeting-whiteboard-plan.md)과 [용어](../specs/glossary.md) | 대기 | R5 병합 뒤 B2 착수. 전체 테스트와 브라우저·데스크톱 회귀 확인 |

증빙에는 기준 커밋, 시작 위치, 조작, 서버·SQLite·디스크에서 확인한 효과, 복귀한 위치와 남은 선택을 기록한다. 화면 변경은 한국어와 영어, 너비 1440·1080·390 및 키보드 이동으로 확인한다. 실사용 공급자와 기기의 검증 범위는 각각 기록한다.
