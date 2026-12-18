# 기능 명세: 기본 제공 스킬

- 상태: accepted
- 기준: [라이브러리](library.md), [스킬 라이브러리](skill-library.md), [하네스 계약](../harness-contract.md), [모델·추론·리소스](../models-and-resources.md)
- 비목표: 기본 제공 스킬에 스크립트나 확장을 넣거나 특정 모델을 지정하기

## 사용자 관측 동작

처음 실행하면 **라이브러리 › 스킬**에 기본 제공 스킬이 설치돼 있다. 이름 옆에는 묶음을 표시한다. [작업 방식](playbook.md)에서 스킬을 선택하거나 직접 호출할 수 있다.

- 사용자가 끄거나 지우거나 보관한 항목은 다시 켜지 않는다. 지운 묶음은 **가져오기 › 기본 제공**으로 다시 설치할 수 있다.
- 앱에 새 버전이 들어오면 스킬 보기에는 새 버전을 표시한다. 저장된 작업 방식이 지정한 버전을 몰래 교체하지 않는다.
- 선택과 가져오기 화면은 기본 제공 스킬의 설명을 화면 언어로 표시한다. 기본 제공 여부는 묶음 해시와 `SKILL.md` 경로를 생성 모듈과 대조해 판단한다. 개인 스킬과 모델에 전달하는 설명은 바꾸지 않는다.

### 기본 제공 스킬

| 묶음 | 스킬 |
|---|---|
| `core` (Corral 안에서만 뜻이 통하는 절차) | `corral-change-report`, `corral-delegation`, `corral-evidence`, `corral-handoff`, `corral-interactive-plan`, `corral-review`, `corral-review-brief`, `corral-verification`, `corral-visual-blocks` |
| `coding` (어느 도구에서나 쓰는 엔지니어링 절차) | `engineering-principles`, `shape-first`, `smallest-change`, `root-cause`, `failing-test-first`, `prove-it`, `break-it`, `change-impact`, `behavior-pin`, `measure-first`, `trace-the-code`, `ask-the-record`, `plain-prose`, `doc-writing`, `comment-hygiene`, `pick-and-graft` |
| `design` | 고정한 upstream을 내용 변경 없이 실은 열한 개([NOTICE](../../../apps/server/resources/builtin/design/NOTICE.md)) |
| `browser` | `corral-browser-verification` |

- `engineering-principles`는 원칙의 색인이다. 본문은 원칙마다 언제 적용하는지를 한 줄로 적고, 각 원칙의 전문은 그 스킬의 `references/` 파일에 있다. 에이전트는 적용하는 원칙의 파일만 읽는다.
- `coding` 묶음은 주요 개념을 다른 엔지니어링 스킬 묶음에서 이어받되 글은 Corral이 쓴다. 이어받은 출처는 그 묶음의 NOTICE에 적는다.

## 계약

### 파일 형식

정본은 `apps/server/resources/builtin/`의 파일이다. 코드에 같은 내용을 따로 적지 않는다.

