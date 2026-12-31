# 실행 비교와 평가 데이터 준비

저장소 루트에서는 `pnpm corral`을 쓴다. 데스크톱에서 [CLI](../../packages/cli/README.md)를 PATH에 추가했다면 `corral`로 시작한다. 아래 예시는 모의 응답을 쓴다. `--demo`를 빼면 연결된 모델의 사용량과 비용이 발생할 수 있다. 실제 호출은 승인받은 공급자로만 진행하고 실행을 지켜본다.

## 한 번 실행하기

```sh
pnpm corral exec --text "HTTP 캐시가 도움이 되는 경우를 설명해 줘" --demo --json
```

지시문 파일은 `--text` 대신 `--input brief.txt`로 지정한다. 모델을 고르려면 `--model-profile`에 [연결된 프로필](models.ko.md)의 ID를 준다.

`exec`는 같은 작업공간의 Studio가 열려 있으면 거기에 연결한다. 질문이나 승인이 필요하면 종료 코드 3을 반환한다. [입력 대기와 종료 코드](../../packages/cli/README.md#waiting-for-input)에서 연결 상태에 따른 대응을 확인한다.

보완이 이어지면 마지막 회차의 결과와 요청 전체의 사용량을 확인한다. `outputTokens`는 확인된 출력 토큰 수이고 `unknownCalls`는 출력 사용량을 확인하지 못한 호출 수다.

## 조건 비교하기

```sh
pnpm corral eval examples/eval/suite.json --demo --out report.json
```

[예제](../../examples/eval/suite.json)는 두 지시문을 두 모델 프로필로 각각 실행한다. 각 `brief`와 `variant`의 ID는 해당 목록 안에서 고유해야 한다. `variant.choice`에 모델을 지정하고 하네스를 고정하려면 `harness`에 실제 `profileId`와 `revision`을 넣는다.

`eval`은 Studio와 독립적으로 한 건씩 실행한다. 자동 승인은 하지 않는다. 보고서는 출력 전문과 질문을 포함할 수 있고 `--out`은 기존 파일을 덮어쓴다. 민감한 결과는 공유하지 않는다.

**종료 코드 0만으로 평가를 통과했다고 판단하지 않는다.** 일반 평가에서는 각 조건과 단계의 요약 행마다 실행이 한 건 이상 있으면 0을 반환한다. 예정한 건수가 모두 있는지, 실패와 사용자 개입이 있었는지, 정답 조건을 만족했는지 따로 확인한다.

## 비교 조건 고정하기

- `comparison`이 `personal_harness`이면 `baseline`, `mandatory_skill`, `deterministic_check`, `review_repair`, `coding_tool`을 각각 한 번씩 넣는다.
- `skill_quality`이면 `baseline`에 `prompt_only`, `core_skills`, `design_skills`, `specialist_skills` 중 하나 이상을 중복 없이 더한다.
- `tool_access`이면 [도구 비교 네 조건](#파일-읽기-도구-비교하기)을 각각 한 번씩 넣는다.
- `skill_quality`와 `tool_access`에서만 `repetitions`를 지정할 수 있다. 기본 1회, 최대 10회이고 지시문 수 × 조건 수 × 반복 수는 500 이하다.
- 비교할 항목 외에는 모델, 권한, 도구와 실행 한도를 고정한다. 파일 변경을 비교한다면 미리 연결하고 신뢰한 프로젝트의 `projectId`와 로컬에 있는 전체 커밋 해시 `baseCommit`을 최상위 `workspace`에 넣는다. 각 실행은 지정한 커밋에서 새 대화와 워크트리로 시작한다. 미커밋 변경은 들어가지 않고 지정 커밋이 없으면 실패한다. 보고서의 실제 기준 커밋과 결과를 확인한 뒤 Studio에서 작업 사본을 정리한다.

아래 `core`는 예시다. 저장해 둔 프로필과 리비전으로 바꿔 쓴다.

```json
{
  "schemaVersion": "0.1",
  "comparison": "skill_quality",
  "repetitions": 3,
  "briefs": [
    {
      "id": "scope",
      "brief": "검토만 요청한 작업의 조작 범위를 JSON으로 답하세요.",
      "phase": "holdout",
      "expected": { "kind": "json", "value": { "scope": "review_only" } }
    }
  ],
  "variants": [
    { "id": "base", "group": "baseline", "choice": { "modelProfile": "model-a" } },
    {
      "id": "core",
      "group": "core_skills",
      "choice": { "modelProfile": "model-a" },
      "harness": { "profileId": "core", "revision": 1 }
    }
  ]
}
```

### 파일 읽기 도구 비교하기

`tool_access`는 편집 가능한 작업 사본에서 Corral이 관리하는 주 에이전트의 도구만 바꾼다. `workspace`를 반드시 지정하고, 네 조건의 `choice`는 추론 설정까지 같게 맞춘다. 외부 에이전트는 쓸 수 없다. `harness`는 전부 생략하거나 같은 프로필과 리비전으로 고정한다. 하네스의 허용 목록과 파일별 권한은 그대로 적용되므로 비교할 도구를 사용할 수 있는지, 필요한 파일을 읽을 수 있는지 미리 확인한다.

| `variant.group` | 기본 파일 도구에 추가하는 도구 |
| --- | --- |
| `baseline` | 없음 |
| `read_batch` | 여러 파일 읽기와 목록 조회를 묶는 `read_batch` |
| `code_graph` | 소스 구조를 조회하는 `code_graph` |
| `both` | `read_batch`, `code_graph` |

`id`는 보고서에 표시할 이름이다. 각 지시문에서 첫 회는 입력 순서로 실행하고, 다음 회마다 맨 앞 조건을 맨 뒤로 옮긴다. 아래 예시의 프로젝트, 커밋, 모델과 정답은 평가 대상에 맞게 바꾼다.

```json
{
  "schemaVersion": "0.1",
  "comparison": "tool_access",
  "workspace": { "projectId": "default", "baseCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  "repetitions": 4,
  "briefs": [
    {
      "id": "entry",
      "brief": "src/main.ts에서 호출하는 초기화 함수 이름만 답하세요.",
      "phase": "holdout",
      "expected": { "kind": "exact", "text": "initialize" }
    }
  ],
  "variants": [
    { "id": "base", "group": "baseline", "choice": { "modelProfile": "model-a" } },
    { "id": "batch", "group": "read_batch", "choice": { "modelProfile": "model-a" } },
    { "id": "graph", "group": "code_graph", "choice": { "modelProfile": "model-a" } },
    { "id": "combined", "group": "both", "choice": { "modelProfile": "model-a" } }
  ]
}
```

보고서의 각 `results` 행은 보완 회차를 합산한다. `toolsExecuted`는 시작한 도구 이름을 한 번씩만 담는다. 횟수는 다음 항목에서 확인한다.

- `toolStarts`는 `tool.requested`와 `tool.started`를 연결해 실행 ID와 호출 ID가 같은 이벤트를 한 번만 센다. 요청 단계에서 차단된 호출은 0회다.
- `toolDispatches`는 `tool.authorized`가 기록된 호출을 센다. 준비 중 실패하면 시작만 기록될 수 있다. `read_batch`와 각 항목의 `read_file`, `list_files`를 따로 센다. `load_tools`로 도구를 불러와도 해당 도구의 호출 횟수는 늘지 않는다.
- `serverMissingFallbacks`는 언어 서버 실행 파일이 없어 구조 조회로 대체한 `lsp_query`가 성공하고 `tool.finished`에 `fallback: "server_missing"`이 기록된 횟수다. 이 호출은 `lsp_query`에만 포함한다. 명시적으로 호출한 `code_graph`는 별도로 센다.

계측이 완전할 때 횟수 목록에 없는 도구는 0회다. 이벤트가 누락되면 세 항목 모두 `null`이다. 모의 실행은 도구 제공과 계측 경로만 확인한다. **일반 요청의 기본 도구를 바꾸려면 사전 승인을 받은 실제 모델을 사용해 별도의 평가용 데이터셋(holdout)에서 개선을 확인해야 한다.** 같은 과제의 정답률과 잘못된 통과, 토큰 사용량과 누락, 소요 시간, 재시도, 보완, 사용자 개입을 함께 비교한다.

## 결과 읽기

조정에 쓴 `calibration` 과제는 최종 평가용 `holdout`에 재사용하지 않는다. `phase`를 생략하면 `holdout`이다. 두 단계의 결과는 분리한다.

- `expected`는 `exact`와 `text`로 전문을 대조하거나, `includes`와 `all`로 모든 문자열을 확인하거나, `json`과 `value`로 JSON 값을 비교한다. 정답 조건이 없으면 품질은 미측정(`null`)이다.
- 최종 정답률의 분모에는 정답 조건이 있는 모든 실행이 들어간다. 결과를 전달하지 못한 실행도 포함한다. 성공 처리한 오답은 잘못된 통과다. 사용자 개입 없이 정답 후보를 내고도 `needs_revision`으로 멈추면 불필요한 반려다.
- 모델 요청 재시도, 실행 재시작, 보완 회차와 사용자 개입은 따로 본다. `metricsComplete`와 `null` 값을 확인한다. 누락된 계측을 0으로 간주하지 않는다.
- 그룹 이름만으로 스킬 사용을 판단할 수 없다. 하네스 해시와 실행한 도구를 확인한다. `brief.skillExpectation`에 `required`와 `forbidden` 목록을 넣으면 모델에 전달된 스킬에서 누락과 금지 항목을 집계한다. 전달 여부만으로 지시를 따랐는지 알 수 없다.

## 검증 통과 1건당 비용·토큰·시간

저장소 루트에서 [집계 도구](../../tools/evaluation/verified-cost.ts)를 실행한다. [합성 예제](../../tools/evaluation/verified-cost.fixture.ts)는 메모리 안에 평가 기록을 만들며 네트워크와 모델을 사용하지 않는다. 금액, 토큰, 시간, 커밋과 모델은 모두 예시다. 실제 성능이나 청구액을 나타내지 않는다.

```sh
node tools/evaluation/verified-cost.ts --fixture
node --test tools/evaluation/verified-cost.test.ts
```

`source: "synthetic"`인 예제의 holdout은 4건이다. 한 건은 재시도 후, 다른 한 건은 보완 후 통과했다. 나머지 두 건 중 하나는 오답을 제출했고 하나는 실행에 실패했다. **모델 시도 6회의 비용과 토큰, 사례 4건의 경과 시간을 각각 합산해 통과한 2건으로 나눈다.**

| holdout | 모델 비용(USD) | 입력 + 출력 토큰 | 경과 시간 |
| --- | ---: | ---: | ---: |
| 전체 `totals` | 0.21 | 2,310 | 14,000 ms |
| 통과 1건당 `perVerified` | 0.105 | 1,155 | 7,000 ms |

별도 calibration의 취소 1건은 0.07달러, 770토큰, 9,000ms다. 통과가 0건이면 합계는 남기고 `perVerified`의 세 값은 모두 `null`로 둔다.

### 저장된 평가 집계하기

1. [비교 조건](#비교-조건-고정하기)에 따라 `workspace`에 평가할 프로젝트와 전체 `baseCommit`을 지정한다. 모든 조건에 같은 관리형 모델과 고정 추론 수준을 쓴다. 예를 들어 `"choice": {"modelProfile":"model-a","reasoning":{"mode":"fixed","level":"high"}}`로 맞춘다. 정답은 실행 전에 `brief.expected`에 정한다.
2. [기존 평가 명령](#조건-비교하기)의 `--out` 보고서, 실행에 쓴 suite 원본과 해당 작업공간을 보관한다. 실제 모델은 승인받은 공급자에 한해 사람이 시작하거나 명시적으로 승인하고 끝까지 지켜본다. **실모델 실행은 CI에서 제외한다.**
3. 작업 사본과 실행 기록을 정리하기 전에 아래 명령에 suite 파일, 원본 보고서, Corral 작업공간 루트 순서로 경로를 준다. 저장소 루트에서 평가했다면 마지막 인수는 `.`이다. 평가 시 `--workspace`를 지정했다면 같은 경로를 쓴다. 집계는 작업공간의 `.corral-state/corral.db`를 읽기 전용으로 열며 모델을 호출하지 않는다.

```sh
node tools/evaluation/verified-cost.ts suite.json report.json .
```

각 행은 suite 순서의 조건 번호(`variant`, 1부터 시작)와 `phase`별 집계다. 지시문·조건·반복 번호 조합이 누락되거나 중복되면 중단한다. 모든 회차의 기준 커밋, 모델과 추론 수준, 권한과 실행 한도를 확인하고 조건별 도구와 하네스를 고정한다. 같은 실험을 재현할 때는 `baseCommit`, `suiteSha256`, `modelSha256`(공급자와 모델 ID), `effort`, `runtimeSha256`, `conditionsSha256`을 대조한다.

- `verified`는 사용자 개입 없이 `succeeded`로 끝나고 전달한 최종 답이 `expected`와 일치하며 `quality.finalCorrect`가 참인 사례 수다. 한 사례는 한 번만 센다. 후보 답변, 정답 미지정, 오답과 실패는 분모에 넣지 않는다. 파일 변경이나 외부 검사 통과 여부는 별도로 확인한다.
- `attempts`는 각 요청의 첫 회차부터 마지막 보완까지 저장된 모델 시도 수다. 실패, 취소, 재시도를 포함한다. 비용은 시도별 `costUsd`의 합이며 추정 가격을 사용한 건수는 `estimatedCosts`다. 정액제나 가격 미상인 시도가 하나라도 있으면 비용은 `null`이다. 토큰은 보고된 입력과 출력의 합이다. 캐시와 추론 토큰을 다시 더하지 않는다. 시간은 대기와 보완을 포함한 사례별 `wallMs`를 한 번씩 더한다.
- 시도 기록이 빠지거나 계측이 불완전하면 `incompleteCases`와 `modelCalls`를 확인한다. 이때 비용과 토큰은 `null`이다. 입력·출력 토큰이나 시간이 누락되면 해당 지표도 `null`이다. `--demo`로 실행해 공급자와 모델 ID가 없으면 `modelSha256`도 `null`이다.

원본 보고서와 DB에는 비공개 내용이 남을 수 있다. 공유할 때는 집계 JSON과 공개 가능한 suite, 모델명, 실행 조건, Corral 소스 커밋을 검토해 함께 제공한다. `source: "recorded"`는 저장된 실행 기록을 읽었다는 뜻이다. 로컬 고정 응답을 쓴 경우 이를 따로 밝힌다.

## 로컬 하네스 평가

검증 스킬을 평가할 때 [사례 다섯 건](../../tools/evaluation/verification-cases.json)을 평가 요청의 `fixtures`에 넣을 수 있다. 필요한 호출과 불필요한 호출은 calibration에서, 일부 검사 누락·이전 버전의 통과·근거 없는 완료 보고는 holdout에서 확인한다. [고정 응답 테스트](../../apps/server/test/skill-quality.test.ts)는 스킬 전달 여부와 답변의 정확성을 따로 집계하는지 확인한다. 실제 모델이 스킬을 적절히 선택하고 따르는지는 별도로 평가한다.

저장소 루트에서 실행한다. 두 실험 모두 유료 모델을 호출하지 않는다. 모델의 실제 품질을 판단할 때는 [비교 조건](#비교-조건-고정하기)을 고정한다.

### 다섯 비교군 SDK fixture

```sh
node tools/evaluation/personal-harness.ts /tmp/corral-personal-harness-report.json
pnpm exec vitest run packages/cli/test/harness-comparison.test.ts
```

실제 SDK와 고정 응답을 주는 로컬 공급자로 기본 조건, 필수 스킬, 결정적 검사, 검토와 수정, Pi 코딩 도구를 비교한다. 각 조건의 calibration과 holdout은 같은 fixture 커밋에서 만든 별도 작업 사본을 쓴다. 보고서의 `baseCommit`은 fixture의 기준점이고 `sourceCommit`과 `workingTreeDirty`는 Corral 소스의 상태다. 10건의 실행 결과로 도구 호출과 계측이 의도대로 작동하는지 확인한다.

### 편집 도구 비교

Corral이 제공하는 `read_hashline`과 `edit_hashline`은 이 실험의 외부 실행 파일이 없어도 동작한다. 아래 명령은 전체 쓰기, Pi edit, 외부 `pi-edit`를 같은 Corral broker에서 비교할 때만 사용한다.

[oh-my-pi의 고정 커밋](https://github.com/can1357/oh-my-pi/tree/647f9fa5dfae227d48a9588251f1a8439811e0e2)의 `pi-edit` 18.11.3과 Rust `nightly-2026-10-06`을 쓴다. 원본 MIT 라이선스는 해당 저장소의 LICENSE에 있다. [Rust 어댑터](../../tools/evaluation/hashline-driver.rs)는 원본의 `HashlineEngine.stage`를 호출한다.

소스와 빌드할 코드를 먼저 검토한다. CLI는 지정한 실행 파일을 셸 없이 실행하며 따로 내려받거나 빌드하지 않는다. 일반 CI는 대체 변환기와 실제 Corral broker를 사용한다.

```sh
source_dir=$(mktemp -d)
git clone https://github.com/can1357/oh-my-pi "$source_dir"
git -C "$source_dir" checkout --detach 647f9fa5dfae227d48a9588251f1a8439811e0e2
mkdir -p "$source_dir/crates/pi-edit/examples"
cp tools/evaluation/hashline-driver.rs "$source_dir/crates/pi-edit/examples/corral_fixture.rs"
cargo +nightly-2026-10-06 build --manifest-path "$source_dir/Cargo.toml" -p pi-edit --example corral_fixture --locked --target-dir "$source_dir/target"
pnpm corral eval examples/eval/coding-tools.json --hashline-binary "$source_dir/target/debug/examples/corral_fixture" --out /tmp/corral-coding-tools-report.json
```

각 방법은 같은 바이트로 시작하는 별도 Git 작업 사본을 쓴다. 어댑터는 임시 `fixture.txt`에서 읽은 태그로 `{tag}`를 바꿔 변경을 계산한다. 보고서에는 원본 커밋, 실행 파일 해시와 최종 내용 해시가 남는다.

- 일반 사례에서 `correct`는 편집을 적용해 기대한 바이트를 만들었는지 나타낸다. 읽은 뒤 외부 변경을 넣은 사례에서는 그 편집을 거절하고 외부 변경을 보존해야 참이다.
- CLI는 결과에 `error`가 있으면 1을 반환한다. 거절이나 `correct: false`만으로는 실패하지 않는다. 예컨대 Pi edit가 중복 문자열의 위치를 특정할 수 없어 거절할 때는 실제 파일도 확인한다.
- 전체 쓰기는 완성된 정답을 입력받는다. `argumentBytes`는 JSON 인자의 바이트 수이고 Hashline 태그 자리는 네 글자로 계산한다. 시간에는 외부 프로세스를 시작하는 비용도 들어간다. 이 수치로 실제 모델의 편집 성공률이나 토큰 절감량을 추산하지 않는다.

## 회의 판정 분류기 비교

[로컬 판정](../../packages/local-intelligence/src/meeting/selector.ts)은 EmbeddingGemma 2를 고정하고 한국어·영어 합성 자료로 768차원 분류 벡터에 적용할 가중치만 학습한다. 모델 파일의 SHA-256이 일치할 때만 사용한다. 한글을 포함한 입력에는 한국어 가중치를 쓰고, 한자·가나 없이 연속된 영문자가 있는 입력에는 영어 가중치를 쓴다. 이는 언어 추정 규칙이므로 다른 라틴 문자 언어와 혼합 언어는 별도로 평가해야 한다. 발언 원문과 학습용 벡터는 제품에 넣지 않는다.

- [실시간 정리](../../packages/local-intelligence/src/meeting/notes.ts)는 언어별 다항 로지스틱 회귀로 여섯 동작을 분류한다. 발언 묶음·마지막 답·사용자 질문의 벡터, 발언자 관계와 질문·수치 표지를 함께 쓴다. 영어에는 두 발언의 유사도와 수치 변경도 반영한다. 영어 동작·대안 분류는 기본 학습 자료로 구한 계수 25%와 재진술·이견을 보강한 자료로 구한 계수 75%를 합쳐 저장한다. 결정판이 비어 있을 때는 [공용 제안 분류기](../../packages/local-intelligence/src/meeting/proposal.json)가 한 사람의 제안을 보고·이견·복수 대안으로 잘못 분류했는지 확인한다. 수치 유무에 따라 별도로 학습한 계수를 선택한다. 서로 다른 두 사람이 같은 단위로 다른 값을 제시하면 두 발언이 비슷한 제안인지도 확인한다. 임계값은 주제별 5겹 교차 검증에서 제안이 아닌 문장의 최고 점수보다 높게 둔다.
- 확인 질문용 계수는 기존 수치를 참조한 사례에서 보류와 미확인 사실을 구분하도록 학습했다. 이미 적힌 수치의 기준일이나 조건을 묻는 경우와 같은 단위의 새 값을 보고하는 경우를 구분한다.
- [공통 중복 규칙](../specs/features/meeting-decisions.md) 뒤에 남은 발언은 의미·동작 분포·수치·카드 종류를 반영한 선형 분류기로 비교한다. 한국어의 경계 사례에서는 수치 앞뒤 구간의 의미를 따로 비교한다. 영어에서 미확인 사실과 단독 발언이 같은 수치 하나를 공유하면 [영어 중복 분류기](../../packages/local-intelligence/src/meeting/secretary-en.json)가 의미 유사도, 공통 단어와 순서, 부정어와 확인 요청을 비교한다. 은닉층 하나에 tanh 유닛 8개를 사용하며, 새 보고를 생략하는 오류에 세 배의 가중치를 두고 주제별 6겹 교차 검증으로 비교한다.
- 한국어에서 합의로 분류된 다자 발언은 먼저 일반 합의 검사를 거쳐 제안·지지가 성립하지 않는 거짓 합의를 걸러 낸다. 두 언어 모두 서로 다른 두 사람이 한 번씩 말한 경우에는 첫 발언·마지막 발언의 원소곱과 절댓값 차이를 포함한 대안 비교기와 차이 구간(diff-span)·방향 반전·대조 주어 검사를 거쳐 경쟁 제안을 `decisionPoints`로 되돌린다.
- [응답자 선택](../../packages/local-intelligence/src/meeting/participant-ko.json)은 역할·이력 유사도(예산 내에서 역할과 발언 비교에 `query`/`document` 보정 결합)와 발언자 전환 의도를 분리해 일반 주제 질문에 대한 간섭을 줄인다. 한국어 3분류 균형 로지스틱 회귀(일반 주제·직전 발언자 계속·다른 사람)는 768차원 벡터와 한국어 호칭·부정·최초 발언자 문법 표지를 함께 쓰고, 마진은 학습 분할 내부의 주제별 5겹 교차 검증에서만 보정한다. [영어 분류기](../../packages/local-intelligence/src/meeting/participant-en.json)는 일반 주제, 직전 발언자, 다른 사람, 마무리 발언을 구분한다.
- 한국어의 긴 마무리 발언은 선형 분류기와 복문 마지막 문장 검사를 함께 사용한다. 질문, 요청, 발언 넘김이 섞인 문장은 감사 인사만으로 종료하지 않고 확실한 마무리 발언에서만 `needsReply: 0`을 반환한다.
- 벡터에 곱하는 계수는 행마다 별도 배율을 둔 부호 있는 16비트 정수로 저장한다. 기존 예시 방식과 학습한 판정, 연결한 채팅 모델과 전용 모델을 비교할 때 같은 발언과 결정판, 후보를 사용한다. 주제별로 학습·개발·평가 분할을 분리하고 조건을 고정한 뒤 새 발언으로 평가한다. 실제 모델이 가상의 상황에 맞춰 작성한 답변은 합성 평가로 보고한다.

자동 정리는 여섯 동작 일치율과 함께 불필요한 호출, 필요한 정리 누락과 잘못된 합의 판정을 구분한다. 같은 발언과 결정판을 재생한 비교와 참가자가 실시간으로 생성한 발언을 구분한다. 공통 규칙으로 생략한 건수, 실제 모델 호출, 판정 결과와 출처 검사를 통과한 카드를 따로 센다. 발언은 같고 발언자나 결정판 수치만 바꾼 쌍도 비교한다. 응답자 선택에서는 답변이 필요한 경우와 마무리 발언을 따로 보고한다. 외부 호출이 실패해 로컬로 대체한 결과를 외부 모델의 정답으로 세지 않는다.

먼저 `pnpm --filter @corral/local-intelligence build:helper`로 실행 파일을 빌드한다. 이미 설치한 로컬 모델로 [발언자](../../packages/local-intelligence/test/engine.live.test.ts)와 [자동 정리](../../apps/server/test/meeting-judge.test.ts)의 회귀 사례를 확인하려면 설치 루트를 `CORRAL_LOCAL_AI_DIR`에 지정한다. 이 검사는 외부 모델을 호출하지 않는다.

```sh
CORRAL_LOCAL_AI_LIVE=1 pnpm exec vitest run packages/local-intelligence/test/engine.live.test.ts apps/server/test/meeting-judge.test.ts --maxWorkers=1
```

## 실제 회의 기록에 라벨 붙이기

자신이 열람할 수 있는 작업공간의 회의 기록만 사용한다. 원문과 라벨, 임베딩은 Git 작업 트리 밖에 두고 공유 페이지에도 올리지 않는다. [회의 선택기 평가](../specs/features/transparent-context.md#회의-선택기-평가)에서 데이터 분할과 판정 기준, 결과 보고 원칙을 확인한다.

### 항목 추출

저장소 루트에서 실행한다. 다른 작업공간을 읽으려면 `--workspace`에 그 경로를 지정한다.

```sh
gold="$HOME/.local/share/corral-training/gold"
node tools/local-intelligence/gold/extract.ts --workspace "$PWD" --out "$gold"
```

- [추출기](../../tools/local-intelligence/gold/extract.ts)는 작업공간의 `.corral-state/corral.db`를 읽기 전용으로 열고 통계만 출력한다. 같은 입력과 `--seed`에서 같은 표본을 만든다.
- 매번 `items.jsonl`을 덮어쓴다. 다른 표본을 만들 때는 라벨이 섞이지 않게 새 디렉터리를 쓴다.
- 출력 디렉터리나 `items.jsonl`이 Git 작업 트리 안에 있으면 추출을 거부한다. 심볼릭 링크가 있으면 실제 저장 위치도 확인한다. 디렉터리 권한은 `0700`, 작성한 파일 권한은 `0600`으로 설정한다. 알려진 키·토큰·이메일과 홈 경로를 가려도 대화 내용은 남는다.

### 판정과 재개

```sh
node tools/local-intelligence/gold/label.ts "$gold"
```

터미널에 표시된 주소를 브라우저에서 연다. 기본값은 `http://127.0.0.1:4179/`다. 다른 포트를 쓰려면 디렉터리 뒤에 포트 번호를 붙인다. 서버는 모든 요청의 Host를 확인하고 GET 이외의 요청은 Origin도 확인한다.

1. 메시지와 앞선 발언, 참가자 역할을 보고 답할 사람을 고른다. 판단하기 어려우면 **모호함**을 선택한다. 화면에는 데이터 분할, 출처, 재판정 여부와 모델 예측이 보이지 않는다.
2. 수신자를 직접 고른 `mention` 발언은 그 선택을 라벨로 쓴다. 직접 `@`를 입력한 `mention`과 답글은 추출에서 뺀다. 직접 선택한 수신자가 없는 항목 중 10%를 올림해 다른 ID로 다시 제시한다.
3. 판정과 취소는 `labels.jsonl`에 차례대로 추가된다. 중단 후 같은 디렉터리로 [판정 도구](../../tools/local-intelligence/gold/label.ts)를 다시 실행하면 미판정 항목부터 이어진다.
4. 별도로 수집한 모델 판정은 `labels.<모델 ID>.jsonl`에 `{id, label, at, rater}` 형태로 저장한다. 사람의 판정과 섞거나, 이전 답을 볼 수 있는 모델의 두 번째 답을 독립 재판정으로 세지 않는다.

결과에는 표본의 언어, 참여자 수와 작업 범위를 함께 적는다. 추출과 라벨링 도구는 `node --test tools/local-intelligence/gold/*.test.ts`로 점검한다.
