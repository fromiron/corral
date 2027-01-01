import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { candidateHash } from '../../../tools/release/candidate.ts';
import { closeSettings, openFreshWorkspace } from '../../studio/e2e/workbench.ts';
import {
  checkBudgets,
  initialPayload,
  type LaunchSample,
  measureUsage,
  startupLimit,
  summarize,
} from './app-performance.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    performance: { type: 'boolean' },
    baseline: { type: 'string' },
    'session-seconds': { type: 'string' },
  },
});
const windows = process.platform === 'win32';
assert(
  (windows || process.platform === 'linux') && positionals.length === 1 && positionals[0],
  'Pass the packaged Corral executable: a Windows EXE or a Linux AppImage',
);
const executable = resolve(positionals[0]);
assert(
  values.performance || (!values.baseline && !values['session-seconds']),
  'Use --performance for measurements',
);
const sessionSeconds = Number(values['session-seconds'] ?? 120);
assert(
  Number.isSafeInteger(sessionSeconds) && sessionSeconds >= 120,
  'Session duration must be at least 120 seconds',
);
const baseline = values.baseline
  ? JSON.parse(await readFile(resolve(values.baseline), 'utf8'))
  : undefined;
const candidate = values.performance ? candidateHash() : '';
const launches: LaunchSample[] = [];
let usage: Awaited<ReturnType<typeof measureUsage>> | undefined;

async function launch(measure: boolean) {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  assert(address && typeof address === 'object');
  await new Promise<void>((done) => listener.close(() => done()));
  const debugUrl = `http://127.0.0.1:${address.port}`;
  const scratch = await mkdtemp(join(tmpdir(), 'corral-app-smoke-'));
  const profile = join(scratch, 'profile');
  const started = performance.now();
  const remaining = () => Math.max(1, startupLimit - (performance.now() - started));
  const launcher = spawn(
    executable,
    [
      `--data-dir=${profile}`,
      `--remote-debugging-port=${address.port}`,
      '--mock-only',
      '--lang=en-US',
    ],
    {
      detached: !windows,
      env: {
        ...process.env,
        CORRAL_CONFIG_DIR: join(scratch, 'config'),
        TMP: scratch,
        TEMP: scratch,
        TMPDIR: scratch,
      },
      stdio: 'ignore',
    },
  );
  const exit = new Promise<number | null>((done) => launcher.once('close', done));
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  try {
    await once(launcher, 'spawn');
    await expect
      .poll(
        async () => {
          assert.deepEqual(
            [launcher.exitCode, launcher.signalCode],
            [null, null],
            'The app exited during startup',
          );
          const response = await fetch(`${debugUrl}/json/version`, {
            signal: AbortSignal.timeout(1000),
          }).catch(() => null);
          return response?.ok;
        },
        { timeout: remaining() },
      )
      .toBe(true);
    browser = await chromium.connectOverCDP(debugUrl, { timeout: remaining() });
    const context = browser.contexts()[0];
    assert(context);
    const page =
      context.pages()[0] ?? (await context.waitForEvent('page', { timeout: remaining() }));
    page.setDefaultTimeout(30000);
    let pageErrors = 0;
    let rateLimited = false;
    const throttled = new Promise<never>((_, reject) => {
      page.on('response', (response) => {
        if (response.status() !== 429 || !new URL(response.url()).pathname.startsWith('/api/v1/'))
          return;
        rateLimited = true;
        reject(new Error('Desktop workload hit the local HTTP 429 request limit'));
      });
    });
    void throttled.catch(() => {});
    page.on('pageerror', () => {
      pageErrors++;
    });
    await expect(page.getByTestId('app-sidebar')).toBeVisible({ timeout: remaining() });
    const sidebarMs = performance.now() - started;
    const payload = values.performance ? await initialPayload(page) : undefined;
    await openFreshWorkspace(page, remaining());
    await page.getByRole('button', { name: /^(Settings|설정)$/ }).click({ timeout: remaining() });
    await expect(page.locator('[data-settings-screen]')).toBeVisible({ timeout: remaining() });
    const elapsed = performance.now() - started;
    assert(elapsed < startupLimit);
    const saved = JSON.parse(
      await readFile(join(profile, 'playbook-profile', 'desktop.json'), 'utf8'),
    );
    assert.equal(new URL(page.url()).origin, `http://127.0.0.1:${saved.port}`);
    console.log(`${basename(executable)} to interactive Studio: ${(elapsed / 1000).toFixed(1)} s`);
    if (payload) launches.push({ sidebarMs, settingsMs: elapsed, payload });
    if (measure) {
      assert(launcher.pid);
      await closeSettings(page);
      usage = await Promise.race([
        throttled,
        measureUsage(page, launcher.pid, scratch, profile, executable, candidate, sessionSeconds),
      ]);
    }
    assert(!rateLimited, 'Desktop workload hit the local HTTP 429 request limit');
    assert.equal(pageErrors, 0, 'Packaged renderer reported errors');
    await page.close({ runBeforeUnload: true });
    const result = await Promise.race([exit, delay(120_000, null, { ref: false })]);
    assert.equal(result, 0, 'The app must exit cleanly');
  } finally {
    await browser?.close().catch(() => {});
    if (launcher.pid && launcher.exitCode === null && launcher.signalCode === null) {
      if (windows)
        spawnSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], {
          windowsHide: true,
        });
      else process.kill(-launcher.pid, 'SIGKILL');
      await Promise.race([exit, delay(5000, null, { ref: false })]);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

if (!values.performance) {
  await launch(false);
} else {
  for (let index = 1; index <= 5; index++) await launch(index === 5);
  assert(usage && launches.length === 5);
  assert.equal(candidateHash(), candidate, 'The source candidate changed during measurement');
  const format = windows
    ? /-portable\.exe$/i.test(executable)
      ? 'portable'
      : 'installed'
    : /\.AppImage$/i.test(executable)
      ? 'appimage'
      : 'unpacked';
  const report = summarize(launches, usage, candidate, format);
  const budgets = checkBudgets(report, baseline);
  const directory = resolve(import.meta.dirname, '../../../test-results/desktop');
  const name = `app-smoke-${process.platform}-${process.arch}-${format}.json`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, name), JSON.stringify({ ...report, budgets }, null, 2), {
    mode: 0o600,
  });
  console.log(name, report.metrics, budgets);
  assert.deepEqual(budgets.failed, [], 'Packaged performance budget exceeded');
}
