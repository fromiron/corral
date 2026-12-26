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
- `skill_quality`이면 `baseline`에 `prompt_only`, `core_skills`, `design_skills`, `specialist_skills` 중 하나 이상을 중복 없이 더한다. 이 비교만 `repetitions`를 받는다. 기본 1회, 최대 10회이고 지시문 수 × 조건 수 × 반복 수는 500 이하다.
- 모델, 권한, 도구와 실행 한도를 고정한다. 파일 변경을 비교한다면 미리 연결하고 신뢰한 프로젝트의 `projectId`와 로컬에 있는 전체 커밋 해시 `baseCommit`을 최상위 `workspace`에 넣는다. 각 실행은 지정한 커밋에서 새 세션과 워크트리로 시작한다. 미커밋 변경은 들어가지 않고 지정 커밋이 없으면 실패한다. 보고서의 실제 기준 커밋과 결과를 확인한 뒤 Studio에서 작업 사본을 정리한다.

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

## 결과 읽기

조정에 쓴 `calibration` 과제는 최종 평가용 `holdout`에 재사용하지 않는다. `phase`를 생략하면 `holdout`이다. 두 단계의 결과는 분리한다.

- `expected`는 `exact`와 `text`로 전문을 대조하거나, `includes`와 `all`로 모든 문자열을 확인하거나, `json`과 `value`로 JSON 값을 비교한다. 정답 조건이 없으면 품질은 미측정(`null`)이다.
- 최종 정답률의 분모에는 정답 조건이 있는 모든 실행이 들어간다. 결과를 전달하지 못한 실행도 포함한다. 성공 처리한 오답은 잘못된 통과다. 사용자 개입 없이 정답 후보를 내고도 `needs_revision`으로 멈추면 불필요한 반려다.
- 모델 요청 재시도, 실행 재시작, 보완 회차와 사용자 개입은 따로 본다. `metricsComplete`와 `null` 값을 확인한다. 누락된 계측을 0으로 간주하지 않는다.
- 그룹 이름만으로 스킬 사용을 판단할 수 없다. 하네스 해시와 실행한 도구를 확인한다. `brief.skillExpectation`에 `required`와 `forbidden` 목록을 넣으면 모델에 전달된 스킬에서 누락과 금지 항목을 집계한다. 전달 여부만으로 지시를 따랐는지 알 수 없다.

## 로컬 하네스 평가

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

[로컬 판정](../../packages/local-intelligence/src/meeting/selector.ts)은 EmbeddingGemma 2를 그대로 둔다. 분류용 768차원 벡터에 적용할 가중치만 한국어 합성 자료로 학습했다. 모델 파일의 SHA-256이 일치할 때만 사용한다. 발언 원문과 학습용 벡터는 제품에 넣지 않는다.

- [실시간 정리](../../packages/local-intelligence/src/meeting/notes.ts)는 중복을 제외한 395건으로 여섯 동작을 구분하는 다항 로지스틱 회귀를 학습했다. 발언 묶음과 마지막 답의 벡터, 첫 발언자와 마지막 발언자의 관계를 쓴다. 결정판이 있는 265건으로 기존 항목과의 중복을 따로 학습했다. 두 학습 집합은 108건을 공유한다.
- 확인 질문용 계수는 첫 집합에 102건을 더해 같은 방법으로 학습한 보류와 미확인 사실의 점수 차이다. 마지막 답의 숫자와 물음표를 추가로 반영한다. 이미 적힌 수치의 기준일을 묻는 경우와 같은 단위의 새 값을 보고하는 경우를 구분한다.
- 중복 판정은 같은 수치가 하나씩 나온 단독 발언과 카드에서 수치 앞뒤의 표현이 일치하는지도 본다. 이 보정은 96개 주제 256건으로 학습해 주제별 5겹 교차 검증을 거쳤다. 수치가 같아도 대상이나 변화 방향이 다르면 새 사실일 수 있다. 중복으로 걸러진 발언은 다시 검토하기 어렵기 때문에 새 보고를 놓치는 경우의 학습 손실을 불필요한 호출의 네 배로 두었다.
- 서로 다른 두 사람이 한 번씩 말했을 때는 합의로 분류한 내용을 다시 확인한다. 두 제안의 의미 유사도, 끝부분의 표현과 수치 변화를 반영한다. 122개 주제 298건을 주제별 5겹 교차 검증으로 나눠 기존 지지를 대안으로 잘못 바꾸는 비율을 학습 자료 안에서 2% 이하로 맞췄다. 세 사람 이상이 말한 경우에는 첫 발언에 대한 지지 사이에 다른 답변이 끼어들 수 있어 이 보정을 적용하지 않는다.
- [응답자 선택](../../packages/local-intelligence/src/meeting/participant-ko.json)은 20개 주제의 질문 300건에서 적합한 후보와 다른 후보를 짝지어 비교했다. 후보 수에 관계없이 질문별 가중치는 같다. 후보를 서로 바꿔 양쪽 방향으로 학습하고 주제별로 나눠 검증했다.
- 응답자 전환은 같은 질문 벡터를 다시 쓴다. 중복을 뺀 질문 400건을 일반 주제 100건, 마지막 발언자에게 이어 묻는 경우 150건, 다른 사람에게 묻는 경우 150건으로 나눠 다항 로지스틱 회귀를 학습했다. 주제별 5겹 교차 검증에서 두 요청 각각의 1위와 2위 점수 차이를 기준으로 삼았다. 차이가 작으면 역할과 발언에 따른 기존 순위를 따른다. 발언 순서만 바꾼 쌍과 다른 예시를 요청하는 경우도 검증한다.
- 벡터에 곱하는 계수는 행마다 별도 배율을 둔 부호 있는 16비트 정수로 저장한다. 기존 예시 방식과 학습한 판정, 연결한 채팅 모델과 전용 모델을 비교할 때 같은 발언과 결정판, 후보를 사용한다. 주제별로 조정용과 평가용을 나누고 조건을 고정한 뒤 새 발언으로 평가한다. 실제 모델이 가상의 상황에 맞춰 작성한 답변은 합성 평가로 보고한다.

자동 정리는 여섯 동작 일치율과 함께 불필요한 호출, 필요한 정리 누락과 잘못된 합의 판정을 구분한다. 판정 결과와 실제로 출처 검사를 통과한 카드는 따로 센다. 발언은 같고 발언자나 결정판 수치만 바꾼 쌍도 비교한다. 응답자 선택에서는 답변이 필요한 경우와 마무리 발언을 따로 보고한다. 외부 호출이 실패해 로컬로 대체한 결과를 외부 모델의 정답으로 세지 않는다.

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
- 도구는 Git 작업 트리 안의 경로를 거부하고 디렉터리 권한을 `0700`, 작성한 파일 권한을 `0600`으로 설정한다. 알려진 키·토큰·이메일과 홈 경로를 가려도 대화 내용은 남는다.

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
