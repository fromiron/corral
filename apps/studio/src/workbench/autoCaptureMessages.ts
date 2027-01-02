import type {
  ScreenProposal,
  VisualCapturePair,
  VisualCapturePreparation,
} from '@corral/contracts';
import { FROZEN_INSTALL_COMMAND } from '@corral/react';
import { createTranslator, useLocale, useTranslations } from 'use-intl';

export const captureInstallCommands: Record<VisualCapturePreparation, string> = {
  pnpm_frozen: FROZEN_INSTALL_COMMAND,
  npm_ci: 'npm ci --ignore-scripts',
};

export function missingNpm({
  reason,
  detail,
  message,
}: {
  reason?: string;
  detail?: string;
  message?: string;
}) {
  return (
    detail === 'missing_npm' ||
    reason === 'missing_npm' ||
    (reason === 'runtime_unavailable' && Boolean(message?.includes('missing_npm')))
  );
}

const en = {
  title: 'Automatic screen capture',
  compare: 'Compare before and after for {name}.',
  target: '{route} · {viewports}',
  desktop: 'Desktop',
  mobile: 'Mobile',
  anonymous: 'Anonymous',
  signedIn: 'Signed in',
  explain:
    'Corral will install dependencies and run both versions of the app in temporary folders on this computer.',
  runOnly: 'Corral will run both versions of the app in temporary folders on this computer.',
  automatic:
    'With Always allow, Corral will also automatically run the app after later agent changes.',
  suggested: 'Launch method suggested by the agent',
  staticFiles:
    'Corral serves the pinned static HTML files directly without running repository commands. Page scripts still run in an isolated browser.',
  staticAutomatic: 'With Always allow, scripts an agent edits later will also run automatically.',
  pathAfterApproval: 'Enter the screen path after approval',
  staticMethod: 'Serve static files directly',
  noInstall: 'No install',
  staticTrust: 'Capture only if you trust the page scripts in both versions.',
  method: 'Preview method',
  staticDetails: 'Static preview details',
  blocked:
    'Blocked {count, plural, one {# external request} other {# external requests}}. External CDN assets may be missing.',
  blockedWrites:
    'Corral blocked {count, plural, one {# write request} other {# write requests}} during capture.',
  proposed: '{count, plural, one {# screen} other {# screens}} to compare before and after',
  guidedSearch: 'Guided screen search',
  guidanceBrief:
    'If a screen won’t open or looks identical, Corral sends its text and a screenshot to the model used for this run. Up to 6 extra calls, which may cost more.',
  guidanceData:
    'If an action fails or the captures are identical, guided search can send the same model the page’s visible text and element names, plus a screenshot if the model accepts images.',
  guidanceLimits:
    'With guided search on, Pi can make up to 6 extra calls in total per run. The search lasts up to 90 seconds, with up to 8 actions per screen. Extra charges may apply.',
  mayRetry:
    'With guided search off, Pi can make up to 1 extra call per run for a text-only retry to choose screens.',
  external: 'Automatic capture uses 0 extra model calls for external agents.',
  guidanceNotice: 'New option for automatic capture',
  guidanceOff:
    'Guided screen search is off for this project. You can change it later in project settings.',
  enableGuidance: 'Enable guided search',
  disableGuidance: 'Turn off guided search for the approved preview',
  keepOff: 'Keep off',
  action: {
    click: 'Click {target}',
    hover: 'Hover over {target}',
    fill: 'Enter “{value}” in {target}',
    select: 'Select “{value}” in {target}',
    press: 'Press {key} on {target}',
    ready: 'Wait for {target}',
  },
  previousUnavailable: 'The previous version could not open this state.',
  readyOnlyAfter: 'Only the new version had the ready signal.',
  reached: 'Last state reached',
  identical: '{route} · No visible difference',
  retried: 'Corral called the model one more time to choose screens again.',
  screenCalls: '{count, plural, one {# extra model call} other {# extra model calls}}',
  missed: 'Not confirmed on screen',
  missedAt: 'Not confirmed at this size: {viewports}',
  notCaptured: 'Not captured.',
  otherStates: 'Captures of other screens',
  changedArea: 'Changed area',
  focusArea: 'Area to check',
  restIdentical: 'Every pixel outside the marked area is identical.',
  sameScreen: 'The search kept returning to the same screen.',
  fallback: 'Corral used its route selection rules.',
  reportMissing: 'The agent did not suggest a screen.',
  reportUnavailable: 'Corral could not read the agent’s screen suggestions.',
  identicalCapture: 'The captured screens showed no visible difference.',
  screenFailure: {
    missing: 'Corral could not find the requested element.',
    ambiguous: 'Several elements matched the same target.',
    unsafe: 'Corral blocked an unsafe screen action.',
    action: 'Corral could not complete the proposed action.',
    ready: 'The proposed screen did not reach the requested state.',
    unstable: 'The proposed screen kept changing.',
    navigation: 'The browser could not open the requested page.',
    identical: 'The proposed screens showed no visible difference.',
    incompatible: 'The preview does not support the proposed screens.',
    limit: 'The search reached its call or action limit.',
    timeout: 'The search stopped after 90 seconds.',
    stopped: 'The search was stopped before reaching this screen.',
    unavailable: 'Corral could not get usable instructions from the model.',
    replay: 'Corral could not replay this screen in a fresh window.',
  },
  missingScreens: 'Changed pages and files without verified screenshots',
  unselectedReason: {
    not_captured: 'Not captured',
    not_verified: 'Could not verify inclusion',
    failed: 'Capture failed',
  },
  claimed: 'The agent said this was included',
  priorNavigation: 'Opened in preview during the original run',
  source: {
    agent_proposal: 'Screen chosen by the agent',
    agent_retry: 'Screen chosen again by the agent',
    direct_file: 'Found from changed file',
    agent_navigation: 'Opened in preview during this run',
    saved_method: 'Reusing actions from a previous capture',
    component_import: 'Page importing changed component',
    saved_route: 'Saved route from earlier choice',
    recent_capture: 'Route from a recent capture',
    home_fallback: 'Default home screen',
    configured: 'Saved scenario',
  },
  afterOnly: 'After',
  noBefore: 'No screenshot from before the change',
  duringWork: 'Checked during the work',
  openFull: 'View full size',
  references: 'Reference images (captured during work · unverified version)',
  referenceAlt: 'Reference image {number}',
  changed: 'The {items} changed. Review the new settings before approving.',
  command_changed: 'start command',
  cwd_changed: 'working directory',
  install_changed: 'install method',
  dependencies_changed: 'dependency files',
  project_folder_changed: 'project folder',
  details: 'Commands and working directory',
  current: 'New settings',
  previous: 'Previously approved',
  command: 'Start command',
  cwd: 'Working directory',
  install: 'Install command',
  installCwd: 'Install directory',
  installEffects: 'During installation',
  mayRunCode: 'The installer may run package code.',
  noCode: 'The installer won’t run package code.',
  mayUseNetwork: 'It may use the network.',
  noNetwork: 'It won’t use the network.',
  dependencyFiles: 'Dependency file paths (some files may be missing)',
  morePaths: '{count, plural, one {# more path} other {# more paths}}',
  unspecified: 'Not specified',
  reapproval: 'The new preview needs your approval',
  none: 'No install step',
  npmRefused: {
    runtime_unavailable:
      'Corral couldn’t find the npm executable on this computer. Check that npm is installed outside the repository.',
    preparation_inputs_unsupported:
      'Check the dependencies in package.json and the .npmrc settings in both versions. Each version must track package-lock.json or npm-shrinkwrap.json at the project root.',
  },
  approve: 'Always allow',
  once: 'Only this time',
  dismiss: 'Dismiss automatic capture',
  state: {
    ask: 'Waiting for approval',
    approved: 'Automatic capture is on',
    declined: 'Automatic capture declined',
    off: 'Automatic capture is off',
  },
  turnOff: 'Turn off automatic capture',
  cancelPending: 'Turning it off cancels pending captures.',
  noOffer: 'You can allow automatic capture here when a preview is available to review.',
  loading: 'Reading capture settings',
  readFailed: 'Could not read capture settings.',
  saveFailed: 'Could not confirm the change. Check the latest settings before trying again.',
  stale: 'The preview configuration changed. Review it again before capturing.',
  retryFailed:
    'Could not confirm the capture request. Check the latest result before trying again.',
  capturing: 'Capturing screens',
  retry: 'Retry capture',
  specify: 'Specify route',
  notFound: 'Corral couldn’t find the changed screen.',
  prompt:
    'Couldn’t find the changed screen. Enter one path to capture it now and use it next time.',
  remember: 'Corral will use this path next time.',
  captureScreen: 'Capture screen',
  route: 'Screen path',
  invalid: 'Enter a path such as /checkout, without a host, query or fragment.',
  invalidStory:
    'Enter a local Storybook path such as {example}. The only optional parameter is viewMode=story.',
  unchangedHome:
    'No difference was visible on the home screen. The change may be on another screen.',
  unchangedRoute: 'No difference was visible on {route}. The change may be on another screen.',
  unchanged: 'No difference was visible. The change may be on another screen.',
  relatedUnchanged: 'Could not confirm a difference. You can review both images below.',
  unselected: 'Changed screens not captured',
  gaps: 'Not checked on screen',
  uncapturedProposals: 'Screens the agent suggested but Corral did not capture',
  version: {
    sessionBase: 'the version at the start of the conversation',
    runStart: 'the version at the start of the run',
    both: 'the versions at the start of the conversation and the start of the run',
  },
  omitted: {
    scope_changed:
      'The start command changed, so Corral skipped {version}. You can compare the next edit with the current version.',
    unavailable: 'Corral couldn’t capture {version}.',
  },
  uncertain: 'Screen kept moving, so the difference could not be confirmed',
  failure: {
    install: 'Could not install dependencies',
    start: 'Could not start the preview',
    browser: 'Could not capture the screen in the browser',
    readiness: 'The screen was not ready in time',
    cleanup: 'Could not confirm cleanup of the temporary folders',
    other: 'Could not capture the screen',
  },
  skipped: {
    unsupported_manager_yarn: 'Corral cannot prepare Yarn projects automatically yet',
    unsupported_manager_bun: 'Corral cannot prepare Bun projects automatically yet',
    unsupported_manager_pnpm:
      'Automatic capture can’t install dependencies with pnpm 9–11. Use pnpm 12 or register a preview service that installs its own dependencies.',
    unsupported_manager_npm:
      'Corral couldn’t prepare dependencies automatically. Check for npm on this computer. Both versions must track package-lock.json or npm-shrinkwrap.json at the project root.',
    no_preview_candidate: 'No compatible preview was found',
    unsupported_launch: 'Corral couldn’t use the suggested start command for automatic capture.',
    template_source:
      'Corral couldn’t find a way to start the app that renders this server template.',
    external_review: 'Automatic capture is unavailable for external reviews',
    independent_review: 'Automatic capture is unavailable for independent reviews',
    direct_mode: 'Automatic capture requires a worktree',
    superseded: 'A newer change replaced this capture',
    disabled: 'Automatic capture is off',
    not_approved: 'Automatic capture has not been approved',
    dismissed: 'No screens were captured for this change',
    no_visual_changes:
      'No screens were captured for this change. No changed files were identified as screen files.',
    capacity_exceeded: 'The capture queue was full',
    app_closed: 'Capture stopped because the app closed.',
    other: 'Automatic capture was skipped',
  },
};

