# 기능 명세: 명령 한 번에 비밀 값 전달

- 상태: accepted
- 비목표: 영구 자격 증명 보관, 채팅·헤드리스 답변 파일을 통한 전달, 모델에 값 반환

## 사용자 관측 동작

비밀 환경 변수를 요구하는 명령은 컴포저의 지금 필요한 것 또는 확인 필요의 응답 대기에 승인 카드 하나로 나타난다. 일반 명령을 자동 허용하거나 실행 전체에 허용한 경우에도 사람은 이 명령 한 번에 대해 전달 또는 거절을 고른다. 카드에는 모델이 쓴 사유와 호스트가 확인한 명령·셸·상대 작업 경로·변수 이름이 따로 보인다. 명령이 값을 읽을 수 있다는 점을 입력 전에 알린다.

## 계약

- `run_command.requiredSecretEnvVars`에는 중복 없는 환경 변수 이름 1~4개가 온다. 이름은 `^[A-Z_][A-Z0-9_]*$`에 맞아야 하고 PATH, LD_PRELOAD, DYLD_ 접두사, NODE_OPTIONS, HOME, SHELL은 사용할 수 없다. 프로젝트가 `allowedSecretEnvVars`를 선언하면 그 목록 안에서만 고른다.
- Coordinator는 호스트가 계획한 명령에 요청 ID, 호스트, Run, 실행 단위, 시도, 효과, 작업 ID, WorkspaceRef, 사본 세대, 계획 지문, 슬롯, revision을 묶는다. 권한 정책의 거부는 그대로 적용한다.
- 인증된 Studio가 origin·CSRF 검사를 거쳐 `POST /api/v1/runs/:runId/secret-responses`로 응답한다. 전달은 요청한 슬롯마다 NUL을 포함하지 않는 비어 있지 않은 한 줄 값을 요구한다. 거절에는 값이 없다. 일반 승인·질문 응답으로 이 명령을 실행할 수 없다.
- 하나의 `approval.requested`가 승인을 열고 `tool.purpose=secret`과 `secretRequest`를 싣는다. 표시할 요청은 실행 projection의 `approvals[requestId].secretRequest`에서 읽는다. 요청의 revision은 1이며, 다른 계획은 새 요청 ID가 필요하다. 세션 사본의 세대는 1부터 시작한다. 사본 없이 원본 폴더에서 실행하면 세대는 0이고 계획은 원본 바인딩과 폴더 식별자를 함께 확인한다.
- 접수 receipt에는 requestId, envSlots, outcome(provided/declined), injected가 남는다. 접수 때 injected는 false다. 호스트가 자식 프로세스를 시작한 뒤 `secret.injected` 이벤트를 기록한다. 접수 결과는 `receipt.secretResponse`, 최신 주입 상태는 `approvals[requestId].secretResponse`로 읽는다. 같은 commandId의 재전송은 처음 receipt를 돌려준다.
- 값은 호스트 메모리에만 둔다. 호스트는 spawn 직전 시도와 계획·대상·세대를 재검증하고 해당 자식의 환경에 한 번만 값을 넘긴다. 취소, 시도 교체, 5분 만료, revision 충돌, 재시작 시 남은 값을 폐기한다. 무효화된 요청에 대한 새 응답은 REVISION_CONFLICT다.

## 수용 시나리오

- 자동 허용 또는 실행 전체 허용 환경에서도 이 카드가 한 번 뜬다. 거절하면 명령이 시작되지 않는다.
- 값 하나만 출력하는 명령도 표준 출력·오류, 출력 바이트 수와 해시, 포트 후보, 출력에서 만든 아티팩트를 남기지 않는다. 실행 결과는 종료 코드와 정리 확인으로 읽는다.
- 접수 후 대상이 바뀌면 실행하지 않는다. 접수 기록을 남길 수 없어도 실행하지 않는다. 반복 제출은 주입을 반복하지 않는다.

## 보안·성능·접근성

값은 질문 답변, 자격 증명 파일, 이벤트, 검색, export, 컴포저 초안, 진단 로그, 런타임 중복 판정 키에 들어가지 않는다. 출력 억제는 바이트 집계와 해싱 전에 적용한다. 입력은 슬롯별 이름이 있는 암호 필드로 보이고 표시 전환 상태를 읽을 수 있다. Enter와 Escape는 결정을 보내지 않는다. 제출·닫기·카드 해제 때 입력을 비운다.
