# Corral Native Architecture Upgrade Plan

2026-12-13 · 워킹 플랜 · Stage 0~4 구현 및 로컬 검증 완료

> 이 문서는 다단계 작업의 진행 상태·범위·다음 단계를 추적하는 워킹 플랜이다([AGENTS.md](../../AGENTS.md)). 제품의 단일 정본 스펙은 [docs/specs/README.md](../specs/README.md)이며, 장기 방향과 원칙은 [VISION.md](../../VISION.md), 동결된 제품 헌장은 [constitution.md](../specs/constitution.md)를 따른다. 각 단계가 끝나면 해당 커밋에서 진행 표를 갱신하고, 전체 작업이 끝나면 이 문서를 삭제한다.

---

## 0. Corral 정체성, 불변식 및 실행 규칙

### 0.1 Corral 정체성 (절대 훼손 금지)
- **Run free. See everything.** ([VISION.md](../../VISION.md)): 프런티어 모델을 위한 로컬 퍼스트 **글래스박스 ADE (`Observe · Compare · Verify`)**.
- **Intelligence doesn't need a heavier harness**: 하네스 무게를 줄이고 모델 역량을 보존한다. 불필요한 지시문·중복 컨텍스트·암묵적 개입을 늘리지 않는다.
- **단일 확정자 (`Coordinator`)** ([constitution.md](../specs/constitution.md)): 도메인 상태, 작업 완료, 사용량, 권한, 취소는 오직 `Coordinator`가 확정한다. Pi·GraphRunner·UI store·외부 헬퍼는 상태를 확정하지 않는다.
- **정직한 계측과 관측**: `접수 ≠ 적용`, `전달 ≠ 준수`, `취소 요청 ≠ 취소 확정`, `미확인 usage ≠ 0`, `Observed ≠ Stale ≠ Agent-reported ≠ Unobserved`.

### 0.2 Microsoft FreeHand & TokenEconomizer 불변식 보존
[VISION.md](../../VISION.md)에 명시된 두 설계 영감과 기존 구현을 모든 단계에서 보존한다.

1. **FreeHand (최소 지시문 & 모델 주도 컨텍스트 관리)**
   - `packages/adapter-pi/src/worker-tools.ts`의 조건부 프롬프트 생략(스킬·팀 단계·Hashline 조건부 노출, `sessionAssignment()`의 `taskBrief` 중복 제거)을 되돌리거나 정적 지시문을 비대화하지 않는다.
   - `packages/adapter-pi/src/ported/dsh/context.ts`와 [llm-runtime.md](../specs/llm-runtime.md)의 모델 주도 원문 접근(`read_artifact` 8,192자 페이징, 최신 파일 읽기 원문 보존, 실패·미해결 명령/검사 증거 보존)을 깨뜨리지 않는다.
   - 컨텍스트 최적화는 **한 번에 하나씩** 동일 과제·고정 트리에서 비교 평가하며, 작업 성공률이나 역량을 떨어뜨리는 변경은 중단한다.
2. **TokenEconomizer (검증된 반복 실패 학습 & 사람 검토 후 재사용)**
   - `apps/server/src/harness-diff/experience.ts`와 [harness-diff.md](../specs/features/harness-diff.md)의 **Project Experience Candidates** 루프(등록 검사 소유권·지문·리비전·종료 확인·동일 세대 회복·`≥2`개 서로 다른 세션·반증 카운트·비주입/프라이버시 가드·`HarnessProposal` 초안 → 사람 검토·적용)를 우회하거나 약화하지 않는다.
   - 장기 메모리나 자동 요약(`session_recalls`)이 `curated_memories`, 프로젝트 지침, 스킬, 크루 프롬프트를 자동 수정하거나 무단으로 프롬프트에 주입하지 않는다.

### 0.3 확정된 제외 범위 (Out of Scope)
사용자 결정에 따라 아래 항목은 본 플랜에서 제외한다.
- **다중 계정 풀 회전 및 암묵적 모델 폴백 체인** (기존 [usage-limit-resend.md](../specs/features/usage-limit-resend.md), [models-and-resources.md](../specs/models-and-resources.md) 유지)
- **상주형 봇(`Steward`) / Heartbeat / 봇 전달 큐 기능 전체** (기존 [scheduled-runs.md](../specs/features/scheduled-runs.md), [pull-requests.md](../specs/features/pull-requests.md), [conversation-goal.md](../specs/features/conversation-goal.md), [advisor.md](../specs/features/advisor.md) 유지)
- **인바운드 웹훅 엔드포인트** (`127.0.0.1` loopback-only 보안 경계 및 [scheduled-runs.md](../specs/features/scheduled-runs.md) 비목표 유지)
- **Windows 전용 GPL-3.0 브라우저 암호/쿠키 이관 사이드카** (Stage 4.2의 크로스플랫폼 네이티브 인증 검증으로 대체)
- **외부 포매터 23종 자동 다운로드 매니저** (Stage 2.4는 AST 슬롭 8개 규칙군 YAML만 반입)
- **누락된 전이적 tree-sitter 그래머 아카이브의 루트 LICENSE 파일 수동 확보 작업** (시간·토큰 소모 방지, 기존 Cargo 메타데이터 수준만 유지)