const ko: typeof en = {
  title: '자동 화면 캡처',
  compare: '{name}의 변경 전후를 비교할 수 있습니다.',
  target: '{route} · {viewports}',
  desktop: '데스크톱',
  mobile: '모바일',
  anonymous: '익명',
  signedIn: '로그인 상태',
  explain: '이 컴퓨터의 임시 폴더에 의존성을 설치하고 변경 전후의 앱을 실행합니다.',
  runOnly: '이 컴퓨터의 임시 폴더에서 변경 전후의 앱을 실행합니다.',
  automatic: '항상 허용하면 이후 에이전트가 수정한 앱도 자동으로 실행합니다.',
  suggested: '에이전트가 제안한 실행 방법',
  staticFiles:
    '저장소 명령을 실행하지 않고 고정된 정적 HTML 파일을 직접 제공합니다. 페이지 안의 스크립트는 격리된 브라우저에서 실행됩니다.',
  staticAutomatic: '항상 허용하면 이후 에이전트가 수정한 스크립트도 자동으로 실행됩니다.',
  pathAfterApproval: '허용 후 화면 경로 입력',
  staticMethod: '정적 파일 직접 제공',
  noInstall: '설치 없음',
  staticTrust: '변경 전후 두 버전의 페이지 스크립트를 모두 신뢰할 때만 캡처하세요.',
  method: '미리보기 방식',
  staticDetails: '정적 파일 미리보기 정보',
  blocked: '외부 요청 {count, number}건을 차단했습니다. 외부 CDN 자원이 빠졌을 수 있습니다.',
  blockedWrites: '보내는 요청 {count, number}건을 막고 찍었습니다.',
  proposed: '변경 전후로 비교할 화면 {count, number}개',
  guidedSearch: '모델로 화면 다시 찾기',
  guidanceBrief:
    '화면을 열지 못했거나 차이가 없으면 화면의 글과 스크린샷을 이번 실행에 쓴 모델에 보냅니다. 최대 6번 더 호출하며 추가 비용이 들 수 있습니다.',
  guidanceData:
    '이 기능을 켜면 동작에 실패하거나 두 캡처가 같을 때만 이번 실행에 쓴 모델에 화면에 보이는 글과 요소 이름을 보낼 수 있습니다. 이미지 입력을 지원하면 스크린샷도 보낼 수 있습니다.',
  guidanceLimits:
    '켜면 Pi는 실행당 모델을 총 6번까지 더 호출할 수 있습니다. 최대 90초 동안 화면을 찾고 화면마다 최대 8번 조작합니다. 추가 비용이 들 수 있습니다.',
  mayRetry:
    '꺼 두어도 Pi는 화면을 다시 고르려고 텍스트만 보내 실행당 모델을 1번 더 부를 수 있습니다.',
  external: '외부 에이전트 사용 시 모델 추가 호출은 0회입니다.',
  guidanceNotice: '자동 캡처에 새 옵션이 생겼습니다',
  guidanceOff:
    '이 프로젝트에서는 ‘모델로 화면 다시 찾기’가 꺼져 있습니다. 나중에 프로젝트 설정에서 바꿀 수 있습니다.',
  enableGuidance: '모델로 화면 다시 찾기 켜기',
  disableGuidance: '기존 미리보기에서 모델로 화면 다시 찾기 끄기',
  keepOff: '꺼 두기',
  action: {
    click: '{target} 클릭',
    hover: '{target} 위에 마우스 올리기',
    fill: '{target}에 “{value}” 입력',
    select: '{target}에서 “{value}” 선택',
    press: '{target}에서 {key} 누르기',
    ready: '{target} 표시 대기',
  },
  previousUnavailable: '이전 버전에서는 이 상태를 열 수 없습니다.',
  readyOnlyAfter: '준비 신호는 변경 후 버전에만 있었습니다.',
  reached: '여기까지 열림',
  identical: '{route} · 차이를 확인하지 못했습니다',
  retried: '화면을 다시 고르느라 모델을 1번 더 불렀습니다.',
  screenCalls: '모델 추가 호출 {count, number}회',
  missed: '화면에서 확인하지 못한 변경',
  missedAt: '이 크기에서는 확인하지 못했습니다: {viewports}',
  notCaptured: '촬영하지 못했습니다.',
  otherStates: '다른 화면을 찍은 사진',
  changedArea: '달라진 부분',
  focusArea: '살펴볼 부분',
  restIdentical: '표시한 부분 밖은 픽셀이 모두 같습니다.',
  sameScreen: '화면을 찾는 동안 같은 화면이 반복됐습니다.',
  fallback: '경로 선택 규칙에 따라 화면을 골랐습니다.',
  reportMissing: '에이전트가 화면을 제안하지 않았습니다.',
  reportUnavailable: '에이전트가 제안한 화면을 확인하지 못했습니다.',
  identicalCapture: '촬영한 화면에서 차이를 확인하지 못했습니다.',
  screenFailure: {
    missing: '지정한 요소를 찾지 못했습니다.',
    ambiguous: '같은 조건에 맞는 요소가 여러 개였습니다.',
    unsafe: '안전하지 않은 동작을 차단했습니다.',
    action: '제안한 동작을 완료하지 못했습니다.',
    ready: '제안한 화면이 지정한 상태에 도달하지 못했습니다.',
    unstable: '제안한 화면이 계속 바뀌었습니다.',
    navigation: '브라우저에서 요청한 페이지를 열지 못했습니다.',
    identical: '제안한 화면에서 차이를 확인하지 못했습니다.',
    incompatible: '이 미리보기에서는 제안한 화면을 열 수 없습니다.',
    limit: '모델 호출 또는 화면 조작 한도에 도달했습니다.',
    timeout: '90초가 지나 화면 찾기를 멈췄습니다.',
    stopped: '이 화면을 열기 전에 탐색이 중단됐습니다.',
    unavailable: '모델에서 실행할 수 있는 동작을 받지 못했습니다.',
    replay: '새 창에서 이 화면을 다시 열지 못했습니다.',
  },
  missingScreens: '캡처로 확인하지 못한 변경 페이지와 파일',
  unselectedReason: {
    not_captured: '촬영하지 않음',
    not_verified: '포함 여부를 확인하지 못함',
    failed: '촬영 실패',
  },
  claimed: '에이전트가 포함됐다고 설명함',
  priorNavigation: '촬영 당시 연 미리보기 경로',
  source: {
    agent_proposal: '에이전트가 고른 화면',
    agent_retry: '에이전트가 다시 고른 화면',
    direct_file: '바뀐 파일에서 찾음',
    agent_navigation: '이번 실행 중 연 미리보기 경로',
    saved_method: '이전 촬영의 동작을 다시 사용',
    component_import: '바뀐 컴포넌트를 쓰는 화면',
    saved_route: '이전에 지정한 경로',
    recent_capture: '최근에 촬영한 경로',
    home_fallback: '기본 홈 화면',
    configured: '저장된 시나리오',
  },
  afterOnly: '변경 후',
  noBefore: '변경 전 사진은 없습니다',
  duringWork: '작업 중 확인한 화면',
  openFull: '크게 보기',
  references: '참고 이미지 (작업 중 촬영 · 버전 미확인)',
  referenceAlt: '참고 이미지 {number}',
  changed: '다시 허용하기 전에 바뀐 항목({items})을 확인해 주세요.',
  command_changed: '시작 명령',
  cwd_changed: '작업 폴더',
  install_changed: '설치 방법',
  dependencies_changed: '의존성 파일',
  project_folder_changed: '프로젝트 폴더',
  details: '명령과 작업 폴더 확인',
  current: '새 설정',
  previous: '이전에 허용한 설정',
  command: '시작 명령',
  cwd: '작업 폴더',
  install: '설치 명령',
  installCwd: '설치 폴더',
  installEffects: '설치 중 동작',
  mayRunCode: '패키지 코드를 실행할 수 있습니다.',
  noCode: '패키지 코드를 실행하지 않습니다.',
  mayUseNetwork: '네트워크를 사용할 수 있습니다.',
  noNetwork: '네트워크를 사용하지 않습니다.',
  dependencyFiles: '의존성 파일 경로(일부 파일은 없을 수 있음)',
  morePaths: '경로 {count, number}개 더 보기',
  unspecified: '지정되지 않음',
  reapproval: '새 미리보기를 다시 허용해야 합니다',
  none: '설치 단계 없음',
  npmRefused: {
    runtime_unavailable:
      '이 컴퓨터에서 npm 실행 파일을 찾지 못했습니다. 저장소 밖에 npm이 설치되어 있는지 확인하세요.',
    preparation_inputs_unsupported:
      '변경 전후 두 버전의 package.json 의존성과 .npmrc 설정을 확인하세요. 두 버전 모두 프로젝트 루트의 package-lock.json 또는 npm-shrinkwrap.json을 Git으로 관리해야 합니다.',
  },
  approve: '항상 허용',
  once: '이번만',
  dismiss: '자동 캡처 제안 닫기',
  state: {
    ask: '허용 대기 중',
    approved: '자동 캡처 켜짐',
    declined: '자동 캡처를 거절했습니다',
    off: '자동 캡처 꺼짐',
  },
  turnOff: '자동 캡처 끄기',
  cancelPending: '끄면 대기 중인 캡처가 취소됩니다.',
  noOffer: '검토할 미리보기가 생기면 여기에서 자동 캡처를 허용할 수 있습니다.',
  loading: '캡처 설정을 불러오고 있습니다',
  readFailed: '캡처 설정을 불러오지 못했습니다.',
  saveFailed:
    '변경 사항이 저장됐는지 확인하지 못했습니다. 최신 설정을 확인한 뒤 다시 시도해 주세요.',
  stale: '미리보기 설정이 바뀌었습니다. 다시 확인한 뒤 캡처해 주세요.',
  retryFailed:
    '캡처 요청이 접수됐는지 확인하지 못했습니다. 최신 결과를 확인한 뒤 다시 시도해 주세요.',
  capturing: '화면을 찍고 있습니다',
  retry: '다시 찍기',
  specify: '화면 지정',
  notFound: '바뀐 화면을 찾지 못했습니다.',
  prompt:
    '바뀐 화면의 경로를 찾지 못했습니다. 경로 하나만 입력하면 바로 찍고 다음부터 이 경로를 씁니다.',
  remember: '다음부터 이 경로를 씁니다.',
  captureScreen: '화면 찍기',
  route: '화면 경로',
  invalid: '호스트, 쿼리, 해시 없이 /checkout 같은 경로를 입력해 주세요.',
  invalidStory:
    'Storybook 경로를 {example} 형식으로 입력해 주세요. id 외에는 viewMode=story만 추가할 수 있습니다.',
  unchangedHome: '홈 화면에서는 차이가 보이지 않았습니다. 바뀐 화면이 다른 곳에 있을 수 있습니다.',
  unchangedRoute: '{route}에서는 차이가 보이지 않았습니다. 바뀐 화면이 다른 곳에 있을 수 있습니다.',
  unchanged: '차이가 보이지 않았습니다. 바뀐 화면이 다른 곳에 있을 수 있습니다.',
  relatedUnchanged: '차이를 확인하지 못했습니다. 아래에서 변경 전후 사진을 볼 수 있습니다.',
  unselected: '바뀌었지만 촬영하지 않은 화면',
  uncapturedProposals: '에이전트가 제안했지만 촬영하지 않은 화면',
  gaps: '화면에서 확인하지 못한 내용',
  version: {
    sessionBase: '대화 시작 시점의 버전',
    runStart: '실행 시작 시점의 버전',
    both: '대화 시작 시점과 실행 시작 시점의 버전',
  },
  omitted: {
    scope_changed:
      '시작 명령이 바뀌어 {version}은 건너뛰었습니다. 다음 수정부터는 지금 버전과 비교할 수 있습니다.',
    unavailable: '{version}의 화면을 촬영하지 못했습니다.',
  },
  uncertain: '움직이는 화면이라 차이를 확정할 수 없음',
  failure: {
    install: '의존성을 설치하지 못했습니다',
    start: '미리보기를 시작하지 못했습니다',
    browser: '브라우저에서 화면을 찍지 못했습니다',
    readiness: '시간 안에 화면이 준비되지 않았습니다',
    cleanup: '임시 폴더 정리를 확인하지 못했습니다',
    other: '화면을 찍지 못했습니다',
  },
  skipped: {
    unsupported_manager_yarn: 'Yarn 프로젝트는 아직 자동으로 준비하지 못합니다',
    unsupported_manager_bun: 'Bun 프로젝트는 아직 자동으로 준비하지 못합니다',
    unsupported_manager_pnpm:
      'pnpm 9~11에서는 의존성을 자동으로 설치할 수 없습니다. pnpm 12를 쓰거나 의존성을 직접 설치하는 미리보기 서비스를 등록하세요.',
    unsupported_manager_npm:
      '의존성을 자동으로 준비하지 못했습니다. 이 컴퓨터의 npm 설치 여부를 확인하세요. 변경 전후 두 버전 모두 프로젝트 루트의 package-lock.json 또는 npm-shrinkwrap.json을 Git으로 관리해야 합니다.',
    no_preview_candidate: '실행할 수 있는 미리보기를 찾지 못했습니다',
    unsupported_launch: '에이전트가 제안한 시작 명령을 자동 캡처에 사용할 수 없습니다.',
    template_source: '이 서버 템플릿을 화면에 표시할 앱의 실행 방법을 찾지 못했습니다.',
    external_review: '외부 검토에서는 자동으로 캡처하지 않습니다',
    independent_review: '독립 검토에서는 자동으로 캡처하지 않습니다',
    direct_mode: '자동 캡처에는 워크트리가 필요합니다',
    superseded: '더 최근의 변경이 있어 이번 캡처를 건너뛰었습니다',
    disabled: '자동 캡처가 꺼져 있습니다',
    not_approved: '자동 캡처를 허용하지 않았습니다',
    dismissed: '이번 변경은 화면을 찍지 않았습니다',
    no_visual_changes: '이번 변경에서 촬영한 화면이 없습니다. 화면 파일로 확인된 변경이 없습니다.',
    capacity_exceeded: '대기 중인 캡처가 많아 이번 캡처를 건너뛰었습니다',
    app_closed: '앱을 종료해 촬영을 멈췄습니다.',
    other: '자동 캡처를 건너뛰었습니다',
  },
};

