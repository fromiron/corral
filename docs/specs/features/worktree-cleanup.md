# 작업 사본 정리

설정에서 정리할 때를 고르면 서버가 워크스페이스의 프로젝트를 살핀다. 서버를 시작할 때, 설정을 저장할 때, 한 시간마다 검사한다. 다섯 규칙은 처음에 모두 꺼져 있다. 사람은 규칙을 켜지 않아도 [프로젝트의 회수 후보 목록](../workbench.md#문맥형-설정)에서 사본 하나를 지울 수 있다.

## 설정

`GET /api/v1/settings/worktree-cleanup`은 `{ revision, rules }`을 읽는다. `PUT`은 같은 형식으로 저장한다. revision은 워크스페이스 설정 파일을 읽은 판이다. 다른 설정을 포함해 파일이 바뀌었으면 `REVISION_CONFLICT`를 받고 다시 읽는다.

| rules 필드 | 기본값 | 해당하는 사본 |
| --- | --- | --- |
| `worktreeOnDelete` | `false` | 사람이 대화 삭제를 요청하면서 사본 세대를 따로 확인하지 않은 경우. 사본을 보호하면 대화도 남긴다. |
| `worktreeOnMerge` | `false` | 현재 사본 세대와 HEAD에 해당하는 PR 병합 근거가 있는 경우. |
| `worktreeAfterDays` | `null` | 사본 생성과 대화의 마지막 요청·메시지·실행 활동 중 가장 최근 시점에서 지정한 일수가 지난 경우. 1–3650일. |
| `worktreeSettledAfterDays` | `null` | 대화가 정리된 시점과 마지막 활동 중 더 최근 시점에서 지정한 일수가 찬 경우. 0–3650일. |
| `worktreeUnchanged` | `false` | 정리했거나 보관한 대화에서 사본 HEAD가 기본 브랜치에 포함된 경우. 원격이 없는 저장소는 프로젝트의 현재 브랜치를 본다. |

원본에서 직접 일하는 대화는 정리할 사본이 없다. 하위 대화·PR 검토·예약 실행의 사본도 자기 세대로 판정한다. 자체 정리 상태가 없는 하위 대화는 같은 프로젝트에서 활동을 마치고 정리된 부모의 정리 시점을 쓸 수 있다. 사람이 다시 활성화하거나 고정한 하위 대화는 자기 상태를 따른다. PR 검토 사본을 만들었다는 사실만으로 병합으로 판정하지 않는다. 예약의 미래 회차는 현재 대화의 실행 상태와 구별한다. 회수한 뒤에도 다음 회차는 자신의 사본을 만들 수 있다.

## 회수와 기록

`GET /api/v1/projects/:projectId/worktree-candidates`에서 읽은 행의 `sessionId`, `copyGeneration`과 새 `commandId`를 사용한다. `POST /api/v1/projects/:projectId/worktree-candidates/:sessionId/remove`에 `{ commandId, copyGeneration }`을 보내면 서버는 해당 세대의 보호 이유를 삭제 직전에 다시 확인하고 영수증을 돌려준다. 같은 명령을 다시 보내면 같은 영수증을 읽는다. 다른 대상이나 세대로 명령 ID를 재사용하거나 사본이 교체됐으면 `REVISION_CONFLICT`다.

`GET /api/v1/projects/:projectId/worktree-cleanup/receipts`에서 최근 기록을 읽는다. 기록은 명령 ID, 프로젝트·대화 ID, 사본 세대, 시각, 실행 계기, 해당 규칙, 결과(`removed` 또는 `kept`)와 보존 이유를 담는다. 규칙의 조건을 채우지 않은 사본은 그 이유를 남긴다. 확인하는 동안 해당 규칙을 끄거나 기간을 바꾸면 그 판정으로 사본을 지우지 않고 설정이 바뀐 이유를 기록한다. 규칙이 모두 꺼져 있으면 자동 정리가 사본을 읽거나 처리하지 않는다. 결과는 프로젝트에 남아 서버를 다시 열거나 대화를 지운 뒤에도 읽을 수 있다. 후보 목록과 자동 정리는 같은 [보호 이유](../workbench.md#문맥형-설정)를 적용한다.
