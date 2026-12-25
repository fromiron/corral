import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

const windows = process.platform === 'win32';
assert(
  (windows || process.platform === 'linux') && process.argv[2],
  'Pass the packaged Corral executable: a Windows EXE or a Linux AppImage',
);
const executable = resolve(process.argv[2]);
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
const startupLimit = 240_000;
const remaining = () => Math.max(1, startupLimit - (performance.now() - started));
const launcher = spawn(
  executable,
  [`--data-dir=${profile}`, `--remote-debugging-port=${address.port}`],
  {
    detached: !windows,
    env: {
      ...process.env,
      CORRAL_CONFIG_DIR: join(scratch, 'config'),
      TMP: scratch,
      TEMP: scratch,
    },
    stdio: ['ignore', 'ignore', windows ? 'ignore' : 'inherit'],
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
  const page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: remaining() }));
  await expect(page.getByTestId('app-sidebar')).toBeVisible({ timeout: remaining() });
  await page.getByRole('button', { name: /^(Settings|설정)$/ }).click({ timeout: remaining() });
  await expect(page.locator('[data-settings-screen]')).toBeVisible({ timeout: remaining() });
  const elapsed = performance.now() - started;
  assert(elapsed < startupLimit);
  const saved = JSON.parse(
    await readFile(join(profile, 'playbook-profile', 'desktop.json'), 'utf8'),
  );
  assert.equal(new URL(page.url()).origin, `http://127.0.0.1:${saved.port}`);
  console.log(`${basename(executable)} to interactive Studio: ${(elapsed / 1000).toFixed(1)} s`);
  await page.close({ runBeforeUnload: true });
  const result = await Promise.race([exit, delay(120_000, null, { ref: false })]);
  assert.equal(result, 0, 'The app must exit cleanly');
} finally {
  await browser?.close().catch(() => {});
  if (launcher.pid && launcher.exitCode === null && launcher.signalCode === null) {
    if (windows)
      spawnSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-launcher.pid, 'SIGKILL');
    await Promise.race([exit, delay(5000, null, { ref: false })]);
  }
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
