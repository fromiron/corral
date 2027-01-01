const ko = navigator.language.startsWith('ko');
const labels = ko
  ? ['Corral 열기', '로컬 작업 공간을 여는 중…', '다시 시도', '다른 작업 공간 열기', '닫기']
  : [
      'Opening Corral',
      'Starting the local workspace…',
      'Try again',
      'Open another workspace',
      'Close',
    ];
for (const [i, id] of ['title', 'message', 'retry', 'open', 'close'].entries())
  document.getElementById(id).textContent = labels[i];
document.documentElement.lang = ko ? 'ko' : 'en';
document.getElementById('retry').onclick = () => window.corralDesktop.retry();
document.getElementById('open').onclick = () => window.corralDesktop.openWorkspace();
document.getElementById('close').onclick = () => window.corralDesktop.window('close');
function failureText(problem) {
  const damaged = {
    '.corral-state/config.json': ko
      ? '.corral-state/config.json을 읽을 수 없습니다. 고치거나 사본으로 되돌리세요. 옆으로 옮기면 기본 설정으로 열리고, 그 안의 모델 프로필·엔드포인트·한도는 쓰이지 않습니다.'
      : '.corral-state/config.json cannot be read. Fix it or restore a copy; moving it aside opens the workspace with default settings, without the model profiles, endpoints and limits saved in it.',
    '.corral-state/corral.db': ko
      ? '.corral-state/corral.db가 손상됐습니다. 백업으로 되돌리세요. -wal·-shm 파일과 함께 옆으로 옮기면 빈 작업 공간으로 열리고, 그 안의 세션과 실행 기록은 잃습니다.'
      : '.corral-state/corral.db is damaged. Restore it from a backup; moving it aside with its -wal and -shm files opens an empty workspace, and the sessions and run history in it are lost.',
    '.corral-state/workspace-id': ko
      ? '.corral-state/workspace-id가 손상됐습니다. 옆으로 옮기면 Corral이 새로 만듭니다. 세션과 실행은 남습니다.'
      : '.corral-state/workspace-id is damaged. Move it aside and Corral makes a new one; sessions and runs are kept.',
  };
  const file = typeof problem?.file === 'string' ? problem.file : null;
  switch (problem?.kind) {
    case 'damaged':
      return damaged[file] ?? null;
    case 'denied':
      return ko
        ? `이 사용자는 ${file ?? '작업 공간 폴더'}에 접근할 수 없습니다. 권한을 준 뒤 다시 시도하세요.`
        : `Corral cannot read or write ${file ?? 'the workspace folder'}. Give this user access to it, then try again.`;
    case 'not_a_folder':
      return ko
        ? '작업 공간 경로가 폴더가 아닙니다. 다른 작업 공간을 여세요.'
        : 'The workspace path is not a folder. Open another workspace.';
    case 'in_use':
      return ko
        ? '다른 Corral 서버가 이 작업 공간을 열고 있습니다. 그 서버를 멈추거나 다른 작업 공간을 여세요.'
        : 'This workspace is already open in another Corral server. Stop that server or open another workspace.';
    default:
      return null;
  }
}
function showDetail(text) {
  const detail = document.getElementById('detail');
  detail.textContent = text ?? '';
  detail.hidden = !text;
}
function logLine(path) {
  if (!path) return null;
  return ko ? `서버 기록: ${path}` : `Server log: ${path}`;
}
async function update() {
  const info = await window.corralDesktop.info();
  if (info.status === 'starting')
    showDetail(
      info.slowFor === null || info.slowFor === undefined
        ? null
        : [
            ko
              ? `${info.slowFor}초째 시작하는 중입니다.`
              : `Still starting after ${info.slowFor} s.`,
            logLine(info.serverLog),
          ]
            .filter(Boolean)
            .join(' '),
    );
  if (info.cleanupFailed) {
    document.getElementById('title').textContent = ko
      ? '작업 정리가 완료되지 않았습니다'
      : 'Resource cleanup is incomplete';
    document.getElementById('message').textContent = ko
      ? '일부 자원의 종료를 확인하지 못했습니다. 이 앱은 소유권을 유지하며 작업 공간을 다시 열거나 전환하지 않습니다. 창을 닫아도 이 정리 상태는 유지됩니다.'
      : 'Some resources could not be stopped safely. This app retains ownership and will not reopen or switch workspaces. Closing this window does not resolve the cleanup failure.';
    document.getElementById('retry').disabled = true;
    document.getElementById('open').disabled = true;
    document.getElementById('actions').hidden = false;
    return;
  }
  if (info.rendererFailed) {
    document.getElementById('title').textContent = ko
      ? '화면이 예기치 않게 종료됐습니다'
      : 'The screen closed unexpectedly';
    document.getElementById('message').textContent = ko
      ? '다시 시도하면 보던 화면을 엽니다. 진행 중인 실행은 그대로 이어집니다.'
      : 'Try again to reopen the previous screen. Work in progress continues.';
    showDetail(null);
    document.getElementById('actions').hidden = false;
    return;
  }
  if (info.status === 'failed') {
    document.getElementById('title').textContent = ko
      ? '작업 공간을 열지 못했습니다'
      : 'Could not open this workspace';
    document.getElementById('message').textContent =
      failureText(info.failure) ??
      (ko
        ? '다른 Corral이 사용 중이거나 접근할 수 없는 폴더일 수 있습니다. 진행 중이던 실행은 자동으로 다시 시작하지 않습니다.'
        : 'The folder may be in use or inaccessible. Interrupted runs are not resumed automatically.');
    showDetail(logLine(info.serverLog));
    document.getElementById('actions').hidden = false;
  }
}
void update();
setInterval(() => void update(), 1000);
