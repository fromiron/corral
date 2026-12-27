// @vitest-environment jsdom
import { type MeetingSelection, type MeetingView, SECRETARY_ID } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };

// What a person's message says about who receives it, and the line a mention chain leaves where
// it stopped at its limit (workbench.md, the meeting's timeline and composer;
// features/local-intelligence.md, the selection record). In the words the person reads.

const services = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const router = vi.hoisted(() => ({ invalidate: async () => {} }));
vi.mock('../../services.tsx', () => ({ useServices: () => services.current }));
vi.mock('../../workbench/useModels.ts', () => ({ useModelProfiles: () => null }));
vi.mock('../../workbench/useCorralChat.ts', () => ({
  useCorralRun: () => ({ state: { projection: null, streams: {} } }),
}));
vi.mock('../../workbench/MeetingEvidence.tsx', () => ({ MeetingEvidencePicker: () => null }));
vi.mock('../../workbench/ChatView.tsx', () => ({
  useChatDensityRow: () => () => null,
  ChatView: ({ items, composer, header, children, tray }: any) => (
    <div data-chat-view>
      {header}
      <section data-testid="chat-timeline">
        {children}
        {items.map((item: any) => (
          <div key={item.id} data-chat-item={item.id}>
            {item.content}
          </div>
        ))}
        {tray}
      </section>
      <div data-testid="chat-composer">{composer}</div>
    </div>
  ),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: any) => <a href="#run">{children}</a>,
  useRouter: () => router,
  useSearch: () => ({}),
}));
vi.mock('@corral/react/components', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@corral/react/components')>()),
  SafeMarkdown: ({ text }: any) => <p>{text}</p>,
  FailureNotice: ({ message }: any) => <p>{message}</p>,
  CopyTextButton: () => <button type="button" aria-label="copy" />,
}));

const { MeetingPage } = await import('./MeetingPage.tsx');
const { TopbarSlotContext } = await import('../../workbench/TopbarSlot.tsx');
const { writeComposerDraft } = await import('../../workbench/sessionDraft.ts');
const m = messages.Meetings;

const config = {
  version: 1 as const,
  participants: [
    { participantId: 'p1', name: 'Architect', prompt: 'Structure.', modelProfile: 'model-a' },
    { participantId: 'p2', name: 'Builder', prompt: 'Delivery.', modelProfile: 'model-b' },
    { participantId: 'p3', name: 'Critic', prompt: 'Risks.', modelProfile: 'model-a' },
  ],
  secretary: { modelProfile: 'model-a' },
};
type Round = MeetingView['rounds'][number];
const answered = (participantId: string, text = `${participantId} says yes`) => ({
  participantId,
  runId: `run_${participantId}`,
  status: 'answered' as const,
  text,
  detail: null,
  usage: { modelCalls: 1, outputTokens: 12, unknown: false },
});
const running = (participantId: string) => ({
  ...answered(participantId),
  status: 'running' as const,
  text: null,
});
function round(id: string, change: Partial<Round> = {}): Round {
  return {
    roundId: id,
    commandId: `c_${id}`,
    kind: 'all',
    message: `Message ${id}`,
    basedOnRoundId: null,
    rebuttalNo: null,
    participantIds: ['p2'],
    createdAt: 'x',
    stoppedAt: null,
    active: false,
    answers: [answered('p2')],
    ...change,
  } as Round;
}
function view(rounds: Round[], change: Partial<MeetingView> = {}): MeetingView {
  return {
    sessionId: 'session_1',
    revision: 2,
    config,
    rounds,
    queued: null,
    rebuttal: null,
    ...change,
  };
}
const select = (selection: MeetingSelection) => ({ selection });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function mount(first: MeetingView, { compact = false } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: compact && query === '(max-width: 639px)',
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
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    value: () => [],
  });
  cleanups.push(async () => {
    if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations);
    else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  });
  let current = first;
  const meetings = {
    view: vi.fn(async () => current),
    send: vi.fn(async () => ({ ok: true, outcome: 'started' })),
    stop: vi.fn(async () => ({ ok: true, outcome: 'updated' })),
    sendQueued: vi.fn(),
    dropQueued: vi.fn(),
    editQueued: vi.fn(),
  };
  services.current = {
    meetings,
    mode: 'browser',
    live: false,
    repository: {
      getSession: vi.fn(async () => ({ revision: 2 })),
      updateSession: vi.fn(async () => ({ ok: true })),
    },
  };
  const container = document.createElement('div');
  const toolbar = document.createElement('div');
  const page = document.createElement('div');
  container.append(toolbar, page);
  document.body.append(container);
  const root = createRoot(page);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarSlotContext.Provider value={{ actions: toolbar, crumbs: null }}>
          <MeetingPage
            session={{ sessionId: 'session_1', title: 'Review', revision: 3 } as WorkSession}
          />
        </TopbarSlotContext.Provider>
      </IntlProvider>,
    ),
  );
  const meta = (roundId: string) =>
    container.querySelector<HTMLElement>(
      `[data-chat-item="${roundId}:message"] [data-chat-part="meta"]`,
    );
  return {
    container,
    meetings,
    meta,
    box: () => container.querySelector('textarea'),
    /** The view the next refresh reads. */
    next: (view: MeetingView) => {
      current = view;
    },
    /** The poll reads this view next (it polls while an answer is running). */
    refresh: async (view: MeetingView) => {
      current = view;
      const calls = meetings.view.mock.calls.length;
      await vi.waitFor(() => expect(meetings.view.mock.calls.length).toBeGreaterThan(calls), {
        timeout: 3000,
      });
      await act(async () => {
        await meetings.view.mock.results.at(-1)?.value;
      });
    },
  };
}
const popover = () => document.body.querySelector<HTMLElement>('[data-meeting-selection]');
const ranking = () =>
  [...(popover()?.querySelectorAll('li') ?? [])].map((item) => item.textContent?.trim());

