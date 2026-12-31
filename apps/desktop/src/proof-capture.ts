import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DesktopProofCapture } from '@corral/server';
import type { BrowserWindow, Session, WebContents } from 'electron';
import {
  canGuide,
  finishProofAnimations,
  runScreen,
  ScreenSession,
  sameScreenPath,
} from '../../server/src/proof-brief/browser-screen.ts';
import type { GuideDecision, ScreenGuide } from '../../server/src/proof-brief/screen-guide.ts';
import {
  bounded,
  ProofRequests,
  settleProofFrame,
} from '../../server/src/proof-brief/stability.ts';

type Capture = Parameters<DesktopProofCapture['capture']>[0];
type Result = Awaited<ReturnType<DesktopProofCapture['capture']>>;
type Preflight = Awaited<ReturnType<DesktopProofCapture['preflight']>>;
type Variant = Capture['variants'][number];
type Screen = NonNullable<Capture['screens']>[number];
type Image = Result['images'][number] & { blockedExternalRequests: number };
type Frame = Omit<Image, 'blockedExternalRequests'>;
type Request =
  | { type: 'proof-capture-preflight'; requestId: string }
  | { type: 'proof-capture-run'; requestId: string; capture: Capture; guided?: boolean }
  | { type: 'proof-capture-choice'; requestId: string; stepId: number; decision: GuideDecision }
  | { type: 'proof-capture-abort'; requestId: string };

export function proofRequestPolicy(origin: string, raw: string, resourceType: string) {
  const restricted = resourceType === 'webSocket' || resourceType === 'serviceWorker';
  if (raw === 'about:blank') return restricted ? 'block' : 'allow';
  const url = URL.parse(raw);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return 'block';
  if (url.origin !== origin) return 'block-external';
  return restricted || url.username || url.password ? 'block' : 'allow';
}

export function proofRequestAllowed(origin: string, raw: string, resourceType: string) {
  return proofRequestPolicy(origin, raw, resourceType) === 'allow';
}

export function proofCaptureTargetAllowed(
  target: Pick<Capture, 'url' | 'allowedOrigin' | 'proxyUrl'>,
) {
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(target.proxyUrl)?.[1];
  return (
    !!port &&
    Number(port) <= 65535 &&
    target.url !== 'about:blank' &&
    proofRequestAllowed(target.allowedOrigin, target.url, 'mainFrame')
  );
}

export function proofHeadersAllowed(headers: Record<string, string>) {
  return Object.entries(headers).every(([key, value]) => {
    switch (key.toLowerCase()) {
      case 'service-worker':
        return false;
      case 'sec-fetch-dest':
        return value.trim().toLowerCase() !== 'serviceworker';
      case 'upgrade':
        return !value
          .toLowerCase()
          .split(',')
          .some((token) => token.trim() === 'websocket');
      default:
        return true;
    }
  });
}

function restrictSession(
  ephemeral: Session,
  origin: string,
  requestId: string,
  requests?: ProofRequests<number>,
  screen?: ScreenSession,
) {
  const counts = { blockedExternalRequests: 0 };
  ephemeral.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ephemeral.setPermissionCheckHandler(() => false);
  ephemeral.on('will-download', (event) => event.preventDefault());
  ephemeral.webRequest.onBeforeRequest(({ url, resourceType, method }, callback) => {
    const policy = proofRequestPolicy(origin, url, resourceType);
    if (policy === 'block-external') counts.blockedExternalRequests++;
    if (screen && policy !== 'allow' && resourceType === 'mainFrame')
      screen.navigationFailed = true;
    callback({ cancel: !!screen?.blockWrite(method) || policy !== 'allow' });
  });
  if (requests) {
    const finish = ({ id }: { id: number }) => requests.finish(id);
    ephemeral.webRequest.onCompleted(finish);
    ephemeral.webRequest.onErrorOccurred(finish);
    ephemeral.webRequest.onBeforeRedirect(finish);
    ephemeral.webRequest.onResponseStarted(({ id, responseHeaders }) => {
      if (
        Object.entries(responseHeaders ?? {}).some(
          ([name, values]) =>
            name.toLowerCase() === 'content-type' &&
            values.some((value) => value.includes('text/event-stream')),
        )
      )
        requests.finish(id);
    });
  }
  ephemeral.webRequest.onBeforeSendHeaders(
    ({ id, url, resourceType, requestHeaders, method }, callback) => {
      if (
        screen?.blockWrite(method) ||
        !proofRequestAllowed(origin, url, resourceType) ||
        !proofHeadersAllowed(requestHeaders)
      )
        return callback({ cancel: true });
      if (url !== 'about:blank') {
        for (const name of Object.keys(requestHeaders))
          if (name.toLowerCase() === 'x-corral-preview') delete requestHeaders[name];
        requestHeaders['x-corral-preview'] = requestId;
        requests?.start(id, resourceType, requestHeaders.Accept ?? requestHeaders.accept);
      }
      callback({ requestHeaders });
    },
  );
  return counts;
}

