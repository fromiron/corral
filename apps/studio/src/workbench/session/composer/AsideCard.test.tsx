// @vitest-environment jsdom
import type { TextAttachment } from '@corral/contracts';
import { emptyProjection } from '@corral/core';
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { type Aside, AsideCard, useAside } from './AsideCard.tsx';

const fixture = vi.hoisted(() => ({
  transport: {
    startExplain: vi.fn(),
    getSnapshot: vi.fn(),
    subscribe: vi.fn(),
    getConversationTurn: vi.fn(),
    getArtifactText: vi.fn(),
  },
  cancelled: [] as string[],
  refuseCancel: false,
  deferCancel: null as (() => Promise<void>) | null,
  pendingCommands: [] as string[],
}));
const transport = fixture.transport;
vi.mock('../../../services.tsx', () => ({
  useServices: () => ({
    mode: 'server',
    transport: fixture.transport,
    runFor: (runId: string) => ({
      getState: () => ({
        runId,
        pendingCommandIds: fixture.pendingCommands,
        open: async () => {},
        sendCommand: async () => {
          fixture.cancelled.push(runId);
          fixture.pendingCommands.push(`cancel-${runId}`);
          try {
            await fixture.deferCancel?.();
          } finally {
            fixture.pendingCommands.pop();
          }
          return fixture.refuseCancel
            ? { status: 'rejected', error: { code: 'TARGET_TERMINAL', message: 'no' } }
            : { status: 'accepted', error: null };
        },
      }),
    }),
  }),
}));
vi.mock('use-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: () => '', number: (value: number) => String(value) }),
  useLocale: () => 'en',
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  fixture.cancelled.length = 0;
  fixture.refuseCancel = false;
  fixture.deferCancel = null;
  fixture.pendingCommands.length = 0;
});

const started = (throughRunId: string, turns: number) =>
  transport.subscribe.mockImplementation(
    (_runId: string, _after: number, handlers: { onEvent(event: unknown): void }) => {
      handlers.onEvent({
        type: 'run.started',
        payload: {
          conversation: {
            throughRunId,
            turns: Array.from({ length: turns }, (_, index) => ({
              runId: `run-${index}`,
              artifactVersionId: null,
            })),
            omittedTurns: 0,
            contextHash: 'a'.repeat(64),
          },
        },
      });
      return () => {};
    },
  );

async function mountAside() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let aside: Aside | null = null;
  function Harness() {
    const input = useRef<HTMLTextAreaElement>(null);
    aside = useAside({
      sessionId: 'session',
      modelProfile: 'shared',
      mode: 'live',
      runNumber: (runId) => (runId === 'run-through' ? 5 : null),
    });
    return (
      <>
        <textarea ref={input} aria-label="main" />
        <AsideCard aside={aside} modelLabel="Model A" inputRef={input} onCite={() => true} />
      </>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<Harness />));
  return {
    container,
    aside: () => aside as unknown as Aside,
    dispose: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it.each([
  { key: 'Enter', keyCode: 229 },
  { key: 'Escape', isComposing: true },
  { key: 'Enter', repeat: true },
  { key: 'Escape', repeat: true },
  { key: 'Enter', composition: true },
  { key: 'Escape', composition: true },
])('keeps the question and focus through IME and repeated keys %o', async (init) => {
  const view = await mountAside();
  try {
    await act(async () => view.aside().setState({ phase: 'asking', draft: '질문' }));
    const field = view.container.querySelector<HTMLTextAreaElement>('[aria-label="question"]')!;
    expect(document.activeElement).toBe(field);
    await act(async () => {
      if ('composition' in init)
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      field.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      );
      if ('composition' in init)
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    expect(transport.startExplain).not.toHaveBeenCalled();
    expect(view.aside().state).toEqual({ phase: 'asking', draft: '질문' });
    expect(document.activeElement).toBe(field);
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(view.aside().state).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector('[aria-label="main"]'));
  } finally {
    await view.dispose();
  }
});

it.each(['Enter', 'Escape'])(
  'ignores the %s key that Chromium replays after Hangul composition ends',
  async (key) => {
    const view = await mountAside();
    try {
      await act(async () => view.aside().setState({ phase: 'asking', draft: '질문' }));
      const field = view.container.querySelector<HTMLTextAreaElement>('[aria-label="question"]')!;
      await act(async () => {
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        const ime = new KeyboardEvent('keydown', {
          key: 'Process',
          code: key,
          keyCode: 229,
          isComposing: true,
          bubbles: true,
        });
        const replay = new KeyboardEvent('keydown', {
          key,
          code: key,
          bubbles: true,
          cancelable: true,
        });
        for (const event of [ime, replay])
          Object.defineProperty(event, 'timeStamp', { value: 100 });
        field.dispatchEvent(ime);
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        field.dispatchEvent(replay);
        expect(replay.defaultPrevented).toBe(true);
      });
      expect(transport.startExplain).not.toHaveBeenCalled();
      expect(view.aside().state).toEqual({ phase: 'asking', draft: '질문' });
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(view.aside().state).toBeNull();
    } finally {
      await view.dispose();
    }
  },
);

it('submits once on Enter and returns focus only after closing succeeds', async () => {
  transport.startExplain.mockResolvedValue({ runId: 'run-a' });
  transport.getSnapshot.mockResolvedValue(running('run-a'));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    await act(async () => view.aside().setState({ phase: 'asking', draft: '질문' }));
    const field = view.container.querySelector<HTMLTextAreaElement>('[aria-label="question"]')!;
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(transport.startExplain).toHaveBeenCalledTimes(1);
    const close = view.container.querySelector<HTMLButtonElement>('[aria-label="close"]')!;
    fixture.refuseCancel = true;
    close.focus();
    await act(async () => close.click());
    expect(document.activeElement).toBe(close);
    expect(view.aside().state).not.toBeNull();
    fixture.refuseCancel = false;
    await act(async () => close.click());
    expect(view.aside().state).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector('[aria-label="main"]'));
  } finally {
    await view.dispose();
  }
});
function running(runId: string) {
  const projection = emptyProjection(runId);
  projection.status = 'running';
  return { projection, seq: 1 };
}

