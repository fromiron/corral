import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertOwnedBrowserOrigin } from '@corral/adapter-pi';
import type { ProjectToolConfig, Scheduler, VisualScenarioConfig } from '@corral/contracts';
import type { BrowserServer, Page } from 'playwright';
import { killProcessGroup, processGroupGone } from '../files/process-group.ts';
import { ownedConnection, proxyHttp } from '../preview/proxy.ts';
import { attestProcessConnection } from '../processes/connection-owner.ts';
import { spawnOwnedProcess } from '../processes/owned-process.ts';
import { commandEnvironment, resolveShellCommand } from '../processes/shells.ts';
import { matchesLogin } from './auth-state.ts';
import { CaptureFailure, type CaptureInput } from './pair-capture.ts';

async function screenshot(page: Page, { component, readiness }: VisualScenarioConfig) {
  const timeout = { timeout: readiness.timeoutMs };
  const options = { type: 'png', animations: 'disabled', ...timeout } as const;
  if (!component) return page.screenshot(options);

  const locator = page.locator('css=' + component.selector);
  await locator.waitFor({ ...timeout, state: 'visible' });
  if (component.state === 'hover') await locator.hover(timeout);
  if (component.state === 'focus') await locator.focus(timeout);
  const bounds = await locator.boundingBox(timeout);
  if (!bounds || bounds.width > 3840 || bounds.height > 2160)
    throw new CaptureFailure('fixture_mismatch');
  const matches = () =>
    locator.evaluate(
      (element, state) => state === 'default' || element.matches(':scope:' + state),
      component.state,
      timeout,
    );
  if (!(await matches())) throw new CaptureFailure('readiness_failed');
  const image = await locator.screenshot(options);
  if (!(await matches())) throw new CaptureFailure('readiness_failed');
  return image;
}

export function browserCapture(
  service: NonNullable<ProjectToolConfig['previewServices']>[number],
  executablePath: string,
  timers: Scheduler,
  authorizeLaunch: () => void,
  signal?: AbortSignal,
  started?: () => void,
  authorizeSignIn?: () => void,
): CaptureInput['capture'] {
  return async ({ directory, home, port, scenario, authState }) => {
    const cwd = await realpath(resolve(directory, service.cwd ?? '.'));
    if (cwd !== directory && !cwd.startsWith(directory + sep))
      throw new CaptureFailure('fixture_mismatch');
    const shell = await resolveShellCommand(service.command, service.shellId);
    const env = commandEnvironment(home);
    const serviceEnv: NodeJS.ProcessEnv = { ...env, HOST: '127.0.0.1', PORT: String(port) };
    if (scenario.preparation)
      serviceEnv.PATH = [
        dirname(process.execPath),
        join(cwd, 'node_modules', '.bin'),
        join(directory, 'node_modules', '.bin'),
        env.PATH,
      ]
        .filter(Boolean)
        .join(delimiter);
    if (signal?.aborted) throw new CaptureFailure('not_run');
    const { chromium } = await import('playwright').catch(() => {
      throw new CaptureFailure('browser_unavailable');
    });
    authorizeLaunch();
    if (signal?.aborted) throw new CaptureFailure('not_run');
    const child = spawnOwnedProcess(shell.executable, shell.args, {
      cwd,
      env: serviceEnv,
      detached: process.platform !== 'win32',
      stdio: 'ignore',
    });
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    const origin = authState?.origin ?? 'http://proof.test';
    const secret = randomUUID();
    const attest = (_: string, listener: number, peer: number) =>
      attestProcessConnection(child, listener, peer);
    let revoked = false;
    const beforeWrite = () => {
      if (signal?.aborted) throw new CaptureFailure('not_run');
      if (authState)
        try {
          authorizeSignIn?.();
        } catch {
          revoked = true;
          throw new CaptureFailure('auth_unavailable');
        }
    };
    const proxy = createServer((request, response) => {
      try {
        const url = assertOwnedBrowserOrigin(request.url ?? '', { origin });
        if (request.headers['x-corral-preview'] !== secret || request.headers.host !== url.host)
          throw new Error();
        request.url = url.pathname + url.search;
        void proxyHttp({
          operationId: secret,
          port,
          origin,
          request,
          response,
          attest,
          beforeWrite,
        }).catch(() => response.writeHead(502).end());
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
      if (child.pid) started?.();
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
          beforeWrite();
          const context = await client.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: theme,
            deviceScaleFactor: 1,
            ...(authState ? { storageState: structuredClone(authState.storageState) } : {}),
            serviceWorkers: 'block',
            acceptDownloads: false,
            extraHTTPHeaders: { 'x-corral-preview': secret },
          });
          try {
            await context.route('**/*', async (route) => {
              try {
                assertOwnedBrowserOrigin(route.request().url(), { origin });
                await route.continue();
              } catch {
                await route.abort('blockedbyclient').catch(() => {});
              }
            });
            await context.routeWebSocket('**/*', (socket) => socket.close());
            let refused = false;
            if (authState)
              context.on('response', (response) => {
                const code = response.status();
                if (code === 401 || code === 403 || (code >= 300 && code < 400 && code !== 304))
                  refused = true;
              });
            const page = await context.newPage();
            page.on('popup', (popup) => void popup.close().catch(() => {}));
            page.on('download', (download) => void download.cancel().catch(() => {}));
            const target = new URL(origin + scenario.route).href;
            const authenticated = async () => {
              if (!authState) return;
              beforeWrite();
              if (refused || page.url() !== target) throw new CaptureFailure('auth_failed');
              await page
                .getByText(authState.signedInText, { exact: true })
                .first()
                .waitFor({ state: 'visible', timeout: scenario.readiness.timeoutMs });
              const actual = await context.storageState({ indexedDB: true });
              if (refused || page.url() !== target || !matchesLogin(authState, actual))
                throw new CaptureFailure('auth_failed');
            };
            const response = await page.goto(target, {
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
            await authenticated();
            screenshots.push(await screenshot(page, scenario));
            await authenticated();
          } catch (error) {
            if (revoked) throw new CaptureFailure('auth_unavailable');
            if (error instanceof CaptureFailure) throw error;
            throw new CaptureFailure(
              signal?.aborted ? 'not_run' : authState ? 'auth_failed' : 'readiness_failed',
            );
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
