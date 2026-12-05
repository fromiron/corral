# 외부 읽기 전용 검토

호스트가 명시적으로 연결한 검토·반증 역할만 Codex ACP v1 stdio로 실행한다. 나머지 역할은 기존 어댑터를 사용한다. 검토 대상은 호스트가 고정한 파일 바이트의 읽기 전용 사본이다. 호스트의 작업 폴더와 홈은 프로세스에 제공하지 않는다. 격리를 준비할 수 없거나 쓰기를 요청하면 실행을 거절한다.

외부 에이전트의 물리 모델 요청 본문·공급자 비용·호출별 permit은 미관측이다. 요청 및 Proof Brief에서 “External agent unobserved area”로 구분한다. 보고된 턴 사용량만 원래 시도에 기록하고 미보고 값은 null이다. 취소는 session/cancel, 표준 입력 종료, 소유 프로세스 그룹 종료 확인을 거친다. Coordinator가 실행 결과를 확정한다.

로컬 호스트는 `ServerOptions.acpReviewer`에 역할 ID, 실행 시점의 고정 Git tree에서 복사할 상대 경로 목록 snapshotPaths, Node 실행 파일과 `codexRuntime`을 연결한다. `acpEntry`는 `@agentclientprotocol/codex-acp@2.13.0/dist/index.js`, `codexBinary`는 호환되는 Codex 실행 파일이다. 호스트는 이 두 파일만 런타임 입력으로 추가한다. Linux의 bubblewrap 격리를 요구하며, 공급자 키를 명시한 실행만 공급자 네트워크를 사용한다. Pi 하네스가 필수인 역할에는 이 바인딩을 사용할 수 없다.
