# Corral 작업 계획 (SSOT): 사람을 덜 부르고, 끝난 결과를 본다

Corral은 사람을 적게 부르지만 에이전트가 한 일과 만든 결과는 모두 보이는 글래스박스다. 사람은 중간에 끼어들기보다 끝난 결과를 전후로 비교해 판단한다. 이 계획은 그 자세로 옮겨 가는 일의 단계, 진행, 잠긴 계약, 디자인 결정, 리뷰 결과를 한곳에 둔다.

동작의 정본은 [docs/specs](../specs/README.md)다. 각 항목은 **명세 개정 → 실패하는 반례 테스트 → 최소 구현 → 결정적 검증** 순서를 따른다. 항목의 명세가 병합되면 이 문서의 세부는 명세 링크로 바꾸고, 모든 단계가 끝나면 이 문서를 지운다.

항목의 까닭과 근거(Harbor와 Corral의 파일·줄)는 승인된 개선 계획에 있다: `/home/bell/Toys/corral/ux-flows/compare/4-improvement-plan.md` (추적하지 않는 파일이라 절대 경로로 읽는다. 버그 목록은 같은 폴더의 `3-corral-bugs.md`). 이 문서는 그 계획을 다시 쓰지 않는다.

## 0. 규율

### 소유자 결정 (2026-12-09)

- 승인된 개선 계획 전체를 실행한다: A단계(사람을 덜 부른다) → 0단계(버그) → 1 → 2 → 3 → 4 → 5.
- Harbor 방식으로 한다: 예약 실행(5-1), PR의 새 리뷰·댓글에 에이전트 깨우기(4-5), 응답에서 대화 가르기(2-1), 합쳐진 worktree 정리(4-2), 서버 재시작 뒤 자동 이어 가기(3-1).
- 명세가 그렇게 적혀 있다는 것은 사람을 덜 부르는 Harbor 동작을 미룰 까닭이 아니다. 명세를 먼저 고친다.
- [harbor-phase1-2.md](harbor-phase1-2.md)의 "영구 제외" 가운데 **서버 크래시 자동 재개**와 **일반 예약**은 이 결정으로 뒤집혔다. 나머지 제외는 그대로다.
- Harbor(`~/Toys/harbor-run`, 읽기 전용 사본)의 소스는 소유자의 것이며 그대로 복사·재사용·개조해 Corral에 넣어도 된다. 넣을 때 호환성·의존성·구조 일관성을 확인하고, UI는 Harbor의 모양이 아니라 Corral의 디자인 언어로 맞춘다.

### 역할

| 역할 | 맡는 것 |
|---|---|
| 조율(주 세션) | 구조, 공유 계약, 작업 분해, 디자인 시스템 정본, UX 방향, 충돌 해결, 최종 수락. 이 문서를 고치는 유일한 주체 |
| UI/UX (지속 스레드 1개) | 화면과 경험: 토큰, 레이아웃, 컴포넌트, 상호작용, 모션, 로딩·빈·오류 상태, 브라우저 실측 검증 |
| 구현 작업자 | 백엔드, API, 상태 기계, 데이터 훅, 스키마, 비즈니스 로직, 자동 테스트. UI/UX 결정을 스스로 바꾸지 않는다 |
| 리뷰어 1 (지속) | 구조, 정확성, 보안, 성능, 유지보수성, 경계 사례. 읽기 전용 |
| 리뷰어 2 (지속) | 제품 품질, UI/UX, 디자인 언어 정합, 시각 일관성, 사용성, 만듦새. 읽기 전용 |

고침은 언제나 원래 구현 주체가 한다. 리뷰어는 파일을 바꾸지 않는다.

### 전 항목 공통

