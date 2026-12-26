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

### 첫 요청 보내기

**새 대화**를 열고 모델을 선택하세요. 질문만 보낼 때는 폴더가 필요 없습니다.
코드를 수정하려면 **설정**에서 프로젝트 원본 폴더를 연결하고 **다음 요청의 실행 위치**를 고르세요.

- **워크트리**는 기본적으로 선택한 커밋에서 시작합니다. 로컬 편집을 가져오려면 **원본 HEAD + 미커밋 변경**을 선택하세요.
- **원본 폴더**에서는 관리형 파일 도구가 읽기만 할 수 있습니다. 셸 명령은 원본을 바꿀 수 있습니다.

저장소의 공유 설정과 **권한**을 확인한 뒤 전송하세요. 권한 저장에 실패하면 초안이 남습니다.
[첫 요청과 변경 검토 예시](docs/guides/quickstart.md)는 폴더 연결부터 검사와 반영까지 설명합니다.

### 작업을 확인하고 이어가기

- **확인 필요**에서 답변과 승인을 기다리는 작업을 찾으세요. [비서](docs/specs/product-contract.md#6-비서와-회의)의 **현황**은 모델 호출 없이 확인할 수 있습니다.
- 실행 중에는 작성창에서 **보낼 곳 → 지금 작업에 추가**를 선택해 방향을 바꾸거나 **Alt+Enter**로 다음 요청을 대기열에 넣으세요. 작업이 새 지시를 읽기 전에 성공으로 끝나면 그 지시를 [다음 요청으로 넘깁니다](docs/specs/features/composer-flow.md#대기-요청과-넘겨받기). 실패하거나 취소된 작업은 자동으로 넘기지 않습니다.
- **모델 비교**로 같은 요청을 여러 모델에 보내면 Git 프로젝트에서는 각각 별도 워크트리에서 시작합니다. **변경 검토**에서 어느 버전이 검사를 통과했는지 확인하고 파일을 바꿨다면 검사를 다시 실행하세요.
- 새 작업 공간에서는 앱을 다시 열면 [이어갈 수 있는 작업](docs/specs/execution-and-safety.md#중단된-작업-이어가기)을 자동으로 잇습니다. 자동으로 이어지지 않았다면 답변 끝에서 가능한 복구 방법을 확인하세요. **원래 요청 다시 실행**은 처음부터 시작합니다.

### GitHub에서 일 시작하기

GitHub CLI(`gh`)로 로그인하면 **이슈**와 **풀 리퀘스트**에서 연결된 여러 github.com 저장소를 검색하고 조건을 저장할 수 있습니다. 항목을 고르고 **대화 시작**을 누르면 해당 자료를 첨부한 초안이 열립니다. 보내는 시점은 직접 정합니다.

**세션 상세**에서 연결된 PR을 여세요. **브리프**에서 비교 근거를, **요약**에서 본문과 리뷰어를, **타임라인**에서 논의를, **코드**에서 파일별 변경을 볼 수 있습니다. CI가 실패하면 로그를 읽고 **실패한 검사 다시 실행**을 누르세요. Corral은 기준과 대상 양쪽의 파일 상태가 일치할 때만 로컬 근거를 PR에 연결합니다. PR에 바이너리가 섞여 있어도 내용이 온전한 텍스트 파일은 검토할 수 있습니다.

## 계획과 자문, 회의

**새 회의**에서 팀이나 참가자를 고르세요. **따로 답하기**로 독립적인 답변을 받은 뒤 결정과 남은 이견을 확인하세요. **작업으로 넘기기**를 누르면 조건이 맞을 때 작업을 시작할 수 있습니다. 대상 대화에 편집 중인 초안이나 진행 중인 요청이 있으면 인계 내용을 초안으로 남깁니다.

자주 부르는 참가자는 **라이브러리 → 봇**에 [봇과 팀](docs/specs/features/meeting-decisions.md#봇과-팀의-저장-범위)으로 저장하세요. 기본 봇과 팀은 바로 쓸 수 있고, 팀은 파일로 내보내고 다른 곳에서 가져올 수 있습니다. 답변의 한 구절, 내 요청, 변경에 단 의견에서도 회의를 엽니다.

원하는 결과를 평소처럼 말하면 에이전트가 필요한 단계와 도구를 판단합니다. 계획부터 상의하려면 메시지 앞에 `/plan`을 붙이세요. 이번 요청에서 구현과 검증, 보완까지 이어 가게 하려면 `/persistent`를 쓰세요.

**어드바이저**를 켜면 에이전트가 판단에 도움이 필요할 때 다른 모델에 의견을 물을 수 있습니다. 답변을 받은 뒤 직접 검토를 요청할 때는 **한 번만 검토**에서 모델을 고르세요. 원문 아래에 검토 의견이 표시됩니다. 두 경우 모두 모델 호출 비용이 들 수 있습니다.

대체 답안이 있으면 **이 답안 채택**으로 이 기기에서 볼 답변을 바꿀 수 있습니다. **원문으로 복귀**로 되돌릴 수 있습니다. **조언 반영해 다시 작업**은 보내기 전에 편집할 수 있는 초안을 만듭니다. 파일 변경은 **변경**에서 따로 검토하고 승인하세요.

## 다시 쓰고 자동화하기

- **라이브러리**에서 에이전트에게 줄 스킬, 봇, MCP 서버, Hook과 확장, 그리고 이를 묶는 하네스를 관리합니다.
- 프로젝트 설정의 **예약**은 요청을 되풀이합니다. 매번 실행하거나, 파일이나 열린 풀 리퀘스트가 바뀌었을 때만 실행하게 할 수 있습니다. [예약 실행](docs/specs/execution-and-safety.md#예약-실행)을 참고하세요.
- **다른 코딩 에이전트**가 `corral mcp`로 Corral에 작업을 맡기고, 상태를 확인하고, 등록한 검사를 돌릴 수 있습니다. 승인과 질문은 여전히 사용자가 답합니다. 명령은 **설정 → 앱 정보 → 다른 에이전트에 연결**에서 복사하세요. [밖에서 맡기기](docs/specs/api-contract.md#cli와-외부-에이전트)를 참고하세요.

## 기록이 남는 곳과 확인 가능한 범위

데스크톱 앱은 대화와 실행 이력을 로컬 SQLite에 저장합니다. 보내지 않은 초안은 이 기기의 브라우저 저장소에 남습니다. 연결한 모델은 요청과 함께 보낸 파일 내용과 도구 출력을 볼 수 있습니다. 실제 호출에는 비용이 들 수 있습니다. 자동 제목을 쓰는 일반 대화에서는 내장 실행이 첫 답변을 마친 뒤 같은 모델에 제목을 한 번 더 요청할 수 있습니다. 외부 에이전트, 회의, 곁질문은 이 대상에서 제외합니다.

| | Corral이 관리하는 실행 | 외부 에이전트 |
| --- | --- | --- |
| 실행 | Corral이 [Pi](https://github.com/earendil-works/pi)를 통해 모델을 호출하고 도구, 스킬, 확장을 관리합니다. | Cursor, Codex ACP, Claude Code ACP 같은 에이전트가 [Agent Client Protocol(ACP)](docs/specs/llm-runtime.md#acp-외부-에이전트)을 통해 대화를 맡습니다. |
| 기록 | 기록된 요청 사이에 모델에 보낸 맥락이 어떻게 바뀌었는지 비교합니다. 도구 호출, 권한 결정, 보고된 토큰 수, 캐시된 입력과 예상 비용도 확인합니다. | 에이전트가 보고한 활동과 Corral이 스냅숏으로 확인한 파일 변경을 구별합니다. 내부 모델 요청과 전체 맥락은 볼 수 없습니다. |
| 권한 | Corral이 관리하는 도구에 선택한 정책을 적용합니다. | 에이전트가 자체 정책을 따릅니다. Corral은 에이전트가 보낸 권한 요청 중 지원하는 요청을 처리합니다. |

Git 워크트리는 작업 사본을 분리합니다. 운영체제 수준의 샌드박스는 제공하지 않습니다. 외부 에이전트는 사용자 계정으로 실행되며 Corral에 묻지 않고 워크트리 밖의 파일에도 접근할 수 있습니다.

이전 요청을 살펴보려면 **트레이스 → 요청 기록**에서 원하는 요청을 고르세요. **이벤트**에서 행을 선택하고 **이 시점의 실행 보기**를 누르면 당시 상태가 보입니다. 작성 중인 글과 진행 중인 작업은 그대로 유지됩니다.

## 용어

- **실행**(Run)은 한 요청을 수행한 단위입니다. 한 대화에서 여러 번 실행할 수 있습니다.
- **브리프**(Brief)는 완료 기준, 검사, 시각 비교와 각각의 출처를 모아 보여 줍니다.
- **트레이스**는 대화의 요청마다 실제로 관측한 작업과 그 근거를 보여 줍니다.
- **하네스**(Harness)는 실행에 쓸 수 있는 도구, 스킬과 확장을 정합니다.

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

- [빠른 시작](docs/guides/quickstart.md) · [모델 연결](docs/guides/models.ko.md) · [데스크톱](apps/desktop/README.md) · [CLI](packages/cli/README.md)
- [기여 방법](CONTRIBUTING.md) · [검증](docs/guides/testing.md) · [릴리스](docs/guides/release.md)
- [도메인별 문서 색인](AGENTS.md#active-ssot-index)에서 각 계약의 관리 위치를 확인하세요. 문서와 동작이 다르면 현재 구현을 기준으로 문서를 고칩니다.

## 라이선스

[MIT 라이선스](LICENSE)를 사용합니다. 번들 구성 요소는 [의존성 기록](docs/dependency-lock.json)과 [제3자 고지](THIRD-PARTY-NOTICES)를 참고하세요.
