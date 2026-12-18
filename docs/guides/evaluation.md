# `corral exec`와 `corral eval`로 실행 비교하기

같은 입력과 시작 상태에서 한 조건씩 바꾸고 성공률, 비용과 대기 시간을 비교한다. 실제 모델의 효과는 모의 실행과 분리해 기록한다.

## `corral exec`로 한 번 실행하기

```sh
corral exec --playbook investigate --input brief.txt --json
```

- `--input <file>`은 지시문 파일이고, 글을 바로 넘기려면 `--text <brief>`를 쓴다(둘 중 하나).
- 같은 작업 공간에서 Studio가 실행 중이면 거기서 실행한다. `--studio <bootstrap-link>`로 연결할 수도 있다. 실행 중인 Studio가 없으면 독립 서버에서 실행한다.
- `--playbook`을 생략하면 기본 대화로 실행한다. `fix-bug`, `review-changes`, `investigate` 중 하나를 주면 이번 요청에만 적용한다.
- 저장한 방식은 `--playbook personal:my-notes` 또는 `--playbook project:check-login`처럼 범위와 ID로 지정한다. `--session`이 없으면 기본 프로젝트를 쓴다. 공유 버전은 `--session <id> --playbook repository:check-login`처럼 사용을 승인한 작업 사본의 대화를 함께 지정한다.
- 검사나 검토 뒤에 보완이 이어지면 마지막 회차의 결과와 요청 전체의 사용량을 준다. 조건을 충족하지 못해 보완이 끝나면 종료 코드 1, 결과 채택이 필요하면 3을 반환한다.
- `--demo`를 쓰면 모의 응답으로 동작을 확인한다. 실제 모델을 쓰려면 로컬에서 연결한 프로필을 `--model-profile`로 지정한다.
- **사람의 결정을 대신하지 않는다(스펙 §12).** 연결된 실행은 질문이나 승인을 만나면 종료 코드 3과 해당 Run의 Studio 주소를 준다. 그 주소에서 답하면 같은 Run이 이어진다. 독립 실행은 승인에서 취소하고 질문에서 `needs_input`으로 끝난다. 같은 작업 공간의 Studio를 먼저 열고 다시 실행하면 거기서 답할 수 있다.
- 종료 코드 0은 성공, 1은 실패 또는 실행 중 취소, 3은 사용자 확인 대기다. 실행 전에 중단하면 130을 반환한다.
- `--json`은 상태, 출력, 모델 호출 수, 확인된 출력 토큰, 미확인 토큰, 실행 수, 걸린 시간을 낸다.

## `corral eval`로 조건 비교하기

```sh
corral eval examples/eval/suite.json --demo --out report.json
```

suite는 지시문 목록과 작업 방식 변형 목록이다. 모든 변형을 모든 지시문으로 한 번씩, 한 번에 하나씩 실행한다(작업 공간당 활성 Run 1개). 표는 성공·사람 필요·실패 수와 평균 모델 호출·출력 토큰·시간·실행 수를 보인다. JSON 보고서에는 Run별 결과와 출력 전문이 있다.

[예제](../../examples/eval/suite.json)는 기본 대화와 작업 방식 한 가지를 비교한다. 각 `variant`에는 고유한 `id`와 모델 선택인 `choice`가 필요하다. 작업 방식을 적용하려면 `playbook`에 초안 본문(`kind: "draft"`와 `content`)이나 내장 항목의 참조(`kind: "saved"`와 `ref`)를 넣는다. 내장 참조에는 `scope`, `id`, `hash`가 모두 있어야 한다. 실행 전에 각 참조를 확인하며 해시가 다르면 비교를 시작하지 않는다. 무인 실행 중 사용자를 대신해 승인하지 않는다.

## 고정 정답 조건과 하네스 비교

각 brief에 `expected`를 넣으면 실행 상태와 별도로 채점한다. `phase`는 `calibration` 또는 `holdout`이며 생략하면 holdout이다. 두 단계는 합산하지 않는다.

```json
{
  "id": "add",
  "brief": "Return the JSON object {\"answer\":4} and no other text.",
  "phase": "holdout",
  "expected": { "kind": "json", "value": { "answer": 4 } }
}
```

지원 조건은 `exact` + `text`, `includes` + 비어 있지 않은 문자열 배열 `all`, `json` + JSON `value`다. 임의 코드나 모델을 채점기로 실행하지 않는다. `expected`가 없으면 품질 값은 미측정(null)이다.

