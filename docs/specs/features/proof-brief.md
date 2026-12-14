# 기능 명세: Proof Brief

- 상태: accepted
- 비목표: 기준별 자동 판정, 모델이 제출한 관측 인증, 워크트리 생성 시 캡처

## 사용자 관측 동작

세션의 Proof Brief는 워크트리의 시작 커밋 tree와 현재 작업 tree를 기준으로 검토, 검사, 시각 비교를 모은다. 각 근거에는 출처가 있다. 호스트가 확인한 불변 기록에는 `Observed · <short-sha>`, 내용이 바뀌었으면 `Stale`, 모델의 설명에는 `Agent summary`, 비교하지 못했으면 `Comparison unavailable`와 사유를 표시한다.

외부 에이전트의 미관측 근거 표시는 모델 요청·비용·호출별 허가 중 호스트가 확인할 수 없는 범위를 설명한다. 에이전트 이름이 있으면 그 이름을 읽어 준다. 호스트 계정의 파일 접근 범위는 [에이전트 선택 설정](./permission-surface.md)에서 안내한다.

## 계약

첫 줄은 확인한 실제 파일 변경을 요약한다. 검토 근거가 준비되지 않은 상태, 변경 있음, 원본 반영 계획이 준비됨, 같은 대상에 적용된 영수증을 구분한다. 검사·시각 비교·기준의 미설정은 중립적인 안내로 모으며, 실패나 근거 부족에는 각 기록의 사유를 붙인다. 워크트리의 현재 HEAD와 근거에 고정된 커밋은 각각의 출처를 표시한다. 두 값이 다르면 함께 보이고, tree만 있는 기록의 커밋은 미기록으로 남긴다.

변경 검토의 파일 쓰기 목록은 호스트 작업 ID가 같은 재전송만 합친다. 같은 파일의 서로 다른 쓰기와 뒤늦게 기록된 쓰기는 각각 원래 Run에 귀속한다. 실행 범위를 연 검토는 해당 범위의 쓰기만 표시한다.

검사 보고서에는 호스트가 검사 시작 시 확인한 소스 HEAD를 보존한다. 실제 검사한 파일은 보고서의 tree에 고정되며, 작업 사본의 미커밋 변경도 포함할 수 있다. 브리프는 해당 검사·리뷰 가이드·PR의 기록 출처를 커밋 옆에 밝힌다.

