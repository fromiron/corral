import assert from 'node:assert/strict';
import { ApiError } from '@corral/client';
import type {
  TerminalAck,
  TerminalList,
  TerminalStreamMessage,
  TerminalView,
} from '@corral/contracts';
import { Gate } from '@corral/testkit';
import type { Terminal } from '@xterm/xterm';
import { expect, it, vi } from 'vitest';
import { type TerminalClient, terminalStore } from './store.ts';
import type { XtermRuntime } from './xterm.ts';

const target = {
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 1,
};
function terminal(): TerminalView {
  return {
    terminalId: 'terminal',
    target,
    generation: 'process',
    shellId: 'bash',
    state: 'running',
    initialCols: 80,
    initialRows: 24,
    cols: 80,
    rows: 24,
    lastSequence: 0,
    replayAvailable: true,
    controllerGeneration: 1,
    controller: { attachmentId: 'attachment', generation: 1, acceptedSequence: 0 },
    exitCode: null,
    error: null,
    foreground: 'idle',
  };
}
function setup(options: { wait?: (ms: number) => Promise<void> } = {}) {
  let current = terminal();
  let handler: (message: TerminalStreamMessage) => void | Promise<void> = () => {};
  let broken: (error: unknown) => void = () => {};
  const callbacks: (() => void)[] = [];
  const write = vi.fn((_data: string, callback: () => void) => callbacks.push(callback));
  const resize = vi.fn();
  let selectionChanged = () => {};
  const selection = {
    text: 'selected 한글',
    range: { start: { x: 0, y: 2 }, end: { x: 8, y: 2 } },
  };
  const select = vi.fn();
  const runtime = {
    terminal: {
      write,
      resize,
      options: {},
      cols: 80,
      rows: 24,
      attachCustomKeyEventHandler: vi.fn(),
      hasSelection: () => Boolean(selection.text),
      getSelection: () => selection.text,
      getSelectionPosition: () => (selection.text ? selection.range : undefined),
      onSelectionChange: (listener: () => void) => {
        selectionChanged = listener;
        return { dispose: vi.fn() };
      },
      buffer: { active: { type: 'normal', length: 24 } },
      select,
      scrollToLine: vi.fn(),
      focus: vi.fn(),
    } as unknown as Terminal,
    host: { remove: vi.fn() },
    fit: { proposeDimensions: () => undefined },
    dispose: vi.fn(),
  } as unknown as XtermRuntime;
  const client = {
    list: vi.fn(
      async (): Promise<TerminalList> => ({
        target,
        available: true,
        reason: null,
        shells: [{ id: 'bash', label: 'Bash' }],
        terminals: [current],
      }),
    ),
    read: vi.fn(async () => current),
    create: vi.fn<TerminalClient['create']>(async () => current),
    control: vi.fn(async (_session, _id, command) => {
      current = {
        ...current,
        controllerGeneration: current.controllerGeneration + 1,
        controller:
          command.action === 'release'
            ? null
            : {
                attachmentId: command.attachmentId,
                generation: current.controllerGeneration + 1,
                acceptedSequence: 0,
              },
      };
      return current;
    }),
    input: vi.fn(
      async (_session, _id, frame): Promise<TerminalAck> => ({
        generation: current.generation,
        controllerGeneration: frame.controllerGeneration,
        acceptedSequence: frame.sequence,
      }),
    ),
    resize: vi.fn(
      async (_session, _id, frame): Promise<TerminalAck> => ({
        generation: current.generation,
        controllerGeneration: frame.controllerGeneration,
        acceptedSequence: frame.sequence,
      }),
    ),
    stop: vi.fn(async () => ({ ...current, state: 'exited' as const })),
    subscribe: vi.fn((_session, _id, _cursor, handlers) => {
      handler = handlers.onEvent;
      broken = handlers.onError;
      return vi.fn();
    }),
  } satisfies TerminalClient;
  const store = terminalStore(client, {
    ...options,
    attachmentId: 'attachment',
    newOperationId: () => 'new_terminal',
    createRuntime: async () => runtime,
  });
  const container = Object.assign(new EventTarget(), {
    append: vi.fn(),
    focus: vi.fn(),
  }) as unknown as HTMLElement;
  return {
    store,
    client,
    runtime,
    callbacks,
    selection,
    selectionChanged: () => selectionChanged(),
    select,
    write,
    resize,
    container,
    emit: (event: TerminalStreamMessage) => handler(event),
    breakStream: (error: unknown) => broken(error),
    setCurrent: (value: TerminalView) => {
      current = value;
    },
  };
}

