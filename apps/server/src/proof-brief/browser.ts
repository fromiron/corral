import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { assertOwnedBrowserOrigin } from '@corral/adapter-pi';
import {
  type ChangedRegion,
  PROOF_ORIGIN,
  type ProjectToolConfig,
  type Scheduler,
  type ScreenProposal,
  VisualCapturePair,
  type VisualScenarioConfig,
} from '@corral/contracts';
import { redactCredentials, redactPortableText, validatedReplayScreens } from '@corral/core';
import type { BrowserServer, CDPSession, Locator, Page, Request } from 'playwright';
import { PNG } from 'pngjs';
import { killProcessGroup, processGroupGone } from '../files/process-group.ts';
import {
  browserCandidates,
  resolvePreviewBrowser,
  verifyPreviewBrowserPreflight,
} from '../preview/preflight.ts';
import { ownedConnection, proxyHttp } from '../preview/proxy.ts';
import { attestProcessConnection } from '../processes/connection-owner.ts';
import { spawnOwnedProcess } from '../processes/owned-process.ts';
import { commandEnvironment, resolveShellCommand } from '../processes/shells.ts';
import { suggestedStart } from '../repo-config/auto-capture.ts';
import { matchesLogin } from './auth-state.ts';
import {
  canGuide,
  prepareProofFrame,
  runScreen,
  ScreenSession,
  sameScreenPath,
} from './browser-screen.ts';
import { suggestedEnvironment } from './capture-preparation.ts';
import type { DesktopProofCapture } from './desktop-channel.ts';
import { CaptureFailure, type CaptureInput, DesktopCleanupFailure } from './pair-capture.ts';
import type { ScreenGuide } from './screen-guide.ts';
import { bounded, ProofRequests, settleProofFrame } from './stability.ts';
import { staticTree } from './static-tree.ts';

type Send = CDPSession['send'];

async function waitForVisible(
  locator: Locator,
  timeout: number,
  send?: Send,
  signal?: AbortSignal,
) {
  if (!send) return locator.waitFor({ state: 'visible', timeout });
  const deadline = performance.now() + timeout;
  const visible = async () => {
    await prepareProofFrame(send);
    return locator.isVisible();
  };
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    if (await bounded(visible(), deadline - performance.now(), signal)) return;
    await delay(Math.min(50, deadline - performance.now()), undefined, { signal });
  }
  throw new Error('Capture not ready');
}

