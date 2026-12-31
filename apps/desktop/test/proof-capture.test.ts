import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import ts from '@typescript/typescript6';
import { afterEach, expect, it, vi } from 'vitest';
import { localProofImports, proofCaptureHelpers } from '../scripts/packaging.ts';
import {
  forwardProofCapture,
  proofCaptureTargetAllowed,
  proofHeadersAllowed,
  proofRequestAllowed,
  proofRequestPolicy,
} from '../src/proof-capture.ts';

const origin = 'http://proof.test';
const target = { allowedOrigin: origin, url: `${origin}/demo`, proxyUrl: 'http://127.0.0.1:4190' };

afterEach(() => {
  vi.doUnmock('electron');
  vi.useRealTimers();
});

async function startProbe() {
  vi.resetModules();
  vi.useFakeTimers();
  let started!: (window: ProbeWindow) => void;
  const loading = new Promise<ProbeWindow>((resolve) => {
    started = resolve;
  });
  const session = {
    isPersistent: () => false,
    getStoragePath: () => null,
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {} },
    async closeAllConnections() {},
    async clearStorageData() {},
    async clearCache() {},
  };
  class ProbeWindow {
    destroyed = false;
    isDestroyed = () => this.destroyed;
    destroy() {
      this.destroyed = true;
    }
    webContents = {
      setWebRTCIPHandlingPolicy() {},
      setWindowOpenHandler() {},
      on() {},
      debugger: { isAttached: () => false },
      loadURL: () => {
        started(this);
        return new Promise<void>(() => {});
      },
    };
  }
  vi.doMock('electron', () => ({
    session: { fromPartition: () => session },
    BrowserWindow: ProbeWindow,
  }));
  const capture = await import('../src/proof-capture.ts');
  const requestId = 'in-flight-probe';
  const send = vi.fn();
  capture.forwardProofCapture({ type: 'proof-capture-preflight', requestId }, send, 'linux');
  const window = await loading;
  const abort = () => capture.forwardProofCapture({ type: 'proof-capture-abort', requestId }, send);
  return { session, window, send, requestId, abort, close: capture.closeProofCaptures };
}

it('bounds shutdown even when the probe session never finishes clearing its cache', async () => {
  const probe = await startProbe();
  probe.session.clearCache = () => new Promise<void>(() => {});
  const closed = vi.fn();
  void probe.close().then(closed);
  await vi.advanceTimersByTimeAsync(5000);
  expect(closed).toHaveBeenCalledWith({ cleanupConfirmed: false });
  expect(probe.send).toHaveBeenCalledWith(
    expect.objectContaining({
      ok: false,
      error: expect.objectContaining({
        stage: 'cleanup',
        code: 'cleanup_unconfirmed',
        cleanupConfirmed: false,
      }),
    }),
  );
  expect(probe.window.isDestroyed()).toBe(true);
});

it('remembers a failed window destruction after the probe has left the active set', async () => {
  const probe = await startProbe();
  probe.window.destroy = () => {
    throw new Error('Window still alive');
  };
  expect(await probe.close()).toEqual({ cleanupConfirmed: false });
  expect(probe.window.isDestroyed()).toBe(false);
  expect(await probe.close()).toEqual({ cleanupConfirmed: false });
});

