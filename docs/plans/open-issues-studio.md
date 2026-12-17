# Studio 열린 이슈 개선

대상은 develop `d974e08`에서 보고된 열린 이슈 19건이다. 닫힌 이슈는 조사 대상에서 뺀다. 데이터 유실과 실행 설정을 먼저 다루고, 같은 코드에서 고쳐야 하는 경로를 이어서 확인한다. 각 단계에서 연결한 명세, 재현 테스트, 구현, 영향 범위 검증 순으로 진행한다.

| 순서 | 맥락과 이슈 | 명세 | 진행 |
|---|---|---|---|
| 1 | 초안 리비전 #461, 권한 반영과 전송 #476 | [작성창](../specs/features/composer-flow.md), [권한](../specs/features/permission-surface.md) | 구현 완료. 두 탭과 지연 저장 E2E 2건 통과. Hive DeepSeek에서 실제 실행 1건, 권한 일치, 저장본 복원 |
| 2 | PR 파일별 diff #459, 다음 페이지 복원 #463 | [PR](../specs/features/pull-requests.md), [패널](../specs/features/session-panel.md) | 완료. 파일과 목록 제한 분리, 저장 경로 복원, PR 관련 76건과 101개 파일의 로컬 Git·Chromium 검증 통과 |
| 3 | 곁질문 조합 #462, 포인터 #470, 비활성 명령 #477, 대상 이름 #472 | [컨텍스트](../specs/features/transparent-context.md), [작성창](../specs/features/composer-flow.md) | 완료. IME 재전달과 명령·포인터·대상 검증. Chromium과 실제 Fcitx5 한글 입력기, Cursor ACP Grok 4.7 응답 1회 및 설정 확인 |
| 4 | 첫 요청 중복 #466, 초안 탐색 #469 | [작업대](../specs/workbench.md), [API](../specs/api-contract.md) | 완료. 생성 응답 유실과 재시도, 탭 간 초안과 첨부 표시 확인. SQLite 마이그레이션과 API 계약 검사, DeepSeek 실제 재시도 1건 통과 |
| 5 | 세션 검토와 근거 #460 #467, 연결 PR #474 #471, 작업 위치 #475 | [상세](../specs/chat-widgets-contract.md), [패널](../specs/features/session-panel.md) | 완료. 현재 버전의 사용자 결정과 에이전트 판정 분리. 한영 부분 실패와 재시도, PR 지연 조회, 일반·감소 모션의 두 폭, 워크트리 전후를 Chromium에서 확인 |
| 6 | 실시간 Trace 초점 #464, 경계 라벨 #465 | [실행 기록](../specs/features/execution-monitor.md) | 완료. 호출과 작업 구간 초점 복귀, 역할과 눈금 배치. 관련 테스트 41건, Chromium 한영 320·390·1440px와 150% 확대, DeepSeek·Cursor ACP Grok 4.7 실제 실행 뒤 표시 확인 |
| 7 | 데모 복귀 #468, 폴더 연결 부분 실패 #473 | [데모](../specs/features/demo-release.md), [작업대](../specs/workbench.md) | 완료. 데모의 실제 버튼명과 대화 복원, 프로젝트 생성·폴더 연결 결과 분리. 단위 136건과 한영 390px 복귀·재시도·닫기·새로고침 등 브라우저 5건 통과 |
| 8 | 하단 도크 4건과 비교 화면 1건 | [하단 도크](../specs/features/session-panel.md#하단-도크), [작업대](../specs/workbench.md#전역-셸과-화면-틀), [비교](../specs/features/compare.md) | 완료. 도크가 배치에서 빠진 요소를 제외하고 창 높이에 따라 숨었다가 복원된다. 현재의 셸 메뉴와 비교 화면 탐색 서랍에서 검증했다. 도크 단위 35건과 기존 브라우저 실패 5건 모두 통과. |
| 9 | 통합 검증과 최종 범위 확인 | [테스트 운영](../guides/testing.md) | 필수 검사 준비. 첫 전체 검사의 단위 13,856건, 흐름 99건 통과. 확장 검사에서 발견한 Linux 붙여넣기와 기존 5건을 수정했다. 비활성 명령에서 커서 이동과 전체 선택을 추가 재현해 수정했다. 별도 설치 Chromium을 지정한 미리보기 2건과 두 탭·권한·PR 경계 조건 5건 통과. |

다음 단계는 최종 커밋의 로컬 PR 검사, 확장 검사와 흐름 장면, 열린 이슈 재확인과 증거 정리다.