it('advances replay only after xterm applies output and preserves the model across detach', async () => {
  const f = setup();
  await f.store.refresh('session');
  const detach = await f.store.mount('terminal', f.container, 'Terminal');
  const writing = f.emit({ type: 'output', generation: 'process', sequence: 1, data: '\u001b[31' });
  expect(f.store.getState().terminals.terminal?.appliedSequence).toBe(0);
  await Promise.resolve();
  const reconnect = f.store.reconnect('terminal');
  expect(f.client.subscribe).toHaveBeenCalledTimes(1);
  const applied = f.callbacks.shift();
  assert(applied);
  applied();
  await writing;
  await reconnect;
  expect(f.store.getState().terminals.terminal?.appliedSequence).toBe(1);
  detach();
  await f.store.mount('terminal', f.container, 'Terminal');
  expect(f.runtime.dispose).not.toHaveBeenCalled();
  expect(f.client.subscribe).toHaveBeenCalledTimes(2);
  expect(f.client.subscribe.mock.calls.at(-1)?.[2]).toEqual({ generation: 'process', after: 1 });
  f.store.dispose();
});

it('serializes input and coalesced resize, then drops queued input after a lost acknowledgement', async () => {
  const f = setup();
  const gate = new Gate();
  f.client.input.mockImplementationOnce(async () => {
    await gate.wait();
    throw new Error('disconnected');
  });
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  await f.emit({ type: 'status', terminal: terminal() });
  f.store.sendInput('terminal', 'first');
  f.store.sendInput('terminal', 'never replay');
  f.store.resize('terminal', 100, 30);
  f.store.resize('terminal', 120, 40);
  expect(f.client.input).toHaveBeenCalledTimes(1);
  expect(f.client.resize).not.toHaveBeenCalled();
  gate.open();
  await vi.waitFor(() => expect(f.store.getState().terminals.terminal?.inputUnknown).toBe(true), {
    timeout: 5000,
  });
  await f.store.checkInput('terminal');
  expect(f.store.getState().terminals.terminal?.inputUnknown).toBe(true);
  await f.store.claim('terminal', true);
  expect(f.store.getState().terminals.terminal?.inputUnknown).toBe(false);
  expect(f.client.input).toHaveBeenCalledTimes(1);
  f.store.sendInput('terminal', 'new');
  await vi.waitFor(() => expect(f.client.input).toHaveBeenCalledTimes(2), { timeout: 5000 });
  expect(f.client.input.mock.calls[1]?.[2]).toMatchObject({
    sequence: 1,
    controllerGeneration: 2,
    data: 'new',
  });
  f.store.dispose();
});

it('refuses fresh replay after overflow and rejects oversized paste without sending a partial command', async () => {
  const f = setup();
  f.setCurrent({ ...terminal(), replayAvailable: false, lastSequence: 40 });
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  expect(f.client.subscribe).not.toHaveBeenCalled();
  expect(f.store.getState().terminals.terminal?.connection).toBe('unavailable');
  f.store.sendInput('terminal', '한'.repeat(30_000));
  expect(f.client.input).not.toHaveBeenCalled();
  f.store.dispose();
});

