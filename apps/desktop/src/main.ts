import { type ChildProcess, fork } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { CorralServer } from '@corral/server';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  session as electronSession,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  nativeTheme,
  powerSaveBlocker,
  protocol,
  screen,
  shell,
  Tray,
  View,
  WebContentsView,
} from 'electron';
import { OVERLAY_SCHEME } from './annotate-overlay.ts';
import { annotateHandlers, browserHandlers } from './browser-ipc.ts';
import { BrowserTabs } from './browser-tabs.ts';
import { canvasProcess } from './canvas-process.ts';
import { createCliPath } from './cli-path.ts';
import { commandLineReply, desktopProfilePath } from './command-line.ts';
import { desktopCommandPath } from './command-path.ts';
import { observeRenderer, observeServer } from './diagnostic-events.ts';
import { createDesktopDiagnostics } from './diagnostics.ts';
import type { EditorId } from './editor-bridge.ts';
import { createEditorLauncher, parseEditorId } from './editor-launcher.ts';
import {
  createRendererReloadGuard,
  type DesktopRun,
  makeQuitShortcutHandler,
  openServerLog,
  RunSleepBlocker,
  runRoute,
  SERVER_START_LIMIT_MS,
  slowStartSeconds,
  trayRunState,
} from './lifecycle.ts';
import { type DesktopLocale, nativeLocale, parseDesktopLocale } from './locale.ts';
import { readBundledNotices } from './notices.ts';
import { DesktopPreviews } from './preview.ts';
import { forwardPreviewBrowser } from './preview-browser-ipc.ts';
import { closeProofCaptures, forwardProofCapture } from './proof-capture.ts';
import { withoutPageAddresses } from './quiet-warnings.ts';
import {
  type DesktopCommand,
  desktopAccelerators,
  desktopIpcHandler,
  desktopViews,
  externalUrl,
  localRoute,
  notificationTarget,
  notificationText,
  recentWorkspaces,
  themeColors,
  trustedSender,
} from './security.ts';
import { hasWindowUnsavedEdits } from './unsaved.ts';
import { DesktopUpdater } from './updater.ts';

