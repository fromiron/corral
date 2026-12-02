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
| 2 | 두 벌 합치기 | adapter가 없고 컴포넌트마다 킷 API 하나다. 옛 variant·size 이름을 쓰는 호출부가 없다. Corral 래퍼와 킷 컴포넌트의 이름이 겹치지 않는다(AgentLanes 등). design guard 중 "공유 컨트롤의 hover에 accent를 쓰지 않는다"가 `components/ui`까지 본다(지금은 `adapters`만 보며, 킷 `card.tsx`의 secondary가 `hover:bg-accent/80`이다. 이 테마의 accent는 회색이다). | 대기 |
| 3 | 입구 하나 | 도메인 컴포넌트도 `@corral/react/components`로 나가고, `@corral/react`는 컴포넌트를 내보내지 않는다. | 대기 |
| 4 | 문서 | 킷 README의 출처·각색 기록이 남을 자리를 정하고, DESIGN.md와 AGENTS.md의 "kit" 규칙을 새 구조에 맞춘다. | 대기 |

## 확인 방법

- 단계마다 `pnpm lint`, `pnpm typecheck`, `pnpm test`, Studio 빌드, 스모크 E2E.
- 화면이 그대로인지는 모델 없는 서버에서 같은 화면들을 걸으며 모든 요소의 계산된 스타일(모서리, 색, 여백, 글자 크기, 크기)을 전후로 비교한다. 1·3단계는 차이가 없어야 한다. 2단계는 차이가 나는 요소마다 이유를 적는다.

## 다음

2단계. 두 벌인 것과 쓰는 파일 수(2026-12-02, 킷 폴더 밖):

| 컴포넌트 | adapter API를 쓰는 파일 | 킷 이름(`Kit…` 등)을 쓰는 파일 | adapter가 더한 것 |
|---|---:|---:|---|
| Button | 211 | 9 | 옛 variant·size 이름, 밀도를 따르는 크기, 아이콘 크기, 파괴적·경고·미디어 색, 여러 줄 |
| Dialog | 48 | 2 | shadcn식 하위 컴포넌트 |
| Select | 49 | 0 | 옵션 목록 API |
| Tooltip | 47 | 0 | |
| Menu(킷 Dropdown) | 23 | 0 | Base UI 메뉴 다리(410줄) |
| Popover | 17 | 0 | |
| Checkbox | 14 | 1 | |
| Badge | 9 | 18 | |
| Card | 6 | 6 | |
| ScrollArea | 4 | 0 | |

Button, Badge, Card는 끝났다. Button은 킷 Button 하나가 adapter의 동작(밀도를 따르는 크기, 아이콘 children, `data-slot`, 기본 `type`)과 `tone`(destructive, warning)을 갖는다. Badge는 킷의 variant(solid, dot)·color·size만 쓰고, Card는 부품을 제 이름으로 내보낸다. 화면에서 바뀐 것은 사이드바 열기 버튼의 아이콘(16→14px, compact 밀도의 icon 버튼 규칙)뿐이다.

남은 adapter와 정한 방향:

| adapter | 킷에 같은 이름이 있나 | 방향 |
|---|---|---|
| checkbox | 없음(킷은 CheckboxGroup·CheckboxItem) | Corral 부품으로 `components/ui`에 옮긴다. `KitCheckbox…` 별칭은 제 이름으로 |
| popover | 없음 | Corral 부품으로 옮긴다 |
| tooltip | 있음 | 킷 Tooltip이 `shortcut`, `escapeThrough`, `refuseOpen`을 받는다. `Kbd`는 Corral 부품으로 남는다 |
| scroll-area | 있음 | 킷 ScrollArea가 adapter의 선택(`scrollFade`, `scrollbarGutter`, `hideScrollbars`, `chainVerticalScroll`)을 기본 꺼진 prop으로 받는다. adapter의 기본값(양방향, `size-full`)은 호출부가 적는다 |
| dialog | 있음 | 킷 DialogContent가 `data-slot`, 번역된 닫기 이름, 높이 제한, `variant="media"`를 갖는다. `DialogPopup` 별칭과 쓰지 않는 prop(`bottomStickOnMobile`, footer `variant`)은 지운다. `DialogPanel`은 Corral 부품으로 남는다 |
| select, menu | 있음(킷 Select, Dropdown) | 읽고 정한다 |
| input, textarea, skeleton, side-panel-frame, splitter, tabs-closable, tab-strip, preview-cards, utils | 없음 | `components/ui`로 옮긴다 |
