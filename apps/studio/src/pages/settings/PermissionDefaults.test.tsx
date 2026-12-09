// @vitest-environment jsdom
import type { PermissionMode } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { PermissionDefaults } from './PermissionDefaults.tsx';

// features/permission-surface.md "새 대화의 기본값".

vi.mock('../../services.tsx', () => ({ useServices: () => ({ mode: 'server' }) }));
Element.prototype.getAnimations ??= () => [];

const words = messages.Composer.permissionMode;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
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
      ...(projectId ? { inherited: { mode: 'auto', source: 'personal' } } : {}),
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
    messages.PermissionDefaults.corral,
    words.legacy,
    words.ask,
    words.accept_edits,
    words.accept_checks,
    words.auto,
  ]);
  expect(f.chosen()).toBe(messages.PermissionDefaults.corral);
  await f.choose(words.accept_edits);
  expect(f.server.saved).toEqual([
    {
      path: '/api/v1/settings/permission-mode',
      body: { permissionMode: 'accept_edits', expectedRevision: 1 },
    },
  ]);
  expect(f.chosen()).toBe(words.accept_edits);
  expect(f.container.querySelector('[data-mode-says]')?.textContent).toBe(words.accept_editsHint);
  await f.choose(messages.PermissionDefaults.corral);
  expect(f.server.saved.at(-1)?.body).toEqual({ permissionMode: null, expectedRevision: 2 });
  expect(f.chosen()).toBe(messages.PermissionDefaults.corral);
});

it('a project that sets nothing names what it follows and draws that mode', async () => {
  const f = await shown('project_one');
  const follows = `${words.source.personal} · ${words.auto}`;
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
  expect(f.chosen()).toBe(messages.PermissionDefaults.corral);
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
