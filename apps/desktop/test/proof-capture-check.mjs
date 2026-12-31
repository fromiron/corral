import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { app, BrowserWindow, nativeImage } from 'electron';
import { closeProofCaptures, forwardProofCapture } from './proof-capture.mjs';

app.on('window-all-closed', () => {});
const partitions = new Set();
const contents = [];
app.on('web-contents-created', (_, wc) => {
  contents.push(wc);
  partitions.add(wc.session);
});
let upgrades = 0;
let external = 0;
let swScripts = 0;
let reports = 0;
let expectedSecret;
let badHeaders = 0;
let blockedHeaders = 0;
let writes = 0;
let loaded;
function recordBlocked(req) {
  if (Object.hasOwn(req.headers, 'x-corral-preview')) blockedHeaders++;
}
async function listen(handler) {
  const server = createServer(handler);
  server.on('upgrade', (req, socket) => {
    recordBlocked(req);
    upgrades++;
    socket.destroy();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

async function check() {
  await app.whenReady();
  const anonymous = 'http://proof.localhost';
  const allowedOrigin = await listen((req, res) => {
    recordBlocked(req);
    external++;
    res.writeHead(403).end();
  });
  const proxyUrl = await listen((req, res) => {
    if (!req.url.startsWith(`${allowedOrigin}/`) && !req.url.startsWith(`${anonymous}/`)) {
      recordBlocked(req);
      external++;
      return res.writeHead(403).end();
    }
    const path = new URL(req.url).pathname;
    if (path.endsWith('/sw.js')) {
      recordBlocked(req);
      swScripts++;
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('');
    }
    if (req.headers['x-corral-preview'] !== expectedSecret) badHeaders++;
    if (!['GET', 'HEAD'].includes(req.method)) writes++;
    if (path === '/motion') {
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
        <style>
          .opening { opacity: 0; animation: show 30s 1.5s step-end forwards }
          @keyframes show { to { opacity: 1 } }
          .opening span { animation: blink 0.4s infinite alternate }
          @keyframes blink { from { color: red } to { color: blue } }
          @keyframes close { to { opacity: 0 } }
          body { transition: background-color 30s 1.5s; background-color: white }
        </style>
        <button onclick="show(false)">Reference</button>
        <button onclick="setTimeout(() => show(true), 1500)">Open</button>
        <script>
          function show(animated) {
            const dialog = document.createElement('dialog');
            dialog.setAttribute('aria-label', 'Details');
            dialog.innerHTML = '<span>SavedSaved</span>';
            document.body.append(dialog);
            dialog.show();
            document.body.style.backgroundColor = 'lime';
            for (const button of document.querySelectorAll('button')) {
              if (!animated) button.remove();
              else {
                button.onanimationend = () => button.remove();
                button.style.animation = 'close 30s';
              }
            }
            if (!animated) return;
            dialog.className = 'opening';
            dialog.firstChild.animate([{opacity:0}, {opacity:1}], {duration:30000, fill:'forwards'});
          }
        </script>`);
    }
    if (path === '/screens') {
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <label>Query<input id="query"></label>
        <label>City<select id="city"><option>Any</option><option value="ny">New York</option></select></label>
        <button id="menu">Menu</button>
        <button hidden id="open">Open</button>
        <button>Repeat</button><button>Repeat</button>
        <label>Password<input type="password"></label>
        <a href="${allowedOrigin}/leave">Leave</a>
        <span style="opacity:0">Saved</span>
        <dialog aria-label="Details">Saved <h1>Details</h1></dialog>
        <script>
          const fresh = !localStorage.used && !document.cookie;
          localStorage.used = 'yes';
          document.cookie = 'used=yes';
          const button = document.getElementById('open');
          menu.onmouseenter = () => { if (query.value === 'hello' && city.value === 'ny') button.hidden = false; };
          button.onkeydown = (e) => { if (e.key === 'Enter') button.innerText = 'Confirm'; };
          button.onclick = async (event) => {
            if (!event.detail) return;
            navigator.sendBeacon('/beacon', 'data');
            fetch('/write', {method:'POST'}).catch(() => {});
            await fetch('/data');
            if (fresh) document.querySelector('dialog').showModal();
          };
        </script>`);
    }
    if (path === '/report') {
      reports++;
      return res.writeHead(200).end('ok');
    }
    if (path === '/pending') {
      loaded();
      return;
    }
    if (path === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('data: ready\n\n');
    }
    if (path === '/data') return setTimeout(() => res.end('ok'), 800);
    if (path === '/favicon.ico') return res.writeHead(204).end();
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body { background: white }
        body.animated { background: black; animation: reveal 30s forwards }
        @keyframes reveal { to { background: white } }
        @media (prefers-color-scheme: dark) { body { background: black } }
        button { display:block; margin-top:1100px; width:90px; height:41px; background:black }
        button:hover,button:focus { background:white }
      </style>
      <output></output><span hidden>hidden</span><button></button>
      ${path === '/security' ? `<script src="${proxyUrl}/cdn.js"></script><img hidden src="${proxyUrl}/cdn.png">` : ''}
      <script>
        const output = document.querySelector('output');
        if (location.pathname === '/animated') document.body.className = 'animated';
        if (location.pathname === '/delayed') {
          const stream = new EventSource('/events');
          if (crypto.randomUUID()) {
            fetch('/data').then(() => {
              document.body.style.background = 'blue';
              setTimeout(() => {
                if (stream.readyState === 1) document.body.style.background = 'black';
              }, 800);
            });
          }
        }
        if (location.pathname === '/timer')
          setTimeout(() => { document.body.style.background = 'black'; }, 3000);
        const fresh = !localStorage.getItem('used') && !document.cookie;
        localStorage.setItem('used', 'yes');
        document.cookie = 'used=yes';
        if (location.pathname === '/changing') {
          let i = 0;
          const change = () => {
            if (matchMedia('(prefers-color-scheme: dark)').matches && performance.now() > 3500) return;
            document.body.style.backgroundColor = 'rgb(' + (++i % 255) + ',0,0)';
            requestAnimationFrame(change);
          };
          change();
        }
        (async () => {
          if (location.pathname === '/security') {
            const rejected = (promise) => promise.then(() => false, () => true);
            const blocked = await Promise.all([
              rejected(navigator.serviceWorker.register('/sw.js')),
              rejected(ServiceWorkerContainer.prototype.register.call(navigator.serviceWorker, '/native/sw.js')),
              new Promise((resolve) => {
                const ws = new WebSocket('ws://' + location.host + '/socket');
                ws.onerror = () => resolve(true);
                ws.onopen = () => resolve(false);
              }),
              rejected(fetch('${proxyUrl}/external', {mode: 'no-cors'})),
            ]);
            if (!blocked.every(Boolean) || !fresh || typeof require !== 'undefined' ||
              !matchMedia('(prefers-reduced-motion: reduce)').matches ||
              new Date().toISOString() !== '2026-05-01T12:34:56.000Z' ||
              Date.now() !== Date.parse('2026-05-01T12:34:56.000Z') ||
              new Date(0).getTime() !== 0 || Date() !== new Date().toString() ||
              Intl.DateTimeFormat().resolvedOptions().timeZone !== 'Asia/Tokyo' ||
              Intl.DateTimeFormat().resolvedOptions().locale !== 'ko-KR') return;
            await new Promise(resolve => setTimeout(() => requestAnimationFrame(resolve), 10));
            await fetch('/report', { headers: {'X-Corral-Preview':'page-value'} });
          }
          const text = new URLSearchParams(location.search).get('text');
          if (text !== null) output.style.whiteSpace = 'pre';
          output.textContent = text ?? '  Ready  ';
        })();
      </script>`);
  });
  const variants = [
    { viewport: { label: 'desktop', width: 820, height: 600 }, theme: 'light' },
    { viewport: { label: 'mobile', width: 390, height: 844 }, theme: 'dark' },
  ];
  const base = {
    allowedOrigin,
    proxyUrl,
    url: `${allowedOrigin}/component`,
    variants: variants.slice(0, 1),
    ready: { kind: 'selector', value: 'output', timeoutMs: 3000 },
  };
  const request = (capture) => {
    const requestId = randomUUID();
    expectedSecret = requestId;
    const type = capture ? 'proof-capture-run' : 'proof-capture-preflight';
    return new Promise((resolve) => {
      assert.equal(
        forwardProofCapture({ type, requestId, capture }, (reply) => {
          assert.equal(reply.type, 'proof-capture-reply');
          assert.ok(reply.requestId === requestId);
          assert.equal(BrowserWindow.getAllWindows().length, 0);
          resolve(reply);
        }),
        true,
      );
    });
  };
  const identity = {
    browserKind: 'electron-chromium',
    browserVersion: `chrome-${process.versions.chrome}/electron-${process.versions.electron}`,
  };
  if (process.argv.includes('screens')) {
    const screen = { route: '/screens', focus: 'Test', reason: 'Changed', files: ['app.html'] };
    const click = (name) => ({ kind: 'click', role: 'button', name });
    const run = async (screens, sizes = variants.slice(0, 1), previous = false) => {
      const reply = await request({
        ...base,
        allowedOrigin: anonymous,
        url: `${anonymous}/screens`,
        ready: { kind: 'selector', value: 'body', timeoutMs: 1500 },
        stabilize: true,
        variants: sizes,
        screens,
        previous,
      });
      assert.equal(reply.ok, true, JSON.stringify(reply.error));
      assert.equal(reply.result.cleanupConfirmed, true);
      return reply.result.images;
    };
    const [prior, ambiguous, duplicateText] = await run(
      [
        { ...screen, actions: [click('Menu')], ready: { role: 'button', name: 'Open' } },
        { ...screen, ready: { role: 'button', name: 'Repeat' } },
        { ...screen, ready: { text: 'Repeat' } },
      ],
      undefined,
      true,
    );
    assert.deepEqual(prior.observation, { readyOnlyAfter: true });
    assert.equal(prior.stability, 'stable');
    assert.equal(
      nativeImage.createFromBuffer(Buffer.from(prior.pngBase64, 'base64')).isEmpty(),
      false,
    );
    assert.deepEqual(ambiguous.observation, { failure: 'ambiguous' });
    assert.equal(ambiguous.pngBase64, '');
    assert.deepEqual(duplicateText.observation, {});
    assert.equal(duplicateText.stability, 'stable');
    assert.ok(duplicateText.pngBase64);
    const failures = await run(
      [
        { ...screen, actions: [click('Repeat')] },
        { ...screen, actions: [{ kind: 'fill', role: 'textbox', name: 'Password', value: 'no' }] },
        { ...screen, actions: [{ kind: 'click', role: 'link', name: 'Leave' }] },
      ],
      variants,
    );
    assert.deepEqual(
      failures.map((frame) => frame.observation?.failure),
      ['ambiguous', 'ambiguous', 'unsafe', 'unsafe', 'navigation', 'navigation'],
    );
    const [missing, unready, modal] = await run([
      { ...screen, actions: [click('Open')] },
      { ...screen, ready: { text: 'Saved' } },
      {
        ...screen,
        actions: [
          { kind: 'fill', role: 'textbox', name: 'Query', value: 'hello' },
          { kind: 'select', role: 'combobox', name: 'City', value: 'New York' },
          { kind: 'hover', role: 'button', name: 'Menu' },
          { kind: 'press', role: 'button', name: 'Open', key: 'Enter' },
          click('Confirm'),
        ],
        ready: { text: 'Saved' },
      },
    ]);
    assert.equal(missing.observation.failure, 'missing');
    assert.equal(unready.observation.failure, 'ready');
    assert.equal(unready.pngBase64, '');
    assert.deepEqual(modal.observation, { blockedWriteRequests: 2 });
    assert.equal(modal.stability, 'stable');
    assert.equal(
      nativeImage.createFromBuffer(Buffer.from(modal.pngBase64, 'base64')).isEmpty(),
      false,
    );
    const [moving] = await run([{ ...screen, route: '/changing', actions: [click('Open')] }]);
    assert.equal(moving.observation.failure, 'unstable');
    assert.equal(moving.pngBase64, '');
    assert.deepEqual({ writes, external, badHeaders }, { writes: 0, external: 0, badHeaders: 0 });
    assert.equal(partitions.size, 13);
    assert.ok(contents.every((wc) => wc.isDestroyed()));
    console.log('Offscreen proof capture passed');
    return;
  }
  const probe = await request();
  assert.equal(probe.ok, true);
  assert.deepEqual(probe.result, { available: true, ...identity, platform: 'linux' });
  assert.deepEqual((await request()).result, probe.result);
  assert.equal(contents.length, 1);
  const capture = await request({
    ...base,
    variants,
    url: `${allowedOrigin}/security`,
    ready: { kind: 'text', value: 'Ready', timeoutMs: 5000 },
    clock: { fixedTime: '2026-05-01T12:34:56.000Z', timezone: 'Asia/Tokyo', locale: 'ko-KR' },
    stabilize: true,
  });
  assert.equal(capture.ok, true, JSON.stringify(capture.error));
  const { images, ...result } = capture.result;
  assert.deepEqual(result, { ...identity, cleanupConfirmed: true });
  assert.equal(images.length, 2);
  const verify = (image, width, height, color, blockedExternalRequests = 0) => {
    const { pngBase64, ...details } = image;
    assert.deepEqual(details, { width, height, stability: 'stable', blockedExternalRequests });
    const bytes = Buffer.from(pngBase64, 'base64');
    assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
    const decoded = nativeImage.createFromBuffer(bytes);
    assert.deepEqual(decoded.getSize(), { width, height });
    assert.equal(
      decoded.toBitmap().at((width * Math.floor(height / 2) + Math.floor(width / 2)) * 4),
      color,
    );
  };
  verify(images[0], 820, 600, 255, 3);
  verify(images[1], 390, 844, 0, 3);
  assert.deepEqual(
    { swScripts, upgrades, external, reports, badHeaders, blockedHeaders },
    {
      swScripts: 0,
      upgrades: 0,
      external: 0,
      reports: 2,
      badHeaders: 0,
      blockedHeaders: 0,
    },
  );
  for (const state of ['hover', 'focus']) {
    const reply = await request({ ...base, component: { selector: 'button', state } });
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    verify(reply.result.images[0], 90, 41, 255);
  }
  const automatic = { ...base, allowedOrigin: anonymous, stabilize: true };
  const motion = { route: '/motion', focus: 'Dialog', reason: 'Changed', files: ['app.html'] };
  const click = (name) => ({ kind: 'click', role: 'button', name });
  const moving = await request({
    ...automatic,
    url: `${anonymous}/motion`,
    ready: { kind: 'selector', value: 'body', timeoutMs: 1500 },
    screens: [
      { ...motion, actions: [click('Reference')] },
      { ...motion, actions: [click('Open')], ready: { role: 'dialog', name: 'Details' } },
      { ...motion, actions: [click('Open')], ready: { text: 'Saved' } },
    ],
  });
  assert.equal(moving.ok, true, JSON.stringify(moving.error));
  assert.deepEqual(
    moving.result.images.map((image) => image.observation),
    [{}, {}, {}],
  );
  const [reference, ...animatedDialogs] = moving.result.images;
  assert.ok(reference.pngBase64);
  for (const image of animatedDialogs) {
    assert.equal(image.stability, 'stable');
    assert.ok(
      Buffer.from(image.pngBase64, 'base64').equals(Buffer.from(reference.pngBase64, 'base64')),
    );
  }
  const delayed = await request({ ...automatic, url: `${anonymous}/delayed` });
  assert.equal(delayed.ok, true, JSON.stringify(delayed.error));
  verify(delayed.result.images[0], 820, 600, 0);
  const retry = await request({ ...automatic, url: `${anonymous}/timer`, longWait: true });
  verify(retry.result.images[0], 820, 600, 0);
  const dynamic = await request({ ...automatic, variants, url: `${anonymous}/changing` });
  assert.deepEqual(
    dynamic.result?.images.map((frame) => frame.stability),
    ['unstable', 'unstable'],
  );
  assert.equal(dynamic.result.images[0].blockedExternalRequests, 0);
  const invisible = await request({
    ...base,
    ready: { kind: 'text', value: 'hidden', timeoutMs: 300 },
  });
  assert.equal(invisible.error?.stage, 'readiness');
  assert.equal(invisible.error.cleanupConfirmed, true);
  for (const teardown of ['abort', 'stop']) {
    const started = new Promise((resolve) => {
      loaded = resolve;
    });
    const pending = request({ ...base, url: `${allowedOrigin}/pending` });
    await started;
    if (teardown === 'abort') {
      assert.equal(
        forwardProofCapture(
          { type: 'proof-capture-abort', requestId: expectedSecret },
          assert.fail,
        ),
        true,
      );
    } else assert.deepEqual(await closeProofCaptures(), { cleanupConfirmed: true });
    assert.deepEqual((await pending).error, {
      stage: 'other',
      code: 'aborted',
      message: 'Capture aborted',
      cleanupConfirmed: true,
    });
  }
  app.once('web-contents-created', (_, wc) => {
    const clear = wc.session.clearCache.bind(wc.session);
    wc.session.clearCache = async () => {
      await clear();
      throw new Error('Cache cleanup failed');
    };
  });
  const failed = await request(base);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.stage, 'cleanup');
  assert.equal(failed.error.cleanupConfirmed, false);
  app.once('web-contents-created', (_, wc) => {
    wc.once('destroyed', () =>
      forwardProofCapture({ type: 'proof-capture-abort', requestId: expectedSecret }, assert.fail),
    );
  });
  const late = await request(base);
  assert.equal(late.error?.code, 'aborted');
  assert.equal(late.error.cleanupConfirmed, true);
  const animated = await request({ ...base, url: `${allowedOrigin}/animated` });
  verify(animated.result.images[0], 820, 600, 255);
  const textCases = [
    ['Save   changes', 'Save changes'],
    ['Save\nchanges', 'Save changes'],
    ['Save changes', '  Save\t changes  '],
    ['Save\u200bchanges', 'Savechanges'],
    ['Save\u00adchanges', 'Savechanges'],
  ];
  for (const [text, expected] of textCases) {
    const matched = await request({
      ...base,
      url: `${allowedOrigin}/component?text=${encodeURIComponent(text)}`,
      ready: { kind: 'text', value: expected, timeoutMs: 1000 },
    });
    assert.equal(matched.ok, true, JSON.stringify({ text, expected, error: matched.error }));
  }
  assert.equal(contents.length, 18 + textCases.length);
  assert.deepEqual(await closeProofCaptures(), { cleanupConfirmed: false });
  assert.equal(badHeaders, 0);
  assert.equal(blockedHeaders, 0);
  assert.ok(contents.every((wc) => wc.isDestroyed()));
  assert.equal(partitions.size, contents.length);
  for (const partition of partitions) {
    assert.equal(partition.isPersistent(), false);
    assert.equal(partition.getStoragePath(), null);
    assert.deepEqual(await partition.cookies.get({}), []);
  }
  assert.ok(
    !(await readdir(app.getPath('userData'), { recursive: true })).some((entry) =>
      entry.includes('proof-capture-'),
    ),
  );
  console.log('Offscreen proof capture passed', {
    swScripts,
    upgrades,
    external,
    reports,
    badHeaders,
    blockedHeaders,
  });
}

check().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