### 0.4 실행 규칙 (Rules 0–6)
- **Rule 0 (Spec-First & Counterexample-First)**: 동작이 바뀌거나 기존 스펙의 비목표를 조정할 때는 해당 `docs/specs/` 문서를 먼저 수정하고, 대표 반례 실패 테스트를 확인한 뒤 최소 구현한다. 기존 스펙과 코드의 불일치를 발견하면 [AGENTS.md](../../AGENTS.md)에 따라 사용자에게 확인한다.
- **Rule 1 (네이티브 동화 & 외부 라이브러리 고지)**: 사용자 소유의 참조 프로젝트(`/home/bell/다운로드/사례-익명본2/`)에서 가져온 자체 코드·로직은 Corral 네이티브 명칭(`@corral/*`, `corral-*`, `CORRAL_*`, `refs/corral/*`)으로 완전히 동화하며, 참조 프로젝트명과 출처 이력 주석을 남기지 않는다. JS 외부 의존성은 `pnpm deps:record`([docs/dependency-lock.json](../dependency-lock.json))로 기록하고, Rust 크레이트는 기존 `cargo metadata` 기반 고지 패턴을 따른다(단, 누락된 그래머 아카이브의 루트 LICENSE 파일 수동 수집은 생략).
- **Rule 2 (용어 통일)**: UI(`en.json`, `ko.json`), 사용자 가이드(`docs/guides/**`), 패키징·스모크 스크립트, 스펙 산문에서 격리 사본은 `Worktree` / `워크트리`, 저장된 팀은 `Crew` / `크루`로 표기한다. 하위 호환 코드 식별자(`session_paddock`, `Terms.paddock`, `paddock-*.ts`)와 [glossary.md](../specs/glossary.md)의 모델 프롬프트·도구 설명·서버 내부 거절 문구 예외를 유지한다.
- **Rule 3 (글래스박스 파이프라인 규율)**: 모델용 축약·오프로딩은 기존 `packages/adapter-pi` 요청 준비 파이프라인(`pruneToolResults` / `compactSessionContext` / `prepareRequest`) 안에서만 수행한다. **Pi `ExtensionAPI`에 별도 `context` 훅을 추가해 앞단 메시지를 변형하지 않는다**(`SessionHistory.bounds()`, `checkpoint_context`, `onPayload` fail-closed 검증, `ContextMeter` prefix 해시 보호).
- **Rule 4 (네이티브 수명주기 & SQLite)**: 외부 데몬·PostgreSQL 금지. 모든 영속 도메인 상태는 `packages/storage-sqlite/src/database.ts` 중앙 순차 마이그레이션과 SQLite `FTS5`에 둔다. 상주 Rust 헬퍼는 `packages/local-intelligence/helper`의 stdin/stdout JSONL 무소켓 패턴을 따르되, `maxHostProcesses = 12` 일반 명령 슬롯(`packages/adapter-pi/src/processes/capacity.ts`)을 잠식하지 않도록 전용 수명주기로 분리한다.
- **Rule 5 (계약·i18n·시뮬레이션 패리티)**: 신규 API/데이터 계약은 `packages/contracts/src/` 정의 → `packages/contracts/src/json-schema.ts` 등록 → `pnpm contracts:generate` / `pnpm contracts:check`. 내장 에이전트·스킬 수정 시 `pnpm builtin:generate`. 모든 화면 문구는 `packages/react/src/messages/{en,ko}.json`에 동시 등록한다. 전체 서버 기능은 `apps/server --no-live --mock-delay`에서 완전 동작하도록 유지하고, 브라우저 전용 `apps/studio/src/demo.worker.ts`는 기존 관례대로 능력 인지(`needsServer` 또는 합성 표기, 실측/관측 증거 위조 금지)로 맞춘다.
- **Rule 6 (검증 & 래칫 게이트)**: 매 단계 완료 시 `pnpm lint`(`biome` + `tools/lint/main.ts`의 `comments`, `effects`, `feature-folders` 래칫 — 불필요한 주석·JSDoc·`useEffect` 추가 금지), `pnpm typecheck`, `pnpm contracts:check`(계약 변경 시), `pnpm deps:check`(JS 의존성 변경 시), 관련 단위·통합·스모크 테스트를 모두 통과한다.

---

## 1. 단계별 진행 상황

| 단계 | 상태 | 범위 | 핵심 검증 게이트 |
| --- | --- | --- | --- |
| **Stage 0** · 기반 정합성 & 실전 버그 2건 | 완료 | 용어 누락 3곳 + 스펙 산문 정리 + 가드, `CheckOutput` UTF-8 경계 수정, HTTP 400 `CONTEXT_OVERFLOW` 수정, 20+턴 장시간 회의 회귀 고정 | 수정 전 UTF-8·400·413·용어 실패 확인. 22개 메시지 회의, HTTP 404 비오탐, 16 KiB 경계와 가림 뒤 긴 출력, AUR 메타데이터 포함 용어 검사, Chromium 워크트리 생성·검토·검사 통과. pnpm lint·typecheck 통과. 실제 공급자 초과 강제 전송은 하지 않음. 패키지 실행은 Stage 2에서 확인. |
| **Stage 1** · FreeHand 컨텍스트 보강 & 정직한 사용량 | 완료 | `UsageInspector` 실측/추정 분리, Pi `read` 폴딩, 현재 턴 오프로딩, 셸 노이즈 요약, MCP 지연 카탈로그, 읽기 전용 배치, 컴팩션 파일 복원 | pnpm contracts:generate·check, lint·typecheck, Vitest 23개 파일 513건과 Chromium 2건 통과. DeepSeek 단일 합성 과제별 비교는 아래 기록. 실제 공급자 결과를 사전 추정에 합산하지 않음. |
| **Stage 2** · `@corral/code-intelligence` & 상주형 동적 LSP | 완료 | 전체 31개 언어 내장 `corral-code-helper`(CI/CD 내장), 상주형 동적 LSP, AST 탐색 도구, 8개 규칙군(60 YAML) AST 슬롭 체크 × `Proof Brief` | Linux x64 Rust 246건, 31개 언어·60개 규칙 프로토콜, LSP 재사용·미설치 전용 대체와 권한 거절, 실제 CLI와 상주 스캔, 비교·중단·재개 및 패키지 창 스모크 통과. 계약·내장 자산·의존성·린트·타입 검사 통과. macOS·Windows는 CI 설정만 확인. |
| **Stage 3** · 비파괴 더티 워크트리 & 조인 신뢰성 | 완료 | Direct→Worktree 비파괴 이중-트리 더티 스냅샷 옵션, `setupCommand` 캐시 친화 개선, 조인 충돌 프리뷰·복구 증거 강화 | 일반 생성을 원본 HEAD와 미커밋 변경 중 선택한다. 실제 Git에서 인덱스 바이트·HEAD·staged/unstaged·삭제·미추적 복원, 준비 순서, 8개 거절 사유, 캡처 중 변경과 참조 저장 실패 정리 확인. 경로 충돌·부분 설치·동시 편집·재시작 Join 증거 검증. pnpm contracts:generate·check, lint, typecheck, Studio build, 대상 Vitest와 Chromium 전송·거절·재시도 1건 통과. |
| **Stage 4** · 2계층 SQLite 메모리 & 로컬 인증 화면 검증 | 완료 | `ProjectMaterials`+`ProjectExperience`+`FTS5`+`local-intelligence`+TS `ko_morph` 통합 2계층 메모리, 로컬 개발용 인증 화면 `Proof Brief` 검증 | 회상·원문 삭제와 지문·로컬 AI 경합·제안 경계·권한 회귀 394건 통과. 실제 Electron 인계와 선택 저장, Chromium 네 출처 비교, 만료·회전·리디렉션·서비스 기동 중 로그인 삭제, 비공개 표시와 공개 내보내기·PR 차단 확인. Linux 패키지와 계약·내장 자산·의존성·린트·타입 검사 통과. 세부 범위는 아래 기록. |


