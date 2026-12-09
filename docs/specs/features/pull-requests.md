# 기능 명세: 풀 리퀘스트

- 상태: accepted
- 비목표: PR 또는 캡처를 GitHub.com 이외에 호스팅하기, 게시한 캡처 삭제, 이미 열린 PR에 캡처 첨부, 포크에서 여는 PR, 토큰 입력과 저장, PR 닫기·리뷰 댓글 쓰기, 초안 PR, 리뷰어·라벨 지정, 스택 단위의 병합·rebase, 이미 열린 PR의 base 바꾸기, 부모 브랜치가 아닌 다른 브랜치를 base로 고르기

세션의 Paddock 브랜치에서 GitHub 풀 리퀘스트(PR)를 열고, 그 PR의 상태를 변경 탭에서 본다. Corral은 사람이 로그인한 `gh`(GitHub CLI)를 실행할 뿐이며 토큰을 읽거나 저장하지 않는다.

## 프로젝트의 열린 PR 목록

프로젝트 원본의 `origin`이 GitHub 저장소이면 **풀 리퀘스트** 탭에서 그 저장소의 열린 PR을 본다. 탭 진입, 필터 변경, **새로 고침** 때만 `GET /api/v1/projects/:projectId/pull-requests?filter=all|review_requested|mine`을 호출한다. GitHub origin이 없는 프로젝트에는 `CAPABILITY_DENIED`를 반환한다.

서버는 `gh pr list --repo <저장소> --state open`에 필터를 적용한다. 전체(`all`)는 추가 인자가 없고, 내 리뷰 요청은 `--search review-requested:@me`, 내 PR은 `--author @me`를 쓴다. 필터를 적용한 결과에서 51건까지 읽고 앞의 50건을 반환한다. 51번째 행이 있을 때만 `truncated`가 참이다. 활성 GitHub 계정을 확인하고, 같은 계정·저장소·필터·프로젝트 범위의 동시 요청은 한 번만 읽는다. 행별 GitHub 조회, 감시 등록, 폴링, 확인 필요 항목 생성은 없다.

성공 응답(`kind: ready`)은 저장소, 필터, 관측 시각, 절단 여부와 목록을 담는다. 행마다 번호, 제목, URL, 초안 여부, 작성자 로그인, head 브랜치와 커밋, base 브랜치, 포크 여부, 검사 집계, 리뷰 결정, 갱신 시각과 연결 세션을 담는다. head 저장소의 소유자와 이름이 origin과 대소문자를 무시하고 모두 일치해야 같은 저장소다. 포크의 연결 세션은 항상 비어 있다. 같은 저장소에서는 현재 프로젝트의 미보관 세션과 현재 사본 세대만 고려한다. 저장소와 PR 번호가 일치하는 `reviewPrOrigin` 검토 세션이 우선이고, 다음은 현재 Paddock 브랜치가 head와 일치하는 작성 세션이다. 연결 세션에는 ID, 제목, 종류(`review` 또는 `author`)를 담는다. `gh_missing`, `gh_signed_out`, `read_failed` 응답은 오류를 표시한다. 목록 조회에 실패해도 같은 활성 계정을 확인할 수 있으면 해당 범위의 마지막 성공 관측을 `lastObserved`로 제공한다. 관측이 없으면 `null`이다. 연결 세션 조회가 끝날 때까지 같은 활성 계정이 유지되어야 한다. 그 사이 계정이 바뀌거나 인증이 실패하면 이전 관측을 폐기하고 `lastObserved`는 `null`이다.

세션 PR 줄과 작업 칩, 검토 세션의 PR 읽기, 프로젝트의 세 필터는 같은 실패를 구분한다. 실행 파일이 없으면 `gh_missing`, 로그인 요구(종료 코드 4, HTTP 401 또는 CLI의 로그인 안내)는 `gh_signed_out`, 통신·접근·응답 해석 실패는 `read_failed`다. 저장소가 없거나 보이지 않아 로그인을 판별할 수 없으면 현재 계정을 확인한다. 읽을 수 있는 계정으로 접근할 수 없는 저장소는 읽기 실패다. 저장소를 지정한 검색은 접근할 수 없는 저장소에도 빈 결과를 돌려줄 수 있으므로 개인 필터의 빈 목록은 필터 없이 그 저장소의 PR을 읽을 수 있을 때만 확정한다. 마지막 계정 재확인의 미설치·로그아웃도 그대로 반환하고 이전 계정의 목록을 싣지 않는다. PR을 열지 않는 브랜치의 숨김 조건과 감시를 시작하는 조건은 그대로 적용한다. 검토 세션을 만들거나 새로 고치는 POST에서 원격 읽기에 실패하면 같은 종류가 `error.reason`에 실린다. `gh_missing`과 `gh_signed_out`은 HTTP 403 `CAPABILITY_DENIED`, `read_failed`는 HTTP 502 `PULL_REQUEST_READ_FAILED`다.

탭의 필터는 **열린 PR 전체 · 내 리뷰 요청 · 내 PR** 칩 선택기다. 새로 고침 옆에 **관측 · <시각>**을 한 번 표시하고, 목록이 잘렸으면 **일부만 읽음**을 보인다. 행에는 번호·제목·작성자·검사·리뷰 결정과 행동 하나가 있다. 연결된 세션은 세션 이름 버튼으로 열고, 같은 저장소의 미연결 행은 **검토 열기**로 검토 세션을 연다. 포크 행에는 **포크** 외곽선 배지와 **GitHub에서 보기** 링크를 둔다. 배지의 툴팁과 접근 설명은 “포크에서 연 PR은 여기서 검토 세션을 열 수 없습니다.”다. 빈 목록은 제목 한 줄로 보이고 `gh` 미설치 상태는 “GitHub CLI(gh)를 설치하면 여기서 풀 리퀘스트 목록을 볼 수 있습니다”로 안내한다.

PR 검토 사본과 그 검토 계보를 물려받은 사본은 결과 묶음에서 당시 고정한 비교 근거를 읽을 수 있다. Run 결과와 기존 세션 결정 양쪽에서 원본 반영 계획 조회와 반영 명령을 모두 거절한다. 자체 PR 비교가 없는 파생 사본은 reviewComparison을 null로 돌려준다. PR 새로고침이나 일반 권한 부여는 이전 실행의 대상을 바꾸지 않는다.

## 같은 저장소 PR 검토 세션

명령 팔레트에서 `#N`을 입력하고 **PR #N 검토 열기**를 선택하면 변경 탭의 브리프로 간다. 입력 중에는 GitHub를 조회하지 않는다. 열지 못하면 팔레트는 닫히지 않고 원인과 다음 할 일을 한 줄로 말한다. `POST /api/v1/projects/:projectId/pr-review-sessions`는 `{ commandId, number }`를 받아 `{ session, created }`를 반환한다. 같은 명령 ID에 다른 요청을 보내면 거절한다. 같은 저장소·번호의 미보관 검토 세션은 고정한 사본을 확인한 뒤 재사용한다. 사본을 잃거나 제거하면 원본 폴더로 전환하지 않는다. 비교 검색은 로컬 편집 뒤에도 이 세션에 고정된 PR head tree를 읽는다. Git 사본을 만든 뒤 게시가 끊겨도 같은 예약 ID로 복구한다.

서버는 origin의 GitHub 저장소에서 번호로 PR을 관측하고 포크는 사본 생성 전에 거절한다. 독립된 임시 ref로 PR head와 base 브랜치를 가져와 두 OID를 확인한다. 얕은 저장소는 제한된 범위에서 이력을 더 가져온다. 유일한 merge base를 확인할 수 없으면 `Comparison unavailable`을 반환한다. 세션의 `reviewPrOrigin`은 저장소·번호, head와 base의 브랜치·SHA, merge base, 관측 시각을 기록한다. 이름은 [가리기 규칙](transparent-context.md)에 따라 `PR #N · <제목>`으로 확정한다.

검토 세션은 detached 상태에서도 변경 탭을 열거나 새로 고칠 때 번호로만 읽는다. PR 줄에는 번호·상태·검사·리뷰 결정·관측 커밋과 시각·GitHub 링크를 보인다. 감시 등록, 주기·재시작 폴링, 깨우기, 확인 필요 항목, 대화 작업 칩과 커밋 수 행동은 없다. 프로젝트 환경 탭의 워크트리 목록은 detached인 검토 세션의 브랜치 칸에 “브랜치에서 분리된 HEAD”를 보인다. 서버는 push·PR 열기·원본 폴더 반영을 거절한다. 원격 head 또는 base 이름·커밋이 바뀌면 고정한 비교가 낡았다고 표시한다. 낡은 표시는 GitHub head가 고정한 head와 다르면 `낡음 · <고정 head> → <GitHub head>`, head는 같고 base 이름이 다르면 `낡음 · base <고정 base 이름> → <GitHub base 이름>`, 이름도 같고 base 커밋만 다르면 `낡음 · base <고정 base> → <GitHub base>`로 보이며, 양쪽에 같은 값을 보이지 않는다. 고정한 쪽은 세션의 PR 출처에서 읽는다. 이 표시가 서면 그때만 PR 줄에 **최신 PR 커밋 가져오기**가 선다.

**최신 PR 커밋 가져오기**는 `POST /api/v1/sessions/:sessionId/pr-review/refresh`에 사람의 `operationId`를 보낸다. 미커밋 변경이 있으면 거절한다. 검증한 새 비교를 적용하면 사본 세대가 올라간다. 커밋 직후 이전 세대의 포트 후보를 제거하고 구독자에게 알린다. 삭제는 확인한 세대·연결·경로의 사본에만 적용한다. checkout을 거절하고 기존 사본이 온전함을 확인하면 영수증에 최종 거절을 기록한다. 결과가 불확실하면 같은 작업 ID로 복구한다. 같은 작업을 다시 보내면 영수증을 재사용한다. Studio는 그 대화의 작업 ID를 탭의 `sessionStorage`(쓸 수 없으면 페이지 메모리)에 두고, 다시 누르거나 화면을 다시 열어도 같은 ID로 보낸다. ID는 성공했거나 영수증의 최종 거절(`REVISION_CONFLICT`, "Git refused checkout and the original review copy is intact")을 받은 뒤에만 새로 만든다. 네트워크 실패·시간 초과·5xx와 그 밖의 거절은 ID를 바꾸지 않는다. 서버는 기다리는 영수증이 있는 작업에도 같은 거절을 돌려줄 수 있기 때문이다.

## 캡처 게시

프로젝트마다 캡처 게시를 끄거나(`off`, 기본값), 같은 GitHub 저장소의 별도 orphan 브랜치(`same_repo_branch`, 기본 이름 `corral-proof-assets`), 다른 GitHub 저장소와 브랜치(`dedicated_repo`)를 선택한다. 설정은 로컬 DB에 저장한다. 저장소의 `.corral/` 파일에서 지정할 수 없으며 ProjectToolConfig revision과 실행 신뢰 fingerprint에 영향을 주지 않는다.

`GET /api/v1/projects/:projectId/pr-images`는 로컬에서 `{ config, originRepository }`를 읽는다. 같은 경로에 `PUT`으로 설정 객체를 보내면 저장하고, `POST /api/v1/projects/:projectId/pr-images/check`는 현재 설정을 다시 확인한다. 둘 다 `{ config, inspection }`을 반환한다. 저장하거나 확인할 때 사용자 계정의 `gh api`로 저장소 공개 범위, 실제 기본 브랜치, push 권한과 브랜치 상태를 확인한다. 빈 저장소, 신뢰하지 않는 프로젝트, push 권한이 없는 대상, 대상 저장소의 기본 브랜치, 같은 저장소의 PR head와 Corral 표식이 없는 기존 브랜치에는 쓰지 않는다. 같은 저장소에서는 전체 clone 크기가 커지고 브랜치 CI가 실행될 수 있다. 비공개 프로젝트의 이미지도 공개 대상에 게시하면 누구나 읽거나 포크할 수 있다.