1. **단일 확정자.** Task 완료·사용량·권한 판정은 Coordinator 명령 경로로만 확정한다. 취소와 패치는 현재 attempt·scope·revision을 확인한다.
2. **보이는 것은 줄이지 않는다.** 묻지 않고 넘어간 일은 무엇이 어떤 근거로 허용됐는지 기록되고 화면에 보인다.
3. **주석 없음.** 설명 주석, TODO/FIXME, 주석 처리한 코드, 죽은 코드를 새로 넣지 않고, 건드린 곳과 가져온 Harbor 코드에서 지운다. 법적 머리말과 도구 지시문만 남긴다. 까닭과 불변식은 이 문서와 테스트에 둔다. `tools/lint`의 주석·effect 기준선은 오르지 않는다.
4. **마이그레이션·호환 층 없음.** 개발 중이므로 낡은 데이터·형식은 지운다. 새 테이블·열을 더하는 스키마 단계만 쓴다.
5. **외부 호출·시간·ID 주입.** 일반 테스트는 네트워크와 유료 모델 없이 통과한다.
6. **화면 문구는 en·ko 둘 다.** 용어는 [glossary.md](../specs/glossary.md)를 따른다(크루, 워크트리, 하네스, 레인즈, 아웃라이더).
7. **핫스폿 직렬 통합.** `packages/core/src/coordinator.ts`, `packages/core/src/runner.ts`, `apps/server/src/files/service.ts`, `packages/storage-sqlite` 스키마 단계, `packages/contracts/generated/`, `packages/react/src/messages/{en,ko}.json`, `tools/lint/*.baseline.json`. 스키마 단계 번호는 아래 표에서 미리 받는다. 메시지 파일은 UI/UX 스레드만 고친다.
8. **Git.** 작업자는 자기 worktree의 자기 브랜치에 커밋한다. push·PR·`git stash`(worktree끼리 공유된다)·`git reset --hard`를 쓰지 않는다. 통합 브랜치는 `feat/finished-state`이며 조율이 합친다.
9. **E2E.** 작업 중에는 건드린 스펙 파일만, 한 번에 하나씩 돌린다. 전체 E2E는 맨 끝에 조율이 한 번 돌린다.

### 디자인 시스템 정본

[DESIGN.md](../../DESIGN.md)와 `@corral/react/components`(킷)가 정본이다. 킷 컴포넌트를 그대로 쓰고, 다음으로 조합하고, 둘로 안 될 때만 그 경계 안에서 더한다. `apps/server/resources/builtin/design/skills/`의 leeskill을 읽고 따르되 킷과 다르면 킷을 따른다(킷의 애니메이션은 지키고, `review-motion`에서는 일관성과 reduced motion만 가져온다).

- 레이아웃이 뜻을 말한다. 설명 문장과 캡션을 더하지 않는다. 한 화면에 같은 이름·상태는 한 번만 나온다.
- 대화 입력 영역의 조작은 칩 크기다. 기본 Button 여백을 쓰지 않는다.
- 빈 화면은 Corral의 목소리로 쓴 제목 한 줄이다. 둘째 줄이 없다.
- 엔지니어가 만든 듯한 스키마형 폼을 두지 않는다. 시각 선택은 미리보기로 보인다.
- 새 사이드바 주 메뉴, 전역 토스트, 자동 패널 열기를 더하지 않는다.

채점 기준 넷: (1) 디자인 품질: 분위기·색·타이포·레이아웃이 Corral의 언어로 하나를 이룬다. (2) 독창성: 흔한 템플릿과 AI식 상투가 아니라 의도한 만듦새. (3) 만듦새: 타이포 위계, 간격 일관성, 색 조화, 대비. (4) 기능: 주 동작이 분명하고 일이 힘들이지 않고 끝난다.

### UX 재량