it('preserves Unicode across bounded frames and uses one sequence for input and the latest resize', async () => {
  const f = setup();
  const gate = new Gate();
  f.client.input.mockImplementationOnce(async (_session, _id, frame) => {
    await gate.wait();
    return {
      generation: 'process',
      controllerGeneration: frame.controllerGeneration,
      acceptedSequence: frame.sequence,
    };
  });
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  await f.emit({ type: 'status', terminal: terminal() });
  const text = '한😀'.repeat(3000);
  f.store.sendInput('terminal', text);
  f.store.resize('terminal', 100, 30);
  f.store.resize('terminal', 120, 40);
  expect(f.client.input).toHaveBeenCalledTimes(1);
  gate.open();
  await vi.waitFor(() => expect(f.client.resize).toHaveBeenCalledTimes(1), { timeout: 5000 });
  const frames = f.client.input.mock.calls.map((call) => call[2]);
  expect(frames.map((frame) => frame.data).join('')).toBe(text);
  expect(frames.every((frame) => Buffer.byteLength(frame.data) <= 16 * 1024)).toBe(true);
  expect(f.client.resize.mock.calls[0]?.[2]).toMatchObject({
    cols: 120,
    rows: 40,
    sequence: frames.length + 1,
  });
  const count = frames.length;
  f.store.sendInput('terminal', '한'.repeat(30_000));
  expect(f.client.input).toHaveBeenCalledTimes(count);
  expect(f.store.getState().terminals.terminal?.inputOverflow).toBe(true);
  f.store.dispose();
});

it('an older detached pane cannot remove the host from its newer mount', async () => {
  const f = setup();
  await f.store.refresh('session');
  const first = await f.store.mount('terminal', f.container, 'Terminal');
  const second = await f.store.mount('terminal', f.container, 'Terminal');
  first();
  expect(f.runtime.host.remove).not.toHaveBeenCalled();
  second();
  expect(f.runtime.host.remove).toHaveBeenCalledTimes(1);
  f.store.dispose();
});

it('closes an ended stream only after its final output has been applied', async () => {
  const f = setup();
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  const close = f.client.subscribe.mock.results[0]?.value;
  await f.emit({ type: 'status', terminal: { ...terminal(), state: 'exited', lastSequence: 1 } });
  expect(close).not.toHaveBeenCalled();
  const writing = f.emit({ type: 'output', generation: 'process', sequence: 1, data: 'finished' });
  await Promise.resolve();
  expect(close).not.toHaveBeenCalled();
  const applied = f.callbacks.shift();
  assert(applied);
  applied();
  await writing;
  expect(close).toHaveBeenCalledTimes(1);
  await f.store.mount('terminal', f.container, 'Terminal');
  expect(f.client.subscribe).toHaveBeenCalledTimes(1);
  f.store.dispose();
});

it.each([new Error('ack lost'), new ApiError(409, 'REQUEST_OUTCOME_UNKNOWN', 'ack unknown')])(
  'recovers unknown creation with its original identity: %s',
  async (error) => {
    const f = setup();
    f.client.create.mockRejectedValueOnce(error);
    f.client.read.mockRejectedValueOnce(new ApiError(404, 'TARGET_NOT_FOUND', 'missing'));
    await f.store.refresh('session');
    await f.store.create('session', 'bash');
    expect(f.store.getState().sessions.session?.pendingCreate?.operationId).toBe('new_terminal');
    await f.store.retryCreate('session');
    expect(f.client.create).toHaveBeenCalledTimes(1);
    await f.store.checkCreate('session');
    expect(f.store.getState().sessions.session?.canRetryCreate).toBe(true);
    await f.store.retryCreate('session');
    expect(f.client.create).toHaveBeenCalledTimes(2);
    expect(f.client.create.mock.calls[1]?.[1]).toEqual(f.client.create.mock.calls[0]?.[1]);
    f.store.dispose();
  },
);