### Stage 1 측정 기록

Linux x64, Node 26.14.0에서 DeepSeek V4.1 Flash에 같은 합성 입력으로 변경 하나씩 비교했다. 각 쌍은 조건별 한 번이며 일반 성공률이나 속도에 관한 결론을 내리지 않는다. 사전 추정은 Corral 요청 계측, 보고 입력은 공급자 응답의 캐시 포함 값이다. Pi 읽기, 현재 턴, 셸, MCP, 복원은 고정 도구 기록을 관리형 요청 런타임에서 재생했고, 배치만 실제 워크트리와 Coordinator를 거쳤다.

| 과제 | 사전 추정 입력 | 보고 입력 | 보고 출력 | 캐시 읽기 | 확인 |
| --- | --- | --- | --- | --- | --- |
| Pi 읽기 두 건 | 2,898 → 1,557 | 2,261 → 1,249 | 3 → 3 | 0 → 0 | 양쪽 마지막 값 일치, 최신 페이지 유지 |
| 현재 턴 목록 61,395자 | 15,402 → 342 | 18,322 → 410 | 3 → 3 | 0 → 0 | 양쪽 마지막 값 일치, 중간 탐색의 추가 비용은 미측정 |
| 성공한 셸 출력 6,667자 | 1,721 → 163 | 2,077 → 180 | 3 → 3 | 0 → 0 | 양쪽 마지막 값 일치 |
| MCP 도구 32개에서 이름 찾기 | 887 → 448 | 1,356 → 766 | 8 → 8 | 0 → 0 | 양쪽 이름 일치. 실제 stdio SDK에서 선언+목록 4,744 → 3,013자. 활성화 추가 요청 비용은 제외 |
| 파일 4개에서 순서대로 값 읽기 | 6,932 → 6,927 | 7,518 → 7,443 | 366 → 239 | 0 → 3,328 | 양쪽 3요청에 정확히 제출. 초기 배치 8,199, 응답 단순화 7,564 후 선언도 줄임. 명시적 역할 도구로 유지 |
| 요약 후 관측 ID 찾기 | 68 → 122 | 57 → 108 | 3 → 7 | 0 → 0 | 원래는 미상, 참조가 있을 때 정확한 관측 ID를 찾음. 최대 3개 힌트는 추가 비용이 든다 |

유료 자동 유휴 압축은 켜지 않았다. 모의 SDK, 오프라인 권한·재열람·컨텍스트·하네스 회귀 검사와 유료 단일 공급자 측정의 범위는 다르다. 공급자별 최대 컨텍스트 강제 실패와 다른 모델의 비용은 측정하지 않았다.

### Stage 2 측정 기록

Linux x64, Rust 1.97.1의 최적화 빌드는 54,411,456바이트다. 새 프로세스 5개에서 각각 같은 짧은 TypeScript 함수를 읽었다. 시작과 프로토콜 확인 중앙값 1.395ms, 첫 선언 조회 17.105ms(16.978~18.067), 프로세스당 30회 반복 조회의 중앙값 0.056ms, 첫 규칙 검사 13.285ms다. 전 언어 추출기를 한 번에 준비하던 빌드의 첫 선언 조회는 34.27ms였다. 파일 읽기·승인과 모델 요청 시간을 포함하지 않는다.

- `cargo test --locked --manifest-path packages/code-intelligence/helper/Cargo.toml -- --test-threads=3` 246건, `pnpm --filter @corral/code-intelligence build:helper` 통과. 규칙 YAML 서식 변경 뒤 파싱 결과 96개 파일과 25개 언어별 호출 예시의 의미를 대조했다. 규칙 팩은 16개 언어, 8개 규칙군이다. `--scan` 정상 종료에서도 실제 통과·실패·구문 오류를 구분하고, 두 트리 모두 실패한 사례에서 기존 1건과 새 1건을 분리했다.
- `pnpm contracts:generate`·`contracts:check`·`builtin:generate`·`builtin:check`·`deps:record`·`deps:check`·`lint`·`typecheck` 통과. 대상 Vitest 17개 파일 224건 외에 도구, 권한, 스캔 중단, LSP 전송, 작업 폴더와 비교 화면 테스트 통과. Windows 전용 슬롯 검사는 현 호스트에서 실행되지 않았다.
- `pnpm --filter @corral/studio build`, `pnpm --filter @corral/desktop prepare:runtime`, `pnpm --filter @corral/desktop package --dir`, `node apps/desktop/scripts/native-smoke.ts apps/desktop/release/linux-unpacked/corral` 통과. 디스크의 무관한 미추적 자료는 빌드 원본에서 제외했다. 패키지 창에서 워크트리·실제 양쪽 스캔·미리보기 격리와 종료·단축키 복원·재시작을 확인했다. 서명과 배포, 다른 운영체제의 실제 빌드는 실행하지 않았다.
- 실모델 DeepSeek V4.1 Flash 단일 합성 과제는 Coordinator에서 `code_graph`를 두 번 호출해 호출 대상과 디버거 규칙을 정확히 제출했다. 3회 요청에서 보고 입력 8,592토큰, 캐시 읽기 0토큰, 출력 410토큰이다.

### Stage 4 측정 기록

