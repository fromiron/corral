import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ProjectToolConfig, Scheduler } from '@corral/contracts';
import { type BrowserServer, chromium } from 'playwright';
import { killProcessGroup, processGroupGone } from '../files/process-group.ts';
import { ownedConnection, proxyHttp } from '../preview/proxy.ts';
import { attestProcessConnection } from '../processes/connection-owner.ts';
import { spawnOwnedProcess } from '../processes/owned-process.ts';
import { commandEnvironment, resolveShellCommand } from '../processes/shells.ts';
import { CaptureFailure, type CaptureInput } from './pair-capture.ts';

export function browserCapture(
  service: NonNullable<ProjectToolConfig['previewServices']>[number],
  executablePath: string,
  timers: Scheduler,
  authorizeLaunch: () => void,
  signal?: AbortSignal,
  started?: () => void,
): CaptureInput['capture'] {
  return async ({ directory, home, port, scenario }) => {
    const cwd = await realpath(resolve(directory, service.cwd ?? '.'));
    if (cwd !== directory && !cwd.startsWith(directory + sep))
      throw new CaptureFailure('fixture_mismatch');
    const shell = await resolveShellCommand(service.command, service.shellId);
    const env = commandEnvironment(home);
    authorizeLaunch();
    const child = spawnOwnedProcess(shell.executable, shell.args, {
      cwd,
      env: { ...env, HOST: '127.0.0.1', PORT: String(port) },
      detached: process.platform !== 'win32',
      stdio: 'ignore',
    });
    if (child.pid) started?.();
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    const origin = 'http://proof.test';
    const secret = randomUUID();
    const attest = (_: string, listener: number, peer: number) =>
      attestProcessConnection(child, listener, peer);
    const proxy = createServer((request, response) => {
      try {
        const url = new URL(request.url ?? '');
        if (request.headers['x-corral-preview'] !== secret || url.origin !== origin)
          throw new Error();
        request.url = url.pathname + url.search;
        void proxyHttp({ operationId: secret, port, origin, request, response, attest }).catch(() =>
          response.writeHead(502).end(),
        );
      } catch {
        response.writeHead(403).end();
      }
    });
    let browser: BrowserServer | undefined;
    const stop = () => {
      killProcessGroup(child);
      void browser?.kill().catch(() => undefined);
    };
    signal?.addEventListener('abort', stop, { once: true });
    const cleanup = async () => {
      signal?.removeEventListener('abort', stop);
      killProcessGroup(child);
      const closed =
        (await browser?.close().then(
          () => true,
          () => false,
        )) ?? true;
      proxy.closeAllConnections();
      if (proxy.listening) await new Promise<void>((ok) => proxy.close(() => ok()));
      if (!(await (child.pid ? processGroupGone(child.pid, timers) : true)) || !closed)
        throw new CaptureFailure('cleanup_unconfirmed');
    };
    try {
      const deadline = Date.now() + (service.timeoutMs ?? scenario.readiness.timeoutMs);
      for (;;) {
        if (signal?.aborted) throw new CaptureFailure('not_run');
        if (
          failed ||
          child.exitCode !== null ||
          child.signalCode !== null ||
          Date.now() >= deadline
        )
          throw new CaptureFailure('build_failed');
        const socket = await ownedConnection(secret, port, attest).catch(() => null);
        if (socket) {
          socket.destroy();
          break;
        }
        await delay(50);
      }
      await new Promise<void>((ok, bad) => {
        proxy.once('error', bad);
        proxy.listen(0, '127.0.0.1', ok);
      });
      const address = proxy.address();
      if (!address || typeof address === 'string') throw new CaptureFailure('build_failed');
      try {
        browser = await chromium.launchServer({
          executablePath,
          chromiumSandbox: true,
          headless: true,
          env: env as Record<string, string>,
          proxy: { server: 'http://127.0.0.1:' + address.port, bypass: '<-loopback>' },
          args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
        });
      } catch {
        throw new CaptureFailure('browser_unavailable');
      }
      const client = await chromium.connect(browser.wsEndpoint());
      const screenshots: Buffer[] = [];
      for (const viewport of scenario.viewports)
        for (const theme of scenario.themes) {
          if (signal?.aborted) throw new CaptureFailure('not_run');
          const context = await client.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: theme,
            deviceScaleFactor: 1,
            serviceWorkers: 'block',
            acceptDownloads: false,
            extraHTTPHeaders: { 'x-corral-preview': secret },
          });
          try {
            const page = await context.newPage();
            const response = await page.goto(origin + scenario.route, {
              timeout: scenario.readiness.timeoutMs,
              waitUntil: 'domcontentloaded',
            });
            if (!response?.ok() || new URL(page.url()).origin !== origin) throw new Error();
            const ready = scenario.readiness;
            const locator =
              ready.kind === 'text'
                ? page.getByText(ready.value, { exact: true })
                : page.locator(ready.value);
            await locator.first().waitFor({ state: 'visible', timeout: ready.timeoutMs });
            screenshots.push(
              await page.screenshot({
                type: 'png',
                animations: 'disabled',
                timeout: ready.timeoutMs,
              }),
            );
          } catch {
            throw new CaptureFailure('readiness_failed');
          } finally {
            await context.close();
          }
        }
      return screenshots;
    } finally {
      await cleanup();
    }
  };
}
