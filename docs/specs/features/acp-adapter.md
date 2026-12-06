# ACP 공급자와 파일 접근

## Codex 읽기 전용 검토

호스트가 명시적으로 연결한 검토·반증 역할만 Codex ACP v1 stdio로 실행한다. 나머지 역할은 기존 어댑터를 사용한다. 검토 대상은 호스트가 고정한 파일 바이트의 읽기 전용 사본이다. 호스트의 작업 폴더와 홈은 프로세스에 제공하지 않는다. 격리를 준비할 수 없거나 쓰기를 요청하면 실행을 거절한다.

외부 에이전트의 물리 모델 요청 본문·공급자 비용·호출별 permit은 미관측이다. 요청 및 Proof Brief에서 “External agent unobserved area”로 구분한다. 보고된 턴 사용량만 원래 시도에 기록하고 미보고 값은 null이다. 취소는 session/cancel, 표준 입력 종료, 소유 프로세스 그룹 종료 확인을 거친다. Coordinator가 실행 결과를 확정한다.

로컬 호스트는 `ServerOptions.acpReviewer`에 역할 ID, 실행 시점의 고정 Git tree에서 복사할 상대 경로 목록 snapshotPaths, Node 실행 파일과 `codexRuntime`을 연결한다. `acpEntry`는 `@agentclientprotocol/codex-acp@2.13.0/dist/index.js`, `codexBinary`는 호환되는 Codex 실행 파일이다. 호스트는 이 두 파일만 런타임 입력으로 추가한다. Linux의 bubblewrap 격리를 요구하며, 공급자 키를 명시한 실행만 공급자 네트워크를 사용한다. Pi 하네스가 필수인 역할에는 이 바인딩을 사용할 수 없다.

## 공급자 등록과 무모델 진단

`ACP_PRESETS`는 Codex ACP (`codex-acp`), Claude Code ACP (`claude-agent-acp`), Antigravity ACP (`agy acp`)의 실행 명령을 각각 `codex-acp`, `claude-code-acp`, `agy-acp` ID로 제공한다. 호스트는 사용자 지정 ID와 명령을 등록할 수 있다. 실행 파일은 절대 경로나 PATH에서 찾는 파일명이며 인자는 NUL 없는 문자열 배열이다. 셸 명령줄을 해석하지 않는다. 프리셋에는 쓰기 검증 기록이 없다.

`probeAcpAgent`는 실행 파일과 Linux bubblewrap 격리를 확인하고 네트워크와 호스트 홈 없이 ACP v1 `initialize`만 호출한다. 인증, 세션 생성, 프롬프트 전송은 하지 않는다. 실행 파일을 찾을 수 없으면 `not_found`, 격리를 준비할 수 없으면 `isolation_unavailable`, 잘못된 응답·시간 초과·비정상 종료는 `handshake_failed`, 다른 프로토콜 버전은 `unsupported_version`이다. 정상 초기화와 종료를 확인하면 `ready`를 반환한다.

표준 ACP의 `clientCapabilities.fs.writeTextFile`은 클라이언트 기능이다. 에이전트의 중개 쓰기 선언은 Corral 확장 `agentCapabilities._meta["corral/brokeredWrite"]`의 `{ method: "fs/write_text_file", directFilesystem: false }`로 전달한다. 선언이 없으면 `read_only`이다. 직접 파일 접근을 사용하거나 선언이 불완전하거나 검증 기록이 현재 `agentInfo.version`과 일치하지 않으면 `write_denied`이다. 호스트가 해당 등록 명령에 대해 독립적으로 확인한 `writeCheckPassed: { version, checkedAt }`과 완전한 선언이 함께 있어야 `brokered_write`이다. 진단 자체는 검증 기록을 발급하지 않는다. 호스트는 명령이나 런타임 변경 시 기록을 폐기한다.

## 중개 쓰기 세션

`acpWriter`는 호스트의 명시적인 `mode: "brokered-write"`와 등록된 검증 기록을 요구한다. 둘 중 하나라도 없으면 프로세스를 시작하기 전에 `CAPABILITY_DENIED`로 거절한다. 호스트가 제공하는 `acquireWriter`로 정규화한 단일 worktreeRoot의 배타적 쓰기 임대를 먼저 얻는다. 다른 작성자가 있으면 자식 프로세스를 시작하지 않고 `WRITER_CONFLICT`로 거절한다. 실행할 프로세스에서 초기화를 다시 수행해 현재 버전과 중개 쓰기 선언을 확인한 후에만 세션을 연다. 확인 실패는 `CAPABILITY_DENIED`이다.

