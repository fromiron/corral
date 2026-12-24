// @vitest-environment jsdom
import { createTextAttachment, type SessionEntry } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ComposerQueue } from './ComposerQueue.tsx';

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.getAnimations ??= () => [];
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

const entry = (entryId: string, text: string, extra: Partial<SessionEntry> = {}): SessionEntry => ({
  entryId,
  intent: 'queue',
  text,
  state: 'queued',
  createdAt: '2026-11-09T00:00:00Z',
  runId: null,
  executionId: null,
  detail: null,
  ...extra,
});

async function mount(
  queued: SessionEntry[],
  busy = false,
  {
    running = false,
    autoStart = false,
    autoStartShown = true,
  }: { running?: boolean; autoStart?: boolean; autoStartShown?: boolean } = {},
) {
  const handlers = {
    onStart: vi.fn(),
    onEdit: vi.fn(),
    onRemove: vi.fn(),
    onAutoStartChange: vi.fn(),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ComposerQueue queue={{ queued, autoStart, autoStartShown, running, busy, ...handlers }} />
      </IntlProvider>,
    ),
  );
  const buttons = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (button) => button.getAttribute('aria-label') === name || button.textContent === name,
    );
  return { container, handlers, buttons };
}

/** What stands on the row: the panel it opens is hidden while closed. */
const row = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-slot="queue-summary"]')?.parentElement;
const onScreen = (container: HTMLElement, selector: string) =>
  [...container.querySelectorAll<HTMLElement>(selector)].filter(
    (node) => !node.closest('[hidden]'),
  );

async function expand(container: HTMLElement) {
  const button = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  expect(button).toBeTruthy();
  await act(async () => button?.click());
  expect(button?.getAttribute('aria-expanded')).toBe('true');
  return button;
}

it('shows one queued message with immediate controls and keeps auto start in its details', async () => {
  const view = await mount([entry('first', 'Summarize the report')]);
  expect(view.container.textContent).toContain('1 message queued');
  expect(view.container.textContent).toContain('Summarize the report');
  expect(view.buttons(messages.Sessions.startNow)).toHaveLength(1);
  expect(view.buttons('Move queued request to draft: Summarize the report')).toHaveLength(1);
  expect(view.buttons('Remove queued request: Summarize the report')).toHaveLength(1);
  expect(onScreen(view.container, '[role="switch"]')).toHaveLength(0);
  await expand(view.container);
  expect(onScreen(view.container, '[role="switch"]')).toHaveLength(1);
  expect(view.container.textContent).toContain(messages.Sessions.autoStart);
  expect(
    view.container.querySelector(`[title="${messages.Sessions.autoStartHint}"]`),
  ).not.toBeNull();
});

it('previews the next message, expands in saved order without reordering, and returns focus on Escape', async () => {
  const first = entry('first', 'Summarize the report');
  const second = entry('second', 'Then draft the reply', {
    attachments: [createTextAttachment('notes.txt', 'text/plain', 'Keep it short.')],
  });
  const view = await mount([first, second]);
  const region = view.container.querySelector('section');
  expect(region?.getAttribute('aria-label')).toBe(messages.Sessions.queueHeading);
  expect(region?.textContent).toContain('2 messages queued');
  expect(row(view.container)?.textContent).toContain('Next: Summarize the report');
  expect(row(view.container)?.textContent).not.toContain('Then draft the reply');
  expect(onScreen(view.container, '[data-queue-id]')).toHaveLength(0);
  const summary = await expand(view.container);
  const cards = [...view.container.querySelectorAll<HTMLElement>('[data-queue-id]')];
  expect(cards.map((row) => row.dataset.queueId)).toEqual(['first', 'second']);
  expect(cards[0]?.textContent).toContain(first.text);
  expect(cards[1]?.textContent).toContain(second.text);
  expect(view.buttons(messages.Sessions.startNow)).toHaveLength(2);
  for (const card of cards) {
    expect(card.draggable).toBe(false);
    expect(card.style.cursor).not.toBe('grab');
    expect(card.style.touchAction).not.toBe('none');
  }
  const edit = view.buttons('Move queued request to draft: Then draft the reply')[0];
  await act(async () => {
    edit?.focus();
    edit?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.activeElement).toBe(summary);
  expect(summary?.getAttribute('aria-expanded')).toBe('false');
  await vi.waitFor(() => expect(onScreen(view.container, '[data-queue-id]')).toHaveLength(0));
});

it('folds its list when focus returns to the message box, and keeps it for any other control', async () => {
  const view = await mount([entry('first', 'Summarize'), entry('second', 'Then reply')]);
  const summary = await expand(view.container);
  const other = document.body.appendChild(document.createElement('button'));
  const box = document.body.appendChild(document.createElement('textarea'));
  try {
    await act(async () => {
      summary?.focus();
      other.focus();
    });
    expect(summary?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      summary?.focus();
      box.focus();
    });
    expect(summary?.getAttribute('aria-expanded')).toBe('false');
  } finally {
    other.remove();
    box.remove();
  }
});

