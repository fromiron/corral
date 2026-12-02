# 디자인 킷 승격

`packages/react/src/design-kit/`에 복사해 둔 디자인 킷을 Corral이 직접 소유하는 컴포넌트로 올리고, 그 폴더를 없앤다. 킷 원본과 Corral adapter가 같은 이름으로 두 벌 있는 것을 하나로 합친다. 화면의 규칙은 [DESIGN.md](../../DESIGN.md)가 정한다.

## 정한 것

- 쓰는 것만 올린다. 2026-12-02 기준으로 킷 코드 102개 중 97개를 Corral이 쓴다. 쓰지 않는 다섯(`adapters/separator.tsx`, `components/agent/`의 `agent-handoff`, `agent-routines`, `agent-status-pill`, `agent-tasks`)은 지운다.
- 두 벌인 컴포넌트는 킷 API 하나로 합친다(primary, secondary, tertiary, ghost 같은 킷의 이름). Corral에만 있는 것(파괴적 동작의 색 등)은 그 컴포넌트에 흡수하고, 옛 이름(default, outline, destructive…)은 호출부에서 바꾼다. adapter와 `packages/react/src/ui/` 재수출은 없앤다.
- 입구는 `@corral/react/components` 하나다. 킷에서 온 기본 컴포넌트와 Corral의 도메인 컴포넌트가 같은 입구로 나간다.
- 자리는 킷 원본의 배치를 따른다: `src/components/ui`, `src/components/agent`, `src/components/blocks`, `src/components/sidebar-app`, `src/lib`, `src/hooks`. 킷 안의 상대 경로가 그대로 유지된다. `tokens.css`는 `src/tokens.css`다.
- `~/Toys/design_kit`은 이제 참고 자료다. 새 조각은 손으로 가져와 이 컴포넌트에 합친다.
- radius는 이미 Tailwind 기본값을 따른다(fromiron/corral#285).

## 단계

| 단계 | 내용 | 끝난 모습 | 상태 |
|---|---|---|---|
| 1 | 옮기기 | `design-kit/`의 파일이 위 자리로 옮겨지고, 입구가 `@corral/react/components`다. 쓰지 않는 다섯과 `ui/` 재수출이 없다. lint 그룹·baseline, Biome, design guard, DESIGN.md가 새 경로를 가리킨다. 동작과 화면은 그대로다. | 끝남 |
| 2 | 두 벌 합치기 | adapter가 없고 컴포넌트마다 킷 API 하나다. 옛 variant·size 이름을 쓰는 호출부가 없다. Corral 래퍼와 킷 컴포넌트의 이름이 겹치지 않는다(AgentLanes 등). design guard 중 "공유 컨트롤의 hover에 accent를 쓰지 않는다"가 `components/ui`까지 본다. | 끝남 |
| 3 | 입구 하나 | 도메인 컴포넌트도 `@corral/react/components`로 나가고, `@corral/react`는 컴포넌트를 내보내지 않는다. | 끝남 |
| 4 | 문서 | 킷 README의 출처·각색 기록이 남을 자리를 정하고, DESIGN.md와 AGENTS.md의 "kit" 규칙을 새 구조에 맞춘다. | 대기 |

## 확인 방법

- 단계마다 `pnpm lint`, `pnpm typecheck`, `pnpm test`, Studio 빌드, 스모크 E2E.
- 화면이 그대로인지는 모델 없는 서버에서 같은 화면들을 걸으며 모든 요소의 계산된 스타일(모서리, 색, 여백, 글자 크기, 크기)을 전후로 비교한다. 1·3단계는 차이가 없어야 한다. 2단계는 차이가 나는 요소마다 이유를 적는다.

## 다음

2단계에서 한 것: `adapters/`가 없다. Button, Badge, Card, Tooltip, ScrollArea, Dialog, Select는 킷 컴포넌트 하나가 adapter의 동작을 흡수했고(옛 이름과 `Kit…` 별칭은 호출부에서 바꿨다), Menu는 Corral 부품으로 `components/ui/menu.tsx`에 있고 킷의 행은 `DropdownItem`이다. adapter가 아니던 Corral 부품은 `components/ui`로 옮겼다. 쓰지 않던 킷 CardButton과 media 변형, 그 토큰을 지웠다. 화면 비교에서 바뀐 것은 사이드바 열기 버튼의 아이콘(16→14px)뿐이다. 스크롤 영역은 키보드 포커스 때 윤곽선이 보인다.

3단계에서 한 것: Corral의 도메인 컴포넌트와 그 옆 도우미 97개가 `@corral/react/components`로 나가고 `@corral/react`는 컴포넌트를 내보내지 않는다. 겹친다고 적었던 AgentLanes·AgentSteering·DecisionInbox·ModelPicker는 `components/`에 있는 킷 컴포넌트의 이야기 파일이었고 두 번째 컴포넌트가 아니었다. 화면 비교에서 바뀐 것은 없다.

4단계: 킷 README(`components/README.md`)의 출처·각색 기록이 남을 자리를 정하고, DESIGN.md와 AGENTS.md에서 `design-kit`과 adapter를 말하는 규칙을 지금 구조(킷에서 온 컴포넌트가 Corral의 것이고, `~/Toys/design_kit`은 참고 자료)에 맞춘다.