- 이전 대화 검색은 역할별로 직접 켠다. SQLite에서 현재 세션과 다른 프로젝트, 보관·삭제한 원문, 회의 발언과 사용자 원문을 제외하고, 확정 답변·회의록·요약의 참조만 도구 기록에 남기는 것을 확인했다. 같은 검색을 반복해도 파생 행은 하나다. 사람이 저장한 메모리 파일의 바이트는 그대로였고 경험 후보도 추가되지 않았다. 모델 대기 중에 원문을 지우면 문서 임베딩과 모델 응답에 넣지 않았다.
- 설치된 로컬 AI 3판의 GPU 준비는 3,709ms였다. 한·영 혼합 합성 질의 한 건에서 텍스트 검색 10.7ms, 로컬 재정렬 포함 55.9ms였다. 같은 두 후보의 순서만 바뀌었다. 별도 합성 과제에서 모의 서버와 실모델 DeepSeek V4.1 Flash가 모두 이전 대화의 배포 식별자를 정확히 찾아 제출했다. 실모델은 `recall` → `write_artifact` → `submit_result` 순으로 도구를 호출했다. 3요청의 보고 입력은 6,954토큰, 그중 캐시 읽기 512토큰, 출력 206토큰이다.
- Chromium에서 `proof.test`, `127.0.0.2`, `127.0.0.1`, `localhost`의 정확한 HTTP origin을 유지한 채 독립적으로 시드했다. 쿠키와 localStorage, IndexedDB, CSRF용 Origin·Referer를 확인했다. 로그인 페이지 이동, 401, 쿠키·키·DB 변경, 전용 문구 누락 때는 어느 이미지도 제공하지 않았다. 기동 중 로그인 삭제 반례에서 이미 시작한 서버가 받은 인증 요청은 수정 전 1건에서 수정 후 0건이 됐다.
- 실제 Electron의 관리형 미리보기에서 제어를 가져오고 돌려준 뒤 에이전트가 새 스냅샷으로 조작했다. 관리형 탭과 영속 프로젝트 탭에서 고른 항목만 전달했고 Studio가 값 원문을 받지 않았다. 기록·체크포인트·공개 브리프·PR 본문과 이전 동의를 통한 업로드를 검사했다. PR 검증은 로컬 모의 GitHub에서 실행했고 외부로 게시하지 않았다.
- 회상 회귀 Vitest 16개 파일 중 391건이 먼저 통과했다. 기존 DB에 구조 검사 마이그레이션을 다시 적용할 때 실패한 3건을 수정해 해당 사례를 재실행했다. 화면·미리보기·권한·공개 기록 22개 파일 276건 통과, 별도 Chromium 사전 점검 1건 통과, Windows 전용 2건 미실행. 브라우저 안내 패키지 1.1.0과 내장 자산 관련 186건, 최종 타입 정리 후 변경 경로 7건이 통과했다. 추가로 API와 실제 브라우저, IPC, PR 승인 중 변경, 서비스 시작 중 로그인 삭제, 실패 표시와 결과 화면을 검증했다.
- `pnpm contracts:generate`, `pnpm contracts:check`, `pnpm builtin:generate`, `pnpm builtin:check`, `pnpm deps:check`, `pnpm lint`, `pnpm typecheck` 모두 통과했다. 기존 린트 경고가 있으며 래칫 상한을 높이지 않았다. 스크립트의 전체 패키지 빌드는 Stage 2와 같다. `CORRAL_NATIVE_PROOF_AUTH=1 node apps/desktop/scripts/native-smoke.ts apps/desktop/release/linux-unpacked/corral`에서 원래 로그인 서버를 내린 뒤에도 양쪽 비교, 로그인 삭제, 이미지 비공개 표시, 패키지 재시작이 통과했다.
- 실기기는 Linux x64다. macOS는 lsof의 양 끝 주소·포트와 프로세스 그룹 판정 사례만, Windows는 타입·경로·빌드 설정만 확인했다. 외부 인증 제공자와 실제 MFA, HTTPS 개발 서버, 서명·배포를 실행하지 않았다. 테스트 로그인은 로컬 HTTP 출처에 한정하며 HTTPS를 HTTP로 바꾸지 않는다. IndexedDB는 JSON으로 온전히 보존할 수 있는 선택 DB만 지원한다.

---

## 2. 단계별 상세 작업 명세

### Stage 0: 기반 정합성, 확인된 실전 버그 2건, 장시간 회의 회귀 고정

#### 0.1 용어 누락 3곳 수정, 스펙 산문 정리 및 가드 확장
- **확인된 3곳 수정**:
  - `apps/desktop/scripts/native-smoke.ts` (213~221행): `getByRole('region', { name: 'Paddock' })` → `'Worktree'`, `/Make a Paddock from/` → `/Make a worktree from/`. 조건부 `if (await createCopy.isVisible())`가 버튼 누락을 무음 통과시키지 않도록, 기존 워크트리 존재 또는 생성 성공에 대한 명시적 사후 조건을 단언한다.
  - `apps/desktop/aur/PKGBUILD` (15~16행): `optdepends` 설명의 `Paddocks`/`Paddock`을 `worktrees`/`worktree`로 교체한다.
  - `docs/guides/evaluation.md` (51~61행): 본문 4곳의 `Paddock`을 `worktree`로 교체한다.
- **스펙 산문 정리**: `docs/specs/**` 산문에서 격리 복사본 의미의 `Paddock`을 `worktree`로, 저장된 팀 의미의 `Corral`을 `Crew`로 정리하고 [glossary.md](../specs/glossary.md)의 `Remaining inconsistencies` 해당 항목을 해소한다. `features/paddock-setup.md` 파일명 링크, 하위 호환 식별자, `glossary.md:108` 예외는 보존한다.
- **재유입 가드**: 기존 `packages/react/test/coined-names.test.ts`를 유지하고, `docs/guides/**`, `docs/specs/**`(코드 스팬·URL·파일 경로·스키마명·`glossary.md` 매핑 표 제외), `apps/desktop/{aur,scripts}/**`에 `Paddock`/`패독` 재유입을 막는 테스트와, 저장소 전반의 참조 프로젝트명 혼입 가드를 추가한다.

#### 0.2 `CheckOutput` UTF-8 멀티바이트 경계 손상 수정
- **대상**: `apps/server/src/files/check-output.ts` (32~89행).
- **문제**: 16 KiB 경계로 `head`/`tail` 바이트 슬라이스를 각각 독립 `toString('utf8')` 디코딩해 경계에 걸린 한글 등 멀티바이트 문자가 ``로 깨지면서도 32 KiB 이하이면 `truncated: false`로 남는다.
- **수정**: 유계 바이트 버퍼(`Buffer`)로 유지하고 연속 보존 구간은 한 번에 안전 디코딩하며, 실제 절단이 발생한 경우에만 UTF-8 문자 경계를 존중해 head/tail을 분리한다. 기존 8 KiB oversized-line 정책과 비밀·경로 가림은 그대로 유지한다. 16 KiB 경계 한글 멀티라인 반례 테스트를 먼저 작성해 실패를 확인한 뒤 수정한다.