class ReadinessFailure extends Error {}
class CleanupFailure extends Error {}

async function teardown(ephemeral: Session, window?: BrowserWindow) {
  const steps = [
    () => {
      if (!window || window.isDestroyed()) return;
      const cdp = window.webContents.debugger;
      if (cdp.isAttached()) cdp.detach();
      if (cdp.isAttached()) throw new CleanupFailure();
    },
    () => {
      if (!window || window.isDestroyed()) return;
      window.destroy();
      if (!window.isDestroyed()) throw new CleanupFailure();
    },
    () => ephemeral.closeAllConnections(),
    () => ephemeral.clearStorageData(),
    () => ephemeral.clearCache(),
  ];
  const results = await Promise.allSettled(
    steps.map((step) => bounded(Promise.resolve().then(step), 4000)),
  );
  if (results.some((result) => result.status === 'rejected')) {
    cleanupUnconfirmed = true;
    throw new CleanupFailure();
  }
}

async function openCapture(
  requestId: string,
  signal: AbortSignal,
  run?: { capture: Capture; variant: Variant; screen?: Screen; guide?: ScreenGuide },
) {
  const { session: electronSession, BrowserWindow } = await import('electron');
  signal.throwIfAborted();
  const ephemeral = electronSession.fromPartition(`proof-capture-${randomUUID()}`);
  if (ephemeral.isPersistent() !== false || ephemeral.getStoragePath() !== null)
    throw new Error('Persistent capture session');
  let window: BrowserWindow | undefined;
  try {
    const origin = run?.capture.allowedOrigin ?? '';
    const requests = run?.capture.stabilize ? new ProofRequests<number>() : undefined;
    const session = run?.screen && new ScreenSession(!!run.guide || run.capture.guidedReplay);
    const counts = restrictSession(ephemeral, origin, requestId, requests, session);
    if (run)
      await bounded(
        ephemeral.setProxy({ proxyRules: run.capture.proxyUrl, proxyBypassRules: '<-loopback>' }),
        5000,
        signal,
      );
    signal.throwIfAborted();
    const { width, height } = run?.variant.viewport ?? { width: 320, height: 240 };
    window = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        session: ephemeral,
        disableDialogs: true,
      },
    });
    const wc = window.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(({ url }) => {
      if (session && !proofRequestAllowed(origin, url, 'mainFrame'))
        session.navigationFailed = true;
      return { action: 'deny' };
    });
    const preventExternal = (
      event: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>,
    ) => {
      if (proofRequestAllowed(origin, event.url, 'subFrame')) return;
      if (session && event.isMainFrame) session.navigationFailed = true;
      event.preventDefault();
    };
    wc.on('will-frame-navigate', preventExternal);
    wc.on('will-redirect', preventExternal);
    if (session) {
      wc.on('did-navigate', (_event, url, status) => {
        if (
          url !== 'about:blank' &&
          (status >= 400 || !proofRequestAllowed(origin, url, 'mainFrame'))
        )
          session.navigationFailed = true;
      });
      wc.on('did-fail-load', (_event, _code, _message, _url, mainFrame) => {
        if (mainFrame) session.navigationFailed = true;
      });
    }
    await bounded(wc.loadURL('about:blank'), 5000, signal);
    if (session?.guarded)
      wc.on('did-start-navigation', (event) => {
        if (event.isMainFrame && URL.parse(event.url)?.origin !== origin)
          session.navigationFailed = true;
      });
    wc.debugger.attach('1.3');
    await bounded(wc.debugger.sendCommand('Page.enable'), 5000, signal);
    if (!run) return;
    await bounded(configure(wc, run.variant, run.capture.clock), 5000, signal);
    try {
      await bounded(preparePage(wc, run.capture, signal), run.capture.ready.timeoutMs, signal);
      const settle = (longWait?: boolean) =>
        snapshot(
          wc,
          longWait ? { ...run.capture, longWait, shortWait: false } : run.capture,
          signal,
          requests,
        );
      if (session && run.screen) {
        if (!sameScreenPath(wc.getURL(), run.capture.url))
          return { ...emptyFrame, observation: session.observation('navigation'), ...counts };
        const { frame, observation } = await runScreen(
          session,
          run.screen,
          (method, params) => wc.debugger.sendCommand(method, params),
          settle,
          {
            timeoutMs: run.capture.ready.timeoutMs,
            previous: run.capture.previous,
            guide: run.guide,
            signal,
          },
        );
        return { ...(frame ?? emptyFrame), observation, ...counts };
      }
      const frame = await settle();
      return { ...frame, ...counts };
    } catch {
      if (session && !signal.aborted)
        return { ...emptyFrame, observation: session.observation('ready'), ...counts };
      throw new ReadinessFailure();
    }
  } finally {
    await teardown(ephemeral, window);
  }
}

