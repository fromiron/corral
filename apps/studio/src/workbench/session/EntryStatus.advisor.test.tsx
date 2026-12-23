// @vitest-environment jsdom
import type { SessionEntry } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { EntryStatus } from './EntryStatus.tsx';

// features/advisor.md "두는 곳" (대화): a request refused for the advisor's model says so on its
// meta line, and the line's action opens the advisor control beside the request box.

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#session">{children}</a>,
}));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/' }) }),
}));

Element.prototype.getAnimations ??= () => [];

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
  vi.unstubAllGlobals();
});

it("a refused request's meta line opens the advisor control", async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const entry = {
    entryId: 'entry_1',
    intent: 'next',
    text: 'Find why login is slow',
    state: 'refused',
    detail: 'model-a: sign in to OpenAI',
    refusal: {
      code: 'CAPABILITY_DENIED',
      reason: 'advisor_model',
      message: 'model-a: sign in to OpenAI',
    },
    createdAt: '2026-11-14T00:00:00Z',
  } as unknown as SessionEntry;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <EntryStatus
          sessionId="session"
          entry={entry}
          steer={null}
          canResend={false}
          onResend={() => {}}
        />
      </IntlProvider>,
    ),
  );
  expect(container.textContent).toContain(messages.Refusal.advisor);
  const opened = vi.fn();
  window.addEventListener('corral:open-advisor', opened);
  try {
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((node) => node.textContent === messages.Refusal.chooseAdvisor)
        ?.click(),
    );
  } finally {
    window.removeEventListener('corral:open-advisor', opened);
  }
  expect(opened).toHaveBeenCalledTimes(1);
});

// features/pull-requests.md 깨우기: a request the PR watch queued says so once it has started.
it('a started PR wake says the PR watch sent it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const wake = (state: string) =>
    ({
      entryId: 'entry_2',
      intent: 'queue',
      text: 'Note from Corral, not from the person: an update on pull request #12',
      state,
      pullRequest: { number: 12, headSha: 'a'.repeat(40) },
      createdAt: '2026-11-25T00:00:00Z',
    }) as unknown as SessionEntry;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = (entry: SessionEntry) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <EntryStatus
            sessionId="session"
            entry={entry}
            steer={null}
            canResend={false}
            onResend={() => {}}
          />
        </IntlProvider>,
      ),
    );
  await render(wake('started'));
  expect(container.textContent).toContain(messages.Sessions.meta.pullRequestWake);
  await render({ ...wake('started'), pullRequest: undefined } as unknown as SessionEntry);
  expect(container.textContent).not.toContain(messages.Sessions.meta.pullRequestWake);
  await render({ ...wake('started'), pullRequest: undefined, sentFrom: 'claude-code' });
  expect(container.textContent).toContain('Sent from claude-code');
});