- `criteria_matrix`는 현재 실행에서 적용된 버전의 기준 줄마다 검토 지적, 명시적으로 연결된 adversary 지적, 지적이 직접 참조한 검사 기록을 모은다. 나머지 검사는 별도로 싣는다. 최신 검토 판정은 전체에 한 번만 기록한다. 기준별 통과 열은 없다.
- `checks_compare`는 명령별로 두 tree에서 완료된 가장 최근 VerificationReport를 비교한다. 새 실패, 해결 순으로 앞에 둔다. 기록이 없는 쪽은 not_run이다.
- `visual_compare`는 프로젝트에 등록한 시나리오를 사람이 실행할 때만 만든다. 호스트는 두 tree를 각각 쓰기 가능한 일회용 사본에 풀고 각 서비스에 별도 loopback PORT를 준다. 같은 route, viewport, theme, readiness 조건에서 PNG를 찍어 크기가 같을 때 다른 픽셀의 비율을 계산한다. 시나리오나 서비스 정의를 바꾸면 시나리오 revision도 바뀐다.
- 저장소가 제공한 시나리오는 양쪽 tree에서 풀리는 서비스 명령을 [공유 설정 검토](repo-config.md#checks-and-scenarios)에 함께 보인다. 검토가 필요한 쪽이 있으면 두 프로세스를 모두 시작하기 전에 검토를 받는다. 캡처 기록은 각 서비스가 실제 시작한 명령의 digest와 tree를 보인다.
- 시나리오가 없거나 브라우저, 기동, readiness, fixture, 정리 또는 원본 일치 여부를 확인할 수 없으면 해당 사유를 기록한다. 완료 전에는 한쪽 이미지도 내보내지 않는다. 재실행은 별도 불변 기록을 만든다.
- `criteria_matrix`와 개별 실행의 결과에 남은 회의 기준은 해당 실행의 인계 기록에서 읽는다. 원본 회의·인계 명령·결정 버전·작업 대화가 일치하고 항목 ID가 남아 있어야 한다. 같은 결정을 여러 번 넘겨도 다른 인계의 편집 문구를 고르지 않는다. 같은 대화의 포크는 물려받은 기록을 사용한다. 대응이 끊긴 새 기준은 연결하지 않는다.
- 비공개 브리프의 `criteriaSource`와 결과 묶음의 `criteria.source`는 연결된 회의의 ID, 제목, 삭제 여부, 선택한 항목 ID를 담는다. 실행 중 바뀐 문구에만 인계 당시 기준을 함께 제공한다. 원본 회의가 바뀌어도 당시 기준을 유지한다. 이 정보는 공개 증빙과 모델 요청에 추가하지 않는다.
- `criteria_matrix`에서 회의 결정으로 들어온 기준 줄은 원본 회의로 간다. 남은 이견이 없으면 회의 주소의 `item`에 그 항목 ID를, 있으면 이견 수를 보이고 `card`에 첫 이견 카드 ID를 실어 간다. 원본 회의가 지워졌으면 링크 없이 지우기 전 제목과 이견 수만 적는다.
- 추가 블록 형식은 data_chart, metric_compare, diagram_diff다. 모델이 작성한 내용은 호스트가 불변 출처에서 검증한 경우에만 관측으로 표시할 수 있다. 다이어그램 파일 연결은 해당 tree의 파일과 줄을 확인한 뒤 제공한다. 추가 블록은 세 블록 뒤에 순서대로 그리고, 연결된 파일은 그 대화의 문서 탭에서 그 줄로 연다.
- 외부 에이전트가 맡은 실행 단위는 추가 블록 뒤에 [ACP 어댑터](acp-adapter.md#관측)의 미관측 구분으로 보인다. 그 실행의 도구·명령·읽기는 에이전트 보고(`driver_reported`)이고 파일 쓰기는 끝 스냅숏의 관측이다.
- **세션 Brief 비교와 PR 비교.** 세션 Brief는 워크트리의 기준 tree(`base_tree`)에서 작업 tree까지를 견준다. [PR](pull-requests.md#계약)의 `## Proof Brief` 절([Corral 블록](pull-requests.md#corral-블록) 안에 있고 새 head마다 다시 그린다)과 캡처 첨부는 PR의 비교, 곧 고른 base 브랜치와 head 커밋의 merge base tree에서 head 커밋 tree까지에 묶인다. 두 비교의 tree가 같을 때만 그 절이 관측을 싣는다. 다르면 절은 `Stale`이고, 세션 Brief가 견주는 두 tree와 PR이 견주는 두 tree를 함께 적어 어느 비교가 다른지 말한다. 캡처 동의는 PR 저장소, base 브랜치, head 브랜치와 커밋, merge base 커밋과 두 tree를 함께 묶고, 어느 증빙이 이 비교의 것인지는 tree로 정한다. PR의 base를 바꾸면 그 비교에 묶인 절과 캡처 동의는 새 base로 다시 만들고, 앞의 base로 만든 동의는 쓰지 않는다. 리뷰 가이드는 세션 Brief의 비교에 묶이므로 PR의 base를 바꿔도 낡지 않는다.

[외부 PR 검토 세션](pull-requests.md#같은-저장소-pr-검토-세션)의 Brief와 가이드는 고정한 merge base tree에서 고정한 PR head tree까지 비교한다. 각 캡처 서비스를 시작하기 직전에 처음 승인된 세션·사본 세대·고정 head tree·설정 해시가 유효한지 확인한다. 작업 사본이 달라지거나 원격 head·base가 이동하면 낡음을 표시한다. 작업 사본이 고정한 head tree 그대로이고 원격만 이동했으면, 기록한 tree와 지금 tree를 말하지 않고 “GitHub의 PR이 바뀌었습니다. 최신 PR 커밋을 가져온 뒤 판단하세요.”를 판단 막대에 한 번 말하며, 낡음 표시의 설명도 같은 문장이다. Brief의 `reviewComparison`은 고정한 출처, 현재 작업 tree와 마지막으로 관측한 원격 head·base를 제공한다. 비교를 갱신해도 이전 가이드와 결정은 당시 비교의 기록으로 남는다. 판단 막대에는 “이 판단은 Corral에만 기록됩니다. GitHub에는 리뷰를 남기지 않습니다.”를 모든 너비에서 글로 표시하고, 원본 폴더 반영은 보이지 않는다.

PR Brief의 판단 요청은 화면에 표시한 사본 세대와 고정 비교(head 커밋, base 브랜치·커밋, merge base 커밋, 두 tree)를 보낸다. 호스트는 기록 직전에 이 값들을 현재 사본의 고정 비교와 대조한다. PR 갱신 뒤 앞선 화면의 판단이 도착하면 두 tree가 같아도 `REVISION_CONFLICT`를 반환하고 판단을 기록하지 않는다.

## 로그인한 로컬 앱 비교

- 일반 캡처는 로그인 상태를 쓰지 않는다. [테스트 로그인 저장](browser-tab.md#로컬-앱의-테스트-로그인)은 테스트용 로컬 앱에 한해 사람이 고른 Playwright `storageState`를 전용 프로필로 만든다. 로그인 상태는 두 트리에서 실행할 코드가 읽을 수 있다. 신뢰하는 코드와 테스트 계정만 사용한다. 외부 PR 검토 세션은 이 프로필을 쓰지 않는다.
- 프로필은 이 호스트의 작업 공간·프로젝트·세션·워크트리 바인딩 및 세대·시나리오 ID와 revision·서비스와 시나리오의 내용 지문·정확한 origin에 묶인다. 시나리오마다 한 프로필만 두며 새로 저장하면 ID가 바뀐다. 수명은 최대 24시간이고 선택한 쿠키가 먼저 만료되면 그때 끝난다. 사용자가 지우거나 세션이나 프로젝트를 삭제하면 프로필을 지운다. 저장은 Corral 설정의 사용자 전용 디렉터리에서 한다. 공유 `.corral/`과 프로젝트 설정에는 넣지 않는다. 디렉터리와 파일 권한은 각각 0700, 0600이며 Windows는 사용자의 앱 데이터 접근 권한을 따른다.
- 익명 비교의 origin은 `http://proof.test`다. 인증된 비교는 프로필에 고정된 origin을 두 격리 브라우저에서 그대로 사용한다. 호스트가 준비한 `http://proof.test`, 사람이 제어하는 관리형 미리보기의 `http://127.0.0.2:<port>`, 프로젝트 브라우저의 로컬 `http://127.0.0.1:<port>` 또는 `http://localhost:<port>`만 허용한다. 포트는 1024~65535다. 같은 호스트라도 포트가 다르면 다른 origin이다. 등록된 브라우저 fixture는 계속 독립된 익명 프로필을 쓰며 로그인 프로필을 자동으로 주고받지 않는다. HTTPS를 HTTP로 낮추거나 Secure를 끄지 않는다.
- 브라우저는 고정 origin의 요청만 전용 프록시로 보낸다. 원래 서비스 주소로 직접 연결하지 않는다. 프록시는 운영체제가 해당 자식 프로세스 그룹의 소유로 확인한 loopback 연결에만 요청을 전달한다. Linux에서는 /proc, Windows에서는 Job 소유자, macOS에서는 시스템 lsof가 반환한 프로세스 그룹과 양 끝 포트를 대조한다. 확인 실패 시 실행을 거부한다. Host는 실제 서비스 주소로 설정한다. 고정 origin과 일치하는 Origin과 Referer만 실제 주소로 옮기고 없는 헤더를 만들지 않는다. 다른 origin과 잘못된 리디렉션은 막는다. 프록시는 쿠키를 다른 사이트로 넓히지 않는다. 미리보기의 같은 서비스 리디렉션은 원래의 서비스 상대 경로를 보존한다. 등록된 익명 fixture의 자동 이동 금지는 유지한다.
- 저장 뒤 시각 비교에서 출처와 비교 대상을 확인하고 **로그인 상태로 캡처**를 따로 고른다. [캡처 요청](../../../packages/contracts/src/proof-brief.ts)의 `authState`에는 프로필 ID와 화면에 보인 두 tree만 담는다. 로그인 상태 본문을 HTTP, MCP, 명령 인자, 프롬프트, 환경 변수나 실행 기록에 넣지 않는다. 저장은 호스트 비공개 경로로만 한다. 세션의 인증된 로컬 조회는 프로필 ID·시나리오·origin·만료만 알려 준다. 해당 ID로 저장한 로그인을 지울 수 있다. 세대나 프로필이 바뀌었거나 만료되면 다시 로그인해야 한다. 익명 캡처로 대체하지 않는다.
- 각 tree와 화면 크기, 테마마다 원래 상태의 별도 사본으로 새 브라우저 문맥을 연다. 서비스 준비 조건과 함께 로그인 전용 문구를 확인한다. 인증 요청의 리디렉션, 401·403 응답, 경로 이탈, 만료나 선택한 로그인 값의 회전, 로그인 문구 소실은 인증 실패다. 캡처 직전과 직후 검사하며 한쪽만 성공하면 이미지와 픽셀 비교를 모두 버린다. 취소·정리·양쪽 서비스 실행 검토·소스 변경 확인은 익명 캡처와 같다.
- 인증 캡처의 각 쌍은 `private`이며 로그인용 문구와 상태 원문은 브리프에 넣지 않는다. 인증된 로컬 세션에서만 이미지를 읽을 수 있다. 브리프와 끝난 실행의 결과 묶음에서 모두 비공개 표시를 유지한다. 캡처를 기다리는 동안 사용자가 프로필을 지우거나 바꾸면, 이후의 브라우저 문맥에 그 값을 주입하거나 새 요청으로 전달하지 않는다. 이전 이미지가 있는 상태에서 인증 캡처를 시작하지 못하면 새 캡처가 실패했음을 알린다. 공개 브리프·내보내기·PR 증거 보고서와 [이미지 게시](pull-requests.md#캡처-게시)에는 비공개 쌍과 그 메타데이터를 넣지 않는다. 로그인한 비교의 관측을 익명 비교가 성공한 것처럼 보이지 않는다.

## 끝난 요청의 결과 묶음

인증된 로컬 조회 `GET /api/v1/sessions/:sessionId/runs/:runId/result-bundle`은 한 Run의 기록을 조합한다. 다음 요청이 끝나거나 같은 세션의 사본을 다시 만들어도 그쪽 자료로 채우지 않는다. Coordinator가 기록한 종료 상태가 없으면 409 `RUN_ALREADY_ACTIVE`, 그 세션의 Run이 아니면 404 `TARGET_NOT_FOUND`다. 종료 직후 진행 중인 끝 snapshot 기록을 기다릴 수 있다. 기록이 없으면 지금 폴더를 다시 찍어 과거 결과로 삼지 않는다.

| 필드 | 근거와 값 |
| --- | --- |
| `sessionId, runId, status` | 실행의 소속과 Coordinator projection의 종료 상태 `succeeded, failed, cancelled, interrupted`. 실패하거나 취소돼도 그동안 관측한 변경은 보인다. |
| `source` | 요청 당시의 `worktree, direct, pr_review, none`. Run 접수 때 고정한 대상(사본이면 WorkspaceTarget)과 계보에서 읽는다. 과거 기록으로 대상을 확인할 수 없으면 null이다. 사후에 워크트리가 생겼다는 이유로 직접 모드의 실행을 바꾸지 않는다. |
| `changes` | 워크트리 및 PR 검토는 `{kind:'snapshot',from,to,files:FileChangeView[]}`. 세션과 실행이 일치하는 시작·끝 snapshot을 기존 실행 범위 diff로 읽는다. 실행 구간 안에서 관측한 변화이며 같은 시간의 사람 편집도 들어갈 수 있다. 파일의 출처는 [변경 검토](../workbench.md#캡처한-컨텍스트와-대화-표시-밀도)와 같아서, 실행의 명령이 HEAD를 옮겨 들여온 위쪽 커밋의 경로는 `pulled_in`이다. 같은 두 tree의 빈 배열은 실제 변경 없음이다. 기록을 증명할 수 없으면 `{kind:'unavailable',reason:'no_workspace'\|'snapshot_missing'\|'copy_replaced'}`이다. 직접 모드는 그 Run의 명령이 비공개 저장소에 남긴 tree로 `{kind:'snapshot',from,to,files,partial}`이다. from은 첫 명령의 시작 tree, to는 정리가 확인된 마지막 명령의 끝 tree이고, 조회할 때 명령 기록에서 정한다. `partial[]`은 그 구간 밖의 파일 도구 쓰기다: 첫 명령이 시작하기 전에 쓴 경로는 그때의 앞 hash와, 마지막 명령이 끝난 뒤에 쓴 경로는 그때의 뒤 hash와 함께 `{path,at:'before_first_command'\|'after_last_command',hash}`로 싣는다. 직접 모드에서 구간을 정할 수 없으면 `unavailable`이고 reason은 `no_command`(명령이 없음), `git_unavailable`·`capture_limit`(복원점 없이 돈 명령이 있음, 처음 것의 까닭), `not_confirmed`(마지막 명령의 정리를 확인하지 못함)다. 비공개 저장소에서 그 tree를 읽을 수 없으면 `snapshot_missing`이다. 비공개 저장소는 `.corral`과 비밀 이름의 파일을 담지 않는다. 새 파일 스캔은 하지 않는다. |
| `ownerUnconfirmed` | 참이면 `owner_unconfirmed`: 이 실행의 사본(직접 모드면 폴더)에 종료를 확인하지 못한 다른 owner나 결과가 불확실한 파일 쓰기가 있는 채로 실행이 시작했거나 끝났다([공유 개발 모드](../workbench.md#공유-개발-모드)). 끝 snapshot에 이 실행이 아닌 쓰기가 들었을 수 있어 끝은 이 실행의 결과로 단정하지 않고, `changes`의 파일 출처는 모두 `unknown`이다. 그 밖에는 거짓이다. |
| `checks[]` | 저장된 검사 정의의 이름과 VerificationReport의 `verificationId,commandId,name,tree,state,verdict`, 그리고 `match:'run'\|'end_tree'`. 이 Run 소유의 검사는 실제 검사 tree로 싣고, 수동 검사와 자동 검사(`owner.kind:'background'`, [하네스 계약](../harness-contract.md))는 같은 세션의 결과 끝 tree가 정확히 맞을 때만 end_tree로 싣는다. 다른 Run 소유의 검사는 tree가 같아도 제외한다. 합격은 검사한 tree에만 해당한다. 검사 기록은 완료 시각이 이른 것부터 싣고, 시각이 같으면 등록 순서를 따른다. 아직 도는 검사는 완료 기록 뒤에 등록 순서대로 싣는다. 늦게 끝난 해당 검사는 다음 조회에 반영한다. 빈 배열은 해당 기록 없음이다. |
| `criteria` | `{versionId,rows,latestVerdict}`. 이 Run의 snapshot·정의에서 시작해 해당 실행 또는 반복에 실제 적용된 기준 패치만 순서대로 반영한다. versionId는 그 최종 적용 판(기록이 없으면 null)이다. rows와 latestVerdict는 그 판에 연결된 검토·반대 지적·근거로 만든 기존 CriteriaMatrixBlock의 행과 전체 판정이다. 연결된 검사는 위의 출처 규칙을 따른다. 줄이 없으면 빈 배열, 판정이 없으면 null이다. 기준이 있다는 것만으로 기준별 통과나 목표 달성을 추정하지 않는다. |
| `captures[]` | 실제 저장된 VisualCapturePair. 같은 세션의 정확한 `baseTree=from, headTree=to`에서 해당 revision에 등록된 시나리오가 같은 viewport·theme로 양쪽 이미지를 완료한 쌍만 싣는다. 당시 revision·캡처 ID·출처를 유지한다. 같은 tree 쌍을 찍은 증거는 그 Run이 직접 캡처했다는 뜻이 아니다. 다른 쌍의 나중 캡처가 앞선 일치 기록을 가리지 않는다. 일치하는 쌍이 없거나 한쪽만 있으면 빈 배열이다. 이미지는 기존 인증된 이미지 조회로 연다. |
| `restorePoint` | 해당 세션·Run의 준비된 `before_run` 파일 체크포인트에서 `{checkpointId,manifestHash,target:'working_copy'\|'original'}`을 읽는다. 없거나 만료됐으면 null이다. 같은 tree의 다른 Run 지점이나 나중 지시의 before_request를 대신 쓰지 않는다. latestRestore에 그 세션·체크포인트·대상의 가장 최근 CheckpointRestore 영수증을 담고, 해당 복원 시도가 없으면 null이다. 완료 여부는 영수증의 state로 판별한다. |
| `observation` | 이 Run에서 Corral이 무엇을 볼 수 있었는지. [Run의 관측과 증거](#run의-관측과-증거)의 `levels`와 같은 값이다. |
| `retention` | `{tierB:'kept'\|'released', releasedAt}`. [보관 한도](../api-contract.md)로 이 Run의 B 본문을 해제했으면 released와 그 시각, 아니면 kept와 null이다. |
| `checkQueue[]` | 이 Run의 끝 tree를 기다리거나 도는 자동 검사 `{commandId,name,state:'waiting'\|'running'\|'skipped',reason,attempts}`. reason은 `run_live`(기기에서 도는 실행이 끝나기를 기다림), `slots_held`(자동 검사 자리가 아직 정리 중), `untrusted_content`(저장소가 준 실행 내용이 바뀌어 돌리지 않음), `fingerprint_unavailable`, `direct_mode`, `copy_unavailable`, `start_failed` 가운데 하나이거나 null이다. 끝난 자동 검사는 `checks[]`에 있다. 빈 배열은 기다리는 자동 검사가 없다는 뜻이다. |
| `claimReport` | `present`(이 Run이 `report_claims`를 불렀다), `missing`(부르지 않았다, 화면의 "보고 없음"), `unavailable`(불렀지만 인자를 읽을 수 없다), `not_offered`(도구를 받지 않은 Run, 화면의 "보고 도구 없음") 가운데 하나다. 보고 없음은 근거 없음과 다르다. |
| `claims[]` | 실행 단위마다 마지막으로 끝난 `report_claims` 호출의 주장 `{claimId,executionId,toolCallId,kind,text,status,cites}`. 조회할 때 [주장의 근거](#주장의-근거)로 판정한다. |
| `group` | 이 Run이 든 [시도 묶음](compare.md#계약)의 `{groupId,origin,index}`. 묶음에 들지 않았으면 null이다. |
| `usage` | `{requests,outputTokens,unknown}`. 모델 요청 수, 공급자가 알린 출력 토큰의 합, 출력 토큰을 알리지 않은 요청 수다. 모르는 수를 0으로 더하지 않는다. |

실행을 접수할 때 대상과 계보를 고정한다. 결과 묶음은 이 종료 관찰을 사용하며 다른 서버 기능도 같은 기록을 읽을 수 있다. 시작과 종료 지점은 각각 보존된 참조로 검증한다. 종료 근거가 없어도 검증한 시작 tree와 before_run은 요청 분기에 쓸 수 있다. 종료 tree는 보존됐지만 after_run이 만료되면 종료 tree를 돌려주고 after만 null이다. Coordinator는 종료를 마감하는 동안 사본을 보유하고, 확인된 종료 tree와 실행의 종료를 함께 기록한 뒤 다음 쓰기 실행을 깨운다. 이 사이에 도착한 새 제어 명령은 종료된 실행으로 처리하고 기존 명령 ID의 영수증은 다시 읽을 수 있다. 읽기 전용 실행은 자기 입력 tree만 증명한다. 확인되지 않은 종료·세대 교체·유실된 보존 tree에서는 끝을 추정하지 않는다. PR 검토에서는 당시의 PR 기준·머리 비교도 남긴다. 검사는 configRevision·fingerprint와 끝 tree 일치 여부를 함께 싣는다. 기준 판정은 최종 후보와 같은 기준 판에 연결된 것만 쓴다. `integrations[]`는 이 실행에서 시작한 반영의 operationId·runId·상태와 revert(되돌리기 영수증이 있으면 {state}, 없으면 null), `advice[]`는 adviceId·targetExecutionId·severity·delivery·personRead다. 조언을 열었다고 기록하지 않는다. `requestRestorePoints[]`는 실제 전달된 뒤 지시의 before_request를 원래 before_run과 구분한다.

변경한 파일은 `changes`에서 읽고, `proposals[]`에는 이 Run에서 만든 언어 서버 제안의 proposalId·executionId·title·hash·state가 남는다. 제안 전문과 파일별 결과는 해당 제안 ID로 연다. `advice[].note`는 보존된 조언이나 그 지시의 글이며 기록이 없으면 null이다. `recipeStopReason`은 실패한 Run에 기록된 레시피 중단 사유이고 그 외에는 null이다.

대화의 요청 순서에서 가장 최근에 있는 종료된 일반 Run의 묶음에는 현재 세션의 검토 기록 `sessionReview`가 있다. 다른 Run의 묶음은 이 필드가 null이다. `check`는 Run 소유가 없는 가장 최근 수동 또는 소유 기록 없는 검사의 verificationId·name·tree·state다. `integration`은 Run에서 시작한 반영을 제외한 가장 최근 반영의 integrationId·state다. `pullRequest`는 세션에서 열린 채로 마지막 관측한 감시 PR의 number·headSha·url·reason이다. reason은 review·remarks·no_start 중 하나이거나 null이다. 각 기록이 없으면 null이다. 이 자료는 선택한 Run의 성과나 종료 tree의 증거로 쓰지 않는다. 결과 조회는 GitHub를 읽거나 PR·조언을 읽음으로 처리하지 않는다.

보존된 종료 관찰은 다음 서버 내부 조회로 읽을 수 있다. 이 연산은 공개 전송 계약에 추가되지 않는다.

| 연산 | 보존된 근거와 범위 |
| --- | --- |
| `readRunEndEvidence({sessionId,runId})` | observationId, sessionId, runId, 접수 대상과 세대·폴더 identity·workspaceRef·PR 비교, baseTree(그 Run의 시작), endTree, availability와 reason, before_run·after_run의 ID·manifestHash·ref를 제공한다. 과거 대상이나 종료 근거가 없으면 unavailable이다. 직접 모드는 전체 tree 대신 원본 identity와 명령에서 이어진 경로별 전후 상태만 보존한다. |
| `readPinnedChanges({observationId,maxFiles,maxBytes,fromTree?,paths?})` | 기본은 그 Run의 구간이다. 같은 대상·세대에서 그 Run의 종료 시점까지 고정한 tree만 이전 비교 기준으로 쓸 수 있다. paths를 지정하면 변경되지 않은 파일도 종료 tree에서 읽는다. 직접 모드에서는 명령이 관찰한 경로만 읽고 다른 경로는 근거 없음으로 돌려준다. 파일은 observation에 묶인 evidenceId, path, 상태, 전후 Git blob ID·모드와 텍스트 발췌를 담는다. 최대 32개, UTF-8 본문 합계 32 KiB이며 요청 한도가 더 작으면 그것을 따른다. 비밀·제외 경로는 열지 않고 자격 증명은 가린다. 잘림·바이너리·제외·누락·불연속을 complete와 구분한다. |
| `withCurrentRunEndTarget(observationId,commit)` | 대상의 쓰기 경계에서 사본의 원래 세대·폴더 identity·현재 tree, 직접 모드의 바인딩·폴더 identity·관찰 경로의 끝 상태, 파일 없는 모드의 접수 대상을 재검증한다. 일치할 때만 같은 SQLite 트랜잭션에서 호출자의 동기 커밋을 실행한다. 실제 변화는 target_changed, 확인할 수 없는 대상은 unavailable이다. |

결과 묶음의 matchesFinalTree는 tree가 같다는 뜻이다. qualifiesForRunEnd는 그 Run의 실행과 시도, 마감된 run_check 효과, 검사가 접수한 작업공간·세대, 종료 tree, 완료 판정을 모두 확인한 경우에만 true다. 수동 검사, 자동 검사, 동일한 tree를 검사한 격리 작업은 목표 판정의 checks에 포함되지 않는다.

조회는 새 판단·검사·캡처·체크포인트·공개 proof를 만들지 않고 Run의 상태나 사용량을 바꾸지 않는다. 이 로컬 응답을 공개 이벤트나 내보내기에 복제하지 않는다. 공개되는 곳은 둘뿐이다: 사람이 PR을 열 때 고른 캡처 쌍, 그리고 [Corral 블록](pull-requests.md#corral-블록)과 증거 보고서 커밋이다. 블록과 보고서는 허용 목록을 지키는 함수 하나(`renderPrBlock`)의 출력만 싣고, 결과 묶음이나 이 조회의 응답을 그대로 옮기지 않는다. 공개 기록에는 로컬 경로, 요청·답변·판단 본문, 검사 출력과 이미지, 도구 인자(주장의 글과 인용 포함)와 읽은 파일 목록이 들어가지 않는다.

## 구조 검사

[코드 탐색](code-intelligence.md)의 내장 규칙은 디버거, 빈 예외 처리, 할 일 표식, 변경 이력 주석, 중첩 삼항식, 불리언 리터럴 비교, any 단언, 디버그 출력의 여덟 종류다. 규칙을 적용할 수 있는 언어와 파일에만 적용한다. 자동 수정은 없다.

워크트리 실행이 종료되면 백그라운드에서 해당 비교의 고정 Base와 Head를 같은 규칙으로 각각 검사한다. 두 트리가 같아도 각각의 출처를 확인한다. 원본 폴더나 등록하지 않은 외부 명령을 실행하지 않는다. 저장된 Git 트리에서 규칙을 지원하는 일반 파일을 검사한다. 링크와 관리·비밀 경로는 제외한다. 트리마다 8,192개 파일, 합계 64 MiB와 512개 지적을 한도로 삼는다. 언어와 파일 범위 밖의 항목 수를 따로 보관하고, 양쪽 모두 적용할 파일이 없으면 검사 결과를 만들지 않는다. 실행 중인 작업이 있으면 양보하고, 중단한 일은 진행 중 상태로 남지 않는다. 재시작과 중복 요청은 완전한 같은 비교를 덮어쓰지 않는다. Run 종료, 제출과 병합을 막거나 프로젝트 경험 후보를 만들지 않는다.

검사 프로세스의 정상 종료만으로 통과를 선언하지 않는다. 오류 등급 적중은 실패, 경고와 정보 등급 적중은 각각 경고와 정보, 적용한 규칙에서 적중이 없으면 통과다. 스캔 오류, 누락된 파일, 한도 초과와 불완전한 응답은 판정 불가다. 확인하지 못한 비교에서는 새로운 문제나 해소를 단정하지 않는다. 비교에는 새로 생긴 항목, 이미 있던 항목과 사라진 항목을 규칙·파일·일치 내용의 지문과 발생 횟수로 구분한다. 행 번호만 바뀐 동일한 적중을 새 문제로 세지 않는다. 사람에게는 각 쪽의 등급과 파일·위치·규칙을 표시하며 원문은 싣지 않는다.

## 검사 뒤 변경

대화의 [결과 줄](../workbench.md)에서 이전 내용의 검사를 선택할 때만 `GET /api/v1/sessions/:sessionId/runs/:runId/checks/:verificationId/changes`를 읽는다. 검사를 시작할 때의 파일 내용과 같은 실행의 종료 시점 사이에 바뀐 파일을 보여 준다. 이 구간에 포함된 변경 전부를 특정 에이전트의 작업으로 간주하지 않는다.

- 완료한 실행을 골라 검사 이름과 판정, 검사한 tree와 보관한 끝 tree를 함께 본다. 서로 다른 시점만 비교한다. 같은 실행의 검사가 여럿이면 명령별로 이전 내용의 마지막 완료 기록을 선택할 수 있다. 같은 명령을 끝 내용에서 완료하면 그 판정을 먼저 보여 준다. 이 표시는 목표 판정이나 자동 검사의 승인 조건을 바꾸지 않는다.
- 서버는 세션과 Run 소속, 검사 기록과 담당 실행 단위, 대상 사본 및 보관한 스냅숏을 확인한다. 수동 검사·다른 Run·격리된 다른 사본·진행 중인 검사를 이전 근거로 쓰지 않는다. 스냅숏을 확인할 수 없으면 비교 불가다. 현재 파일로 대체하지 않는다.
- 경로가 없으면 `from, to, files`를 반환한다. 그 목록의 한 파일을 `path`로 선택하면 해당 파일의 `before, after`를 돌려준다. 바뀌지 않은 파일이나 외부에서 지정한 tree는 받지 않는다. 명령 출력과 사용자 요청은 포함하지 않는다. 변경 읽기는 검사를 시작하거나 판단 및 반영 기록을 만들지 않는다.

## Run의 관측과 증거

인증된 로컬 조회 `GET /api/v1/runs/:runId/evidence`는 한 Run의 관측 수준, 수, 읽은 파일, 명령, 보존 상태를 돌려준다. 증거 기록기는 Run의 증거를 마감한 뒤에 그 Run의 [PR 블록 입력](pull-requests.md#corral-블록)을 남기는 자리를 부른다. 그 자리의 실패는 마감과 Run에 영향을 주지 않는다. 없는 Run은 404 `TARGET_NOT_FOUND`다. 실행 중에도 읽을 수 있고, 그동안은 증거 기록기의 메모리와 명령 기록에서 세므로 수가 실행 중에 오른다. 이 응답을 공개 이벤트나 내보내기에 복제하지 않는다.

| 필드 | 값 |
| --- | --- |
| `levels` | `modelRequests, context, reasoning, tools, toolArgs, commands, fileWrites, fileReads`마다 `{level, reason?}`. level은 `observed`, `partial`, `driver_reported`, `unobserved`(드라이버가 볼 수 없다), `unavailable`(Corral이 가져야 했는데 없다)이다. [외부 에이전트](acp-adapter.md#관측)가 맡은 Run은 modelRequests·context·reasoning이 `unobserved`, tools·toolArgs·commands·fileReads가 `driver_reported`, fileWrites가 `observed`다. |
| `counts` | `{readsAtLeast, commands, failed}`. readsAtLeast는 Corral 읽기 도구가 읽은 경로 수, commands는 이 Run의 명령 수, failed는 종료 코드가 0이 아닌 명령 수다. 종료 코드가 없는 명령은 실패로 세지 않는다. |
| `reads[]` | `{path, contentHash, toolCallId, level}`. Corral 읽기 도구가 건넨 파일이고, 같은 경로와 내용은 한 번이다. |
| `toolPaths[]` | [대화의 작업 기록](../chat-widgets-contract.md#61a-대화-차례의-작업-과정)에서 읽기·목록·편집 호출을 구분하기 위한 `{toolCallId, path}`다. 해당 실행의 파일 작업과 가려진 도구 인자에서 작업 폴더 상대 경로만 쓴다. 절대 경로·명령·편집 내용이나 다른 호출의 인자는 보내지 않는다. 정보가 없거나 외부 드라이버의 자체 호출이면 비어 있다. |
| `commands[]` | 이 Run의 [명령 기록](../execution-and-safety.md#명령편집미리보기)마다 `{operationId, program, exitCode, durationMs, changedFiles, executionId, effectId}`. 작업이 확인된 일반 명령에는 프로그램의 알려진 하위 명령 이름만 `action`으로 덧붙인다. 비밀 환경 변수 명령과 명령 원문·출력·자유 입력 인자는 이 요약에서 제외한다. 끝나지 않은 명령의 exitCode와 durationMs는 null이다. |
| `retention` | 결과 묶음의 `retention`과 같다. |

- 모의 실행의 모델 요청, 조립한 맥락, 추론은 `unobserved`다.
- 추론 글은 보존한 체크포인트에서만 읽으므로 `partial`·`checkpoint_only`다. 체크포인트를 건너뛴 Run의 맥락은 `partial`·`checkpoint_skipped`다.
- 셸 명령이 돈 Run의 읽기는 `partial`·`shell_commands`다. 명령이 읽은 파일은 목록에 없다.
- 증거 대기열이 찼으면 `queue_full`, 디스크 여유가 1 GiB 아래면 `disk_floor`, 쓰기에 실패했으면 `writer_failed`를 단 `unavailable`이 그 증거의 열쇠(도구 인자나 읽기)에만 선다. 실행 뒤 정리기가 실패하면 `finalizer_failed`다.
- 끝난 Run에 관측 기록이 없으면 도구 인자와 읽기는 빈 목록이 아니라 `unavailable`이다. 서버가 다시 켜지며 끊긴 Run은 `server_restart`, 그 밖은 `not_recorded`다.
- 보관 한도로 B 본문을 해제한 Run의 맥락과 추론은 `unavailable`·`budget`이다.
- 빈 목록은 그 열쇠가 `observed`일 때만 없다는 뜻이다.

## 주장의 근거

주장은 Run이 선택적인 `report_claims` 도구로 낸 모델의 설명이다. 호스트는 글을 해석하지 않고, 주장이 인용한 기록만 그 Run의 끝 tree에 대어 판정한다. 조회는 모델을 부르지 않는다.

- Pi 실행은 역할·하네스 허용 목록과 권한 방식에 관계없이 이 도구를 선택 사항으로 받는다. [필요한 도구를 고르는 대화](../llm-runtime.md#on-demand-declarations)에서는 실제로 선언이 실렸을 때부터 제공된 것으로 센다. 회의·Advisor·외부 에이전트에는 제공하지 않는다. Pi Core에서는 이 도구의 선언 때문에만 자동 압축이 필요해지는 요청이면, 그 요청의 도구 목록에서 뺀다. 호출은 묻거나 결과를 확정하지 않으며 워크플로의 완료 조건을 바꾸지 않는다. 호출 인자의 기록 범위는 [실행 권한의 기본값과 허용 근거](../execution-and-safety.md#실행-권한의-기본값과-허용-근거)를 따른다.
- 일반 최종 답변 역할이 답과 함께 `report_claims`만 부르고 다음 모델 요청을 빈 답으로 정상 종료하면, 도구가 성공한 직전 요청의 답을 결과로 쓴다. 다음 모델 요청이 답을 쓰면 그 답이 결과다.
- 인용의 `ref`는 명령의 operationId, 검사의 verificationId, 또는 저장소 상대 경로다. 다른 Run의 기록이나 없는 ID는 `not_found`다.
- 주장의 종류마다 받는 기록이 있다. `tests`, `build`, `behavior`는 명령과 검사, `files`는 바뀐 파일이다. `other`는 어느 기록도 받지 않는다. 맞지 않는 기록은 `wrong_kind`다.
- 인용마다 결과가 하나다.
  - `pass_end`: 명령이 끝 tree에서 시작해 끝 tree로 끝나며 0으로 끝났다. 검사가 끝 tree에서 통과했다. 경로가 끝 변경에 있다.
  - `fail_end`: 명령이 끝 tree에서 0이 아닌 코드로 끝났다. 검사가 끝 tree에서 실패했다. 변경 목록이 온전한데 경로가 없다.
  - `earlier_snapshot`: 기록은 있지만 다른 tree에서다. 앞선 tree의 통과는 끝 tree의 주장을 받치지 못한다.
  - `no_verdict`: 종료 코드가 없거나 결과가 불확실한 명령, 판정하지 못한 검사, 읽은 파일.
  - `pending`: 인용한 검사의 명령이 끝 tree에서 자동 검사를 기다리거나 도는 중이다.
  - `no_end`: 끝 스냅숏이 없다. 직접 모드의 끝이 `partial`이거나 `ownerUnconfirmed`인 Run의 파일 주장도 그렇다.
- 검사를 인용하면 그 검사의 명령이 정해진다. 인용한 기록이 이 Run의 끝 판정이 아니면, 끝 tree에서 끝난 같은 명령의 수동 검사나 이 Run의 자동 검사가 판정한다. 뒤늦게 끝난 자동 검사는 다음 조회에 반영된다.
- 주장의 상태는 인용을 합친 것이다: `fail_end`가 하나라도 있으면 `contradicted`, 그다음 `pass_end`가 있으면 `backed`, 그다음 `no_verdict`·`pending`·`no_end`가 있으면 `not_checkable`, 나머지는 `unbacked`다. 인용이 없는 주장은 `unbacked`다.
- 인용의 줄 범위(`lines`)는 보존한 출력에 대어 맞는지만 표시하고 상태를 바꾸지 않는다. 인용을 확인했으면 `evidenceName`에 명령의 프로그램 이름, 검사 이름, 또는 확인한 파일 경로를 싣는다. 원래 인용한 값은 `ref`, 판정에 사용한 기록은 `evidenceId`에 남는다.

## 추가 블록의 근거

`ProofBriefService.view`는 등록된 검사에서 얻은 지표를 먼저 싣고 최신 실행에서 제출된 텍스트 산출물의 시각 블록을 이어 싣는다. 합계는 12개까지다.

- **검사 출력 형식.** 앞뒤 공백을 제거한 보존 출력 전체가 단일 JSON 객체여야 한다. 다른 텍스트나 코드 펜스가 있으면 관측 지표를 만들지 않는다. 객체의 유일한 키 `corralMetrics`에는 1~64개의 지표를 넣는다. 지표마다 중복 없는 `label`(1~80자), 선택적인 `unit`(최대 24자, 기본 빈 문자열)과 `higherIsBetter`(불리언)을 받는다. 이름과 단위는 표시용이며 로컬 경로를 담지 않는다. 숫자는 유한해야 한다. 알려지지 않은 필드는 허용하지 않는다.
- **두 가지 측정 방식.** `{"label":"Tests","value":28,"unit":"count"}`는 해당 보고서 tree의 값이다. 같은 명령의 Base와 Head 보고서에서 이름과 단위가 같은 값을 짝짓고, 빠진 쪽은 null이다. `{"label":"Tests","before":25,"after":28}`에서는 after만 해당 보고서 tree의 값으로 읽는다. before는 무시하며 after가 없으면 관측값이 없다. value와 비교 필드를 함께 쓸 수 없다. Base 열에는 같은 명령·이름·단위로 Base tree에서 실제 완료된 검사 값만 표시한다. 방향 힌트는 수치나 판정을 바꾸지 않는다. 호스트의 `durationMs`로 성능 지표를 만들지 않는다.
- **관측 선택.** 명령마다 대상 변경이 없고 정리가 확인된 완료 보고서의 온전한 출력만 사용한다. tree별 가장 최근 지표 보고서를 사용하며 현재 Head 기록을 우선한다. Head 지표가 없으면 마지막으로 측정한 다른 작업 tree(없으면 Base)의 기록을 `Stale`로 유지한다. Base만 측정한 `value`는 Base 열에만 둔다. 원본 출력은 브리프와 공개본에 싣지 않는다. 공개본은 블록 종류, 수치와 null을 보존하고 표시 이름과 파일 경로를 가린다.
- **산출물.** [대화 시각 블록](../chat-widgets-contract.md)의 들여쓰지 않은 `corral-visual` 펜스에서 블록 하나 또는 배열을 읽는다. 본문은 1 MiB, 펜스는 32 KiB까지 읽는다. 닫히지 않았거나 잘못된 JSON, 알 수 없는 종류, 계약에 맞지 않는 블록은 건너뛴다. 각 블록은 호스트 출처 검증을 거친다. 이 세션의 완료 검사에서 조립한 기록과 출처 ID 및 블록 내용이 일치할 때만 그 기록의 tree와 시각을 쓴다. 그 외에는 `Agent summary`다.
- **파일 연결.** 다이어그램에서 유효하지 않은 개별 연결은 버린다. 현재 Head의 Git tree에서 노드 ID와 정확한 상대 경로의 일반 UTF-8 파일(최대 1 MiB)을 확인한다. 절대 경로, 상위 경로, 심볼릭 링크, 바이너리는 제외한다. 줄 번호는 1부터 마지막 실제 줄까지다. 다이어그램마다 처음 64개 연결을 검사하며 브리프 전체에서 서로 다른 경로를 최대 64개 조회한다.
- **전체 출처.** 기본 블록이나 추가 블록에 오래된 관측이 있으면 전체는 `Stale`이다. 그다음에는 기본 블록의 모델 검토, 호스트 관측, 추가 블록의 모델 설명 순으로 출처를 정한다. 관측이 있는 브리프에 모델 그림만 추가해도 기본 블록과 전체의 관측 표시는 유지된다. 기준표에 모델 검토 없이 검사 기록만 있으면 현재 Head의 검사 출처를 우선하고, 해당 기록이 없으면 가장 최근 검사 출처를 쓴다. 이 표시는 기준별 판정을 부여하지 않는다.

## 시각적 리뷰 가이드

생성 응답으로 서버에 저장된 가이드를 받으면 화면의 세션과 비교가 일치할 때 바로 표시한다. 이어서 현재 브리프를 다시 읽고 새 조회의 상태를 표시한다. Git 상태와 원본 반영 계획은 별도로 확인하며, 아직 도착하지 않은 계획에 적용 가능 상태를 표시하지 않는다.

- Changes의 Proof Brief에서 `Generate review guide / 리뷰 가이드 만들기`를 누르면 현재 비교를 모델에게 한 번 설명하도록 요청한다. 이미 같은 비교의 가이드가 있거나 생성 중이면 그 결과를 공유한다. 브리프를 열거나 갱신하는 읽기 요청은 모델을 부르지 않는다. 변경 파일이 없는 비교도 모델을 부르지 않는다.
- 순서가 있는 검토 지점과 선택적인 `diagram_diff`를 브리프 안에 그린다. 제목, 설명, 읽기 순서와 다이어그램은 점선 틀(배경과 3:1 이상 대비) 안에 두고, 틀의 머리에 아이콘과 `Agent summary` 글로 출처를 쓴다. 출처는 칩이 아닌 글 한 줄이다. 검토 지점의 파일 위치는 덮이지 않은 파일 목록처럼 밑줄 친 링크 모양으로 서서, 누를 수 있다는 것이 머물기 전에도 보인다. 다이어그램의 연결선은 화소 격자에 맞춘 1px 선이다. 파일 연결 확인은 설명에 관측 출처나 기준 판정을 부여하지 않는다.
- 호스트는 모델이 제안한 지점과 다이어그램 `fileBindings`를 비교에 쓰인 정확한 Head tree에서 확인한다. 정확한 저장소 상대 경로, 일반 UTF-8 파일, 시작과 끝이 순서대로 들어 있는 실제 줄 범위만 연결한다. 없는 파일, 상위 경로, 심볼릭 링크, 바이너리, 범위를 벗어난 줄을 가리키는 지점이나 연결은 버린다. 기준 참조는 현재 기준표에 있는 ID만 유지한다.
- 호스트는 Base tree와 Head tree에 `git diff --name-only`를 적용해 이름을 빠짐없이 집계한다. 이름이 바뀐 파일은 두 경로로 집계한다. 검증된 지점이나 다이어그램 연결이 하나 이상 있는 변경 경로만 집계의 분자에 넣는다. 삭제된 파일과 검증할 수 없는 파일도 분모에 남는다. 브리프에는 “변경 파일 N개 중 M개 다룸”과 Review 파일로 바로 가는 “미포함 파일”을 표시한다. 모델에 보내는 파일 목록과 diff 발췌가 잘리거나 생략되면 그 사실을 입력에 표시한다. 호스트의 집계에는 전체 목록을 사용한다.
- 저장된 가이드와 진행 중인 생성은 저장소·세션, 워크트리 세대, Base ref와 tree, Head ref와 커밋 SHA 및 작업 tree, merge base, 적용된 기준의 순서 있는 내용 지문으로 구분한다. Base ref의 실제 Git 값이 Proof Brief에 기록한 워크트리 기준 tree와 일치해야 한다. 같은 Head에서 Base나 작업 tree, 또는 기준의 내용이나 순서가 바뀌어도 가이드에 `Stale`과 사유를 표시한다. 새 비교로 `Regenerate / 다시 만들기`를 누르면 새 가이드를 만든다. 비교가 바뀌었거나 새 생성이 자리를 차지했으면 앞선 생성의 늦은 응답은 저장하지 않는다. 비교 식별 정보가 부족한 저장본은 다시 생성할 수 있다.
- 세션마다 요청을 받은 순서대로 비교를 읽고 생성 소유권을 정한다. 모델을 기다리는 동안 다음 요청의 비교를 읽을 수 있다. 같은 비교의 생성은 한 브라우저 연결이 끊겨도 이어진다. 다른 비교가 이를 대체하거나 서버가 닫히면 진행 중인 모델 요청을 취소한다. 보관된 대화는 모델을 부르지 않는다. 응답을 저장할 때에도 대화가 활성 상태여야 하며, 실패하면 마지막으로 저장한 가이드를 유지한다.
- 두 브리프 화면에서 지점이나 다이어그램의 링크를 열면 그 가이드의 비교에 고정된 Head 파일을 읽기 전용으로 보여 주고 확인된 줄을 선택한다. 읽는 동안 작업 파일이 바뀌어도 같은 Head 내용을 보여 준다. 가이드나 파일이 더 이상 해당 비교에 속하는지 확인할 수 없으면 읽을 수 없는 사유를 표시한다. 창을 닫고 같은 링크를 다시 열면 파일을 다시 읽는다. 오래된 상태로 표시된 가이드의 지점은 텍스트로 남는다. 미포함 파일은 Review의 파일 단위 링크로 연다.
- 브리프의 기존 작업 tree 읽기와 hook을 끈 Git 헬퍼를 쓴다. 생성은 Corral의 관리형 텍스트 모델 요청을 사용한다. 별도 체크아웃을 열거나 원본을 수정하지 않는다.

## 읽기 화면 `/review/$sessionId`

브리프는 Changes 탭의 Brief와 읽기 화면 `/review/$sessionId` 두 틀에서 같은 컴포넌트로 그린다. 읽기 화면은 좁은 페이지 폭에 브리프만 둔다. 대화, 패널 띠, Changes 하위 탭은 없다. `/sessions/$sessionId/review`는 지금처럼 대화의 Changes로 옮겨 간다.

- 상단 경로는 `Brief / 브리프`, 대화 제목, `Open conversation / 대화 열기` 버튼이다. 버튼은 그 대화로 간다.
- 읽기 화면은 캡처 실행, 리뷰 가이드 생성, 시나리오 설정으로 가는 동작, 원본 폴더에 적용하는 동작을 두지 않는다. 저장된 가이드는 비교 시점과 상태를 포함해 보여 준다. 비교하지 못한 블록은 사유와 다음 단계를 그대로 보인다.
- 대화에 워크트리가 없으면 한 줄 제목 `This conversation has no worktree, so there is no Brief.` / `이 대화에는 워크트리가 없어 브리프가 없습니다.`와 `Open conversation / 대화 열기`만 있는 빈 화면을 보인다. 대화가 없으면 찾을 수 없는 화면이다.
- Changes 탭의 ⋯ 메뉴에서 `Copy link to Brief / 브리프 링크 복사`는 이 주소의 절대 URL을 클립보드에 복사한다. 복사하면 화면 읽기 프로그램에 "복사됨"을 알리고, 복사하지 못하면 탭 머리 아래에 "링크를 복사하지 못했습니다." 한 줄이 보인다.

## 좁은 폭

규칙은 브리프 틀의 컨테이너 너비를 따른다. 그래서 390px 읽기 화면과 좁은 Changes › Brief가 같게 보인다. 페이지는 가로로 스크롤하지 않는다.

- **머리.** 판정, 비교 범위, 전체 출처 순이며 스크롤해도 위에 붙어 있다. 36rem 미만에서는 범위가 둘째 줄로 내려간다. 전체 출처가 `Stale`이면 툴팁을 열 수 없는 터치 화면을 위해 기록 tree와 현재 tree를 말하는 설명 줄을 함께 보인다.
- **시각 비교.** 36rem 미만에서 나란히 보기는 Base 위에 Head를 쌓고, 시나리오·화면 크기·테마 선택은 한 줄을 다 쓴다. 이미지는 블록 너비를 넘지 않는다.
- **넘치는 내용.** 추가 블록은 하나씩 `{name}, scrolls sideways` / `{name}, 가로로 스크롤`라는 이름의 영역에 담겨 그 안에서만 가로로 스크롤한다. 검사 출력도 이름 있는 스크롤 영역이다. 두 영역 모두 키보드로 초점을 받는다.
- **리뷰 가이드.** 다이어그램만 필요한 경우 자체 영역 안에서 스크롤한다. 검토 지점과 미포함 파일의 경로는 좁은 폭에서 줄을 바꾼다.
- **결정 막대.** 40rem 미만에서는 아래에 붙고 기기의 안전 영역만큼 띄운다. 판단 범위 문장을 툴팁 대신 보이는 글로 두고, 그 아래 두 칸에 `Approve these changes`와 `Mark as needing changes`를 기본 크기로 같은 폭에 놓는다. 이름은 줄여 쓰지 않고 줄을 바꾼다.

| 상태 | 결정 막대 |
|---|---|
| `reviewObservation.stale`이 참인 PR | `최신 PR 커밋 가져오기`를 기본 동작으로 표시한다. |
| 전체 출처가 `Stale` | 버튼 위에 `Stale evidence. {detail}` / `낡은 근거입니다. {detail}` 경고 줄을 두고 승인 버튼을 기본 강조에서 낮춘다. 결정은 막지 않는다. |
| Base와 Head가 같음 | 버튼 없이 `No changes to judge yet.` / `아직 판단할 변경이 없습니다.` |
| 읽기 전용으로 연 브리프 | 버튼 없이 `Read only on this device. Decide on the computer running Corral.` / `이 기기에서는 읽기 전용입니다. Corral을 실행 중인 컴퓨터에서 판단하세요.` |
| 결정을 기록함 | 상태 글과 남은 동작을 보이고, 초점은 막대의 상태 글로 옮긴다. |

## 수용 시나리오

- 검사가 성공했어도 어느 기준에 대한 검사인지 기록되지 않았으면 별도 검사 목록에 둔다.
- Head만 검사했으면 Base는 not_run이다. 비교 뒤 tree가 바뀌면 오래된 관측임을 표시한다.
- 두 서비스 중 하나의 종료를 확인하지 못하면 cleanup_unconfirmed이며 캡처 쌍을 공개하지 않는다.
- 모델이 다룬 변경 파일이 5개 중 2개면 미포함 파일 3개를 호스트가 보여 준다. 없는 파일, 심볼릭 링크와 유효하지 않은 줄은 검증된 링크로 보이지 않는다.
- Head SHA를 유지한 채 Base를 바꾸면 가이드가 오래되었다고 표시한다. 새 비교의 생성이 완료된 뒤 도착한 이전 응답은 새 결과를 덮어쓰지 못한다.

## 보안·성능·접근성

캡처는 세션에 귀속한 불변 식별자로만 제공한다. 사본 경로와 명령 출력을 내보내지 않는다. 작업 중인 워크트리에 서비스를 띄우거나 캡처 동안 쓰기 잠금을 보유하지 않는다. 모든 상태는 글로 표현한다.

가이드는 세션에 귀속한다. 공개 기록의 작성·내보내기·가져오기에 같은 공개 브리프 계약을 사용하며, 공개 아카이브에 가이드 필드가 있으면 가져오기를 거부한다. 모델에게는 비교의 경로 목록, 제한된 diff 발췌와 기준을 전달한다. 모델 입력과 저장하는 설명의 자격 증명을 가린다. 인용부호로 둘러싼 자격 증명 값은 여러 줄에 걸쳐 있어도 닫는 인용부호까지 가린다. diff는 Base와 Head의 전체 파일을 각각 가린 뒤 발췌한다. 어느 쪽에서든 자격 증명에 해당하는 공통 줄은 가리고, 해당 파일의 내용을 확인할 수 없으면 발췌에서 제외한다. 모델이 제출한 다이어그램 노드 ID는 대응 관계를 유지하며 호스트가 부여한 ID로 바꾼다. 모델은 저장소 데이터 속 지시를 실행할 수 있는 도구나 파일 쓰기 권한을 받지 않는다.

## HTTP

프로젝트 도구 설정의 `visualScenarios` 배열을 읽고 같은 설정 revision으로 저장하여 시나리오를 추가·수정·삭제한다. 서비스는 사본 안의 등록된 작업 경로에서 시작하여 `HOST=127.0.0.1`과 `PORT`를 사용한다. `GET /api/v1/sessions/:sessionId/proof-brief`는 시나리오별 마지막 시도의 결과를 모은다. 워크트리가 없으면 404다. `POST /api/v1/sessions/:sessionId/proof-brief/capture`는 `{ scenarioId, operationId?, authState? }`를 받아 해당 시나리오의 비교 블록을 돌려준다. 같은 세션에서 이미 캡처 중이면 409다. 요청 연결이 끊기면 진행 중인 캡처를 정리한다. 이미 저장된 PNG는 `GET /api/v1/sessions/:sessionId/proof-brief/captures/:captureId/image`에서 읽는다. 외부 게시의 예외는 둘이다. 사용자가 [PR 열기](pull-requests.md#캡처-게시)에서 대상과 캡처 쌍에 동의하고 제출하는 경우, 그리고 프로젝트의 [풀 리퀘스트 설정](pull-requests.md#pr에-싣는-것)이 켠 [Corral 블록](pull-requests.md#corral-블록)의 `## Proof Brief` 절과 증거 보고서 커밋이다. 뒤의 것은 기준·지적의 수, 검사 이름과 판정, 시나리오 id와 tree만 싣고 캡처 이미지를 새로 올리지 않는다.

`POST /api/v1/sessions/:sessionId/proof-brief/review-guide`는 현재 비교의 가이드를 돌려준다. 비교를 더 이상 확인할 수 없거나 대화가 보관된 상태면 409다. `GET /api/v1/sessions/:sessionId/proof-brief`는 마지막으로 저장한 가이드와 `current` 또는 `stale` 상태를 돌려준다. `GET /api/v1/sessions/:sessionId/proof-brief/review-guide/file`은 가이드 ID, Head tree, 경로와 선택적인 줄 범위를 받아 같은 워크트리의 검증된 연결에 해당하는 고정 Head 파일을 돌려준다.