it('answers read-only and cites only what the person chose, as a reply of the aside run', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const projection = emptyProjection('aside-run');
  projection.status = 'succeeded';
  projection.executions = {
    exec: { modelCallIds: ['call-1'] },
  } as unknown as typeof projection.executions;
  transport.startExplain.mockResolvedValue({ runId: 'aside-run' });
  transport.getSnapshot.mockResolvedValue({ projection, seq: 1 });
  transport.getConversationTurn.mockResolvedValue({ answer: 'First part. Second part.' });
  started('run-through', 2);
  const cited: TextAttachment[] = [];
  let aside: Aside | null = null;
  function Harness() {
    const input = useRef<HTMLTextAreaElement>(null);
    aside = useAside({
      sessionId: 'session',
      modelProfile: 'shared',
      mode: 'live',
      runNumber: (runId) => (runId === 'run-through' ? 2 : null),
    });
    return (
      <>
        <AsideCard
          aside={aside}
          modelLabel="Model A"
          inputRef={input}
          onCite={(attachment) => {
            cited.push(attachment);
            return true;
          }}
        />
        <textarea ref={input} />
      </>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => (aside as unknown as Aside).open('요약해 주세요'));
    expect(transport.startExplain).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session', question: '요약해 주세요', aside: true }),
    );
    expect(transport.startExplain.mock.calls[0]?.[0]).not.toHaveProperty('startFrom');
    expect(container.textContent).toContain('readOnly');
    expect(container.textContent).toContain('Model A');
    expect(container.textContent).toContain('basis {"turns":2,"run":2}');
    const body = container.querySelector<HTMLElement>('[data-run-id="aside-run"]');
    expect(body?.dataset.modelCallId).toBe('call-1');
    expect(cited).toHaveLength(0);
    const citeButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'cite',
    );
    await act(async () => citeButton?.click());
    expect(cited[0]?.text).toBe('First part. Second part.');
    expect(cited[0]?.provenance).toMatchObject({
      kind: 'reply',
      runId: 'aside-run',
      modelCallId: 'call-1',
      start: 0,
      end: 24,
    });
    const walker = document.createTreeWalker(body as HTMLElement, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode() as Text;
    const range = document.createRange();
    range.setStart(text, text.data.indexOf('Second'));
    range.setEnd(text, text.data.indexOf('Second') + 'Second part'.length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    await act(async () => citeButton?.click());
    expect(cited[1]?.text).toBe('Second part');
    expect(cited[1]?.provenance).toMatchObject({ kind: 'reply', runId: 'aside-run' });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('a second aside stops the first one still running', async () => {
  transport.startExplain
    .mockResolvedValueOnce({ runId: 'run-a' })
    .mockResolvedValueOnce({ runId: 'run-b' });
  transport.getSnapshot.mockImplementation(async (runId: string) => running(runId));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    await act(async () => void view.aside().open('first'));
    expect(fixture.cancelled).toEqual([]);
    await act(async () => void view.aside().open('second'));
    expect(fixture.cancelled).toEqual(['run-a']);
  } finally {
    await view.dispose();
  }
});

it('keeps the first aside when it cannot be stopped, and says so instead of asking the second', async () => {
  transport.startExplain
    .mockResolvedValueOnce({ runId: 'run-a' })
    .mockResolvedValueOnce({ runId: 'run-b' });
  transport.getSnapshot.mockImplementation(async (runId: string) => running(runId));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    await act(async () => void view.aside().open('first'));
    fixture.refuseCancel = true;
    await act(async () => void view.aside().open('second'));
    expect(fixture.cancelled).toEqual(['run-a']);
    expect(transport.startExplain).toHaveBeenCalledTimes(1);
    expect(view.aside().state).toMatchObject({
      phase: 'waiting',
      runId: 'run-a',
      question: 'first',
      stopFailed: true,
    });
    expect(view.container.textContent).toContain('stopFailed');
  } finally {
    await view.dispose();
  }
});