it('captures only the explicit selection after its pending output is applied', async () => {
  const f = setup();
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  const writing = f.emit({ type: 'output', generation: 'process', sequence: 1, data: 'output' });
  const captured = f.store.captureSelection('terminal');
  let completed = false;
  void captured.then(() => {
    completed = true;
  });
  await Promise.resolve();
  expect(completed).toBe(false);
  const applied = f.callbacks.shift();
  assert(applied);
  applied();
  await writing;
  const result = await captured;
  expect(result).toEqual({
    text: 'selected 한글',
    provenance: {
      kind: 'terminal',
      target,
      terminalId: 'terminal',
      generation: 'process',
      outputSequence: 1,
      buffer: 'normal',
      cols: 80,
      rows: 24,
      range: { startRow: 2, startColumn: 0, endRow: 2, endColumn: 8 },
    },
  });
  assert(result);
  expect(f.store.inspectSelection(result.provenance)).toBe('current');
  expect(
    f.store.inspectSelection({
      ...result.provenance,
      range: { startRow: 10_000, startColumn: 0, endRow: 10_000, endColumn: 8 },
    }),
  ).toBe('unavailable');
  expect(await f.store.revealSelection(result.provenance)).toBe(true);
  expect(f.select).toHaveBeenCalledWith(0, 2, 8);
  f.store.dispose();
});

it('does not reinterpret an old range after output or another target changes', async () => {
  const f = setup();
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  const result = await f.store.captureSelection('terminal');
  assert(result);
  await f.emit({ type: 'resize', generation: 'process', sequence: 1, cols: 100, rows: 30 });
  expect(f.store.inspectSelection(result.provenance)).toBe('stale');
  expect(await f.store.revealSelection(result.provenance)).toBe(false);
  expect(f.select).not.toHaveBeenCalled();
  expect(
    f.store.inspectSelection({ ...result.provenance, target: { ...target, hostId: 'other' } }),
  ).toBe('unavailable');
  f.store.dispose();
});

it('keeps only selection availability in state and refuses an oversized selection without truncating', async () => {
  const f = setup();
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  expect(f.store.getState().terminals.terminal?.hasSelection).toBe(true);
  expect(JSON.stringify(f.store.getState())).not.toContain('selected 한글');
  f.selection.text = '';
  f.selectionChanged();
  expect(f.store.getState().terminals.terminal?.hasSelection).toBe(false);
  expect(await f.store.captureSelection('terminal')).toBeNull();
  f.selection.text = '한'.repeat(30_000);
  await expect(f.store.captureSelection('terminal')).rejects.toThrow('64 KiB');
  expect(f.selection.text.length).toBe(30_000);
  f.store.dispose();
});

it('a confirmed admission refusal does not leave an unknown creation to recover', async () => {
  const f = setup();
  f.client.create.mockRejectedValueOnce(
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'working copy writer run_1 has not released ownership'),
  );
  await f.store.refresh('session');
  await f.store.create('session', 'bash');
  expect(f.store.getState().sessions.session?.pendingCreate).toBeNull();
  expect(f.store.getState().sessions.session?.error).toContain('writer');
  await f.store.create('session', 'bash');
  expect(f.client.create).toHaveBeenCalledTimes(2);
  f.store.dispose();
});

it('an explicit recovery stop keeps the full current target and terminal generation', async () => {
  const f = setup();
  const current: TerminalView = {
    ...terminal(),
    state: 'uncertain',
    generation: 'recovery-generation',
    target: { ...target, copyGeneration: 2 },
    diagnostic: { phase: 'recovery', code: 'host_restart_required' },
  };
  f.setCurrent(current);
  await f.store.refresh('session');
  expect(f.client.stop).not.toHaveBeenCalled();
  await f.store.stop(current.terminalId);
  expect(f.client.stop).toHaveBeenCalledExactlyOnceWith('session', current.terminalId, {
    target: current.target,
    generation: current.generation,
  });
  f.store.dispose();
});

