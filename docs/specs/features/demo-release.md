# 기능 명세: 데모·출시 — 측정 가능한 출시 근거

- 기준: [제품 계약](../product-contract.md), [일반 대화](conversation-work.md)
- 비목표: 자동 공개 배포, 유료 공급자 호출 자동화

## 안내 데모

`/demo`에서는 실제 모델이나 프로젝트 없이 일반 요청을 보내고 진행과 결과를 확인한다. 모의 실행임을 표시한다.

## 수용 조건

1. `pnpm test:performance`는 개발 서버를 측정하지 않는다. production 최적화 fixture를 별도 빌드하고 Chromium·1280×800·장비·Node·실제 JS/CSS hash를 기록한다. 정상 앱 빌드에서는 `/performance`가 열리지 않는다.
2. 같은 Run에서 작업 20개, 완료 실행 100개와 활성 실행 하나, SQLite에 저장한 과거 이벤트 10,000개를 실제 HTTP/SSE·RunSession·Timeline·[실행 트리](execution-monitor.md)로 재생한다. 브라우저에서 실행 101개를 확인하고 오래된 기록과 최근 기록의 상세를 연다. 로컬 서버 Coordinator를 통과하는 100개 지시와 초당 50개 목표 텍스트 프레임 중 HTTP 접수 p95≤200ms, 서버 domain commit→다음 paint 기회 p95≤300ms를 검사한다. 실제 수신률을 기록하고 49fps 미만이면 실패한다.
3. Timeline DOM은 60행 미만이다. 텍스트가 계속 들어오는 동안에도 과거 기록을 선택하고 상세를 열고 닫을 수 있다. 관측 관계가 달라지지 않으면 실행 트리를 다시 그리지 않는다.
4. CDP CPU profile, 집계 flamegraph, 서버 commit 시각과 개별 latency samples를 저장한다. commit 전후 각각 500ms를 주입한 반례가 두 latency 예산을 모두 실패시키는지 검사한다. 합성 agent 부하로 실행한 로컬 HTTP/SSE/SQLite 측정을 실제 LLM 또는 원격 네트워크 성능이라고 부르지 않는다.
5. 일반 개발과 PR CI에서는 Chromium으로 일반 대화의 전송·재접속과 설정 없는 새 요청을 확인한다. 상세 흐름은 확장 검증에서 다룬다.
6. 모든 증거를 동일한 source SHA256에 묶는다. 유료 smoke는 일반 gate에 포함하지 않는다. 별도 opt-in smoke의 동일 source·성공·최대 10 calls/256 output tokens per call을 확인해야 최종 `release:check`가 통과한다. 없는 결과·실패 결과·다른 source 결과를 통과로 취급하지 않는다.
7. 패키지 inventory는 실제 설치된 모든 전이 의존성의 버전과 선언 라이선스를 담고, 알 수 없는 라이선스는 release를 막는다. SPDX JSON과 배포된 notice를 생성하되 로컬 설치 경로를 출력하지 않는다.

Proof Brief를 열 때의 공개 증거 발행과 별도로, 요청 결과 묶음은 보존된 로컬 기록만 읽는다. 이 조회나 원본 반영은 상대 경로·기준·조언·파일 오류를 실행의 공개 내보내기에 넣지 않는다.

## 검증 연결

- 성능: `apps/studio/e2e/performance/performance.spec.ts`와 실행 트리 렌더링 검사.
- 출시 gate: `tools/release/release.test.ts` 및 opt-in live smoke.

## 공개 실행 기록

로컬 공개 내보내기는 formatVersion 1이며 이벤트 순번으로 시점을 선택할 수 있다. 해제된 본문은 cleared로 표시한다. 요청 구획 본문, 사용자 메시지, 경로와 자격 증명은 포함하지 않는다. 실행에 연결된 Proof Brief와 회의 결정 출처도 공개 가능한 필드만 보존한다. 지원하지 않는 버전은 열 때 명시적으로 거절한다.

실행에 연결된 Proof Brief를 열면 공개 가능한 스냅샷을 보관한다. 내보내기는 해당 실행에 마지막으로 연결된 스냅샷을 사용한다. 공개 기록에 원문 바이트를 넣지 않는다.

Studio에서는 [실행 기록](execution-monitor.md)에서 대화에 연결된 시점을 읽는다. 별도 파일 저장·불러오기나 녹화 샘플 화면은 제공하지 않는다. 모델 없이 직접 실행할 때는 시뮬레이션 데모를 사용한다.