#### 0.3 HTTP 400 `CONTEXT_OVERFLOW` 오분류 수정 (`404` 오탐 차단)
- **대상**: `packages/adapter-pi/src/ported/dsh/retry.ts` (48~125행), `packages/adapter-pi/src/request-retry.ts` (170~189행).
- **문제**: `status >= 400 && status < 500 ? 'UNKNOWN'`이 `isContextOverflow(...)`보다 먼저 실행되어 실제 OpenAI/Anthropic의 HTTP 400 컨텍스트 초과 응답이 `'UNKNOWN'`으로 분류되고 강제 컴팩션 1회 재시도가 발동하지 않는다.
- **주의 (실측 확인된 오탐 경계)**: `isContextOverflow()`를 모든 `4xx` 위로 단순 이동하면 Pi `overflow.js`의 넓은 패턴(`exceeds the limit of \d+` 등) 때문에 `HTTP 404 "file count exceeds the limit of 10"` 같은 무관한 4xx까지 컨텍스트 초과로 오탐한다.
- **수정**: `QUOTA`/`AUTH`/`RATE_LIMIT` 우선순위를 유지하고, overflow 판정은 **HTTP `400`(및 명시적 `413` 처리 정책)**으로 한정해 `404` 등 무관한 `4xx`의 영구 거절 동작을 보존한다. replay safety·취소·재시도 예산·컴팩션 성공 조건을 그대로 유지한다.
- **반례 테스트**: raw HTTP 400 OpenAI/Anthropic overflow(복구 1회), HTTP 400 malformed tool schema(`UNKNOWN`), HTTP 404 `"file count exceeds the limit of 10"`(`UNKNOWN`, 오탐 금지)를 모두 검증한다.

#### 0.4 장시간 회의 안전장치 유지 & 회귀 테스트 고정
- 기존 [meeting-whiteboard-plan.md](../specs/features/meeting-whiteboard-plan.md)의 메시지별 예산(`maxCalls = 18`, `maxConcurrent = 6`), `@mention` 연쇄 상한(`CHAIN_LIMIT = 8`), 화이트보드 채택 결정 주입(`packages/core/src/meeting.ts:842`)을 **유지**한다.
- 20회 이상 사람 메시지 왕복 장시간 회의가 예산 차단 없이 완주하고 화이트보드 결정이 일관되게 유지되는 회귀 테스트를 `packages/core/test/meeting.test.ts`에 추가한다.

---

### Stage 1: FreeHand-보존형 컨텍스트 효율화 & 정직한 사용량 가시화

> **진행 원칙**: 모든 변경은 기존 `packages/adapter-pi` 파이프라인 안에서 구현하며(Pi `context` 확장 훅 금지), 각 하위 항목(1.2~1.7)은 **한 번에 하나씩** 독립적으로 비교 평가해 역량 저하·토큰 역효과가 없는지 확인한다([VISION.md](../../VISION.md)).

#### 1.1 `UsageInspector.tsx` 실측/추정 분리 표시
- **대상**: `packages/react/src/components/UsageInspector.tsx`, `apps/studio/src/workbench/TraceTelemetry.tsx`.
- **작업**: [request-inputs.md](../specs/features/request-inputs.md)와 [llm-runtime.md](../specs/llm-runtime.md)에 맞춰 `PreparedModelRequest`의 사전 추정 입력(`estimatedInputTokens`, `dsh-density-v2`/`usage-anchor-v2`)과 프로바이더 실측 `ModelUsage`를 합산하지 않고 나란히 구분 표시한다(`unknown ≠ 0` 불변식 유지).

#### 1.2 Pi 내장 `read` 경로 중복 폴딩 확장
- **대상**: `apps/server/src/files/service.ts` (11706~11720행), `packages/adapter-pi/src/sdk-worker.ts` (910~969행), `packages/core/src/coordinator.ts` (15674~15772행), `packages/adapter-pi/src/ported/dsh/context.ts` (183~215행).
- **작업**: 현재 `read_file`/`read_hashline`에만 부여되는 `contextSource`와 시도(attempt) 범위 읽기 참조를 Pi 내장 `read` 경로까지 확장해 effective line range, displayed text, truncation, authorized source, attempt identity를 기록하고 기존 `earlierRead` 중복 폴딩(최신 읽기 원문 유지, 이전 중복만 `read_artifact` 포인터 치환)에 편입한다.

#### 1.3 현재 턴 대용량 도구 출력 오프로딩 (독립 실험 A)
- **스펙 선개정**: [llm-runtime.md](../specs/llm-runtime.md)의 최신 턴 프루닝 제외 규칙에 "허용·저장·재열람 권한이 검증된 초대형 성공 출력에 한한 현재 턴 오프로딩" 예외를 명시한다.
- **대상**: `packages/adapter-pi/src/ported/dsh/context.ts`, `packages/core/src/coordinator.ts` (참조: 참조 구현 `core 크레이트의 agent/src/offload.rs`).
- **작업**: SQLite `artifact_texts`(`result_<toolCallId>`) 저장과 `read_artifact` 재열람 권한이 확인된 경우에만 현재 턴의 초대형 비-에러 도구 출력을 head/tail 미리보기 + `read_artifact` 포인터로 치환한다. 최신 파일 읽기, 필수 이미지, 실패·미해결 명령/검사, 미완성 명령, 재열람 불가 원본은 절대 오프로딩하지 않는다.

#### 1.4 증거 보존형 셸 노이즈 요약 (독립 실험 B)
- **대상**: `packages/adapter-pi/src/ported/dsh/context.ts` 또는 전용 순수 프로젝션 헬퍼 (참조: 참조 구현 `core 크레이트의 tools/src/exec/compact.rs`).
- **작업**: 최소 바이트·최소 절감률 임계치(`MIN_RAW_BYTES`, `MIN_SAVED_RATIO`)를 만족하는 성공 셸 출력에 대해 CR 진행률 프레임 접기, 연속 중복 줄 접기, 테스트 러너 통과 보일러플레이트 요약을 프로젝션 계층에서만 적용한다. 비정상 종료·실패 스택·미해결 검사 출력은 원문을 보존하고, `TraceCallInspector.tsx`에서는 `result_<toolCallId>` 원본과 업스트림 절단/억제 상태를 그대로 보여준다.

#### 1.5 MCP 비핵심 도구 지연 로딩 (독립 실험 C)
- **대상**: `packages/adapter-pi/src/sdk-worker.ts` (432~450, 1034~1052행), `packages/adapter-pi/src/mcp.ts`, `apps/server/src/harness/mcp-service.ts`, `packages/contracts/src/project-tools.ts`, [role-tools.md](../specs/features/role-tools.md).
- **작업**: 먼저 라우트별 MCP 스키마 오버헤드를 계측하고, 기존 지연 선언 구조를 재사용해 다수 MCP 도구가 붙은 세션에서 `name + 1줄 요약` 카탈로그와 온디맨드 스키마 활성화를 지원한다. 역할 선택 식별자·고정 revision을 보존하며, 도구 활성화가 권한을 넓히지 않도록 유지한다.

