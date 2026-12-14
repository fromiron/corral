<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="Corral">
</p>

<h1 align="center">Corral</h1>

<p align="center"><strong>Run free. See everything.</strong></p>

<p align="center">AI 코딩 에이전트를 위한 로컬 우선 Glass-box 개발 환경(ADE).</p>

<p align="center"><strong>Observe · Compare · Verify</strong></p>

<p align="center">
  <a href="#내려받기">내려받기</a> ·
  <a href="docs/guides/quickstart.md">빠른 시작(영문)</a> ·
  <a href="#문서">문서</a> ·
  <a href="README.md">English</a>
</p>

Corral은 AI 코딩 에이전트를 위한 로컬 우선 개발 환경입니다. 모델이 명확한 작업 경계 안에서 자율적으로 일하도록 맡기고, 실제 실행과 코드 변경, 사용량 및 검사·관측 근거를 확인할 수 있습니다. 여러 모델의 결과를 비교하고, 필요한 경우 외부 에이전트나 팀을 함께 활용하세요.

**실행을 관측하고, 결과를 비교하며, 근거를 검증합니다.**

![Studio에서 결제 오류를 수정하는 모의 대화와 브리프. 파일 두 개가 바뀌었고 검사는 Base에서 실행하지 않았으며 Head에서 통과했습니다.](docs/assets/readme/workbench-brief.ko.png)

