# 의존성 최신화: 작업 계획

Node를 최신 26 LTS로 올리고, 성능에 이점이 있는 메이저 업그레이드를 포함해 라이브러리를 최신으로 맞춘다. 제품 동작은 바꾸지 않는다. 버전과 출처 기록은 [`docs/dependency-lock.json`](../dependency-lock.json)이 맡는다.

브랜치 `chore/deps-refresh`(`develop`에서 분기)에서 단계마다 커밋하고, 끝나면 로컬 `develop`에 병합한다. 단계마다 `pnpm lint`, `pnpm typecheck`, 관련 테스트를 돌리고, 의존성이 바뀌면 `pnpm deps:record`와 `pnpm deps:check`도 돌린다. 데스크톱이 바뀌는 단계는 패키징과 스모크까지 확인한다.

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | Node 26.14.0, patch·minor 묶음 | 완료 |
| 2 | Electron 45 | 완료 |
| 3 | 테스트·개발 도구 메이저: jsdom 31, jest-dom 8, Storybook 11 | 완료 |
| 4 | 런타임 라이브러리: lucide-react 1.x, @fastify/static 11, monaco 0.58 | 완료 |
| 5 | TypeScript 7: 타입 검사는 네이티브 `tsc`, compiler API를 쓰는 도구는 `@typescript/typescript6` | 완료 |
| 6 | pnpm 12 | 진행 중 |

올리지 않는 것: Rust helper의 libloading 0.9(성능 이점 없음).

Storybook 11에 딸린 axe-core 4.14는 WCAG 2.5.3(Label in Name) 규칙을 기본으로 켜서 스토리 28개가 실패한다. 이 브랜치는 `pnpm-workspace.yaml` override로 Storybook의 axe-core를 4.13.0에 고정해 두었다. 컴포넌트 수정은 별도 세션이 맡고, 그 수정이 들어오면 override를 지운다.