it('leaves out how far the answer read when the run could not say', async () => {
  const projection = emptyProjection('aside-run');
  projection.status = 'succeeded';
  projection.executions = {
    exec: { modelCallIds: ['call-1'] },
  } as unknown as typeof projection.executions;
  transport.startExplain.mockResolvedValue({ runId: 'aside-run' });
  transport.getSnapshot.mockResolvedValue({ projection, seq: 1 });
  transport.getConversationTurn.mockResolvedValue({ answer: 'An answer.' });
  transport.subscribe.mockImplementation(
    (_runId: string, _after: number, handlers: { onError(error: unknown): void }) => {
      handlers.onError(new Error('stream lost'));
      return () => {};
    },
  );
  const view = await mountAside();
  try {
    await act(async () => void view.aside().open('what changed?'));
    expect(view.aside().state).toMatchObject({ phase: 'answered', basis: null });
    expect(view.container.textContent).toContain('An answer.');
    expect(view.container.textContent).not.toContain('basisNone');
    expect(view.container.textContent).not.toContain('basis {');
  } finally {
    await view.dispose();
  }
});

it('stopping the composer stops the aside it started', async () => {
  transport.startExplain.mockResolvedValueOnce({ runId: 'run-a' });
  transport.getSnapshot.mockImplementation(async (runId: string) => running(runId));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    await act(async () => void view.aside().open('first'));
    await act(async () => view.aside().release());
    expect(fixture.cancelled).toEqual(['run-a']);
  } finally {
    await view.dispose();
  }
});

it('keeps a run it lost track of, so closing still stops it, and says when it could not', async () => {
  transport.startExplain.mockResolvedValueOnce({ runId: 'run-a' });
  transport.getSnapshot.mockRejectedValue(new Error('stream lost'));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    await act(async () => void view.aside().open('first'));
    expect(view.aside().state).toMatchObject({ phase: 'failed', runId: 'run-a' });
    fixture.refuseCancel = true;
    await act(async () => view.aside().close());
    expect(fixture.cancelled).toEqual(['run-a']);
    expect(view.container.textContent).toContain('stopFailed');
    fixture.refuseCancel = false;
    await act(async () => view.aside().close());
    expect(fixture.cancelled).toEqual(['run-a', 'run-a']);
    expect(view.aside().state).toBeNull();
  } finally {
    await view.dispose();
  }
});

it('waits for an in-flight start before starting a replacement aside, and keeps run A if cancel is refused', async () => {
  let resolveA: (value: { runId: string }) => void = () => {};
  transport.startExplain
    .mockImplementationOnce(
      () =>
        new Promise<{ runId: string }>((resolve) => {
          resolveA = resolve;
        }),
    )
    .mockResolvedValueOnce({ runId: 'run-b' });
  transport.getSnapshot.mockImplementation(async (runId: string) => running(runId));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    fixture.refuseCancel = true;
    await act(async () => {
      void view.aside().open('first');
      void view.aside().open('second');
    });
    expect(transport.startExplain).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveA({ runId: 'run-a' });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fixture.cancelled).toEqual(['run-a']);
    expect(transport.startExplain).toHaveBeenCalledTimes(1);
    expect(view.aside().state).toMatchObject({
      phase: 'waiting',
      runId: 'run-a',
      question: 'first',
      stopFailed: true,
    });
  } finally {
    await view.dispose();
  }
});

it('does not start a replacement aside while stop cancellation is pending and then refused', async () => {
  let finishCancel: () => void = () => {};
  transport.startExplain
    .mockResolvedValueOnce({ runId: 'run-a' })
    .mockResolvedValueOnce({ runId: 'run-b' });
  transport.getSnapshot.mockImplementation(async (runId: string) => running(runId));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  try {
    await act(async () => void view.aside().open('first'));
    fixture.refuseCancel = true;
    fixture.deferCancel = () =>
      new Promise<void>((resolve) => {
        finishCancel = resolve;
      });
    await act(async () => {
      void view.aside().stop();
      void view.aside().open('second');
    });
    expect(transport.startExplain).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishCancel();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fixture.cancelled).toEqual(['run-a']);
    expect(transport.startExplain).toHaveBeenCalledTimes(1);
    expect(view.aside().state).toMatchObject({
      phase: 'waiting',
      runId: 'run-a',
      question: 'first',
      stopFailed: true,
    });
  } finally {
    await view.dispose();
  }
});

it('drops a queued replacement aside when the composer unmounts before the first start resolves', async () => {
  let resolveA: (value: { runId: string }) => void = () => {};
  transport.startExplain
    .mockImplementationOnce(
      () =>
        new Promise<{ runId: string }>((resolve) => {
          resolveA = resolve;
        }),
    )
    .mockResolvedValueOnce({ runId: 'run-b' });
  transport.getSnapshot.mockImplementation(async (runId: string) => running(runId));
  transport.subscribe.mockImplementation(() => () => {});
  const view = await mountAside();
  await act(async () => {
    void view.aside().open('first');
    void view.aside().open('second');
  });
  await act(async () => view.aside().release());
  await view.dispose();
  await act(async () => {
    resolveA({ runId: 'run-a' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(fixture.cancelled).toEqual(['run-a']);
  expect(transport.startExplain).toHaveBeenCalledTimes(1);
});
