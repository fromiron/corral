<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="Corral">
</p>

<h1 align="center">Corral</h1>

<p align="center"><strong>Run free. See everything.</strong></p>

<p align="center">AI 코딩 에이전트를 위한 Glass-box 개발 환경입니다.</p>

<p align="center"><strong>Observe · Compare · Verify</strong></p>

<p align="center">
  <a href="#내려받기">내려받기</a> ·
  <a href="docs/guides/quickstart.md">빠른 시작(영문)</a> ·
  <a href="#소스에서-빌드">소스에서 빌드</a> ·
  <a href="#문서">문서</a> ·
  <a href="README.md">English</a>
</p>

에이전트가 버그를 고쳤다고 하면 답변 옆에서 바로 코드 차이를 열어 보세요. 어떤 버전이 검사를 통과했고 그 뒤에 무엇이 바뀌었는지 확인할 수 있습니다. Corral은 한 대화에 Git 워크트리와 검토 기록을 함께 둡니다. 다른 방법도 시도해 보고 싶다면 별도의 워크트리에서 실행한 뒤 결과를 비교하세요.

![결제 오류를 수정하는 Studio 모의 실행. 답변 옆에 바뀐 파일 두 개와 checkout.mjs의 코드 차이가 열려 있고, 근거에서 결제 오류 검사가 통과했습니다.](docs/assets/readme/workbench-review.ko.png)

