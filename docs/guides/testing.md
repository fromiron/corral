# 테스트 운영

개발 중에는 바꾼 동작을 가장 가까이서 확인하는 테스트부터 돌린다. PR의 기본 브라우저 검사는 Chromium 스모크 두 건이다. 확장 검사, 화면 전이, 성능, [출시 검증](release.md)은 확인하는 범위가 다르다. 일반 CI와 아래 로컬 검사는 실제 모델이나 유료 검색을 호출하지 않는다.

## 준비

저장소 루트에서 [고정 Node 버전](../../.node-version)과 [pnpm](../../package.json)을 사용한다. 다음 테스트에는 별도 도구가 필요하다.

- [리베이스 뒤 원격 이력을 올리는 테스트](../../apps/server/test/user-git-remote.test.ts)에는 Git 2.46 이상이 필요하다. [전송 주소를 하나로 고정](../specs/workbench.md#리베이스-뒤-원격-이력-변경)할 수 있어야 한다.
- [병합·리베이스 서명 테스트](../../apps/server/test/user-git-sequence.test.ts)는 OpenSSH의 `ssh-keygen`으로 임시 서명 키를 만든다.
- Linux의 [검사 프로세스 격리 테스트](../../apps/server/test/verification-runner.test.ts)에는 Bubblewrap(`/usr/bin/bwrap`)이 필요하다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @corral/studio exec playwright install chromium
```

Linux 시스템 의존성도 설치하려면 `chromium` 앞에 `--with-deps`를 넣는다. 확장 검사나 출시 전에는 `pnpm --filter @corral/studio exec playwright install firefox`도 실행한다.

서버를 쓰는 스모크·확장·흐름 검사는 `apps/studio/dist`를 사용한다. [서버 하네스](../../apps/studio/e2e/server/harness.ts)는 빌드가 있는지만 확인한다. 현재 소스를 빌드하지 않았다면 `pnpm --filter @corral/studio build`를 먼저 돌린다.

## 검사 선택

| 명령 | 확인할 내용 |
| --- | --- |
| `pnpm test` | 단위·계약·통합 테스트와 Chromium에서 Storybook의 axe 검사. [Vitest 기본 제한](../../vitest.defaults.ts)은 건당 15초, [Storybook](../../packages/react/vitest.storybook.config.ts)은 60초다. 개별 테스트의 설정이 우선한다. |
| `pnpm test:e2e` | [기본 스모크](../../apps/studio/e2e/server/smoke.spec.ts) 두 건. 일반 요청의 전송·답변·새로고침과 `/plan`이 한 메시지에만 적용되고 새로고침 후에도 남는지 확인한다. 서버를 쓰되 응답은 로컬에서 모의한다. |
| `pnpm test:e2e:extended` | [확장 검사](../../apps/studio/playwright.extended.config.ts)의 `chromium`, `firefox`, `server` 프로젝트. Firefox는 Studio, 접근성, 명령 팔레트, 좁은 실행 화면만 다룬다. |
| `pnpm storybook:themes` | 토큰·테마 변경 시 모든 스토리의 라이트·다크·내장 테마별 접근성을 확인한다. `pnpm test`와 별개다. `pnpm storybook:themes builtin:nord dark`처럼 대상을 고를 수 있다. 잘못된 이름은 실행 전에 거절한다. |
| `pnpm test:performance` | [최적화 빌드의 고정 부하와 지연 검출](#성능)을 측정한다. |

특정 회귀는 파일과 프로젝트를 지정한다. 로컬 확장 검사는 `5179` 포트의 기존 서버를 재사용할 수 있다. 다른 작업 트리의 서버가 떠 있지 않은지 먼저 확인한다.

```sh
pnpm test:e2e:extended e2e/server/server.spec.ts --project=server --workers=1
```

## 마지막 검증 절차

합칠 커밋에서 [PR 워크플로](../../.github/workflows/pr.yml)의 순서로 한 번씩 실행한다. `pnpm lint`는 무시되지 않은 미추적 파일도 읽는다. 다른 변경이 섞여 있다면 해당 커밋을 별도 작업 트리에 꺼낸다. 동시 빌드나 테스트가 시간 측정에 영향을 주지 않도록 아래 명령은 순서대로 실행한다.

```sh
pnpm contracts:check
pnpm lint
pnpm typecheck
pnpm test --maxWorkers=2
pnpm test:dev
pnpm build
pnpm test:e2e
```

[CI의 Vitest 워커 수](../../vitest.config.ts)는 2다. 실패한 단계에서 멈추고 [실패 원인](#흔들리는-테스트-분류-절차)을 확인한다. 각 명령의 결과, 건너뛴 검사와 이유를 기록한다.

| 변경 범위 | 추가 검사 |
| --- | --- |
| 직접 의존성, Node 지원 범위, 잠금 파일, 의존성 검토 기록 | `pnpm deps:check` |
| `tools/release/` 또는 `tools/deps/` | `pnpm test:release`. `pnpm test`는 이 Node 테스트를 실행하지 않는다. |
| `apps/server/resources/builtin/` | 전체 `pnpm test`는 [생성 파일 일치 검사](../../apps/server/test/builtin-skills.test.ts)를 포함한다. 이 검사만 하려면 `pnpm builtin:check`를 쓴다. |
| `apps/` 또는 `packages/`의 동작 | 관련 확장 스펙과 아래의 해당 흐름 장면을 고른다. 여러 단계의 작업 계획을 마칠 때는 `pnpm test:e2e:extended --workers=2`로 세 프로젝트를 모두 실행한다. |
| 동작을 보존한 파일 이동과 경로 수정만 있음 | 각 커밋의 `git show -M --stat`과 `git show -M -U0`으로 변경 줄이 import·mock·worker·asset·링크 경로에 한정되는지 확인하면 기본 스모크로 갈음한다. |

테스트 밖에서 실제 브라우저 Studio의 사용자 여정을 기록하려면 [verify-corral](../../.claude/skills/verify-corral/SKILL.md)을 참고한다. 모델 호출을 막은 서버에서 확인한 결과는 [데스크톱 패키지 검증](../../apps/desktop/README.md)과 구분한다.

## 흔들리는 테스트 분류 절차

1. Playwright는 같은 출력 폴더를 다음 실행 때 지운다. 먼저 실패한 trace와 보고서를 보존한다. 일반 E2E와 흐름 장면은 `apps/studio/test-results/`, 성능 검사는 루트의 `test-results/performance/`를 쓴다. 아래 예시는 일반 E2E 결과를 아직 없는 경로에 복사한다. 로컬 경로나 본문이 든 trace는 공개하지 않는다.

   ```sh
   mkdir -p test-results
   saved=$(mktemp -d test-results/failed-XXXXXXXX)
   cp -R apps/studio/test-results/. "$saved/"
   ```

2. 실패 메시지와 trace에서 대상 부재, 입력 가림, 서버 실패를 구분한다. 브라우저 미설치, Node 버전 차이, 오래된 Studio 빌드, 다른 서버의 포트 점유는 환경을 바로잡은 뒤 해당 단계부터 확인한다.
3. 변경한 테스트와 관련 코드는 회귀 가능성부터 조사한다. 실패한 파일을 워커 하나로 따로 돌린다. Vitest는 `pnpm test apps/server/test/builtin-skills.test.ts --maxWorkers=1`처럼 경로를 준다. Playwright는 실패한 프로젝트와 파일을 지정한다.
4. 원인을 가리려면 병합 기준 커밋에서 같은 검사를 실행한다. 아래 예시의 `origin/develop`은 실제 병합 대상에 맞춘다. 새 경로를 쓰고, 파일을 옮겼다면 기준 커밋의 옛 경로로 테스트한다. E2E라면 해당 트리에서 빌드부터 한다.

   ```sh
   base=$(git merge-base HEAD origin/develop)
   git diff -M --name-status "$base" HEAD
   git worktree add --detach ../corral-base "$base"
   (cd ../corral-base && pnpm install --frozen-lockfile)
   ```

   비교를 마치고 필요한 증거를 보존한 다음 원래 저장소에서 `git worktree remove ../corral-base`로 이번에 만든 작업 트리만 정리한다.

| 관측 결과 | 대응 |
| --- | --- |
| 전체 실행에서 실패하고 단독으로 통과 | 두 결과와 trace 위치를 함께 기록한다. 단독 통과로 첫 실패를 덮지 않는다. |
| 기준 커밋에서도 같은 원인으로 실패 | 기존 실패로 보고한다. 별도 요청 없이 관련 없는 코드를 바꾸지 않는다. |
| 변경으로 생긴 실패 | 합치기 전에 고친다. 실패한 사례와 직접 영향을 받는 검사를 다시 확인한다. 새 후보가 통과해야 하는 CI와 출시 검증은 해당 후보에서 실행한다. |

## 데모

`pnpm dev`로 띄운 Studio의 `/demo`에서는 프로젝트나 실제 모델 없이 요청을 보내고 진행과 결과를 확인할 수 있다. [데모 검사](../../apps/studio/e2e/demo.spec.ts)는 모의 모델 표시, 예제의 첫 검사 실패와 보완 후 완료, `/api/v1/` 요청이 없음을 확인한다. 완료한 예제의 Brief에서 이전 검사 결과가 모의 재검사 전까지 남는지, 좁은 한국어 화면에서도 모의 실행 표시가 보이는지도 확인한다. 워커의 명령 중복, 재생 순서와 취소 경계도 별도로 확인한다.

브리프의 대화·완성 예제는 `pnpm test:e2e:extended e2e/demo.spec.ts --project=chromium --workers=1`로 확인한다. 전후 흐름, 양쪽 소스 줄과 닫은 뒤의 초점, 작은 화면에서 마지막 단계와 재검사 동작을 확인한다. 서버가 보존한 과거 실행은 먼저 Studio를 빌드하고 `pnpm test:e2e:extended e2e/server/files.spec.ts --project=server --workers=1 -g 'recorded Brief|older answer'`로 확인한다.

전체 출시 게이트는 `CORRAL_STATIC_DEMO=1`로 `5181` 포트에 production 빌드를 띄운다. Chromium과 Firefox에서 각 프로젝트가 선택한 Studio·접근성 검사를 돌린다. 데모 전용 파일은 Chromium에서 실행하고 개발 소스를 직접 불러오는 워커 검사는 이 단계에서 제외한다.

## 흐름 장면

타임라인, 실행 행, 입력창, 활동 표시, 사이드바 대화 행이나 회의를 바꾸면 [관련 장면](../../apps/studio/e2e/flow/)을 고른다. [입력 흐름](../specs/features/composer-flow.md)과 [세션 패널](../specs/features/session-panel.md)의 동작을 실제 화면에서 확인한다. 기본·확장 E2E와 별도로 실행한다.

```sh
pnpm --filter @corral/studio exec playwright test --config playwright.flow.config.ts
```

[장면 측정](../../apps/studio/e2e/flow/scene.ts)은 Chromium 워커 하나로 `apps/studio/test-results/flow/report.json`에 기록한다. 워커를 늘리면 같은 보고서에 동시에 쓴다. 전후 스크린샷은 장면별 하위 폴더에 저장한다. 선택 영역처럼 촬영으로 화면이 바뀌는 단계는 `noShots`를 쓴다. `CORRAL_FLOW_SHOTS`로 추가 복사 위치를 지정할 수 있다.

| 관측 구간 | 기준 |
| --- | --- |
| 기존 대화 항목과 사이드바 행 | 컨테이너 안에서 이동 1px 이하. `resultLine`은 결과 한 줄 삽입, `bodyGrows`는 위쪽 실행 본문이 커진 만큼의 이동을 해당 단계에서만 허용한다. |
| 끝을 따라갈 때와 위로 올려 읽을 때 | 끝 간격 변화 또는 화면 안의 항목 이동이 1px 이하다. 의도해 위치를 바꾸는 `jump`는 컨테이너 이동 기준만 적용하고, 끝까지 한 화면에 들어가면 끝 간격 검사를 생략한다. |
| 입력창 아래 가장자리 | 이동 0px. 첫 전송처럼 의도한 전환은 `inputExempt`에 이유를 적는다. 끝 간격 예외도 `tailExempt`로 기록한다. |
| 상태 표시 | 보이는 대상에 식별자가 있어야 하고 같은 대상의 상태가 중복되면 안 된다. 사이드바의 세션 행에는 상태 이름을 붙이지 않는다. |
| 1280×800에서 상단 줄과 대기 중 입력창의 높이 합, 본문 너비 | 일반 대화는 200px 이하와 720~760px, 회의는 220px 이하와 640~760px다. |

## 성능

`pnpm test:performance`는 `dist-performance`에 별도 최적화 빌드를 만든다. 일반 빌드에는 `/performance` 경로가 없다. [고정 부하 검사](../../apps/studio/e2e/performance/performance.spec.ts)는 Chromium 1280×800, 워커 하나로 실행한다.

- 한 Run에 작업 20개, 완료 실행 100개와 활성 실행 1개, 과거 이벤트 10,000개를 준비한다. 로컬 HTTP·SSE·SQLite를 거쳐 101개 실행을 복원하고 오래된 기록과 최근 기록의 상세를 연다.
- 초당 텍스트 프레임 50개를 목표로 스트리밍하며 지시 100건을 보낸다. 실제 수신률은 **초당 49개 초과**여야 한다. HTTP 접수 p95는 **200ms 이하**, 서버 커밋부터 브라우저 레이아웃 반영 후 다음 애니메이션 프레임까지의 p95는 **300ms 이하**다.
- 타임라인 DOM은 60행 미만으로 유지한다. 실행 관계가 그대로인 구간에는 캔버스 DOM 변경이 없어야 한다. 스트리밍 중에도 상세를 열고 닫으며 실행 트리를 이동할 수 있어야 한다.
- 반례에서는 5건에 커밋 전 지연과 커밋 후 SSE 지연을 각각 500ms 넣는다. 두 지연 기준을 모두 넘었다고 검출해야 테스트가 통과한다.

`test-results/performance/` 아래의 `measurements.json`에서 빌드 자산 SHA-256, 장비, 브라우저와 Node 버전, 커밋 시각과 개별 표본을 비교한다. `cpu-profile.cpuprofile`, `cpu-flamegraph.svg`, `delay-detection.json`도 함께 보관한다. 합성 부하로 잰 로컬 처리 시간에서 실제 모델이나 원격 네트워크 성능을 추론하지 않는다.

## 추가·수정 기준

- 데이터·권한·취소·명령·상태 전이는 단위·통합 테스트로 확인한다. 실제 포인터, 포커스, 키보드, 새로고침과 서버 연결처럼 브라우저가 필요한 경계만 E2E로 남긴다.
- 선행 상태는 fixture나 API로 준비한다. 검증할 동작은 실제 UI에서 조작한다. 가려진 입력을 `force`, 직접 DOM 이벤트, 임의 대기로 우회하지 않는다.
- [패널 도우미](../../apps/studio/e2e/workbench.ts)의 `openPanelTab`, `openPane`, `selectPanelTab`, `closePanel`을 쓴다. 이전 요청은 `openPanelTab(page, 'Trace', { run })`으로 고른다. 같은 이름의 문서와 원본 파일은 폴더·원본 표시가 포함된 접근 가능한 이름으로 구분한다.
- 결과는 정확한 Run 상태나 확정 결과로 기다린다. 검토·승인·보완이 있으면 요청 전체의 판정도 확인한다. 테스트 하나에는 사용자 결과 하나를 둔다.
- 기본 스모크를 두 흐름으로 유지하고 상세 회귀는 해당 영역에서 검증한다. 재시도는 0이다. 테스트를 통과시키려고 합격선을 낮추거나 시나리오를 삭제하지 않는다.
