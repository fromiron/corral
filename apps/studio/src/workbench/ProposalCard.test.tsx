// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import type { AssistantProposal, AssistantProposalView, MeetingBot } from '@corral/contracts';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { SettingsNavigationContext } from './navigation.ts';
import { ProposalCard } from './ProposalCard.tsx';

const words = messages.Assistant.offer;
const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('./useModels.ts', () => ({
  useModelProfiles: () => [
    { profileId: 'model-a', label: 'Model A', available: true },
    { profileId: 'model-b', label: 'Model B', available: true },
  ],
}));

Element.prototype.getAnimations ??= () => [];
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

const bot: Extract<AssistantProposal, { kind: 'bot' }> = {
  kind: 'bot',
  draft: { name: '루미', role: '화면 검토', prompt: '복구 화면을 살펴보세요.', face: 'owl' },
};
const meeting: Extract<AssistantProposal, { kind: 'meeting' }> = {
  kind: 'meeting',
  projectId: 'p',
  title: '복구 방식',
  question: '먼저 물어볼까?\n바로 되살릴까?',
  meeting: {
    version: 1,
    participants: [
      {
        participantId: 'p1',
        name: '루미',
        prompt: '화면을 보세요.',
        modelProfile: 'model-a',
        botId: 'made',
        face: 'owl',
      },
      { participantId: 'p2', name: '단비', prompt: '구현을 보세요.', modelProfile: 'model-b' },
    ],
    secretary: { name: '코리', modelProfile: 'model-a' },
  },
};
const work: Extract<AssistantProposal, { kind: 'work' }> = {
  kind: 'work',
  projectId: 'p',
  title: '임시 글 복구',
  request: '다시 열면 먼저 물어보세요.',
  choice: { modelProfile: 'model-a' },
  workingCopy: true,
};
const conversation = (
  change: Partial<
    Extract<NonNullable<AssistantProposalView['target']>, { kind: 'conversation' }>
  > = {},
) => ({
  kind: 'conversation' as const,
  sessionId: 's1',
  title: '임시 글 복구',
  status: 'running' as const,
  runId: 'r1',
  answers: 0,
  decisions: 0,
  said: null,
  ...change,
});