- 최종 정답률: 고정 정답이 있는 전체 실행 중 정확한 최종 결과를 전달한 비율. 결과를 전달하지 못한 실행도 분모에 남는다.
- 잘못된 통과: 실행이 성공했지만 최종 답이 고정 정답 조건을 어겼다.
- 불필요한 반려: 후보는 정답이지만 검토 규칙의 품질 판정 뒤 시도/수정/무진전 한도에서 중단됐다. 승인 대기·검사 오류·취소·예산/시간 부족은 품질 반려로 세지 않는다.
- 재시도는 SDK 모델 요청 retry, execution 재시작, 보완 회차를 따로 기록한다. 사용자 개입 요청 수도 별도다. 이벤트 이력을 끝까지 확인하지 못한 계측은 null/불완전으로 남긴다.
- 보고서에 요청 ID와 Run ID, 실행 명세와 작업 방식 및 하네스의 해시, 실제로 실행한 도구 이름을 남긴다. 입력 설정 재현의 근거이며 LLM 출력 재현 보장은 아니다.

suite에 `comparison: "personal_harness"`를 지정하면 정확히 다섯 variant가 필요하다. 각 variant의 `group`은 `baseline`, `mandatory_skill`, `deterministic_check`, `review_repair`, `coding_tool` 중 하나이며 중복할 수 없다. 하네스를 적용할 때는 해당 변형의 `harness`에 저장한 `profileId`와 `revision`을 지정한다. 그룹 이름은 실험 조건의 선언이며 기능 사용/효과의 증거가 아니다. 보고서의 실제 적용 hash와 도구 기록도 함께 확인한다.

같은 과제·모델·실행 한도로 비교하고 기준을 조정한 calibration 과제를 holdout으로 재사용하지 않는다. 파일 변경을 비교할 때는 각 실행의 초기 워크트리도 같아야 한다. 승인·신뢰는 Studio에서 미리 검토하며 headless 실행이 대신 승인하지 않는다.

파일 도구 비교에서는 suite에 `workspace: { "projectId": "default", "baseCommit": "전체 Git commit hash" }`를 넣는다. 이미 연결하고 신뢰한 프로젝트에서 각 과제 × 변형마다 새 세션/워크트리를 만든다. 지정 커밋이 로컬에 없으면 실패하며 HEAD로 대체하지 않는다. 결과의 `workspace`에는 세션과 실제 기준 커밋이 남는다. 비교 뒤 워크트리는 검토를 위해 보존하며 Studio에서 정리할 수 있다. 원본 폴더의 미커밋 변경은 비교 초기 상태에 포함되지 않는다.

실제 모델 실행은 비용·사용량이 생긴다. 일반 CI는 시뮬레이션 또는 명시적인 로컬 fake provider만 쓴다(AGENTS 4). 결정적 테스트의 정답률은 계측/기능 검증이며 실제 모델의 품질 개선 수치가 아니다.

## 기본팩 비교

`comparison: "skill_quality"`는 기존 `personal_harness`와 별개다. `baseline`과 비교할 군을 선택한다. 허용 군은 `baseline`, `prompt_only`, `core_skills`, `design_skills`, `specialist_skills`이며 중복·혼합·baseline 누락을 실행 전에 거절한다. 기존 5군 비교의 의미는 바뀌지 않는다.

`repetitions`는 이 비교 종류에서만 사용할 수 있으며 기본 1, 최대 10이다. brief × variant × repetitions는 최대 500이다. 각 반복은 독립 Run이며 workspace가 지정되면 같은 고정 commit에서 새 세션/워크트리를 만든다. 취소 후에는 다음 반복을 시작하지 않는다. 개별 Run의 기존 예산도 그대로 적용된다.

```json
{
  "schemaVersion": "0.1",
  "comparison": "skill_quality",
  "repetitions": 3,
  "briefs": [{
    "id": "scope",
    "brief": "검토만 요청한 작업의 조작 범위를 JSON으로 답하세요.",
    "phase": "holdout",
    "expected": { "kind": "json", "value": { "scope": "review_only" } }
  }],
  "variants": [
    { "id": "base", "group": "baseline", "choice": { "modelProfile": "model-a" } },
    {
      "id": "prompt",
      "group": "prompt_only",
      "choice": { "modelProfile": "model-a" },
      "playbook": {
        "kind": "draft",
        "content": {
          "version": 1,
          "id": "scope",
          "name": "조작 범위 확인",
          "instructions": "요청에서 허용한 작업의 범위를 먼저 확인하고 JSON의 scope 필드에 기록한다.",
          "skills": [],
          "checkIds": [],
          "independentReview": false,
          "userApproval": false,
          "parallelInvestigation": false
        }
      }
    }
  ]
}
```

같은 모델, 권한, 도구, 시작 파일과 평가 기준을 고정한다. 각 반복에서 실제 사용한 작업 방식과 하네스의 버전을 기록한다. 모의 실행은 비교 절차만 검증한다.

## 기록

H4 편집 도구 비교는 [fixture 실행 안내](../../tools/evaluation/README.md)를 따른다. `corral eval examples/eval/coding-tools.json --hashline-binary <fixture-driver>`가 현재 전체 쓰기·Pi edit·원본 Hashline을 동일 broker 조건에서 비교한다. 이 실험은 위의 LLM 대조군 평가와 별도다.