it('shows a saved request’s images as file tiles, as its text attachments', async () => {
  const image = {
    kind: 'image_attachment' as const,
    imageId: 'img_0123456789abcdef',
    name: 'screen.png',
    mime: 'image/png' as const,
    bytes: 120,
    sha256: 'a'.repeat(64),
    width: 10,
    height: 10,
  };
  const view = await mount([
    entry('first', 'Look at this', {
      attachments: [createTextAttachment('notes.txt', 'text/plain', 'Keep it short.')],
      images: [image],
    }),
  ]);
  const tiles = onScreen(view.container, '[data-queue-id] [role="img"]').map((node) =>
    node.getAttribute('aria-label'),
  );
  expect(tiles).toEqual(['notes.txt', 'screen.png']);
  // The tile has no bytes to show, so it is the file glyph, never an empty picture.
  expect(view.container.querySelector('[data-queue-id] img')).toBeNull();
});

it('Start now, Move to draft and Remove call the existing handlers with the saved entry', async () => {
  const first = entry('first', 'Summarize the report');
  const view = await mount([first]);
  const [start] = view.buttons(messages.Sessions.startNow);
  expect(start?.disabled).toBe(false);
  await act(async () => start?.click());
  expect(view.handlers.onStart).toHaveBeenCalledWith(first);
  const [edit] = view.buttons('Move queued request to draft: Summarize the report');
  await act(async () => edit?.click());
  expect(view.handlers.onEdit).toHaveBeenCalledWith(first);
  const [remove] = view.buttons('Remove queued request: Summarize the report');
  await act(async () => remove?.click());
  expect(view.handlers.onRemove).toHaveBeenCalledWith(first);
  // Pressing the host action never also edits the card.
  expect(view.handlers.onEdit).toHaveBeenCalledOnce();
});

it('keeps Start now disabled under the existing condition', async () => {
  const view = await mount([entry('first', 'Summarize the report')], true);
  const [start] = view.buttons(messages.Sessions.startNow);
  expect(start?.disabled).toBe(true);
  await act(async () => start?.click());
  expect(view.handlers.onStart).not.toHaveBeenCalled();
});

describe('Start now while a run is going (composer-flow.md: queued requests and handover)', () => {
  const saved = () => entry('first', 'Summarize the report');
  const resend = () =>
    entry('resend', 'Summarize the report', {
      resend: { of: 'sent', runId: 'run_failed', notBefore: '2026-11-25T10:43:00.000Z' },
    });
  const startAfterRun = messages.Sessions.startAfterRun;

  it('with auto start on, the place is empty: the switch already says when it starts', async () => {
    const view = await mount([saved()], false, { running: true, autoStart: true });
    expect(view.buttons(messages.Sessions.startNow)).toHaveLength(0);
    expect(startAfterRun).toBeTruthy();
    expect(view.container.textContent).not.toContain(startAfterRun);
  });

  it('with auto start on, a resend keeps its time and nothing else', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-25T09:00:00.000Z'), toFake: ['Date'] });
    const view = await mount([resend()], false, { running: true, autoStart: true });
    expect(view.container.textContent).toContain('Resends at 10:43');
    expect(view.buttons(messages.Sessions.startNow)).toHaveLength(0);
    expect(view.container.textContent).not.toContain(startAfterRun);
    vi.useRealTimers();
  });

  it('with auto start off, one line says it can start when the run ends', async () => {
    const view = await mount([saved()], false, { running: true, autoStart: false });
    expect(view.buttons(messages.Sessions.startNow)).toHaveLength(0);
    const line = [...view.container.querySelectorAll('span')].find(
      (node) => node.textContent === startAfterRun && node.childElementCount === 0,
    );
    expect(line?.className).toContain('text-caption');
    expect(line?.className).toContain('text-muted-foreground');
  });

  it('with auto start off, a resend shows its time and the line', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-25T09:00:00.000Z'), toFake: ['Date'] });
    const view = await mount([resend()], false, { running: true, autoStart: false });
    expect(view.container.textContent).toContain('Resends at 10:43');
    expect(view.container.textContent).toContain(startAfterRun);
    expect(view.buttons(messages.Sessions.startNow)).toHaveLength(0);
    vi.useRealTimers();
  });

  it('the browser demo has no switch, so it shows the line even with auto start on', async () => {
    const view = await mount([saved()], false, {
      running: true,
      autoStart: true,
      autoStartShown: false,
    });
    expect(view.container.querySelector('[role="switch"]')).toBeNull();
    expect(view.buttons(messages.Sessions.startNow)).toHaveLength(0);
    expect(view.container.textContent).toContain(startAfterRun);
  });

  it('without a run, a start being sent keeps the disabled button and no line', async () => {
    const view = await mount([saved()], true, { running: false, autoStart: false });
    const [start] = view.buttons(messages.Sessions.startNow);
    expect(start?.disabled).toBe(true);
    expect(view.container.textContent).not.toContain(startAfterRun);
  });

  it('without a run, Start now can be pressed and there is no line', async () => {
    const view = await mount([saved()], false, { running: false, autoStart: true });
    const [start] = view.buttons(messages.Sessions.startNow);
    expect(start?.disabled).toBe(false);
    await act(async () => start?.click());
    expect(view.handlers.onStart).toHaveBeenCalledOnce();
    expect(view.container.textContent).not.toContain(startAfterRun);
  });
});