DESIGN.md와 개선 계획의 `## 고르는 기준`은 출발선이다. 구현이나 브라우저 검증에서 UX가 나쁘고 더 나은 길이 분명하면 조율과 UI/UX 스레드가 바꿀 수 있다. 재량은 디자인과 상호작용 결정에만 미친다. 기능 요구, 구조 불변식, 공유 계약은 조율의 승인이 먼저다. 바꾼 것은 모두 [4. UX 재량 기록](#4-ux-재량-기록)에 적는다.

## 1. 진행 표

### 묶음 1 (먼저 만들 묶음)

| ID | 항목 | 주체 | 고칠 명세 | 의존 | 상태 |
|---|---|---|---|---|---|
| M1-1 | 사람을 부른 횟수 재기(신뢰한 워크트리 / 원본 폴더 직접 / 새 프로젝트) | 작업자 P | (테스트 지표) | 없음 | 병합됨 |
| M1-2a | A-1 워크트리 대화: 기본 권한 "자동", 대화별 기억, 서버가 푸는 기본값, 허용 근거 기록 | 작업자 P | `execution-and-safety.md`, `product-contract.md`, `api-contract.md`, `features/composer-flow.md` | M1-1 | 리뷰 지적 1·2·3·4·9·10 고침, 병합됨, 재확인 중 |
| M1-2b | A-1 화면: 권한 칩이 대화의 값을 따름, 도구 행의 허용 근거 표시, 기본값 설정 | UI/UX | `features/composer-flow.md`, `features/execution-monitor.md` | M1-2a 계약 | 대기 |
| M1-3 | A-7 실행 하나를 확인 없이 멈춤(전체 중지는 확인 유지) | UI/UX | `features/session-panel.md`, `features/delegation-view.md` | 없음 | 병합됨, 리뷰 중 |
| M1-4a | B14 프로젝트별 Git 작성자 기억(저장·API·데이터 훅) | 작업자 G | `workbench.md` | 없음 | 리뷰 지적 7·8 고침, 병합됨, 재확인 대기 |
| M1-4b | B03·B04 합치기·리베이스 검토 화면의 작성자 입력 | UI/UX | `workbench.md`, `features/sub-sessions.md` | M1-4a | 진행 중 |
| M1-5 | B01·B02 모델 없는 재현 테스트와 고침 | 작업자 F | `features/fork-and-breakpoints.md` | 없음 | 리뷰 지적 5·6 고침, 병합됨, 재확인 대기 |
| M1-6 | 영역 순환(F6)과 이전·다음 대화 단축키 | UI/UX | `features/session-panel.md`, `workbench.md` | 없음 | 병합됨, 리뷰 중 |
| M1-7 | 파일 끌어놓기와 이미지 붙여넣기 | UI/UX | `features/composer-flow.md`, `features/request-inputs.md` | 없음 | 병합됨, 리뷰 중 |
| M1-8 | "올리기" 꺼내기 | UI/UX | `workbench.md` | 없음 | 진행 중 |
| M1-9 | 검색 대화상자·단축키와 대화 안 찾기 | UI/UX | `workbench.md`, `features/transparent-context.md` | 없음 | 대기 |

### 뒤 묶음 (묶음 1이 리뷰를 통과한 뒤 분해한다)

| 묶음 | 항목 |
|---|---|
| 2 | A-2 이 대화 동안 허용, A-3 신뢰 한 겹, A-6 확인 필요 줄이기, A-1 원본 폴더 직접 모드 |
| 3 | A-4 `/goal`, A-5 결과 묶음의 한 번에 승인·적용, A-8 크루 흐름의 기본 길(설계 먼저) |
| 4 | 0단계의 남은 버그 |
| 5 | 1단계의 남은 항목 |
| 6 | 2단계 대화 고치기 |
| 7 | 3단계 끊긴 곳 잇기 |
| 8 | 4단계 워크트리·Git·PR |
| 9 | 5단계 예약·원격·업데이트 |

### 0단계에서 먼저 시작한 것

묶음 1의 화면 작업이 도는 동안, 권한·포크·Git 작성자와 겹치지 않는 버그의 서버 쪽을 먼저 한다.

| ID | 항목 | 주체 | 상태 |
|---|---|---|---|
| S0-E | B06·B07·B27·B28·B29·B30·B31의 서버 쪽: 영어 문장과 내부 ID 대신 계약 오류 코드 | 작업자 E | 병합됨, 리뷰 대기 |
| S0-E 화면 | 위 코드의 문구(en·ko)와 다음 행동 | UI/UX | 대기 |
| S0-R | 화면 첫 묶음이 드러낸 서버 쪽: `restart_task`의 지시를 선택 항목으로(한 번에 다시 시작), 실행 하나의 취소 영수증이 그 실행을 가리키게, 대화를 빠르게 넘길 때의 429 | 작업자 E | 진행 중 |

### 스키마 단계 번호

| 번호 | 받은 곳 |
|---|---|
| 0069 | 작업자 P (M1-2a) |
| 0070 | 작업자 G (M1-4a) |

## 2. 파일 소유 (묶음 1)

| 주체 | 고칠 수 있는 곳 |
|---|---|
| 작업자 P | `packages/contracts/**`(권한·`tool.authorized`), `packages/core/src/tool-policy.ts`, `run-store.ts`와 `history.ts`의 권한 필드, `packages/client`의 권한·설정 메서드, `coordinator.ts`의 권한 판정·Run 스냅샷 부분, `packages/storage-sqlite`(0069), `apps/server/src`의 세션·프로젝트·개인 설정 경로, `packages/cli`, 권한 명세. `apps/studio`에는 새 데이터 훅 파일만 더한다 |
| 작업자 F | `packages/core/src/fork.ts`, `coordinator.ts`의 되살리기 문지기와 가지·포크 받아들이기, 서버의 복구 연결(`apps/server/src/app.ts`의 복구 콜백, `packages/adapter-pi/src/worker-leases.ts`), `apps/studio/src/pages/run/RunPage.tsx`의 다시 실행 요청 조립(모양은 그대로), 포크 명세 |
| 작업자 G | `apps/server/src/files/user-git-*.ts`와 그 경로, `files/service.ts`의 `changeGit`·`changeAdvancedGit` 안 작성자 연결, `packages/client`의 작성자 메서드, `packages/storage-sqlite`(0070), 작성자 계약, `apps/studio`의 새 데이터 훅 파일 |
| UI/UX | `apps/studio/src`의 화면 코드, `packages/react/src`, 메시지 파일, `tools/lint` 기준선, 화면 명세 |

겹치는 파일을 고쳐야 하면 고치지 말고 보고한다.

## 3. 잠긴 계약

### A-1 (M1-2a) 불변식

구현 전에 잠근 것. 타입 이름과 저장 모양은 작업자 P가 정해 보고하고, 조율이 여기에 옮겨 잠근 뒤 M1-2b가 시작한다.

1. 사람이 고르는 모드는 그대로 다섯이다: 기본 정책, `ask`, `accept_edits`, `accept_checks`, `auto`. 지금 "기본 정책"은 전송에서 값 없음으로 나가는데, 값 없음은 이제 "서버가 푼다"는 뜻이므로 "기본 정책"은 전송에서 제 이름을 가진 값이 된다. 기억된 선택을 지우는 것과 "기본 정책"을 고르는 것은 다른 동작이다.
2. 기본값은 서버가 푼다. 순서: 요청에 실린 값 → 대화에 기억된 값 → 프로젝트 기본값 → 개인 기본값 → 내장 기본값. 내장 기본값이 `auto`인 것은 **신뢰한 프로젝트의 보통 워크트리 대화**뿐이다. 신뢰하지 않은 폴더, 남의 PR을 연 검토 세션과 거기서 갈라 나온 사본(서브세션, 비교의 가지), 원본 폴더 직접 모드, 세션 없는 시작(CLI)은 지금의 "값 없음" 동작을 지킨다. 프로젝트 기본값과 개인 기본값도 그 대화에만 적용되고, 나머지 종류는 요청에 실린 값이나 그 대화에 기억된 값이 없으면 기본값을 보지 않는다. 종류별 규칙은 풀이 코드의 표 하나에 두고 종류마다 테스트한다. 화면은 첫 전송 전에도 서버가 푼 값과 그 출처를 읽을 수 있다.
3. 실제 시작 경로 넷(작성창, 서버 대기열, 비교, CLI)이 모두 같은 풀이와 같은 출처 기록을 지난다. 클라이언트가 기본값을 스스로 정하지 않는다. 비교는 부모의 선택을 한 번 풀어 두 가지에 같이 쓰고, 한쪽만 다시 시도해도 그 값을 지킨다. 화면에 보인 기본값이나 다시 재생된 대기열 항목은 기억된 선택이 되지 않는다.
4. 푼 값과 그 출처는 Run이 받아들여질 때 스냅샷에 얼린다. 그 뒤 설정이 바뀌어도 같은 명령의 재시도는 같은 결과와 같은 출처를 돌려준다. 이어 가기, 요청 다시 실행, 단계부터 다시 실행은 원래 Run의 정책(옛 "값 없음" 동작 포함)을 지키되 지금 대상의 신뢰와 능력은 다시 확인한다. 앞선 승인은 원래 Run에 묶여 있다. 보관 기록을 왕복하고 다시 재생해도 기록된 근거가 그대로다.
5. 사람이 작성창에서 고른 값은 그 대화에 남는다. 보낸 뒤에도, 다시 불러온 뒤에도 되돌아가지 않는다.
6. 모드의 뜻은 출처에 따라 달라지지 않는다. 내장 기본값으로 온 `auto`와 사람이 고른 `auto`는 같게 동작한다. `auto`에서도 정책의 `ask`·`deny` 규칙은 그대로 묻고 막는다(등록된 서비스가 명령의 마지막 인자로 풀리는 경우 포함). 미리보기·이미지 생성의 기본 물음은 `auto`가 아닌 모드에만 남는다.
7. 승인 없이 내보낸 도구 호출마다, 내보내기를 허락한 바로 그 판정이 `tool.authorized`에 근거 하나를 남긴다: 그 호출과 현재 attempt, 유효 모드와 출처, 적용된 정책이나 신뢰의 근거, 가려진 대상이나 지문. 관리형 편집, 네이티브 명령, 등록된 도구, 확장 호출이 모두 해당한다. 승인으로 내보낸 것은 실제 `approvalId`를 싣는다. 거절됐거나 취소됐거나 닫힌 attempt의 호출은 쓸 수 있는 근거를 새로 만들지 못한다. 공개 기록에는 명령 인자 원문, 로컬 경로, 비밀이 없다.
8. 모드와 상관없이 지켜지는 것: 저장소가 준 실행 설정의 신뢰와 실행 지문 검사, 비밀 환경 변수의 한 번짜리 승인, 신뢰 물음, 사용자 터미널의 소유.

### 화면이 근거를 보이는 방식 (M1-2b의 출발선)

기록은 호출마다 남기되 화면은 모은다. 실행의 모드와 출처는 실행마다 한 번만 말하고, 도구 행은 그 호출의 근거가 실행의 모드와 다를 때만 표시한다(사람의 승인, 실행 동안 허용, 이름 있는 규칙, 물음이나 거절). 펼친 상세는 근거를 말로 적고 JSON, 지문, lease·revision ID를 보이지 않는다. 대화 화면과 실행 탭이 같은 컴포넌트와 문구를 쓴다.

#### 다시 실행과 포크 (M1-5, 작업자 F) — 병합됨

- 요청·타입·오류 코드는 그대로다. 전송, 스키마, 복구 콜백, lease 형식을 바꾸지 않았다.
- 요청 다시 실행은 원본의 attempt가 정리됐을 것을 요구하고, 원본 범위만 잠그고, 대상의 되살리기를 확인한다. 호스트 전체 작업자 정리를 부르지 않는다. 기존 체크포인트 복구는 호스트 전체 배제를 지킨다.
- 대화가 크루의 역할을 빌려 만든 실행은 예정된 단계가 `work` 하나뿐이다. 그 단계에는 "이 요청 다시 실행"을 낸다. 저장된 크루를 그대로 돌린 실행은 고친 역할로 단계부터 다시 실행한다.
- 명령 ID의 주인은 하나다. Coordinator가 비동기 준비 전에 ID를 잡고, 사본 예약이 원래 본문의 해시를 `message_branches`에 남긴다. 준비를 기다리는 동안과 재시작 뒤에도 같은 본문의 재시도는 같은 사본과 실행을 받고, 다른 본문은 `IDEMPOTENCY_CONFLICT`를 받으며 영수증을 남기지 않는다.
- 재시작 뒤: 시작 복구가 성공하면 그 전의 Run ID들을 증거로 남긴다. 원본의 작업자와 소유가 확인되고 모델·도구 효과의 결과가 정해졌으면 다시 실행할 수 있다. 효과가 불확실하거나 SDK 정리로 종료를 확인할 수 없는 외부 ACP 실행은 `owner.state = uncertain`으로 남는다. 어느 길도 지금 도는 작업자를 정리하지 않는다.

#### 서버 오류 코드 (S0-E, 작업자 E) — 병합됨

- MCP 서버 더하기: `REPOSITORY_TRUST_REQUIRED`와 `recovery.kind = review_repository_trust`, `MCP_TRUSTED_NATIVE_REQUIRED`와 `recovery = { kind: 'change_harness_policy', policy: 'trusted-native' }`.
- 터미널이 열린 채 작업 시작: `RUN_ALREADY_ACTIVE`와 `reason = terminal_active | terminal_cleanup_unconfirmed`. 오류에 내부 ID가 없다.
- Git 복제: 바로 실패하면 `error.code`, 진행 중 실패하면 `operation.error.code`. 인증, 저장소, 네트워크, 대상 폴더, 취소, 시간 초과, Git 없음, 그 밖으로 가른다. 진단에는 허용 목록의 조각만 싣는다.
- PR 읽기: 모든 PR 화면, 프로젝트 필터, 계정 재확인이 `gh_missing | gh_signed_out | read_failed`를 같게 말한다.
- 바꾸기 제안의 목록과 상세가 `source.kind`와 `query`를 싣는다. 되살리기 전 체크포인트는 `kind = before_restore`이면서 `restores[].beforeCheckpointId`와 맞는 것이다(이 종류는 통합·되돌리기에도 쓰인다).
- 남은 일(화면 먼저): `EditProposalReview.tsx:352,464`와 `CheckpointPanel.tsx:215`가 번역 문구로 이름을 지은 뒤, 서버의 영어 제목(`files/service.ts:2143,2997`, 되돌리기 제목 `:2409`의 `proposal.title`)을 작업자 E가 지운다.
- B28은 화면만의 일이다: `approvals[target].tool.toolCallId`를 `projection.toolCalls`에서 찾아 기록된 도구 이름을 보인다.

### 통합 순서

권한 DTO를 먼저 잠근다. 작업자 F의 다시 실행·포크 → 작업자 P의 권한과 0069 → 작업자 G의 0070 → 그 위의 Studio 화면 순으로 합친다. 합친 결과에서 다시 실행과 포크가 권한 출처를 지키는지, 취소가 현재 attempt를 닫는지 확인한다.

### 작업자가 잠근 계약

#### Git 작성자 (M1-4a, 작업자 G) — 병합됨, 잠김

- 훅: `useProjectGitAuthor(projectId)` (`apps/studio/src/workbench/useProjectGitAuthor.ts`). `read(): Promise<ProjectGitAuthor>`, `remember(author: GitAuthor): Promise<{ source: 'remembered', author: GitAuthor }>`.
- 클라이언트: `WorkspacesApi.projectGitAuthor(projectId)`, `rememberProjectGitAuthor(projectId, author)`.
- 경로: `GET`·`PUT /api/v1/projects/:projectId/git-author`. `PUT` 본문 `{ name, email }`. 읽기 결과는 `{ source: 'remembered' | 'git', author: { name, email } }` 또는 `{ source: 'none', author: null }`.
- 기존 Git `POST` 본문의 `author`는 그대로 선택 항목이다. 사람이 직접 적었을 때만 싣는다. 화면에 보인 Git 설정의 기본값을 실어 보내지 않는다.
- 작성자가 없을 때: HTTP 200의 받아들여진 영수증에 `GIT_AUTHOR_REQUIRED`. 커밋은 `result.code`, 합치기·리베이스는 `result.error.code`. Git에 쓰기 전에 실패한다.
- 실제로 쓴 작성자: `result.intent.author = { name, email, source: 'provided' | 'remembered' | 'git' }`.
- 끝난 합치기·리베이스·계속: `succeeded/applied`, `result.sequence === null`, `result.head`가 마지막 SHA. 충돌 없는 합치기는 명령 한 번에 끝난다.
- 충돌: `succeeded/conflicted`와 살아 있는 sequence. 그때 사람이 적은 작성자는 기억된다.
- 다시 보내기: 작성자를 적어 다시 보낼 때는 새 operation ID를 쓴다. 응답을 잃었을 때는 원래 ID와 본문을 그대로 다시 보낸다.
- 리베이스는 원래 커밋의 작성자를 지키고, 고른 신원을 커미터로 쓴다.
- 복구: 보통 커밋과 충돌 없는 합치기는 Git HEAD reflog에 원래 요청의 해시를 남긴다. 재시작 뒤의 복구는 그 표시가 있는 커밋, 검토한 두 부모, 실제 작성자·커미터가 모두 맞을 때만 정산하고 lease를 푼다. 따로 생긴 병합이나 되돌려진 HEAD는 불확실로 남아 lease를 쥔다. Git을 다시 띄우지 않는다.
- 기억의 순서: 프로젝트마다 작성자 설정의 `PUT`과 받아들여진 쓰기에 순서를 매긴다. 늦게 온 복구가 더 새 `PUT`이나 다른 워크트리의 더 새 작성자를 덮지 못한다.

#### 권한 (M1-2a, 작업자 P) — 병합됨, 잠김

- `PermissionMode = 'legacy' | 'ask' | 'accept_edits' | 'accept_checks' | 'auto'`. `legacy`가 "기본 정책"의 전송 이름이다. 저장에서 `null`은 기억된 선택을 지운다. 시작 요청에서 필드가 없으면 서버가 푼다.
- `ResolvedPermissionMode = { mode, source: 'request' | 'conversation' | 'project' | 'personal' | 'builtin' }`. Run 스냅샷과 `run.started`가 `permissionMode`와 `permissionModeSource`를 필수로 싣는다.
- 경로(`/api/v1` 아래, `GET`·`POST`): `/settings/permission-mode`, `/projects/:id/permission-mode`, `/sessions/:id/permission-mode`. `POST` 본문 `{ permissionMode: mode | null, expectedRevision: number }`. 결과 `{ permissionMode, revision }`. 프로젝트는 `inherited: { mode, source }`, 세션은 `effective: { mode, source }`를 더한다. 세션의 `?target=worktree`는 아직 만들지 않은 사본에 적용될 값을 미리 본다.
- 훅: `usePermissionSetting(scope)`. `scope`는 `{ kind: 'personal' }`, `{ kind: 'project', projectId }`, `{ kind: 'conversation', sessionId, target?: 'worktree' }`. `{ value, error, reload, save(mode | null) }`를 돌려준다.
- 허용 근거(`tool.authorized`): 공통 `executionId`, `attemptNo`, `toolCallId`, `fingerprint`, `target`. 사람이 허용한 것은 `basis.kind`가 `approval` 또는 `run_grant`이고 `approvalId`를 싣는다. 자동으로 허용한 것은 `basis.kind`가 `mode`, `rule`, `trust` 가운데 하나이고 `mode`, `source`, `policyVersion`, 고정된 하네스(있으면), 맞은 규칙(있으면)을 싣는다. `configRevision`과 `targetLease`는 따로 둔 필드다.
- 순서: 근거 없이 호스트에서 실행되는 것은 없다. `write_artifact`와 `submit_result`는 근거와 `tool.started`가 한 번에 기록된다. 중개되는 도구(`run_command`, 검사, 미리보기, 이미지)는 `tool.started`가 계획에 들어간 때를 뜻하고, 근거는 계획과 승인 뒤 실제로 내보내기 직전에 기록된다. 그래서 화면은 근거가 `tool.started`보다 먼저 온다고 가정하지 않고, 근거 없는 시작을 "내보내지 않음"으로 읽는다.
- 근거의 뜻: 근거는 "허락됐다"는 기록이다. 허락과 대상의 유효성을 정하는 확인(정책, 신뢰, 실행 지문, 비밀 재검증, 쓰기 lease, 고정된 계획, 살아 있는 대상) 뒤, 효과 앞에 남는다. 용량 부족, 실행과 겹친 취소, spawn 실패 같은 운영상의 거절은 근거 뒤에 올 수 있고 그 호출의 종료 이벤트가 말한다. 뒤에 권한을 다시 쓰는 기능은 근거의 종류에 기대고, 효과가 일어났는지에 기대지 않는다.
- 대상의 이름: `target.name`은 같은 호출의 `tool.requested`가 드러낸 인자에서만 온다. 가려진 대상은 이름이 없고, 가려진 프로젝트 도구·이미지 프로필의 ID는 `target_<sha256>`이다.
- 옛 기록: 0069 단계가 한 번에 정리한다. 모든 근거를 그 Run의 기록으로 증명할 수 있는 Run은 남는다(옛 명시 모드는 출처 `request`, 값 없음은 `legacy`/`builtin`). 하나라도 증명할 수 없으면 그 Run과 딸린 것을 지운다. 지워진 요청과 기록은 대화에서 사라지고 대화는 그대로 열린다. 옛 비교는 받아들여진 쪽과 원래 요청 해시로 값을 정하고, 근거가 없으면 `ask`/`builtin`이다.
- 옛 보관 파일: `POST /api/v1/history/import`가 HTTP 422 `ARCHIVE_FORMAT_RETIRED`로 거절한다.
- 설정 훅의 거절: `usePermissionSetting`은 `ApiError`(`.code`, `.status`)로 거절한다. 낡은 저장은 현재 값을 다시 읽은 뒤 원래 오류로 거절한다.

## 4. UX 재량 기록

| 날짜 | 항목 | 출발선 | 바꾼 것 | 까닭 |
|---|---|---|---|---|
| 2026-12-09 | M1-3 위임 줄의 상태 | 상태를 글로 적지 않는다 | 사람이 취소한 줄에 "취소하는 중"·"취소됨"을 적는다 | 아이콘만으로는 사람의 취소와 실패를 가를 수 없고, 묻지 않고 간 클릭의 영수증이 그 낱말이다 |
| 2026-12-09 | M1-3 확인 필요 카드의 아래 | 주 답 하나 | `[실행 중지] [작업 다시 시작]`, 다시 시작이 주 동작이고 지시 칸 하나를 둔다 | `restart_task`가 지시를 요구해, 둘째 대화상자 대신 카드가 칸 하나를 갖는다 |
| 2026-12-09 | M1-6 대화 이동 단축키 | 계획이 키를 정하지 않음 | 데스크톱 Mod+Shift+[ / ], 브라우저 Mod+Alt+[ / ], 양 끝에서 돌아간다. Mod+F6도 받는다 | 브라우저가 Mod+Shift+[ / ]를 탭 전환에 쓴다. 돌아가면 막다른 끝이 없다 |
| 2026-12-09 | M1-6 탭 없는 패널·독의 F6 | 고른 탭에 내린다 | 첫 조작에 내린다 | 아니면 보이는 영역을 F6이 건너뛴다 |
| 2026-12-09 | M1-6 대화 영역의 초점 | 킷의 안쪽 링 | 턴 전체의 바깥 링과 스크롤 여백 | 안쪽 링이 턴의 내용과 겹쳤다 |
| 2026-12-09 | M1-7 첨부 타일 | 킷의 80px 파일 타일 | 32px 칩과 20px 미리보기 | 작성창의 조작은 칩 크기다. 참조 칩과 높이·모서리가 같다 |
| 2026-12-09 | M1-7 출처가 있는 캡처 | 모든 첨부가 한 줄 | 행으로 남긴다 | 칩이 담을 수 없는 상태와 다시 찍기 조작을 갖는다 |
| 2026-12-09 | M1-7 "이 요청에는 이미지를 못 싣는다" | 첨부 줄에서 말한다 | 바로 위 기존 안내 줄이 한 번 말한다 | 상태는 한 화면에 한 번 |
| 2026-12-09 | M1-7 거절 안내 | 잘린 한 줄 | 두 줄까지 접히는 한 문장, 전문은 title | 390px에서 잘리면 둘째 파일의 까닭이 가려졌다 |
| 2026-12-09 | M1-7 글과 그림이 함께 든 클립보드 | 그림을 첨부한다 | 글로 붙인다 | 문서에서 복사한 글이 그 글의 그림으로 첨부되면 안 된다 |

## 5. 리뷰 기록

| 날짜 | 범위 | 리뷰어 | 판정 | 막는 지적 | 처리 |
|---|---|---|---|---|---|
| 2026-12-09 | 구현 전 설계(A-1 불변식, 파일 소유, B01·B02) | 리뷰어 1 | 다시 짜기 | 암묵적 `auto`의 신뢰 경계 없음. B01의 잠금을 좁히면 호스트 전체 작업자 정리가 다른 작업자를 죽임 | 불변식 1–8과 통합 순서에 반영하고 작업자 P·F에게 수락 조건으로 전달. "새 기본값도 미리보기·이미지 물음을 지킨다"는 조건만 받지 않음(불변식 6: 모드의 뜻은 출처에 따라 달라지지 않는다) |
| 2026-12-09 | 구현 전 화면 방향(M1-2b·3·4b·6·7·8·9) | 리뷰어 2 | 고쳐서 수락 | 도구 행마다 같은 "모드로 허용" 배지와 JSON. 권한 칩의 값과 실행에 기록된 값이 어긋나고 기본값으로 돌아갈 길이 없음. "올리기"가 커밋 직후 사라짐 | 수락 조건을 UI/UX 스레드에 출발선으로 전달(지금 묶음: 지적 5·6·11·12·13). 계약에 닿는 것은 불변식 1·2와 위 "화면이 근거를 보이는 방식"에 반영. 전문은 `output/finished-state/reviews/` |
| 2026-12-09 | 묶음 1의 서버 쪽(`f5fc6b740..572f7491b`) | 리뷰어 1 | 다시 짜기 | 정적 미리보기(`preview_file`)가 허용 근거 없이 리스너를 연다(테스트 대역이 가림) | 지적 1·2·3·4·9·10 → 작업자 P, 5·6 → 작업자 F, 7·8 → 작업자 G. 구현 전 수락 조건 9개 가운데 4개 충족, 4개 부분 충족(1·2·9는 충족, 4·5·6·7은 아래 지적으로 이어짐). 옛 기록(지적 3·4)은 읽는 쪽을 느슨하게 하지 않고 0069 단계에서 한 번에 정리한다. 전문은 `output/finished-state/reviews/sol-m1-server.md` |
| 2026-12-09 | 화면 첫 묶음(M1-3·6·7, `34f66fcc3`) | 리뷰어 2 | M1-3의 다시 시작만 다시 짜기, M1-6·M1-7은 고쳐서 수락 | 취소를 되돌리는 데 타이핑이 든다(다시 시작이 지시를 요구). "작업 다시 시작"이 한 화면에 세 번, 지시 칸이 둘 | 다시 시작에 지시가 필요 없도록 명세·계약을 바꾸는 것을 승인(작업자 E의 S0-R). 지적 1–9는 S0-R이 합쳐진 뒤 UI/UX 스레드의 다음 작업으로 보낸다. 재량 10건 가운데 5번(턴 전체의 바깥 링)은 결과가 나빠졌다는 판정. 전문은 `output/finished-state/reviews/opus-ui-batch-1.md` |

## 6. 지표

대표 요청: `git rev-parse --short HEAD`와 `git status --short`를 돌리고, 보고서 형식을 물은 뒤, 보고서를 써서 낸다(`apps/server/test/permission-interruptions.test.ts`). 남은 호출: 신뢰한 워크트리는 형식 물음 하나, 새 프로젝트는 폴더 신뢰와 형식 물음.

| 측정 | 신뢰한 워크트리 | 원본 폴더 직접 | 새 프로젝트 |
|---|---|---|---|
| 바꾸기 전 대표 요청의 사람 호출 수 | 3 | 3 | 4 |
| 묶음 1의 서버 쪽 뒤(`572f7491b`) | 1 | 3 | 2 |
