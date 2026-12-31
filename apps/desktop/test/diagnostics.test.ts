import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeRenderer, observeServer } from '../src/diagnostic-events.ts';
import { watchPeer } from '../src/diagnostic-watch.ts';
import { createDesktopDiagnostics } from '../src/diagnostics.ts';
import { desktopIpcHandler } from '../src/security.ts';

function preload(invoke: (channel: string, ...args: unknown[]) => unknown) {
  let desktop: { diagnostics?: Record<'preview' | 'export', (...args: unknown[]) => unknown> } = {};
  runInNewContext(readFileSync(new URL('../src/preload.cjs', import.meta.url), 'utf8'), {
    require(name: string) {
      expect(name).toBe('electron');
      return {
        contextBridge: {
          exposeInMainWorld(key: string, bridge: typeof desktop) {
            expect(key).toBe('corralDesktop');
            desktop = bridge;
          },
        },
        ipcRenderer: { invoke },
      };
    },
  });
  return desktop.diagnostics;
}

it('exposes just preview and export without passing a renderer-provided file path', async () => {
  const calls: unknown[][] = [];
  const api = preload(async (...args) => {
    calls.push(args);
    return args[0] === 'desktop:diagnostics-preview' ? [] : 'changed';
  });
  if (!api) throw new Error('Missing diagnostics bridge');
  expect(Object.keys(api).sort()).toEqual(['export', 'preview']);
  const preview = await api.preview('ignored');
  await api.export(preview, 'untrusted.json');
  expect(calls).toEqual([['desktop:diagnostics-preview'], ['desktop:diagnostics-export', []]]);
});

const firstEvent = {
  timestamp: '2026-02-01T00:00:00.000Z',
  process: 'renderer',
  version: '0.0.1-alpha.6',
  reason: 'oom',
} as const;