- **스킬**은 [Agent Skills 명세](https://agentskills.io/specification)를 따르는 폴더다.
  - `SKILL.md`의 frontmatter는 `name`, `description`과 선택 필드 `license`, `compatibility`, `metadata`만 쓴다. `name`은 소문자·숫자·하이픈 1–64자이고 하이픈으로 시작하거나 끝나지 않으며 하이픈이 이어지지 않고 폴더 이름과 같다. `description`은 1–1,024자이고 무엇을 하는지와 언제 쓰는지를 적는다.
  - 본문은 500줄 이하다. 긴 참고 자료는 `references/`에 두고 스킬 폴더 기준 상대 경로로 가리킨다. 참조는 한 단계다.
  - 다른 스킬은 이름으로 가리킨다. `../`로 시작하는 경로를 쓰지 않는다.
  - 기본 제공 스킬은 모두 에이전트가 스스로 골라 쓰는 스킬이므로 `disable-model-invocation`을 두지 않는다. 스크립트·실행 파일·확장을 넣지 않는다.
  - Corral 밖에서 뜻이 통하지 않는 스킬만 이름에 `corral-`을 붙이고 `compatibility`에 Corral을 적는다.
- **묶음**은 Pi 패키지다. `package.json`의 `pi.skills`가 스킬 폴더를 가리키고 `pi.extensions`는 없다. 묶음마다 `LICENSE`와 `NOTICE.md`가 있다.
- `design` 묶음은 upstream을 바이트 그대로 싣는다. 위 스킬 형식 검사에서 어긋나는 항목이 있으면 그 항목을 검사 코드에 이름으로 적어 예외로 둔다.

### 생성과 검사

- `pnpm builtin:generate`는 `apps/server/resources/builtin/manifest.json`에 묶음별 해시·파일 수·스킬 수를 기록한다. `packages/core`의 생성 모듈에는 스킬 이름, 설명, 묶음, 해시와 항목 경로를 기록한다.
- 묶음의 해시는 설치가 쓰는 것과 같은 계산이다. 해시 계산은 한 곳에 있다.
- `pnpm builtin:check`는 생성물이 정본과 다르면 실패한다. 일반 테스트도 같은 검사를 한다.
- 일반 테스트는 다음도 확인한다.
  - 모든 기본 제공 스킬이 위 스킬 형식을 지킨다.
  - Corral이 쓰는 Pi 버전의 스킬 로더가 각 묶음을 진단 없이 읽는다.
  - 스킬 이름은 기본 제공 묶음 전체에서 하나뿐이다. 설명은 Corral이 저장하는 길이(1,000자) 안이다.

### 설치

- 서버가 시작할 때, 저장소에 없는 기본 제공 묶음 버전(해시)을 설치한다. 이미 있는 버전은 상태(켜짐, 꺼짐, 지움, 보관, 승인 해제)와 상관없이 건드리지 않는다.
- 새 버전을 설치할 때 같은 묶음의 이전 기본 제공 버전이 있으면, 이름이 같은 스킬끼리 이전 항목의 다음 버전으로 잇고 이전 항목을 보관한다. 사람이 이미 보관했거나 다음 버전을 이은 항목은 바꾸지 않는다.
- 새 버전은 사람이 이전 버전에 한 것을 이어받는다. 끄거나 지운 묶음의 새 버전은 같은 상태로 설치되고, 승인을 해제한 묶음의 새 버전은 승인 없이 설치된다. 사람이 보관한 스킬과 이름이 같은 새 항목, 그리고 사람이 자기 사본을 다음 버전으로 이은 스킬과 이름이 같은 새 항목은 보관된 채 설치된다.
- 새 버전이 다른 경로(가져오기 › 기본 제공)로 먼저 저장소에 들어와 있었으면, 그것을 처음 확인하는 시작에서 이전 버전을 잇는다.
- 설치는 여러 번 해도 결과가 같다. 설치가 실패해도 서버는 시작하고 실패한 묶음의 id를 로그에 남긴다(경로와 내용은 남기지 않는다). 해당 스킬을 고른 경우 [스킬 라이브러리](skill-library.md)의 연결 오류를 안내한다.
- 묶음의 내용이 `manifest.json`과 다르면 설치하지 않는다.

## 수용 시나리오

```gherkin
Given 새 설치다
When 서버를 시작하고 스킬 보기를 연다
Then 기본 제공 스킬이 모두 보이고 사용 승인이 필요한 행이 없다

Given 사용자가 기본 제공 coding 묶음을 껐다
When 새 버전이 든 앱으로 서버를 시작한다
Then 새 버전도 꺼진 채 설치된다
And 스킬을 지정한 작업 방식에는 선택한 버전과 쓸 수 없는 이유가 보인다

Given 기본 제공 스킬 파일을 고쳤다
When 생성물을 다시 만들지 않고 검사를 실행한다
Then 검사가 실패한다

Given 스킬 이름이 폴더 이름과 다르거나 disable-model-invocation이 든 기본 제공 스킬이 있다
Then 형식 검사가 그 스킬을 이름으로 알리며 실패한다
```

## 보안·성능·접근성

- 기본 제공 스킬은 글이다. 선택은 도구 권한을 주지 않는다.
- 설치할 때 `manifest.json`의 해시를 확인한다. 설치 뒤에도 읽을 때마다 파일 해시를 확인한다. 스킬 본문과 지침을 로그나 공개 이벤트에 남기지 않는다.
- 자동 탐색에는 이름과 설명을 먼저 싣는다. 필요한 본문만 읽어 입력 크기를 줄인다.
- 키보드로 스킬을 찾아 출처와 상태, 설치 실패 이유를 읽을 수 있다.