#### 1.6 읽기 전용 배치 도구 (독립 실험 D)
- **대상**: `packages/adapter-pi/src/sdk-worker.ts`, `packages/core/src/coordinator.ts`, `apps/server/src/files/service.ts`.
- **작업**: 독립적인 다중 파일 읽기·다중 검색을 1회 호출로 처리하는 읽기 전용 배치 도구를 도입한다. 항목별 권한 검사, 팬아웃 상한, 부분 실패 보존, 취소 전파, 정확한 `reads[]` 증거 기록, 합산 출력 상한을 강제한다.

#### 1.7 컴팩션 후 작업 파일 복원 검토 (독립 실험 E)
- **대상**: `packages/adapter-pi/src/session-history.ts`, `packages/adapter-pi/src/sdk-worker.ts` (참조: 참조 구현 `core 크레이트의 agent/src/compact/file_restore.rs`).
- **작업**: 기존 Core/SDK 컴팩션을 유지하면서 컴팩션 직후 최근 작업 파일의 권한·리비전 검증된 `read_artifact` 포인터(필요 시 유계 스니펫) 복원을 실험한다. 유료 모델 호출이 발생하는 유휴 자동 컴팩션은 자동 활성화하지 않고, 필요 시 기본 OFF opt-in 설정으로만 둔다.

---

### Stage 2: `@corral/code-intelligence` (전체 31개 언어 내장 AST 그래프, 상주형 동적 LSP, AST 슬롭 체크)

> **확정 전략**: 참조 구현 `native의 그래프 패키지`의 **전체 언어 구현(28 내장 + ObjC/Zig/R = 31개 스캔 언어)과 8개 규칙군 60개 YAML 팩을 그대로 반입**해 **CI/CD 데스크톱 빌드(`linux-x64`, `darwin-arm64`, `win32-x64`)에 내장**한다(54.8 MB 수준 허용, 선택 다운로드 미도입). 전이적 그래머 아카이브의 루트 LICENSE 파일 누락은 무시하고 기존 `cargo metadata` 수준만 기록한다. `ast-grep-core`는 업스트림 크레이트로 시작하고 벤더 패치는 프로파일링 필요 시에만 검토한다.

#### 2.1 `corral-code-helper` Rust 패키징, CI/CD 내장 & 전용 수명주기
- **신규 패키지**: `packages/code-intelligence/` (`helper/`에 `corral-code-helper` 바이너리 구성, 참조: 참조 구현 `native의 그래프 패키지/`).
- **빌드 & 배포 통합**:
  - `packages/code-intelligence/package.json`에 `build:helper` (`cargo build --release --locked --manifest-path helper/Cargo.toml`) 추가.
  - `apps/desktop/scripts/prepare.ts`, `apps/desktop/scripts/check-runtime.mjs`에 `local-intelligence`와 같은 호스트 빌드 복사 및 JSONL 핸드셰이크 실행 검증 추가.
  - `.github/workflows/{linux,windows,macos}-distribution.yml`에 Cargo registry/target 캐싱(호스트·툴체인·lockfile·프로필 키)을 추가해 60분/90분 타임아웃 안에 안정적으로 내장 빌드되도록 구성.
  - 헬퍼 바이너리가 없는 환경(소스 체크아웃 미빌드 등)에서는 gracefully unavailable로 동작하고 기존 텍스트 검색/LSP가 깨지지 않게 한다.
- **프로세스 수명주기 & 첫 질의 지연 확인**:
  - stdin/stdout JSONL 무소켓 상주 프로세스로 구동하되, `maxHostProcesses = 12` 일반 명령 슬롯을 점유하지 않는 전용 수명주기(시작 승인, 유휴 종료, 크래시 복구, 서버 종료 시 정리 확인)를 둔다.
  - 구현 중 `scan_lang.rs`의 `has_rules()`가 첫 그래프 질의 시 다수 extractor를 한꺼번에 컴파일해 지연이 크다면, 언어별 지연 초기화로 개선한다.

#### 2.2 상주형 동적 LSP 고도화
- **스펙 선개정**: [harness-contract.md](../specs/harness-contract.md) (H4 코딩 도구와 LSP).
- **대상**: `apps/server/src/files/lsp.ts`, `apps/server/src/files/service.ts` (7083~7270행) (참조: 참조 구현 `core 크레이트의 workspace/src/lsp.rs`).
- **작업**: 현재 질의마다 콜드 스타트 → 1건 조회 → 종료하는 원샷 실행을, **`(worktree, copyGeneration, serverConfig, launchFingerprint, trust)` 단위로 격리된 온디맨드 상주 + generation 기반 취소 + 유휴 자동 종료(예: 2분)**로 전환한다.
- **불변 경계**: 매 요청별 권한 검사, `applyEdit: false`, 응답 크기·개수 상한, `stageLspEdit` 제안 스테이징, 격리 브랜치(isolated arm) 거절 규칙을 그대로 유지한다.

#### 2.3 구조 기반 탐색 도구 & 에이전트 연결
- **대상**: `packages/adapter-pi/src/sdk-worker.ts`, `packages/core/src/coordinator.ts`, `apps/server/src/files/service.ts`, `apps/server/resources/builtin/agents/`(10종 에이전트 — `builtin/coding/`은 스킬 팩이므로 혼동 금지, 수정 후 `pnpm builtin:generate`).
- **작업**: 권한 검증된 구조 탐색 도구(`code_outline`, `symbol_refs`, `call_hierarchy`, `module_imports`, `ast_search` 또는 통합 `code_graph`)를 등록한다(참조: 참조 구현 `core 크레이트의 tools/src/code_graph/`).
- **투명성 & 폴백 경계**:
  - 모든 결과에 `semantic`(LSP) vs `structural`(AST 근사) 출처와 미지원 언어·불완전 범위를 명시한다.
  - LSP 서버가 **미설치**일 때만 AST 그래프로 폴백하며, **권한 거절은 절대 폴백으로 우회하지 않는다.**
  - 캐시 키는 `(workspaceBinding, copyGeneration, root, revision, parserVersion)`으로 격리하고, 구조 매칭 결과를 파일 편집 근거(전체 파일 읽기)로 간주하지 않는다.