describe('local diagnostics', () => {
  let root: string;
  let file: string;
  let output: string;
  let time: number;
  const current = {};
  const active = () => current;
  const history = () => createDesktopDiagnostics(file, firstEvent.version, () => time);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'corral-diagnostics-'));
    file = join(root, 'diagnostics.json');
    output = join(root, 'exported.json');
    time = Date.parse(firstEvent.timestamp);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('survives reopening, retains only the latest 50 events and keeps both files private', async () => {
    const log = history();
    for (let i = 0; i < 51; i++) {
      log.record('renderer', 'oom');
      time++;
    }
    const api = history().bridge(active, async () => output);
    const snapshot = await api.preview();
    expect(snapshot).toHaveLength(50);
    expect(snapshot[0]?.timestamp).toBe('2026-02-01T00:00:00.050Z');
    expect(snapshot.at(-1)?.timestamp).toBe('2026-02-01T00:00:00.001Z');
    expect(existsSync(output)).toBe(false);
    expect(await api.export(snapshot)).toBe('saved');
    for (const path of [file, output]) {
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(snapshot);
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  });

  it('exports only the last known desktop step and never attributes a later step to an earlier incident', async () => {
    const log = history();
    const api = log.bridge(active, async () => output);
    log.navigate(
      new URL('http://127.0.0.1/sessions/private?panel=changes&brief=true&token=private'),
    );
    log.record('renderer', 'oom');
    time += 100;
    log.navigate(
      new URL('http://127.0.0.1/sessions/private?settings=project&settingsProject=private'),
    );
    log.record('main', 'unresponsive', time - 50);
    log.record('server', 'crashed');
    const seen = await api.preview();
    expect(seen.map((row) => row.lastStep)).toEqual(['open-settings', undefined, 'open-brief']);
    expect(await api.export(seen.map(({ lastStep: _step, ...event }) => event))).toBe('changed');
    expect(await api.export(seen)).toBe('saved');
    const json = readFileSync(output, 'utf8');
    expect(json).not.toContain('private');
    expect(JSON.parse(json)).toEqual(seen);
  });

  it('orders a late sidecar report by observation time without displacing a newer crash', async () => {
    const log = history();
    log.record('renderer', 'crashed', time + 3000);
    log.record('main', 'unresponsive', time);
    expect(
      (await log.bridge(active, async () => null).preview()).map((entry) => entry.process),
    ).toEqual(['renderer', 'main']);
  });

  it('rebuilds records from allowlisted fields on every read and never exports untrusted values', async () => {
    const secret = 'private body /tmp/private?token=private';
    writeFileSync(
      file,
      JSON.stringify([
        { ...firstEvent, lastStep: secret, action: secret, body: secret, stack: secret },
        ...Object.keys(firstEvent).map((key) => ({ ...firstEvent, [key]: secret })),
        { ...firstEvent, version: '1.0.0-secret-token' },
        { ...firstEvent, timestamp: '2026-02-31T00:00:00.000Z' },
        null,
      ]),
    );
    const api = history().bridge(active, async () => output);
    const preview = await api.preview();
    expect(preview).toEqual([firstEvent]);
    expect(await api.export([{ ...firstEvent, path: secret }])).toBe('changed');
    expect(await api.export([{ ...firstEvent, timestamp: secret }])).toBe('changed');
    expect(existsSync(output)).toBe(false);
    expect(await api.export(preview)).toBe('saved');
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual([firstEvent]);
    const log = createDesktopDiagnostics(file, secret, () => time + 1);
    log.record('main', 'unresponsive');
    expect(readFileSync(file, 'utf8')).not.toContain('private');
  });

  it('does not treat a damaged or oversized file as trusted history and can record again', async () => {
    const log = history();
    const api = log.bridge(active, async () => output);
    for (const content of ['{', JSON.stringify([firstEvent]) + ' '.repeat(17 * 1024)]) {
      writeFileSync(file, content);
      expect(await api.preview()).toEqual([]);
      expect(await api.export([])).toBe('changed');
      log.record('renderer', 'oom');
      expect(await api.preview()).toEqual([firstEvent]);
    }
    expect(existsSync(output)).toBe(false);
  });

  it('requires an active Studio frame, a matching preview and one confirmed native save', async () => {
    const log = history();
    log.record('renderer', 'oom');
    let owner: object | null = current;
    let select!: (path: string) => void;
    const pending = new Promise<string>((resolve) => {
      select = resolve;
    });
    const api = log.bridge(
      () => owner,
      () => pending,
    );
    const preview = await api.preview();
    const saving = api.export(preview);
    await expect(api.export(preview)).rejects.toThrow('Diagnostics unavailable');
    owner = {};
    select(output);
    expect(await saving).toBe('cancelled');
    owner = null;
    await expect(api.preview()).rejects.toThrow('Diagnostics unavailable');
    await expect(api.export(preview)).rejects.toThrow('Diagnostics unavailable');
    expect(await log.bridge(active, async () => null).export(preview)).toBe('cancelled');
    const changed = log.bridge(active, async () => {
      log.record('server', 'unexpected-exit');
      return output;
    });
    expect(await changed.export(preview)).toBe('changed');
    expect(existsSync(output)).toBe(false);
  });

  it('keeps filesystem failures out of IPC errors and never interrupts recovery', async () => {
    const log = history();
    log.record('renderer', 'oom');
    const api = log.bridge(active, async () => join(root, 'private', 'report.json'));
    await expect(api.export(await api.preview())).rejects.toThrow(/^Could not save diagnostics$/);
    const unavailable = createDesktopDiagnostics(join(root, 'missing', 'file'), '1.0.0', Date.now);
    expect(() => unavailable.record('server', 'crashed')).not.toThrow();
  });

  it('uses the desktop sender and top frame checks for both diagnostic operations', async () => {
    const log = history();
    log.record('renderer', 'oom');
    const api = log.bridge(active, async () => output);
    const origin = 'http://127.0.0.1:4567';
    const mainFrame = { url: origin };
    const contents = { mainFrame };
    const host = () => ({ contents, origin, startup: 'corral://startup/' });
    const preview = desktopIpcHandler(host, api.preview);
    const save = desktopIpcHandler(host, api.export);
    for (const sender of [
      { sender: contents, senderFrame: { url: origin } },
      { sender: { mainFrame }, senderFrame: mainFrame },
      { sender: contents, senderFrame: null },
    ]) {
      expect(() => preview(sender)).toThrow('Untrusted');
      expect(() => save(sender, [firstEvent])).toThrow('Untrusted');
    }
    const owner = { sender: contents, senderFrame: mainFrame };
    expect(await save(owner, await preview(owner))).toBe('saved');
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual([firstEvent]);
  });
});