async function screenshot(
  page: Page,
  { component, readiness }: VisualScenarioConfig,
  send?: Send,
  signal?: AbortSignal,
) {
  const timeout = { timeout: readiness.timeoutMs };
  const options = { type: 'png', animations: 'disabled', ...timeout } as const;
  if (!component) {
    if (send) await prepareProofFrame(send);
    return page.screenshot(options);
  }

  const locator = page.locator('css=' + component.selector);
  await waitForVisible(locator, readiness.timeoutMs, send, signal);
  if (component.state === 'hover') await locator.hover(timeout);
  if (component.state === 'focus') await locator.focus(timeout);
  if (send) await prepareProofFrame(send);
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

export type SessionClock = { fixedTime: string; timezone: string; locale: string };
export type BrowserIdentity = {
  kind: 'chrome' | 'chromium' | 'edge' | 'playwright-chromium' | 'electron-chromium';
  version: string;
};
export type Stability = 'stable' | 'unstable';
const screenFailures = [
  'missing',
  'ambiguous',
  'unsafe',
  'action',
  'ready',
  'navigation',
  'unstable',
] as const;
export type ScreenObservation = {
  focusBox?: ChangedRegion;
  visibleElements?: { role: string; name: string }[];
  blockedWriteRequests?: number;
  readyOnlyAfter?: true;
  failure?: (typeof screenFailures)[number];
  guided?: ScreenProposal;
  lastStablePng?: string;
};
export function browserKind(path: string): BrowserIdentity['kind'] {
  if (/msedge|microsoft[ -]edge/i.test(path)) return 'edge';
  if (/chromium(?:_headless_shell)?-\d+[/\\]/i.test(path)) return 'playwright-chromium';
  return /chromium/i.test(path) ? 'chromium' : 'chrome';
}
export type AutomaticBrowser = {
  suggested?: boolean;
  screens?: ScreenProposal[];
  guide?: ScreenGuide;
  guidedReplay?: boolean;
  variantIndices?: number[];
  previous?: boolean;
  observations?: ScreenObservation[];
  longWait?: boolean;
  shortWait?: boolean;
  clock: SessionClock;
  stability: Stability[];
  launched: (identity: BrowserIdentity) => void;
};

function containsCredentials(value: unknown): boolean {
  if (typeof value === 'string') return redactCredentials(value) !== value;
  return (
    value !== null && typeof value === 'object' && Object.values(value).some(containsCredentials)
  );
}

function validScreens(screens: ScreenProposal[]) {
  return !!validatedReplayScreens({ screens });
}

function checkedGuide(guide: ScreenGuide, signal?: AbortSignal): ScreenGuide {
  return async (view) => {
    signal?.throwIfAborted();
    if (containsCredentials([view.text, view.elements, view.actions])) return { kind: 'stop' };
    const choice = await guide(view);
    return containsCredentials(choice) ? { kind: 'stop' } : choice;
  };
}

function mainNavigation(request: Request) {
  if (!request.isNavigationRequest()) return false;
  try {
    return !request.frame().parentFrame();
  } catch {
    return true;
  }
}

function trackRequests(page: Page, origin: string) {
  const requests = new ProofRequests<Request>();
  page.on('request', (request) => {
    if (request.url().startsWith(`${origin}/`))
      requests.start(request, request.resourceType(), request.headers().accept);
  });
  page.on('response', (response) => {
    if (response.headers()['content-type']?.includes('text/event-stream'))
      requests.finish(response.request());
  });
  page.on('requestfinished', (request) => requests.finish(request));
  page.on('requestfailed', (request) => requests.finish(request));
  return requests;
}

async function stabilized(
  page: Page,
  scenario: VisualScenarioConfig,
  automatic: AutomaticBrowser,
  requests: ProofRequests<Request>,
  send: Send,
  signal?: AbortSignal,
) {
  return settleProofFrame(
    async () => {
      const image = await screenshot(page, scenario, send, signal);
      const { width, height, data } = PNG.sync.read(image);
      return { image, width, height, pixels: data };
    },
    requests,
    {
      longWait: automatic.longWait,
      shortWait:
        automatic.shortWait || (!automatic.screens && automatic.stability.includes('unstable')),
    },
    signal,
  );
}

type DesktopBrowser = { desktop: DesktopProofCapture; identity: BrowserIdentity };
function cleanupConfirmed(error: unknown): error is { cleanupConfirmed: true } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'cleanupConfirmed' in error &&
    error.cleanupConfirmed === true
  );
}
export async function selectProofBrowser(desktop?: DesktopProofCapture, signal?: AbortSignal) {
  if (signal?.aborted) throw new CaptureFailure('not_run');
  if (desktop) {
    const result = await desktop.preflight(signal).catch((error: unknown) => {
      if (!cleanupConfirmed(error)) throw new CaptureFailure('cleanup_unconfirmed');
      throw new CaptureFailure(signal?.aborted ? 'not_run' : 'browser_unavailable');
    });
    if (result.available) {
      if (result.browserKind !== 'electron-chromium' || !result.browserVersion)
        throw new CaptureFailure('browser_unavailable');
      return {
        desktop,
        identity: { kind: result.browserKind, version: result.browserVersion },
      } satisfies DesktopBrowser;
    }
    if (result.reason === 'cleanup_unconfirmed') throw new CaptureFailure('cleanup_unconfirmed');
    if (result.available !== false) throw new CaptureFailure('browser_unavailable');
  }
  const executable = await resolvePreviewBrowser(browserCandidates());
  if (!executable) throw new CaptureFailure('browser_unavailable');
  return executable;
}
export async function checkExternalBrowser(
  directory: string,
  executable: NonNullable<Awaited<ReturnType<typeof resolvePreviewBrowser>>>,
) {
  const result = await verifyPreviewBrowserPreflight({
    directory,
    resolve: async () => executable,
  });
  if (!result.ok)
    throw new CaptureFailure(
      result.code === 'shutdown_check' ? 'cleanup_unconfirmed' : 'browser_unavailable',
    );
}

