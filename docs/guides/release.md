# 출시 증거와 게이트

이 문서는 코드가 존재하는 것, 결정적 검증 통과, live 검증, 공개 배포를 구분한다. 일반 CI와 `release:gate`는 실제 LLM이나 유료 검색을 호출하지 않는다. 테스트를 통과해도 자동으로 배포하거나 패키지를 발행하지 않는다.

## 실행

```sh
pnpm install --frozen-lockfile
pnpm deps:check
pnpm --filter @corral/studio exec playwright install --with-deps chromium firefox
pnpm release:gate
```

gate는 순서대로 의존성 버전·Node/peer 호환성, contracts:check, lint, typecheck, unit/contract/integration/Storybook axe, release policy self-test, production build, 전체 브라우저 E2E(키보드·IME 포함), production 정적 데모의 Chromium/Firefox 핵심 흐름, 고정 부하 성능, 라이선스/SBOM을 실행한다. 실패한 단계에서 멈추며 `test-results/release/evidence.json`에 단계별 결과와 시각을 남긴다. green 결과를 만들려고 retry하지 않는다.

`pnpm release:gate --core`는 브라우저 E2E, 정적 데모, 성능 단계를 빼고 나머지만 실행한다. 이 증거는 그 단계들만 통과했음을 보이며, 모든 단계를 요구하는 `release:check`로는 출시 준비가 되지 않는다.


## 현재 후보와 live 결과

source SHA256은 Git이 추적하는 파일 및 ignore되지 않은 새 파일의 경로·내용을 정렬해 계산한다. 수정되거나 삭제된 파일도 반영한다. 심볼릭 링크는 가리키는 대상의 내용이 아니라 링크에 적힌 경로 문자열로 반영한다. 생성 결과와 credential, DB, `test-results/`는 ignore된다. 같은 commit 안의 미커밋 변경도 다른 후보가 된다. 검증 중 소스를 변경하면 다시 실행해야 한다.

실제 공급자 smoke는 필요할 때 사용자가 명시적으로 실행한다.

```sh
# 비용/계정 사용을 의도적으로 허용할 때만 실행
CORRAL_LIVE=1 pnpm test:live
pnpm release:check tests/live/.last-run.json
```

OpenAI OAuth 스모크는 추론을 지정하지 않은 두 프로필에서 짧은 최종 답변을 받고, Coordinator가 그 답변을 결과로 제출하는지 확인한다. 프로필마다 최대 3회, 스트림 취소는 1회로 총 7회까지 모델 요청을 허가한다. 요청당 출력 허용량은 256토큰이다. OAuth 전송에서 출력 한도 필드를 지원하지 않으므로 완료 응답의 보고된 출력 토큰 수도 검사한다. profile 추가로 10 calls를 넘으면 호출 전에 거절한다. `.last-run.json`은 결과·실행 후보·상한을 기록하며 모든 profile과 취소 검증이 통과해야 `passed`가 true다. 결과 본문과 token/credential은 기록하지 않는다. `release:check`는 live call을 시작하지 않으며, 최신 후보에 맞는 bounded live 증거가 없으면 실패한다. 이전 P3 live 증거는 역사적 사실이며 새 후보의 증거를 대신하지 않는다.

## 라이선스와 SBOM

`pnpm deps:check`는 네트워크 호출이나 기록 갱신 없이 workspace의 직접 의존성 exact pin·설치 버전·라이선스·Node/peer 메타데이터를 `docs/dependency-lock.json`의 검토 기록과 대조한다. 새 버전은 기존 버전의 검토를 물려받지 않는다. 설치된 전체 전이 의존성도 실제 Node 버전과 각 패키지 위치에서 해석한 peer 버전으로 검사한다. optional peer는 미설치일 때만 생략하며 설치된 잘못된 버전은 실패한다. Node 지원 범위는 루트 `package.json`에서 확인한다. CI, 최종 검증과 Desktop 패키징은 [`.node-version`](../../.node-version)의 고정값을 사용한다.

