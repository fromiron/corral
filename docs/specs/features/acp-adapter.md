# ACP 공급자와 파일 접근

## Codex 읽기 전용 검토

호스트가 명시적으로 연결한 검토·반증 역할만 Codex ACP v1 stdio로 실행한다. 나머지 역할은 기존 어댑터를 사용한다. 검토 대상은 호스트가 고정한 파일 바이트의 읽기 전용 사본이다. 호스트의 작업 폴더와 홈은 프로세스에 제공하지 않는다. 격리를 준비할 수 없거나 쓰기를 요청하면 실행을 거절한다.

외부 에이전트의 물리 모델 요청 본문·공급자 비용·호출별 permit은 미관측이다. 요청 및 Proof Brief에서 “External agent unobserved area”로 구분한다. 보고된 턴 사용량만 원래 시도에 기록하고 미보고 값은 null이다. 취소는 session/cancel, 표준 입력 종료, 소유 프로세스 그룹 종료 확인을 거친다. Coordinator가 실행 결과를 확정한다.

외부 에이전트로 실행 주체를 바꾸는 다음 Run은 [공급자 인계](provider-handoff-import.md#공급자-인계)의 글을 새 ACP 세션의 프롬프트로 받는다. 이전 외부 에이전트의 세션이나 미관측 상태는 가져오지 않는다.

로컬 호스트는 `ServerOptions.acpReviewer`에 역할 ID, 실행 시점의 고정 Git tree에서 복사할 상대 경로 목록 snapshotPaths, Node 실행 파일과 `codexRuntime`을 연결한다. `acpEntry`는 `@agentclientprotocol/codex-acp@2.13.0/dist/index.js`, `codexBinary`는 호환되는 Codex 실행 파일이다. 호스트는 이 두 파일만 런타임 입력으로 추가한다. Linux의 bubblewrap 격리를 요구하며, 공급자 키를 명시한 실행만 공급자 네트워크를 사용한다. Pi 하네스가 필수인 역할에는 이 바인딩을 사용할 수 없다. 이 호스트 바인딩 검토는 역할 모델 프로필의 모델을 Codex 설정과 `session/set_config_option`의 `model`로 보낸다.

## 공급자 등록과 무모델 진단

`ACP_PRESETS`는 Codex ACP (`codex-acp`), Claude Code ACP (`claude-agent-acp`), Antigravity ACP (`agy acp`)의 실행 명령을 각각 `codex-acp`, `claude-code-acp`, `agy-acp` ID로 제공한다. 호스트는 사용자 지정 ID와 명령을 등록할 수 있다. 실행 파일은 절대 경로나 PATH에서 찾는 파일명이며 인자는 NUL 없는 문자열 배열이다. 셸 명령줄을 해석하지 않는다. 프리셋에는 쓰기 검증 기록이 없다.

`probeAcpAgent`는 실행 파일과 Linux bubblewrap 격리를 확인하고 네트워크와 호스트 홈 없이 ACP v1 `initialize`만 호출한다. 인증, 세션 생성, 프롬프트 전송은 하지 않는다. 실행 파일을 찾을 수 없으면 `not_found`, 격리를 준비할 수 없으면 `isolation_unavailable`, 잘못된 응답·시간 초과·비정상 종료는 `handshake_failed`, 다른 프로토콜 버전은 `unsupported_version`이다. 정상 초기화와 종료를 확인하면 `ready`를 반환한다. `initialize` 응답의 `authMethods`가 비어 있지 않으면 로그인 방법을 알린 것(`advertised`), 비어 있거나 없으면 `none`으로 기록한다. 진단은 인증하지 않으므로 로그인됐는지는 알지 못한다.

표준 ACP의 `clientCapabilities.fs.writeTextFile`은 클라이언트 기능이다. 에이전트의 중개 쓰기 선언은 Corral 확장 `agentCapabilities._meta["corral/brokeredWrite"]`의 `{ method: "fs/write_text_file", directFilesystem: false }`로 전달한다. 선언이 없으면 `read_only`이다. 직접 파일 접근을 사용하거나 선언이 불완전하거나 검증 기록이 현재 `agentInfo.version`과 일치하지 않으면 `write_denied`이다. 호스트가 해당 등록 명령에 대해 독립적으로 확인한 `writeCheckPassed: { version, checkedAt }`과 완전한 선언이 함께 있어야 `brokered_write`이다. 진단 자체는 검증 기록을 발급하지 않는다. 호스트는 명령이나 런타임 변경 시 기록을 폐기한다.

## 모델 목록 탐색

`discoverAcpCatalog`는 사람이 시작할 때만 실행하는, 진단과 다른 작업이다. 버리는 세션 하나를 열어 에이전트가 보고하는 모델과 설정 선택지를 읽는다. 인증(`authenticate`), 프롬프트, 파일 쓰기, 쓰기 검증 기록의 발급·변경은 하지 않는다.

1. 실행 파일과 격리를 진단과 같이 확인하고 `initialize`로 ACP v1과 `agentInfo.version`을 읽는다. 에이전트가 `initialize`를 거절하거나 잘못 답하면 `handshake_failed`다.
2. `session/new`를 보낸다. 오류 코드 `-32000`(auth_required)으로 거절하면 `auth_required`, 다른 거절은 `session_refused`로 끝낸다. 거절은 에이전트가 JSON-RPC 오류(정수 코드)로 답한 것이다. 연결이 끊기거나 프로세스가 끝나 응답을 받지 못하면(`ECONNRESET` 같은 전송 오류 포함), `initialize`를 포함한 어느 단계에서든 `connection_lost`로 끝낸다.
3. 응답의 `configOptions`에서 `id`가 `model`이거나 `category`가 `model`인 select 선택지가 모델 목록이다(묶음은 펼친다). 없으면 `unsupported`이고, 그 세션의 다른 선택지만 기본값으로 기록한다. 모델 선택지는 값 200개까지, 다른 선택지는 값이 64개 이하인 것만 읽는다.
4. 처음 선택된 모델의 다른 선택지(추론 수준 등)는 `session/new` 응답과, 장벽까지 받은 그 세션의 `config_option_update` 알림 중 마지막 것에서 읽는다. 응답과 같은 묶음으로 와 응답보다 먼저 처리된 그 세션의 알림도 포함한다. 다른 모델마다 `session/set_config_option`으로 그 모델을 고른다. 그 응답의 현재 모델이 고른 모델이어야 그 모델을 확인한 것으로 보며, 그 뒤 장벽까지 받은 알림 중 같은 모델을 가리키는 마지막 알림이 있으면 그 알림의 선택지를, 없으면 응답의 선택지를 기록한다. 장벽은 그 세션의 알림이 100ms 동안 오지 않으면 넘어간다. 2초 안에 조용해지지 않거나 한 번에 받은 알림이 64개를 넘으면 순서를 확정하지 못한 것이므로, 기록은 하되 그 모델에 `options_incomplete` 경고를 남긴다. 요청이 거절되거나 응답의 현재 모델이 고른 모델이 아니면 그 모델의 선택지는 비워 두고 `option_probe_failed` 경고를 남긴다. 경고는 버리지 않는다. 모델을 고르는 요청이 연결 끊김이나 시간 초과로 끝나면 남은 모델은 고르지 않고, 5의 되돌리기를 시도한 뒤 그 실패(`connection_lost`나 `handshake_failed`)로 끝낸다. 부분 목록은 기록하지 않으므로 이전에 보고된 목록이 그대로 남는다.
5. 다른 모델을 한 번이라도 고르려 했으면(목록에 다른 모델이 하나뿐이어도) 처음 모델로 되돌린다. 되돌리지 못하면 `restore_failed` 경고를 남긴다. 되돌리는 요청이 연결 끊김이나 시간 초과로 끝나면 탐색도 그 실패(`connection_lost`나 `handshake_failed`)로 끝나며 이 경고를 싣고, 이전에 보고된 목록은 그대로 남는다. 그 뒤 표준 입력을 닫고 프로세스 그룹 종료를 확인하며, 확인하지 못하거나 종료 처리 자체가 오류로 끝나면 `teardown_unconfirmed` 경고를 남긴다. 실패로 끝난 탐색도 되돌리기·종료 경고를 결과에 싣는다.

모델당 선택지 16개를 넘는 항목과 200자를 넘는 문자열은 버린다. 요청 하나가 10초 안에 응답하지 않거나 에이전트가 읽을 수 없는 프레임(잘못된 JSON 등)을 보내면 어느 단계에서든 `handshake_failed`로 끝낸다.

기본 전송은 진단과 같은 격리(네트워크 없음, 빈 HOME, 읽기 전용 실행 파일)다. 로그인이나 네트워크가 필요한 에이전트는 이 격리에서 `auth_required`나 다른 실패로 끝난다. 소유자가 `ServerOptions.externalAgentCatalogProvider`로 등록 명령에 전송을 연결한 경우에만 그 전송으로 탐색한다. 이 바인딩은 탐색에만 쓰이고 검토·쓰기 실행의 격리를 바꾸지 않는다. 바인딩이 없는 명령은 기본 격리로 탐색하며, 실패해도 Pi나 다른 공급자로 대체하지 않는다.

## 중개 쓰기 세션

`acpWriter`는 호스트의 명시적인 `mode: "brokered-write"`와 등록된 검증 기록을 요구한다. 둘 중 하나라도 없으면 프로세스를 시작하기 전에 `CAPABILITY_DENIED`로 거절한다. 호스트가 제공하는 `acquireWriter`로 정규화한 단일 worktreeRoot의 배타적 쓰기 임대를 먼저 얻는다. 다른 작성자가 있으면 자식 프로세스를 시작하지 않고 `WRITER_CONFLICT`로 거절한다. 실행할 프로세스에서 초기화를 다시 수행해 현재 버전과 중개 쓰기 선언을 확인한 후에만 세션을 연다. 확인 실패는 `CAPABILITY_DENIED`이다.

프로세스는 쓰기 가능한 호스트 작업 폴더를 마운트하지 않는다. 활성 세션의 `fs/write_text_file`만 파일 브로커가 실행한다. 어댑터는 고정한 worktreeRoot와 경로를 확인하고, 동일한 시도·워크트리에 바인딩한 호스트의 `invokeTool({ name: "write_file", args: { path, text } })`을 통해서만 일반 파일을 수정·생성한다. 호스트의 도구 권한, 효과 기록, 커밋 시점의 경로·revision 검사를 적용한다. 브로커 응답을 잃어 효과를 확정할 수 없으면 불확실한 작업으로 기록하고 임대를 유지한다. 범위 밖 절대 경로, 경로 요소 `..`, NUL, 심볼릭 링크 대상과 링크인 상위 폴더, Git 메타데이터 접근을 거절한다. 중복 요청, 세션 불일치, 취소 또는 턴 종료 뒤의 요청도 거절한다. 각 허용·거절 결과는 구조화한 감사 콜백에 기록한다. 파일 내용이나 호스트 절대 경로는 감사 기록에 넣지 않는다.

정상 종료는 턴 응답, 진행 중 파일 작업의 완료, 프로세스 그룹 종료를 확인한 후에만 임대를 해제한다. 취소는 `session/cancel`, 표준 입력 종료, 프로세스 그룹 종료 확인 순서로 처리한다. 확인할 수 없으면 `terminationMode: "unconfirmed"`, `writeState: "uncertain"`으로 보고하고 임대를 유지한다. 턴 실패, 연결 단절, 시간 초과에도 호스트가 모든 쓰기 결과와 프로세스 그룹 종료를 확인하면 writeState는 clean이며 임대를 해제한다. 호스트 쓰기 결과를 잃거나 그룹 종료가 미확인이면 uncertain이다. 단절된 세션을 닫은 뒤에도 이미 호출한 호스트 쓰기의 응답이 대기 중이면 미확인 상태로 보고하고 임대를 유지한다. 호스트는 작업 효과와 프로세스 종료를 확인한 뒤 종료된 실행의 불확실한 임대를 명시적으로 조정할 수 있다. 외부 턴 사용량은 읽기 전용 검토와 동일하게 관측한 값만 보고한다.

## 서버 등록과 실행

`/api/v1/external-agents`에서 GET은 등록 목록과 프리셋을 읽고 POST는 에이전트를 등록한다. `/:agentId`에서 PATCH와 DELETE로 수정·삭제하고 POST `/:agentId/check`로 무모델 진단을 실행한다. 쓰기 검증은 호스트의 ServerOptions.externalAgentWriteCheck가 명령과 버전에 대해 제공한다. 공개 API에서 이를 발급하거나 직접 설정할 수 없다. POST `/:agentId/discover-catalog`로 모델 목록 탐색을 실행한다. 같은 캐시 키의 탐색은 한 번에 하나이며, 진행 중에 다시 요청하면 그 탐색 결과를 함께 기다린다. 결과를 받은 요청마다 자기 등록을 다시 읽어 명령이 그대로인지 확인하고, 자기 등록으로 응답을 만든다. 탐색은 등록(진단 상태, 접근 수준, 감지한 버전, 쓰기 검증 기록)을 바꾸지 않는다. 탐색 도중 그 에이전트의 명령이 바뀌거나 등록이 지워지면 그 요청은 `409 REVISION_CONFLICT`로 끝나고, 결과는 탐색한 명령의 캐시 키에만 남는다.

탐색 결과는 사용자 설정 디렉터리의 `external-agent-catalog-v1.json`(작업공간 밖)에 캐시 키별로 둔다. 캐시 키는 작업공간 루트, 해석한 실행 파일 경로, 인자, 공급자 바인딩 ID를 묶은 SHA-256 digest이므로, 다른 작업공간이나 PATH에서 같은 이름으로 해석한 다른 실행 파일, 다른 전송의 결과가 섞이지 않는다. 명령과 인자 원문은 파일에 없다. 이 형식으로 읽히지 않는 파일(명령 원문을 키로 쓰던 이전 형식 포함)은 처음 읽을 때 지운다. 쓰기는 잠금 파일로 순서를 맞추고 파일의 현재 내용에 그 항목만 합친다. 캐시에는 관측 시각, 에이전트 버전, 모델 ID·이름, 선택지 ID·이름·분류·값, 경고, 마지막 실패의 범주·시각·경고, Corral 실행에서 확인한 설정과 그 시각만 있다. 키, token, 응답 원문은 없다. 실패는 이전에 보고된 목록을 지우지 않는다. 서버 시작 때는 캐시를 읽기만 하고 외부 프로세스를 실행하지 않는다.

목록과 진단·탐색 응답은 에이전트마다 서로 다른 네 관측(`observed`)을 싣는다. 넷은 서로를 대신하지 않는다. 탐색이 성공해도 진단 상태는 그대로이고, 진단이 `ready`여도 로그인과 모델 목록은 관측하지 않은 것으로 남는다.

- `binary`: 진단 전은 `unknown`, 진단이 `not_found`면 `missing`, 그 밖의 진단 결과면 `found`.
- `auth`: 마지막 탐색이 세션을 열었으면 `accepted`, `auth_required`로 끝났으면 `required`, 그렇지 않고 진단이 로그인 방법을 보지 못했으면 `not_required`, 그 밖에는 `unknown`.
- `catalog`: `not_queried`·`reported`·`unsupported`·`failed`, 보고된 모델·선택지와 그 `observedAt`·`agentVersion`, `probeWarnings`, 마지막 실패, Corral 실행에서 확인한 설정. `failed`여도 이전에 보고된 목록과 그 관측 시각을 함께 싣는다.
- `runnable`: 진단 전은 `unknown`, 진단이 `ready`면 `ready`, 그 밖에는 `blocked`.

AgentRole.externalAgentId가 있으면 접수 시 실제 역할의 등록, ready 상태, live 모드와 권한을 검사하고 실행 시 재확인한다. 쓰기에는 신뢰한 Paddock과 검증된 중개 쓰기 권한이 필요하며 Pi 하네스를 함께 사용할 수 없다. 등록이나 접수 바인딩이 없거나 검사가 실패하면 실행을 거절한다. Pi로 대체하지 않는다. 외부 에이전트가 실행하는 역할의 모델 프로필은 Pi 실행에 쓰이지 않으므로, 그 프로필을 지금 쓸 수 없거나 설정에 없어도 접수와 편집기의 검사가 막지 않는다. 저장된 팀을 대화로 시작할 때도 같다. 같은 프로필을 외부 에이전트가 없는 역할이나 Pi가 실행하는 라우터의 선택자(그 역할의 프로필을 물려받는 경우 포함)도 쓰면 지금처럼 거절한다. 접수와 실행은 같은 역할 목록으로 라우터의 프로필을 정한다.

`AgentRole.externalAgentConfig`는 외부 에이전트가 실행하는 검토 역할의 ACP 세션 설정이다: `model`(`{ configId, value }`)과 선택인 `reasoning`(같은 형식). 두 `configId`는 같을 수 없고, 같으면 계약과 접수에서 거절한다. 등록된 외부 에이전트에는 역할의 모델 프로필 모델을 보내지 않으며 이 설정이 있을 때만 모델과 추론을 보낸다. 읽기 전용 검토는 `session/set_mode` 뒤에 model, reasoning 순서로 `session/set_config_option`을 보낸다. model의 `configId`는 `session/new`가 알린 모델 선택지(위 탐색 3의 기준)여야 하고, reasoning의 `configId`는 그때 알려진 `thought_level` 분류의 다른 선택지여야 한다. 아니면 보내지 않고 검토를 실패로 끝낸다. 응답의 `configOptions`에서 그 `configId`의 현재 값이 보낸 값일 때만 적용으로 보며, 응답이 실은 모델 선택지(위 탐색 3의 기준, 처음 보는 `id` 포함)와, 분류가 빠졌더라도 고른 model의 `configId`인 선택지는 모두 현재 값이 여전히 고른 모델이어야 한다. 적용을 확인하지 못하면 프롬프트를 보내지 않고 그 검토를 실패로 끝낸다. 확인한 설정은 캐시에 그 시각과 함께 Corral 실행에서 확인한 것으로 기록한다. 보고된 목록에 없는 값을 고른 역할도 접수하며, 에이전트가 거절하거나 확인하지 않으면 실행에서 실패한다. 설정이 있는 역할의 턴 사용량도 보고된 값만 기록하고 미관측 영역은 그대로다. 설정이 없는 역할의 동작은 바뀌지 않는다. 중개 쓰기 세션은 이 설정을 보내지 않으므로, 설정이 있는 쓰기 역할과 외부 에이전트가 없는 역할의 설정은 접수에서 `CAPABILITY_DENIED`로 거절한다.

등록 에이전트는 기본적으로 네트워크 없는 sandbox에서 실행한다. 격리된 빈 HOME과 읽기 전용으로 바인딩한 실행 파일을 사용하며 --share-net을 전달하지 않는다. 공급자 네트워크나 전용 런타임은 소유자가 ServerOptions에서 별도로 연결한 공급자 바인딩에서만 사용한다. 읽기 전용 전체 tree는 일반 파일 최대 4,096개, 합계 32 MiB, 파일당 8 MiB로 제한하며 초과하면 개수·바이트와 한도를 알린다.

서버의 비공개 acp/writers/<runId> 파일은 실행 시도를 식별하며, acp/writes.jsonl에는 중개 쓰기 감사 기록이 남는다. 재시작해도 미확인 임대는 유지된다. 호스트 조정은 종료된 실행만 대상으로 하며 해당 표식과 작업 폴더 예약을 정리한다. 대기 중이거나 실행 중인 시도는 조정할 수 없다. 쓰기 턴의 기본 제한 시간은 120초이며 WriterBinding.turnTimeoutMs로 설정할 수 있다.