it('renders nothing without saved requests', async () => {
  const view = await mount([]);
  expect(view.container.querySelector('section')).toBeNull();
});

it('shows when a request that failed on a usage limit is sent again, and still starts now', async () => {
  // features/usage-limit-resend.md
  const resend = entry('resend', 'Summarize the report', {
    resend: { of: 'sent', runId: 'run_failed', notBefore: '2026-11-25T10:43:00.000Z' },
  });
  vi.useFakeTimers({ now: new Date('2026-11-25T09:00:00.000Z'), toFake: ['Date'] });
  const view = await mount([resend]);
  expect(view.container.textContent).toContain('Resends at 10:43');
  expect(view.container.textContent).not.toContain('11/25');
  const [start] = view.buttons(messages.Sessions.startNow);
  await act(async () => start?.click());
  expect(view.handlers.onStart).toHaveBeenCalledWith(resend);
  vi.useRealTimers();
});

it('keeps the resend time on the card, not among the actions that wait for a pointer', async () => {
  vi.useFakeTimers({ now: new Date('2026-11-25T09:00:00.000Z'), toFake: ['Date'] });
  const view = await mount([
    entry('resend', 'Summarize the report', {
      resend: { of: 'sent', runId: 'run_failed', notBefore: '2026-11-25T10:43:00.000Z' },
    }),
  ]);
  const time = [...view.container.querySelectorAll('span')].find(
    (span) => span.textContent?.startsWith('Resends at 10:43') && span.children.length === 0,
  );
  expect(time).toBeTruthy();
  expect(time?.closest('.opacity-0')).toBeNull();
  vi.useRealTimers();
});

it('names the day of a resend that is not today', async () => {
  vi.useFakeTimers({ now: new Date('2026-11-25T09:00:00.000Z'), toFake: ['Date'] });
  const view = await mount([
    entry('resend', 'Weekly limit', {
      resend: { of: 'sent', runId: 'run_failed', notBefore: '2026-11-28T10:43:00.000Z' },
    }),
  ]);
  expect(view.container.textContent).toContain('Resends at 11/28/26, 10:43');
  vi.useRealTimers();
});

it.each([
  ['not_delivered', 'Not delivered'],
  ['delivery_unknown', 'Delivery unknown'],
] as const)(
  'keeps the restored request and its %s status on its original card',
  async (status, label) => {
    const first = entry('first', 'First');
    const restored = entry('second', 'Restored', {
      steering: {
        sessionId: 'session',
        entryId: 'second',
        entryRevision: 'revision',
        executionId: 'exec',
        attemptNo: 1,
        directiveId: 'dir',
        commandId: 'cmd',
        runId: 'run',
        status,
        reason: 'host_restarted',
      },
    });
    const f = await mount([first, restored], false, { running: true, autoStart: true });
    await expand(f.container);
    const edit = f.buttons('Move queued request to draft: Restored')[0];
    const card = edit?.closest('[data-queue-id]');
    expect(card?.textContent).toContain(label);
    expect(edit?.parentElement?.classList.contains('opacity-0')).toBe(false);
    expect(f.handlers.onStart).not.toHaveBeenCalled();
  },
);