export function useCaptureText() {
  const locale = useLocale();
  return createTranslator({ locale, messages: locale === 'ko' ? ko : en });
}

export function useCaptureRunText() {
  const t = useTranslations('BriefCapture');
  return ({ reusedFrom, capturedRunNumber }: VisualCapturePair) => {
    if (!reusedFrom)
      return capturedRunNumber ? t('capturedRun', { number: capturedRunNumber }) : null;
    const { changes } = reusedFrom;
    const number = capturedRunNumber ?? reusedFrom.runNumber;
    if (changes?.kind === 'unknown') return t('reusedUnknown', { number });
    if (changes?.kind === 'changed')
      return t('reusedChanged', { number, path: changes.path, others: changes.count - 1 });
    return t('reused', { number });
  };
}

export function screenSequence(
  t: ReturnType<typeof useCaptureText>,
  screen: Pick<ScreenProposal, 'route' | 'actions' | 'ready'>,
  detailed = false,
) {
  const steps = [screen.route];
  for (const action of screen.actions ?? []) {
    const target = detailed ? `${action.name} (${action.role})` : action.name;
    steps.push(t(`action.${action.kind}`, { ...action, target }));
  }
  const { ready } = screen;
  if (detailed && ready) {
    const target = 'text' in ready ? `“${ready.text}”` : `${ready.name} (${ready.role})`;
    steps.push(t('action.ready', { target }));
  }
  return steps.join(' → ');
}