캡처와 초안 작성은 이미지를 게시하지 않는다. PR 제출 시 코드 펜스 밖에 `## Proof Brief`가 있으면 이 절만 검증된 근거로 다시 쓴다. 절을 지우면 캡처를 올리지 않는다. 작업 tree가 HEAD와 다르면 `uncommitted`, 기준이 원격 비교와 다르면 `base_differs`, 비교 쌍이 없으면 `none_captured`다. Observed인 Base·Head 쌍만 첨부한다. 서버는 제출한 `consentFingerprint`와 `pairCaptureIds`를 현재 저장소, 브랜치, 공개 범위, 비교 tree, 정확한 캡처 쌍과 대조한다. 바뀌면 게시 전에 새 동의를 요구한다.

PNG당 8 MiB, 전체 32 MiB와 최종 본문의 UTF-8 65,536바이트 제한을 쓰기 전에 확인한다. Git Data API로 PNG blob과 tree, commit을 만든 뒤 기존 브랜치는 fast-forward로만 갱신한다. 본문에는 불변 commit의 Base·Head 이미지, 원본 링크와 측정된 픽셀 차이를 싣는다. 업로드 후 PR 생성이 실패하거나 결과가 불확실하면 이미지는 게시된 채 남는다. 서버는 그 사실을 알리고 같은 작업 ID와 동의로 재시도하면 저장한 영수증의 URL을 재사용한다.

ref 갱신 응답을 잃으면 대상 브랜치를 한 번 읽는다. tip이 방금 만든 commit이면 게시가 끝난 것으로 처리한다. 확인할 수 없으면 PR을 열지 않고 `upload_outcome_unknown`을 반환한다. 세션을 지우면 해당 세션의 로컬 업로드 영수증도 지운다.

PR 열기는 세션과 명령 ID, 요청 내용에 묶인 영수증을 남긴다. 응답 유실·재시작 뒤 같은 요청은 저장한 성공 결과를 돌려준다. 확실히 거절된 같은 요청은 사람이 다시 제출할 수 있다. 이미 보낸 생성의 결과가 미확정이면 같은 ID로 다시 생성하지 않고 세션 PR을 읽어 확인한다. 원격 결과가 미확정으로 남아도 로컬 명령이 끝났으면 유휴 재시작을 막지 않는다. 진행 조회에는 PR 본문과 명령 출력이 들어가지 않는다.

## 세션 PR 병합

작성 세션의 PR 줄에서는 GitHub 링크 옆에서 PR 주소를 복사한다. 병합 가능한 PR에는 “PR 병합”이 나타난다. 확인 대화상자는 PR 번호와 head → base 두 브랜치의 이름·커밋을 보인다. 병합 성공 영수증이 있으면 병합 커밋을 보인다. GitHub에서 이미 병합된 PR을 읽었을 때도 남아 있는 head 이름과 커밋은 “병합 당시 HEAD”로 보인다. 이때 원격 브랜치 삭제를 따로 선택하고 확인할 수 있다. 삭제 성공 영수증을 받았을 때만 “원격 브랜치 삭제됨”이라고 표시한다. 프로젝트 PR 목록은 연결된 대화로 이동한다. 같은 저장소와 브랜치에 이 세션의 현재 사본이 실제로 올린 head만 병합할 수 있다. 성공한 push가 원격 브랜치를 바꾼 경우에만 저장소·브랜치·커밋을 영수증에 남긴다. 같은 커밋이 사본이나 원격 추적 ref에 있다는 사실, 이미 같은 head인 push, PR을 연 사람은 push 근거가 되지 않는다.

세션 PR 조회의 `mergeTarget`은 병합할 수 있을 때만 있고 저장소, PR 번호, 사본 세대, head·base 각각의 브랜치와 커밋을 담는다. GitHub에서 열린 PR이 초안이 아니고 `MERGEABLE`이며 관측된 검사가 하나 이상이고 모두 성공이어야 한다. 사람이 한 번 확인하면 `POST /sessions/:id/pull-request/merge`로 `{operationId, target:mergeTarget}`을 보낸다. 서버는 쓰기 직전에 같은 저장소·head 브랜치로 PR을 조회한다. 세션 PR 줄이 선택하는 번호가 확인한 번호와 일치해야 하며, head·base와 병합 조건을 다시 확인하고 GitHub 병합 요청에도 확인된 head를 지정한다. GitHub는 head 조건을 원자적으로 검사하며 base에는 직전 조회가 적용된다. 성공은 `{number,url,mergeCommit}`이다. 확인 대상이 바뀌면 REVISION_CONFLICT, 검사가 끝나지 않았거나 세션의 push를 확인할 수 없으면 CAPABILITY_DENIED다. 결과를 잃으면 같은 ID로 조회한다. 이미 보낸 요청의 결과가 불명확하면 REQUEST_OUTCOME_UNKNOWN이며 PR을 다시 읽는다.

Corral의 병합 요청에는 브랜치 삭제가 없다. GitHub 저장소의 자동 삭제 정책은 병합 뒤 head 브랜치를 지울 수 있다. 병합 영수증은 병합 커밋을 확인한다. PR에 남은 head 이름과 커밋은 병합 당시의 정보이며 원격 브랜치가 아직 있다는 증거로 표시하지 않는다. 병합한 뒤 사용자가 원격 브랜치 삭제를 따로 확인하면 `POST /sessions/:id/pull-request/delete-branch`로 같은 형식의 대상을 보낸다. 병합된 PR의 head와 현재 원격 ref가 일치하고 기본 브랜치나 다른 열린 PR의 base가 아닐 때만 확인한 커밋을 조건으로 원격 ref를 지운다. 로컬 사본은 유지하며, 성공은 `{number,branch}`다.

## 사용자 관측 동작

- **캡처 설정.** 원본의 origin이 GitHub 저장소일 때 설정 › 프로젝트 › 폴더 및 도구에 “PR에 올리는 캡처 쌍”이 나타난다. 끄기는 즉시 저장한다. 같은 저장소의 별도 브랜치와 전용 저장소 모드는 저장을 눌러 적용한다. 저장하거나 “다시 확인”을 누르면 대상 저장소·브랜치, 공개 범위, 쓰기 권한, 브랜치가 없거나 Corral 표식이 있는지와 게시할 수 없는 이유를 보여 준다.

- **자리.** 변경 탭 머리 아래의 PR 줄 하나. 모든 보조 보기(검토·Git·체크포인트·검사)에서 같다. 검토 세션의 자리는 위 절을 따른다. 일반 세션은 다음이 모두 맞을 때만 줄을 생각한다.
  - 세션에 Paddock이 있고, 그 사본이 브랜치 위에 있다(detached가 아니다).
  - 프로젝트 원본 저장소의 `origin` 원격이 `github.com`의 저장소다.
  - 그 브랜치가 저장소의 기본 브랜치가 아니다.
  - 첫 읽기가 답하기 전에는 줄이 없다.
