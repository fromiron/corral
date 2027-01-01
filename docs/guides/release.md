# 출시 증거와 게이트

출시 준비를 확인하려면 같은 소스에서 전체 게이트와 별도로 승인한 OpenAI 스모크를 통과한 뒤 `pnpm release:check tests/live/.last-run.json`을 실행한다. [태그 워크플로](../../.github/workflows/desktop-release.yml)는 기본 게이트와 플랫폼 빌드만으로 초안을 만들 수 있다. 초안이 있어도 전체 검증과 공개 여부는 따로 확인한다.

## 실행

저장소 루트에서 [테스트 환경](testing.md#준비)을 준비한다. [고정 Node](../../.node-version), [pnpm](../../package.json), Linux의 Bubblewrap, Chromium과 Firefox가 필요하다. 이미 같은 환경을 준비했다면 설치 단계를 반복할 필요가 없다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @corral/studio exec playwright install --with-deps chromium firefox
pnpm release:gate
```

[실행 순서](../../tools/release/gate.ts)는 아래와 같다. `deps:check`도 게이트에 들어 있다. 일반 CI와 두 게이트 모두 실제 모델과 유료 검색을 호출하지 않는다.

| 명령 | 범위 |
| --- | --- |
| `pnpm release:gate --core` | 의존성, 계약, lint, 타입, 단위·통합·Storybook 접근성 검사, 출시 정책 테스트, production 빌드, 라이선스와 SBOM |
| `pnpm release:gate` | 위 검사에 더해 빌드와 라이선스 조사 사이에 전체 확장 E2E, 정적 데모, 고정 부하 성능 검사를 실행한다. [데모와 성능 합격선](testing.md)을 확인한다. |

처음 실패한 단계에서 멈추고 각 단계의 판정과 완료 시각을 `test-results/release/evidence.json`에 쓴다. 실행할 때마다 같은 파일을 다시 쓰므로 전체 결과를 `--core`로 덮어쓰지 않는다. 실패한 trace에는 로컬 경로나 본문이 담길 수 있다. [실패 분류 절차](testing.md#흔들리는-테스트-분류-절차)에 따라 로컬에서 원인을 확인한다.

[Release evidence](../../.github/workflows/release.yml)는 수동 실행 또는 태그 워크플로의 호출을 받아 `--core`를 실행하고 `deterministic-release-evidence`에 결과와 인벤토리를 보관한다. 담당자는 브라우저와 성능까지 포함한 전체 게이트를 로컬에서 확인한다. `--core` 결과만 사용하면 최종 검사가 실패한다.

### 출시 전 확인

- [PR 게이트](../../.github/workflows/pr.yml)의 결과와 같은 후보의 출시 증거를 각각 확인한다. PR의 기본 브라우저 검사는 Chromium 스모크 두 건이다.
- Linux에서 격리 동작을 검증할 때는 `CORRAL_SANDBOX_PROBE=1 pnpm test:release`를 실행한다. 기본 실행에서는 [격리 검사](../../tools/release/sandbox.test.ts)를 건너뛴다. [프로브](../../tools/sandbox/probe.ts)는 Bubblewrap이 호스트 파일·네트워크 접근을 차단하고 작업을 취소했을 때 하위 프로세스까지 정리하는지 확인한다. 실제 워커와 검사 실행, 캔버스 격리는 각 기능의 테스트에서 확인한다.
- 저장소 형식이 바뀌면 [데이터 보존 기준](../specs/desktop-contract.md#sqlite-데이터-보존)에 따라 신규 DB와 지원하는 이전 DB의 업그레이드 결과, 실패 시 원상 복구와 업데이트 전 백업의 복원 결과를 확인한다.

## 현재 후보와 실제 모델 결과

[소스 SHA-256](../../tools/release/candidate.ts)은 Git 추적 파일과 무시되지 않은 새 파일의 경로를 정렬하고 작업 트리의 내용을 읽어 계산한다. 삭제, 미커밋 수정, 심볼릭 링크에 적힌 경로도 반영한다. 같은 커밋이라도 이 값이 바뀌면 다른 후보다. 검증을 시작한 뒤 소스를 바꾸면 바뀐 후보에 맞는 증거가 필요하다.

**다음 스모크는 실제 OpenAI 계정의 사용량과 비용을 발생시킬 수 있다.** 실행자가 목적과 사용할 모델을 밝히고 직접 지켜본다. 사람이 직접 시작하거나 해당 공급자 호출을 명시적으로 승인한 경우에만 실행한다. [모델 연결](models.ko.md)에서 Corral에 OpenAI 로그인을 저장한다. 이 검사는 Corral의 자격 저장소를 사용하며 Codex CLI 로그인 파일을 빌려 오지 않는다.

```sh
CORRAL_LIVE=1 pnpm test:live openai-oauth.live.test.ts
```

[OpenAI 스모크](../../tests/live/openai-oauth.live.test.ts)는 [기본 프로필](../../apps/server/src/models/registry.ts) 두 개(`model-a`의 `gpt-6-luna`, `model-b`의 `gpt-6.1-sol`)에 추론 수준을 지정하지 않고 짧은 결과와 보고된 사용량을 확인한다. 각 프로필에 최대 3회, 스트림 취소에 1회를 허용해 현재 최대 7회다. 프로필을 추가해 총 허용량이 10회를 넘으면 호출 전에 거절한다. 호출당 출력 허용량은 256토큰이고 공급자가 보고한 출력량도 확인한다. 이 상한은 해당 출시 검사에만 적용한다.

검사는 모든 프로필과 취소 검증의 결과, 후보 해시, 완료 시각과 상한을 `tests/live/.last-run.json`에 기록한다. 최종 검사는 아래 명령으로 실행한다. 이 단계는 모델을 호출하지 않는다.

```sh
pnpm release:check tests/live/.last-run.json
```

[최종 판정](../../tools/release/policy.ts)은 현재 후보와 해시가 같은 전체 게이트와 실제 모델 검증 결과를 요구한다. 결과 누락, 실패, 유효하지 않은 완료 시각, 소스 불일치, 호출 상한 1~10회 또는 호출당 출력 상한 1~256토큰을 벗어난 기록은 거절한다.

## 라이선스와 SBOM

- `pnpm deps:check`는 네트워크 호출이나 파일 갱신 없이 직접 의존성의 고정 버전, 설치 버전과 메타데이터를 [검토 기록](../dependency-lock.json)에 대조한다. 설치한 전이 의존성은 실제 Node와 패키지별로 해석한 peer 버전도 확인한다. 선택적 peer도 설치돼 있으면 호환돼야 한다.
- 직접 의존성을 바꿀 때는 `pnpm deps:record`로 레지스트리 정보를 갱신한다. 저장소 정보가 없으면 배포 태그를 확인해 `reviewedSources`에 버전별 근거를 남긴다. 사전 출시 전이 의존성의 `reviewedPrereleases`에는 정확한 버전, 라이선스, 출처, Node·peer 정보와 이유를 별도로 기록한다. 버전을 바꾸면 새로 검토한다.
- `pnpm release:inventory`는 [pnpm 라이선스 목록](https://pnpm.io/cli/licenses)에서 설치된 개발·배포 의존성과 전이 의존성을 읽고 [검토한 소스 이식본](../../tools/release/policy.ts)도 포함한다. 검토하지 않은 라이선스 표현은 출시를 막는다. 패키지의 라이선스 필드가 없을 때도 원문을 확인해 정확한 버전에 한정한 예외가 있어야 한다.
- `test-results/release/sbom.spdx.json`은 버전, purl, 라이선스와 후보를 담는다. [SPDX 2.3](https://spdx.github.io/spdx-spec/v2.3.1/) [고정 스키마](../../tools/release/spdx.schema.json)로 검증한다. 같은 폴더의 `THIRD-PARTY-NOTICES.txt`에는 배포된 최상위 LICENSE·NOTICE·COPYING과 스키마 고지문을 모은다. 로컬 설치 경로는 출력하지 않는다.

플랫폼마다 설치한 선택적 패키지가 다르므로 배포 대상마다 인벤토리를 생성한다. 번들에 포함한 코드의 실제 라이선스와 고지 의무를 확인한다. 이 목록만으로 취약점이나 법적 적합성을 판정할 수 없다.

## 데스크톱 배포 후보

세 워크플로는 `main` 대상 PR(Markdown만 바꾼 경우 제외), 수동 실행, 태그 워크플로의 호출로 동작한다. `develop` 대상 PR은 자동 빌드하지 않는다. 성공한 실행의 **Artifacts**에서 후보를 받는다.

| 대상과 아티팩트 | 확인하는 항목 |
| --- | --- |
| [Windows x64](../../.github/workflows/windows-distribution.yml) · `corral-windows-x64` | 미서명 portable EXE와 현재 사용자용 NSIS 설치형 EXE. 두 앱의 설정 화면과 정상 종료, 설치형 제거 뒤 파일과 제거 등록이 사라졌는지 확인한다. |
| [Linux x64](../../.github/workflows/linux-distribution.yml) · `corral-linux-x64` | 미서명 `x86_64.AppImage`. 가상 디스플레이에서 새 프로필로 다섯 번 실행해 설정 화면과 정상 종료를 확인한다. [모의 요청 20건과 용량 한도](../../apps/desktop/README.md#measure-the-packaged-app)를 검사하고 측정값은 `desktop-measurements-linux-x64`에 따로 보관한다. |
| [macOS arm64](../../.github/workflows/macos-distribution.yml) · `corral-macos-arm64` | DMG 무결성, ZIP에서 푼 앱의 아키텍처와 서명, 번들 Node로 실행한 `check-runtime.mjs`를 확인한다. 실제 앱 실행은 대상 기기에서 별도로 확인한다. |

PR에는 Apple 자격 증명을 전달하지 않는다. 수동·태그 실행에서 `CSC_LINK`가 없으면 ad hoc 서명을 쓰고 `signed=false`, `notarized=false`를 기록한다. Developer ID 서명에는 Base64 PKCS#12 형식의 인증서와 개인 키를 `CSC_LINK`에, 암호를 `CSC_KEY_PASSWORD`에 둔다. ZIP에서 푼 앱의 서명을 검사한다. `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`까지 모두 있으면 공증하고 티켓과 Gatekeeper 검사를 통과해야 한다.

## 데스크톱 릴리스

1. [데스크톱 버전](../../apps/desktop/package.json)에 `v`를 붙인 태그를 사용한다. 태그를 push하면 **Desktop release**가 해당 소스로 기본 게이트와 세 플랫폼 작업을 실행한다.
2. 네 작업이 모두 통과하고 버전에 맞는 파일이 있어야 **draft prerelease**를 만든다. EXE 2개, AppImage, arm64 DMG와 ZIP, 다섯 파일의 `SHA256SUMS.txt`가 첨부된다.
3. 담당자가 전체 검증 결과, 파일, 체크섬과 릴리스 노트를 확인하고 GitHub에서 직접 **Publish**한다. 노트에는 수동 설치 방법, Windows SmartScreen과 Linux FUSE 2 안내, macOS 서명·공증 결과를 표시한다.

## 릴리스 담당자의 업데이트 피드

태그 빌드는 수동 설치용이다. 자동 업데이트 대상 앱은 패키징할 때부터 같은 `CORRAL_UPDATE_URL`(HTTPS 디렉터리)과 `CORRAL_UPDATE_CHANNEL`(기본 `latest`)을 지정한다. Windows에는 Authenticode 인증서의 실제 게시자 이름을 `CORRAL_UPDATE_PUBLISHER`로 설정한다. [데스크톱 업데이트](../../apps/desktop/README.md#updates)의 호환성 조건도 확인한다.

서명을 마친 Windows x64 NSIS 설치형, Linux x86_64 AppImage와 macOS arm64 ZIP을 원래 파일 이름 그대로 한 폴더에 둔다. Windows 서명은 설정한 게시자와 일치해야 하고 macOS 앱은 같은 Developer ID로 서명한다. 위 환경 변수와 아래 셸 변수에 실제 값을 설정한 뒤 저장소 루트에서 실행한다.

```sh
node apps/desktop/scripts/update-manifest.ts "$artifact_dir" "$version" "$storage_min" "$storage_max"
```

`version`에는 `v`를 빼고, `storage_min`과 `storage_max`에는 검증한 SQLite `PRAGMA user_version` 호환 범위를 넣는다. v8의 [지원 범위](../../packages/storage-sqlite/src/schema-version.ts)는 양 끝을 포함해 1~8이다. v1, v2, v3, v4, v5, v6, v7에서 v8로 올리는 경로를 모두 검증했으면 `1 8`, 이미 v8인 작업 공간에만 배포하려면 `8 8`을 쓴다. [생성기](../../apps/desktop/scripts/update-manifest.ts)는 범위를 벗어난 값, 정수가 아닌 값, 최솟값이 최댓값보다 큰 범위를 거부한다. `corralSchemaVersions`의 통신 형식은 `0.1`로 유지한다.

마지막 인자로 시간대가 포함된 ISO 8601 시각을 추가할 수 있다. 생성기는 SHA-512와 파일 크기를 계산해 `latest.yml`, `latest-linux.yml`, `latest-mac.yml`과 `update-channel.json`을 같은 디렉터리에 쓴다. 다른 채널을 선택하면 `latest` 자리에 채널명이 들어간다. 세 다운로드 파일을 먼저 올리고 YML을 게시한다. 채널 기록은 패키징 설정과 대조한다.

## AUR 패키지

`bubblewrap`은 Linux 워커, 검사 프로세스와 대화형 캔버스를 격리할 때 필요한 선택 의존성이다. `makepkg --printsrcinfo`로 배포할 패키지의 `optdepends`에 포함됐는지 확인한다.

[Publish AUR](../../.github/workflows/aur.yml)는 `fromiron/corral`에서 정식 또는 사전 릴리스를 **공개할 때** `corral-desktop-bin`을 갱신한다. 태그 push나 초안 생성만으로 실행되지 않는다. 재실행은 `main`에서 공개된 태그를 지정한다. 태그는 `vX.Y.Z` 또는 뒤에 `-alpha.N`, `-beta.N`, `-rc.N`을 붙인 형식이어야 한다.

[패키징 스크립트](../../tools/release/aur.sh)는 `main`의 [PKGBUILD](../../apps/desktop/aur/PKGBUILD)와 데스크톱 파일을 임시 폴더에서 사용한다. 같은 버전과 이전 버전은 건너뛴다. 공개 AppImage를 `SHA256SUMS.txt`와 대조하고 태그의 LICENSE와 데스크톱 파일 해시를 계산한다. Arch에서 빌드 후 생성한 `PKGBUILD`, `.SRCINFO`, `corral.desktop`만 AUR의 `master`에 push한다.

GitHub 환경 `aur`에는 `main` 브랜치와 `v*` 태그만 허용한다. 전용 SSH 개인 키는 환경 secret `AUR_SSH_PRIVATE_KEY`에, 공개 키는 AUR 관리 계정에 등록한다. 호스트 키 교체 시 [AUR](https://aur.archlinux.org/)의 Ed25519 지문을 확인한 뒤 워크플로를 갱신한다.
