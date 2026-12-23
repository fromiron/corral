// @vitest-environment jsdom
import type { TextAttachment } from '@corral/contracts';
import { createTextAttachment, type WorkSession } from '@corral/core';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { EarlierPinsDialog, EarlierPinsOffer } from './EarlierPins.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const pin = (cardId: string, text: string, roundId = 'round_1') => ({
  cardId,
  kind: 'pin',
  text,
  sourceRefs: [{ roundId, participantId: 'p1' }],
});

const meeting = (
  sessionId: string,
  cards: ReturnType<typeof pin>[],
  change: Partial<WorkSession> & { rejected?: string } = {},
) => {
  const { rejected, ...session } = change;
  return {
    sessionId,
    projectId: 'project_1',
    title: `Meeting ${sessionId}`,
    archivedAt: null,
    updatedAt: '2026-12-20T00:00:00.000Z',
    meeting: {
      config: {
        participants: [{ participantId: 'p1', botId: 'bot_old', name: 'Loop', face: 'cat' }],
      },
      board: {
        cards,
        cardDispositions: rejected
          ? [{ disposition: 'rejected', cardId: rejected, itemId: 'item_1' }]
          : [],
      },
    },
    ...session,
  } as unknown as WorkSession;
};

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

async function open(sessions: WorkSession[], first: TextAttachment[] = []) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  fixture.services = {
    repository: {
      listSessions: async (projectId: string) =>
        sessions.filter((session) => session.projectId === projectId),
    },
  };
  const chosen: { current: TextAttachment[] } = { current: first };
  function Place() {
    const [value, setValue] = useState(first);
    const [shown, setShown] = useState(false);
    chosen.current = value;
    const place = { projectId: 'project_1', sessionId: 'session_now' };
    return (
      <>
        <EarlierPinsOffer {...place} onOpen={() => setShown(true)} />
        {shown ? (
          <EarlierPinsDialog
            {...place}
            value={value}
            onChange={setValue}
            onClose={() => setShown(false)}
          />
        ) : null}
      </>
    );
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  disposals.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <Place />
      </IntlProvider>,
    ),
  );
  return { host, chosen };
}

const press = (text: string, within: ParentNode = document) =>
  act(async () => {
    const found = [...within.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    if (!found) throw new Error(`no button ${text}`);
    found.click();
  });
const row = (text: string) => {
  const found = document.querySelector<HTMLElement>(`[role="checkbox"][aria-label*="${text}"]`);
  if (!found) throw new Error(`no passage ${text}`);
  return found;
};
const toggle = (text: string) => act(async () => row(text).click());

it('offers only what is still pinned in this project’s other open meetings', async () => {
  const { host } = await open([
    meeting('session_now', [pin('card_0', 'Said just now')]),
    meeting('session_a', [pin('card_1', 'Keep one key'), pin('card_2', 'Drop the key')], {
      rejected: 'card_2',
    }),
    meeting('session_b', [pin('card_3', 'Archived words')], { archivedAt: '2026-12-21' }),
    meeting('session_c', [pin('card_4', 'Other project')], { projectId: 'project_2' }),
    { ...meeting('session_d', []), meeting: null } as unknown as WorkSession,
  ]);
  await press('1 passage pinned', host);
  expect(
    [...document.querySelectorAll('[role="checkbox"][aria-label]')].map((item) =>
      item.getAttribute('aria-label'),
    ),
  ).toEqual(['Loop: Keep one key']);
});

it('says nothing when no earlier meeting has a pin', async () => {
  const { host } = await open([meeting('session_a', [])]);
  expect(host.textContent).toBe('');
});

it('brings the picked passages as quotes of the answers they came from', async () => {
  const { host, chosen } = await open([
    meeting('session_a', [pin('card_1', 'Keep one key'), pin('card_2', 'Retry once', 'round_2')]),
  ]);
  await press('2 passages', host);
  await toggle('Retry once');
  expect(chosen.current).toEqual([]);
  await press('Add', document.querySelector('[role="dialog"]') as HTMLElement);
  expect(chosen.current).toMatchObject([
    {
      name: 'Loop.txt',
      text: 'Retry once',
      provenance: {
        kind: 'meeting_answer',
        sessionId: 'session_a',
        roundId: 'round_2',
        participantId: 'p1',
      },
    },
  ]);
  await press('2 passages', host);
  expect(row('Retry once').getAttribute('aria-checked')).toBe('true');
  await toggle('Retry once');
  await press('Add', document.querySelector('[role="dialog"]') as HTMLElement);
  expect(chosen.current).toEqual([]);
});

it('leaves other attachments alone and stops at the attachment limit', async () => {
  const files = ['a', 'b', 'c', 'd'].map((name) =>
    createTextAttachment(`${name}.txt`, 'text/plain', name),
  );
  const { host, chosen } = await open(
    [meeting('session_a', [pin('card_1', 'Keep one key'), pin('card_2', 'Retry once')])],
    files,
  );
  await press('2 passages', host);
  await toggle('Keep one key');
  expect(row('Retry once').getAttribute('aria-disabled')).toBe('true');
  await press('Add', document.querySelector('[role="dialog"]') as HTMLElement);
  expect(chosen.current.map((item) => item.name)).toEqual([
    'a.txt',
    'b.txt',
    'c.txt',
    'd.txt',
    'Loop.txt',
  ]);
});
