# Corral 명세

Corral은 명세 우선(spec-driven)으로 개발한다. **이 디렉터리가 제품의 단일 정본이다.** 동작을 바꾸려면 먼저 해당 명세를 고치고, 그 명세의 수용 기준을 실패하는 테스트로 만든 뒤 구현한다. 명세와 코드가 다르면 어느 쪽이 맞는지 사용자에게 확인한다. 명세에 맞추려고 테스트를 약화하거나 삭제하지 않는다.

모든 파일을 기본 컨텍스트로 읽지 않는다. 아래 표에서 이번 작업과 관련된 문서만 고른다.

## 어디를 읽을까

| 작업 | 문서 |
|---|---|
| 제품 범위·기본 흐름·비협상 항목 | [product.md](product.md), [constitution.md](constitution.md) |
| 제품·실행 제어·사용량·보안 상세 | [product-contract.md](product-contract.md) |
| 상태 소유·실행·취소·파일 효과 | [architecture.md](architecture.md), [execution-and-safety.md](execution-and-safety.md), [technical-design.md](technical-design.md) |
| 전역 GitHub 이슈·PR과 저장한 보기 | [features/github-work.md](features/github-work.md) |
| 프로젝트·세션·컴포저·편집기·Git·터미널 | [workbench.md](workbench.md) |
| 작업 사본 회수·자동 정리 설정 | [작업 사본 정리](features/worktree-cleanup.md) |
| 대화의 입력·전송·활동 바·응답 자리·튐 없는 본문 | [features/composer-flow.md](features/composer-flow.md), [features/presence.md](features/presence.md), [features/reply-citation.md](features/reply-citation.md) |
| 권한 칩·새 대화의 기본값·허용 근거·대화 동안 허용한 것·되돌릴 지점이 없는 호출 | [features/permission-surface.md](features/permission-surface.md) |
| 서버 재시작·일시 장애 뒤 이어지는 작업과 원래 실행의 기록 | [features/interrupted-work.md](features/interrupted-work.md) |
| 정해진 시각에 요청을 되풀이해 보내기와 회차 기록 | [features/scheduled-runs.md](features/scheduled-runs.md) |
| 작업 공간의 비용·토큰·한도 | [features/usage-overview.md](features/usage-overview.md) |
| 사용 한도로 실패한 요청을 한도가 풀린 뒤 다시 보내기 | [features/usage-limit-resend.md](features/usage-limit-resend.md) |
| 대화의 명령에 비밀 환경 변수 전달 | [features/secret-requests.md](features/secret-requests.md) |
| 공급자 인계·로컬 CLI 대화 가져오기 | [features/provider-handoff-import.md](features/provider-handoff-import.md) |
| 워크트리에서 갈라 나온 서브세션·목록의 가족·부모에 합치기 | [features/sub-sessions.md](features/sub-sessions.md) |
| 새 워크트리마다 한 번 도는 준비 명령·기다리는 요청·중지와 다시 준비 | [features/paddock-setup.md](features/paddock-setup.md) |
| 서버·CLI·데스크톱의 시작 실패 안내·손상된 설정과 DB·CLI 인자와 포트 | [features/startup-failures.md](features/startup-failures.md) |
| GitHub 풀 리퀘스트 열기·찾기·상태(gh)·공개 본문의 Corral 블록과 설정 | [features/pull-requests.md](features/pull-requests.md) |
| 대화·PR 참조 고정, 제안한 첨부와 실린 첨부, 읽기 전용 곁질문, 프롬프트 보관함, 비교 검색 | [features/transparent-context.md](features/transparent-context.md) |
| 세션 화면의 틀·패널의 탭·폭·서랍·주소와 기억·실행 조작의 자리 | [features/session-panel.md](features/session-panel.md) |
| 행·카드·탭의 오른쪽 버튼 메뉴, 여는 길과 시스템 메뉴가 남는 자리 | [features/context-menu.md](features/context-menu.md) |
| 변경 검토의 파일 목록을 실행별로 묶기 | [features/review-run-groups.md](features/review-run-groups.md) |
| 패널의 브라우저 탭·웹 페이지와 미리보기 페이지·브라우저 저장소·권한·내려받기 | [features/browser-tab.md](features/browser-tab.md) |
| 브라우저 탭의 주석·요소 고르기·스타일 바꿔 보기·모아 두기 | [features/browser-annotate.md](features/browser-annotate.md) |
| 어드바이저 역할과 조언 | [공통 어드바이저](features/shared-outrider.md), [자동 관찰](features/advisor.md) |
| 채팅 위젯·현황 카드·Todo·모델 생성 인터랙티브 미리보기 | [chat-widgets-contract.md](chat-widgets-contract.md), [격리 캔버스](features/interactive-canvas.md) |
| 실행 완료·실패와 새 확인 필요 항목의 앱 내 알림 | [features/in-app-notifications.md](features/in-app-notifications.md) |
| Desktop·명령·preview | [desktop-contract.md](desktop-contract.md) |
| 개인 하네스·Skill·MCP·확장 | [harness-contract.md](harness-contract.md), [ACP 에이전트 등록·대화 드라이버·권한 요청](features/acp-adapter.md) |
| 모델·추론·리소스 | [models-and-resources.md](models-and-resources.md) |
| 공급자 연결·자동 모델 목록·엔드포인트 모델 가져오기 | [features/model-connections.md](features/model-connections.md) |
| 관리형 LLM 요청·컨텍스트·캐시·정산 | [llm-runtime.md](llm-runtime.md) |
| 대화·회의의 공개 웹 검색과 출처 읽기 | [웹 검색](features/web-research.md) |
| HTTP·이벤트·스키마 | [api.md](api.md), [api-contract.md](api-contract.md) |
| 화면·코드 용어, 용어 설명 | [glossary.md](glossary.md), [features/term-hints.md](features/term-hints.md) |
| 팀 그래프의 노드·포트·상자·병렬·컴파일 규칙 | [features/team-graph.md](features/team-graph.md) |
| 팀 구성 보기·보기 탭·모의 시험, 에이전트 원본과 팀 사본, 스킬 목록과 역할의 스킬 선택, 역할의 외부 도구 선택, AI로 팀 만들기·편집 | [features/team-composition.md](features/team-composition.md), [features/agent-library.md](features/agent-library.md), [features/skill-library.md](features/skill-library.md), [features/role-tools.md](features/role-tools.md), [features/team-assistant.md](features/team-assistant.md) |
| 목표 설정·회차별 근거와 판정·이어가기·복구 및 중지 | [대화 목표](features/conversation-goal.md) |
| 함께 싣는 스킬 묶음과 에이전트, 그 파일 형식(Agent Skills·Markdown 에이전트)과 설치 | [features/builtin-crew.md](features/builtin-crew.md) |
| 회의 블라인드 응답·화이트보드·실행 계획 | [회의와 실행 계획](features/meeting-whiteboard-plan.md) |
| Git 프로젝트의 공유 설정과 신뢰 | [Shared config / .corral/](features/repo-config.md) |
| 하네스 변경 제안과 회귀 평가 | [Harness diff & regression evals](features/harness-diff.md) |
| 코드 구조 탐색과 품질 규칙 | [코드 탐색](features/code-intelligence.md) |
| 검토 근거와 Base·Head 비교 | [Proof Brief](features/proof-brief.md) |
| 기능별 수용 기준 | [features/](features/): [팀 편집기](features/canvas.md), [팀 그래프](features/team-graph.md), [포크와 중단점](features/fork-and-breakpoints.md), [실행 비교](features/compare.md), [요청에 실린 것](features/request-inputs.md), [기준과 검토·조언](features/criteria-links.md), [실행 통계](features/run-stats.md), [실행 제어](features/reins.md), [실행 기록 관찰](features/execution-monitor.md), [대화 입력 흐름](features/composer-flow.md), [세션 패널](features/session-panel.md), [위임이 보이는 순간](features/delegation-view.md), [브라우저 탭](features/browser-tab.md), [브라우저 주석](features/browser-annotate.md), [표시 상태](features/presence.md), [답변 인용](features/reply-citation.md), [투명한 컨텍스트 확장](features/transparent-context.md), [어드바이저](features/advisor.md), [확인 필요](features/inbox.md), [한도 뒤 다시 보내기](features/usage-limit-resend.md), [서브세션](features/sub-sessions.md), [준비 명령](features/paddock-setup.md), [시작 실패](features/startup-failures.md), [풀 리퀘스트](features/pull-requests.md), [세션 증거 요약](features/session-evidence.md), [변경 검토의 실행별 묶음](features/review-run-groups.md), [화면 테마](features/themes.md), [오른쪽 버튼 메뉴](features/context-menu.md), [모델 연결](features/model-connections.md), [라이브러리](features/library.md), [파일 경로 검색](features/file-search.md), [로컬 AI](features/local-intelligence.md), [프로젝트 대화 회상](features/session-recall.md), [demo-release](features/demo-release.md), [시나리오 원문](features/mvp.feature) |
| 디자인 토큰·공용 컴포넌트 | [DESIGN.md](../../DESIGN.md) |
| 모델 연결·출시·평가 사용법 | [guides/](../guides/) |

## 작업 순서

1. 관련 명세를 읽는다. 없으면 [features/_template.md](features/_template.md)로 기능 명세를 먼저 쓴다.
2. 명세를 바꾼다. 사용자가 확정한 목표가 바뀐 경우가 아니면 비협상 항목([constitution.md](constitution.md))을 약화하지 않는다.
3. 새 동작과 데이터·권한·취소 경계의 대표 반례를 테스트로 쓰고 실패를 확인한다.
4. 최소 구현으로 통과시킨다. 관련 lint·typecheck·테스트를 실행한다.
5. 계약 타입을 바꿨다면 `pnpm contracts:check`를 실행한다.

## 명세 작성 원칙

- 명세는 **현재 동작**만 쓴다. 변경 이력, 승인 과정, 구현 일정, 검증 기록은 쓰지 않는다. 이력은 Git이 가진다.
- 계약은 한 곳에만 쓴다. 다른 문서는 링크한다.
- 접수·적용·전달·종료처럼 서로 다른 사실은 다른 이름으로 쓴다. 구현하지 않은 것은 구현했다고 쓰지 않는다.
- 코드가 정본인 부분(타입, 생성 스키마, 메시지 문구)은 위치만 적는다.