it('distinguishes separate renderer stalls, ignores clean exits and drops raw crash details', () => {
  const events: unknown[] = [];
  const renderer = new EventEmitter();
  let active = true;
  observeRenderer(
    renderer as WebContents,
    () => active,
    (...args) => events.push(args),
  );
  renderer.emit('render-process-gone', {}, { reason: 'clean-exit' });
  renderer.emit('unresponsive');
  renderer.emit('unresponsive');
  renderer.emit('responsive');
  renderer.emit('unresponsive');
  renderer.emit(
    'render-process-gone',
    {},
    { reason: 'crashed', exitCode: 123, message: 'private' },
  );
  renderer.emit('render-process-gone', {}, { reason: 'unknown /private' });
  active = false;
  renderer.emit('unresponsive');
  renderer.emit('render-process-gone', {}, { reason: 'killed' });
  expect(events).toEqual([
    ['renderer', 'unresponsive'],
    ['renderer', 'unresponsive'],
    ['renderer', 'crashed'],
    ['renderer', 'unexpected-exit'],
  ]);
});

describe('desktop process responsiveness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = () => {
    const events: unknown[] = [];
    const sent: unknown[] = [];
    const child = Object.assign(new EventEmitter(), {
      connected: true,
      send: (message: unknown) => sent.push(message),
    });
    let current = true;
    const monitor = observeServer(
      child as unknown as ChildProcess,
      () => current,
      (...args) => events.push(args),
    );
    return {
      child,
      events,
      sent,
      monitor,
      replace: () => {
        current = false;
      },
    };
  };

  it('ignores requested and obsolete exits, startup refusal and duplicate failure signals', () => {
    for (const action of ['stop', 'replace', 'failure']) {
      const { child, events, monitor, replace } = setup();
      if (action === 'stop') monitor.expectStop();
      if (action === 'replace') replace();
      if (action === 'failure') child.emit('message', { type: 'failed', problem: 'private' });
      child.emit('exit', 1, null);
      expect(events).toEqual([]);
    }
    const { child, events } = setup();
    child.emit('error', new Error('/private'));
    child.emit('exit', 1, null);
    expect(events).toEqual([['server', 'launch-failed']]);
  });

  it('records unexpected exits including zero, and resumes after refused shutdown', () => {
    const { child, events, monitor } = setup();
    child.emit('message', { type: 'ready' });
    monitor.expectStop();
    child.emit('message', { type: 'stop-refused' });
    child.emit('exit', null, 'SIGKILL');
    vi.advanceTimersByTime(20000);
    expect(events).toEqual([['server', 'killed']]);
    const other = setup();
    other.child.emit('exit', 0, null);
    expect(other.events).toEqual([['server', 'unexpected-exit']]);
  });

  it('keeps a late normal shutdown quiet but records a crash during failed cleanup', () => {
    const requested = setup();
    requested.monitor.expectStop();
    requested.child.emit('exit', 0, null);
    expect(requested.events).toEqual([]);
    const failed = setup();
    failed.monitor.expectStop();
    failed.child.emit('exit', null, 'SIGSEGV');
    expect(failed.events).toEqual([['server', 'crashed']]);
  });

  it('reports a single stall per outstanding ping and stops probing exited servers', () => {
    const { child, events, sent } = setup();
    vi.advanceTimersByTime(16000);
    expect(sent).toEqual([]);
    child.emit('message', { type: 'ready' });
    vi.advanceTimersByTime(11999);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(60000);
    expect(events).toEqual([['server', 'unresponsive']]);
    expect(sent).toEqual([{ type: 'health-ping' }]);
    child.emit('message', { type: 'health-pong' });
    vi.advanceTimersByTime(12000);
    child.emit('exit', 1, null);
    vi.advanceTimersByTime(20000);
    expect(events).toEqual([
      ['server', 'unresponsive'],
      ['server', 'unresponsive'],
      ['server', 'unexpected-exit'],
    ]);
    expect(sent).toHaveLength(2);
  });

  it('lets a live sidecar detect a stalled main loop independently and ignores late reports', () => {
    const { child, events, replace } = setup();
    const send = (message: unknown) => child.emit('message', message);
    const at = Date.parse(firstEvent.timestamp);
    const peer = watchPeer(send, () => send({ type: 'main-unresponsive', at }));
    child.send = (message) => {
      peer.receive(message);
      return 1;
    };
    send({ type: 'ready' });
    vi.advanceTimersByTime(30000);
    expect(events).toEqual([]);
    child.send = (message) => {
      if ((message as { type: string }).type !== 'health-pong') peer.receive(message);
      return 1;
    };
    vi.advanceTimersByTime(12000);
    expect(events).toEqual([['main', 'unresponsive', at]]);
    replace();
    send({ type: 'main-unresponsive', at: at + 1 });
    expect(events).not.toContainEqual(['main', 'unresponsive', at + 1]);
    peer.dispose();
    child.emit('exit', 0, null);
  });
});