> [!WARNING]
> **알파 버전입니다.** 이 문서는 현재 브랜치의 소스 기준입니다. 버전마다 기능과 저장 형식이 달라질 수 있습니다. 설치할 버전의 파일과 안내는 [Releases](https://github.com/fromiron/corral/releases)에서 확인하세요.

## 시작하기

- **모델 없이 둘러볼 때**는 [데스크톱 앱](#내려받기)을 설치하고 첫 화면에서 **모델 없이 데모 보기**를 연 뒤 **예제 실행**을 누르세요. 모델이 연결되지 않은 대화에서는 **시뮬레이션 데모 체험**으로 같은 데모를 엽니다. 데모에서 나오면 쓰던 초안을 이어 쓸 수 있습니다.
- **실제 모델을 쓸 때**는 **설정 → 모델 → 연결 → 공급자 추가**를 여세요. 지원하는 구독, API 키, OpenAI 호환 엔드포인트나 외부 에이전트를 연결할 수 있습니다. 로컬 모델과 Hive의 DeepSeek 설정은 [모델 연결](docs/guides/models.ko.md)을 참고하세요.

### 요청 보내기

**새 대화**에서 모델을 고르세요. 간단한 질문이라면 폴더를 준비할 필요가 없습니다. 코드를 고칠 때는 [빠른 시작(영문)](docs/guides/quickstart.md)을 따라 하거나, 결제 화면이 있는 프로젝트에서 다음과 같이 요청해 보세요.

> 결제에 실패하면 같은 오류가 두 번 뜹니다. 중복만 없애고 다른 오류는 처음 나타난 순서대로 보여 주세요. 회귀 테스트도 추가해 주세요.

1. **설정**의 **프로젝트** 묶음에서 프로젝트를 골라 원본 폴더를 연결하세요. 프로젝트에서 공유하는 스킬, 검사와 준비 명령은 내용을 읽고 신뢰 여부를 결정하세요.
2. **다음 요청의 실행 위치**에서 **워크트리**를 선택하면 Git 작업 사본을 따로 만듭니다. 기본값은 커밋에 저장된 파일입니다. 로컬 편집까지 가져오려면 **원본 HEAD + 미커밋 변경**을 선택하세요. **원본 폴더**에서 실행하면 Corral의 파일 도구는 읽기만 할 수 있지만 명령은 원본을 바꿀 수 있습니다.
3. **권한**을 확인하고 보내세요. 권한을 막 바꿨다면 Corral은 저장이 확인된 뒤 워크트리를 준비하고 새 실행을 시작합니다. 저장에 실패하면 초안을 유지합니다. 권한 저장을 다시 시도한 뒤 직접 보내세요.

대화 목록의 **초안** 표시로 이 기기에서 쓰던 대화를 찾을 수 있습니다. 여러 프로젝트에서 자주 쓰는 대화를 고정해 두세요. 답변이나 승인을 기다리는 작업은 **확인 필요**에 모입니다. 멈춘 이유를 읽고 그 자리에서 바로 답하세요. Studio를 쓰는 동안 다른 대화에서 실행이 성공하거나 실패한 경우, 또는 응답이 필요할 때 [앱 내 알림](docs/specs/features/in-app-notifications.md)을 눌러 해당 대화로 이동할 수 있습니다.

### 비서에게 묻기

사이드바 맨 위의 [비서](docs/specs/features/assistant.md)는 모든 프로젝트를 압니다. **현황**에는 기다리는 일, 하고 있는 일, 끝난 일이 나오고, 끝난 일 중에서는 검사에 실패했거나 아직 반영하지 않은 변경이 있는 것이 먼저 보입니다. 현황은 Corral의 기록으로 그리므로 모델이 없어도 볼 수 있습니다.

다음에 할 일을 물으면 비서가 봇, 회의, 작업을 카드로 제안합니다. 카드의 버튼을 누르기 전에는 아무것도 만들지 않습니다. 비서는 파일을 고치거나 명령을 실행하지 않습니다.

## 실행 살펴보기

대화 옆에 편집기, 터미널, 브라우저를 열어 두세요. 작업 중에 방향을 바꾸려면 같은 작성창에서 메시지를 보내세요. 지금 하는 일이 끝난 뒤 처리할 요청은 **Alt+Enter**로 대기열에 넣습니다. 작성창 위 활동 줄에서 진행 상황을 보고 작업을 중지할 수 있습니다.

### 여러 방법 비교하기

보내기 전에 **모델 비교**에서 모델을 둘 이상 고르면 같은 요청을 모델마다 별도 대화로 보냅니다. Git 프로젝트에서는 같은 시점에서 출발해 서로 다른 워크트리에서 작업합니다. 답변, 설정, 코드 차이, 검사 결과와 보고된 사용량을 나란히 볼 수 있습니다.

### 결과 검토하기

답변 아래의 **변경 검토**를 누르세요. 대화 옆에 변경이 열리고, 바뀐 파일과 그 **근거**를 위에서 아래로 읽습니다.

- 파일을 그 자리에서 펼쳐 읽고, 줄에 의견을 달고, **검토함**으로 표시하세요. **수정 요청**을 누르면 의견을 에이전트에게 돌려보냅니다.
- **검사**에서 프로젝트에 등록한 검사의 출력을 확인하세요. 실행이 끝난 뒤 검사가 실패하면 Corral이 시작 버전에서도 같은 검사를 돌려 **새로 실패**인지 **변경 전에도 실패**인지 알려 줍니다. 파일이 바뀌면 검사를 다시 실행하세요.
- 시각 비교 시나리오를 등록했다면 두 버전의 브라우저 캡처도 비교할 수 있습니다.
- **반영** 버튼으로 변경을 원본 폴더에 가져옵니다. 옆 메뉴에서는 반영하지 않고 승인만 기록할 수 있고, 승인은 검토한 버전에만 적용됩니다. 반영하지 않은 변경이 남은 대화는 완료로 처리하지 않습니다.
- 브랜치로 공유하려면 **⋯** 메뉴의 **Git**에서 커밋하고 푸시하세요. 풀 리퀘스트를 열 때 **병합 대상** 브랜치를 고르고 본문과 첨부할 근거를 확인하세요.

실행이 중단되면 그 답변 끝에서 **멈춘 곳에서 이어 하기**를 누르세요. 이어 갈 지점이 없으면 **원래 요청 다시 실행**으로 처음부터 다시 시작합니다.

### GitHub에서 일 시작하기

GitHub CLI(`gh`)로 로그인하면 **이슈**와 **풀 리퀘스트**에서 연결된 여러 github.com 저장소를 검색하고 조건을 저장할 수 있습니다. 항목을 고르고 **대화 시작**을 누르면 해당 자료를 첨부한 초안이 열립니다. 보내는 시점은 직접 정합니다.

**세션 상세**에서 연결된 PR을 여세요. **브리프**에서 비교 근거를, **요약**에서 본문과 리뷰어를, **타임라인**에서 논의를, **코드**에서 파일별 변경을 볼 수 있습니다. CI가 실패하면 로그를 읽고 **실패한 검사 다시 실행**을 누르세요. Corral은 기준과 대상 양쪽의 파일 상태가 일치할 때만 로컬 근거를 PR에 연결합니다. PR에 바이너리가 섞여 있어도 내용이 온전한 텍스트 파일은 검토할 수 있습니다.

## 계획과 자문, 회의

**새 회의**에서 팀을 고르거나 참가자를 직접 정하고, **따로 답하기**로 각자 독립적인 답을 받으세요. 대화 옆 결정판에서 고를 것과 이견을 정한 뒤 **작업으로 넘기기**로 바로 시작하거나 초안으로 남길 수 있습니다. 넘긴 작업의 결과도 회의에서 보고 같은 참가자에게 다시 물을 수 있습니다.

자주 부르는 참가자는 **라이브러리 → 봇**에 [봇과 팀](docs/specs/features/meeting-bots.md)으로 저장하세요. 기본 봇과 팀은 바로 쓸 수 있고, 팀은 파일로 내보내고 다른 곳에서 가져올 수 있습니다. 답변의 한 구절, 내 요청, 변경에 단 의견에서도 회의를 엽니다.

원하는 결과를 평소처럼 말하면 에이전트가 필요한 단계와 도구를 판단합니다. 계획부터 상의하려면 메시지 앞에 `/plan`을 붙이세요. 이번 요청에서 구현과 검증, 보완까지 이어 가게 하려면 `/persistent`를 쓰세요.

**어드바이저**를 켜면 에이전트가 판단에 도움이 필요할 때 다른 모델에 의견을 물을 수 있습니다. 답변을 받은 뒤 직접 검토를 요청할 때는 **한 번만 검토**에서 모델을 고르세요. 원문 아래에 검토 의견이 표시됩니다. 두 경우 모두 모델 호출 비용이 들 수 있습니다.

대체 답안이 있으면 **이 답안 채택**으로 이 기기에서 볼 답변을 바꿀 수 있습니다. **원문으로 복귀**로 되돌릴 수 있습니다. **조언 반영해 다시 작업**은 보내기 전에 편집할 수 있는 초안을 만듭니다. 파일 변경은 **변경**에서 따로 검토하고 승인하세요.

## 다시 쓰고 자동화하기

- **라이브러리**에서 에이전트에게 줄 스킬, 봇, MCP 서버, Hook과 확장, 그리고 이를 묶는 하네스를 관리합니다.
- 프로젝트 설정의 **예약**은 요청을 되풀이합니다. 매번 실행하거나, 파일이나 열린 풀 리퀘스트가 바뀌었을 때만 실행하게 할 수 있습니다. [예약 실행](docs/specs/features/scheduled-runs.md)을 참고하세요.
- **다른 코딩 에이전트**가 `corral mcp`로 Corral에 작업을 맡기고, 상태를 확인하고, 등록한 검사를 돌릴 수 있습니다. 승인과 질문은 여전히 사용자가 답합니다. 명령은 **설정 → 앱 정보 → 다른 에이전트에 연결**에서 복사하세요. [밖에서 맡기기](docs/specs/features/external-work.md)를 참고하세요.

## 기록이 남는 곳과 확인 가능한 범위

데스크톱 앱은 로컬 서버를 실행하고 대화와 실행 이력을 SQLite에 저장합니다. 보내지 않은 초안은 이 기기의 브라우저 저장소에 남습니다. 연결한 모델에는 요청과 그 요청에 포함한 맥락을 보냅니다. 여기에는 파일 내용과 도구 출력이 들어갈 수 있습니다. 실제 모델 호출에는 비용이 발생할 수 있습니다. 이름 없는 대화는 첫 답변 뒤에 같은 모델에 짧은 요청을 한 번 더 보내 이름을 짓습니다.

| | Corral이 관리하는 실행 | 외부 에이전트 |
| --- | --- | --- |
| 실행 | Corral이 [Pi](https://github.com/earendil-works/pi)를 통해 모델을 호출하고 도구, 스킬, 확장을 관리합니다. | Cursor, Codex ACP, Claude Code ACP 같은 에이전트가 [Agent Client Protocol(ACP)](docs/specs/features/acp-adapter.md)을 통해 대화를 맡습니다. |
| 기록 | 기록된 요청 사이에 모델에 보낸 맥락이 어떻게 바뀌었는지 비교합니다. 도구 호출, 권한 결정, 보고된 토큰 수, 캐시된 입력과 예상 비용도 확인합니다. | 에이전트가 보고한 활동과 Corral이 스냅숏으로 확인한 파일 변경을 구별합니다. 내부 모델 요청과 전체 맥락은 볼 수 없습니다. |
| 권한 | Corral이 관리하는 도구에 선택한 정책을 적용합니다. | 에이전트가 자체 정책을 따릅니다. Corral은 에이전트가 보낸 권한 요청 중 지원하는 요청을 처리합니다. |

Git 워크트리는 작업 사본을 분리합니다. 운영체제 수준의 샌드박스는 제공하지 않습니다. 외부 에이전트는 사용자 계정으로 실행되며 Corral에 묻지 않고 워크트리 밖의 파일에도 접근할 수 있습니다.

이전 요청을 살펴보려면 **트레이스 → 요청 기록**에서 원하는 요청을 고르세요. **이벤트**에서 행을 선택하고 **이 시점의 실행 보기**를 누르면 당시 상태가 보입니다. 작성 중인 글과 진행 중인 작업은 그대로 유지됩니다.

## 용어

- **실행**(Run)은 한 요청을 수행한 단위입니다. 한 대화에서 여러 번 실행할 수 있습니다.
- **브리프**(Brief)는 완료 기준, 검사, 시각 비교와 각각의 출처를 모아 보여 줍니다.
- **트레이스**는 대화의 요청마다 실제로 관측한 작업과 그 근거를 보여 줍니다.
- **하네스**(Harness)는 실행에 쓸 수 있는 도구, 스킬과 확장을 정합니다.

[용어 사전](docs/specs/glossary.md)에서 더 알아볼 수 있습니다.

## 내려받기

데스크톱 앱에는 로컬 런타임이 들어 있습니다. 워크트리를 쓰려면 Git을, 풀 리퀘스트를 다루려면 GitHub CLI(`gh`)를 별도로 설치하세요. [Releases](https://github.com/fromiron/corral/releases)에서 버전별 제공 파일을 확인하고, 내려받은 파일을 공개된 `SHA256SUMS.txt`와 대조하세요.

| 시스템 | 파일 | 비고 |
| --- | --- | --- |
| Windows x64 | `Corral-<version>-x64-setup.exe` | 현재 사용자에게 설치합니다 |
| Windows x64 | `Corral-<version>-x64-portable.exe` | 실행할 때마다 압축을 풉니다 |
| Linux x64 | `Corral-<version>-x86_64.AppImage` | 파일 하나로 실행합니다 |
| macOS Apple Silicon | `Corral-<version>-arm64.dmg` 또는 `Corral-<version>-arm64.zip` | 서명과 공증 여부는 릴리스 노트를 확인하세요 |

앱에 포함된 [CLI](packages/cli/README.md)를 사용하려면 **설정 → 앱 정보 → PATH에 추가**를 선택하세요. 새 터미널을 열고 `corral --help`를 실행해 보세요.

Windows와 Linux 빌드는 서명하지 않습니다. macOS에서는 Developer ID 서명과 공증이 없으면 Gatekeeper가 실행을 막을 수 있습니다. 운영체제 경고가 뜨면 진행하기 전에 파일과 배포자를 확인하세요.

Linux에서는 AppImage에 실행 권한을 주고 실행하세요.

```sh
chmod +x Corral-*-x86_64.AppImage
./Corral-*-x86_64.AppImage
```

AppImage에는 FUSE 2(`libfuse2`, Ubuntu 24.04에서는 `libfuse2t64`)가 필요합니다. 없으면 `./Corral-*-x86_64.AppImage --appimage-extract-and-run`으로 실행하세요. [Desktop 안내](apps/desktop/README.md)와 [출시 절차](docs/guides/release.md)를 참고하세요.

## 알려진 한계

- 기본 배포 패키지는 수동으로 업데이트합니다. 서명 정보와 CI 밖의 Apple Silicon 기기에서 검증했는지는 Releases에서 확인하세요.
- 인증, 사용 가능한 모델과 한도 표시는 공급자와 에이전트에 따라 다릅니다. ACP v2는 미리보기입니다.
- 비공개 추론이나 셸 명령이 읽은 파일 하나하나까지 확인하기는 어렵습니다. 보고되지 않은 사용량은 알 수 없으며 비용 추정치는 청구액과 다를 수 있습니다.
- Corral에서 여는 PR은 같은 github.com 저장소의 브랜치가 대상입니다. 포크에서 온 PR은 GitHub에서 확인하세요. 생성된 인터랙티브 캔버스는 데스크톱의 격리 창에서만 실행합니다.

## 소스에서 빌드

[Node 26.14.0](.node-version) 이상의 26.x와 [pnpm 12.26.0](package.json)을 사용합니다. Linux에서 `node-pty`를 빌드하려면 Python 3, `make`, C++ 컴파일러가 필요합니다. [데스크톱 패키징](apps/desktop/README.md)에는 Rust와 Cargo도 필요합니다.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

터미널에 표시되는 링크를 여세요. `pnpm dev`는 모의 에이전트로 Studio를 실행합니다. 연결한 모델을 쓰려면 데모를 종료하고 아래 명령 중 하나를 실행하세요.

| 명령 | 용도 |
| --- | --- |
| `pnpm dev --live` | 로컬 서버에 연결해 화면을 편집하면서 변경 사항을 바로 확인합니다. |
| `pnpm serve` | Studio를 다시 빌드하고 로컬 서버에서 엽니다. |
| `pnpm corral dev` | 기존 Studio 빌드를 엽니다. CLI는 `apps/studio/dist/index.html`이 없을 때만 빌드합니다. |

Linux와 macOS에서 로컬 서버의 파일 내용 검색을 가속하려면 Rust와 Cargo를 설치하고 `pnpm --filter @corral/code-intelligence build:helper`를 실행하세요. 데스크톱 패키지에는 도우미가 포함됩니다. Windows와 도우미를 빌드하지 않은 소스 환경에서는 내장 검색을 사용합니다.

UI 컴포넌트를 개발할 때는 `pnpm storybook`을 실행하세요. 요청을 실행하고 결과를 조회하는 명령은 `pnpm corral --help`에서 확인할 수 있습니다.

### 검증

먼저 [테스트 환경](docs/guides/testing.md#준비)을 준비하세요. Storybook과 스모크 테스트에는 Chromium이 필요합니다. Linux의 격리 테스트에는 Bubblewrap도 필요합니다.

```sh
pnpm contracts:check
pnpm lint
pnpm typecheck
pnpm test --maxWorkers=2
pnpm test:dev
pnpm build
pnpm test:e2e
```

의존성이 바뀌면 `pnpm deps:check`를 실행하세요. 전체 출시 검사인 `pnpm release:gate`에는 확장 브라우저 검사, 성능 테스트와 의존성 목록 생성도 포함됩니다. 일반 CI와 출시 검사에서는 유료 모델이나 검색을 호출하지 않습니다. 준비 사항과 별도의 실제 모델 검증은 [테스트 운영](docs/guides/testing.md)과 [출시 절차](docs/guides/release.md)를 참고하세요.

## 문서

현재 제품의 동작은 [명세](docs/specs/README.md)를 기준으로 합니다. 명세는 대부분 한국어로 작성되어 있습니다.

| 주제 | 문서 |
| --- | --- |
| 시작하기 | [빠른 시작(영문)](docs/guides/quickstart.md) · [모델 연결](docs/guides/models.ko.md) · [데스크톱](apps/desktop/README.md) |
| 제품 | [비전](VISION.md) · [범위](docs/specs/product.md) · [헌장](docs/specs/constitution.md) |
| 작업대 | [작업대](docs/specs/workbench.md) · [세션 패널](docs/specs/features/session-panel.md) · [작업 중 메시지](docs/specs/features/steering.md) |
| 협업 | [비서](docs/specs/features/assistant.md) · [회의](docs/specs/features/meeting-decisions.md) · [시도 비교](docs/specs/features/compare.md) · [어드바이저](docs/specs/features/advisor.md) |
| 검토 | [브리프](docs/specs/features/proof-brief.md) · [GitHub 작업](docs/specs/features/github-work.md) · [풀 리퀘스트](docs/specs/features/pull-requests.md) |
| 재사용 | [라이브러리](docs/specs/features/library.md) · [봇과 팀](docs/specs/features/meeting-bots.md) · [예약 실행](docs/specs/features/scheduled-runs.md) · [밖에서 맡기기](docs/specs/features/external-work.md) |
| 실행 | [구조](docs/specs/architecture.md) · [실행과 안전](docs/specs/execution-and-safety.md) · [하네스](docs/specs/harness-contract.md) · [ACP](docs/specs/features/acp-adapter.md) |
| 기여 | [CONTRIBUTING.md](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) · [테스트 운영](docs/guides/testing.md) · [출시 절차](docs/guides/release.md) |

## 저장소 구조

| 위치 | 역할 |
| --- | --- |
| `apps/studio`, `packages/react` | 작업대, 대화, 회의, 비교와 검토 화면 |
| `apps/desktop` | Electron 셸과 로컬 런타임 패키징 |
| `apps/server`, `packages/client` | 로컬 서비스, REST/SSE와 클라이언트 |
| `packages/core`, `packages/contracts` | Coordinator, 요청·실행 계약과 실행 제어 |
| `packages/storage-sqlite`, `packages/adapter-pi`, `packages/adapter-acp`, `packages/pi-runtime-port`, `packages/local-intelligence`, `packages/code-intelligence` | 저장소, 실행 어댑터, 공통 런타임 로직, 선택형 로컬 임베딩과 코드 분석 |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI, 테스트 도구와 출시 검사 |

## 라이선스

[MIT 라이선스](LICENSE)를 사용합니다. 번들 구성 요소는 [의존성 기록](docs/dependency-lock.json)과 [제3자 고지](THIRD-PARTY-NOTICES)를 참고하세요.