describe('the message’s meta line says who receives it, once', () => {
  it('chosen or @mentioned: the receivers by name', async () => {
    const f = await mount(
      view([
        round('r1', {
          kind: 'mention',
          participantIds: ['p2', 'p1'],
          answers: [answered('p2'), answered('p1')],
          ...select({ strategy: 'explicit', reason: 'composer_recipients' }),
        }),
        round('r2', {
          kind: 'mention',
          participantIds: ['p3'],
          answers: [answered('p3')],
          ...select({ strategy: 'mention', reason: 'mention' }),
        }),
      ]),
    );
    expect(f.meta('r1')?.textContent).toContain(m.to.replace('{names}', 'Builder, Architect'));
    expect(f.meta('r1')?.querySelector('[aria-haspopup]')).toBeNull();
    expect(f.meta('r2')?.textContent).toContain(m.to.replace('{names}', 'Critic'));
    // The line over the bubble is gone: the meta line says it.
    expect(f.container.querySelector('[data-chat-item="r1:message"]')?.textContent).not.toMatch(
      /To: .*To: /,
    );
  });

  it('picked by the selector: Auto, and its method, reason and scores, the pick first', async () => {
    const f = await mount(
      view([
        round('r1', {
          participantIds: ['p2'],
          answers: [answered('p2')],
          ...select({
            strategy: 'selector',
            reason: 'top_score',
            scores: [
              { participantId: 'p1', score: 0.42 },
              { participantId: 'p2', score: 0.81 },
              { participantId: 'gone', score: 0.9 },
              { participantId: 'p3', score: 0.1 },
            ],
          }),
        }),
      ]),
    );
    const line = f.meta('r1');
    // The pick is the answer's to name, not the line's.
    expect(line?.textContent).not.toContain('Builder');
    const auto = [...(line?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === m.meta.auto,
    );
    expect(auto?.getAttribute('aria-label')).toBe(m.selection.open.replace('{label}', m.meta.auto));
    expect(popover()).toBeNull();
    await act(async () => auto?.click());
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover()?.textContent).toContain(m.selection.reason.top_score);
    expect(ranking()).toEqual([
      expect.stringMatching(/^Builder.*0\.81$/),
      expect.stringMatching(/^Architect.*0\.42$/),
      expect.stringMatching(/^Critic.*0\.1$/),
    ]);
    // The picked participant stands out from the rest.
    const items = [...(popover()?.querySelectorAll('li') ?? [])];
    expect(items[0]?.hasAttribute('data-picked')).toBe(true);
    expect(items[1]?.hasAttribute('data-picked')).toBe(false);
    expect(items[0]?.textContent).toContain(m.selection.picked);
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    await vi.waitFor(() => expect(popover()).toBeNull());
  });

  it('a fallback pick: Auto explains the exclusion and the fallback without a ranking', async () => {
    const f = await mount(
      view([
        round('r1', {
          participantIds: ['p3'],
          answers: [answered('p3')],
          message: 'architect and builder 빼고 답해줘',
          ...select({
            strategy: 'fallback',
            reason: 'rotation',
            exclusions: [{ participantIds: ['p1', 'p2'], phrase: 'architect and builder 빼고' }],
          }),
        }),
      ]),
    );
    await act(async () =>
      f
        .meta('r1')
        ?.querySelector('button[aria-haspopup]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover()?.textContent).toContain(m.selection.reason.rotation);
    expect(popover()?.textContent).toContain('architect and builder 빼고');
    expect(popover()?.textContent).toContain('Architect');
    expect(popover()?.textContent).toContain('Builder');
    expect(popover()?.querySelector('ol')).toBeNull();
  });

  it('nobody answers: No reply, which opens why the meeting picked nobody', async () => {
    const f = await mount(
      view([
        round('picked', {
          participantIds: [],
          answers: [],
          ...select({ strategy: 'selector', reason: 'no_reply_needed' }),
        }),
      ]),
    );
    const why = f.meta('picked')?.querySelector<HTMLButtonElement>('button[aria-haspopup]');
    expect(why?.textContent?.trim()).toBe(m.meta.noReply);
    await act(async () => why?.click());
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover()?.textContent).toContain(m.selection.reason.no_reply_needed);
  });

  it('receivers, but every answer skipped for a later message: Skipped, words only, however chosen', async () => {
    const f = await mount(
      view([
        round('picked', {
          participantIds: ['p2'],
          answers: [],
          ...select({
            strategy: 'selector',
            reason: 'top_score',
            scores: [{ participantId: 'p2', score: 0.8 }],
          }),
        }),
        round('chosen', {
          participantIds: ['p1', 'p3'],
          answers: [],
          ...select({ strategy: 'explicit', reason: 'composer_recipients' }),
        }),
      ]),
    );
    for (const id of ['picked', 'chosen']) {
      const line = f.meta(id)?.textContent ?? '';
      expect(line, id).toContain(m.meta.skipped);
      // Not "No reply", and nothing that opens a pick no one answered.
      expect(line, id).not.toContain(m.meta.noReply);
      expect(f.meta(id)?.querySelector('[aria-haspopup]'), id).toBeNull();
    }
  });

  it('a reason this screen does not know is said by its method alone', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = await mount(
      view([
        round('r1', {
          participantIds: ['p2'],
          answers: [answered('p2')],
          selection: { strategy: 'selector', reason: 'a_future_reason' } as never,
        }),
      ]),
    );
    await act(async () =>
      f
        .meta('r1')
        ?.querySelector('button[aria-haspopup]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await vi.waitFor(() => expect(popover()).not.toBeNull());
    expect(popover()?.textContent).toContain(m.selection.method.selector);
    expect(popover()?.textContent).not.toContain('a_future_reason');
    expect(popover()?.textContent).not.toContain('selection.reason');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('a message for the secretary names the secretary', async () => {
    const f = await mount(
      view([
        round('r1', {
          kind: 'secretary',
          participantIds: [SECRETARY_ID],
          answers: [answered(SECRETARY_ID)],
          ...select({ strategy: 'explicit', reason: 'composer_recipients' }),
        }),
      ]),
    );
    expect(f.meta('r1')?.textContent).toContain(m.to.replace('{names}', m.secretary));
  });

  it('a round kept without its selection says only whom a mention was for', async () => {
    const f = await mount(
      view([
        round('general', { participantIds: ['p1', 'p2'], answers: [answered('p1')] }),
        round('called', { kind: 'mention', participantIds: ['p3'], answers: [answered('p3')] }),
      ]),
    );
    const general = f.meta('general')?.textContent ?? '';
    expect(general).not.toContain(m.meta.auto);
    expect(general).not.toContain(m.meta.noReply);
    expect(general).not.toContain('To:');
    expect(f.meta('called')?.textContent).toContain(m.to.replace('{names}', 'Critic'));
  });
});

describe('a mention chain stopped at its limit', () => {
  const order = (f: { container: HTMLElement }) =>
    [...f.container.querySelectorAll('[data-chat-item]')].map((node) =>
      node.getAttribute('data-chat-item'),
    );
  const r1 = round('r1', { order: 0, answers: [{ ...answered('p2'), order: 1 }] });
  const stopped = (answers: Round['answers'], change: Partial<Round> = {}) =>
    round('r2', {
      kind: 'mention',
      message: null,
      order: 2,
      participantIds: ['p1', 'p3'],
      chainLimit: { participantId: 'p1' },
      answers,
      ...change,
    });

  it.each(['total', 'concurrent'] as const)(
    'shows the %s call limit where replies stopped, with a next action',
    async (kind) => {
      const f = await mount(
        view([
          { ...r1, budgetLimit: { kind, limit: 4 } },
          round('r2', { order: 2, answers: [{ ...answered('p2'), order: 3 }] }),
        ]),
      );
      expect(order(f)).toEqual(['r1:message', 'r1:p2', 'r1:budget-limit', 'r2:message', 'r2:p2']);
      const note = f.container.querySelector('[data-chat-item="r1:budget-limit"] [role="status"]');
      expect(note?.textContent).toContain(
        kind === 'total' ? '4 model calls' : '4 simultaneous model calls',
      );
      expect(note?.textContent).toContain('Decisions');
    },
  );

  it.each(['earlier', 'later'] as const)(
    'keeps both facts in one notice when the budget stop is %s in the same message',
    async (where) => {
      const chain = stopped([{ ...answered('p1'), order: where === 'earlier' ? 5 : 3 }], {
        replyTo: { roundId: 'r1', participantId: 'p2' },
      });
      const budget = round('r3', {
        message: null,
        kind: 'mention',
        order: 4,
        replyTo: { roundId: 'r2', participantId: 'p1' },
        answers: [{ ...answered('p2'), order: where === 'earlier' ? 4 : 6 }],
        budgetLimit: { kind: 'total', limit: 18 },
      });
      const f = await mount(view([r1, chain, budget]));
      const notices = order(f).filter((id) => id?.endsWith('-limit'));
      expect(notices).toEqual(['r3:budget-limit']);
      expect(order(f).at(-1)).toBe('r3:budget-limit');
      const note = f.container.querySelector('[data-chat-item="r3:budget-limit"] [role="status"]');
      expect(note?.textContent).toContain('18 model calls and 8 consecutive mentions');
      expect(note?.querySelectorAll('button')).toHaveLength(1);
      expect(chain.chainLimit).toEqual({ participantId: 'p1' });
      expect(budget.budgetLimit).toEqual({ kind: 'total', limit: 18 });
    },
  );

  it('keeps separate limit notices for separate messages', async () => {
    const f = await mount(
      view([
        r1,
        stopped([{ ...answered('p1'), order: 3 }], {
          replyTo: { roundId: 'r1', participantId: 'p2' },
        }),
        round('r3', { order: 4, answers: [], budgetLimit: { kind: 'total', limit: 2 } }),
      ]),
    );
    expect(order(f).filter((id) => id?.endsWith('-limit'))).toEqual([
      'r2:chain-limit',
      'r3:budget-limit',
    ]);
  });

  it('asks nothing: its reason stands right after the answer it did not follow, before what started later', async () => {
    const f = await mount(
      view([
        r1,
        stopped(
          [
            { ...answered('p1', '@Builder over to you'), order: 3 },
            { ...running('p3'), order: 4 },
          ],
          { active: true },
        ),
      ]),
    );
    expect(order(f)).toEqual(['r1:message', 'r1:p2', 'r2:p1', 'r2:chain-limit', 'r2:p3']);
    expect(f.container.querySelector('[data-chat-item="r2:chain-limit"]')?.textContent).toBe(
      m.chainLimit,
    );
    expect(f.container.querySelector('[data-pending-tray]')).toBeNull();
    expect(
      [...f.container.querySelectorAll('button')].some(
        (button) => button.textContent?.trim() === 'Continue',
      ),
    ).toBe(false);
  });

  it('the line stays where it stood after the person’s next message and what it carried on', async () => {
    const f = await mount(
      view([
        r1,
        stopped([
          { ...answered('p1', '@Builder over to you'), order: 3 },
          { ...answered('p3'), order: 4 },
        ]),
        round('r3', {
          order: 5,
          participantIds: ['p3'],
          answers: [{ ...answered('p3'), order: 6 }],
        }),
        round('r4', {
          kind: 'mention',
          message: null,
          order: 7,
          participantIds: ['p2'],
          replyTo: { roundId: 'r2', participantId: 'p1' },
          answers: [{ ...answered('p2'), order: 8 }],
        }),
      ]),
    );
    expect(order(f)).toEqual([
      'r1:message',
      'r1:p2',
      'r2:p1',
      'r2:chain-limit',
      'r2:p3',
      'r3:message',
      'r3:p3',
      'r4:p2',
    ]);
  });

  it('an answer not started has no row; once started, its row comes at the end and nothing moves', async () => {
    const waiting = (participantId: string) => ({
      ...answered(participantId),
      runId: null,
      status: 'waiting' as const,
      text: null,
    });
    const r2 = (answers: Round['answers']) =>
      round('r2', {
        kind: 'mention',
        message: null,
        order: 2,
        active: true,
        participantIds: ['p1', 'p3'],
        answers,
      });
    const r3 = (answers: Round['answers']) =>
      round('r3', {
        kind: 'mention',
        message: null,
        order: 4,
        active: true,
        participantIds: ['p2'],
        replyTo: { roundId: 'r2', participantId: 'p1' },
        answers,
      });
    const f = await mount(view([r1, r2([{ ...answered('p1'), order: 3 }, waiting('p3')])]));
    const before = order(f);
    // The waiting answer is not in the timeline.
    expect(before).toEqual(['r1:message', 'r1:p2', 'r2:p1']);
    await f.refresh(
      view([r1, r2([{ ...answered('p1'), order: 3 }, waiting('p3')]), r3([waiting('p2')])]),
    );
    expect(order(f)).toEqual(before);
    // The answer that was waiting starts: its row comes at the end, the rest stay as they were.
    await f.refresh(
      view([
        r1,
        r2([
          { ...answered('p1'), order: 3 },
          { ...running('p3'), order: 5 },
        ]),
        r3([waiting('p2')]),
      ]),
    );
    expect(order(f)).toEqual([...before, 'r2:p3']);
    // Then the later round's own answer, after it.
    await f.refresh(
      view([
        r1,
        r2([
          { ...answered('p1'), order: 3 },
          { ...answered('p3'), order: 5 },
        ]),
        r3([{ ...running('p2'), order: 6 }]),
      ]),
    );
    expect(order(f)).toEqual([...before, 'r2:p3', 'r3:p2']);
  });
});

it('kept recipients come back chosen, and the menu names them for assistive tech', async () => {
  writeComposerDraft('session_1', {
    text: 'For the two of you',
    meetingMentions: ['p2', 'p1'],
    references: [],
  });
  const f = await mount(view([round('r1')]), { compact: true });
  const trigger = f.container.querySelector<HTMLElement>('[data-recipients]');
  expect(trigger?.getAttribute('aria-label')).toBe('To: Architect, Builder');
  await act(async () => trigger?.click());
  await vi.waitFor(() =>
    expect(
      [...document.body.querySelectorAll('[role="menuitemcheckbox"][aria-checked="true"]')].map(
        (item) => item.getAttribute('data-recipient'),
      ),
    ).toEqual(['p1', 'p2']),
  );
});

describe('the participants behind the input', () => {
  const pet = (f: { container: HTMLElement }, name: string) => {
    const found = [...f.container.querySelectorAll<HTMLElement>('[data-peeking]')].find((button) =>
      button.getAttribute('aria-label')?.startsWith(name),
    );
    if (!found) throw new Error(`the pet of ${name}`);
    return found;
  };
  const press = (f: { container: HTMLElement }, name: string) =>
    act(async () => pet(f, name).click());
  const chosen = (f: { container: HTMLElement }) =>
    f.container.querySelector('[data-recipients]')?.getAttribute('data-recipients');
  const write = async (f: { box: () => HTMLTextAreaElement | null }, text: string) =>
    act(async () => {
      const box = f.box();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, text);
      box?.dispatchEvent(new Event('input', { bubbles: true }));
    });

  it('a press chooses and releases, answers go in the order pressed, and the secretary is asked alone', async () => {
    const f = await mount(view([round('r1')]));
    await press(f, 'Critic');
    await press(f, 'Architect');
    expect(chosen(f)).toBe('p3 p1');
    expect(pet(f, 'Critic').getAttribute('aria-pressed')).toBe('true');
    await press(f, m.secretary);
    expect(chosen(f)).toBe(SECRETARY_ID);
    await press(f, 'Builder');
    expect(chosen(f)).toBe('p2');
    await press(f, 'Builder');
    expect(chosen(f)).toBe('auto');
    expect(f.meetings.send).not.toHaveBeenCalled();
  });

  it('a name called in the text is chosen too, and releasing it takes only that call out of the text', async () => {
    const f = await mount(view([round('r1')]));
    await write(f, '@Builder and @Critic, is mail@Builder.dev fine?');
    expect(chosen(f)).toBe('p2 p3');
    await press(f, 'Builder');
    expect(f.box()?.value).toBe('and @Critic, is mail@Builder.dev fine?');
    expect(chosen(f)).toBe('p3');
  });

  it('a sealed round never tells who failed; once open the failure stays until the next message', async () => {
    const failed = { ...answered('p1'), status: 'failed' as const, text: null };
    const blind = (answers: Round['answers'], active: boolean) =>
      round('r1', { blind: true, participantIds: ['p1', 'p2', 'p3'], active, answers });
    const f = await mount(view([blind([failed, answered('p2'), running('p3')], true)]));
    expect(pet(f, 'Architect').dataset.peeking).toBe('sealed');
    expect(pet(f, 'Builder').dataset.peeking).toBe('sealed');
    expect(pet(f, 'Architect').getAttribute('aria-label')).not.toContain(m.status.failed);
    expect(pet(f, 'Critic').dataset.peeking).toBe('drafting');
    const opened = blind([failed, answered('p2'), answered('p3')], false);
    await f.refresh(view([opened]));
    expect(pet(f, 'Architect').dataset.peeking).toBe('failed');
    expect(pet(f, 'Architect').getAttribute('aria-label')).toContain(m.status.failed);
    expect(pet(f, 'Critic').dataset.peeking).toBe('rest');
    const after = await mount(view([opened, round('r2')]));
    expect(pet(after, 'Architect').dataset.peeking).toBe('rest');
  });
});

describe('the meeting’s activity bar', () => {
  const ma = m.activity;
  const activity = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-testid="activity-bar"]');
  const line = (container: HTMLElement) =>
    activity(container)?.querySelector<HTMLElement>('[data-activity-bar] > div') ?? null;
  // The line's words as they are now: words leaving after a change carry no mark.
  const said = (container: HTMLElement) =>
    [...(line(container)?.querySelectorAll('[data-activity-text], [data-presence-label]') ?? [])]
      .map((node) => node.textContent)
      .join(' ');
  const waiting = (participantId: string) => ({
    ...answered(participantId),
    runId: null,
    status: 'waiting' as const,
    text: null,
  });
  // Everything in the timeline on screen, as an observer reports it.
  const allInView = () =>
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        private readonly report: IntersectionObserverCallback;
        constructor(report: IntersectionObserverCallback) {
          this.report = report;
        }
        observe(target: Element) {
          queueMicrotask(() =>
            this.report(
              [{ target, isIntersecting: true, intersectionRect: { height: 10 } } as never],
              this as never,
            ),
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
  const open = async (f: { container: HTMLElement }) => {
    const toggle = activity(f.container)?.querySelector<HTMLButtonElement>(
      '[data-activity-toggle]',
    );
    await act(async () => toggle?.click());
    const details = document.body.querySelector<HTMLElement>(
      `section[aria-label="${messages.Activity.details}"]`,
    );
    if (!details) throw new Error('the activity details');
    return details;
  };
  const going = () =>
    view([
      round('r1', {
        participantIds: ['p2', 'p1', 'p3'],
        active: true,
        answers: [running('p2'), waiting('p1'), waiting('p3')],
      }),
      round('r2', {
        kind: 'mention',
        message: null,
        participantIds: ['p3'],
        active: true,
        answers: [waiting('p3')],
      }),
    ]);
  const viewButton = (container: HTMLElement) =>
    [...(line(container)?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === messages.Activity.view,
    );

  it('an answer out of view: who answers, with View, and how many wait', async () => {
    const f = await mount(going());
    const words = line(f.container)?.textContent ?? '';
    expect(words).toContain(m.status.running);
    expect(words).toContain('Builder');
    expect(words).toContain(ma.waiting.replace('{count}', '2'));
    expect(viewButton(f.container)).toBeDefined();
  });

  it('an answer whose row is on screen is not named again', async () => {
    allInView();
    const f = await mount(going());
    await vi.waitFor(() => expect(activity(f.container)?.getAttribute('data-line')).toBe('busy'));
    expect(said(f.container)).not.toContain('Builder');
    expect(said(f.container)).not.toContain(m.status.running);
    expect(line(f.container)?.textContent).toContain(ma.waiting.replace('{count}', '2'));
  });

  it('open: one row each, the waits counted once per participant, and the line says neither', async () => {
    const f = await mount(going());
    const details = await open(f);
    const rows = [...details.querySelectorAll('[data-activity-role]')];
    expect(rows.map((row) => row.getAttribute('data-activity-role'))).toEqual(['p2', 'p1', 'p3']);
    expect(rows[2]?.textContent).toContain(ma.waitingTurns.replace('{count}', '2'));
    expect(rows[1]?.textContent).toContain(m.status.waiting);
    // Only the one answering can be viewed.
    expect(rows[0]?.querySelector('button')).not.toBeNull();
    expect(rows[1]?.querySelector('button')).toBeNull();
    expect(said(f.container)).not.toContain('Builder');
    expect(line(f.container)?.textContent).not.toContain(ma.waiting.replace('{count}', '2'));
    // No join, no pause; with nothing written, Stop is Send's place alone.
    const panel = (activity(f.container)?.textContent ?? '') + details.textContent;
    expect(panel).not.toContain(messages.Activity.stop);
    expect(f.container.querySelector('[data-testid="composer-stop"]')).not.toBeNull();
    expect(panel).not.toContain(messages.Activity.join);
    // No row is where an instruction goes.
    expect(panel).not.toContain(messages.Activity.joinTarget);
    expect(panel).not.toContain(messages.Activity.pause);
    // The same Stop stays at the end of the input.
    const box = f.box();
    if (!box) throw new Error('the message box');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        box,
        'One more thing',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(activity(f.container)?.textContent).not.toContain(messages.Activity.stop);
    expect(
      f.container.querySelectorAll('[data-slot="composer-host"] [data-testid="composer-stop"]'),
    ).toHaveLength(1);
  });

  it('the secretary has its row by name', async () => {
    const f = await mount(
      view([
        round('r1', {
          kind: 'secretary',
          participantIds: [SECRETARY_ID],
          active: true,
          answers: [running(SECRETARY_ID)],
        }),
      ]),
    );
    const details = await open(f);
    expect(details.querySelector(`[data-activity-role="${SECRETARY_ID}"]`)?.textContent).toContain(
      m.secretary,
    );
  });

  it('a long answer followed to its end, its head out of view: the line names who answers', async () => {
    // What is in an answer's head (its name and Answering…) is out of view; its body is in view.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        readonly report: IntersectionObserverCallback;
        constructor(report: IntersectionObserverCallback) {
          this.report = report;
        }
        observe(target: Element) {
          const inView = !target.closest('header');
          queueMicrotask(() =>
            this.report(
              [
                {
                  target,
                  isIntersecting: inView,
                  intersectionRect: { height: inView ? 10 : 0 },
                } as never,
              ],
              this as never,
            ),
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const f = await mount(
      view([round('r1', { participantIds: ['p2'], active: true, answers: [running('p2')] })]),
    );
    await act(async () => {});
    expect(activity(f.container)?.getAttribute('data-line')).toBe('answering');
    expect(line(f.container)?.textContent).toContain('Builder');
  });

  it('stopped while an answer still runs: its row, and the bar, say Stopping, not Answering', async () => {
    const stopping = messages.Presence.state.stopping;
    const f = await mount(
      view([
        round('r1', {
          participantIds: ['p2'],
          active: true,
          stoppedAt: '2026-11-14T00:00:01.000Z',
          answers: [running('p2')],
        }),
      ]),
    );
    const row = f.container.querySelector('article[aria-label="Builder"] header');
    expect(row?.textContent).toContain(stopping);
    expect(row?.textContent).not.toContain(m.status.running);
    expect(line(f.container)?.textContent).toContain(stopping);
    expect(line(f.container)?.textContent).not.toContain(m.status.running);
    const details = await open(f);
    const roleRow = details.querySelector('[data-activity-role="p2"]');
    expect(roleRow?.textContent).toContain(stopping);
    expect(roleRow?.textContent).not.toContain(m.status.running);
  });

  it('a chain stopped at its limit leaves no line: the conversation already says it', async () => {
    const f = await mount(
      view([round('r1', { chainLimit: { participantId: 'p2' }, answers: [answered('p2')] })]),
    );
    expect(said(f.container)).toBe('');
    expect(viewButton(f.container)).toBeUndefined();
  });

  it('at rest: the last replies and failures, never the No reply of a message the meeting left unanswered', async () => {
    const f = await mount(
      view([
        round('r1', {
          participantIds: ['p1', 'p2'],
          answers: [answered('p1'), { ...answered('p2'), status: 'failed', text: null }],
        }),
        round('r2', {
          participantIds: [],
          answers: [],
          ...select({ strategy: 'selector', reason: 'no_reply_needed' }),
        }),
      ]),
    );
    const words = line(f.container)?.textContent ?? '';
    expect(words).toContain('1 reply');
    expect(words).toContain(ma.failed.replace('{count}', '1'));
    expect(words).not.toContain(m.meta.noReply);
  });

  it('a round whose answers all failed: its failures alone', async () => {
    const f = await mount(
      view([
        round('r1', {
          participantIds: ['p1', 'p2'],
          answers: [
            { ...answered('p1'), status: 'failed', text: null },
            { ...answered('p2'), status: 'failed', text: null },
          ],
        }),
      ]),
    );
    const words = line(f.container)?.textContent ?? '';
    expect(words).toContain(ma.failed.replace('{count}', '2'));
    // No "0 replies".
    expect(words).not.toMatch(/repl/);
  });

  it('an empty meeting keeps its live region silent and leaves no blank activity row', async () => {
    const f = await mount(view([]));
    expect(activity(f.container)?.querySelector('[role="status"]')?.textContent).toBe('');
    expect(activity(f.container)?.querySelector('[data-activity-bar] > .h-8')).toBeNull();
  });
});

describe('a stop leaves one line at the end, and no row for an answer that never started', () => {
  const items = (f: { container: HTMLElement }) =>
    [...f.container.querySelectorAll('[data-chat-item]')].map((node) =>
      node.getAttribute('data-chat-item'),
    );
  const never = (participantId: string, status: 'waiting' | 'stopped' | 'not_started') => ({
    ...answered(participantId),
    runId: null,
    status,
    text: null,
  });
  const at = (second: number) => `2026-11-14T00:00:${String(second).padStart(2, '0')}.000Z`;

  it('a note posted while a mention chain runs, then a stop: the line comes after the note', async () => {
    const r1 = round('r1', {
      order: 0,
      createdAt: at(0),
      answers: [{ ...answered('p1'), order: 1 }],
    });
    const chain = (answers: Round['answers'], stoppedAt: string | null = null) =>
      round('r2', {
        kind: 'mention',
        message: null,
        order: 2,
        createdAt: at(1),
        participantIds: ['p2', 'p3'],
        active: stoppedAt === null,
        stoppedAt,
        answers,
      });
    const note = round('r3', {
      message: 'A note the meeting leaves unanswered',
      order: 4,
      createdAt: at(2),
      participantIds: [],
      answers: [],
      ...select({ strategy: 'selector', reason: 'no_reply_needed' }),
    });
    const f = await mount(
      view([r1, chain([{ ...running('p2'), order: 3 }, never('p3', 'waiting')]), note]),
    );
    const before = items(f);
    expect(before).toEqual(['r1:message', 'r1:p1', 'r2:p2', 'r3:message']);
    await f.refresh(
      view([
        r1,
        chain([{ ...running('p2'), status: 'stopped', order: 3 }, never('p3', 'stopped')], at(3)),
        note,
      ]),
    );
    // Nothing moved in above; the one who never started has no row; one line, at the end.
    expect(items(f)).toEqual([...before, 'r2:stopped']);
  });

  it('a question, a follow-up while it is answered, then a stop: one line, after the follow-up', async () => {
    const first = (answers: Round['answers'], stoppedAt: string | null = null) =>
      round('r1', {
        order: 0,
        createdAt: at(0),
        participantIds: ['p1', 'p2'],
        active: stoppedAt === null,
        stoppedAt,
        answers,
      });
    const follow = (answers: Round['answers'], stoppedAt: string | null = null) =>
      round('r2', {
        message: 'And the second part?',
        order: 2,
        createdAt: at(1),
        participantIds: ['p2'],
        active: stoppedAt === null,
        stoppedAt,
        answers,
      });
    const f = await mount(
      view([
        first([{ ...running('p1'), order: 1 }, never('p2', 'waiting')]),
        follow([never('p2', 'waiting')]),
      ]),
    );
    const before = items(f);
    expect(before).toEqual(['r1:message', 'r1:p1', 'r2:message']);
    // One stop, two messages stopped with it (their stop times a moment apart).
    await f.refresh(
      view([
        first([{ ...running('p1'), status: 'stopped', order: 1 }, never('p2', 'stopped')], at(3)),
        follow([never('p2', 'stopped')], '2026-11-14T00:00:03.001Z'),
      ]),
    );
    expect(items(f)).toEqual([...before, 'r1:stopped']);
  });

  it('a mention of three stopped with one answering: only that one has a row', async () => {
    const f = await mount(
      view([
        round('r1', {
          order: 0,
          createdAt: at(0),
          participantIds: ['p1', 'p2', 'p3'],
          stoppedAt: at(1),
          answers: [
            { ...running('p1'), status: 'stopped', order: 1 },
            never('p2', 'stopped'),
            never('p3', 'not_started'),
          ],
        }),
      ]),
    );
    expect(items(f)).toEqual(['r1:message', 'r1:p1', 'r1:stopped']);
  });

  it('a later stop has its own line at its end; the earlier one stays where it was', async () => {
    const f = await mount(
      view([
        round('r1', {
          order: 0,
          createdAt: at(0),
          stoppedAt: at(1),
          answers: [{ ...running('p2'), status: 'stopped', order: 1 }],
        }),
        round('r2', {
          order: 2,
          createdAt: at(2),
          stoppedAt: at(3),
          answers: [{ ...running('p2'), status: 'stopped', order: 3 }],
        }),
      ]),
    );
    expect(items(f)).toEqual([
      'r1:message',
      'r1:p2',
      'r1:stopped',
      'r2:message',
      'r2:p2',
      'r2:stopped',
    ]);
  });
});