#### 2.4 결정론적 AST 슬롭 체크 × `Proof Brief` (구현 중 개선 포함)
- **규칙 반입**: 참조 구현 `core 크레이트의 services/data/tidy-rules/`의 **8개 규칙군 60개 언어별 YAML 파일**(`no-history-comment`, `no-debugger`, `no-empty-catch`, `todo-marker`, `no-nested-ternary`, `no-boolean-literal-compare`, `no-any-cast`, `no-debug-statement`)만 반입한다(외부 포매터 23종 자동 다운로더 제외).
- **구현 중 개선 ① — 호스트 Verdict 어댑터**: `corral-code-helper --scan`은 매치나 파일별 오류가 있어도 exit 0으로 종료하므로, 호스트 어댑터에서 심각도 정책(`error`/`warning`/`info`), 규칙별 통과·경고·실패 판정, 파일 오류 시 불완전 스캔(`inconclusive`) 변환을 명시적으로 구현한다.
- **역할 분리**:
  1. **실행 중 읽기 전용 진단 도구**: `builder` 또는 워크플로가 원할 때 호출해 `reviewer` 전에 자가 점검(자동 덮어쓰기·무조건적 워크플로 차단 금지).
  2. **사후 `Proof Brief` 비교 체크**: `apps/server/src/background-checks/scheduler.ts`, `apps/server/src/proof-brief/assemble.ts`, `apps/studio/src/pages/changes/brief/ChecksCompare.tsx`에 연결.
- **구현 중 개선 ② — Base/Head 쌍 실행 & Finding 단위 비교**: 현재 `background-checks`는 `end_tree`(Head)만 돌려 Base가 없으면 `only_on_head`, 양쪽 모두 기존 경고가 있으면 새 슬롭이 생겨도 `unchanged`로 뭉개진다. AST 슬롭 체크에 한해 `baseTree`와 `headTree` 양쪽을 고속 스캔하고 finding 단위 차분(이번 변경에서 새로 유입된 슬롭 vs 기존 슬롭 vs 해소된 슬롭)을 `ChecksCompare`에 정확히 드러내도록 개선한다.

---

### Stage 3: 비파괴 더티 워크트리 분기 & 조인 신뢰성 강화

#### 3.1 Direct(원본 폴더) → Worktree 비파괴 이중-트리 더티 스냅샷 옵션
- **스펙 선개정**: [workbench.md](../specs/workbench.md) (워크트리 생성 옵션).
- **대상**: `apps/server/src/files/service.ts` (1747~1833, 4211, 10749~10852행) (참조: 참조 구현 `core 크레이트의 scm/src/worktree/carry.rs:294-480`, `isolated/snapshot.rs:92-172`).
- **작업**:
  - 일반 워크트리 생성(`createWorktree`)에 명시적 소스 선택 옵션(기본: 깨끗한 커밋에서 시작 vs 선택: 원본 폴더의 현재 미커밋 변경 포함)을 추가한다.
  - 원본 폴더를 `reset --hard`로 비우지 않는 **비파괴 이중-트리 스냅샷**(`HEAD` + `staged index` tree + `working tree` [tracked + non-ignored untracked])으로 두 트리를 모두 검증·복원해 staged vs unstaged 경계까지 보존한다.
  - **거절 & 검증 경계**: 미해결 merge, 더티 submodule, `intent-to-add`, 중첩 저장소, 지원 불가 Git 필터, 다른 base branch 선택 시 source HEAD 불일치에 대한 명확한 거절 규칙과 Corral 제외 경로·크기/파일 수 상한을 적용한다. 논리 Git 상태 검증은 `paddock-setup` 실행 전에 수행한다.

#### 3.2 `setupCommand` 캐시 친화 개선
- **대상**: `apps/server/src/files/paddock-setup.ts`, [paddock-setup.md](../specs/features/paddock-setup.md).
- **작업**: `.env*` 자동 전파나 가변 `node_modules`/`.venv` 직접 공유는 도입하지 않고([execution-and-safety.md](../specs/execution-and-safety.md)의 격리 경계 유지), 기존 `setupCommand` + `CORRAL_SOURCE_DIR`에서 패키지 매니저의 안전한 전역 스토어 캐시(`pnpm` store, `uv` cache 등)를 활용하는 프리셋·진단 안내를 보강한다.

#### 3.3 조인 프리플라이트 & 복구 증거 강화
- **대상**: `apps/server/src/files/branch-merge.ts`, `apps/server/src/files/join-apply.ts`, `apps/server/src/files/whole-copy-plan.ts`, `apps/server/src/files/service.ts` (3566~3585, 3995~4095행).
- **작업**: 기존 `git merge-tree --write-tree` 3-way 계획, 헝크 단위 `git apply --check`, 저널·해시 검증·백업 롤백 설치기(`join-apply.ts`)를 유지하면서, `whole-copy-plan.ts` 충돌 프리뷰와 부분 설치 실패·동시 외부 수정·서버 재시작 뒤 `verified` vs `uncertain` 복구 증거 회귀 테스트를 보강한다.

---

### Stage 4: TokenEconomizer-호환 2계층 SQLite 메모리 & 로컬 개발용 인증 화면 검증

#### 4.1 기존 자산 통합형 SQLite 2계층 메모리 & 온디맨드 `recall`
- **스펙 선개정**: [local-intelligence.md](../specs/features/local-intelligence.md) (FTS 후보 선택적 리랭킹 허용 범위 명시), 신규 메모리/회상 기능 스펙(`docs/specs/features/_template.md`).
- **대상**: `packages/storage-sqlite/src/database.ts`, `apps/server/src/session-search.ts`, `apps/server/src/session-deletion.ts`, `apps/server/src/projects/materials.ts`, `packages/local-intelligence/src/engine/engine.ts`, `packages/adapter-pi/src/sdk-worker.ts`.
- **2계층 소유권 분리**:
  1. **`curated_memories` (사람 승인 규칙 계층)**: 기존 `ProjectMaterials`(`materials.json` append-only 버전 보관)과 **TokenEconomizer 루프(`ProjectExperience` → `HarnessProposalDialog`)**의 소유권을 그대로 보존한다. 자동 요약·백그라운드 작업이 절대 수정·병합·삭제·무단 자동 주입하지 못한다. `ProjectExperience`의 등록 검사 소유권·지문·리비전·종료 확인·`≥2` 세션·반증·사람 적용 전 재검증 규칙을 그대로 유지한다(AST 규칙 카운트만으로 후보 승격 금지).
  2. **`session_recalls` (파생 회상 인덱스 계층)**: 기존 SQLite `session_search_v1`(FTS5 trigram)과 `conversation_summaries`의 구조를 훼손하지 않고, 별도 파생 회상 테이블에 과거 세션·회의 요약과 원문 참조 포인터를 저장한다. 회상된 텍스트는 항상 비신뢰 참고 데이터로 취급하며 권한을 부여하거나 현재 지시를 덮어쓰지 않는다.