> [!WARNING]
> **알파(Alpha).** 이 문서는 개발 브랜치를 기준으로 합니다. 버전마다 기능과 저장 형식이 달라질 수 있습니다. 내려받을 버전의 지원 범위와 설치 방법은 [Releases](https://github.com/fromiron/corral/releases)에서 확인하세요.

## Corral을 쓰는 이유

| | 확인할 수 있는 것 |
| --- | --- |
| **관측** | 기록된 모델 요청, 컨텍스트 구성, 도구, 진행 상황, 사용량과 권한 결정을 살펴봅니다. 실측값과 추정값, 관측하지 못한 항목을 구분합니다. |
| **비교** | 같은 요청을 다른 모델이나 팀에 보내거나, 보존된 시점에서 새 실행을 시작합니다. 원래 실행을 그대로 두고 답변, 설정, 코드 변경, 검사와 사용량을 나란히 비교합니다. |
| **검증** | 실제로 검사한 Git 트리를 확인하고, 등록한 시나리오의 브라우저 캡처를 전후로 비교합니다. 완료 기준이 어느 결정에서 나왔는지도 추적할 수 있습니다. |

## 요청 하나로 시작하기

1. 모델을 연결하고 **새 대화**를 엽니다. 회의나 [크루](#용어), 별도 흐름을 준비할 필요가 없습니다.
2. 코드를 바꾸려면 Git 프로젝트를 연결하고 워크트리를 선택한 뒤 권한을 확인합니다.
3. “같은 결제 오류는 한 번만 표시하고, 다른 오류는 발생한 순서대로 보여 주세요. 회귀 테스트도 추가해 주세요.”처럼 요청을 보냅니다. 대화에서 진행 상황을 확인합니다.
4. **변경**에서 코드 차이와 검사 결과, **브리프**를 확인합니다. 다른 접근이 필요하면 실행 결과를 비교합니다.
5. 원본 폴더에 반영할지, 풀 리퀘스트로 공유할지 결정합니다.

워크트리는 Git 작업 사본을 분리합니다. 운영체제 수준의 샌드박스 기능은 제공하지 않습니다. 단계별 안내는 [빠른 시작(영문)](docs/guides/quickstart.md)을 참고하세요.

## 모델에 작업 맡기기

지원하는 구독이나 API 키, 호환 엔드포인트를 선택하세요. Corral이 관리하는 실행에서는 스킬 명세를 중복해서 보내지 않고, 같은 파일을 같은 범위로 읽은 결과가 일치하면 이전 사본을 원문 참조로 바꿀 수 있습니다. 컨텍스트 상세에서 비교 가능한 요청 사이의 입력 변화를 보고, 사용량에서 보고된 토큰과 캐시 입력, 비용 추정치를 구분할 수 있습니다. 장기 설계 원칙은 [제품 비전](VISION.md)에 정리했습니다.

## 에이전트를 실행하는 두 가지 방법

| | 기본 실행 | 외부 에이전트 |
| --- | --- | --- |
| 런타임 | Corral이 관리하는 [Pi](https://github.com/earendil-works/pi) | 대화 전체나 팀 역할 하나에 선택하는 Agent Client Protocol(ACP) |
| 모델과 도구 | 지원하는 공급자, 스킬, 확장과 관리형 도구 | 에이전트 자체 연결, 도구와 설정 |
| 관측 | 기록된 요청, 컨텍스트와 도구 이벤트 | 에이전트가 보고한 활동과 호스트가 스냅숏으로 확인한 파일 변경 |
| 권한 | Corral의 도구 및 요청 정책 | 에이전트 자체 정책을 따르며, 지원하는 권한 요청은 Corral이 처리 |

Codex ACP, Claude Code ACP, Antigravity 등은 호스트에서 실행됩니다. Corral은 별도 샌드박스를 추가하지 않습니다. 에이전트 자체 정책에 따라 파일을 쓰거나 워크트리 밖의 경로에 접근할 수 있습니다. Corral은 내부 모델 요청과 전체 컨텍스트를 볼 수 없습니다. [모델 연결](docs/guides/models.ko.md)과 [ACP 명세](docs/specs/features/acp-adapter.md)를 참고하세요.

## 개발 작업대

- **프로젝트와 GitHub** — 고정한 대화를 오가며 쓰던 초안으로 돌아오거나 여러 프로젝트의 이슈와 풀 리퀘스트에서 일을 이어 갑니다.
- **개발 도구** — 대화 옆에서 편집기, 터미널, 브라우저와 코드 차이를 확인합니다. 역할별로 MCP 도구를 고르고, 프로젝트 공유 설정에 담긴 스킬과 검사는 내용을 검토한 뒤 신뢰 여부를 결정합니다.
- **실행 제어와 실행 기록** — 지원하는 실행에 지시를 보내고 일시정지·재개·중지합니다. 보존된 시점에서 새 실행을 시작하거나 리플레이로 기록된 이벤트를 오프라인에서 다시 봅니다. 리플레이는 에이전트를 다시 실행하지 않습니다.

### 회의와 팀

독립적인 의견이 필요하면 여러 모델에 블라인드 라운드로 묻고, 화이트보드에서 답변을 비교한 뒤 결정을 채택합니다. 선택한 기준을 크루에 넘기거나 단계를 끌어다 연결해 흐름을 편집할 수 있습니다. 어드바이저에게 조언을 구할 수 있습니다. 검토 통과를 제출 조건으로 삼으려면 **제출 전 필수 검토**를 따로 설정합니다.

![설계와 구현, 검증 단계를 선택해 구성한 팀 화면](docs/assets/readme/team-composition.ko.png)

## 근거 · 검사 기록 읽기

위 예시에서 결제 오류 검사는 Head에서 통과했습니다. Base에서는 실행하지 않았으므로 변경 전에 실패했는지는 이 기록만으로 알 수 없습니다. 파일을 다시 바꾸면 앞선 통과 기록은 이전 트리에만 해당합니다.

**변경**의 **브리프**는 호스트의 관측, 에이전트의 요약, 낡은 기록과 누락된 근거를 구분합니다. 검토 지적을 완료 기준에 연결하고, 회의에서 넘긴 기준은 원래 카드까지 따라갈 수 있습니다. 풀 리퀘스트의 근거도 Corral이 확인할 수 있는 트리에 따라 달라집니다. 모델의 비공개 추론이나 셸 명령 안에서 읽은 파일 하나하나까지 볼 수 있는 것은 아닙니다.

## 용어

- **크루**(Crew)는 역할과 흐름을 저장해 다시 쓰는 팀입니다. 흐름 안에서 여러 노드를 묶은 그룹과 구분합니다.
- **브리프**(Brief)는 변경에서 완료 기준, 검사, 시각 비교와 출처를 모아 보는 화면입니다. 요구사항을 충족했는지는 사용자가 판단합니다.
- **실행 제어**(Run controls)로 실행에 지시를 보내거나 지원하는 작업을 일시정지·재개·취소·재시작합니다.
- **어드바이저**(Advisor)는 다른 역할의 작업을 지켜보고 조언합니다.
- **워크트리**(Worktree)는 별도로 만든 Git 작업 사본입니다.
- **하네스**(Harness)는 한 역할이 쓸 도구, 스킬과 확장을 묶은 것입니다.

[용어 사전](docs/specs/glossary.md)에서 더 알아볼 수 있습니다.

## 내려받기

[Releases](https://github.com/fromiron/corral/releases)에서 버전별 제공 파일을 확인하고, 내려받은 파일을 공개된 `SHA256SUMS.txt`와 대조하세요.

| 시스템 | 파일 | 비고 |
| --- | --- | --- |
| Windows x64 | `Corral-<version>-x64-setup.exe` | 현재 사용자에게 설치합니다 |
| Windows x64 | `Corral-<version>-x64-portable.exe` | 실행할 때마다 압축을 풉니다 |
| Linux x64 | `Corral-<version>-x86_64.AppImage` | 파일 하나로 실행합니다 |
| macOS Apple Silicon | `Corral-<version>-arm64.dmg` 또는 `Corral-<version>-arm64.zip` | 서명과 공증 여부는 릴리스 노트를 확인하세요 |

Windows와 Linux 빌드는 서명하지 않습니다. macOS에서는 Developer ID 서명과 공증이 없으면 Gatekeeper가 실행을 막을 수 있습니다. 운영체제 경고가 뜨면 진행하기 전에 파일과 배포자를 확인하세요.

Linux에서는 AppImage에 실행 권한을 주고 실행하세요.

```sh
chmod +x Corral-*-x86_64.AppImage
./Corral-*-x86_64.AppImage
```

AppImage에는 FUSE 2(`libfuse2`, Ubuntu 24.04에서는 `libfuse2t64`)가 필요합니다. 없으면 `./Corral-*-x86_64.AppImage --appimage-extract-and-run`으로 실행하세요. [Desktop 안내](apps/desktop/README.md)와 [출시 절차](docs/guides/release.md)를 참고하세요.

## 처음 쓸 때

데스크톱 패키지에는 로컬 런타임이 들어 있습니다. **설정 → 모델 → 연결 → 공급자 추가**를 엽니다. 워크트리를 쓰려면 Git을 따로 설치하고, 풀 리퀘스트를 열려면 GitHub CLI(`gh`)로 로그인합니다. 모델이 없으면 빈 프로젝트에서 **녹화 샘플 둘러보기**로 미리 기록한 실행을 확인하세요.

## 알려진 한계

- 알파 버전 사이에 저장 형식이 달라질 수 있습니다. 기본 릴리스에는 업데이트 피드가 없습니다. 새 버전과 CI 밖의 Apple Silicon Mac에서 macOS arm64 빌드를 검증했는지는 Releases에서 확인하세요.
- 인증, 모델과 한도 지원은 공급자와 에이전트 버전에 따라 다릅니다. ACP v2는 미리보기입니다. 외부 에이전트는 Corral에 권한을 묻지 않고 동작할 수 있습니다.
- 컨텍스트와 근거에는 누락이 있을 수 있습니다. 미보고 사용량은 알 수 없으며 구독 비용 추정치는 실제 청구액과 다를 수 있습니다.
- 풀 리퀘스트는 `gh`로 github.com 저장소에서만 엽니다. 생성된 인터랙티브 미리보기는 데스크톱의 격리 창에서만 실행합니다.
- 명세 대부분과 테스트·출시·평가 안내는 한국어로 작성되어 있습니다.

## 소스에서 빌드

[Node 26.14.0](.node-version) 이상의 26.x와 [pnpm 12.26.0](package.json)을 사용합니다. Linux에서 `node-pty`를 빌드하려면 Python 3, `make`, C++ 컴파일러가 필요합니다. 데스크톱 패키징에는 Rust 도구(`cargo`)도 필요합니다.

```sh
pnpm install --frozen-lockfile
pnpm dev          # 브라우저 Studio와 모의 에이전트
pnpm dev --live   # Studio와 로컬 서버, 연결된 모델 사용
pnpm serve        # 프로덕션 Studio와 로컬 서버
pnpm storybook    # 컴포넌트 개발
pnpm corral export <run-id> --workspace <dir> --out run.json
```

`pnpm dev`와 `/demo`는 모의 에이전트를 사용합니다. 실제 모델을 호출하면 비용이 발생할 수 있습니다.

### 검증

```sh
pnpm contracts:check
pnpm deps:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm release:gate
```

검사별 실행 시점은 [테스트 운영](docs/guides/testing.md)과 [출시 절차](docs/guides/release.md)를 따릅니다. 일반 CI에서는 유료 모델이나 검색을 호출하지 않습니다.

## 문서

Corral은 명세 우선으로 개발합니다. 현재 제품 동작의 정본은 [명세](docs/specs/README.md)입니다.

| 주제 | 문서 |
| --- | --- |
| 방향과 범위 | [제품 비전](VISION.md) · [제품](docs/specs/product.md) · [헌장](docs/specs/constitution.md) |
| 작업대 | [작업대](docs/specs/workbench.md) · [실행 비교](docs/specs/features/compare.md) · [회의](docs/specs/features/meeting-whiteboard-plan.md) |
| 근거 · 검사 기록 | [브리프](docs/specs/features/proof-brief.md) · [풀 리퀘스트](docs/specs/features/pull-requests.md) |
| 실행 | [구조](docs/specs/architecture.md) · [실행과 안전](docs/specs/execution-and-safety.md) · [실행 제어](docs/specs/features/reins.md) |
| 모델과 확장 | [모델 연결](docs/guides/models.ko.md) · [하네스](docs/specs/harness-contract.md) · [ACP](docs/specs/features/acp-adapter.md) |
| 기여 | [CONTRIBUTING.md](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) · [테스트 운영](docs/guides/testing.md) |

## 저장소 구조

| 위치 | 역할 |
| --- | --- |
| `apps/studio`, `packages/react` | 작업대, 대화, 회의, 팀, 비교와 검토 화면 |
| `apps/desktop` | Electron 셸과 로컬 런타임 패키징 |
| `apps/server`, `packages/client` | 로컬 서비스, REST/SSE와 클라이언트 |
| `packages/core`, `packages/contracts`, `packages/runner-langgraph` | Coordinator, 그래프 컴파일, 계약과 흐름 실행 |
| `packages/storage-sqlite`, `packages/adapter-pi`, `packages/adapter-acp`, `packages/pi-runtime-port`, `packages/local-intelligence` | 저장소, 실행 어댑터, 공통 런타임 로직과 선택형 로컬 임베딩 |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI, 테스트 도구와 출시 검사 |

## 라이선스

[MIT 라이선스](LICENSE)를 사용합니다. 번들 구성 요소는 [의존성 기록](docs/dependency-lock.json)과 [제3자 고지](THIRD-PARTY-NOTICES)를 참고하세요.
