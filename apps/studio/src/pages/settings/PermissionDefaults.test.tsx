// @vitest-environment jsdom
import type { PermissionMode } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { PermissionDefaults } from './PermissionDefaults.tsx';

// features/permission-surface.md "새 대화의 기본값".

const fixture = vi.hoisted(() => ({ services: { mode: 'server' } as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
Element.prototype.getAnimations ??= () => [];

const words = messages.Composer.permissionMode;
const builtin = `${words.auto} · ${words.source.builtin}`;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  fixture.services = { mode: 'server' };
});

async function shown(projectId?: string) {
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
  const server = {
    stored: null as PermissionMode | null,
    revision: 1,
    refuse: false,
    down: false,
    saved: [] as { path: string; body: unknown }[],
  };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (server.down) throw new TypeError('fetch failed');
    if (init.method === 'POST') {
      server.saved.push({ path, body: JSON.parse(String(init.body)) });
      if (server.refuse)
        return Response.json(
          { error: { code: 'STORAGE_UNAVAILABLE', message: 'storage' } },
          { status: 503 },
        );
      server.stored = JSON.parse(String(init.body)).permissionMode;
      server.revision++;
    }
    return Response.json({
      permissionMode: server.stored,
      revision: server.revision,
      inherited: { mode: 'auto', source: projectId ? 'personal' : 'builtin' },
    });
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = () =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <PermissionDefaults {...(projectId ? { projectId } : {})} />
        </IntlProvider>,
      ),
    );
  await render();
  const cards = () => [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
  const chosen = () =>
    cards()
      .find((card) => card.getAttribute('aria-checked') === 'true')
      ?.getAttribute('aria-label');
  const choose = (label: string) =>
    act(async () =>
      cards()
        .find((card) => card.getAttribute('aria-label') === label)
        ?.click(),
    );
  return { server, container, cards, chosen, choose };
}

it('my default is one of the five modes or Corral’s own, saved as it is chosen', async () => {
  const f = await shown();
  expect(f.cards().map((card) => card.getAttribute('aria-label'))).toEqual([
    builtin,
    words.legacy,
    words.ask,
    words.accept_edits,
    words.accept_checks,
    words.auto,
  ]);
  expect(f.chosen()).toBe(builtin);
  await f.choose(words.accept_edits);
  expect(f.server.saved).toEqual([
    {
      path: '/api/v1/settings/permission-mode',
      body: { permissionMode: 'accept_edits', expectedRevision: 1 },
    },
  ]);
  expect(f.chosen()).toBe(words.accept_edits);
  expect(f.container.querySelector('[data-mode-says]')?.textContent).toBe(words.accept_editsHint);
  await f.choose(builtin);
  expect(f.server.saved.at(-1)?.body).toEqual({ permissionMode: null, expectedRevision: 2 });
  expect(f.chosen()).toBe(builtin);
});

it('a project that sets nothing names what it follows and draws that mode', async () => {
  const f = await shown('project_one');
  const follows = `${words.auto} · ${words.source.personal}`;
  expect(f.chosen()).toBe(follows);
  expect(
    [...(f.cards()[0]?.querySelectorAll('[data-lane]') ?? [])].map((lane) =>
      lane.getAttribute('data-lane'),
    ),
  ).toEqual(['goes', 'goes', 'goes']);
  expect(f.container.querySelector('[data-mode-says]')?.textContent).toBe(words.autoHint);
  await f.choose(words.ask);
  expect(f.server.saved).toEqual([
    {
      path: '/api/v1/projects/project_one/permission-mode',
      body: { permissionMode: 'ask', expectedRevision: 1 },
    },
  ]);
  expect(f.chosen()).toBe(words.ask);
});

it('a refused save goes back to the card that holds and says so', async () => {
  const f = await shown();
  f.server.refuse = true;
  await f.choose(words.auto);
  expect(f.chosen()).toBe(builtin);
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe(
    messages.PermissionDefaults.saveFailed,
  );
});

it('a default that could not be read offers no cards, and reads again', async () => {
  const f = await shown();
  f.server.down = true;
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(f.cards()).toHaveLength(0);
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe(
    messages.PermissionDefaults.unread,
  );
  f.server.down = false;
  await act(async () => f.container.querySelector('button')?.click());
  expect(f.cards()).toHaveLength(6);
});

const lanes = (card: Element | null | undefined) =>
  [...(card?.querySelectorAll('[data-lane]') ?? [])].map((lane) => lane.getAttribute('data-lane'));

it('the default policy’s picture ends every lane with the mark of the rules, and no other picture has it', async () => {
  const f = await shown();
  const marks = (mode: string) =>
    f.container.querySelectorAll(`[data-mode-picture="${mode}"] [data-rules-mark]`).length;
  expect(marks('legacy')).toBe(3);
  for (const mode of ['ask', 'accept_edits', 'accept_checks', 'auto']) expect(marks(mode)).toBe(0);
});

it.each([
  ['no trusted check or preview', { checks: [{ id: 'lint' }] }, null, ['goes', 'asks', 'asks']],
  [
    'a trusted check',
    { checks: [{ id: 'lint' }] },
    '2026-12-01T00:00:00Z',
    ['goes', 'goes', 'asks'],
  ],
  ['a preview', { checks: [], previewServices: [{ id: 'web' }] }, null, ['goes', 'goes', 'asks']],
] as const)(
  'a project with %s draws Accept edits & checks as it will run there',
  async (_name, tools, trustedAt, drawn) => {
    fixture.services = {
      mode: 'server',
      harnesses: {
        projectTools: vi.fn(async () => tools),
        inspectProjectTool: vi.fn(async () => ({ trustedAt })),
      },
    };
    const f = await shown('project_one');
    await act(async () => {});
    expect(lanes(f.container.querySelector('[data-mode-picture="accept_checks"]'))).toEqual(drawn);
    await f.choose(words.accept_checks);
    expect(f.container.querySelector('[data-mode-says]')?.textContent).toBe(
      drawn[1] === 'asks' ? words.emptyHint : words.accept_checksHint,
    );
  },
);

it('my own default draws Accept edits & checks with its checks going, whatever a project holds', async () => {
  const f = await shown();
  expect(lanes(f.container.querySelector('[data-mode-picture="accept_checks"]'))).toEqual([
    'goes',
    'goes',
    'asks',
  ]);
});
