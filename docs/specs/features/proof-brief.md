# 기능 명세: Proof Brief

- 상태: accepted
- 비목표: 기준별 자동 판정, 모델이 제출한 관측 인증, Paddock 생성 시 캡처

## 사용자 관측 동작

세션의 Proof Brief는 Paddock의 시작 커밋 tree와 현재 작업 tree를 기준으로 검토, 검사, 시각 비교를 모은다. 각 근거에는 출처가 있다. 호스트가 확인한 불변 기록에는 `Observed · <short-sha>`, 내용이 바뀌었으면 `Stale`, 모델의 설명에는 `Agent summary`, 비교하지 못했으면 `Comparison unavailable`와 사유를 표시한다.

## 계약

- `criteria_matrix`는 현재 실행에서 적용된 버전의 기준 줄마다 검토 지적, 명시적으로 연결된 adversary 지적, 지적이 직접 참조한 검사 기록을 모은다. 나머지 검사는 별도로 싣는다. 최신 검토 판정은 전체에 한 번만 기록한다. 기준별 통과 열은 없다.
- `checks_compare`는 명령별로 두 tree에서 완료된 가장 최근 VerificationReport를 비교한다. 새 실패, 해결 순으로 앞에 둔다. 기록이 없는 쪽은 not_run이다.
- `visual_compare`는 신뢰한 프로젝트에 등록한 시나리오를 사람이 실행할 때만 만든다. 호스트는 두 tree를 각각 쓰기 가능한 일회용 사본에 풀고 각 서비스에 별도 loopback PORT를 준다. 같은 route, viewport, theme, readiness 조건에서 PNG를 찍어 크기가 같을 때 다른 픽셀의 비율을 계산한다. 시나리오나 서비스 정의를 바꾸면 시나리오 revision도 바뀐다.
- 시나리오가 없거나 브라우저, 기동, readiness, fixture, 정리 또는 원본 일치 여부를 확인할 수 없으면 해당 사유를 기록한다. 완료 전에는 한쪽 이미지도 내보내지 않는다. 재실행은 별도 불변 기록을 만든다.
- `criteria_matrix`에서 회의 결정으로 들어온 기준 줄은 원본 회의로 간다. 남은 이견이 없으면 회의 주소의 `item`에 그 항목 ID를, 있으면 이견 수를 보이고 `card`에 첫 이견 카드 ID를 실어 간다. 원본 회의가 지워졌으면 링크 없이 지우기 전 제목과 이견 수만 적는다.
- 추가 블록 형식은 data_chart, metric_compare, diagram_diff다. 모델이 작성한 내용은 호스트가 불변 출처에서 검증한 경우에만 관측으로 표시할 수 있다. 다이어그램 파일 연결은 해당 tree의 파일과 줄을 확인한 뒤 제공한다. 추가 블록은 세 블록 뒤에 순서대로 그리고, 연결된 파일은 그 대화의 문서 탭에서 그 줄로 연다.
- 외부 에이전트가 맡은 실행 단위는 추가 블록 뒤에 [ACP 어댑터](acp-adapter.md)의 미관측 구분으로 보인다.

## 수용 시나리오

- 검사가 성공했어도 어느 기준에 대한 검사인지 기록되지 않았으면 별도 검사 목록에 둔다.
- Head만 검사했으면 Base는 not_run이다. 비교 뒤 tree가 바뀌면 오래된 관측임을 표시한다.
- 두 서비스 중 하나의 종료를 확인하지 못하면 cleanup_unconfirmed이며 캡처 쌍을 공개하지 않는다.

## 보안·성능·접근성

캡처는 세션에 귀속한 불변 식별자로만 제공한다. 사본 경로와 명령 출력을 내보내지 않는다. 작업 중인 Paddock에 서비스를 띄우거나 캡처 동안 쓰기 잠금을 보유하지 않는다. 모든 상태는 글로 표현한다.

## HTTP

프로젝트 도구 설정의 `visualScenarios` 배열을 읽고 같은 설정 revision으로 저장하여 시나리오를 추가·수정·삭제한다. 서비스는 사본 안의 등록된 작업 경로에서 시작하여 `HOST=127.0.0.1`과 `PORT`를 사용한다. `GET /api/v1/sessions/:sessionId/proof-brief`는 시나리오별 마지막 시도의 결과를 모은다. Paddock이 없으면 404다. `POST /api/v1/sessions/:sessionId/proof-brief/capture`는 `{ scenarioId }`를 받아 해당 시나리오의 비교 블록을 돌려준다. 같은 세션에서 이미 캡처 중이면 409다. 요청 연결이 끊기면 진행 중인 캡처를 정리한다. 이미 저장된 PNG는 `GET /api/v1/sessions/:sessionId/proof-brief/captures/:captureId/image`에서만 읽는다.