it('keeps a rate-limited frame and later input in order until Retry-After, then accepts more input', async () => {
  const resume = new Gate();
  const wait = vi.fn(async (_ms: number) => resume.wait());
  const f = setup({ wait });
  f.client.input.mockRejectedValueOnce(
    new ApiError(429, 'LIMIT_REACHED', 'too fast', { retryAfterMs: 1500 }),
  );
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  await f.emit({ type: 'status', terminal: terminal() });
  f.store.sendInput('terminal', 'first');
  await vi.waitFor(() => expect(wait).toHaveBeenCalledWith(1500));
  f.store.sendInput('terminal', '한');
  f.store.sendInput('terminal', '😀');
  expect(f.store.getState().terminals.terminal?.inputUnknown).toBe(false);
  expect(f.store.getState().terminals.terminal?.rateLimited).toBe(true);
  expect(f.client.input).toHaveBeenCalledTimes(1);
  resume.open();
  await vi.waitFor(() => expect(f.client.input).toHaveBeenCalledTimes(2));
  expect(f.client.input.mock.calls[1]?.[2]).toMatchObject({ sequence: 1, data: 'first한😀' });
  await vi.waitFor(() => expect(f.store.getState().terminals.terminal?.rateLimited).toBe(false));
  f.store.sendInput('terminal', '\r');
  await vi.waitFor(() => expect(f.client.input).toHaveBeenCalledTimes(3));
  expect(f.client.input.mock.calls[2]?.[2]).toMatchObject({ sequence: 2, data: '\r' });
  f.store.dispose();
});

it.each(['stop', 'takeover', 'generation', 'dispose'] as const)(
  'does not resend a throttled frame after %s',
  async (action) => {
    const resume = new Gate();
    const wait = vi.fn(async () => resume.wait());
    const f = setup({ wait });
    f.client.input.mockRejectedValueOnce(new ApiError(429, 'LIMIT_REACHED', 'too fast'));
    await f.store.refresh('session');
    await f.store.mount('terminal', f.container, 'Terminal');
    await f.emit({ type: 'status', terminal: terminal() });
    f.store.sendInput('terminal', 'not-again');
    await vi.waitFor(() => expect(wait).toHaveBeenCalled());
    if (action === 'stop') await f.store.stop('terminal');
    if (action === 'takeover') await f.store.claim('terminal', true);
    if (action === 'generation') {
      f.setCurrent({ ...terminal(), generation: 'replacement' });
      await f.store.refresh('session');
    }
    if (action === 'dispose') f.store.dispose();
    resume.open();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.client.input).toHaveBeenCalledTimes(1);
    f.store.dispose();
  },
);

it('merges adjacent pending input within frame bounds without crossing a resize', async () => {
  const resume = new Gate();
  const f = setup();
  f.client.input.mockImplementationOnce(async (_session, _id, frame) => {
    await resume.wait();
    return {
      generation: 'process',
      controllerGeneration: frame.controllerGeneration,
      acceptedSequence: frame.sequence,
    };
  });
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  await f.emit({ type: 'status', terminal: terminal() });
  f.store.sendInput('terminal', 'a');
  f.store.sendInput('terminal', 'b');
  f.store.sendInput('terminal', 'c');
  f.store.resize('terminal', 100, 30);
  f.store.sendInput('terminal', 'd');
  f.store.sendInput('terminal', 'e');
  resume.open();
  await vi.waitFor(() =>
    expect(f.store.getState().terminals.terminal?.terminal.controller?.acceptedSequence).toBe(4),
  );
  expect(f.client.input.mock.calls.map((call) => call[2].data)).toEqual(['a', 'bc', 'de']);
  expect(f.client.resize.mock.calls[0]?.[2].sequence).toBe(3);
  f.store.dispose();
});