const reply = commandLineReply(process.argv, app.getVersion());
if (reply !== null) {
  process.stdout.write(reply);
  process.exit(0);
}
app.setName('Corral');
withoutPageAddresses(process);
const profilePath = desktopProfilePath(process.argv, app.getPath('userData'));
mkdirSync(profilePath, { recursive: true, mode: 0o700 });
app.setPath('userData', profilePath);
protocol.registerSchemesAsPrivileged([
  { scheme: 'corral', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // The annotation overlay's own files (annotate-overlay.ts), in its own partition only.
  { scheme: OVERLAY_SCHEME, privileges: { standard: true, secure: true } },
]);

const STARTUP = 'corral://startup/';
const runtime = app.isPackaged
  ? join(process.resourcesPath, 'runtime')
  : resolve(import.meta.dirname, '../staging');
const stateFile = join(app.getPath('userData'), 'desktop.json');
interface SavedState {
  workspace: string;
  port: number;
  route: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized: boolean;
  /** The page's last theme, so the window opens in it. */
  dark?: boolean;
  recent: string[];
  closeToTray: boolean;
  keepAwake: boolean;
  keepAwakeWhileWaiting: boolean;
  /** The language chosen in the app; native menus and dialogs follow it (#84). */
  locale?: DesktopLocale;
  preferredEditor?: EditorId;
}
const saved: SavedState = {
  workspace: join(app.getPath('userData'), 'workspaces', 'default'),
  port: 0,
  route: '/',
  width: 1440,
  height: 900,
  maximized: false,
  recent: [],
  closeToTray: false,
  keepAwake: true,
  keepAwakeWhileWaiting: false,
};
try {
  const value = JSON.parse(readFileSync(stateFile, 'utf8'));
  if (typeof value.workspace === 'string' && isAbsolute(value.workspace))
    saved.workspace = value.workspace;
  if (Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535)
    saved.port = value.port;
  saved.route = localRoute(value.route);
  for (const key of ['width', 'height'] as const)
    if (Number.isInteger(value[key]) && value[key] >= 600 && value[key] <= 7680)
      saved[key] = value[key];
  if (Number.isInteger(value.x) && Number.isInteger(value.y)) {
    saved.x = value.x;
    saved.y = value.y;
  }
  saved.maximized = value.maximized === true;
  if (typeof value.dark === 'boolean') saved.dark = value.dark;
  const locale = parseDesktopLocale(value.locale);
  if (locale) saved.locale = locale;
  const editor = parseEditorId(value.preferredEditor);
  if (editor) saved.preferredEditor = editor;
  saved.recent = recentWorkspaces(value.recent, saved.workspace);
  for (const key of ['closeToTray', 'keepAwake', 'keepAwakeWhileWaiting'] as const)
    if (typeof value[key] === 'boolean') saved[key] = value[key];
} catch {
  /* First launch or invalid saved window state uses defaults. */
}

let window: BrowserWindow | null = null;
let child: ChildProcess | null = null;
let serverMonitor: ReturnType<typeof observeServer> | null = null;
const diagnostics = createDesktopDiagnostics(
  join(profilePath, 'diagnostics.json'),
  app.getVersion(),
  Date.now,
);
let serverPath: string | undefined;
let pathPending = false;
let origin: string | null = null;
let reopenWorkspace: ((reason: 'session' | 'crash' | 'retry') => Promise<void>) | null = null;
let rendererFailed = false;
let status: 'starting' | 'ready' | 'failed' = 'starting';
let cleanupFailed = false;
let failure: unknown = null;
let startedAt: number | null = null;
let serverLog = '';
let gitAvailable = false;
let nodeVersion = '';
let closing = false;
let switching = false;
let allowQuit = false;
let discardEdits = false;
let generation = 0;
let tray: Tray | null = null;
/** The session panel's browser tabs (features/browser-tab.md); made once the window exists. */
let browserTabs: BrowserTabs | null = null;
let updater: DesktopUpdater | null = null;
let keybindings: Partial<Record<DesktopCommand, string>> | null = null;
let sessionViews = desktopViews();
let capturingShortcut = false;
const accelerator = (id: DesktopCommand, fallback: string) =>
  keybindings === null ? fallback : keybindings[id];
let activityTimer: NodeJS.Timeout | null = null;
let desktopRuns: DesktopRun[] = [];
let pollingActivity = false;
const awake = new RunSleepBlocker(powerSaveBlocker);
const previews = new DesktopPreviews(
  async (sessionId, leaseId) =>
    (await sidecarRequest({ type: 'preview-target', sessionId, leaseId })).target,
);

function showWindow() {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
}

function refreshTray() {
  awake.update(desktopRuns, saved.keepAwake, saved.keepAwakeWhileWaiting);
  if (!tray) return;
  const ko = korean();
  tray.setToolTip(`Corral · ${desktopRuns.length} ${ko ? '진행 중' : 'active'}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: ko ? 'Corral 열기' : 'Open Corral', click: showWindow },
      ...desktopRuns.slice(0, 20).map(
        (run): MenuItemConstructorOptions => ({
          label: `${run.title || (ko ? '실행' : 'Run')} · ${trayRunState(run.status, ko)}`,
          submenu: [
            {
              label: ko ? '실행 열기' : 'Open run',
              click: () => {
                showWindow();
                if (origin && window) void window.loadURL(`${origin}${runRoute(run)}`);
              },
            },
            {
              label: ko ? '실행 중지' : 'Stop the run',
              enabled: run.status !== 'cancelling',
              click: () => void cancelTrayRun(run),
            },
          ],
        }),
      ),
      ...(desktopRuns.length
        ? []
        : [{ label: ko ? '진행 중인 실행 없음' : 'No active runs', enabled: false }]),
      { type: 'separator' },
      { label: ko ? '종료' : 'Quit', click: () => void quit() },
    ]),
  );
}

async function cancelTrayRun(run: DesktopRun) {
  if (!window || !child?.connected) return;
  try {
    await sidecarRequest({
      type: 'cancel-run',
      runId: run.runId,
      controlRevision: run.controlRevision,
    });
    await pollActivity();
  } catch {
    dialog.showErrorBox(
      'Corral',
      'The cancellation could not be confirmed. Open the run to inspect its state.',
    );
  }
}

async function sidecarRequest(
  message: Record<string, unknown>,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const sidecar = child;
  if (!sidecar?.connected) throw new Error('Server unavailable');
  const id = crypto.randomUUID();
  return new Promise((done, reject) => {
    const finish = (value: Record<string, unknown> | null) => {
      clearTimeout(timer);
      sidecar.off('message', receive);
      if (value && !value.error) done(value);
      else reject(new Error('Server request failed'));
    };
    const receive = (value: unknown) => {
      if (value && typeof value === 'object' && 'id' in value && value.id === id)
        finish(value as Record<string, unknown>);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    sidecar.on('message', receive);
    sidecar.send({ ...message, id }, (error) => {
      if (error) finish(null);
    });
  });
}

async function pollActivity() {
  if (pollingActivity || status !== 'ready') return;
  const own = generation;
  pollingActivity = true;
  try {
    const activity = await sidecarRequest({ type: 'status' });
    if (own === generation && Array.isArray(activity.runs)) {
      desktopRuns = activity.runs as DesktopRun[];
      refreshTray();
    }
  } catch {
    // Unknown status must not be mistaken for all runs having stopped.
  } finally {
    pollingActivity = false;
  }
}
function korean() {
  return nativeLocale(saved.locale, app.getLocale()) === 'ko';
}
const persist = () => {
  try {
    if (window && !window.isDestroyed()) {
      Object.assign(saved, window.getNormalBounds());
      saved.maximized = window.isMaximized();
    }
    mkdirSync(app.getPath('userData'), { recursive: true, mode: 0o700 });
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    renameSync(`${stateFile}.tmp`, stateFile);
    return true;
  } catch {
    /* A read-only preference directory must not prevent a clean shutdown. */
    return false;
  }
};

async function activeRuns(): Promise<number | null> {
  const sidecar = child;
  if (!sidecar?.connected) return sidecar ? null : 0;
  const id = crypto.randomUUID();
  return new Promise((done) => {
    const timer = setTimeout(() => finish(null), 2000);
    const receive = (value: unknown) => {
      const message = value as { type?: string; id?: string; active?: unknown };
      if (message.type === 'status' && message.id === id && typeof message.active === 'number')
        finish(message.active);
    };
    const finish = (value: number | null) => {
      clearTimeout(timer);
      sidecar.off('message', receive);
      done(value);
    };
    sidecar.on('message', receive);
    sidecar.send({ type: 'status', id }, (error) => {
      if (error) finish(null);
    });
  });
}

async function confirmSwitch(nextWorkspace: string): Promise<boolean> {
  if (!window) return true;
  const ko = korean();
  const result = await dialog.showMessageBox(window, {
    type: 'question',
    message: ko ? '다른 데이터 폴더로 전환할까요?' : 'Switch data folder?',
    detail: `${ko ? '앱 서버를 다시 시작합니다. 기존 데이터는 유지됩니다.' : 'The app server will restart. Existing data is kept.'}\n\n${nextWorkspace}`,
    buttons: ko ? ['취소', '전환'] : ['Cancel', 'Switch'],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
}

function reportCleanupFailure() {
  cleanupFailed = true;
  status = 'failed';
  origin = null;
  if (window && !window.isDestroyed()) {
    void window
      .loadURL(STARTUP)
      .catch(() =>
        dialog.showErrorBox(
          'Corral cleanup is incomplete',
          'Some resources could not be stopped safely. The app will retain ownership and will not reopen or switch workspaces.',
        ),
      );
    showWindow();
  }
}

async function stopProofCaptures() {
  const { cleanupConfirmed } = await closeProofCaptures();
  if (!cleanupConfirmed && !cleanupFailed) reportCleanupFailure();
  return !cleanupFailed;
}

async function stopServer(idleOnly = false) {
  if (!idleOnly) await stopProofCaptures();
  if (cleanupFailed) return false;
  if (!idleOnly) {
    previews.closeAll();
    browserTabs?.closeAll();
  }
  const sidecar = child;
  if (!sidecar || sidecar.exitCode !== null || sidecar.signalCode !== null)
    return stopProofCaptures();
  const stopped = await new Promise<boolean>((done) => {
    const finish = (confirmed: boolean) => {
      clearTimeout(force);
      sidecar.off('exit', exited);
      sidecar.off('message', refused);
      done(confirmed);
    };
    const exited = () => finish(true);
    const refused = (message: unknown) => {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'stop-failed' &&
        'cleanupFailed' in message &&
        message.cleanupFailed === true
      ) {
        reportCleanupFailure();
        finish(false);
        return;
      }
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'stop-refused'
      )
        finish(false);
    };
    const force = setTimeout(() => {
      // An unconfirmed shutdown keeps the host and its ownership alive. In particular,
      // killing just the Windows parent could strand its descendants.
      finish(false);
    }, 15000);
    sidecar.once('exit', exited);
    sidecar.on('message', refused);
    if (sidecar.connected) {
      if (serverMonitor?.child === sidecar) serverMonitor.expectStop();
      sidecar.send({ type: idleOnly ? 'stop-if-idle' : 'stop' }, () => {});
    }
  });
  if (!stopped) {
    if (!idleOnly) {
      showWindow();
      dialog.showErrorBox(
        'Corral could not stop',
        'Process cleanup is still pending. The app will stay open to preserve ownership. Wait for the work to stop and try again.',
      );
    }
    return false;
  }
  if (child === sidecar) child = null;
  generation++;
  if (!(await stopProofCaptures())) return false;
  origin = null;
  previews.closeAll();
  browserTabs?.closeAll();
  desktopRuns = [];
  refreshTray();
  return true;
}

async function startServer() {
  if (!window || child) return;
  diagnostics.step('start-server');
  status = 'starting';
  reopenWorkspace = null;
  rendererFailed = false;
  failure = null;
  startedAt = Date.now();
  nodeVersion = '';
  origin = null;
  const own = ++generation;
  const fail = () => {
    if (own !== generation || closing || status === 'failed') return;
    status = 'failed';
    origin = null;
    diagnostics.step('recover-window');
    const recovering = window;
    if (recovering && !recovering.isDestroyed())
      void recovering.loadURL(STARTUP).catch(() => {
        // A retry or workspace switch can supersede this recovery navigation.
        if (
          own === generation &&
          !closing &&
          status === 'failed' &&
          window === recovering &&
          !recovering.isDestroyed()
        )
          dialog.showErrorBox(
            'Corral could not start',
            'The recovery screen is unavailable. Reinstall Corral; workspace files have been kept.',
          );
      });
  };
  try {
    await window.loadURL(STARTUP);
    mkdirSync(saved.workspace, { recursive: true, mode: 0o700 });
    const env = { ...process.env };
    if (serverPath !== undefined) env.PATH = serverPath;
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    delete env.ELECTRON_RUN_AS_NODE;
    let log: { path: string; fd: number } | null = null;
    try {
      log = openServerLog(app.getPath('logs'));
    } catch {
      log = null;
    }
    serverLog = log?.path ?? '';
    child = fork(
      join(runtime, 'server/sidecar.mjs'),
      [
        saved.workspace,
        join(runtime, 'apps/studio/dist'),
        String(saved.port),
        String(process.argv.includes('--mock-only')),
        join(app.getPath('userData'), 'worktrees'),
        app.isPackaged ? app.getVersion() : '',
        String(process.argv.includes('--allow-live-search')),
        String(pathPending),
      ],
      {
        execPath: join(runtime, process.platform === 'win32' ? 'node.exe' : 'node'),
        cwd: saved.workspace,
        env,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', log?.fd ?? 'ignore', log?.fd ?? 'ignore', 'ipc'],
        serialization: 'json',
        execArgv: [],
      },
    );
    if (log) closeSync(log.fd);
    const sidecar = child;
    serverMonitor = observeServer(
      sidecar,
      () => own === generation && child === sidecar,
      diagnostics.record,
    );
    const timer = setTimeout(() => {
      if (own === generation) {
        fail();
        void stopServer();
      }
    }, SERVER_START_LIMIT_MS);
    const send = (message: object) => {
      if (sidecar.connected) sidecar.send(message, () => {});
    };
    sidecar.on('message', (value: unknown) => {
      if (own !== generation) return;
      if (forwardProofCapture(value, send)) return;
      if (browserTabs && forwardPreviewBrowser(browserTabs, value, send)) return;
      const message = value as {
        type?: string;
        cleanupFailed?: boolean;
        problem?: unknown;
        url?: string;
        bootstrapUrl?: string;
        git?: boolean;
        node?: string;
      };
      if (message.type === 'failed') {
        clearTimeout(timer);
        failure = message.problem ?? null;
        if (message.cleanupFailed === true) cleanupFailed = true;
        fail();
        return;
      }
      if (message.type !== 'ready' || !message.url || !message.bootstrapUrl) return;
      const url = new URL(message.url);
      const bootstrap = new URL(message.bootstrapUrl);
      if (
        url.hostname !== '127.0.0.1' ||
        url.protocol !== 'http:' ||
        bootstrap.origin !== url.origin
      ) {
        fail();
        void stopServer();
        return;
      }
      clearTimeout(timer);
      origin = url.origin;
      saved.port = Number(url.port);
      nodeVersion = typeof message.node === 'string' ? message.node : '';
      status = 'ready';
      void pollActivity();
      gitAvailable = message.git === true;
      persist();
      const owner = window;
      if (owner && !owner.isDestroyed()) {
        const canReload = createRendererReloadGuard();
        let navigation = 0;
        const current = () =>
          window === owner &&
          !owner.isDestroyed() &&
          generation === own &&
          origin === url.origin &&
          status === 'ready' &&
          !switching &&
          !closing;
        const openRoute = async () => {
          const attempt = ++navigation;
          rendererFailed = false;
          try {
            await owner.loadURL(`${url.origin}${localRoute(saved.route)}${bootstrap.hash}`);
          } catch {
            if (attempt === navigation && current() && !owner.webContents.isCrashed()) fail();
          }
        };
        reopenWorkspace = async (reason) => {
          if (!current()) return;
          if (reason === 'crash' && !canReload(performance.now())) {
            ++navigation;
            rendererFailed = true;
            await owner.loadURL(STARTUP);
            return;
          }
          if (reason === 'session') await owner.loadURL(STARTUP);
          if (current()) await openRoute();
        };
        void openRoute();
      }
    });
    const cancelCaptures = () => {
      if (own === generation) void stopProofCaptures();
    };
    sidecar.once('disconnect', cancelCaptures);
    sidecar.once('error', () => {
      cancelCaptures();
      clearTimeout(timer);
      fail();
    });
    sidecar.once('exit', () => {
      cancelCaptures();
      clearTimeout(timer);
      if (serverMonitor?.child === sidecar) serverMonitor = null;
      if (own === generation) browserTabs?.closeAll();
      if (child === sidecar) child = null;
      desktopRuns = [];
      refreshTray();
      fail();
    });
  } catch {
    fail();
  }
}

async function quit() {
  if (closing || switching) return;
  closing = true;
  if (await hasUnsavedEdits()) {
    showWindow();
    if (
      !window ||
      (
        await dialog.showMessageBox(window, {
          type: 'question',
          message: korean()
            ? '저장하지 않은 편집 내용을 버리고 종료할까요?'
            : 'Discard unsaved edits and quit?',
          buttons: korean() ? ['계속 편집', '버리고 종료'] : ['Keep editing', 'Discard and quit'],
          defaultId: 0,
          cancelId: 0,
        })
      ).response !== 1
    ) {
      closing = false;
      return;
    }
    discardEdits = true;
  }
  persist();
  if (!(await stopServer())) {
    closing = false;
    discardEdits = false;
    return;
  }
  if (activityTimer) clearInterval(activityTimer);
  awake.dispose();
  tray?.destroy();
  allowQuit = true;
  app.quit();
}

async function hasUnsavedEdits() {
  return hasWindowUnsavedEdits(
    BrowserWindow.getAllWindows().filter((item) => !item.webContents.isOffscreen()),
  );
}

async function chooseWorkspace() {
  if (!window || switching || closing) return;
  const choice = await dialog.showOpenDialog(window, {
    title: 'Open Corral workspace',
    properties: ['openDirectory', 'createDirectory'],
  });
  const path = choice.filePaths[0];
  if (choice.canceled || !path) return;
  await openWorkspaceAt(path);
}

async function openWorkspaceAt(path: string) {
  if (!window || switching || closing || path === saved.workspace || !isAbsolute(path)) return;
  switching = true;
  try {
    if (await hasUnsavedEdits()) {
      await dialog.showMessageBox(window, {
        type: 'info',
        message: korean()
          ? '편집 내용을 저장한 뒤 작업 공간을 전환하세요.'
          : 'Save your edits before switching workspaces.',
      });
      return;
    }
    if (!(await confirmSwitch(path))) return;
    if (!(await stopServer())) return;
    saved.workspace = path;
    saved.recent = recentWorkspaces(saved.recent, path);
    saved.route = '/';
    saved.port = 0;
    persist();
    buildMenu();
    await startServer();
  } finally {
    switching = false;
  }
}

/** The browser tab manager's Electron side (src/browser-tabs.ts holds the rules). */
function createBrowserTabs() {
  const folder = join(app.getPath('userData'), 'browser');
  const file = (name: string) => {
    if (!/^[A-Za-z0-9_.-]{1,120}$/.test(name)) throw new Error('Invalid browser file');
    return join(folder, name);
  };
  return new BrowserTabs({
    surface: () => (window && !window.isDestroyed() ? window.contentView : null),
    session: (partition) =>
      partition.startsWith('persist:')
        ? electronSession.fromPartition(partition)
        : electronSession.fromPartition(partition, { cache: false }),
    createView: (init) =>
      'contents' in init
        ? new WebContentsView({ webContents: init.contents })
        : new WebContentsView({
            webPreferences: { ...init.webPreferences, session: init.session },
          }),
    createInputShield: () => new View(),
    send: (event) => {
      // Only the app's own page hears about its tabs' pages.
      if (!window || window.isDestroyed() || !origin) return;
      try {
        if (new URL(window.webContents.getURL()).origin !== origin) return;
      } catch {
        return;
      }
      window.webContents.send('desktop:browser-event', event);
    },
    focusHost: () => window?.webContents.focus(),
    hostZoom: () => (window && !window.isDestroyed() ? window.webContents.getZoomFactor() : 1),
    openExternal: (url) => void shell.openExternal(url),
    showItemInFolder: (path) => shell.showItemInFolder(path),
    resolveLease: async (sessionId, leaseId) =>
      (await sidecarRequest({ type: 'preview-target', sessionId, leaseId })).target,
    saveProofAuth: async (input) => {
      await sidecarRequest({ type: 'proof-auth-save', input }, 15000);
    },
    clearProofAuth: async (projectId) => {
      await sidecarRequest({ type: 'proof-auth-clear', projectId });
    },
    previewControl: async (...fields) => {
      const { result } = await sidecarRequest({ type: 'preview-control', fields }, 45_000);
      return result as Awaited<ReturnType<CorralServer['desktopPreviewControl']>>;
    },
    files: {
      read: (name) => {
        try {
          return readFileSync(file(name), 'utf8');
        } catch {
          return null;
        }
      },
      write: (name, text) => {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const path = file(name);
        writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
        renameSync(`${path}.tmp`, path);
      },
      remove: (name) => rmSync(file(name), { force: true }),
    },
    removePartition: (partition) => {
      const name = partition.replace(/^persist:/, '');
      if (!/^corral-browser-[0-9a-f]{32}$/.test(name)) throw new Error('Invalid partition');
      rmSync(join(app.getPath('userData'), 'Partitions', name), { recursive: true, force: true });
    },
    hostKey: () => saved.workspace,
    now: () => Date.now(),
    id: () => crypto.randomUUID(),
    every: (ms, run) => {
      const timer = setInterval(run, ms);
      timer.unref();
      return () => clearInterval(timer);
    },
    // The page's own menu (features/browser-tab.md 페이지의 메뉴), at the pointer.
    popupMenu: (groups, at) => {
      if (!window || window.isDestroyed()) return;
      Menu.buildFromTemplate(
        groups.flatMap((group, index): MenuItemConstructorOptions[] => [
          ...(index ? [{ type: 'separator' as const }] : []),
          ...group.map(({ label, run }) => ({ label, click: run })),
        ]),
      ).popup({ window, ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });
    },
    copyText: (text) => clipboard.writeText(text),
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    overlayPreload: () => join(import.meta.dirname, 'annotate-preload.cjs'),
    // The studio's build, as the runtime carries it; annotate-overlay.ts names the files.
    overlayFile: (path) => {
      const studio = join(runtime, 'apps/studio/dist');
      const file = resolve(studio, path);
      if (!file.startsWith(`${studio}${sep}`)) return null;
      try {
        return readFileSync(file);
      } catch {
        return null;
      }
    },
    korean,
    mac: process.platform === 'darwin',
  });
}

/** Asks the page to run one of its own commands; the page decides what it does. */
const command = (id: DesktopCommand) => () => {
  if (window && !window.isDestroyed() && status === 'ready')
    window.webContents.send('desktop:command', id);
};

function buildMenu() {
  const ko = korean();
  const say = (en: string, kr: string) => (ko ? kr : en);
  const recent: MenuItemConstructorOptions[] = saved.recent
    .filter((path) => path !== saved.workspace)
    .map((path) => ({ label: path, click: () => void openWorkspaceAt(path) }));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: say('File', '파일'),
        submenu: [
          {
            label: say('New conversation', '새 대화'),
            accelerator: accelerator('session.new', 'CommandOrControl+N'),
            click: command('session.new'),
          },
          { type: 'separator' },
          { label: say('Open workspace…', '작업 공간 열기…'), click: () => void chooseWorkspace() },
          {
            label: say('Open recent', '최근 작업 공간'),
            enabled: recent.length > 0,
            submenu: recent.length ? recent : [{ label: '—', enabled: false }],
          },
          {
            label: say('Show update backups', '업데이트 전 백업 보기'),
            click: () => {
              const backups = join(saved.workspace, '.corral-state', 'update-backups');
              if (existsSync(backups)) shell.showItemInFolder(backups);
              else if (window)
                void dialog.showMessageBox(window, {
                  type: 'info',
                  message: say(
                    'A workspace backup is created before an update is installed.',
                    '업데이트를 설치하기 전에 작업 공간 백업이 만들어집니다.',
                  ),
                });
            },
          },
          { type: 'separator' },
          {
            label: say('Settings', '설정'),
            accelerator: accelerator('settings', 'CommandOrControl+,'),
            click: command('settings'),
          },
          { type: 'separator' },
          {
            label: say('Quit', '종료'),
            accelerator: 'CommandOrControl+Q',
            click: () => void quit(),
          },
        ],
      },
      {
        role: 'editMenu',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'pasteAndMatchStyle', accelerator: 'CommandOrControl+Shift+V' },
          { role: 'selectAll' },
        ],
      },
      {
        label: say('View', '보기'),
        submenu: [
          {
            label: say('Command palette', '명령 팔레트'),
            accelerator: accelerator('palette', 'CommandOrControl+K'),
            click: command('palette'),
          },
          {
            label: say('Toggle sidebar', '사이드바'),
            accelerator: accelerator('view.sidebar', 'CommandOrControl+B'),
            click: command('view.sidebar'),
          },
          {
            label: say('Show or hide the panel', '패널 여닫기'),
            accelerator: accelerator('view.panel', 'CommandOrControl+Alt+B'),
            click: command('view.panel'),
          },
          {
            label: say('Go to request box', '요청 입력칸으로'),
            accelerator: accelerator('composer.focus', 'CommandOrControl+L'),
            click: command('composer.focus'),
          },
          { type: 'separator' },
          {
            label: say('Changes', '변경'),
            enabled: sessionViews.has('panel:changes'),
            click: command('panel:changes'),
          },
          {
            label: say('Brief', '브리프'),
            enabled: sessionViews.has('view.brief'),
            accelerator: accelerator('view.brief', 'CommandOrControl+Alt+E'),
            click: command('view.brief'),
          },
          {
            label: say('Checks', '검사'),
            enabled: sessionViews.has('panel:checks'),
            click: command('panel:checks'),
          },
          {
            label: say('Trace', '트레이스'),
            enabled: sessionViews.has('panel:trace'),
            click: command('panel:trace'),
          },
          { type: 'separator' },
          {
            label: say('Back', '뒤로'),
            accelerator: accelerator('nav.back', 'CommandOrControl+['),
            click: command('nav.back'),
          },
          {
            label: say('Forward', '앞으로'),
            accelerator: accelerator('nav.forward', 'CommandOrControl+]'),
            click: command('nav.forward'),
          },
          {
            label: say('Previous conversation', '이전 대화'),
            accelerator: accelerator('session.previous', 'CommandOrControl+Shift+['),
            click: command('session.previous'),
          },
          {
            label: say('Next conversation', '다음 대화'),
            accelerator: accelerator('session.next', 'CommandOrControl+Shift+]'),
            click: command('session.next'),
          },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'reload' },
          { role: 'toggleDevTools' },
        ],
      },
      { role: 'windowMenu' },
      {
        label: say('Background', '백그라운드'),
        submenu: [
          {
            label: say('Close window to tray', '창을 닫으면 트레이로 숨기기'),
            type: 'checkbox',
            checked: saved.closeToTray,
            enabled: !!tray,
            click: (item) => {
              saved.closeToTray = item.checked;
              persist();
            },
          },
          {
            label: say('Keep awake while working', '작업 중 절전 방지'),
            type: 'checkbox',
            checked: saved.keepAwake,
            click: (item) => {
              saved.keepAwake = item.checked;
              persist();
              refreshTray();
              buildMenu();
            },
          },
          {
            label: say(
              'Also keep awake while paused or awaiting input',
              '일시정지·응답 대기 중에도 절전 방지',
            ),
            type: 'checkbox',
            checked: saved.keepAwakeWhileWaiting,
            enabled: saved.keepAwake,
            click: (item) => {
              saved.keepAwakeWhileWaiting = item.checked;
              persist();
              refreshTray();
            },
          },
        ],
      },
      {
        role: 'help',
        submenu: [
          ...(updater?.menuItems() ?? []),
          {
            label: say('Keyboard shortcuts', '키보드 단축키'),
            accelerator: accelerator('help', 'CommandOrControl+/'),
            click: command('help'),
          },
          {
            label: say('Releases', '릴리스'),
            click: () => void shell.openExternal('https://github.com/fromiron/corral/releases'),
          },
        ],
      },
    ]),
  );
}

if (process.argv.includes('--corral-canvas-viewer')) {
  void import('./canvas-viewer.ts')
    .then(({ startCanvasViewer }) => startCanvasViewer())
    .catch(() => app.exit(1));
} else if (!app.requestSingleInstanceLock()) app.quit();
else {
  const loginShell =
    process.env.SHELL || (app.isPackaged ? userInfo().shell : undefined) || undefined;
  if (app.isPackaged && (process.platform === 'darwin' || process.platform === 'linux')) {
    const path = desktopCommandPath({
      platform: process.platform,
      env: { ...process.env, SHELL: loginShell },
      home: app.getPath('home'),
      terminal: Boolean(process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY),
    });
    serverPath = path.initial;
    pathPending = true;
    void path.ready.then((value) => {
      serverPath = value;
      pathPending = false;
      if (child?.connected) child.send({ type: 'command-path', path: value }, () => {});
    });
  }
  const cliPath = app.isPackaged
    ? createCliPath({
        runtime,
        userData: app.getPath('userData'),
        home: app.getPath('home'),
        platform: process.platform,
        env: { ...process.env, SHELL: loginShell },
      })
    : null;
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  app.on('before-quit', (event) => {
    if (!allowQuit) {
      event.preventDefault();
      void quit();
    }
  });
  void app.whenReady().then(async () => {
    electronSession.fromPartition('persist:corral').protocol.handle('corral', (request) => {
      const url = new URL(request.url);
      const name = (
        {
          '/': 'startup.html',
          '/startup.js': 'startup.js',
          '/startup.css': 'startup.css',
        } as Record<string, string>
      )[url.pathname];
      if (url.hostname !== 'startup' || !name) return new Response('', { status: 404 });
      return new Response(readFileSync(join(import.meta.dirname, name)), {
        headers: {
          'content-type': name.endsWith('.js')
            ? 'text/javascript'
            : name.endsWith('.css')
              ? 'text/css'
              : 'text/html',
        },
      });
    });
    const display = screen.getDisplayMatching({
      x: saved.x ?? 0,
      y: saved.y ?? 0,
      width: saved.width,
      height: saved.height,
    }).workArea;
    const fits =
      saved.x !== undefined &&
      saved.y !== undefined &&
      saved.x < display.x + display.width &&
      saved.y < display.y + display.height &&
      saved.x + saved.width > display.x &&
      saved.y + saved.height > display.y;
    const colors = themeColors(saved.dark ?? nativeTheme.shouldUseDarkColors) ?? {
      background: '#151615',
      overlay: '#151615',
      symbol: '#ececea',
    };
    window = new BrowserWindow({
      width: Math.min(saved.width, display.width),
      height: Math.min(saved.height, display.height),
      ...(fits ? { x: saved.x, y: saved.y } : {}),
      minWidth: 800,
      minHeight: 600,
      title: 'Corral',
      // the page draws the title bar; the system draws the window buttons over it.
      ...(process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } }
        : {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: { color: colors.overlay, symbolColor: colors.symbol, height: 52 },
          }),
      backgroundColor: colors.background,
      show: false,
      webPreferences: {
        preload: join(import.meta.dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        partition: 'persist:corral',
      },
    });
    if (saved.maximized) window.maximize();
    window.once('ready-to-show', () => window?.show());
    // Size and place are kept as they change, not only on quit, so a crash keeps them.
    let bounds: NodeJS.Timeout | null = null;
    const keepBounds = () => {
      if (bounds) clearTimeout(bounds);
      bounds = setTimeout(persist, 500);
    };
    for (const name of ['resize', 'move', 'maximize', 'unmaximize'] as const)
      window.on(name as 'resize', keepBounds);
    const contents = window.webContents;
    contents.on('will-prevent-unload', (event) => {
      if ((allowQuit || cleanupFailed) && discardEdits) event.preventDefault();
    });
    const quitShortcut = makeQuitShortcutHandler({
      platform: process.platform,
      getMode: async () => ((await activeRuns()) ? 'hold' : 'direct'),
      notify: (hint) => {
        if (!contents.isDestroyed()) contents.send('desktop:quit-shortcut', hint);
      },
      concealWindow: () => window?.hide(),
      quit: () => void quit(),
    });
    contents.on('before-input-event', (event, input) => {
      if (!capturingShortcut && !input.isComposing) quitShortcut(event, input);
      contents.setIgnoreMenuShortcuts(
        capturingShortcut || input.isComposing || (input.control && input.alt),
      );
    });
    // Text fields get cut, copy, paste and spelling; links get "copy link".
    contents.on('context-menu', (_event, params) => {
      const ko = korean();
      const items: MenuItemConstructorOptions[] = [
        ...params.dictionarySuggestions.slice(0, 5).map(
          (word): MenuItemConstructorOptions => ({
            label: word,
            click: () => contents.replaceMisspelling(word),
          }),
        ),
        ...(params.dictionarySuggestions.length ? [{ type: 'separator' as const }] : []),
        ...(params.isEditable
          ? ([
              { role: 'cut', enabled: params.editFlags.canCut },
              { role: 'copy', enabled: params.editFlags.canCopy },
              { role: 'paste', enabled: params.editFlags.canPaste },
              { type: 'separator' },
              { role: 'selectAll' },
            ] as MenuItemConstructorOptions[])
          : params.selectionText
            ? ([{ role: 'copy' }] as MenuItemConstructorOptions[])
            : []),
        ...(externalUrl(params.linkURL)
          ? [
              {
                label: ko ? '링크 복사' : 'Copy link',
                click: () => clipboard.writeText(params.linkURL),
              },
            ]
          : []),
      ];
      if (items.length && window) Menu.buildFromTemplate(items).popup({ window });
    });
    observeRenderer(
      contents,
      () => !closing && window?.webContents === contents && !contents.isDestroyed(),
      diagnostics.record,
    );
    contents.on('render-process-gone', () => {
      browserTabs?.unloadAll();
      if (closing || switching || contents.isDestroyed() || window?.webContents !== contents)
        return;
      diagnostics.step('recover-window');
      const own = generation;
      const recovery =
        status === 'ready' && child?.connected && reopenWorkspace
          ? reopenWorkspace('crash')
          : contents.loadURL(STARTUP);
      void recovery.catch(() => {
        if (own === generation && !closing && !switching && !contents.isDestroyed())
          dialog.showErrorBox(
            'Corral could not recover',
            'Restart Corral to reopen this workspace.',
          );
      });
    });
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      const safe = externalUrl(url);
      if (safe) void shell.openExternal(safe);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!trustedSender(url, origin, STARTUP, true)) {
        event.preventDefault();
        const safe = externalUrl(url);
        if (safe) void shell.openExternal(safe);
      }
    });
    // The app page reloading or leaving takes its browser tabs' pages with it.
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) browserTabs?.unloadAll();
    });
    const rememberRoute = (url: string) => {
      const parsed = new URL(url);
      if (!origin || parsed.origin !== origin) return;
      diagnostics.navigate(parsed);
      const route = localRoute(`${parsed.pathname}${parsed.search}`);
      if (saved.route !== route) {
        saved.route = route;
        persist();
      }
    };
    contents.on('did-navigate', (_event, url) => rememberRoute(url));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) rememberRoute(url);
    });
    window.on('close', (event) => {
      if (!allowQuit) {
        event.preventDefault();
        if (saved.closeToTray && tray) {
          persist();
          window?.hide();
        } else void quit();
      }
    });
    window.on('closed', () => {
      window = null;
    });
    const handle = (name: string, action: (...args: unknown[]) => unknown) =>
      ipcMain.handle(
        `desktop:${name}`,
        desktopIpcHandler(
          () => window && { contents: window.webContents, origin, startup: STARTUP },
          action,
        ),
      );
    const diagnosticBridge = diagnostics.bridge(
      () =>
        status === 'ready' &&
        origin &&
        !closing &&
        !switching &&
        window?.webContents === contents &&
        !contents.isDestroyed() &&
        contents.getURL().startsWith(`${origin}/`)
          ? contents.mainFrame
          : null,
      async () => {
        if (!window) return null;
        const choice = await dialog.showSaveDialog(window, {
          title: korean() ? '진단 기록 저장' : 'Save diagnostics',
          defaultPath: 'corral-diagnostics.json',
          filters: [{ name: 'JSON', extensions: ['json'] }],
          properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
        });
        return choice.canceled ? null : choice.filePath;
      },
    );
    handle('diagnostics-preview', diagnosticBridge.preview);
    handle('diagnostics-export', diagnosticBridge.export);
    const editors = createEditorLauncher({
      async resolveTarget(sessionId, expectedGeneration, expectedBindingId) {
        const owner = window;
        const own = generation;
        const active = () =>
          owner &&
          window === owner &&
          own === generation &&
          status === 'ready' &&
          Boolean(origin) &&
          !closing &&
          !switching;
        if (!active()) return null;
        const { target } = await sidecarRequest({
          type: 'editor-target',
          sessionId,
          expectedGeneration,
          expectedBindingId,
        });
        return active()
          ? (target as Awaited<ReturnType<CorralServer['desktopEditorTarget']>>)
          : null;
      },
      reveal: (path) => shell.openPath(path),
      preferences: saved,
      persistPreferences: persist,
    });
    handle('list-editors', editors.listEditors);
    handle('prefer-editor', editors.preferEditor);
    handle('open-worktree', editors.openWorktree);
    handle('reveal-worktree', editors.revealWorktree);
    handle('info', () => ({
      version: app.getVersion(),
      platform: process.platform,
      overlay: process.platform !== 'darwin',
      status,
      rendererFailed: status === 'ready' && rendererFailed,
      failure: status === 'failed' ? failure : null,
      slowFor: status === 'starting' ? slowStartSeconds(startedAt, Date.now()) : null,
      serverLog,
      cleanupFailed,
      gitAvailable,
      workspace: saved.workspace,
      node: nodeVersion,
      updates: updater?.enabled ?? false,
      ...(cliPath ? { cliPath: cliPath.status() } : {}),
    }));
    handle('window', (action) => {
      if (action === 'minimize') window?.minimize();
      else if (action === 'maximize') {
        if (window?.isMaximized()) window.unmaximize();
        else window?.maximize();
      } else if (action === 'close') window?.close();
      else throw new Error('Unknown window action');
    });
    handle('theme', (dark) => {
      const next = themeColors(dark);
      if (!next || !window) throw new Error('Unknown theme');
      saved.dark = dark as boolean;
      window.setBackgroundColor(next.background);
      if (process.platform !== 'darwin')
        window.setTitleBarOverlay({ color: next.overlay, symbolColor: next.symbol });
    });
    handle('locale', (value) => {
      const locale = parseDesktopLocale(value);
      if (!locale) throw new Error('Unknown locale');
      if (saved.locale === locale) return;
      saved.locale = locale;
      persist();
      buildMenu();
      refreshTray();
    });
    handle('notify', (value) => {
      const text = notificationText(value);
      const rawTarget = (value as { target?: unknown } | null)?.target;
      const target = rawTarget === undefined ? undefined : notificationTarget(rawTarget);
      if (!text || target === null || !window || window.isFocused() || !Notification.isSupported())
        return false;
      const source = { window, origin, workspace: saved.workspace, generation };
      const note = new Notification({ ...text, silent: target?.kind === 'completion' });
      note.on('click', () => {
        showWindow();
        // A native notification may outlive a workspace switch or sidecar restart.
        if (
          target &&
          window === source.window &&
          origin &&
          origin === source.origin &&
          saved.workspace === source.workspace &&
          generation === source.generation &&
          status === 'ready' &&
          !closing &&
          !switching &&
          new URL(window.webContents.getURL()).origin === origin
        )
          window.webContents.send('desktop:notification', target);
      });
      note.show();
      return true;
    });
    handle('badge', (count) => {
      app.setBadgeCount(
        Number.isInteger(count) && (count as number) >= 0 ? Math.min(count as number, 999) : 0,
      );
    });
    handle('pick-folder', async () => {
      if (!window) return null;
      const selected = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      return selected.canceled ? null : (selected.filePaths[0] ?? null);
    });
    handle('open-workspace', chooseWorkspace);
    handle('reopen-workspace', () => reopenWorkspace?.('session'));
    handle('notices', () => readBundledNotices(join(runtime, 'THIRD-PARTY-NOTICES')));
    handle('cli-path', (action) => {
      if (cliPath && action === 'install') return cliPath.install();
      if (cliPath && action === 'remove') return cliPath.remove();
      throw new Error('Packaged CLI unavailable');
    });
    handle('shortcuts', (value, views) => {
      const enabled = desktopViews(views);
      keybindings = desktopAccelerators(value);
      sessionViews = enabled;
      capturingShortcut = Object.keys(value as object).length === 0;
      window?.webContents.setIgnoreMenuShortcuts(capturingShortcut);
      buildMenu();
    });
    handle('open-preview', (sessionId, leaseId) => {
      if (typeof sessionId !== 'string' || typeof leaseId !== 'string')
        throw new Error('Invalid preview identity');
      return previews.open(sessionId, leaseId);
    });
    let canvas: ReturnType<typeof canvasProcess> | null = null;
    window.on('closed', () => canvas?.stop());
    handle('open-interactive-canvas', async (id) => {
      if (typeof id !== 'string' || !origin || status !== 'ready')
        throw new Error('Invalid canvas identity');
      const studio = origin;
      const { target } = await sidecarRequest({ type: 'canvas-target', canvasId: id });
      if (
        typeof target !== 'string' ||
        !/^http:\/\/127\.0\.0\.3:\d+\/document\/[a-f0-9-]{36}$/.test(target)
      )
        throw new Error('Canvas unavailable');
      const response = await fetch(target, {
        headers: { 'sec-fetch-dest': 'iframe' },
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error('Canvas unavailable');
      const html = await response.text();
      if (origin !== studio || !window || window.isDestroyed())
        throw new Error('Canvas owner closed');
      canvas?.stop();
      try {
        const viewer = canvasProcess(
          {
            studio,
            url: target,
            html,
            headers: Object.fromEntries(
              [...response.headers].filter(([key]) =>
                [
                  'content-type',
                  'content-security-policy',
                  'x-content-type-options',
                  'cross-origin-resource-policy',
                  'x-dns-prefetch-control',
                  'referrer-policy',
                  'cache-control',
                ].includes(key),
              ),
            ),
          },
          process.execPath,
          app.isPackaged ? undefined : join(import.meta.dirname, 'canvas-entry.mjs'),
        );
        canvas = viewer;
        await viewer.ready;
        return { inertFallback: false };
      } catch {
        return { inertFallback: true };
      }
    });
    handle('capture-preview', (sessionId, leaseId, options) => {
      if (typeof sessionId !== 'string' || typeof leaseId !== 'string')
        throw new Error('Invalid preview identity');
      return previews.capture(sessionId, leaseId, options);
    });
    handle('cancel-preview-capture', (sessionId, leaseId) => {
      if (typeof sessionId !== 'string' || typeof leaseId !== 'string')
        throw new Error('Invalid preview identity');
      previews.cancelCapture(sessionId, leaseId);
    });
    browserTabs = createBrowserTabs();
    for (const [name, action] of Object.entries(browserHandlers(browserTabs))) handle(name, action);
    for (const [channel, action] of Object.entries(annotateHandlers(browserTabs)))
      ipcMain.handle(channel, action);
    handle('reveal-workspace', () => {
      if (existsSync(saved.workspace)) shell.showItemInFolder(saved.workspace);
    });
    handle('external', (value) => {
      const url = externalUrl(value);
      if (!url) throw new Error('Only HTTP(S) links can be opened');
      return shell.openExternal(url);
    });
    handle('retry', async () => {
      if (switching || closing) return;
      if (status === 'ready' && child?.connected && reopenWorkspace) {
        if (rendererFailed) await reopenWorkspace('retry');
        return;
      }
      switching = true;
      try {
        if (!(await stopServer())) return;
        await startServer();
      } finally {
        switching = false;
      }
    });
    try {
      const icon = nativeImage.createFromPath(join(runtime, 'icon.png'));
      if (!icon.isEmpty()) {
        tray = new Tray(icon.resize({ width: 20, height: 20 }));
        tray.on('click', showWindow);
        refreshTray();
      }
    } catch {
      // Some desktop sessions have no notification area; closing continues to quit.
    }
    updater = new DesktopUpdater({
      parent: () => window,
      runtime,
      storageVersion: async () => {
        const response = await sidecarRequest({ type: 'update-status' });
        if (!Number.isSafeInteger(response.storageVersion)) throw new Error('Storage unavailable');
        return response.storageVersion as number;
      },
      changed: buildMenu,
      prepare: async () => {
        if (closing || switching) return false;
        closing = true;
        const windows = BrowserWindow.getAllWindows();
        for (const item of windows) item.setEnabled(false);
        const restore = () => {
          closing = false;
          for (const item of windows) if (!item.isDestroyed()) item.setEnabled(true);
        };
        try {
          if (await hasUnsavedEdits()) {
            restore();
            return false;
          }
          persist();
          if (!(await stopServer(true))) {
            restore();
            return false;
          }
          previews.closeAll();
          browserTabs?.closeAll();
          awake.dispose();
          allowQuit = true;
          return true;
        } catch {
          restore();
          if (!child) await startServer();
          return false;
        }
      },
      recover: async () => {
        closing = false;
        allowQuit = false;
        for (const item of BrowserWindow.getAllWindows()) item.setEnabled(true);
        await startServer();
        buildMenu();
      },
    });
    activityTimer = setInterval(() => void pollActivity(), 2000);
    activityTimer.unref();
    buildMenu();
    await startServer();
  });
}
