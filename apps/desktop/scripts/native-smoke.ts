import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { _electron, expect } from '@playwright/test';
import {
  closePanel,
  closeSettings,
  lastRunSucceeded,
  openFolderSettings,
  openPanelTab,
  requestBox,
  selectPanelTab,
  startSession,
  teamFromTemplate,
} from '../../studio/e2e/workbench.ts';

import { signedInCapture, signedInService } from './proof-auth-smoke.ts';

const verifyLogin = process.env.CORRAL_NATIVE_PROOF_AUTH === '1';
// Real packaged window, native menu and persisted server. Only model replies use the
// already-supported mock mode; no production workspace or provider credential is opened.
const desktop = resolve(import.meta.dirname, '..');
const binary = resolve(process.argv[2] ?? join(desktop, 'release/win-unpacked/corral.exe'));
const data = mkdtempSync(join(tmpdir(), 'corral-native-smoke-'));
const original = join(data, 'preview-repository');
mkdirSync(original);
let forbiddenRequests = 0;
const canary = createServer((_request, response) => {
  forbiddenRequests++;
  response.end('A preview must not reach this unrelated origin.');
});
await new Promise<void>((done) => canary.listen(0, '127.0.0.1', done));
canary.unref();
const canaryAddress = canary.address();
assert(canaryAddress && typeof canaryAddress === 'object');
const forbiddenUrl = `http://127.0.0.1:${canaryAddress.port}/outside`;
const gitPath =
  process.env.CORRAL_TEST_GIT ??
  execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'], { encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)[0];
if (!gitPath || !isAbsolute(gitPath)) throw new Error('Installed Git executable is required');
const git = (...args: string[]) =>
  execFileSync(
    gitPath,
    [
      '-c',
      'user.name=Native verification',
      '-c',
      'user.email=verification@example.invalid',
      ...args,
    ],
    { cwd: original, windowsHide: true },
  );
git('init', '-q');
writeFileSync(
  join(original, 'index.html'),
  `<!doctype html><link rel="stylesheet" href="/style.css"><h1>Native interactive preview</h1><button onclick="document.querySelector('p').textContent='Count: 1'">Add</button><p>Count: 0</p><a href="${forbiddenUrl}">Leave preview</a>`,
);
writeFileSync(join(original, 'style.css'), 'h1 { color: rgb(25, 90, 40); }');
writeFileSync(join(original, 'example.ts'), 'export function inspect() { debugger; }\n');
if (verifyLogin) writeFileSync(join(original, 'signed-in.cjs'), signedInService);
git('add', '.');
git('commit', '-q', '-m', 'Native preview fixture');
const env: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  ),
);
delete env.ELECTRON_RUN_AS_NODE;
env.CORRAL_CONFIG_DIR = join(data, 'test-configuration');
if (process.platform === 'win32')
  env.PATH = `${join(process.env.SystemRoot ?? 'C:/Windows', 'System32')};${dirname(gitPath)}`;
if (process.platform === 'linux') {
  const hostTools = join(data, 'host-tools');
  mkdirSync(hostTools);
  const excluded = new Set(['node', 'nodejs', 'npm', 'npx', 'pnpm', 'pnpx', 'corepack', 'fnm']);
  for (const name of readdirSync('/usr/bin'))
    if (!excluded.has(name)) symlinkSync(join('/usr/bin', name), join(hostTools, name));
  env.PATH = hostTools;
}
const launch = () =>
  _electron.launch({
    executablePath: binary,
    args: [
      `--data-dir=${data}`,
      '--mock-only',
      '--lang=en-US',
      '--use-fake-device-for-media-stream',
    ],
    env,
    timeout: 60000,
  });