it('drops a throttled frame when an incoming status changes the controller generation for the same view', async () => {
  const resume = new Gate();
  const wait = vi.fn(async () => resume.wait());
  const f = setup({ wait });
  f.client.input.mockRejectedValueOnce(new ApiError(429, 'LIMIT_REACHED', 'too fast'));
  await f.store.refresh('session');
  await f.store.mount('terminal', f.container, 'Terminal');
  await f.emit({ type: 'status', terminal: terminal() });
  f.store.sendInput('terminal', 'old-owner-input');
  await vi.waitFor(() => expect(wait).toHaveBeenCalled());
  await f.emit({
    type: 'status',
    terminal: {
      ...terminal(),
      controllerGeneration: 2,
      controller: { attachmentId: 'attachment', generation: 2, acceptedSequence: 0 },
    },
  });
  resume.open();
  await Promise.resolve();
  await Promise.resolve();
  expect(f.client.input).toHaveBeenCalledTimes(1);
  expect(f.store.getState().terminals.terminal?.rateLimited).toBe(false);
  f.store.dispose();
});

it('keeps the bottom dock’s key from the shell, and passes every other key on', async () => {
  const f = setup();
  await f.store.refresh('session');
  const detach = await f.store.mount('terminal', f.container, 'Terminal');
  const attach = f.runtime.terminal.attachCustomKeyEventHandler as unknown as ReturnType<
    typeof vi.fn
  >;
  const handle = attach.mock.calls.at(-1)?.[0] as (event: KeyboardEvent) => boolean;
  const key = (init: Partial<KeyboardEvent>) =>
    ({
      type: 'keydown',
      code: '',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 0,
      preventDefault: () => {},
      ...init,
    }) as unknown as KeyboardEvent;
  // Mod+J toggles the dock; xterm must not turn it into a line feed for the shell.
  expect(handle(key({ key: 'j', code: 'KeyJ', ctrlKey: true }))).toBe(false);
  expect(handle(key({ key: 'j', code: 'KeyJ' }))).toBe(true);
  expect(handle(key({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(true);
  detach();
  f.store.dispose();
});

it("reads a terminal's foreground afresh when asked, and says unknown when the read fails, never the value held before", async () => {
  const f = setup();
  await f.store.refresh('session');
  // Held from the list: idle. A command started since.
  f.setCurrent({ ...terminal(), foreground: 'busy' });
  expect(await f.store.readForeground('terminal')).toBe('busy');
  expect(f.client.read).toHaveBeenCalledExactlyOnceWith('session', 'terminal');
  f.setCurrent({ ...terminal(), foreground: 'idle' });
  f.client.read.mockRejectedValueOnce(new Error('gone'));
  expect(await f.store.readForeground('terminal')).toBe('unknown');
  // A terminal the store does not hold is not read.
  expect(await f.store.readForeground('other')).toBe('unknown');
  expect(f.client.read).toHaveBeenCalledTimes(2);
  f.store.dispose();
});

it('uses the most recently focused live shell in the requested session', async () => {
  const f = setup();
  const first = terminal(),
    second = { ...first, terminalId: 'second' };
  const list = await f.client.list();
  f.client.list.mockResolvedValue({ ...list, terminals: [first, second] });
  await f.store.refresh('session');
  const other = Object.assign(new EventTarget(), { append: vi.fn() }) as unknown as HTMLElement;
  const stopFirst = await f.store.mount(first.terminalId, f.container, 'First');
  const stopSecond = await f.store.mount(second.terminalId, other, 'Second');
  try {
    other.dispatchEvent(new Event('focusin'));
    expect(f.store.mostRecentLive('session')).toBe('second');
    f.container.dispatchEvent(new Event('focusin'));
    expect(f.store.mostRecentLive('session')).toBe('terminal');
    expect(f.store.mostRecentLive('another')).toBeUndefined();
    f.client.list.mockResolvedValue({
      ...list,
      terminals: [{ ...first, state: 'exited' }, second],
    });
    await f.store.refresh('session');
    expect(f.store.mostRecentLive('session')).toBe('second');
  } finally {
    stopFirst();
    stopSecond();
    f.store.dispose();
  }
});

it.each(['busy', 'unknown'] as const)(
  'stages GitHub login in an addressed shell and refreshes the PR after Enter with %s foreground',
  async (foreground) => {
    const { openGitHubLogin } = await import('../pullRequestData.ts');
    const f = setup();
    const open = vi.fn();
    const finished = vi.fn();
    const refresh = vi.fn<() => Promise<'none' | 'read_failed'>>(async () => 'none');
    if (foreground === 'unknown') refresh.mockResolvedValueOnce('read_failed');
    vi.useFakeTimers();
    try {
      expect(await openGitHubLogin(f.store, 'session', open, refresh, finished)).toBe('terminal');
      expect(f.client.create).toHaveBeenCalledWith(
        'session',
        expect.objectContaining({ shellId: 'bash', target }),
      );
      expect(open).toHaveBeenCalledWith('terminal');
      expect(f.client.input).not.toHaveBeenCalled();
      await f.store.mount('terminal', f.container, 'Terminal');
      await f.emit({ type: 'status', terminal: terminal() });
      expect(f.client.input.mock.calls.map((call) => call[2].data)).toEqual(['gh auth login']);
      await vi.advanceTimersByTimeAsync(6000);
      expect(refresh).not.toHaveBeenCalled();
      f.setCurrent({ ...terminal(), foreground });
      f.store.sendInput('terminal', '\r');
      await vi.advanceTimersByTimeAsync(1500);
      f.setCurrent(terminal());
      await vi.advanceTimersByTimeAsync(7000);
      expect(refresh).toHaveBeenCalledTimes(foreground === 'unknown' ? 2 : 1);
      expect(finished).toHaveBeenCalledTimes(1);
      expect(f.client.input.mock.calls.map((call) => call[2].data)).toEqual([
        'gh auth login',
        '\r',
      ]);
      expect(f.client.stop).not.toHaveBeenCalled();
    } finally {
      f.store.dispose();
      vi.useRealTimers();
    }
  },
);

it('preserves an unconfirmed GitHub login terminal creation without resubmitting or writing to another shell', async () => {
  const { openGitHubLogin } = await import('../pullRequestData.ts');
  const f = setup();
  f.client.create.mockRejectedValueOnce(new Error('response lost'));
  const open = vi.fn();
  try {
    expect(await openGitHubLogin(f.store, 'session', open, vi.fn())).toBeNull();
    expect(await openGitHubLogin(f.store, 'session', open, vi.fn())).toBeNull();
    expect(f.client.create).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(f.client.input).not.toHaveBeenCalled();
    expect(f.store.getState().sessions.session?.pendingCreate?.operationId).toBe('new_terminal');
  } finally {
    f.store.dispose();
  }
});

it('resumes a broken stream by itself after 10 s, when back online or focused, from the last applied output', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  try {
    const f = setup();
    await f.store.refresh('session');
    await f.store.mount('terminal', f.container, 'Terminal');
    const writing = f.emit({ type: 'output', generation: 'process', sequence: 1, data: 'ok' });
    await Promise.resolve();
    f.callbacks.shift()?.();
    await writing;
    const cursors = () => f.client.subscribe.mock.calls.map((call) => call[2]);
    expect(cursors()).toEqual([{ generation: 'process', after: 0 }]);
    f.breakStream(new Error('lost'));
    expect(f.store.getState().terminals.terminal?.connection).toBe('disconnected');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(cursors()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(cursors().at(-1)).toEqual({ generation: 'process', after: 1 });
    f.breakStream(new Error('lost again'));
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(cursors()).toHaveLength(3);
    f.breakStream(new Error('lost once more'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(cursors()).toHaveLength(4);
    // The timers of the breaks the person's return already answered start nothing more.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cursors()).toHaveLength(4);
    expect(f.runtime.dispose).not.toHaveBeenCalled();
    expect(f.client.input).not.toHaveBeenCalled();
    f.store.dispose();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
