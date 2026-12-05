import { once } from 'node:events';
import { readlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { app, BrowserWindow, session } from 'electron';
import type { CanvasDocument } from './canvas-process.ts';
import { canvasRequestAllowed } from './security.ts';

export async function startCanvasViewer() {
  if (
    !process.env.CORRAL_PARENT_NET ||
    process.env.CORRAL_PARENT_NET === readlinkSync('/proc/self/ns/net') ||
    Object.values(networkInterfaces())
      .flat()
      .some((net) => net && !net.internal)
  )
    throw new Error('Canvas network namespace unavailable');
  let raw = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('Oversized canvas');
  }
  const input: CanvasDocument = JSON.parse(raw);
  const doc = new URL(input.url);
  if (
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(input.studio) ||
    doc.hostname !== '127.0.0.3' ||
    doc.protocol !== 'http:' ||
    !/^\/document\/[a-f0-9-]{36}$/.test(doc.pathname) ||
    doc.href !== doc.origin + doc.pathname
  )
    throw new Error('Invalid canvas destination');
  const shell = `${input.studio}/interactive-canvas-shell`;
  const title = '모델 생성 인터랙티브 미리보기 (실행 증빙 아님)';
  const parent = createServer((req, res) => {
    if (req.url !== '/interactive-canvas-shell') {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; frame-src ${input.url}; base-uri 'none'; frame-ancestors 'none'`,
        'referrer-policy': 'no-referrer',
      })
      .end(
        `<!doctype html><title>${title}</title><style>body{margin:0;display:flex;flex-direction:column;height:100vh}header{padding:8px}iframe{border:0;flex:1}</style><header>${title}</header><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" src="${input.url}"></iframe>`,
      );
  });
  const document = createServer((req, res) => {
    if (
      req.url !== doc.pathname ||
      req.method !== 'GET' ||
      req.headers['sec-fetch-dest'] !== 'iframe' ||
      req.headers.cookie ||
      req.headers.authorization
    ) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, input.headers).end(input.html);
  });
  parent.listen(Number(new URL(shell).port), '127.0.0.1');
  document.listen(Number(doc.port), '127.0.0.3');
  await Promise.all([once(parent, 'listening'), once(document, 'listening'), app.whenReady()]);
  const partition = session.fromPartition(`canvas-${crypto.randomUUID()}`, { cache: false });
  partition.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  partition.setPermissionCheckHandler(() => false);
  partition.on('will-download', (event) => event.preventDefault());
  const admitted = new Set<string>();
  partition.webRequest.onBeforeRequest((details, cb) => {
    const allow =
      !admitted.has(details.url) &&
      canvasRequestAllowed(shell, input.url, details.url, details.resourceType, details.method);
    if (allow && (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'))
      admitted.add(details.url);
    cb({ cancel: !allow });
  });
  const window = new BrowserWindow({
    title,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: false,
    },
  });
  const wc = window.webContents;
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-frame-navigate', (event) => {
    if (event.isMainFrame || event.url !== input.url || admitted.has(input.url))
      event.preventDefault();
  });
  wc.on('did-start-navigation', (event) => {
    if (event.url !== (event.isMainFrame ? shell : input.url)) window.destroy();
  });
  wc.on('did-fail-load', (_event, _code, _reason, url) => {
    if (url !== shell && url !== input.url) window.destroy();
  });
  wc.on('will-redirect', (event) => event.preventDefault());
  wc.on('will-attach-webview', (event) => event.preventDefault());
  window.on('unresponsive', () => app.exit(1));
  window.on('closed', () => app.exit(0));
  await wc.loadURL(shell);
  if (!admitted.has(input.url) || !wc.mainFrame.frames.some((frame) => frame.url === input.url))
    throw new Error('Canvas frame unavailable');
  window.show();
  process.stdout.write('ready\n');
  return window;
}
