import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type Page } from '@playwright/test';
import {
  lastRunSucceeded,
  openFreshWorkspace,
  openProject,
  openSettings,
  requestBox,
  runGoing,
  slash,
} from '../../studio/e2e/workbench.ts';
import type {
  DesktopDiagnosticEvent,
  DesktopDiagnosticsBridge,
} from '../src/diagnostics-bridge.ts';

// An isolated app-data directory: this test never opens a person's Corral workspace.
const desktop = resolve(import.meta.dirname, '..');
const expectedNode = readFileSync(resolve(desktop, '../../.node-version'), 'utf8').trim();
const stoppedRunSelector =
  '[data-testid="chat-timeline"] [data-presence-label^="run:"]:is([data-presence="interrupted"], [data-presence="cancelled"])';
const data = mkdtempSync(join(tmpdir(), 'corral-desktop-smoke-'));
const binary = process.argv[2];
const env: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  ),
);
const hostTools = join(data, 'host-tools');
mkdirSync(hostTools);
const excluded = new Set(['node', 'nodejs', 'npm', 'npx', 'pnpm', 'pnpx', 'corepack', 'fnm']);
for (const name of readdirSync('/usr/bin'))
  if (!excluded.has(name)) symlinkSync(join('/usr/bin', name), join(hostTools, name));