async function captureDesktop(
  backend: DesktopBrowser,
  scenario: VisualScenarioConfig,
  origin: string,
  proxyUrl: string,
  secret: string,
  blockedExternalRequests: number[],
  automatic?: AutomaticBrowser,
  signal?: AbortSignal,
) {
  const variants = scenario.viewports.flatMap((viewport) =>
    scenario.themes.map((theme) => ({ viewport, theme })),
  );
  const result = await backend.desktop
    .capture(
      {
        url: new URL(origin + scenario.route).href,
        proxyUrl,
        allowedOrigin: origin,
        variants,
        ready: scenario.readiness,
        ...(automatic?.screens
          ? {
              screens: automatic.screens,
              variantIndices: automatic.variantIndices,
              previous: automatic.previous,
              ...(automatic.guidedReplay && { guidedReplay: true }),
            }
          : {}),
        ...(scenario.component ? { component: scenario.component } : {}),
        ...(automatic ? { clock: automatic.clock, stabilize: true } : {}),
        ...(automatic?.longWait ? { longWait: true } : {}),
        ...(automatic?.shortWait ? { shortWait: true } : {}),
      },
      signal,
      secret,
      automatic?.guide,
    )
    .catch((error: unknown) => {
      if (!cleanupConfirmed(error)) throw new DesktopCleanupFailure();
      if (signal?.aborted) throw new CaptureFailure('not_run');
      if ('stage' in error && error.stage === 'readiness')
        throw new CaptureFailure('readiness_failed');
      throw new CaptureFailure('browser_unavailable');
    });
  if (result?.cleanupConfirmed !== true) throw new DesktopCleanupFailure();
  if (signal?.aborted) throw new CaptureFailure('not_run');
  if (
    result.browserKind !== backend.identity.kind ||
    result.browserVersion !== backend.identity.version
  )
    throw new CaptureFailure('browser_unavailable');
  if (
    !Array.isArray(result.images) ||
    result.images.length !==
      (automatic?.variantIndices?.length ?? variants.length * (automatic?.screens?.length ?? 1))
  )
    throw new CaptureFailure('fixture_mismatch');
  automatic?.launched(backend.identity);
  return result.images.map((image, i) => {
    if (image.stability !== 'stable' && image.stability !== 'unstable')
      throw new CaptureFailure('fixture_mismatch');
    const blocked = image.blockedExternalRequests ?? 0;
    if (!Number.isSafeInteger(blocked) || blocked < 0) throw new CaptureFailure('fixture_mismatch');
    if (automatic?.screens) {
      const observation = image.observation;
      const writes = observation?.blockedWriteRequests ?? 0;
      const index = automatic.variantIndices?.[i] ?? i;
      const screen = automatic.screens[Math.floor(index / variants.length)];
      const box = observation?.focusBox;
      const viewport = variants[index % variants.length]?.viewport;
      if (
        !observation ||
        typeof observation !== 'object' ||
        Array.isArray(observation) ||
        (box !== undefined &&
          (!viewport ||
            !VisualCapturePair.shape.focusRegion.safeParse(box).success ||
            box.x + box.width > viewport.width ||
            box.y + box.height > viewport.height)) ||
        (observation.visibleElements !== undefined &&
          (!observation.failure ||
            !Array.isArray(observation.visibleElements) ||
            observation.visibleElements.length > 24)) ||
        !Number.isSafeInteger(writes) ||
        writes < 0 ||
        (observation.lastStablePng !== undefined &&
          (!observation.failure ||
            automatic.previous ||
            typeof observation.lastStablePng !== 'string')) ||
        (observation.guided !== undefined &&
          (!automatic.guide ||
            observation.failure ||
            writes ||
            image.stability !== 'stable' ||
            !validScreens([observation.guided]) ||
            observation.guided.route !== screen?.route ||
            JSON.stringify(observation.guided.files) !== JSON.stringify(screen.files))) ||
        (automatic.guide && !observation.failure && !observation.guided) ||
        (automatic.guidedReplay && writes && !observation.failure) ||
        (observation.readyOnlyAfter !== undefined &&
          (observation.readyOnlyAfter !== true ||
            !automatic.previous ||
            !screen?.ready ||
            observation.failure ||
            image.stability !== 'stable')) ||
        (observation.failure !== undefined && !screenFailures.includes(observation.failure))
      )
        throw new CaptureFailure('fixture_mismatch');
      automatic.observations?.push(observation);
    }
    blockedExternalRequests.push(blocked);
    automatic?.stability.push(image.stability);
    return Buffer.from(image.pngBase64, 'base64');
  });
}