- **한/영 검색 & 선택적 로컬 임베딩 리랭킹**:
  - 참조 구현 `core 크레이트의 services/src/memory/ko_morph.rs`(142줄 모델리스 조사·어미 정규화)를 **순수 TypeScript**로 이식해 한/영 혼합 FTS5 질의를 개선하고, 3자 미만 짧은 한글 질의 폴백을 보존한다.
  - 이미 탑재된 `@corral/local-intelligence`(`EmbeddingGemma 2 270M`, `query`/`document` 접두어 이미 존재, 768차원 정규화 벡터)를 **FTS5 후보에 대한 선택적 하이브리드 리랭킹**에 연결한다(별도 벡터 DB 불필요).
  - 로컬 AI가 미설치면 FTS5만으로 정상 동작하고, 단일 추론 슬롯(`QUEUE_LIMIT = 16`)이 진행 중인 회의 선택·실행 작업을 방해하지 않도록 백그라운드 배치를 분리한다. 세션 삭제 전파, 프로젝트 경계, 모델 버전 무효화를 강제한다.
- **온디맨드 `recall` 도구**: FreeHand 원칙에 따라 과거 기록을 프롬프트에 자동 주입하지 않고, 모델이 필요할 때 프로젝트 범위·허용 출처·유계 발췌가 강제된 `recall` 도구로 회상한다.

#### 4.2 로컬 개발용 인증 화면 `Proof Brief` 검증 (크로스플랫폼 네이티브 방식)
- **스펙 선개정**: [browser-tab.md](../specs/features/browser-tab.md), [proof-brief.md](../specs/features/proof-brief.md), `apps/server/resources/builtin/browser/skills/corral-browser-verification/SKILL.md`.
- **대상**: `apps/server/src/proof-brief/{pair-capture.ts,browser.ts}`, `apps/server/src/preview/{proxy.ts,tools.ts}`, `apps/server/src/pull-requests/images.ts`, `apps/server/src/processes/connection-owner.ts`, `packages/adapter-pi/src/{browser-policy.ts,browser-launcher.ts}`, `apps/desktop/src/browser-tabs.ts`.
- **단계적 구현 순서 (Origin·리디렉션·프라이버시 함정 해소)**:
  1. **관리형 프리뷰 실시간 로그인 인계 즉시 활용**: 기존 `Take control` / `Return control` 수동 로그인/MFA 흐름을 로컬 개발 앱 검증 경로로 문서화·연결.
  2. **호스트 비공개 인증 프로필 (`authState`)**: 공유 `.corral/` 밖(`0o600`)에 저장하고 명시적 **Origin + 시나리오 바인딩**을 갖는 로컬 Playwright `storageState` 프로필을 지원한다. `http://proof.test`(Proof Brief) · `http://127.0.0.2:<port>`(관리형 프리뷰) · `http://127.0.0.1:<port>`(등록 브라우저 fixture) · 개발자의 `localhost:<port>` 간 **Origin 불일치**, `proxy.ts`의 쿠키 Domain/Host/Origin 재작성·외부 리디렉션 정책, `browser-launcher.ts`의 리디렉션 차단, CSRF/Referer/SameSite 동작을 명시적으로 처리하고 테스트한다.
  3. **Base/Head 독립 컨텍스트 주입**: `pair-capture.ts`가 Base와 Head 각각 독립 컨텍스트에 `authState`를 시드하고, 캡처 전 인증 상태 유지 assertion(로그인 페이지 리디렉션·토큰 만료/회전 감지)을 확인한다.
  4. **인증 캡처 기본 비공개 마킹**: 쿠키·`storageState` 원문은 로그·프롬프트·트레이스·공개 export에 절대 남기지 않고, 인증 상태로 찍은 스크린샷·스냅샷 텍스트도 기본 `private`로 마킹해 공개 PR 이미지 업로드 후보(`pull-requests/images.ts`)에서 기본 제외한다.
  5. **선택적 Electron 파티션 내보내기**: 위 Origin·변환 테스트 통과 후, Corral 데스크톱 프로젝트 영속 파티션(`persist:corral-browser-<hash>`)에서 Playwright `storageState`로 선택 내보내기(`hostOnly`, `path`, `expiry`, `HttpOnly`, `Secure` 비다운그레이드, `SameSite`, `localStorage`/`IndexedDB`)를 추가한다.
- **플랫폼 참고**: Linux와 Windows에서 즉시 동작하며, macOS까지 인증 `pair-capture`를 지원하려면 `apps/server/src/processes/connection-owner.ts` (14~52행)의 Darwin 소켓 소유권 검증을 선행 구현한다.

---

## 3. 단계 완료 시 공통 체크리스트 및 검증 명령

각 단계를 마치는 커밋에서 아래 명령을 실행하고, 본 문서의 **§1 단계별 진행 상황** 표를 갱신한다.

```sh
# 1. 계약 / 내장 자산 변경 시
pnpm contracts:generate
pnpm contracts:check
pnpm builtin:generate

# 2. JS 의존성 변경 시
pnpm deps:check

# 3. 코드 품질·래칫·타입 검사
pnpm lint
pnpm typecheck

# 4. 단계별 타깃 테스트 (예시 — 변경 패키지에 맞게 선택)
pnpm exec vitest run --project core --project adapter-pi --project server --project react --project studio

# 5. Stage 2 이후 네이티브 헬퍼 변경 시
pnpm --filter @corral/code-intelligence build:helper
```

### 매 단계 자체 감사 항목
- [x] 동작 변경·비목표 조정에 대해 `docs/specs/` 선개정 및 대표 반례 테스트가 반영됐는가?
- [x] FreeHand 조건부 프롬프트·원문 `read_artifact` 접근 및 TokenEconomizer `ProjectExperience` 루프가 훼손되지 않았는가?
- [x] `git diff`에 참조 프로젝트명이 0건인가?
- [x] 허용 예외 외 문서·UI·스크립트에 `Paddock`/`패독`이 0건인가?
- [x] 실행한 명령과 결과, 미검증 범위를 구분해 보고했는가?