const emptyFrame: Frame = { pngBase64: '', width: 0, height: 0, stability: 'unstable' };

function installPageDefaults(time: number | null) {
  if (navigator.serviceWorker)
    Object.defineProperty(navigator.serviceWorker, 'register', {
      value: () => Promise.reject(new DOMException('Service workers disabled', 'SecurityError')),
    });
  if (time === null) return;
  globalThis.Date = new Proxy(Date, {
    apply: (ctor) => new ctor(time).toString(),
    construct: (ctor, args, target) => Reflect.construct(ctor, args.length ? args : [time], target),
  });
  Date.now = () => time;
}

async function configure(wc: WebContents, { viewport, theme }: Variant, clock: Capture['clock']) {
  const cdp = wc.debugger;
  const { width, height } = viewport;
  await cdp.sendCommand('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
  await cdp.sendCommand('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: theme },
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ],
  });
  await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (clock) {
    await cdp.sendCommand('Emulation.setTimezoneOverride', { timezoneId: clock.timezone });
    await cdp.sendCommand('Emulation.setLocaleOverride', { locale: clock.locale });
  }
  await cdp.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installPageDefaults})(${clock ? Date.parse(clock.fixedTime) : null})`,
  });
}

async function evaluate<T, R>(wc: WebContents, fn: (arg: T) => R, arg: T): Promise<Awaited<R>> {
  return wc.executeJavaScriptInIsolatedWorld(1001, [{ code: `(${fn})(${JSON.stringify(arg)})` }]);
}

function pageReady(ready: Capture['ready']) {
  const nodes = document.querySelectorAll(ready.kind === 'selector' ? ready.value : 'body, body *');
  const normalize = (text: string) =>
    text
      .replace(/[\u200b\u00ad]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const expected = ready.kind === 'text' ? normalize(ready.value) : undefined;
  return Array.from(nodes).some((node) => {
    // biome-ignore lint/performance/useDomNodeTextContent: Hidden descendants must not satisfy visible text readiness.
    if (expected !== undefined && normalize((node as HTMLElement).innerText ?? '') !== expected)
      return false;
    const { width, height } = node.getBoundingClientRect();
    return width > 0 && height > 0 && node.checkVisibility({ visibilityProperty: true });
  });
}

type Component = NonNullable<Capture['component']>;
function componentBox({ selector, state, prepare }: Component & { prepare: boolean }) {
  const matches = document.querySelectorAll<HTMLElement>(selector);
  const node = matches[0];
  if (!node || matches.length !== 1 || !node.checkVisibility({ visibilityProperty: true }))
    return null;
  if (prepare) {
    node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    if (state === 'focus') node.focus({ preventScroll: true });
  } else if (state !== 'default' && !node.matches(`:${state}`)) return null;
  const { x, y, width, height } = node.getBoundingClientRect();
  if (width <= 0 || height <= 0 || width > 3840 || height > 2160) return null;
  return {
    mouse: { x: x + width / 2, y: y + height / 2 },
    clip: { x: x + scrollX, y: y + scrollY, width, height, scale: 1 },
  };
}

async function preparePage(wc: WebContents, capture: Capture, signal: AbortSignal) {
  let status = 0;
  wc.once('did-navigate', (_event, _url, code) => {
    status = code;
  });
  await wc.loadURL(capture.url);
  if (status < 200 || status >= 300 || new URL(wc.getURL()).origin !== capture.allowedOrigin)
    throw new ReadinessFailure();
  await wc.insertCSS(
    capture.stabilize
      ? '*, *::before, *::after { caret-color: transparent !important; }'
      : '*, *::before, *::after { animation-play-state: paused !important; transition: none !important; caret-color: transparent !important; }',
    { cssOrigin: 'user' },
  );
  for (;;) {
    await evaluate(wc, finishProofAnimations, null);
    if (await evaluate(wc, pageReady, capture.ready)) break;
    await delay(50, undefined, { signal });
  }
  await evaluate(
    wc,
    async () => {
      await document.fonts.ready;
    },
    null,
  );
  const { component } = capture;
  if (component) {
    for (;;) {
      if (capture.stabilize) await evaluate(wc, finishProofAnimations, null);
      const box = await evaluate(wc, componentBox, { ...component, prepare: true });
      if (box) {
        if (component.state === 'hover')
          await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            ...box.mouse,
          });
        if (capture.stabilize) await evaluate(wc, finishProofAnimations, null);
        if (await evaluate(wc, componentBox, { ...component, prepare: false })) break;
      }
      await delay(50, undefined, { signal });
    }
  }
}

async function screenshot(wc: WebContents, component?: Component) {
  const box = component && (await evaluate(wc, componentBox, { ...component, prepare: false }));
  if (component && !box) throw new ReadinessFailure();
  const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    ...(box ? { clip: box.clip, captureBeyondViewport: true } : {}),
  });
  if (component && !(await evaluate(wc, componentBox, { ...component, prepare: false })))
    throw new ReadinessFailure();
  return data as string;
}

async function snapshot(
  wc: WebContents,
  capture: Capture,
  signal: AbortSignal,
  requests?: ProofRequests<number>,
): Promise<Frame> {
  const { nativeImage } = await import('electron');
  const read = async () => {
    if (requests) await evaluate(wc, finishProofAnimations, null);
    const pngBase64 = await screenshot(wc, capture.component);
    const frame = nativeImage.createFromBuffer(Buffer.from(pngBase64, 'base64'));
    if (frame.isEmpty()) throw new ReadinessFailure();
    const { width, height } = frame.getSize(1);
    return { image: { pngBase64, width, height }, frame };
  };
  signal.throwIfAborted();
  if (!requests) {
    const { image } = await bounded(read(), capture.ready.timeoutMs, signal);
    return { ...image, stability: 'stable' };
  }
  const { image, stability } = await settleProofFrame(
    async () => {
      const { image, frame } = await read();
      return {
        image,
        width: image.width,
        height: image.height,
        pixels: frame.toBitmap({ scaleFactor: 1 }),
      };
    },
    requests,
    capture,
    signal,
  );
  return { ...image, stability };
}

let available: Preflight | undefined;
let cleanupUnconfirmed = false;
const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
const choices = new Map<string, { stepId: number; resolve: (decision: GuideDecision) => void }>();

function requestGuide(requestId: string, send: (message: object) => void): ScreenGuide {
  let stepId = 0;
  return (view) =>
    new Promise((resolve) => {
      stepId++;
      choices.set(requestId, { stepId, resolve });
      send({ type: 'proof-capture-view', requestId, stepId, view });
    });
}

async function execute(
  request: Extract<Request, { type: 'proof-capture-preflight' | 'proof-capture-run' }>,
  signal: AbortSignal,
  platform: NodeJS.Platform,
  send: (message: object) => void,
): Promise<Preflight | Result> {
  const { requestId } = request;
  const identity = {
    browserKind: 'electron-chromium' as const,
    browserVersion: `chrome-${process.versions.chrome}/electron-${process.versions.electron}`,
  };
  if (request.type === 'proof-capture-preflight') {
    if (platform !== 'linux') return { available: false, reason: 'unsupported_platform', platform };
    if (available) return available;
    try {
      await openCapture(requestId, signal);
      signal.throwIfAborted();
      if (!process.versions.chrome || !process.versions.electron) throw new Error();
      available = { available: true, platform, ...identity };
      return available;
    } catch (error) {
      if (signal.aborted) throw error;
      return {
        available: false,
        reason: error instanceof CleanupFailure ? 'cleanup_unconfirmed' : 'browser_unavailable',
        platform,
      };
    }
  }
  const { capture } = request;
  if (
    platform !== 'linux' ||
    !proofCaptureTargetAllowed(capture) ||
    !capture.variants.length ||
    capture.variants.length > 8 ||
    (capture.guidedReplay && (!capture.screens || request.guided)) ||
    (request.guided &&
      !canGuide(
        capture.screens,
        capture.variantIndices,
        capture.variants.length,
        capture.previous,
      )) ||
    (capture.screens &&
      (capture.allowedOrigin !== 'http://proof.localhost' ||
        !capture.stabilize ||
        capture.component ||
        !capture.screens.length ||
        capture.screens.length > 3 ||
        capture.screens.some(
          (screen) => !screen.route.startsWith('/') || (screen.actions?.length ?? 0) > 8,
        )))
  )
    throw new Error('Invalid capture');
  const images: Image[] = [];
  const variants = (capture.screens ?? [undefined]).flatMap((screen) =>
    capture.variants.map((variant) => ({ screen, variant })),
  );
  for (const [index, { screen, variant }] of variants.entries()) {
    if (capture.variantIndices && !capture.variantIndices.includes(index)) continue;
    const { width, height } = variant.viewport;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      width > 3840 ||
      height < 1 ||
      height > 2160
    )
      throw new Error('Invalid viewport');
    const options = screen
      ? { ...capture, url: capture.allowedOrigin + screen.route }
      : images.some((frame) => frame.stability === 'unstable')
        ? { ...capture, shortWait: true }
        : capture;
    const image = await openCapture(requestId, signal, {
      capture: options,
      variant,
      screen,
      guide: request.guided ? requestGuide(requestId, send) : undefined,
    });
    signal.throwIfAborted();
    if (!image) throw new ReadinessFailure();
    images.push(image);
  }
  return { ...identity, images, cleanupConfirmed: true };
}

export function forwardProofCapture(
  raw: unknown,
  send: (message: object) => void,
  platform = process.platform,
) {
  if (!raw || typeof raw !== 'object') return false;
  const request = raw as Request;
  const { requestId, type } = request;
  if (typeof requestId !== 'string' || !requestId) return false;
  if (type === 'proof-capture-abort') {
    active.get(requestId)?.controller.abort();
    return true;
  }
  if (type === 'proof-capture-choice') {
    const choice = choices.get(requestId);
    if (
      choice &&
      choice.stepId === request.stepId &&
      active.get(requestId)?.controller.signal.aborted === false
    ) {
      choices.delete(requestId);
      choice.resolve(request.decision);
    }
    return true;
  }
  if (type !== 'proof-capture-preflight' && type !== 'proof-capture-run') return false;
  if (active.has(requestId)) return true;
  const controller = new AbortController();
  const { signal } = controller;
  const reply = { type: 'proof-capture-reply', requestId };
  const done = execute(request, signal, platform, send)
    .then(
      (result) => send({ ...reply, ok: true, result }),
      (cause) => {
        const cleanupConfirmed = !(cause instanceof CleanupFailure);
        const error = !cleanupConfirmed
          ? {
              stage: 'cleanup',
              code: 'cleanup_unconfirmed',
              message: 'Capture cleanup unconfirmed',
            }
          : signal.aborted
            ? { stage: 'other', code: 'aborted', message: 'Capture aborted' }
            : cause instanceof ReadinessFailure
              ? { stage: 'readiness', code: 'readiness_failed', message: 'Capture not ready' }
              : { stage: 'browser', code: 'browser_unavailable', message: 'Capture unavailable' };
        send({ ...reply, ok: false, error: { ...error, cleanupConfirmed } });
      },
    )
    .finally(() => {
      active.delete(requestId);
      choices.delete(requestId);
    });
  active.set(requestId, { controller, done });
  return true;
}

export async function closeProofCaptures() {
  const pending = [...active.values()];
  for (const job of pending) job.controller.abort();
  try {
    await bounded(Promise.all(pending.map((job) => job.done)), 5000);
  } catch {
    cleanupUnconfirmed = true;
  }
  return { cleanupConfirmed: !cleanupUnconfirmed };
}