프로세스는 쓰기 가능한 호스트 작업 폴더를 마운트하지 않는다. 활성 세션의 `fs/write_text_file`만 파일 브로커가 실행한다. 어댑터는 고정한 worktreeRoot와 경로를 확인하고, 동일한 시도·워크트리에 바인딩한 호스트의 `invokeTool({ name: "write_file", args: { path, text } })`을 통해서만 일반 파일을 수정·생성한다. 호스트의 도구 권한, 효과 기록, 커밋 시점의 경로·revision 검사를 적용한다. 브로커 응답을 잃어 효과를 확정할 수 없으면 불확실한 작업으로 기록하고 임대를 유지한다. 범위 밖 절대 경로, 경로 요소 `..`, NUL, 심볼릭 링크 대상과 링크인 상위 폴더, Git 메타데이터 접근을 거절한다. 중복 요청, 세션 불일치, 취소 또는 턴 종료 뒤의 요청도 거절한다. 각 허용·거절 결과는 구조화한 감사 콜백에 기록한다. 파일 내용이나 호스트 절대 경로는 감사 기록에 넣지 않는다.

정상 종료는 턴 응답, 진행 중 파일 작업의 완료, 프로세스 그룹 종료를 확인한 후에만 임대를 해제한다. 취소는 `session/cancel`, 표준 입력 종료, 프로세스 그룹 종료 확인 순서로 처리한다. 확인할 수 없으면 `terminationMode: "unconfirmed"`, `writeState: "uncertain"`으로 보고하고 임대를 유지한다. 턴 실패, 연결 단절, 시간 초과에도 호스트가 모든 쓰기 결과와 프로세스 그룹 종료를 확인하면 writeState는 clean이며 임대를 해제한다. 호스트 쓰기 결과를 잃거나 그룹 종료가 미확인이면 uncertain이다. 단절된 세션을 닫은 뒤에도 이미 호출한 호스트 쓰기의 응답이 대기 중이면 미확인 상태로 보고하고 임대를 유지한다. 호스트는 작업 효과와 프로세스 종료를 확인한 뒤 종료된 실행의 불확실한 임대를 명시적으로 조정할 수 있다. 외부 턴 사용량은 읽기 전용 검토와 동일하게 관측한 값만 보고한다.

## 서버 등록과 실행

`/api/v1/external-agents`에서 GET은 등록 목록과 프리셋을 읽고 POST는 에이전트를 등록한다. `/:agentId`에서 PATCH와 DELETE로 수정·삭제하고 POST `/:agentId/check`로 무모델 진단을 실행한다. 쓰기 검증은 호스트의 ServerOptions.externalAgentWriteCheck가 명령과 버전에 대해 제공한다. 공개 API에서 이를 발급하거나 직접 설정할 수 없다.

AgentRole.externalAgentId가 있으면 접수 시 실제 역할의 등록, ready 상태, live 모드와 권한을 검사하고 실행 시 재확인한다. 쓰기에는 신뢰한 Paddock과 검증된 중개 쓰기 권한이 필요하며 Pi 하네스를 함께 사용할 수 없다. 등록이나 접수 바인딩이 없거나 검사가 실패하면 실행을 거절한다. Pi로 대체하지 않는다.

등록 에이전트는 기본적으로 네트워크 없는 sandbox에서 실행한다. 격리된 빈 HOME과 읽기 전용으로 바인딩한 실행 파일을 사용하며 --share-net을 전달하지 않는다. 공급자 네트워크나 전용 런타임은 소유자가 ServerOptions에서 별도로 연결한 공급자 바인딩에서만 사용한다. 읽기 전용 전체 tree는 일반 파일 최대 4,096개, 합계 32 MiB, 파일당 8 MiB로 제한하며 초과하면 개수·바이트와 한도를 알린다.

서버의 비공개 acp/writers/<runId> 파일은 실행 시도를 식별하며, acp/writes.jsonl에는 중개 쓰기 감사 기록이 남는다. 재시작해도 미확인 임대는 유지된다. 호스트 조정은 종료된 실행만 대상으로 하며 해당 표식과 작업 폴더 예약을 정리한다. 대기 중이거나 실행 중인 시도는 조정할 수 없다. 쓰기 턴의 기본 제한 시간은 120초이며 WriterBinding.turnTimeoutMs로 설정할 수 있다.