prerelease는 안정 버전이나 MIT 라이선스만으로 승인되지 않는다. 기존 개발 도구의 `@polka/url@1.0.0-next.29`와 `gensync@1.0.0-beta.2`만 정확한 버전·라이선스·출처·Node/peer 메타데이터와 검토 이유를 `reviewedPrereleases`에 기록했다. 어느 값이든 달라지면 다시 검토해야 한다. `deps:record`는 registry 사실만 갱신하며 이 예외를 생성하거나 변경하지 않는다. 의존성 변경자는 upstream 자료와 호환성 결과를 검토한 뒤 기록 변경을 함께 리뷰해야 한다.

이 검사는 npm의 [semver 7.8.5](https://www.npmjs.com/package/semver/v/7.8.5)를 사용한다. 기존 설치 버전을 직접 개발 의존성으로 명시했으며 ISC, Node ≥10, peer 없음이다. TypeScript 선언은 [@types/semver 7.8.0](https://www.npmjs.com/package/@types/semver/v/7.8.0)(MIT)이다. 둘 다 릴리스 도구 전용이라 Studio 런타임 번들에 추가되지 않는다. 설치된 버전의 README·타입·메타데이터를 확인했고 2026-10-15 `pnpm audit --json`은 알려진 취약점 0건을 반환했다. 이는 보안 보증이 아니며 이후 변경 시 다시 확인한다. Context7 도구는 이 세션에 없어 설치 버전 문서와 npm의 공식 registry 메타데이터를 사용했다.

`pnpm release:inventory`는 설치된 pnpm dependency tree에서 production/dev 의존성 모두를 확인한다. `test-results/release/sbom.spdx.json`에는 package/version/purl/license와 source 후보가, `THIRD-PARTY-NOTICES.txt`에는 패키지가 배포한 최상위 LICENSE/NOTICE/COPYING 내용이 들어간다. pnpm 내부 설치 경로는 포함하지 않는다. 다른 OS의 설치되지 않은 optional dependency는 이 inventory에 포함하지 않으므로 배포할 각 플랫폼에서 다시 생성한다.

허용한 정확한 SPDX 표현은 `tools/release/policy.ts`에서 검토한다. permissive 라이선스 외 axe 등 MPL-2.0 도구와 CC-BY-4.0 데이터도 있으므로 MIT 프로젝트라는 이유로 제3자 의무가 사라지지 않는다. 알 수 없는 표현은 fail closed한다. 버전 변경 시 [의존성 기록](../dependency-lock.json), upstream LICENSE/NOTICE, 번들에 포함되는 범위를 함께 검토한다. SPDX 생성은 취약점 감사나 법률 판정이 아니다.

형식 근거: [pnpm licenses](https://pnpm.io/cli/licenses), [SPDX 2.3](https://spdx.github.io/spdx-spec/v2.3.1/). 새 의존성 없이 설치된 pnpm 12.26.0의 `licenses list --json --recursive` 출력(워크스페이스 전체 프로젝트)과 표준 SPDX package inventory를 사용한다. SPDX 프로젝트의 2.3 공식 JSON Schema(CC-BY-3.0, 원본 LICENSE 동봉)를 `tools/release/spdx.schema.json`에 고정하고 루트 개발 의존성 ajv로 매번 생성 결과를 검증한다.

`.github/workflows/release.yml`은 수동 실행 때, 그리고 아래 **Desktop release**가 버전 태그에서 부를 때 `--core` gate를 실행하고 그 증거와 inventory를 보관한다. GitHub의 4코어 러너는 로컬보다 몇 배 느려서 브라우저 E2E의 타이밍과 성능 예산을 그 위에서 판정하지 않는다. 이 셋은 릴리스 담당자가 로컬에서 전체 gate로 돌린다. Playwright trace는 로컬 진단용이며 소스 경로를 포함할 수 있어 공개 artifact에 자동 업로드하지 않는다. 이 workflow는 live 증명이나 공개 릴리스를 발행하지 않는다.


## Windows x64 배포 후보

GitHub Actions의 **Windows x64 distribution**은 `main`으로 가는 릴리스 PR(Markdown만 바꾼 경우 제외), 수동 실행, `v*` 태그에서 동작한다. `develop`으로 가는 PR에서는 빌드하지 않는다. Windows 러너에서 같은 소스로 사용자별 NSIS 설치형과 포터블 EXE를 만든다. 포터블은 직접 실행하고, 설치형은 현재 사용자로 설치한 뒤 설치된 앱을 실행한다. 두 앱에서 Studio 설정을 열고 정상 종료를 확인한다. 설치형은 제거한 뒤 실행 파일과 프로그램 제거 등록이 사라졌는지도 확인한다.

성공한 실행의 **Artifacts → corral-windows-x64**에서 `-setup.exe`와 `-portable.exe`를 함께 내려받는다. 이 단계의 결과는 미서명 배포 후보다. 공개 배포와 업데이트 채널의 서명 절차는 [Desktop 안내](../../apps/desktop/README.md)를 따른다.

## Linux x64 배포 후보

GitHub Actions의 **Linux x64 distribution**은 Windows와 같은 조건(`main`으로 가는 릴리스 PR, 수동 실행, `v*` 태그)에서 동작한다. Ubuntu 러너에서 같은 소스로 AppImage를 만들고, 가상 디스플레이에서 새 프로필로 실행해 Studio 설정을 열고 정상 종료를 확인한다.

성공한 실행의 **Artifacts → corral-linux-x64**에서 `-x86_64.AppImage`를 내려받는다. 이 단계의 결과도 미서명 배포 후보다.

## macOS Apple Silicon 배포 후보

**macOS arm64 distribution**은 Windows와 같은 조건에서 실행한다. `macos-15`에서 Studio와 네이티브 런타임을 빌드한 뒤 `package --arch arm64`로 DMG와 ZIP을 만든다. 러너는 DMG 무결성을 확인하고 ZIP에서 꺼낸 앱의 arm64 실행 파일과 코드 서명을 검사한다. 이어서 앱에 포함된 Node로 `check-runtime.mjs`를 실행한다. 성공한 실행의 **Artifacts → corral-macos-arm64**에서 두 파일을 내려받는다.

PR에서는 Apple 자격 증명을 전달하지 않는다. 수동 실행이나 릴리스 태그에 다음 GitHub Actions secrets를 설정할 수 있다.

| 설정 | 패키징과 검증 |
|---|---|
| `CSC_LINK` 없음 | 인증서 자동 검색을 끄고 Apple Silicon 실행에 필요한 ad hoc 서명을 적용한다. 결과는 `signed=false`, `notarized=false`다. |
| `CSC_LINK` 설정 | Developer ID Application 인증서와 개인 키를 담은 Base64 PKCS#12를 사용한다. 암호는 `CSC_KEY_PASSWORD`에 둔다. ZIP 안의 앱이 Developer ID 서명 검사를 통과해야 `signed=true`가 된다. |
| 서명 설정과 `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` 모두 설정 | electron-builder가 앱을 공증한다. ZIP을 푼 뒤 공증 티켓과 Gatekeeper 검사를 통과해야 `notarized=true`가 된다. 세 값 중 하나라도 빠지면 서명만 한다. |

## 데스크톱 릴리스

`v*` 태그를 push하면 **Desktop release**가 결정적 gate(`release.yml`)와 위의 세 배포 워크플로를 그대로 불러 태그의 소스로 검증하고 빌드한다. 네 작업이 모두 통과하면 설치형·포터블 EXE, AppImage, arm64 DMG와 ZIP, 다섯 파일의 체크섬 `SHA256SUMS.txt`를 첨부한 GitHub **draft prerelease**를 만든다.

- 태그는 `v` 뒤에 `apps/desktop/package.json`의 버전을 그대로 쓴다(예: `v0.0.1-alpha.1`). 배포 파일 이름이 태그의 버전과 맞지 않으면 draft를 만들지 않는다.
- draft는 공개되지 않는다. 릴리스 담당자가 파일과 노트를 확인한 뒤 GitHub에서 직접 Publish한다.
- gate나 배포 워크플로 가운데 하나라도 실패하면 draft를 만들지 않는다.
- draft 노트에는 수동 설치 방식, Windows SmartScreen, Linux FUSE 2, macOS 서명·공증 검사 결과가 표시된다. Developer ID 서명이 없는 앱을 신뢰하고 체크섬을 확인했다면, 한 번 실행을 시도한 뒤 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**를 사용할 수 있다.

## 릴리스 담당자의 업데이트 피드

태그 빌드는 수동 설치용이다. 업데이트를 제공하려면 각 플랫폼에서 패키징하기 전에 같은 `CORRAL_UPDATE_URL`(담당자가 운영하는 HTTPS 디렉터리)과 `CORRAL_UPDATE_CHANNEL`(기본값 `latest`)을 설정한다. Windows에서는 `CORRAL_UPDATE_PUBLISHER`를 실제 Authenticode 인증서의 게시자 이름으로 지정한다. 패키징 스크립트가 앱에 채널 정보를 포함한다.

릴리스 담당자는 서명을 마친 NSIS 설치형 EXE, Linux AppImage, macOS arm64 ZIP을 원래 파일 이름 그대로 한 디렉터리에 모은다. Windows 설치형에는 게시자와 일치하는 서명이 필요하고 macOS에는 같은 Developer ID로 서명한 앱이 필요하다. 동일한 피드 설정과 Windows 게시자 이름을 지정한 환경에서 저장소 루트에서 실행한다.

```sh
node apps/desktop/scripts/update-manifest.ts "$artifact_dir" "$version" "$storage_min" "$storage_max"
```

두 저장소 버전은 릴리스에서 확인한 SQLite `PRAGMA user_version` 호환 범위의 양 끝값이다. 마지막 인자로 시간대가 있는 ISO 8601 릴리스 시각을 줄 수 있다. 생략하면 시각 필드를 추가하지 않는다. 명령은 각 파일을 읽어 SHA-512와 바이트 수를 계산하고 같은 디렉터리에 `latest.yml`, `latest-linux.yml`, `latest-mac.yml`, `update-channel.json`을 쓴다. 사용자 지정 채널이면 파일 이름의 `latest`가 그 채널명으로 바뀐다. 담당자가 먼저 세 다운로드 파일을 피드 디렉터리에 올린 뒤 해당 채널의 YML 파일을 게시한다. `update-channel.json`은 패키징 설정과 대조할 수 있는 채널 기록이다. 이미 배포한 수동 설치 앱에는 채널 설정이 추가되지 않는다.

## AUR 패키지

[Publish AUR](../../.github/workflows/aur.yml)는 GitHub 릴리스를 공개할 때 사전 릴리스를 포함해 `corral-desktop-bin`을 갱신한다. 태그 push와 draft 생성만으로는 실행하지 않는다. 실패한 경우 main에서 워크플로를 수동 실행하고 공개된 태그를 입력한다.

main의 [패키지 템플릿](../../apps/desktop/aur/PKGBUILD)을 임시 디렉터리에 복사한다. 공개 AppImage와 SHA256SUMS.txt를 대조하고 해당 태그의 LICENSE와 데스크톱 파일의 해시를 계산한다. Arch에서 패키지를 빌드하고 .SRCINFO를 생성한다. 같은 버전이나 이전 버전은 건너뛴다. 생성된 PKGBUILD, .SRCINFO, corral.desktop만 AUR master에 push한다. 원본 템플릿은 변경하지 않는다.

GitHub 환경 `aur`에서 main 브랜치와 v* 태그만 허용한다. 전용 SSH 개인키는 환경 secret `AUR_SSH_PRIVATE_KEY`에, 공개키는 AUR 관리 계정에 등록한다. 호스트 키 교체 시 [AUR](https://aur.archlinux.org/)의 Ed25519 지문을 확인하고 워크플로를 갱신한다.