export function browserCapture(
  service: NonNullable<ProjectToolConfig['previewServices']>[number],
  backend: string | DesktopBrowser,
  timers: Scheduler,
  authorizeLaunch: () => void,
  signal?: AbortSignal,
  started?: () => void,
  authorizeSignIn?: () => void,
  options?: AutomaticBrowser,
): CaptureInput['capture'] {
  const automatic = options?.guide
    ? { ...options, guide: checkedGuide(options.guide, signal) }
    : options;
  const guarded = !!(automatic?.guide || automatic?.guidedReplay);
  return async ({
    directory,
    home,
    port,
    scenario,
    authState,
    tree,
    side,
    staticTree: isStatic,
    blockedExternalRequests,
  }) => {
    if ((automatic || typeof backend !== 'string') && authState)
      throw new CaptureFailure('auth_unavailable');
    if (
      (automatic?.screens && (scenario.component || !validScreens(automatic.screens))) ||
      (automatic?.guidedReplay && (!automatic.screens || automatic.guide)) ||
      (automatic?.guide &&
        (side !== 'head' ||
          !canGuide(
            automatic.screens,
            automatic.variantIndices,
            scenario.viewports.length * scenario.themes.length,
            automatic.previous,
          )))
    )
      throw new CaptureFailure('fixture_mismatch');
    const env = commandEnvironment(home);
    let child: ReturnType<typeof spawnOwnedProcess> | undefined;
    let failed = false;
    let startupTail = '';
    let truncated = false;
    let readStatic: Awaited<ReturnType<typeof staticTree>> | undefined;
    if (isStatic) {
      if (
        authState ||
        scenario.preparation ||
        service.command !== 'static-tree' ||
        (service.cwd ?? '.') !== '.'
      )
        throw new CaptureFailure('fixture_mismatch');
      authorizeLaunch();
      readStatic = await staticTree(directory, tree, signal);
    } else {
      const cwd = await realpath(resolve(directory, service.cwd ?? '.'));
      if (cwd !== directory && !cwd.startsWith(directory + sep))
        throw new CaptureFailure('fixture_mismatch');
      const shell = automatic?.suggested
        ? suggestedStart(service.command, port)
        : await resolveShellCommand(service.command, service.shellId);
      const serviceEnv: NodeJS.ProcessEnv = {
        ...(automatic?.suggested ? suggestedEnvironment(home) : env),
        HOST: '127.0.0.1',
        PORT: String(port),
      };
      if (scenario.preparation)
        serviceEnv.PATH = [
          dirname(process.execPath),
          join(cwd, 'node_modules', '.bin'),
          join(directory, 'node_modules', '.bin'),
          serviceEnv.PATH,
        ]
          .filter(Boolean)
          .join(delimiter);
      if (signal?.aborted) throw new CaptureFailure('not_run');
      authorizeLaunch();
      if (signal?.aborted) throw new CaptureFailure('not_run');
      child = spawnOwnedProcess(shell.executable, shell.args, {
        cwd,
        env: serviceEnv,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const tail = (data: Buffer) => {
        const combined = startupTail + data.subarray(-4096).toString();
        truncated ||= data.length > 4096 || combined.length > 4096;
        startupTail = combined.slice(-4096);
      };
      child.stdout?.on('data', tail);
      child.stderr?.on('data', tail);
      child.once('error', () => {
        failed = true;
      });
    }
    const origin = authState?.origin ?? PROOF_ORIGIN;
    const secret = randomUUID();
    const attest = (_: string, listener: number, peer: number) =>
      child ? attestProcessConnection(child, listener, peer) : Promise.resolve(false);
    let revoked = false;
    let activeScreen: ScreenSession | undefined;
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
        const screen = activeScreen;
        const method = request.method ?? '';
        if (screen?.blockWrite(method)) throw new Error();
        if (readStatic) {
          beforeWrite();
          const raw = request.url ?? '';
          if (
            !raw.startsWith(origin + '/') ||
            (request.method !== 'GET' && request.method !== 'HEAD')
          )
            throw new Error();
          void readStatic(raw.slice(origin.length)).then((file) => {
            if (!file || signal?.aborted) return response.writeHead(404).end();
            response
              .writeHead(200, {
                'content-type': file.type,
                'content-length': file.bytes.length,
                'x-content-type-options': 'nosniff',
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
              })
              .end(request.method === 'HEAD' ? undefined : file.bytes);
          });
          return;
        }
        request.url = url.pathname + url.search;
        void proxyHttp({
          operationId: secret,
          port,
          origin,
          request,
          response,
          attest,
          beforeWrite: () => {
            beforeWrite();
            if (screen?.blockWrite(method)) throw new Error();
          },
        }).catch(() => response.writeHead(502).end());
      } catch {
        response.writeHead(403).end();
      }
    });
    let browser: BrowserServer | undefined;
    const stop = () => {
      if (child) killProcessGroup(child);
      void browser?.kill().catch(() => undefined);
    };
    signal?.addEventListener('abort', stop, { once: true });
    const cleanup = async () => {
      signal?.removeEventListener('abort', stop);
      if (child) killProcessGroup(child);
      const closed =
        (await browser?.close().then(
          () => true,
          () => false,
        )) ?? true;
      proxy.closeAllConnections();
      if (proxy.listening) await new Promise<void>((ok) => proxy.close(() => ok()));
      if (!(await (child?.pid ? processGroupGone(child.pid, timers) : true)) || !closed)
        throw new CaptureFailure('cleanup_unconfirmed');
    };
    try {
      if (child?.pid) started?.();
      const deadline = Date.now() + (service.timeoutMs ?? scenario.readiness.timeoutMs);
      while (child) {
        if (signal?.aborted) throw new CaptureFailure('not_run');
        if (
          failed ||
          child.exitCode !== null ||
          child.signalCode !== null ||
          Date.now() >= deadline
        )
          throw new CaptureFailure(
            'build_failed',
            'start',
            redactPortableText(
              stripVTControlCharacters(
                truncated ? startupTail.replace(/^[^\n]*(?:\n|$)/, '') : startupTail,
              ),
            )
              .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
              .trim()
              .slice(-500) || undefined,
          );
        const socket = await ownedConnection(secret, port, attest).catch(() => null);
        if (socket) {
          socket.destroy();
          break;
        }
        await delay(50);
      }
      if (signal?.aborted) throw new CaptureFailure('not_run');
      await new Promise<void>((ok, bad) => {
        proxy.once('error', bad);
        proxy.listen(0, '127.0.0.1', ok);
      });
      const address = proxy.address();
      if (!address || typeof address === 'string') throw new CaptureFailure('build_failed');
      if (automatic) authorizeLaunch();
      const proxyUrl = `http://127.0.0.1:${address.port}`;
      if (typeof backend !== 'string') {
        if (guarded) activeScreen = new ScreenSession(true);
        const images = await captureDesktop(
          backend,
          scenario,
          origin,
          proxyUrl,
          secret,
          blockedExternalRequests,
          automatic,
          signal,
        );
        if (activeScreen?.failure) throw new CaptureFailure('readiness_failed');
        return images;
      }
      const { chromium } = await import('playwright').catch(() => {
        throw new CaptureFailure('browser_unavailable');
      });
      if (signal?.aborted) throw new CaptureFailure('not_run');
      try {
        browser = await chromium.launchServer({
          executablePath: backend,
          chromiumSandbox: true,
          headless: true,
          env: env as Record<string, string>,
          proxy: { server: proxyUrl, bypass: '<-loopback>' },
          args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
        });
      } catch {
        throw new CaptureFailure('browser_unavailable');
      }
      const client = await chromium.connect(browser.wsEndpoint()).catch(() => {
        throw new CaptureFailure('browser_unavailable');
      });
      automatic?.launched({ kind: browserKind(backend), version: client.version() });
      const screenshots: Buffer[] = [];
      const variants = (automatic?.screens ?? [undefined]).flatMap((screen) =>
        scenario.viewports.flatMap((viewport) =>
          scenario.themes.map((theme) => ({ screen, viewport, theme })),
        ),
      );
      for (const [index, { screen, viewport, theme }] of variants.entries()) {
        if (automatic?.variantIndices && !automatic.variantIndices.includes(index)) continue;
        if (signal?.aborted) throw new CaptureFailure('not_run');
        beforeWrite();
        const context = await client.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: theme,
          deviceScaleFactor: 1,
          ...(automatic
            ? { locale: automatic.clock.locale, timezoneId: automatic.clock.timezone }
            : {}),
          ...(authState ? { storageState: structuredClone(authState.storageState) } : {}),
          serviceWorkers: 'block',
          acceptDownloads: false,
          extraHTTPHeaders: { 'x-corral-preview': secret },
        });
        const session = screen && new ScreenSession(guarded);
        activeScreen = session;
        let blocked = 0;
        let failure: ScreenObservation['failure'] = 'navigation';
        try {
          await context.route('**/*', async (route) => {
            const pending = route.request();
            const url = pending.url();
            const write = session?.blockWrite(pending.method());
            try {
              assertOwnedBrowserOrigin(url, { origin });
            } catch {
              const request = URL.parse(url);
              if (
                request &&
                ['http:', 'https:'].includes(request.protocol) &&
                request.origin !== origin
              )
                blocked++;
              if (session && mainNavigation(pending)) session.navigationFailed = true;
              await route.abort('blockedbyclient').catch(() => {});
              return;
            }
            if (write) return route.abort('blockedbyclient').catch(() => {});
            await route.continue().catch(() => {});
          });
          await context.routeWebSocket('**/*', (socket) => socket.close());
          let refused = false;
          if (authState)
            context.on('response', (response) => {
              const code = response.status();
              if (code === 401 || code === 403 || (code >= 300 && code < 400 && code !== 304))
                refused = true;
            });
          if (automatic) await context.clock.setFixedTime(new Date(automatic.clock.fixedTime));
          const page = await context.newPage();
          const requests = automatic && trackRequests(page, origin);
          page.on('popup', (popup) => void popup.close().catch(() => {}));
          page.on('download', (download) => void download.cancel().catch(() => {}));
          if (session) {
            page.on('response', (response) => {
              if (response.status() >= 400 && mainNavigation(response.request()))
                session.navigationFailed = true;
            });
            page.on('framenavigated', (frame) => {
              if (frame === page.mainFrame() && URL.parse(frame.url())?.origin !== origin)
                session.navigationFailed = true;
            });
            page.on('requestfailed', (request) => {
              if (mainNavigation(request)) session.navigationFailed = true;
            });
          }
          const target = new URL(origin + (screen?.route ?? scenario.route)).href;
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
            waitUntil: automatic?.longWait ? 'load' : 'domcontentloaded',
          });
          if (!response?.ok() || new URL(page.url()).origin !== origin) throw new Error();
          if (screen && !sameScreenPath(page.url(), target)) throw new Error();
          failure = 'ready';
          const ready = scenario.readiness;
          const locator =
            ready.kind === 'text'
              ? page.getByText(ready.value, { exact: true })
              : page.locator(ready.value);
          const cdp = automatic && (await context.newCDPSession(page));
          const send = cdp?.send.bind(cdp);
          const matches =
            automatic && ready.kind === 'text' ? locator.filter({ visible: true }) : locator;
          await waitForVisible(matches.first(), ready.timeoutMs, send, signal);
          await authenticated();
          if (automatic && requests && send) {
            const settle = (longWait?: boolean) =>
              stabilized(
                page,
                scenario,
                longWait ? { ...automatic, longWait, shortWait: false } : automatic,
                requests,
                send,
                signal,
              );
            if (screen && session) {
              const { frame, observation } = await runScreen(session, screen, send, settle, {
                timeoutMs: ready.timeoutMs,
                previous: automatic.previous,
                guide: automatic.guide,
                signal,
              });
              automatic.observations?.push(observation);
              automatic.stability.push(frame?.stability ?? 'unstable');
              screenshots.push(frame?.image ?? Buffer.alloc(0));
            } else {
              const frame = await settle();
              automatic.stability.push(frame.stability);
              screenshots.push(frame.image);
            }
          } else screenshots.push(await screenshot(page, scenario));
          await authenticated();
          blockedExternalRequests.push(blocked);
        } catch (error) {
          if (revoked) throw new CaptureFailure('auth_unavailable');
          if (error instanceof CaptureFailure) throw error;
          if (session && automatic && !signal?.aborted) {
            blockedExternalRequests.push(blocked);
            automatic.observations?.push(session.observation(failure));
            automatic.stability.push('unstable');
            screenshots.push(Buffer.alloc(0));
            continue;
          }
          throw new CaptureFailure(
            signal?.aborted ? 'not_run' : authState ? 'auth_failed' : 'readiness_failed',
          );
        } finally {
          await context.close();
        }
      }
      return screenshots;
    } catch (error) {
      if (signal?.aborted && typeof backend === 'string') throw new CaptureFailure('not_run');
      throw error;
    } finally {
      await cleanup();
    }
  };
}
