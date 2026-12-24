# 기능 명세: 밖에서 읽기 (CLI와 MCP)

- 상태: implemented
- 비목표: 요청과 답변의 원문 제공, 원격 접속. 요청 보내기와 검사 실행은 [밖에서 맡기기](external-work.md)가 정한다.

## 사용자 관측 동작

터미널과 다른 코딩 에이전트가 Corral 작업 공간의 실행을 읽는다. 사람은 `corral runs`, `corral status`, `corral proof`를 쓰고, 에이전트는 `corral mcp`를 stdio MCP 서버로 등록해 같은 자료를 받는다. 두 길은 같은 조회 함수를 쓴다.

작업 공간의 기록을 읽기 전용으로 직접 연다. 그래서 Studio가 꺼져 있어도 읽을 수 있고, Studio를 다시 시작해도 등록한 연결을 다시 맺지 않는다. 읽기는 Run, 승인, 사용량을 바꾸지 않고 모델을 부르지 않는다.

같은 작업 공간의 Studio가 켜져 있으면 결과에 그 실행을 여는 Studio 주소가 있다. 꺼져 있으면 주소가 없다.

데스크톱 앱에서 `corral` 명령을 PATH에 추가했으면 설정의 **앱 정보**에 MCP 명령을 복사하는 버튼이 있다. 복사한 명령에는 앱의 작업 공간 경로가 들어 있다.

## 계약

| 명령 | MCP 도구 | 결과 |
|---|---|---|
| `corral runs [--session <id>] [--status <status>] [--limit <n>]` | `list_runs` | 최근 실행부터. 기본 20개, 최대 100개. 곁질문의 실행은 뺀다. |
| `corral status <run-id> [--wait] [--timeout <seconds>]` | `run_status` (`waitSeconds`) | 실행 하나의 상태와 그 실행이 돌린 검사 |
| `corral proof <run-id> [--db <path>]` | `run_brief` | 공개용 [Proof Brief](proof-brief.md) |

모든 명령은 `--workspace <dir>`로 작업 공간을 고르고 기본은 현재 폴더다. `--json`은 MCP 도구와 같은 값을 낸다.

- **실행의 값.** `runId, status, needsPerson, startedAt, sessionId, projectId, round`와 Studio가 켜져 있을 때의 `url`이다. `needsPerson`은 끝나지 않은 실행이 승인이나 질문의 답을 기다린다는 뜻이다. 검사는 `name, state, verdict, tree`다.
- **내보내지 않는 것.** 요청·답변·대화 제목·검사 출력·명령·로컬 경로는 결과에 없다. Brief는 공개용 투영만 돌려준다. 원문은 Studio에서 본다.
- **기다리기.** 실행이 끝나거나 사람을 기다리면 돌아온다. CLI의 기본 한도는 600초다. MCP의 한 번은 최대 50초이고, 시간이 다 되면 그때의 상태를 돌려주므로 에이전트가 다시 부른다. 기다림을 그만두어도 실행은 계속된다.
- **종료 코드.** `--wait`는 성공 0, 실패·취소·중단 1, 사람이 필요함 3, 시간이 다 됨 4다. 그 밖의 읽기는 읽었으면 0, 읽지 못했으면 1이다.
- **Brief.** 공개용 Brief는 Studio가 대화의 Brief를 읽을 때 기록된다. 그 대화의 가장 최근 실행을 물었고 Studio가 켜져 있으면 먼저 Studio에 현재 Brief를 읽게 한다. 그 밖에는 저장된 기록을 돌려주고, 기록이 없으면 없다고 말한다. `--db`를 주면 그 파일의 기록만 읽는다.
- **MCP.** 줄마다 JSON-RPC 메시지 하나를 주고받는다. stdout에는 그 메시지만 쓴다. 이 명세의 도구는 모두 읽기 전용으로 표시한다. 같은 서버에 [작업을 맡기는 도구](external-work.md#계약)도 있다. 잘못된 인자, 없는 실행, 읽지 못한 작업 공간은 `isError` 결과로 답하고 서버는 계속 돈다. 기다리는 동안에도 다른 요청에 답한다. `notifications/cancelled`는 그 호출의 기다림을 끝낸다. stdin이 닫히면 끝난다.

## 수용 시나리오

```gherkin
Given Studio가 꺼진 작업 공간에 끝난 실행이 있다
When 에이전트가 list_runs와 run_status를 부른다
Then 상태와 검사 판정을 받고 url은 없다
And 데이터베이스는 바뀌지 않는다

Given 실행이 승인을 기다린다
When corral status <run-id> --wait를 실행한다
Then 기다리지 않고 needsPerson으로 돌아오며 종료 코드는 3이다

Given run_status가 끝나지 않은 실행을 기다린다
When 에이전트가 ping을 보내고 그 호출을 취소한다
Then ping에 바로 답하고, 취소한 호출은 답하지 않으며 실행은 계속된다

Given 요청에 사람만 볼 글이 있다
When 밖에서 어떤 조회든 부른다
Then 그 글과 대화 제목은 결과에 없다
```

## 보안·성능·접근성

작업 공간의 파일을 읽을 수 있는 같은 사용자 계정만 쓸 수 있고 포트를 열지 않는다. Studio의 접속 정보는 결과와 오류에 넣지 않는다. 오류는 정해진 문장만 쓰고 내부 경로나 스택을 싣지 않는다. 외부 에이전트는 받은 값을 제 모델 공급자에게 보낼 수 있으므로 공개용 값만 준다. 에이전트가 직접 맡긴 작업의 답변은 [밖에서 맡기기](external-work.md#계약)를 따른다.