let application: Awaited<ReturnType<typeof launch>> | null = null;
let failedFlow = false;
const pendingRequests = new Map<unknown, string>();
let runRequest: unknown;
async function observeNativeErrors() {
  await application?.evaluate(({ dialog }) => {
    const state = globalThis as unknown as {
      nativeSmokeErrors: { title: string; message: string }[];
    };
    state.nativeSmokeErrors = [];
    // Observe native error dialogs so a failed product flow reports its actual error
    // instead of indefinitely blocking the isolated test behind an OS modal.
    dialog.showErrorBox = (title, message) => state.nativeSmokeErrors.push({ title, message });
  });
}
async function waitForQuit(pending: Promise<unknown>) {
  try {
    await pending;
  } catch (error) {
    const errors = await application
      ?.evaluate(
        () => (globalThis as unknown as { nativeSmokeErrors: unknown[] }).nativeSmokeErrors,
      )
      .catch(() => []);
    throw new Error(`Native quit did not complete: ${JSON.stringify(errors)}`, { cause: error });
  }
}
async function closePalette(page: import('@playwright/test').Page) {
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  // Visibility precedes React's focus effect; keyboard input must target the actual field.
  await expect(dialog.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}
async function nativeMenu(label: string, checked?: boolean) {
  if (!application) throw new Error('Application missing');
  await application.evaluate(
    ({ Menu }, selection) => {
      const localized: Record<string, string> = {
        'Command palette': '명령 팔레트',
        'Close window to tray': '창을 닫으면 트레이로 숨기기',
        'Also keep awake while paused or awaiting input': '일시정지·응답 대기 중에도 절전 방지',
        Quit: '종료',
      };
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined =>
        items.find(
          (item) => item.label === selection.label || item.label === localized[selection.label],
        ) ??
        items.flatMap((item) => (item.submenu ? [find(item.submenu.items)] : [])).find(Boolean);
      const item = find(Menu.getApplicationMenu()?.items ?? []);
      if (!item?.enabled) throw new Error(`Native menu missing: ${selection.label}`);
      if (selection.checked === undefined || item.checked !== selection.checked) item.click();
    },
    { label, checked },
  );
}
try {
  application = await launch();
  await observeNativeErrors();
  const page = await application.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(`Native renderer error: ${error.message}`);
  });
  page.on('request', (request) => {
    pendingRequests.set(request, `${request.method()} ${new URL(request.url()).pathname}`);
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/runs')
      runRequest = request.postDataJSON();
  });
  page.on('requestfinished', (request) => pendingRequests.delete(request));
  page.on('requestfailed', (request) => pendingRequests.delete(request));
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 60000 });
  await expect(page.getByTestId('app-sidebar')).toBeVisible();
  if (await page.getByRole('button', { name: '설정', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '설정', exact: true }).click();
    await page.getByRole('combobox', { name: '언어', exact: true }).click();
    await page.getByRole('option', { name: 'English', exact: true }).click();
    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  }
  assert.equal(
    await page.evaluate(async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        for (const track of media.getTracks()) track.stop();
        return 'unexpected media grant';
      } catch (error) {
        return (error as Error).name;
      }
    }),
    'NotAllowedError',
  );
  console.log('Native permission boundary: microphone and camera denied.');
  // Folder linking and trust are in the settings dialog's Folders & tools.
  const folder = await openFolderSettings(page);
  await application.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, original);
  await folder.getByRole('button', { name: 'Choose folder…', exact: true }).click();
  await expect(folder.getByText(original, { exact: true })).toBeVisible();
  const linkResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      response.url().endsWith('/projects/default/workspace'),
  );
  const [linkedResponse] = await Promise.all([
    linkResponse,
    folder.getByRole('button', { name: 'Link folder', exact: true }).click(),
  ]);
  assert.equal(linkedResponse.status(), 201);
  await closeSettings(page);
  await teamFromTemplate(page);
  await startSession(page, 'Native package validation');
  await openPanelTab(page, 'Changes');
  const workingCopy = page.getByRole('region', { name: 'Worktree', exact: true });
  const createCopy = workingCopy.getByRole('button', { name: /Make a worktree from/ });
  const review = workingCopy.getByRole('link', { name: 'Review changes', exact: true });
  await expect(createCopy.or(review).first()).toBeVisible({ timeout: 30000 });
  if (await createCopy.isVisible()) await createCopy.click();
  await expect(review).toBeVisible({ timeout: 30000 });
  await closePanel(page);
  console.log('Native folder picker, trust and real Git working copy are ready.');
  await requestBox(page).fill('Write a brief native package validation note.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 30000 });
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const sessionId = location.pathname.split('/sessions/')[1]?.split('/')[0];
          if (!sessionId) return null;
          const response = await fetch(
            '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/proof-brief',
          );
          if (!response.ok) return null;
          const brief = await response.json();
          return brief.checksCompare.structural?.changes?.existing?.[0]?.ruleId ?? null;
        }),
      { timeout: 30000 },
    )
    .toBe('no-debugger');
  await openPanelTab(page, 'Changes');
  const structural = page.getByRole('region', { name: 'Structural checks', exact: true });
  await expect(structural).toBeVisible({ timeout: 15000 });
  await structural.getByText(/Already present/).click();
  await expect(structural.getByText('no-debugger', { exact: true })).toBeVisible();
  if (verifyLogin) await signedInCapture(application, page);
  await closePanel(page);
  console.log('Native code helper scanned both snapshots and displayed the existing finding.');
  await openPanelTab(page, 'Files');
  await page.getByRole('treeitem', { name: 'index.html', exact: true }).click();
  await page.getByRole('button', { name: 'Open preview', exact: true }).click();
  const staticFrame = page.frameLocator('[data-testid="file-preview-frame"]');
  await expect(
    staticFrame.getByRole('heading', { name: 'Native interactive preview' }),
  ).toBeVisible();
  await staticFrame.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(staticFrame.getByText('Count: 0', { exact: true })).toBeVisible();
  const previewUrl = await page.getByTestId('file-preview-frame').getAttribute('src');
  assert(previewUrl);
  await page.getByRole('button', { name: 'Open interactive preview', exact: true }).click();
  await expect
    .poll(() =>
      application
        ?.context()
        .pages()
        .some((item) => item.url() === previewUrl),
    )
    .toBe(true);
  const interactive = application
    .context()
    .pages()
    .find((item) => item.url() === previewUrl);
  assert(interactive, 'native WebContentsView is exposed as the real preview page');
  await expect(interactive.getByRole('heading', { name: 'Native interactive preview' })).toHaveCSS(
    'color',
    'rgb(25, 90, 40)',
  );
  await interactive.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(interactive.getByText('Count: 1', { exact: true })).toBeVisible();
  assert.equal(
    await interactive.evaluate(() => 'corralDesktop' in window || 'require' in window),
    false,
  );
  const jars = await application.evaluate(async ({ webContents }, target) => {
    const all = webContents.getAllWebContents();
    const preview = all.find((contents) => contents.getURL() === target);
    const studio = all.find((contents) => /^http:\/\/127\.0\.0\.1:\d+\//.test(contents.getURL()));
    if (!preview || !studio) throw new Error('Both actual content surfaces are required');
    return {
      isolated: preview.session !== studio.session,
      preview: await preview.session.cookies.get({}),
    };
  }, previewUrl);
  assert.equal(jars.isolated, true);
  assert.deepEqual(jars.preview, []);
  const blocked = application.evaluate(({ webContents }, target) => {
    const preview = webContents
      .getAllWebContents()
      .find((contents) => contents.getURL() === target);
    if (!preview) throw new Error('Preview is missing');
    return new Promise<boolean>((done) =>
      preview.once('will-navigate', (event) => done(event.defaultPrevented)),
    );
  }, previewUrl);
  await interactive
    .getByRole('link', { name: 'Leave preview', exact: true })
    .click({ noWaitAfter: true });
  assert.equal(await blocked, true);
  assert.equal(forbiddenRequests, 0);
  // Chromium reports a scheduled navigation even when Electron prevents it.
  // Read the actual native surface rather than waiting for an intentionally absent commit.
  const retained = await application.evaluate(async ({ webContents }, target) => {
    const preview = webContents
      .getAllWebContents()
      .find((contents) => contents.getURL() === target);
    if (!preview) throw new Error('Preview navigated away from its lease');
    return {
      url: preview.getURL(),
      count: await preview.executeJavaScript("document.querySelector('p').textContent"),
      image: (await preview.capturePage()).toPNG().toString('base64'),
    };
  }, previewUrl);
  assert.equal(retained.url, previewUrl);
  assert.equal(retained.count, 'Count: 1');
  mkdirSync(join(desktop, 'release'), { recursive: true });
  writeFileSync(
    join(desktop, 'release/native-interactive-preview.png'),
    Buffer.from(retained.image, 'base64'),
  );
  await selectPanelTab(page, 'index.html');
  await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  await expect.poll(() => interactive.isClosed()).toBe(true);
  console.log(
    'Native interactive preview: JS/CSS, cookie isolation, blocked navigation and lease closure passed.',
  );
  await requestBox(page).fill('Draft preserved across a packaged restart');
  const route = new URL(page.url()).pathname;
  await nativeMenu('Command palette');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await closePalette(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('link', { name: 'Shortcuts', exact: true }).click();
  const edit = page.getByRole('button', {
    name: /, change shortcut for Command palette$/,
  });
  await edit.click();
  await edit.press('Control+Shift+k');
  await expect(edit).toHaveText('Ctrl+Shift+K');
  // Settings owns keyboard focus; native and web shortcuts cannot open background UI.
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+Shift+k');
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect
    .poll(() =>
      application?.evaluate(({ Menu }) => {
        const all = (items: Electron.MenuItem[]): Electron.MenuItem[] =>
          items.flatMap((item) => [item, ...(item.submenu ? all(item.submenu.items) : [])]);
        return all(Menu.getApplicationMenu()?.items ?? []).find((item) =>
          ['Command palette', '명령 팔레트'].includes(item.label),
        )?.accelerator;
      }),
    )
    .toBe('CommandOrControl+Shift+K');
  await page.keyboard.press('Control+Shift+k');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await closePalette(page);
  console.log('Native shortcut remap passed.');
  await nativeMenu('Close window to tray', true);
  await nativeMenu('Also keep awake while paused or awaiting input', true);
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect
    .poll(() =>
      application?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    )
    .toBe(false);
  assert.equal(application.process().exitCode, null, 'closing to tray retains the real host');
  // A second real process uses Electron's single-instance lock to restore the hidden window.
  await promisify(execFile)(binary, [`--data-dir=${data}`, '--mock-only', '--lang=en-US'], {
    env,
    timeout: 10000,
    windowsHide: true,
  });
  await expect
    .poll(() =>
      application?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    )
    .toBe(true);
  mkdirSync(join(desktop, 'release'), { recursive: true });
  await page.screenshot({ path: join(desktop, `release/native-smoke-${process.platform}.png`) });
  const closed = application.waitForEvent('close', { timeout: 20000 });
  await nativeMenu('Quit');
  await waitForQuit(closed);
  const saved = JSON.parse(readFileSync(join(data, 'desktop.json'), 'utf8'));
  assert.equal(saved.closeToTray, true);
  assert.equal(saved.keepAwakeWhileWaiting, true);
  application = await launch();
  await observeNativeErrors();
  const restored = await application.firstWindow();
  await restored.waitForURL((url) => url.pathname === route, { timeout: 60000 });
  await expect(requestBox(restored)).toHaveValue('Draft preserved across a packaged restart');
  await expect(lastRunSucceeded(restored)).toBeVisible();
  await restored.keyboard.press('Control+Shift+k');
  await expect(restored.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await closePalette(restored);
  await restored.getByRole('button', { name: 'Settings', exact: true }).click();
  await restored.getByRole('link', { name: 'Shortcuts', exact: true }).click();
  await restored.getByRole('button', { name: 'Reset shortcuts', exact: true }).click();
  const reset = restored.getByRole('dialog', { name: 'Reset 1 changed shortcut to the default?' });
  await reset.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(
    restored.getByRole('button', { name: /, change shortcut for Command palette$/ }),
  ).toHaveText('Ctrl+K');
  await restored.getByRole('button', { name: 'Close settings', exact: true }).click();
  await restored.keyboard.press('Control+k');
  await expect(restored.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await closePalette(restored);
  assert.deepEqual(errors, []);
  // A WebContentsView's blank native parent must not stall the unsaved-edit probe.
  await openPanelTab(restored, 'Files');
  await restored.getByRole('treeitem', { name: 'index.html', exact: true }).click();
  await restored.getByRole('button', { name: 'Open preview', exact: true }).click();
  await restored.getByRole('button', { name: 'Open interactive preview', exact: true }).click();
  await expect
    .poll(() =>
      application
        ?.context()
        .pages()
        .some((item) => item.url().startsWith('http://127.0.0.2:')),
    )
    .toBe(true);
  const done = application.waitForEvent('close', { timeout: 20000 });
  await nativeMenu('Quit');
  await waitForQuit(done);
  application = null;
  console.log(
    'PASS: packaged window, UI request, isolated interactive preview, shortcut remap, persisted history/draft, tray, second-instance restore, restart; no host Node/pnpm.',
  );
} catch (error) {
  failedFlow = true;
  console.error('Native smoke flow failure:', error);
  const nativeErrors = await application
    ?.evaluate(() => (globalThis as unknown as { nativeSmokeErrors?: unknown[] }).nativeSmokeErrors)
    .catch(() => []);
  if (nativeErrors?.length) console.error(JSON.stringify(nativeErrors));
  const failed = application
    ?.context()
    .pages()
    .find((item) => /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url()));
  if (failed) {
    const state = await failed
      .evaluate(async () => {
        const response = await fetch('/api/v1/runs', { signal: AbortSignal.timeout(2000) });
        if (!response.ok) return { status: response.status };
        const runs = (await response.json()) as { runId: string; status: string }[];
        const read = async (path: string) => {
          const result = await fetch(path, { signal: AbortSignal.timeout(3000) });
          return { status: result.status, body: await result.json() };
        };
        const corrals = (await (await fetch('/api/v1/corrals')).json()) as { corralId: string }[];
        return {
          runs,
          snapshots: await Promise.all(
            runs.map((run) => read(`/api/v1/runs/${run.runId}/snapshot`)),
          ),
          corrals: await Promise.all(
            corrals.map((corral) => read(`/api/v1/corrals/${corral.corralId}`)),
          ),
        };
      })
      .catch(() => 'Server readback unavailable');
    const report = {
      state,
      runRequest,
      pendingRequests: [...pendingRequests.values()],
      workspace: data,
    };
    mkdirSync(resolve(desktop, '../../test-results'), { recursive: true });
    writeFileSync(
      resolve(desktop, '../../test-results/native-smoke-runtime-readback.json'),
      JSON.stringify(report, null, 2),
    );
    console.error(
      'Native failure readback saved; pending requests:',
      JSON.stringify(report.pendingRequests),
    );
    mkdirSync(join(desktop, 'release'), { recursive: true });
    await failed
      .screenshot({ path: join(desktop, 'release/native-smoke-failure.png') })
      .catch(() => {});
  }
  throw error;
} finally {
  if (application) {
    await application
      .evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      })
      .catch(() => {});
    await nativeMenu('Quit').catch(() => {});
    if (application.process().exitCode === null) {
      // Test failure cleanup only. This is never counted as a successful native quit.
      await application.evaluate(({ app }) => app.exit(1)).catch(() => {});
    }
    await application.close().catch(() => {});
  }
  const resolved = resolve(data);
  const fromTemp = relative(resolve(tmpdir()), resolved);
  assert(
    !isAbsolute(fromTemp) &&
      !fromTemp.startsWith('..') &&
      fromTemp.startsWith('corral-native-smoke-'),
  );
  if (failedFlow && process.env.CORRAL_NATIVE_RETAIN_FAILED === '1')
    console.log(`Retained isolated failed fixture: ${resolved}`);
  else rmSync(resolved, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  await new Promise<void>((done, reject) =>
    canary.close((error) => (error ? reject(error) : done())),
  );
}
