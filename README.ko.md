<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="">
</p>

<h1 align="center">Corral</h1>

<p align="center">
  대화로 작업을 시작하고, 필요한 에이전트 팀을 그래프로 설계하며, 레인즈로 실행을 조율하는 로컬 우선 AI 작업 도구.
</p>

<p align="center">
  <a href="README.md">English</a> · 한국어
</p>

> [!WARNING]
> **알파.** `0.0.1-alpha.1`은 첫 공개 빌드다. 서명하지 않았고 자동 업데이트가 없으며, 다음 알파는 이 버전이 저장한 자료를 읽지 못할 수 있다.

![Corral 팀 편집기에 연 팀: 설계 단계, 구현·검증 Loop, 최종 결과](docs/assets/readme/team-composition.ko.png)

## Corral이 하는 일

- **요청으로 시작한다.** 대화를 열 때 팀·템플릿·폴더를 먼저 고르지 않아도 된다. 작업에 팀이 필요하면 [코랄](#용어)을 고른다.
- **팀을 그래프로 설계한다.** 단계·Loop·검증 판정·최종 결과를 흐름 그래프에 놓고 직접 고치거나, 목표를 적어 AI로 초안을 만든다. 기능 구현, 버그 수정, 리팩터링, 성능 개선, 반증 리뷰, 기술 결정, 조사 템플릿이 있다.
- **[레인즈](#용어)로 실행을 조율한다.** 실행을 일시정지·재개·중지하고, 단계 하나를 취소하거나 다시 시작한다. 메시지는 진행 중인 단계에 합류하거나, 끼어들거나, 다음 요청으로 기다리게 보낸다.
- **파일은 [패독](#용어)에서 바꾼다.** 파일을 고치는 실행은 원본 폴더가 아니라 패독에서 일한다. 거기서 변경을 검토한 뒤 커밋·푸시하거나, 로그인해 둔 GitHub CLI로 풀 리퀘스트를 연다.
- **도구는 대화 옆에 둔다.** 패널에서 주석을 달 수 있는 브라우저 탭, 파일, 변경, 결과를 열고, 아래 도크에서 터미널을 쓴다.
- **모델은 직접 연결한다.** 구독으로 로그인하거나(ChatGPT, Claude, GitHub Copilot 등), API 키를 넣거나, Ollama·LM Studio·OpenRouter 같은 OpenAI 호환 엔드포인트를 쓴다. 자격 증명은 작업 공간 밖의 사용자 설정 폴더에만 저장한다.

![기능 구현 템플릿의 흐름 그래프](docs/assets/readme/flow-graph.ko.png)

## 용어

Corral은 몇몇 부분에 이름을 지어 부른다. 화면 용어 전체는 [용어집](docs/specs/glossary.md)에 있다.

- **코랄**(Corral): 저장해 두고 다시 쓰는 팀이다. 역할과 일이 넘어가는 순서를 담는다. 앱 이름 Corral과 소리가 같아서, 한국어 화면에서는 앱을 Corral로, 팀을 코랄로 적는다.
- **레인즈**(Reins): 진행 중인 실행을 다루는 조작이다. 지시를 보내고, 일시정지·재개·중지하고, 단계 하나를 취소하거나 다시 시작한다.
- **패독**(Paddock): 대화마다 따로 두는 프로젝트 사본(Git worktree)이다. 실행이 원본 폴더를 건드리지 않고 파일을 바꾼다.
- **하네스**(Harness): 역할이 쓰는 스킬·확장·도구를 한 묶음으로 저장한 것이다.
- **아웃라이더**(Outrider): 다른 역할의 일을 지켜보다가 조언하는 역할이다. 일을 직접 하지는 않는다.
- **Pi**: Corral이 각 역할을 실행하는 오픈 소스 에이전트 런타임([earendil-works/pi](https://github.com/earendil-works/pi))이다. **연결 추가**에 나오는 공급자가 Pi의 공급자다.
- **D&D**: 단계를 직접 놓고 잇는 드래그 앤 드롭 팀 편집기다. 명세가 이 줄임말을 쓴다.

## 내려받기

[Releases](https://github.com/fromiron/corral/releases)에서 내려받는다.

| 시스템 | 파일 | 비고 |
|---|---|---|
| Windows x64 | `Corral-<버전>-x64-setup.exe` | 현재 사용자에게 설치한다 |
| Windows x64 | `Corral-<버전>-x64-portable.exe` | 설치 없이 실행한다. 실행할 때마다 압축을 풀어서 설치형보다 늦게 뜬다 |
| Linux x64 | `Corral-<버전>-x86_64.AppImage` | 파일 하나로 실행하며 설치가 없다 |

macOS 빌드는 아직 없다. 각 릴리스의 `SHA256SUMS.txt`에 모든 파일의 체크섬이 있다.

**Windows.** 서명하지 않은 빌드라 SmartScreen이 "Windows의 PC 보호" 창을 띄운다. **추가 정보**를 누른 뒤 **실행**을 누른다.

**Linux.** AppImage에 실행 권한을 주고 실행한다.

```sh
chmod +x Corral-*-x86_64.AppImage
./Corral-*-x86_64.AppImage
```

AppImage는 FUSE 2(`libfuse2`, Ubuntu 24.04는 `libfuse2t64`)가 필요하다. 없으면 `--appimage-extract-and-run`을 붙여 실행한다.

데스크톱 세션 D-Bus가 없는 곳(컨테이너나 `xvfb-run` 등)에서 띄우면 `Failed to connect to the bus` 줄이 반복해서 찍힌다. 무해하다. Corral은 그대로 동작하고, 런처 배지처럼 버스가 필요한 부분만 빠진다.

## 처음 쓸 때

1. Corral을 연다. 앱이 자체 로컬 서버를 띄우므로 Node.js는 필요 없다.
2. **설정 → 모델**의 **연결** 탭에서 **연결 추가**를 누른다. 연결 방법별 안내는 [모델 연결](docs/guides/models.ko.md)에 있다.
3. **새 대화**를 열고 요청을 적는다. 팀으로 일하려면 **라이브러리 → 템플릿**에서 템플릿으로 대화를 시작한다.
4. 실행이 파일을 바꾸게 하려면 대화의 **변경** 탭에서 **패독 준비**를 누른다. 그러면 열리는 준비 화면이 다음 단계를 하나씩 보인다: 프로젝트 원본 폴더 연결, 신뢰, 패독 만들기 순서다. 패독은 Git 저장소에서만 만들고, Git은 따로 설치한다.

단계별 안내는 [빠른 시작(영문)](docs/guides/quickstart.md)에 있다.

![라이브러리의 팀 템플릿](docs/assets/readme/templates.ko.png)

## 알려진 한계

- Windows x64와 Linux x64만 제공한다. arm64와 macOS는 소스에서 빌드할 수 있지만 검증하지 않았다.
- 서명하지 않은 빌드이고 업데이트 채널이 없다. 새 버전은 Releases에서 내려받는다.
- 한 알파가 저장한 자료를 다음 알파가 열지 못할 수 있다.
- 풀 리퀘스트는 github.com의 저장소에서만 쓸 수 있다.

## 소스에서 빌드

필요한 것:

- **Node 26.14.0 이상의 26.x.** CI는 [`.node-version`](.node-version)의 버전을 쓴다. [fnm](https://github.com/Schniz/fnm)이면 저장소에서 `fnm install`, 이어서 `fnm use`를 실행한다. 두 명령 모두 그 파일을 읽는다. [nvm](https://github.com/nvm-sh/nvm)이면 `nvm install 26.14.0`을 실행한다.
- **pnpm 12.26.0.** Node 26에는 Corepack이 없으므로 `npm install -g pnpm@12.26.0`로 설치한다.
- **Linux에서는 Python 3, `make`, C++ 컴파일러**(`g++` 등). 터미널 패키지 `node-pty`는 Linux용 미리 빌드한 바이너리가 없어서 `pnpm install`이 node-gyp로 컴파일한다. Windows와 macOS는 미리 빌드한 바이너리를 쓴다. `pnpm install`이 `node-pty`에서 멈추면 이 도구를 설치하고 다시 실행한다. 설치가 끝나기 전에는 `pnpm dev`가 `vite: not found`로 실패한다.
- **Rust 도구(`cargo`)**는 Desktop 패키지에만 필요하다.

```sh
pnpm install --frozen-lockfile
pnpm dev          # 브라우저의 모의 runtime. 화면 수정은 바로 반영된다
pnpm dev --live   # 같은 화면을 로컬 서버에 붙인다. 연결된 모델을 호출할 수 있다
pnpm serve        # production Studio + 로컬 서버, 출력된 bootstrap 링크로 접속
pnpm storybook    # 상태별 component와 접근성 검사
```

`pnpm dev`와 `/demo`는 모의 에이전트만 실행한다. `pnpm dev --live`는 열어야 할 `http://localhost:5173/#bootstrap=…` 링크를 출력한다. Desktop 빌드·패키징은 [Desktop 안내](apps/desktop/README.md), 릴리스 검증과 발행은 [출시 절차](docs/guides/release.md)를 따른다.

### 검증

```sh
pnpm contracts:check
pnpm deps:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e      # Chromium 핵심 스모크 2개
pnpm release:gate  # 릴리스 후보가 통과해야 하는 전체 검사
```

테스트와 release gate는 유료 모델·검색을 호출하지 않는다. 어떤 검사를 언제 돌리는지는 [테스트 운영](docs/guides/testing.md)을 따른다.

## 문서

Corral은 명세 우선으로 개발한다. 제품 동작의 정본은 [`docs/specs`](docs/specs/README.md)다. 기여자는 [CONTRIBUTING.md](CONTRIBUTING.md)(영문)부터, 개발 에이전트는 [공통 작업 규칙](AGENTS.md)부터 읽는다.

| 질문 | 읽을 문서 |
|---|---|
| 현재 제품 계약과 기본 흐름은? | [제품](docs/specs/product.md), [Workbench](docs/specs/workbench.md) |
| 상태·실행·권한을 누가 소유하는가? | [구조](docs/specs/architecture.md), [실행과 안전](docs/specs/execution-and-safety.md) |
| 모델·추론·Skill·API를 바꾸려면? | [모델과 리소스](docs/specs/models-and-resources.md), [API](docs/specs/api.md) |
| 기능별 수용 기준은? | [features](docs/specs/features/) |
| 모델 연결·출시·평가는? | [guides](docs/guides/) |

## 저장소 구조

| 위치 | 역할 |
|---|---|
| `apps/studio`, `packages/react` | 프로젝트·대화, 팀 편집기, 레인즈와 결과 UI |
| `apps/desktop` | Electron 셸과 로컬 runtime 패키징 |
| `apps/server`, `packages/client` | 설정·서비스, REST/SSE와 클라이언트 |
| `packages/core`, `packages/contracts` | Coordinator와 계약·검증 |
| `packages/storage-sqlite`, `packages/adapter-pi`, `packages/runner-langgraph` | 저장과 실행 어댑터 |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI·테스트 도구·출시 검사 |

## 라이선스

[MIT 라이선스](LICENSE)를 사용한다. 의존성 기록은 [dependency lock](docs/dependency-lock.json)에, 제3자 코드의 고지는 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES)와 각 번들 디렉터리에 있다.