async function settle() {
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function show(
  proposal: AssistantProposal,
  target: (accepted: AssistantProposal) => AssistantProposalView['target'],
  { opened = false, saved = [] as MeetingBot[], bundle = null as unknown } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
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
  let view: AssistantProposalView = opened
    ? { proposal, state: 'done', target: target(proposal) }
    : { proposal, state: 'open', target: null };
  const book = { bots: saved, teams: [] };
  const accept = vi.fn(async (_run: string, _call: string, given: AssistantProposal) => {
    if (view.state === 'open') view = { proposal: given, state: 'done', target: target(given) };
    return view;
  });
  fixture.services = {
    mode: 'server',
    live: true,
    assistant: { profile: async () => null, proposal: async () => view, accept },
    meetingBots: { list: async () => book },
    repository: {},
    workspaces: { runResultBundle: async () => bundle },
  };
  const root = createRootRoute({
    component: () => (
      <SettingsNavigationContext.Provider
        value={{
          projects: [{ projectId: 'p', name: '여백' } as never],
          returnTo: '/',
          search: {},
          link: () => ({ to: '/', search: {}, resetScroll: false }),
        }}
      >
        <ProposalCard runId="r" callId="c" />
      </SettingsNavigationContext.Provider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/sessions/$sessionId' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  disposals.push(async () => {
    await act(async () => mounted.unmount());
    container.remove();
  });
  await act(async () => {
    mounted.render(
      <IntlProvider locale="ko" messages={messages} timeZone="UTC">
        <RouterProvider router={router} />
      </IntlProvider>,
    );
    await router.load();
  });
  await settle();
  return { container, accept, book };
}

const button = (label: string, within: ParentNode = document) => {
  const found = [...within.querySelectorAll('button')].find(
    (one) => one.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const press = async (label: string, within?: ParentNode) => {
  await act(async () => button(label, within).click());
  await settle();
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const write = async (from: string, text: string) => {
  const field = [
    ...dialog().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
  ].find((one) => one.value === from)!;
  const type = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

it('shows the whole bot, makes it changed, and then names the bot that was made', async () => {
  const s = await show(bot, (given) => ({
    kind: 'bot',
    botId: 'made',
    name: given.kind === 'bot' ? given.draft.name : '',
    face: 'owl',
  }));
  for (const text of ['루미', '화면 검토', bot.draft.prompt])
    expect(s.container.textContent).toContain(text);
  expect(s.accept).not.toHaveBeenCalled();
  await press(words.edit);
  await write('루미', '루루');
  await press(messages.MeetingBots.save, dialog());
  expect(s.accept.mock.calls[0]?.[2]).toEqual({
    kind: 'bot',
    draft: { ...bot.draft, name: '루루' },
  });
  expect(dialog()).toBeNull();
  expect(s.container.textContent).toContain('루루');
  expect(s.container.textContent).not.toContain(words.bot);
});

it('leaves the card open and says so when another bot has the name', async () => {
  const s = await show(bot, () => null);
  s.accept.mockRejectedValue(new ApiError(409, 'REVISION_CONFLICT', 'taken'));
  await press(words.bot);
  expect(s.container.querySelector('[role="alert"]')?.textContent).toBe(words.nameUsed);
  expect(button(words.bot).disabled).toBe(false);
  await press(words.edit);
  await press(messages.MeetingBots.save, dialog());
  expect(dialog().textContent).toContain(messages.MeetingBots.nameUsed);
});

it('shows every participant and the whole question, and starts the meeting changed in its form', async () => {
  const s = await show(meeting, (given) =>
    conversation({ title: given.kind === 'bot' ? '' : given.title, answers: 2, decisions: 1 }),
  );
  for (const text of ['여백', '루미', '단비', 'Model A', 'Model B', meeting.question])
    expect(s.container.textContent).toContain(text);
  await press(words.edit);
  await write(meeting.question, '먼저 물어보자');
  await press(messages.Meetings.startOffered, dialog());
  const sent = s.accept.mock.calls[0]?.[2] as typeof meeting;
  expect(sent).toMatchObject({ kind: 'meeting', projectId: 'p', question: '먼저 물어보자' });
  expect(sent.meeting.participants[0]).toMatchObject({ botId: 'made', modelProfile: 'model-a' });
  expect(s.container.querySelector('a')?.getAttribute('href')).toContain('/sessions/s1');
  expect(s.container.textContent).toContain('답변 2개 · 결정 1개');
});

it('starts work once and turns into its state', async () => {
  const s = await show(work, () => conversation());
  for (const text of ['임시 글 복구', work.request, '워크트리', 'Model A', '권한 기본값'])
    expect(s.container.textContent).toContain(text);
  await press(words.work);
  expect(s.accept).toHaveBeenCalledExactlyOnceWith('r', 'c', work);
  expect(s.container.querySelector('[data-work-state="running"]')).not.toBeNull();
});

it('ends work with what it said, what it changed and how its checks went', async () => {
  const check = { commandId: 'test', matchesFinalTree: true, state: 'completed', match: 'run' };
  const s = await show(
    work,
    () =>
      conversation({
        status: 'succeeded',
        said: '## 결과\n\n두 글이 모두 남습니다.\n\n- 자세한 설명',
      }),
    {
      opened: true,
      bundle: {
        source: 'worktree',
        changes: {
          kind: 'snapshot',
          to: 't',
          files: [{ path: 'src/Draft.tsx', status: 'modified', additions: 34, deletions: 6 }],
        },
        checks: [
          { ...check, verdict: 'pass' },
          { ...check, commandId: 'lint', verdict: 'fail' },
        ],
        checkQueue: [],
      },
    },
  );
  for (const text of ['두 글이 모두 남습니다.', 'Draft.tsx', '+34', '−6', '검사 1개 실패'])
    expect(s.container.textContent).toContain(text);
  for (const text of ['통과', '자세한 설명']) expect(s.container.textContent).not.toContain(text);
});

it('says a deleted bot is gone and offers nothing', async () => {
  const s = await show(bot, () => ({ kind: 'gone' }), { opened: true });
  expect(s.container.textContent).toBe(words.botGone);
});