it.each([true, false])(
  'aborts an in-flight preflight and reports cleanupConfirmed=%s on its original request',
  async (cleanupConfirmed) => {
    const probe = await startProbe();
    if (!cleanupConfirmed)
      probe.session.clearStorageData = async () => {
        throw new Error('Storage cleanup failed');
      };
    expect(probe.abort()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(probe.window.isDestroyed()).toBe(true);
    expect(probe.send).toHaveBeenCalledExactlyOnceWith({
      type: 'proof-capture-reply',
      requestId: probe.requestId,
      ok: false,
      error: {
        stage: cleanupConfirmed ? 'other' : 'cleanup',
        code: cleanupConfirmed ? 'aborted' : 'cleanup_unconfirmed',
        message: expect.any(String),
        cleanupConfirmed,
      },
    });
    expect(await probe.close()).toEqual({ cleanupConfirmed });
  },
);

it.each(['darwin', 'win32'] as const)(
  'rejects preflight on %s before opening Electron',
  async (platform) => {
    const reply = await new Promise((send) => {
      expect(
        forwardProofCapture(
          { type: 'proof-capture-preflight', requestId: 'probe' },
          send,
          platform,
        ),
      ).toBe(true);
    });
    expect(reply).toEqual({
      type: 'proof-capture-reply',
      requestId: 'probe',
      ok: true,
      result: { available: false, reason: 'unsupported_platform', platform },
    });
  },
);

it('accepts only matching HTTP(S) origins and an explicit IPv4 loopback HTTP proxy port', () => {
  expect(proofCaptureTargetAllowed(target)).toBe(true);
  expect(
    proofCaptureTargetAllowed({
      ...target,
      allowedOrigin: 'https://proof.test',
      url: 'https://proof.test/demo',
    }),
  ).toBe(true);
  for (const invalid of [
    { allowedOrigin: `${origin}/demo` },
    { url: 'https://proof.test' },
    { url: 'http://proof.test:4000/' },
    { url: 'http://user@proof.test/' },
    { url: 'blob:http://proof.test/id' },
    { url: 'about:blank' },
    { url: 'file:///tmp', allowedOrigin: 'null' },
    ...[
      'http://localhost:8000',
      'https://127.0.0.1:4000',
      'http://127.0.0.1',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://127.0.0.1:4000/path',
      'http://user@127.0.0.1:4000',
      'http://127.0.0.1:4000;direct://',
    ].map((proxyUrl) => ({ proxyUrl })),
  ])
    expect(proofCaptureTargetAllowed({ ...target, ...invalid })).toBe(false);
});

it('denies non-HTTP requests, other origins and service workers or sockets at both request stages', () => {
  expect(proofRequestAllowed(origin, 'about:blank', 'mainFrame')).toBe(true);
  expect(proofRequestAllowed(origin, target.url, 'script')).toBe(true);
  for (const url of [
    'ws://proof.test/',
    'wss://proof.test/',
    'file:///tmp',
    'data:text/plain,hi',
    'blob:http://proof.test/id',
    'about:srcdoc',
    'https://proof.test/',
    'http://127.0.0.1:8001/',
    'invalid',
  ])
    expect(proofRequestAllowed(origin, url, 'other')).toBe(false);
  expect(proofRequestAllowed('http://127.0.0.1:8000', 'http://127.0.0.1:8001/', 'other')).toBe(
    false,
  );
  for (const type of ['webSocket', 'serviceWorker'])
    expect(proofRequestAllowed(origin, target.url, type)).toBe(false);
  expect(proofHeadersAllowed({ 'Sec-Fetch-Dest': 'script' })).toBe(true);
  for (const headers of [
    { 'Service-Worker': 'script' },
    { 'service-worker': '' },
    { 'sEc-FeTcH-dEsT': 'ServiceWorker' },
    { Upgrade: 'webSocket' },
    { upgrade: 'h2c, websocket' },
  ] as Record<string, string>[])
    expect(proofHeadersAllowed(headers)).toBe(false);
});

it('classifies only cross-origin HTTP(S) blocks as external requests', () => {
  for (const [url, type] of [
    ['https://cdn.test/styles.css', 'stylesheet'],
    ['http://proof.test:8080/font.woff2', 'font'],
    ['https://proof.test/data', 'xhr'],
  ] as const)
    expect(proofRequestPolicy(origin, url, type)).toBe('block-external');
  for (const url of [
    'about:blank',
    target.url,
    'blob:https://cdn.test/id',
    'wss://cdn.test/',
    'invalid',
  ])
    expect(proofRequestPolicy(origin, url, 'other')).not.toBe('block-external');
  expect(proofRequestPolicy(origin, target.url, 'serviceWorker')).toBe('block');
});

it
  .runIf(process.platform === 'linux' && (process.env.WAYLAND_DISPLAY || process.env.DISPLAY))
  .each([
    [
      'captures isolated variants, counts blocked external requests per image, matches text across whitespace, and blocks service workers and sockets',
      'capture',
    ],
    ['handles proposed screens, unique accessible names and write restrictions', 'screens'],
    ['guides a disposable page through private IPC and replays safe actions', 'guide'],
  ])(
  '%s in Electron',
  async (_, mode) => {
    const folder = await mkdtemp(join(tmpdir(), 'corral-proof-test-'));
    try {
      const compile = (source: string) =>
        ts.transpileModule(source, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2023,
            module: ts.ModuleKind.ESNext,
            rewriteRelativeImportExtensions: true,
            verbatimModuleSyntax: true,
          },
        }).outputText;
      const source = await readFile(new URL('../src/proof-capture.ts', import.meta.url), 'utf8');
      await mkdir(join(folder, 'proof-brief'));
      await writeFile(join(folder, 'package.json'), JSON.stringify({ type: 'module' }));
      for (const name of proofCaptureHelpers) {
        const helper = new URL(`../../server/src/proof-brief/${name}.ts`, import.meta.url);
        await writeFile(
          join(folder, 'proof-brief', `${name}.js`),
          compile(await readFile(helper, 'utf8')),
        );
      }
      await writeFile(join(folder, 'proof-capture.mjs'), compile(localProofImports(source)));
      const channel = new URL('../../server/src/proof-brief/desktop-channel.ts', import.meta.url);
      await writeFile(
        join(folder, 'desktop-channel.mjs'),
        compile(await readFile(channel, 'utf8')),
      );
      const runner = join(folder, 'check.mjs');
      await copyFile(new URL('./proof-capture-check.mjs', import.meta.url), runner);
      const binary = createRequire(import.meta.url)('electron') as string;
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const { stdout } = await promisify(execFile)(
        binary,
        [`--user-data-dir=${folder}/profile`, runner, mode],
        {
          cwd: folder,
          env,
          timeout: 50_000,
        },
      );
      expect(stdout).toContain('Offscreen proof capture passed');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
  55_000,
);