assert(!existsSync(join(hostTools, 'node')) && !existsSync(join(hostTools, 'pnpm')));
env.PATH = hostTools;
env.LANG = 'en_US.UTF-8';
delete env.ELECTRON_RUN_AS_NODE;
const launch = async () => {
  const instance = await _electron.launch({
    ...(binary ? { executablePath: resolve(binary) } : {}),
    args: [...(binary ? [] : [desktop]), `--data-dir=${data}`, '--mock-only'],
    env,
    chromiumSandbox: true,
    timeout: 30000,
  });
  await instance.evaluate(({ dialog }) => {
    const state = globalThis as unknown as { desktopSmokeErrors: string[] };
    state.desktopSmokeErrors = [];
    dialog.showErrorBox = (title, message) => state.desktopSmokeErrors.push(`${title}: ${message}`);
  });
  return instance;
};
const pauseActiveRun = async (page: Page) => {
  await expect(runGoing(page)).toBeAttached();
  await expect(
    page.locator('[data-slot="composer-host"]').getByRole('button', { name: 'Stop', exact: true }),
  ).toBeVisible();
  await slash(page, 'pause');
  await expect(
    page.getByTestId('activity-bar').getByRole('button', { name: 'Resume', exact: true }),
  ).toBeVisible();
};
const showSidebar = async (page: Page) => {
  const sidebar = page.getByTestId('app-sidebar');
  const opener = page.getByRole('button', { name: 'Show the sidebar', exact: true });
  await expect(sidebar.or(opener).first()).toBeVisible({ timeout: 30000 });
  if (!(await sidebar.isVisible())) await opener.click();
  await expect(sidebar).toBeVisible();
};
let application: Awaited<ReturnType<typeof launch>> | null = null;
try {
  console.log('Launching isolated app');
  application = await launch();
  const page = await application.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  console.log('Window attached');
  await openFreshWorkspace(page);
  await openProject(page, 'My project');
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/projects\/default$/, { timeout: 30000 });
  // the system draws the window buttons over the top bar; Studio draws none of its own.
  await expect(page.getByRole('button', { name: 'Close window' })).toHaveCount(0);
  console.log(
    'Window controls overlay:',
    await page.evaluate(
      () =>
        (navigator as unknown as { windowControlsOverlay?: { visible: boolean } })
          .windowControlsOverlay?.visible ?? 'unsupported',
    ),
  );
  // switching an idle workspace still asks; cancelling preserves the running server.
  const initialInfo = await page.evaluate(() =>
    (
      window as unknown as {
        corralDesktop: { info(): Promise<{ workspace: string; node: string }> };
      }
    ).corralDesktop.info(),
  );
  const initialWorkspace = initialInfo.workspace;
  assert.equal(initialWorkspace, join(data, 'playbook-profile', 'workspaces', 'default'));
  assert.equal(initialInfo.node, expectedNode);
  const switchTarget = join(data, 'switch-target');
  mkdirSync(switchTarget);
  await application.evaluate(({ dialog }, workspace) => {
    const state = process as typeof process & { switchPrompts?: number };
    state.switchPrompts = 0;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] });
    dialog.showMessageBox = async () => {
      state.switchPrompts = (state.switchPrompts ?? 0) + 1;
      return { response: 0, checkboxChecked: false };
    };
  }, switchTarget);
  const initialUrl = page.url();
  await page.evaluate(() => {
    void (
      window as unknown as { corralDesktop: { openWorkspace(): Promise<void> } }
    ).corralDesktop.openWorkspace();
  });
  await expect
    .poll(() =>
      application?.evaluate(
        () => (process as typeof process & { switchPrompts?: number }).switchPrompts,
      ),
    )
    .toBe(1);
  assert.equal(page.url(), initialUrl);
  assert.equal(
    await page.evaluate(
      async () =>
        (
          await (
            window as unknown as { corralDesktop: { info(): Promise<{ workspace: string }> } }
          ).corralDesktop.info()
        ).workspace,
    ),
    initialWorkspace,
  );
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await page.evaluate(() => {
    void (
      window as unknown as { corralDesktop: { openWorkspace(): Promise<void> } }
    ).corralDesktop.openWorkspace();
  });
  await expect
    .poll(async () =>
      page
        .evaluate(
          async () =>
            (
              await (
                window as unknown as { corralDesktop: { info(): Promise<{ workspace: string }> } }
              ).corralDesktop.info()
            ).workspace,
        )
        .catch(() => null),
    )
    .toBe(switchTarget);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//);
  await expect(page.getByTestId('app-sidebar')).toBeVisible();
  await application.evaluate(({ dialog }, workspace) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] });
  }, initialWorkspace);
  await page.evaluate(() => {
    void (
      window as unknown as { corralDesktop: { openWorkspace(): Promise<void> } }
    ).corralDesktop.openWorkspace();
  });
  await expect
    .poll(async () =>
      page
        .evaluate(
          async () =>
            (
              await (
                window as unknown as { corralDesktop: { info(): Promise<{ workspace: string }> } }
              ).corralDesktop.info()
            ).workspace,
        )
        .catch(() => null),
    )
    .toBe(initialWorkspace);
  await expect(page.getByTestId('app-sidebar')).toBeVisible();
  const diagnosticPreview = (tab: Page) =>
    tab.evaluate(() =>
      (
        window as unknown as { corralDesktop: { diagnostics: DesktopDiagnosticsBridge } }
      ).corralDesktop.diagnostics.preview(),
    );
  assert.deepEqual(
    await diagnosticPreview(page),
    [],
    'Normal workspace switches are not incidents',
  );
  console.log('Idle workspace switch confirmation, cancel and reopen passed');
  // Double-clicking the empty top bar maximizes, as a system title bar does.
  await page.getByRole('banner').dispatchEvent('dblclick');
  await expect
    .poll(() =>
      application?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized()),
    )
    .toBe(true);
  const secondLaunch = spawn(
    binary ? resolve(binary) : application.process().spawnfile,
    [...(binary ? [] : [desktop]), `--data-dir=${data}`, '--mock-only'],
    { env, timeout: 10000, stdio: 'ignore' },
  );
  const [secondExit] = await once(secondLaunch, 'exit');
  assert.equal(secondExit, 0, 'second launch forwards to the existing window');
  assert.equal(
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.isMaximized(),
    ),
    true,
    'second launch preserves the existing window',
  );
  await page.getByRole('banner').dispatchEvent('dblclick');
  // a native menu item runs the page's own command (the palette here).
  await application.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined =>
      items.find((item) => item.label === 'Command palette') ??
      items.flatMap((item) => (item.submenu ? [find(item.submenu.items)] : [])).find(Boolean);
    find(Menu.getApplicationMenu()?.items ?? [])?.click();
  });
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await page.keyboard.press('Control+n');
  await expect(page).toHaveURL(/\/sessions\/session_/);
  await requestBox(page).fill('Desktop packaged smoke');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await pauseActiveRun(page);
  await application.evaluate(({ dialog }) => {
    const state = globalThis as unknown as { confirmationCount: number };
    state.confirmationCount = 0;
    dialog.showMessageBox = async () => {
      state.confirmationCount++;
      return { response: 0, checkboxChecked: false };
    };
  });
  const quitKey = (type: 'keyDown' | 'keyUp') =>
    application?.evaluate(({ BrowserWindow }, type) => {
      const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'] as (
        | 'meta'
        | 'control'
      )[];
      BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({
        type,
        keyCode: 'Q',
        modifiers,
      });
    }, type);
  await quitKey('keyDown');
  await expect(
    page.getByRole('status').filter({ hasText: 'or press it twice to quit' }),
  ).toBeVisible();
  await quitKey('keyUp');
  await page.waitForTimeout(2000);
  assert.equal(application.process().exitCode, null, 'one press does not quit while a run goes');
  assert.equal(
    await application.evaluate(
      () => (globalThis as unknown as { confirmationCount: number }).confirmationCount,
    ),
    0,
    'the quit shortcut asks nothing',
  );
  await slash(page, 'resume');
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 30000 });
  await showSidebar(page);
  const settingsDialog = await openSettings(page);
  await page
    .getByRole('radiogroup', { name: 'Appearance', exact: true })
    .getByRole('radio', { name: 'Dark', exact: true })
    .click();
  // the window follows the page's theme.
  await expect
    .poll(() =>
      application?.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getBackgroundColor().toLowerCase(),
      ),
    )
    .toBe('#151615');
  // native zoom and menu shortcuts respect the settings modal.
  await page.getByRole('link', { name: 'Shortcuts', exact: true }).click();
  const settingsUrl = page.url();
  await page.keyboard.press('Control+n');
  assert.equal(page.url(), settingsUrl);
  const unzoomedWidth = await page.evaluate(() => innerWidth);
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2),
  );
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(unzoomedWidth * 0.6);
  assert.equal(
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor(),
    ),
    2,
  );
  await expect(
    settingsDialog.getByRole('button', { name: 'Close settings', exact: true }),
  ).toBeInViewport();
  assert(await settingsDialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
  mkdirSync(join(desktop, 'release'), { recursive: true });
  console.log(
    'Settings zoom viewport:',
    await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      scale: devicePixelRatio,
    })),
  );
  const zoomCapture = await application.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('Missing native window');
    return (await window.webContents.capturePage()).toPNG().toString('base64');
  });
  writeFileSync(
    join(desktop, 'release/settings-200-percent.png'),
    Buffer.from(zoomCapture, 'base64'),
  );
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1),
  );
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(unzoomedWidth);
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  console.log('Settings modal: native 200% zoom, shortcut boundary and work return passed');
  await page
    .getByRole('textbox', { name: 'Request', exact: true })
    .fill('A draft preserved across restart');
  mkdirSync(join(desktop, 'release'), { recursive: true });
  await page.screenshot({ path: join(desktop, 'release/desktop-smoke.png') });
  const closed = application.waitForEvent('close');
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await closed;
  console.log('Launching isolated app');
  application = await launch();
  const restored = await application.firstWindow();
  await restored.waitForURL(/\/sessions\/session_/, { timeout: 30000 });
  await expect(lastRunSucceeded(restored)).toBeVisible();
  await expect(restored.getByTestId('chat-timeline').getByTestId('chat-result')).toBeVisible();
  await expect(restored.getByRole('textbox', { name: 'Request', exact: true })).toHaveValue(
    'A draft preserved across restart',
  );
  await expect(restored.locator('html')).toHaveAttribute('data-theme', 'dark');
  const frame = await restored.evaluate(() => ({
    node: typeof (window as unknown as { require?: unknown }).require,
    bridge: typeof (window as unknown as { corralDesktop?: unknown }).corralDesktop,
  }));
  assert.deepEqual(frame, { node: 'undefined', bridge: 'object' });
  await restored.getByRole('button', { name: 'Send', exact: true }).click();
  await pauseActiveRun(restored);
  const pid = await application.evaluate(() => process.pid);
  assert(pid);
  const children = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
  const sidecar = children.find((child) => {
    try {
      const args = readFileSync(`/proc/${child}/cmdline`, 'utf8').split('\0');
      return (
        args.some((arg) => arg.endsWith('/server/sidecar.mjs')) &&
        args.includes(join(data, 'playbook-profile', 'workspaces/default'))
      );
    } catch {
      return false;
    }
  });
  assert(sidecar, 'only this test app owns the selected sidecar');
  console.log('Checking sidecar recovery');
  process.kill(sidecar, 'SIGKILL');
  await restored.waitForURL('corral://startup/');
  await restored.getByRole('button', { name: 'Try again', exact: true }).click();
  await restored.waitForURL(/\/sessions\/session_/, { timeout: 30000 });
  const ended = restored
    .getByTestId('chat-timeline')
    .getByText('The local server restarted', { exact: true });
  await expect(ended).toHaveCount(1);
  await expect(ended).toBeVisible();
  const serverEvents = await diagnosticPreview(restored);
  assert.deepEqual(
    serverEvents.map(({ process, reason }) => [process, reason]),
    [['server', 'killed']],
  );
  console.log('Interrupted turn notice passed');
  await expect(runGoing(restored)).toHaveCount(0);
  await restored.getByRole('textbox', { name: 'Request', exact: true }).fill('Quit while paused');
  await restored.getByRole('button', { name: 'Send', exact: true }).click();
  await pauseActiveRun(restored);
  const stopped = application.waitForEvent('close');
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await stopped;
  console.log('Active-run quit without asking; checking failed startup');
  const stateFile = join(data, 'playbook-profile', 'desktop.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const blocked = join(data, 'blocked-workspace');
  writeFileSync(blocked, 'not a directory');
  writeFileSync(stateFile, JSON.stringify({ ...state, workspace: blocked, route: '/' }));
  console.log('Launching isolated app');
  application = await launch();
  const recovery = await application.firstWindow();
  await expect(
    recovery.getByRole('heading', { name: 'Could not open this workspace' }),
  ).toBeVisible({ timeout: 30000 });
  rmSync(blocked);
  mkdirSync(blocked);
  await recovery.getByRole('button', { name: 'Try again', exact: true }).click();
  await openFreshWorkspace(recovery);
  await application.evaluate(({ dialog }, workspace) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, state.workspace);
  await Promise.all([
    recovery.waitForURL('corral://startup/'),
    recovery.evaluate(() => {
      void (
        window as unknown as { corralDesktop: { openWorkspace: () => Promise<void> } }
      ).corralDesktop.openWorkspace();
    }),
  ]);
  await showSidebar(recovery);
  const conversation = recovery
    .getByTestId('app-sidebar')
    .getByRole('link', { name: /\bDesktop packaged smoke\b/ });
  await expect(conversation).toBeVisible({ timeout: 30000 });
  // an obsolete recovery load must not report that the installation is broken.
  assert.deepEqual(
    await application.evaluate(
      () => (globalThis as unknown as { desktopSmokeErrors: string[] }).desktopSmokeErrors,
    ),
    [],
    'Retrying and switching workspaces must not report a missing recovery screen',
  );
  await conversation.click();
  // Both unfinished turns have a terminal status in their own conversation rows.
  await expect(recovery.locator(stoppedRunSelector)).toHaveCount(2);
  console.log('Checking renderer recovery');
  const route = recovery.url();
  await requestBox(recovery).fill('Continue while the renderer recovers');
  await recovery.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(runGoing(recovery)).toBeAttached();
  const readRuns = async () => {
    const { backendSessionId } = await (await fetch('/api/v1/health')).json();
    const runs: { runId: string; status: string }[] = await (await fetch('/api/v1/runs')).json();
    return { backendSessionId, runs: runs.map(({ runId, status }) => ({ runId, status })) };
  };
  const beforeCrash = await recovery.evaluate(readRuns);
  assert(beforeCrash.backendSessionId);
  assert.equal(beforeCrash.runs.filter((run) => run.status === 'running').length, 1);
  const finished = {
    ...beforeCrash,
    runs: beforeCrash.runs.map((run) =>
      run.status === 'running' ? { ...run, status: 'succeeded' } : run,
    ),
  };
  const killRenderer = async () => {
    const pid = await application?.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId(),
    );
    assert(pid);
    process.kill(pid, 'SIGKILL');
  };
  // Playwright marks a crashed target permanently. Inspect each replacement through Electron.
  const expectConversation = () =>
    expect
      .poll(
        () =>
          application?.evaluate(
            async ({ BrowserWindow }, { route, selector, read }) => {
              const contents = BrowserWindow.getAllWindows()[0]?.webContents;
              if (!contents || contents.isLoading() || contents.getURL() !== route) return null;
              return contents.executeJavaScript(
                `document.querySelectorAll(${JSON.stringify(selector)}).length === 2 && (${read})()`,
              );
            },
            { route, selector: stoppedRunSelector, read: readRuns.toString() },
          ),
        { timeout: 30000 },
      )
      .toEqual(finished);
  const crashed = recovery.waitForEvent('crash');
  await killRenderer();
  await crashed;
  await expectConversation();
  await killRenderer();
  await expect
    .poll(
      () =>
        application?.evaluate(async ({ BrowserWindow }) => {
          const contents = BrowserWindow.getAllWindows()[0]?.webContents;
          if (!contents || contents.isLoading() || contents.getURL() !== 'corral://startup/')
            return null;
          return contents.executeJavaScript('document.getElementById("title")?.textContent');
        }),
      { timeout: 15000 },
    )
    .toBe('The screen closed unexpectedly');
  await application.evaluate(async ({ BrowserWindow }) => {
    await BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(
      'document.getElementById("retry").click()',
    );
  });
  await expectConversation();
  const report = join(data, 'diagnostic-export.json');
  const incidents: DesktopDiagnosticEvent[] = await application.evaluate(
    async ({ BrowserWindow, dialog }, path) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      if (!contents) throw new Error('Missing recovered renderer');
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
      return contents.executeJavaScript(`(async () => {
      const api = window.corralDesktop.diagnostics;
      const preview = await api.preview();
      if (await api.export(preview) !== 'saved') throw new Error('Diagnostic export failed');
      return preview;
    })()`);
    },
    report,
  );
  assert.equal(incidents.length, 3);
  for (const incident of incidents.slice(0, 2)) {
    assert.equal(incident.process, 'renderer');
    assert(['killed', 'crashed', 'unexpected-exit'].includes(incident.reason));
  }
  assert.deepEqual(incidents.slice(2), serverEvents);
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), incidents);
  for (const incident of incidents) {
    assert.deepEqual(Object.keys(incident).sort(), [
      'lastStep',
      'process',
      'reason',
      'timestamp',
      'version',
    ]);
    assert.equal(incident.lastStep, 'open-conversation');
  }
  assert.deepEqual(errors, []);
  console.log(
    'Smoke passed: isolated desktop, SQLite history, draft/theme/route, single instance, quit while runs go, renderer/sidecar recovery, startup retry and workspace reopening; no host Node/pnpm.',
  );
} finally {
  console.log('Cleaning up isolated app');
  const force = setTimeout(() => application?.process().kill('SIGKILL'), 5000);
  try {
    await application
      ?.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      })
      .catch(() => {});
    await application?.close().catch(() => {});
  } finally {
    clearTimeout(force);
  }
  rmSync(data, { recursive: true, force: true });
}