- **세션의 PR.** Paddock의 지금 브랜치를 head로 하는 PR이다. 열린 PR이 있으면 그것이고, 없으면 그 브랜치의 가장 최근 PR(합쳐짐·닫힘)이다. 에이전트가 셸로 연 PR도, 사람이 GitHub에서 연 PR도 같은 방법으로 찾는다. 브랜치를 바꾸면 그 브랜치의 PR이 된다.
- **열린 PR이 있을 때.** 줄은 PR 번호, 상태(열림, 초안이면 초안), 검사(통과·실패 수·진행 중), 리뷰 결정(승인·변경 요청·리뷰 필요), 충돌이면 충돌, "GitHub에서 보기"(새 창)를 보인다. 검사나 리뷰 정보가 없으면 그 칸은 없다.
  - PR의 head 커밋은 GitHub에서 읽은 그대로 `관측 · <sha>`(Observed · <sha>)로 보인다. 사본의 HEAD가 그 커밋과 다르면 대신 `낡음`(Stale)이고, 툴팁이 PR head와 사본 HEAD 두 커밋을 말한다. 툴팁은 GitHub에서 읽은 시각도 말한다. 대화의 작업 칩 창은 툴팁 없이도 닿도록 낡음 옆에 두 커밋을 `<PR head> → <사본 HEAD>`로 글자로 보인다. GitHub가 head 커밋을 말하지 않았으면(PR을 연 응답이 주소만 줬다) head 표시는 없다.
  - 사본의 HEAD가 PR의 head 커밋보다 앞서 있으면(PR의 head가 HEAD의 조상) "올리기"(Push)가 있다. 누르면 Git 보기의 push와 같다. 리베이스로 이력이 갈라져 열린 PR이 낡았으면 “Git 보기에서 맞추기”로 [Git 보기](../workbench.md#리베이스-뒤-원격-브랜치-갱신)를 연다.
- **열린 PR이 없을 때.** 기본 브랜치에 없는 커밋이 있으면 그때 할 수 있는 행동 하나를 둔다. 그 브랜치의 지난 PR(합쳐짐·닫힘)이 있으면 행동 옆에 그 번호와 상태를 함께 보인다.
  - 원격에 그 브랜치가 없거나 로컬이 원격보다 앞서 있으면 "올리고 PR 열기"(Push and open PR).
  - 원격 브랜치와 같으면 "PR 열기"(Open PR).
  - 원격 브랜치가 앞서 있거나 갈라졌으면 행동 대신 "Git 보기에서 맞추기"(Sync in Git)가 있고, 누르면 Git 보기가 열린다.
  - 기본 브랜치에 없는 커밋이 없으면, 지난 PR이 있으면 그것만 보이고 없으면 줄이 없다.
  - 기본 브랜치에 없는지는 사본의 `origin/<기본 브랜치>`(없으면 로컬 `<기본 브랜치>`)와 견준다. 둘 다 없으면 커밋이 있다고 보고 행동을 둔다. GitHub가 거절하면 그 까닭을 보인다.
  - 커밋하지 않은 변경은 PR에 들어가지 않으며 행동을 막지 않는다.
- **계보 레일.** 이 브랜치가 GitHub에서 어떤 PR 위에 쌓였는지 PR 줄 안의 한 줄로 보인다. 왼쪽 끝이 기본 브랜치이고 오른쪽으로 갈수록 위에 쌓인 PR이다: `main ← #41 ← #42 ← #43`. 이 세션의 칸은 전경색으로 굵게 쓰고 현재 항목(`aria-current`)이다. 다른 PR 칸은 보조 색이고 가리키면 전경색이 된다. 좁은 폭에서는 칸 사이에서 줄을 바꾸고, 줄 밖으로 넘치지 않는다. 위치나 까닭 표식은 레일의 첫 줄과 위를 맞추고, "GitHub에서 보기"는 레일 위에 따로 떨어진 줄이 아니라 PR 줄에 남는다.
  - 레일은 GitHub에서 읽은 같은 저장소의 열린 PR로만 만든다. 한 PR의 base 브랜치가 다른 열린 PR의 head 브랜치이면 그 PR 위에 쌓인 것이다. head 저장소가 다른 PR(포크에서 연 PR)은 이름이 같은 브랜치를 head로 해도 쓰지 않는다. GitHub의 스택 기능에 기대지 않으므로 모든 저장소에서 같다.
  - 위치 `2/3`(이 PR이 아래에서 몇 번째인지 / 스택의 PR 수)은 체인이 기본 브랜치까지 끊김 없이 이어지고 어디에도 갈래가 없을 때만 보인다. 그렇지 않으면 위치 대신 까닭 하나를 테두리만 있는 표식으로 말한다: 갈라짐(영어 화면은 Not linear: 한 브랜치를 head로 하는 열린 PR이 둘 이상이거나, 체인의 한 브랜치 위에 열린 PR이 둘 이상 쌓였다), 순환, 끊김(base 브랜치가 기본 브랜치가 아니고 그 브랜치를 head로 하는 열린 PR이 없다), 일부만 읽음(열린 PR이 목록의 한도만큼 있어 다 읽었는지 모른다). 표식은 오류색을 쓰지 않는다. 표식을 가리키거나 누르거나(터치 포함) 키보드로 누르면 그 까닭을 한 문장으로 말하는 설명이 열리고, 그 문장은 표식의 접근 설명이기도 하다. 이때 레일은 하나로 확인된 칸만 보이고, 확인되지 않은 쪽 끝에 `?`를 둔다. 위치를 지어내지 않는다.
  - 이 세션의 브랜치를 head로 하는 같은 저장소의 열린 PR이 둘 이상이면 레일은 갈라짐이고, 이 세션의 칸은 어느 번호도 고르지 않고 브랜치 이름으로 쓰며, 그 아래 base 브랜치 이름도 고르지 않고 `?`만 둔다.
  - 목록이 한도만큼 왔으면 이 PR 위아래에 쌓인 PR이 보이지 않아도 레일을 두고 일부만 읽음이라고 말한다. 쌓인 PR이 목록 밖에 있을 수 있기 때문이다.
  - PR 칸은 번호이고 누르면 GitHub의 그 PR이 새 창으로 열린다. 툴팁은 `<head 브랜치> · <GitHub가 말한 head 커밋> · 읽은 시각`을 말하고 PR 번호를 되풀이하지 않는다. 접근 이름은 번호와 그 글이다. 시각은 변경 탭의 다른 시각과 같은 형식(달 이름이 있는 날짜와 시각)이다. 툴팁과 설명은 패널 폭 안에서 줄을 바꾸되, 읽은 시각 구절은 가운데서 나뉘지 않는다.
  - Corral의 계보(서브세션의 부모)는 GitHub의 관측과 구분한다. 부모 세션의 브랜치가 레일의 한 칸이면 그 칸 옆에 부모 세션 이름이 있고, 누르면 그 세션으로 간다. 부모 세션의 브리프에 리뷰 결정이 있으면 그 칸에 가장 최근 결정(승인·수정 필요)을 붙이고, 그 결정이 그 세션에 마지막으로 저장된 작업 tree 관측(`refs/corral/<세션>/latest`)과 다른 tree에 대한 것이면 낡음을 함께 말한다. 레일을 위한 읽기는 부모 사본의 파일을 읽어 새 관측을 만들지 않는다: 부모 사본에 ref를 쓰거나 Git 필터를 돌리지 않고, 저장된 결정과 저장된 관측만 읽는다. 관측이 없으면 낡음이라고 하지 않는다.
  - PR이 아직 없는 서브세션은 부모 브랜치의 열린 PR이 이루는 체인 위에 자기 칸을 `+N 커밋`으로 둔다: `main ← #41 ← +3 커밋`. N은 부모에게서 갈라진 뒤 이 브랜치가 더한 커밋 수다. 이 칸은 GitHub가 관측한 연결이 아니라 Corral의 계보이므로 위치를 보이지 않는다.
  - 쌓인 것이 없으면 레일도 없다: PR이 기본 브랜치를 향하고 그 위에 쌓인 열린 PR도 없을 때, PR이 없는 세션이 서브세션이 아니거나 부모 브랜치에 열린 PR이 없을 때다. GitHub의 저장소 PR 목록을 읽지 못했으면 레일은 없고, PR 줄의 다른 칸은 그대로다.
- **PR 열기.** 행동을 누르면 대화상자가 열린다. PR의 비교를 GitHub처럼 `<base> ← <head 브랜치>` 한 줄로 보이고, 제목과 본문은 고칠 수 있는 칸이다. base는 저장소의 기본 브랜치이고, 서브세션은 올라가 있는 부모 브랜치로 바꿀 수 있다(아래 서브세션). 대화의 작업 칩에서 연 대화상자도 변경 탭의 것과 같은 base 선택지를 보인다.
  - 캡처 영역에는 게시 가능한 쌍의 Base·Head 미리보기, 목적지 저장소·브랜치와 공개 범위, 제외된 오래된 쌍 수가 보인다. 게시 가능한 쌍은 기본으로 첨부가 선택된다. 첨부할 수 없으면 이유를 한 줄로 표시한다. 본문에서 코드 펜스 밖의 `## Proof Brief`를 지우면 첨부 선택이 비활성화되고 제출해도 게시하지 않는다. 절을 복원하면 사용자가 마지막으로 고른 선택이 돌아온다.
  - 제출 실패는 화면 언어로 표시한다. 동의나 비교 기준이 바뀐 경우, 캡처를 읽을 수 없거나 크기를 초과한 경우, 게시가 실패하거나 결과를 모르는 경우를 구분한다. 캡처 게시 뒤 PR 생성이 실패했거나 확인되지 않았으면 이미 게시된 사실도 알린다.
  - 처음에 제목과 본문은 초안으로 채워진다. 초안은 세션의 가장 최근 요청이 쓴 모델이 쓰고, 그런 요청이 없으면 세션의 자동 모드 모델, 그것도 없으면 모델 설정에서 쓸 수 있는 첫 모델이 쓴다. 쓰는 동안 두 칸은 "초안 쓰는 중"이고, 사람이 먼저 고치기 시작하면 초안은 칸을 덮지 않는다. 대화상자를 닫으면 진행 중인 초안 요청을 멈춘다.
  - 모델이 없거나 초안이 실패하면 커밋 목록으로 채운다. 제목은 커밋이 하나면 그 제목, 여럿이면 가장 최근 커밋의 제목이다. 본문의 "## Summary"는 커밋 제목마다 한 줄이다.
  - 본문의 "## Testing"은 모델이 쓰지 않는다. 서버가 그 세션의 검사 기록으로 채운다([계약](#계약)의 증빙). 모델이 쓴 "## Testing"과 "## Decision"은 버린다. 검사 기록도 등록된 검사도 없으면 "Not run"이다.
  - 세션이 회의 인계로 시작됐으면 "## Testing" 앞에 "## Decision"이 온다. 그 인계가 채택한 결정의 목표, 완료 기준, 기각한 대안이다.
  - 초안에서 Paddock과 원본 폴더의 절대 경로는 저장소 안의 상대 경로로 바뀐다.
  - 제목이 비어 있으면 보낼 수 없다. "PR 열기"는 대화상자를 연 때의 head 커밋으로 보낸다. 그사이 커밋이 늘었으면 서버가 거절하고, 대화상자는 브랜치가 바뀌었다고 말한다. 다시 열면 새 head로 시작한다.
  - "올리고 PR 열기"는 먼저 push 확인(아래 계약)으로 초안의 저장소·브랜치·head 커밋·base·merge base가 아직 맞는지 묻는다. 거절되면 push하지 않고 PR 열기의 같은 거절과 같은 말을 보인다. 맞으면 초안의 head 커밋을 기대 head로 하는 Git 보기의 push 명령(강제 없음)을 보내고, 성공하면 PR을 연다. 그사이 HEAD가 옮겼으면 push 명령이 기대 head로 거절한다. push가 실패하면 PR을 열지 않고 Git 보기와 같은 실패를 보인다. push는 됐고 PR 열기가 실패했으면 줄은 "PR 열기"로 남는다. 대화상자의 push는 한 작업 ID를 쓰고, 다시 누르면 그 ID의 결과를 먼저 읽어 이미 끝난 push를 다시 보내지 않는다. push가 확실히 실패했을 때만 다음 시도가 새 ID를 쓴다. PR 줄의 "올리기"도 같다.
  - PR을 보낸 뒤 대화상자는 그 브랜치의 PR을 화면의 읽기(GitHub 포함)로 한 번 다시 읽는다. 이 읽기가 그 PR의 감시를 시작한다. 그래서 대화의 작업 칩에서 연 PR도 변경 탭에서 연 PR처럼 감시된다. 이 읽기가 실패하면(GitHub를 읽지 못했거나 응답을 잃었다) 대화상자는 닫히지 않고 PR은 열렸지만 다시 읽지 못해 아직 감시하지 않는다고 말하며 "다시 읽기"를 둔다. 다시 읽어 열린 PR이 보이면 닫힌다.
  - PR 열기의 결과를 모르면 대화상자는 결과를 확인하는 중이라고 말하고 같은 읽기를 한다. 결과를 모르는 것은 서버가 거절 코드로 답하지 않은 모든 실패다: 응답을 잃었다(연결이 끊겨 답이 없다), 답에 거절 코드가 없다(`UNKNOWN`), `gh`가 시간 안에 끝나지 않았다(`REQUEST_OUTCOME_UNKNOWN`). 대화상자의 head 브랜치에 대화상자가 보낸 base로 열린 PR이 있고 그 PR의 head 커밋이 초안의 head 커밋과 같으면 그것이 결과이고 대화상자가 닫힌다. head 커밋이 다르면 결과가 아니다: 대화상자는 브랜치가 바뀌었다고 말한다. 그 브랜치의 열린 PR이 다른 base를 향하면 결과가 아니다: 대화상자는 이 브랜치에 다른 base로 열린 PR이 이미 있다고 말하고 "PR 열기"를 누를 수 없게 둔다. 읽기가 GitHub에 그 브랜치의 열린 PR이 없다고 답하면 그렇다고 말하고 "PR 열기"를 다시 누를 수 있게 둔다. 다시 보내도 같은 `operationId`라서 서버가 먼저 열린 PR을 찾는다. 캡처를 올린 뒤였으면 올린 곳과, 다시 열면 같은 캡처를 쓴다는 것도 말한다. 확인 읽기마저 실패하면 PR이 없다고 하지 않고 GitHub를 읽지 못해 열렸는지 아직 모른다고 말하며 "다시 읽기"를 둔다. 읽기가 보낸 브랜치가 아닌 곳을 답하면(사본이 다른 브랜치·detached·기본 브랜치로 옮겼거나 PR 줄이 숨는다) 그것도 결과가 아니다: 사본이 더 이상 그 브랜치에 있지 않아 열렸는지 아직 모른다고 말하며 "다시 읽기"를 둔다. 그동안 "PR 열기"는 누를 수 없다.
  - 열리면 대화상자가 닫히고 줄은 새 PR을 보인다.
- **서브세션.** 서브세션 변경 탭은 "부모에 합치기"가 머리에 있고 PR 줄은 그 아래다. 서브세션 PR의 base는 처음에 저장소의 기본 브랜치이므로, 서브세션이 시작할 때 부모에게서 받은 커밋 가운데 기본 브랜치에 없는 것도 PR에 들어간다.
  - 그래서 서브세션의 PR 대화상자는 그 사실을 말한다. 부모에게서 받은 커밋이 PR에 들어가면 "부모 <부모 세션>에서 상속된 커밋 N개 포함"(Includes N commits inherited from <부모 세션>)이 경고 톤의 본문 크기로 서고, 부모 세션 이름은 전경색으로 굵게 보인다. 수는 사본의 `origin/<고른 base>`부터 서브세션이 갈라진 커밋까지의 커밋 수다. 0이면 이 줄은 없다. `origin/<고른 base>`가 없어 셀 수 없으면 0이라고 하지 않고 "부모 <부모 세션>에서 상속된 커밋이 들어 있을 수 있습니다. origin/<고른 base>를 읽지 못해 수를 셀 수 없습니다"라고 말한다.
  - 부모 세션의 브랜치가 원격에 올라가 있으면 "PR" 비교 줄의 base 자리가 고르는 칸이다: `PR [base ▾] ← <head 브랜치> · <head 커밋>`. 따로 된 base 줄은 없다. 선택지는 저장소의 기본 브랜치(처음 값)와 부모 브랜치 두 가지다. 칸의 폭은 고른 값에 따라 바뀌지 않고, 펼친 목록은 칸과 같은 폭이다. `← <head 브랜치> · <head 커밋>`은 한 덩어리로 줄을 바꾸고, 들어가지 않으면 head 브랜치 이름이 말줄임으로 줄며 온 이름은 그 위에 머물 때 보인다. 커밋만 다음 줄로 떨어지지 않는다. 올라가 있다는 것은 사본에 `refs/remotes/origin/<부모 브랜치>`가 있거나, 화면의 읽기가 GitHub에서 그 브랜치를 head로 하는 같은 저장소의 열린 PR을 봤다는 것이다. 부모 사본이 없거나 detached이거나 기본 브랜치에 있으면 고르는 칸은 없다.
  - base를 바꾸면 대화상자는 새 작업 ID로 초안을 다시 받는다. 커밋 목록, diff, 상속 커밋 수, "## Testing"과 "## Proof Brief"가 고른 base로 다시 만들어지고, "PR" 비교 줄과 상속 커밋 줄도 고른 base를 말한다. 부모 브랜치를 고르고 부모의 원격 브랜치에 갈라진 커밋이 들어 있으면 상속 커밋은 0이라 상속 줄이 없고, diff는 서브세션이 더한 변경만이다. 사람이 이미 고친 제목과 본문은 새 초안이 덮지 않는다. 캡처 첨부 선택과 동의는 새 초안의 것으로 바뀐다: 앞의 base로 받은 동의는 쓰지 않는다. "PR 열기"는 지금 고른 base로 마지막에 보낸 초안 요청이 끝난 뒤에만 누를 수 있다. base를 바꿨다가 되돌려도, 그 사이 받아 둔 초안으로는 열지 않는다. 그 요청이 실패하면 base를 다시 고르거나 대화상자를 다시 열어야 연다.
  - 대화상자는 두 비교를 나란히 구분해 보인다: 세션 Brief는 "갈라진 지점 <커밋> · 기준 트리 <tree> → 작업 트리"를, PR은 "<고른 base> ← <head 브랜치> · <head 커밋>"을 견준다. 기준 트리는 Brief가 실제로 견주는 사본의 기준 tree다. 부모에 커밋하지 않은 변경이 있었으면 갈라진 커밋의 tree와 다르다. 커밋·tree·브랜치 이름만 고정폭 글꼴이고 나머지 글은 본문 글꼴이다. 이때 보통 세션의 "<base> ← <head>" 한 줄은 두지 않는다. base를 바꿔도 세션 Brief의 비교는 그대로다.
  - 서브세션의 사본을 지웠다가 다시 만들면 부모에게서 갈라진 사본이 아니므로, 같은 tree 위에 다시 만들었더라도 부모 이야기와 두 비교 줄은 없다.
- **읽는 때.** 사본의 로컬 상태(브랜치, HEAD, 앞섬)는 Git 보기의 커밋·브랜치·전환·pull·push가 끝났을 때, 그 세션의 실행이 시작하거나 끝났을 때, 변경 탭이 화면에 나올 때, Git 보기의 새로 고침에 읽는다. 화면은 GitHub(`gh`)를 변경 탭이 화면에 나올 때, 새로 고침, 그 세션의 실행이 끝났을 때, PR 줄의 행동 뒤에 읽는다. 서버는 세션의 실행이 끝날 때 화면과 상관없이 그 세션의 PR을 읽고, 감시 중인 PR을 2분마다 읽는다(아래 감시).
  - 계보 레일은 화면의 읽기가 GitHub를 읽을 때만 함께 읽는다. 서버의 읽기, `remote=1`이 없는 화면의 읽기와 수동 읽기는 저장소의 PR 목록을 읽지 않고 남은 레일을 쓴다.
  - 대화 컴포저의 작업 칩([대화 입력 흐름](composer-flow.md#활동-바))은 같은 PR을 수동으로(passive) 읽는다. 서버 메모리에 남은 결과를 쓰고, 남은 결과가 없을 때만 GitHub를 읽는다. 수동 읽기는 감시를 시작하거나 나아가게 하지 않고 확인 필요 항목을 지우지 않는다. 대화를 여는 것은 PR을 확인한 것이 아니다. 수동 읽기가 실패하면 작업 칩은 앞의 결과를 들고 있지 않고 읽지 못함을 보인다.
- **감시.** 서버가 세션 브랜치의 열린 PR을 처음 읽으면 그 PR의 감시가 시작된다.
  - 처음 읽었을 때 이미 있던 검사 실패와 충돌은 기준이다. 아무도 깨우지 않고 PR 줄에만 보인다.
  - 감시 중인 PR은 2분마다 읽는다. 감시 중인 PR이 없으면 주기적으로 읽지 않는다.
  - 저장된 감시에 사본 정보가 없으면 같은 저장소·브랜치·PR 번호의 열린 PR을 다시 읽을 때 정보를 채운다. 연속 깨우기 수, 확인 필요 항목, 같은 head에 대한 대기 요청을 이어간다.
  - PR이 합쳐지거나 닫히면, 사본이 다른 브랜치·detached·기본 브랜치로 옮기면, 같은 브랜치의 열린 PR이 다른 PR로 바뀌면, 세션이 보관되거나 지워지면 감시가 끝난다. 끝나는 감시는 아직 시작하지 않은 깨우기를 먼저 지우고 그 일을 옛 PR 번호의 기록으로 남긴 뒤에야 새 PR의 감시를 연다. 사본이 브랜치를 떠난 것은 화면의 읽기와 서버의 읽기가 알리고, 수동 읽기는 알리지 않는다. 그 읽기는 GitHub를 묻기 전에 사본의 지금 브랜치가 아닌 감시를 끝내므로, GitHub를 읽지 못해도 떠난 브랜치의 감시는 끝난다. 감시는 그 알림을 받은 차례에 사본의 브랜치를 다시 보고, 사본이 그 읽기가 본 브랜치에서 이미 옮겼으면 알림을 버린다. 그래서 늦게 끝난 앞 브랜치의 읽기가 새 브랜치의 감시를 끝내지 않는다. GitHub의 답이 감시에 쓰이는 것은 그 답을 받은 차례에 사본이 아직 물었던 브랜치 위에 있을 때뿐이다. 사본이 다른 브랜치로 옮긴 뒤 늦게 온 앞 브랜치의 답은 버려지므로 끝난 감시를 되살리지 않는다. 실패 검사와 충돌의 자동 감시는 계속된다. 자동 시작을 끄면 깨우기는 카드로 남고, 카드는 지울 수 있으며, 연속 깨우기는 세 번까지다.
- **검사·충돌의 자동 깨우기.** 감시 중인 PR에서 새로 실패한 검사(지금 head 커밋에서 처음 실패로 본 검사)나 새 충돌이 보이면 에이전트를 깨운다. head가 바뀌면 실패와 충돌 기록을 새로 시작하고, 충돌은 풀릴 때까지 한 번만 깨운다.
  - PR의 base가 바뀌면(GitHub에서 PR을 다른 base로 돌렸다) 화면의 읽기든 서버의 읽기든 그것을 본 읽기가 앞 base의 비교에 대한 일을 끝낸다: 아직 시작하지 않은 깨우기를 지우고(`discarded`, `base_changed`) 그때의 검사 실패와 충돌을 새 base의 기준으로 삼는다. 기준은 깨우지 않는다. head가 같아도 그렇다.
  - 깨우기는 대기열에 Corral의 알림 요청을 하나 넣는다. 시작 선택(모델·팀·권한)은 세션에서 시작 선택이 남은 가장 최근 요청의 것이다. 세션의 자동 시작 설정을 따르고, 실행 중이면 그 실행이 끝난 뒤 시작한다. 그런 요청이 없으면 깨우지 않고 확인 필요 항목을 만든다.
  - 알림 글은 에이전트에게 쓰는 영어이고 "Note from Corral, not from the person"로 시작한다. PR 번호와 주소, 실패한 검사의 이름과 주소(열 개까지), 충돌이면 그 사실만 싣는다. 검사의 로그나 댓글 글은 싣지 않는다.
  - 대화에서 그 요청은 메타 줄에 "PR 감시가 보냄"(Sent by the PR watch)을 단다.
  - 한 PR에 아직 시작하지 않은 깨우기는 하나뿐이다. 그것이 대기하는 동안 head가 바뀌거나 PR이 열려 있지 않게 되면 서버가 그 카드를 지운다.
  - 사람의 요청 없이 연속 세 번 깨웠으면 더 깨우지 않고 확인 필요 항목을 만든다. 사람이 그 세션에 요청을 보내면 다시 센다.
  - 감시 상태는 깨우기 요청이 저장된 뒤에만 나아간다. 검사를 읽지 못했거나 목록이 비어 있으면 앞의 상태를 그대로 둔다.
  - 한 세션의 감시는 한 번에 한 읽기씩 나아간다. 겹친 읽기는 앞의 읽기가 감시 상태를 저장한 뒤 그 상태를 다시 읽고 판단하므로, 같은 실패를 두 읽기가 동시에 봐도 깨우기는 하나다.
- **대화의 리뷰·댓글 감시.** 사람은 사본의 열린 PR에 대해 대화별로 감시를 켜거나 끈다. 켠 시각부터 GitHub의 새 대화 댓글, 제출된 리뷰와 줄 댓글, 수정된 글을 읽는다. 현재 로그인 계정(알 수 없으면 PR 작성자)의 글, 숨긴 글, 자동 리뷰 접수 확인은 깨우지 않는다. 마지막으로 읽은 작성·수정 시각과 그 시각의 글 ID를 기억한다. 같은 글의 새 수정은 한 번 더 깨우고 같은 판은 한 번만 깨운다. 화면에서 PR을 읽어도 이 기준은 나아가지 않는다.
  - 한 번 읽은 변화는 대기 요청 하나가 된다. 실행 중이면 그 뒤에 서고 세션의 자동 시작 설정을 따른다. 새 요청은 대화의 현재 권한을 따른다. 알림에는 PR을 살펴보라는 Corral의 요청만 담고, 댓글은 작성자·직접 링크와 함께 별도 자료로 싣는다. 열 개까지 각각 200자 이내로 인용하며 생략한 글 수를 알린다. 댓글은 push·병합을 승인하지 않는다.
  - 댓글만으로 연속 열 번 깨우면 열 번째 요청까지 남기고 댓글 감시를 멈춘다. head 진행이나 새 검사 실패·충돌은 이 횟수를 새로 센다. 연속 여덟 번 읽기에 실패해도 멈춘다. 성공한 읽기는 실패 횟수를 지운다. 두 경우 모두 대화에서 중단 사유를 읽고 사람이 다시 켤 수 있다. 댓글 감시를 끄면 댓글만으로 생긴 대기 요청을 지운다. 같은 읽기에서 검사 실패·충돌도 발견해 자동 깨우기가 생기면 거기에 자료를 함께 싣고, 자동 깨우기는 대기열에 남는다. 대상 PR을 떠나면 해당 PR의 대기 요청을 지운다. 자동 감시의 한도와 확인 필요 기록은 독립적이다.
  - 작성 대화의 열린 PR 줄에서 깨우기 기록 앞에 “리뷰·댓글에 에이전트 깨우기” 스위치를 둔다. 감시 설정을 처음 읽거나 저장하는 동안에는 누를 수 없다. 확인한 설정을 표시하고 화면에 보이는 PR 번호에만 적용한다. 그 PR의 자동 중단 사유 한 줄을 스위치 옆에 보인다. 다시 켜면 그 줄이 사라진다. 닫힌 PR·보관된 대화에서는 해당 PR의 중단 사유만 보일 수 있다. 다른 PR의 중단 기록은 가져오지 않는다. 설정을 읽거나 바꾸지 못하면 같은 곳에서 다시 읽을 수 있다. 로그인하지 않았으면 기존 터미널 로그인 안내를 보인다. 검토 전용 대화와 프로젝트 PR 목록에는 이 스위치를 두지 않는다.
- **깨우기 기록.** 감시가 새 실패나 충돌을 보고 한 일은 기록에 남는다: 깨웠다(`woke`), 깨우지 않고 건너뛰었다(`skipped`: 시작하지 않은 깨우기가 이미 있다, 연속 세 번 깨웠다, 깨울 시작 선택이 없다), 대기 중인 깨우기를 지웠다(`discarded`: head가 바뀌었다, PR의 base가 바뀌었다, PR이 열려 있지 않다, 사본이 그 브랜치를 떠났다, 같은 브랜치의 다른 PR로 바뀌었다, 세션을 보관했다). 지우기는 그 요청이 아직 대기 중일 때만 되고, 대기열이 먼저 그 요청을 시작했으면 지우지 않았으므로 기록하지 않는다. 각 줄은 그 일의 시각, 사유, 그때의 head 커밋(head가 바뀌어 지웠으면 새 head도), 깨운 까닭이 된 변화(실패한 검사의 이름 열 개까지, 충돌)다. 검사 이름은 자격 증명과 절대 경로를 가린 뒤 하나에 120자까지 남긴다.
  - PR 줄은 그 PR의 기록이 있을 때만 "깨우기 기록 N"(Wake log N)을 둔다. 누르면 작은 창에 최근 기록이 새것부터 보인다. 오늘의 기록은 시각만, 그 전 것은 날짜와 시각을 보인다. 결과 낱말(깨움·건너뜀·지움)은 굵다. 새 변화로 깨운 줄은 사유를 되풀이하지 않고 변화(실패한 검사, 충돌)만 말한다. 기록이 없으면 이 자리는 없다.
  - 기록은 세션마다 최근 50줄까지 남는다. 이 기록은 검사·충돌의 자동 깨우기를 다룬다.
- **확인 필요.** 감시 중인 PR의 리뷰 결정이 바뀌었거나 새 리뷰·댓글이 있으면, 또는 자동 깨우기가 멈췄거나 깨울 시작 선택이 없으면 [확인 필요](inbox.md)의 `pull_request` 항목이 생긴다. 항목은 종류만 말하고 댓글 글은 싣지 않으며, 주 버튼은 그 세션의 변경 탭을 연다. 리뷰·댓글 항목은 변경 탭이 그 PR을 GitHub에서 읽으면 사라진다. 대화의 작업 칩이 하는 수동 읽기는 지우지 않는다. 댓글 감시를 직접 켠 대화만 리뷰와 댓글로 깨운다.
- **gh가 없거나 쓸 수 없을 때.** 열 것이 있을 때(기본 브랜치에 없는 커밋이 있을 때)만 줄이 그 이유와 다음 단계를 한 번 말하고, 행동은 없다.
  - `gh`가 없다: "GitHub CLI(gh)를 설치하면 여기서 PR을 엽니다"(Install the GitHub CLI (gh) to open pull requests here).
  - 로그인하지 않았고 대화에 작업 사본이 있으면 **터미널에서 로그인**(Sign in from the terminal)으로 작업 사본에 새 터미널 탭을 열고 기본 셸의 입력 줄에 `gh auth login`을 채운다. Enter는 사람이 누른다. 로그인이 끝나면 대화의 PR을 새로 읽고 터미널은 열린 채로 둔다. 작업 사본이 없는 대화와 프로젝트 목록에는 로그인 버튼이 없다. 로그아웃 상태인 프로젝트 목록은 현재 필터를 다시 확인해 다른 대화나 창에서 로그인해도 갱신한다.
  - 읽지 못했다(네트워크 등): "PR을 읽지 못했습니다"(Couldn't read the pull request)와 "다시 시도".

## 계약

- **gh 실행.** 서버가 `gh`를 자식 프로세스로 실행한다.
  - 작업 폴더는 Corral 데이터 폴더 안의 `pull-requests`(서버가 켜질 때 만든다)이고, 저장소는 늘 `--repo <owner>/<name>`으로 준다. 저장소의 Git 설정이나 hook을 `gh`가 읽지 않게 하기 위해서다.
  - 환경에 `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`, `GH_PAGER=cat`을 더한다. 사람의 `gh` 설정(로그인)은 그대로 쓴다.
  - 한 번에 30초까지 기다리고, 넘으면 프로세스를 끝내고 결과를 모름으로 둔다.
  - 토큰을 읽거나 묻지 않는다. `gh`의 출력은 로그에 남기지 않는다. PR 읽기는 [프로젝트의 열린 PR 목록](#프로젝트의-열린-pr-목록)의 실패 분류를 쓴다. PR 캡처 이미지의 대상 저장소 조회가 HTTP 404이거나 권한 정보가 없으면 `gh auth status --hostname github.com`으로 확인한다. 이 명령이 0이 아닌 종료 코드를 반환하면 `gh_signed_out`이다. 실행 파일이 없거나 응답 시간이 초과되면 로그아웃으로 판단하지 않는다.
- **저장소.** 원본 폴더에 설정된 `remote.origin.url`(`insteadOf` 재작성 전의 값)이 `https://github.com/<owner>/<name>(.git)`, `git@github.com:<owner>/<name>(.git)`, `ssh://git@github.com/<owner>/<name>(.git)`일 때만 GitHub 저장소다.
- **기본 브랜치.** 원본 폴더의 `git symbolic-ref refs/remotes/origin/HEAD`가 있으면 그것이고, 없으면 `gh repo view <owner>/<name> --json defaultBranchRef`로 읽는다. 서버가 켜져 있는 동안 연결마다 기억한다.
- **PR 읽기.** `GET /api/v1/sessions/:sessionId/pull-request`, 질의 `remote=1`이면 GitHub도 읽는다. 질의 `passive=1`은 수동 읽기다.
  - 로컬: 사본의 브랜치, HEAD, `refs/remotes/origin/<branch>`(없으면 원격 브랜치 없음)에 대한 앞섬·뒤처짐, 기본 브랜치에 없는 커밋 수.
  - GitHub: `gh pr list --repo <r> --head <branch> --state all --limit 20 --json number,url,state,isDraft,title,headRefName,headRefOid,baseRefName,updatedAt,statusCheckRollup,reviewDecision,mergeable,headRepositoryOwner,headRepository`. head 저장소가 `<r>`인(대소문자 무시) PR만 쓴다. `--head`는 브랜치 이름으로만 거르므로, 포크의 같은 이름 브랜치에서 연 PR은 여기서 빠진다. 열린 것이 있으면 그것을, 없으면 `updatedAt`이 가장 늦은 것을 고른다. 열린 것이 여럿(base가 다른 PR)이면 이 서버가 이 세션의 그 브랜치에서 연 PR, 그다음 감시 기록이 이 세션의 그 브랜치에서 감시 중인 PR(서버가 다시 켜져도 남는다), 그런 PR이 열려 있지 않으면 `updatedAt`이 가장 늦은 열린 PR이다. 감시에는 고른 그 PR을 넘긴다. 결과는 읽은 시각과 함께 세션과 브랜치마다 서버 메모리에 남고, `remote=1`이 없는 읽기는 그 남은 결과를 함께 돌려준다.
  - 계보: 화면의 읽기가 위 목록을 읽은 뒤 `gh pr list --repo <r> --state open --limit 100 --json number,url,state,isDraft,title,headRefName,headRefOid,baseRefName,updatedAt,headRepositoryOwner,headRepository`로 저장소의 열린 PR을 읽는다. `headRepositoryOwner.login`과 `headRepository.name`이 `<r>`과 같은(대소문자 무시) PR만 쓴다. 체인은 브랜치에서 아래로(그 브랜치를 head로 하는 PR의 base로) 기본 브랜치에 닿을 때까지, 위로(그 브랜치를 base로 하는 PR의 head로) 더 없을 때까지 따라간다. 아래 체인의 각 브랜치는 head로 하는 PR이 하나, 기본 브랜치가 아닌 체인의 각 브랜치는 그 위의 PR이 하나여야 한다. 상태(`status`)는 `linear`, `forked`, `cycle`, `broken`, `truncated`이고, 목록이 한도(100)만큼 왔으면 다른 까닭이 없을 때 `truncated`다. 위아래로 쌓인 PR이 보이지 않아도 그렇다. 브랜치 읽기에서 고른 이 세션의 열린 PR이 목록에 없으면(목록이 한도에서 잘렸다) 그 PR을 목록에 더해 체인을 만든다. 그래서 그 PR이 목록 밖에 있어도 레일은 `truncated`로 보인다. `root`는 레일의 가장 아래 브랜치이고, 이 세션의 브랜치를 head로 하는 열린 PR이 둘 이상이면 `null`이다. `position`과 `total`은 `linear`일 때만 있다. 결과(`stack`)는 읽은 시각(`observedAt`)과 함께 세션과 브랜치마다 메모리에 남는다. 목록을 읽지 못하면 앞의 레일도 버린다.
  - Corral의 계보: 부모 세션(`parent`)은 `{ sessionId, title, branch }`이고 `branch`는 부모 사본의 지금 브랜치(detached이거나 사본이 없으면 `null`)다. 레일 칸의 `session`은 부모·조부모 세션 가운데 그 칸의 브랜치에 있는 세션이고, `decision`은 그 세션의 가장 최근 리뷰 결정과, 그 결정의 tree가 그 세션에 저장된 마지막 작업 tree 관측과 다른지(낡음)다. 이 읽기는 저장된 것만 읽는다.
  - 화면의 읽기(`passive=1`이 없는 읽기)가 GitHub를 읽으면 그 결과를 감시에 화면의 읽기로 넘긴다. 감시는 그때 리뷰·댓글 수를 본 것으로 적고 `review`·`remarks` 사유를 지운다. 서버의 읽기는 서버의 읽기로 넘긴다.
  - 수동 읽기는 `remote=1`과 함께 오지 않으며, 남은 결과가 없어 GitHub를 읽었더라도 그 결과를 감시에 넘기지 않는다. 그 결과는 메모리에 남는다.
  - 응답은 `PullRequestView`(`packages/contracts`)다: 줄이 없는 경우(`hidden`과 그 이유), PR 없음(행동과 지난 PR), PR 있음(PR과 push 필요 여부), `gh_missing`, `gh_signed_out`, `read_failed`.
  - 사본의 브랜치를 읽은 뒤의 응답은 그 브랜치(`branch`)를 싣는다: 줄이 없는 경우와 `gh` 실패도 같다(Paddock 없음과 detached에는 없다).
  - PR 있음과 PR 없음은 사본의 HEAD(`head`), GitHub를 읽은 시각(`observedAt`), 그 PR(PR 없음이면 지난 PR)의 깨우기 기록(`wakes`, 새것부터)을 함께 싣는다. PR 요약은 GitHub가 말한 head 커밋(`headSha`)과 base·head 브랜치(`baseRefName`, `headRefName`)를 싣는다. PR을 연 응답이 주소만 주고 목록에서 그 PR을 찾지 못했으면 `headSha`는 `null`이고 두 브랜치는 보낸 요청의 것이다. 사본의 HEAD로 채우지 않는다.
  - 레일이 있으면 PR 있음과 PR 없음은 `lineage: { stack, parent }`를 싣는다. PR 없음에 열기 행동이 있고 base를 고를 수 있으면 `baseOptions`(기본 브랜치가 먼저, 다음이 부모 브랜치와 그 세션)를 싣는다.
- **초안.** `POST /api/v1/sessions/:sessionId/pull-request/draft`, 본문 `{ operationId, base? }`. `base`가 없으면 저장소의 기본 브랜치다. 다른 값은 그 세션의 base 선택지에 있을 때만 받고, 아니면 거절한다. `base`는 Git 브랜치 이름이어야 한다: 공백·제어 문자·`~^:?*[\`, `..`, `@{`, `//`가 없고, `-`·`/`·`.`으로 시작하지 않으며, 경로 한 마디가 `.`으로 시작하지 않고, `/`·`.`·`.lock`으로 끝나지 않으며 `@` 하나나 `HEAD`가 아니다. 아니면 요청 모양에서 `SCHEMA_INVALID`로 거절한다. 같은 `operationId`에 다른 `base`를 보내면 다른 요청이다. 돌려주는 것은 `{ title, body, head, base, repository, mergeBase, source, proofImages?, inheritedFromParent? }`이고 `source`는 `model` 또는 `commits`다. `repository`는 초안이 견준 PR 저장소(`<owner>/<name>`), `base`는 견준 base 브랜치, `mergeBase`는 고정한 base 커밋과 head 커밋의 merge base 커밋(정할 수 없으면 `null`)이다.
  - 초안은 먼저 비교를 불변 커밋으로 고정한다. head는 사본의 HEAD 커밋이다. base 커밋은 사본의 `refs/remotes/origin/<base>`가 가리키는 커밋이고, 그 ref가 없으면 기본 브랜치는 로컬 `<base>`의 커밋, 레일 목록으로만 확인된 부모 브랜치는 그 브랜치를 head로 하는 같은 저장소의 열린 PR이 말한 head 커밋(이 사본에 그 커밋이 있을 때)이다. 커밋 목록은 `<base 커밋>..<head 커밋>`, diff 통계와 diff는 merge base 커밋과 head 커밋 사이다. 작업 트리와 `HEAD` 같은 움직이는 이름은 읽지 않으므로 커밋하지 않은 변경은 초안에 들어가지 않는다. 상속 커밋 수와 Proof Brief의 base tree도 같은 고정 커밋으로 만든다.
  - base 커밋을 정할 수 없으면 비교가 없다: 커밋 목록과 diff를 만들지 않고 모델을 부르지 않으며, 본문의 "## Summary"는 이 사본에서 `<base>`와의 비교를 읽을 수 없어 커밋과 변경을 싣지 않았다고 말한다. 제목은 브랜치 이름, `mergeBase`는 `null`이다.
  - `inheritedFromParent`는 부모가 있고, 사본이 부모에게서 갈라진 그 사본이며(그 세션의 첫 사본(`session_worktrees.copy_generation`이 1)이고 서브세션 시작 체크포인트 `sub_<세션>`의 tree가 사본의 `base_tree`와 같다), 사본의 시작 커밋(`session_worktrees.base_commit`)이 HEAD의 조상인 서브세션에만 있다: `{ commits, parentSessionId, parentTitle, forkCommit, baseTree }`. `forkCommit`은 `base_commit`, `baseTree`는 Brief가 견주는 `base_tree`다. `commits`는 `git rev-list --count <원격 base 커밋>..<forkCommit>`이다. 원격 base 커밋은 위에서 고정한 base 커밋 가운데 `refs/remotes/origin/<base>`나 레일 목록의 PR head 커밋에서 온 것이고, 그런 커밋이 없으면 `null`이다. 로컬 `<base>`로 세지 않는다. 부모가 지워졌으면 없다.
  - base 선택지는 부모 세션의 사본이 브랜치 위에 있고, 그 브랜치가 기본 브랜치도 이 세션의 브랜치도 아니며, 사본에 `refs/remotes/origin/<부모 브랜치>`가 있거나 남은 레일 목록에 그 브랜치를 head로 하는 열린 PR이 있을 때 `[기본 브랜치, 부모 브랜치]`다. 레일 목록으로만 확인된 부모 브랜치를 고르면 base 커밋은 그 PR의 head 커밋이고, 이 사본에 그 커밋이 없으면 위의 비교 없는 초안이다.
  - 모델 입력은 base·head 브랜치, 커밋 목록(12,000자까지), diff 통계(12,000자까지), diff(40,000자까지)다. 넘는 부분은 잘리고 `[truncated]`가 붙는다. 시스템 지침은 `apps/server/src/pull-requests/prompt.ts`에 있다. 대화 기록은 넣지 않는다.
  - 모델 답은 `{ "title", "body" }` JSON이다. 제목은 첫 줄만 쓰고, 비거나 읽을 수 없으면 커밋 목록 초안으로 간다.
  - **증빙.** 본문의 "## Testing"과 "## Decision"은 서버가 기록에서 그대로 옮긴다. 모델 요청에는 넣지 않는다.
    - [Proof Brief](proof-brief.md) 절에는 초안 head 커밋의 tree와 선택한 base와의 merge base tree를 사용한다. 두 tree와 각 관측의 출처가 맞아야 현재 증빙이다. 열기는 본문과 상관없이 GitHub에서 원격 head와 비교의 merge base를 확인한다(아래 열기). 본문에 이 절이 있으면 확인한 비교로 절을 다시 쓴다. 확인되지 않은 비교에는 Stale을 표시하고, 원격 head를 확인하지 못하면 Testing 절에도 그 사실을 적는다.
    - 기준은 head 커밋의 tree다. 검사는 자기가 돈 tree를 기록하므로, 그 tree가 head 커밋의 tree와 같을 때만 이 커밋의 결과다. 기록 시각으로 견주지 않는다.
    - 줄은 검사마다 하나다. 지금 등록된 검사가 설정의 순서대로 먼저 오고, 등록에서 빠졌지만 기록이 있는 검사가 뒤에 온다. 이름은 등록된 이름, 빠진 검사는 돌 때 기록된 이름이다.
    - 끝난(`completed`) 기록 가운데 head 커밋의 tree에서 돈 가장 최근 것이 있으면 그 판정이다: `passed`, `failed`, `inconclusive`. 그 뒤에 다른 내용에서 돈 기록이 있어도 이 줄은 바뀌지 않는다.
    - 그런 기록이 없고 다른 tree에서 끝난 기록이 있으면 `not run on this commit`이고 가장 최근 판정을 괄호 안에 덧붙인다(`passed on different contents`).
    - 끝난 기록이 없으면 `not run`이다. 취소됐거나 오류로 끝났거나 판정하지 않은 기록은 끝난 기록이 아니다.
    - 줄이 하나라도 있으면 목록 앞에 "Recorded by Corral for the contents of this commit:" 한 줄이 온다.
    - 싣는 것은 검사의 이름과 판정뿐이다. 명령, 출력, 종료 코드, 경로는 싣지 않는다.
    - "## Decision"은 이 세션을 대상으로 시작된(`started`) 가장 최근 회의 인계가 가리키는 결정 버전에서 온다. 그 버전이 뒤에 대체됐어도 이 일을 시작한 버전을 쓴다. 목표 한 문단, 완료 기준이 있으면 "Acceptance criteria:"와 목록, 기각한 대안이 있으면 "Rejected alternatives:"와 목록이다. 원래 회의를 읽을 수 없으면 이 절은 없다.
    - 사람의 검토 판단(승인·수정 요청)과 브라우저 주석은 싣지 않는다.
  - 모델 요청은 팀 도우미와 같은 작업 기록(`model_operations`)을 쓴다. 같은 `operationId`는 한 번만 보내고, 요청이 끊기면(대화상자를 닫으면) 멈춘다.
- **열기.** `POST /api/v1/sessions/:sessionId/pull-request`, 본문 `{ operationId, title, body, head, base, repository, mergeBase, proofImages? }`. `head`, `base`, `repository`, `mergeBase`는 초안이 돌려준 비교 그대로다. `base`의 모양은 초안과 같다. 서버는 PR을 만들거나 캡처를 올리기 전에 이 비교를 다음 차례로 확인한다.
  - `repository`가 사본의 지금 origin 저장소와 다르면 열지 않고 `REVISION_CONFLICT`(`repository_changed`)로 거절한다.
  - 같은 저장소에서 그 브랜치를 head로 하고 요청의 `base`를 base로 하는 열린 PR을 `gh pr list --repo <r> --head <branch> --base <base> --state open --limit 100`으로 본다. 그 가운데 head 커밋이 `head.commit`인 PR이 있으면 새로 열지 않고 그 PR을 돌려준다. 응답을 잃은 재전송도 이 조회가 먼저라서 PR이 둘 생기지 않는다. head 커밋이 다른 PR만 있으면 그 PR을 결과로 돌려주지 않고 `REVISION_CONFLICT`(`branch_moved`)다. 요청의 base로 열린 PR이 없을 때만 그 브랜치의 열린 PR(`--base` 없이 `--limit 100`)을 보고, 다른 base로 열린 같은 저장소 PR이 있으면 그 PR을 결과로 돌려주지 않고, 새로 열지도 않고 `REVISION_CONFLICT`(`other_base`)로 거절한다. base 조회가 한도만큼 와서 끝까지 읽지 못했으면 `other_base`로 거절하지 않는다. 포크의 같은 이름 브랜치에서 연 PR은 후보가 아니다.
  - 요청한 브랜치에 열린 PR이 없고 사본의 브랜치와 HEAD가 `head`(브랜치와 커밋)와 다르면 `REVISION_CONFLICT`(`branch_moved`)로 거절한다.
  - 그 세션의 base 선택지에 `base`가 없으면 `REVISION_CONFLICT`(`base_unavailable`)다. 사본에서 다시 고정한 merge base가 `mergeBase`와 다르면(초안 뒤에 base가 옮겨 비교가 바뀌었다) `REVISION_CONFLICT`(`base_moved`)다.
  - 본문과 상관없이 GitHub에서 비교를 확인한다. `gh api repos/<r>/commits/<branch> --jq .sha`가 답한 원격 head가 `head.commit`과 다르면 `REVISION_CONFLICT`(`head_moved`)다. `gh api repos/<r>/compare/<base>...<head 커밋>`이 답한 merge base 커밋이 `mergeBase`와 다르면 `REVISION_CONFLICT`(`base_moved`)다. 어느 쪽도 새 초안을 받아야 다시 열 수 있다. GitHub가 답하지 못하면 거절하지 않고 확인하지 못한 비교로 둔다: Proof Brief 절은 Stale이고 캡처는 올리지 않는다. 초안이 base 커밋을 정하지 못해 `mergeBase`가 `null`이면 merge base는 견주지 않는다.
  - 입력 본문과 증빙을 반영한 본문에 각각 UTF-8 65,536바이트 제한을 적용한다. 입력이 넘으면 본문을 분석하기 전에 `body_too_large`로 거절한다.
  - 캡처 오류의 `reason`은 재동의가 필요하면 `consent_changed`, 프로젝트 신뢰가 해제됐으면 `untrusted_project`, 작업 tree가 바뀌었으면 `uncommitted`, 비교 base가 다르면 `base_differs`다. 대상 검사 실패는 해당 검사의 `errorReason`을 전달한다.
  - 파일을 읽을 수 없으면 `capture_unavailable`, 이미지 크기 제한을 넘으면 `image_too_large`다. 게시 실패는 `upload_failed`, 게시 여부를 확인할 수 없으면 `upload_outcome_unknown`과 `REQUEST_OUTCOME_UNKNOWN`이다. 게시 뒤 PR 생성이 실패하면 `pr_create_failed_after_upload`, 생성 여부를 모르면 `pr_outcome_unknown_after_upload`다.
  - 캡처 동의(`consentFingerprint`)는 PR 저장소, base 브랜치 이름, head 브랜치와 커밋, merge base 커밋, 두 tree, 게시 대상과 정확한 캡처 쌍을 묶는다. 어느 하나라도 바뀌면(origin을 같은 커밋을 가진 다른 저장소로 바꿔도) 앞의 동의는 `consent_changed`다. 어느 증빙이 이 비교의 것인지는 여전히 tree로 정한다.
  - 만든 PR은 위의 base 조회로 같은 저장소에서 base와 head 커밋이 요청과 같은 열린 PR로 찾는다. 서버는 그 번호를 세션과 브랜치에 기억하고, 그 브랜치에 열린 PR이 여럿이면 확인 읽기와 감시는 그 PR을 쓴다. 감시가 그 PR을 보기 시작하면 번호가 감시 기록에 남아, 서버가 다시 켜진 뒤의 읽기와 감시도 같은 PR을 고른다. 브랜치 조회가 한도(20)에서 잘려 기억하거나 감시 중인 PR 번호가 목록에 빠졌으면, 감시를 바꾸거나 끝내기 전에 `gh pr view <번호> --repo <r>`로 그 PR의 상태를 직접 확인한다. 그 조회가 일시 오류로 실패하면 기존 감시를 바꾸지 않고 읽기 실패로 돌려준다.
  - PR은 `gh pr create --repo <r> --head <branch> --base <base> --title <title> --body-file <임시 파일>`로 연다. `<base>`는 요청의 base다. 임시 파일은 Corral 데이터 폴더 안에 0600으로 만들고 끝나면 지운다.
  - 결과는 같은 `operationId`의 재요청에 처음 결과로 돌아간다. 30초를 넘겨 결과를 모르면 `REQUEST_OUTCOME_UNKNOWN`이고, 화면은 브랜치로 다시 읽어 확인한다.
  - push는 이 명령에 들어 있지 않다. 화면이 push 확인을 거친 뒤 Git 보기의 push 명령을 먼저 보낸다.
- **push 확인.** `POST /api/v1/sessions/:sessionId/pull-request/push-check`, 본문 `{ head, base, repository, mergeBase }`(초안이 돌려준 비교 그대로). `origin`의 fetch URL과 Git이 해석한 `origin` push URL(`git remote get-url --push --all origin`)이 모두 `repository`와 같은지 먼저 확인하고(`repository_changed`), 사본의 브랜치와 HEAD가 `head`와 다르면(기본 브랜치나 detached로 옮긴 경우 포함) `branch_moved`, 이어 `base_unavailable`, `base_moved`를 확인한다. 모두 `REVISION_CONFLICT`다. `origin/HEAD`가 없어도 GitHub(`gh`)는 전혀 호출하지 않고 아무것도 쓰지 않는다. 통과하면 `{ ok: true }`다.
- **서브세션.** 서브세션 PR의 base는 요청이 따로 말하지 않으면 저장소 기본 브랜치다. 부모 브랜치를 base로 쓰는 것은 사람이 대화상자에서 고를 때뿐이다.
- **감시 기록.** `pull_request_watches`에 세션마다 한 줄: 브랜치, PR 번호·주소·base(GitHub가 말한 그 PR의 `baseRefName`), 감시가 본 head, 그 head에서 실패로 본 검사 이름, 충돌 여부, 연속 깨우기 수, 리뷰 결정, 감시가 본 리뷰·댓글 수와 화면이 본 수, 아직 시작하지 않은 깨우기의 entryId, 확인 필요 사유, 시작·끝 시각. 서버가 다시 켜지면 끝나지 않은 감시를 잇는다. 세션을 지우면 그 줄도 지운다.
- **깨우기 기록.** `pull_request_wake_events`에 한 일마다 한 줄: 세션, PR 번호, 시각(주입한 시계), `outcome`(`woke`·`skipped`·`discarded`), `reason`(`new_change`·`pending_wake`·`wake_limit`·`no_start`·`newer_push`·`base_changed`·`pr_closed`·`branch_changed`·`pr_replaced`·`session_archived`), head 커밋, 새 head(`newer_push`만), 변화(`checks_failed`·`conflicting`)와 실패한 검사 이름(가린 뒤 하나에 120자, 열 개까지), 깨우기의 entryId. `discarded`는 대기 중인 요청을 실제로 지웠을 때만 남는다. 읽을 때도 검사 이름을 다시 가리고 120자·열 개로 자르므로 앞서 저장된 줄도 같은 모양으로 나간다. 세션마다 최근 50줄을 넘는 것은 지운다. 세션을 지우면 그 줄들도 지운다. 화면에는 `PullRequestWakeEvent`(`packages/contracts`)로 간다.
- **댓글 감시 API.** `GET /api/v1/sessions/:sessionId/pull-request/watch`는 `{ enabled, number, stopReason, events }`를 돌려준다. 같은 경로의 `PUT { enabled, number }`는 그 대화가 보고 있는 PR의 댓글 감시를 바꾼다. 같은 선택은 시작 시각과 기록을 유지한다. 없는 대화는 `TARGET_NOT_FOUND`, PR이 닫혔거나 바뀌면 `REVISION_CONFLICT`, 잘못된 본문은 `SCHEMA_INVALID`다. 아직 연결된 PR이 없으면 먼저 PR을 조회하며, GitHub 읽기 오류는 위의 공통 코드와 사유를 따른다. 검토 전용 세션이나 보관한 세션에서 켤 수 없다.
  - 대화별 최근 50개 기록을 최신순으로 읽는다. 기록은 해당 PR 번호, head와 시각을 남긴다. 깨우기는 대기 요청 ID, 시작한 Run ID, 자료 전송이 확인된 Run ID와 출처(종류·글 ID·작성자·링크·새 글/수정·판의 시각·첨부에 실렸는지)를 반환한다. 대기 중에는 Run ID가 없고, 첨부 해시가 그 Run의 `model.attachments_sent`에 기록되기 전에는 읽은 Run ID가 없다. 시작 선택이 없어 건너뛴 기록은 `no_start`와 출처를, 중단 기록은 한도에 도달한 경우 `comment_limit` 또는 `read_failure_limit`, 대상이 사라진 경우 `pr_closed`(병합 포함)·`pr_replaced`·`branch_changed`·`session_archived`를 남긴다. 기록 API는 댓글 본문을 싣지 않는다.
- **감시 읽기.** PR 읽기와 같은 `gh pr list`에 `comments,reviews` 필드를 더한다. 검사의 이름은 `name`(CheckRun) 또는 `context`(StatusContext), 주소는 `detailsUrl` 또는 `targetUrl`이다. 2분 주기와 시각은 주입한 타이머와 시계를 쓴다. 서버 종료 뒤 도착한 읽기 결과는 깨우기나 읽기 실패로 기록하지 않는다.
- **깨우기 요청.** 대기 요청 `SessionEntry`에 `pullRequest: { number, headSha }`가 붙는다. 사람의 요청이 저장되면 그 세션의 연속 깨우기 수를 0으로 되돌린다.
- **확인 필요 항목.** 종류는 `pull_request`이고 [확인 필요](inbox.md)의 검토 묶음에 든다. 요약은 PR 번호와 사유(`review`, `remarks`, `wakes_stopped`, `no_start`) 하나다.

## 수용 시나리오

```gherkin
Scenario: 커밋을 올리고 PR을 연다
  Given 세션의 Paddock 브랜치에 기본 브랜치에 없는 커밋 두 개가 있고 원격에 그 브랜치가 없다
  Then PR 줄에 "올리고 PR 열기"가 있다
  When 사람이 누르고 초안을 고친 뒤 "PR 열기"를 누른다
  Then 브랜치가 push되고 그 제목과 본문으로 PR이 열린다
  And 줄은 새 PR 번호와 "열림"을 보인다

Scenario: 합쳐진 PR 뒤의 새 커밋
  Given 브랜치의 PR #7이 합쳐졌고 그 뒤 브랜치에 새 커밋이 하나 있다
  Then PR 줄은 지난 PR #7과 "합쳐짐"을 보이고 "올리고 PR 열기"가 있다

Scenario: gh가 없고 열 것도 없다
  Given gh가 설치돼 있지 않고 기본 브랜치에 없는 커밋이 없다
  Then PR 줄은 없다

Scenario: 에이전트가 셸로 연 PR을 찾는다
  Given 에이전트가 run_command로 gh pr create를 실행해 그 브랜치의 PR을 열었다
  When 그 실행이 끝난다
  Then PR 줄은 그 PR을 보인다

Scenario: 응답을 잃은 열기
  Given PR 열기의 응답을 잃었다
  When 같은 요청을 다시 보낸다
  Then 새 PR을 만들지 않고 이미 열린 PR을 돌려준다

Scenario: 초안 뒤에 origin이 다른 저장소로 바뀌었다
  Given 대화상자를 연 뒤 원본 폴더의 origin이 다른 GitHub 저장소를 가리킨다
  When 사람이 "올리고 PR 열기"를 누른다
  Then push 확인이 REVISION_CONFLICT(repository_changed)로 거절하고 브랜치는 push되지 않는다

Scenario: 그사이 커밋이 늘었다
  Given 대화상자를 연 뒤 에이전트가 커밋을 하나 더 했다
  When 사람이 "PR 열기"를 누른다
  Then 서버는 REVISION_CONFLICT로 거절하고 PR을 열지 않는다

Scenario: 모델 없이 초안
  Given 쓸 수 있는 모델이 없다
  When 대화상자를 연다
  And 그 세션에 검사 기록도 등록된 검사도 없다
  Then 제목은 가장 최근 커밋의 제목이고 본문은 커밋 목록과 "Not run"이다

Scenario: 이 커밋에서 돈 검사만 이 커밋의 결과다
  Given 검사 typecheck가 head 커밋의 내용에서 통과했고 lint는 그 전의 내용에서만 통과했다
  And 등록된 검사 e2e는 돈 적이 없다
  When 대화상자를 연다
  Then "## Testing"은 "typecheck: passed", "lint: not run on this commit (passed on different contents)", "e2e: not run"을 보인다

Scenario: 모델이 쓴 검증 문장은 싣지 않는다
  Given 모델의 초안 본문에 "## Testing" 아래 "All tests pass"가 있다
  And 그 세션에 검사 기록이 없다
  Then 본문의 "## Testing"은 "Not run"이고 "All tests pass"는 없다

Scenario: 회의에서 시작한 일의 PR
  Given 이 세션이 회의 인계로 시작됐고 그 결정에 완료 기준과 기각한 대안이 있다
  When 대화상자를 연다
  Then 본문은 "## Testing" 앞에 "## Decision"으로 목표, 완료 기준, 기각한 대안을 보인다

Scenario: 처음 본 실패는 깨우지 않는다
  Given 감시가 시작될 때 PR의 검사 하나가 이미 실패해 있다
  Then 대기열에 아무것도 생기지 않고 PR 줄이 실패를 보인다

Scenario: 새로 실패한 검사가 깨운다
  Given 감시 중인 PR의 다른 검사가 새로 실패했다
  When 2분 주기 읽기가 그것을 본다
  Then 대기열에 PR 감시의 알림 요청이 하나 생기고 세션의 자동 시작대로 시작한다
  And 같은 실패로 다시 깨우지 않는다

Scenario: 연속 세 번 뒤 멈춘다
  Given 사람의 요청 없이 같은 PR로 세 번 깨웠다
  When 네 번째 새 실패가 보인다
  Then 깨우지 않고 확인 필요에 pull_request 항목이 생긴다

Scenario: 대기 중인 깨우기가 낡았다
  Given 깨우기 요청이 아직 시작하지 않았는데 에이전트가 새 커밋을 올렸다
  Then 서버가 그 깨우기 카드를 지운다
  And 깨우기 기록에 "discarded · newer_push"가 옛 head와 새 head로 남는다

Scenario: 깨우기 기록이 깨운 일과 건너뛴 일을 말한다
  Given 감시 중인 PR의 검사 test가 새로 실패해 깨우기가 대기열에 있다
  When 그 깨우기가 시작하기 전에 같은 head에서 충돌이 새로 보인다
  Then 깨우기는 하나뿐이다
  And 깨우기 기록은 새것부터 "skipped · pending_wake"(충돌)와 "woke · new_change"(test)다

Scenario: 대화를 열어도 리뷰 알림은 남는다
  Given 감시 중인 PR에 새 댓글이 있어 확인 필요에 pull_request 항목이 있다
  When 사람이 그 세션의 대화를 열어 작업 칩이 PR을 수동으로 읽는다
  Then 확인 필요 항목은 그대로다
  When 사람이 변경 탭을 연다
  Then 확인 필요 항목이 사라진다

Scenario: 사본이 PR보다 앞서면 낡음이다
  Given 열린 PR의 head가 a1b2c3d이고 사본의 HEAD가 그 뒤의 커밋 e4f5a6b다
  Then PR 줄은 "관측 · a1b2c3d" 대신 "낡음"을 보인다
  And 대화의 작업 칩에도 낡음 표시가 붙고, 칩의 창은 "낡음 · a1b2c3d → e4f5a6b"를 보인다

Scenario: 사본이 감시 중인 브랜치를 떠난다
  Given PR #12를 감시하고 그 깨우기가 대기열에 있다
  When 사본이 PR이 없는 다른 브랜치나 detached나 기본 브랜치로 옮기고 서버가 그 세션을 읽는다
  Then 감시가 끝나고 대기 중인 깨우기가 지워진다
  And #12의 깨우기 기록에 "discarded · branch_changed"가 남는다

Scenario: GitHub를 읽지 못해도 떠난 브랜치의 감시는 끝난다
  Given PR #12를 감시하고 있다
  When 사본이 다른 브랜치로 옮기고 화면이 그 세션을 읽는데 GitHub를 읽지 못한다
  Then #12의 감시가 끝난다

Scenario: 늦게 온 앞 브랜치의 답은 감시를 되돌리지 않는다
  Given PR #12를 감시하는 동안 그 브랜치를 묻는 GitHub 읽기가 늦어지고 있다
  When 사본이 PR #13이 있는 브랜치로 옮겨 #13의 감시가 시작된 뒤 #12의 답이 온다
  Then 감시는 #13 그대로다

Scenario: 늦게 끝난 앞 브랜치의 읽기는 새 감시를 끝내지 않는다
  Given 사본이 앞 브랜치에 있을 때 시작한 화면의 읽기가 GitHub의 기본 브랜치를 묻느라 늦어지고 있다
  When 사본이 PR #13이 있는 브랜치로 옮겨 #13의 감시가 시작된 뒤 그 읽기가 이어진다
  Then 감시는 #13 그대로다

Scenario: 대기열이 먼저 시작한 깨우기는 지운 것으로 적지 않는다
  Given 감시 중인 PR의 깨우기가 대기열에 있다
  When 서버가 그 깨우기를 지우려는 사이 대기열이 먼저 그 깨우기를 시작한다
  Then 깨우기 기록에 discarded가 없다

Scenario: 겹친 읽기도 한 번만 깨운다
  Given 감시 중인 PR의 검사 test가 새로 실패했다
  When 두 읽기가 동시에 그 실패를 본다
  Then 깨우기는 하나이고 기록의 woke도 하나다

Scenario: 대화에서 연 PR도 감시한다
  Given 대화의 작업 칩에서 PR 대화상자를 열었다
  When "PR 열기"가 성공한다
  Then 대화상자는 그 브랜치의 PR을 화면의 읽기로 다시 읽고 닫힌다
  And 그 PR의 감시가 시작된다

Scenario: 응답을 잃은 PR 열기는 브랜치를 읽어 확인한다
  Given PR 대화상자에서 "PR 열기"를 눌렀다
  When 연결이 끊겨 서버의 답이 오지 않는다
  Then 대화상자는 그 브랜치의 PR을 화면의 읽기로 읽는다
  And 그 읽기마저 실패하면 PR이 없다고 하지 않고 열렸는지 모른다고 말하며 "다시 읽기"를 둔다

Scenario: 확인 읽기가 다른 브랜치를 답하면 PR이 없다고 하지 않는다
  Given PR 열기의 결과를 모른다
  When 확인 읽기 전에 사본이 다른 브랜치로 옮겨 읽기가 그 브랜치를 답한다
  Then 대화상자는 PR이 없다고 하지 않고 열렸는지 모른다고 말하며 "다시 읽기"를 둔다
  And "PR 열기"는 누를 수 없다

Scenario: 서브세션 PR이 부모의 커밋을 함께 싣는다
  Given 부모가 기본 브랜치에 없는 커밋 두 개를 가진 채 서브세션을 열었고 서브세션이 커밋 하나를 더 했다
  When 서브세션에서 PR 대화상자를 연다
  Then "부모 <부모 세션>에서 상속된 커밋 2개 포함"이 보인다
  And 세션 Brief의 비교(갈라진 지점 · 기준 트리 → 작업 트리)와 PR의 비교(base → head)가 따로 보인다

Scenario: 서브세션 PR의 base로 올라간 부모 브랜치를 고른다
  Given 부모가 기본 브랜치에 없는 커밋 두 개를 origin/<부모 브랜치>에 올린 채 서브세션을 열었고 서브세션이 커밋 하나를 더 했다
  When 서브세션에서 PR 대화상자를 열고 base를 부모 브랜치로 바꾼다
  Then 상속 커밋 줄이 사라지고 "PR" 비교 줄은 부모 브랜치에서 시작한다
  And 커밋 목록과 diff는 서브세션이 더한 커밋 하나뿐이다
  When "PR 열기"를 누른다
  Then PR은 gh pr create --base <부모 브랜치>로 열린다

Scenario: base를 바꾸면 앞의 캡처 동의는 쓰이지 않는다
  Given 기본 브랜치를 base로 받은 초안의 캡처 동의가 있다
  When 같은 동의로 부모 브랜치를 base로 PR을 연다
  Then 서버는 consent_changed로 거절하고 캡처를 올리지 않는다

Scenario: 다른 base로 열린 PR은 응답을 잃은 열기의 결과가 아니다
  Given 사람이 부모 브랜치를 base로 PR 열기를 보냈고 응답을 잃었다
  And 그사이 같은 브랜치에 기본 브랜치를 향한 PR이 열렸다
  When 같은 요청을 다시 보낸다
  Then 서버는 그 PR을 돌려주지 않고 other_base로 거절하며 새 PR을 열지 않는다

Scenario: 끊김 없는 스택의 위치를 보인다
  Given 같은 저장소에 열린 PR #41(main ← a), #42(a ← b), #43(b ← c)가 있고 세션이 b에 있다
  When 변경 탭이 GitHub를 읽는다
  Then 계보 레일은 "main ← #41 ← #42 ← #43"이고 위치 2/3을 보인다

Scenario: 갈라지거나 끊긴 스택은 위치를 지어내지 않는다
  Given a 위에 열린 PR이 둘 쌓였거나, b의 PR이 향하는 브랜치에 열린 PR이 없거나, 이어 주는 PR이 포크에서 왔다
  When 변경 탭이 GitHub를 읽는다
  Then 계보 레일은 위치 대신 갈라짐 또는 끊김을 말하고 확인되지 않은 끝에 "?"를 둔다

Scenario: 수동 읽기는 저장소의 PR 목록을 읽지 않는다
  Given 대화의 작업 칩이 세션의 PR을 수동으로 읽는다
  Then 서버는 저장소의 열린 PR 목록을 읽지 않고 확인 필요 항목도 그대로다

Scenario: origin의 기본 브랜치가 없으면 상속 커밋 수를 말하지 않는다
  Given 서브세션 사본에 refs/remotes/origin/main이 없다
  When 서브세션에서 PR 대화상자를 연다
  Then 상속된 커밋이 "0개"라고 하지 않고, 들어 있을 수 있으나 수를 셀 수 없다고 말한다

Scenario: 캡처 게시 응답을 잃어도 같은 commit을 재사용한다
  Given 사람이 게시 대상을 확인하고 현재 Base·Head 캡처 쌍의 첨부를 선택했다
  When 브랜치 갱신 응답이 끊겼지만 다시 읽은 tip이 게시하려던 commit이다
  Then 서버는 그 commit의 이미지 링크를 영수증에 기록하고 PR을 연다

Scenario: gh를 쓸 수 없다
  Given gh가 설치돼 있지 않다
  Then PR 줄은 gh 설치를 말하고 행동이 없다
  And 서버는 토큰을 찾거나 묻지 않는다

Scenario: GitHub가 아니다
  Given 원격이 GitHub가 아니거나 원격이 없다
  Then PR 줄은 없다
```

## 보안·성능·접근성

- `gh`는 사람의 로그인으로 GitHub에 쓴다. 이 화면의 PR 열기는 사람이 대화상자에서 누를 때만 일어나고, 에이전트를 통하지 않는다.
- PR 본문은 공개된다. 초안은 Paddock과 원본 폴더의 절대 경로를 상대 경로로 바꾸고, 사람이 보내기 전에 본다. 증빙도 같은 칸에 들어가므로 사람이 고치거나 지울 수 있다. 회의 결정의 글은 회의에서 사람이 채택한 것이지만 공개될 글로 쓴 것은 아니므로, 보내기 전에 읽을 것은 이 절이다.
- GitHub 호출은 사람이 연 화면이 읽을 때, 실행이 끝날 때, 감시 중인 PR을 2분마다 읽을 때 일어난다. 감시 중인 PR이 없으면 주기 조회가 없다. 저장소의 열린 PR 목록(계보 레일)은 사람이 연 화면의 GitHub 읽기에서만 읽는다.
- 깨우기는 사람 없이 유료 실행을 시작한다. 자동 감시는 처음 본 실패로 깨우지 않고 연속 세 번까지 깨운다. 사람이 켠 댓글 감시는 외부 글을 [출처가 있는 첨부 자료](transparent-context.md)로 보낸다.
- 행동 버튼은 접근 이름이 그 행동이고, 상태는 글로 말한다(색만으로 말하지 않는다).
