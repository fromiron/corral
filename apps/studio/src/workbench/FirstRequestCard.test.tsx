// @vitest-environment jsdom

import { ApiError, type ModelProfileView } from '@corral/client';
import type { AssistantProfile, ModelChoice } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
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
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { FirstRequest } from './FirstRequestCard.tsx';
import { firstChoiceKey, firstDraftKey } from './firstRequest.ts';
import { SettingsNavigationContext } from './navigation.ts';
import { changePreferences, PREFERENCES_KEY, parsePreferences } from './preferences.ts';
import { readComposerDraft, serializeComposerDraft } from './sessionDraft.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../sessionPageEntry.ts', () => ({ prepareSessionScreen: () => {} }));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  changePreferences({ newAdvisor: null });
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

const down = () => Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'));
const model = (id: string, levels: string[] = []) =>
  ({
    profileId: id,
    source: 'connection',
    provider: id,
    providerName: id,
    modelId: id,
    modelName: `Model ${id}`,
    available: true,
    reasoningCapabilities: { levels, providerDefault: true },
  }) as unknown as ModelProfileView;
const listed = [model('alpha', ['max']), model('beta', ['low', 'high'])];
const storedDraft = JSON.stringify(
  serializeComposerDraft({ text: 'Fix the login', attachments: [], references: [] }),
);
const beta: ModelChoice = { modelProfile: 'beta' };
const alpha: ModelChoice = { modelProfile: 'alpha' };
const settle = async () => {
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

async function open({
  profiles = async () => listed,
  standing = async () => ({ choice: beta as ModelChoice | null, revision: '1' }),
  picked,
  own,
  assistant = false,
}: {
  profiles?: () => Promise<ModelProfileView[]>;
  standing?: () => Promise<{ choice: ModelChoice | null; revision: string }>;
  picked?: ModelChoice;
  own?: ModelChoice;
  assistant?: boolean;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('fetch', async () =>
    Response.json({
      permissionMode: null,
      revision: 1,
      inherited: { mode: 'auto', source: 'personal' },
    }),
  );
  const created: WorkSession = {
    sessionId: 'session_new',
    projectId: 'project',
    choice: null,
    title: 'New',
    objective: '',
    pinned: false,
    revision: 1,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    archivedAt: null,
    autoStart: true,
    entries: [],
  };
  const repository = {
    createSession: vi.fn(async () => ({ ok: true, session: created })),
    updateSession: vi.fn(async (_id: string, patch: object) => ({
      ok: true,
      session: { ...created, ...patch, revision: 2 },
    })),
  };
  const models = {
    profiles: vi.fn(profiles),
    auth: async () => [],
    newConversationModel: vi.fn(standing),
    setNewConversationModel: vi.fn(),
  };
  const profile = { name: 'Cori', face: 'horse', model: own, revision: 1, updatedAt: '' };
  fixture.services = {
    mode: 'server',
    live: true,
    workspaceId: 'w',
    repository,
    models,
    assistant: { profile: async () => profile as AssistantProfile },
    automation: { externalAgents: async () => ({ presets: [], agents: [] }) },
  };
  const services = fixture.services as never;
  if (picked) localStorage.setItem(firstChoiceKey(services, 'project'), JSON.stringify(picked));
  localStorage.setItem(firstDraftKey(services, 'project'), storedDraft);
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => (
          <SettingsNavigationContext.Provider
            value={{
              projects: [],
              returnTo: '/',
              search: {},
              link: (section) => ({ to: '/', search: { settings: section }, resetScroll: false }),
            }}
          >
            <FirstRequest
              projectId="project"
              binding={null}
              focus={false}
              {...(assistant ? { assistant: { first: false } } : {})}
            />
          </SettingsNavigationContext.Provider>
        ),
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/sessions/$sessionId',
        component: () => <p>Session</p>,
      }),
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
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RouterProvider router={router} />
      </IntlProvider>,
    );
    await router.load();
  });
  await settle();
  const named = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button, a')].find(
      (item) => (item.getAttribute('aria-label') ?? item.textContent) === label,
    );
  const press = async (label: string) => {
    await act(async () => named(label)?.click());
    await settle();
  };
  const sendByKey = async () => {
    await act(async () =>
      container
        .querySelector('textarea')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        ),
    );
    await settle();
  };
  return {
    container,
    router,
    repository,
    models,
    named,
    press,
    sendByKey,
    services,
    send: () => named(messages.Sessions.send),
    picker: () => container.querySelector('[data-slot="model-picker-trigger"]')?.textContent,
    notice: () => container.querySelector('[data-testid="model-read-failed"]'),
    kept: () => localStorage.getItem(firstChoiceKey(services, 'project')),
  };
}

it('shows the first request while creating its conversation and restores it if creation fails', async () => {
  const f = await open();
  const creating = Promise.withResolvers<Awaited<ReturnType<typeof f.repository.createSession>>>();
  f.repository.createSession.mockReturnValueOnce(creating.promise);
  await f.sendByKey();
  const box = f.container.querySelector('textarea');
  expect(box?.value).toBe('');
  expect(f.container.querySelector('.chat-turn')?.textContent).toContain('Fix the login');
  await act(async () => creating.reject(new Error('unavailable')));
  expect(f.container.querySelector('.chat-turn')).toBeNull();
  expect(box?.value).toBe('Fix the login');
});

it('sends nothing while the default is still being read, then uses the saved one', async () => {
  let answer = (_: { choice: ModelChoice; revision: string }) => {};
  const f = await open({ standing: () => new Promise((resolve) => (answer = resolve)) });
  expect(f.send()?.disabled).toBe(true);
  expect(f.picker()).not.toContain('alpha');
  await f.sendByKey();
  expect(f.repository.createSession).not.toHaveBeenCalled();
  await act(async () => answer({ choice: beta, revision: '1' }));
  await settle();
  expect(f.repository.createSession).not.toHaveBeenCalled();
  expect(f.picker()).toContain('Model beta');
  await f.sendByKey();
  expect(f.repository.updateSession).toHaveBeenCalledExactlyOnceWith('session_new', {
    choice: beta,
    expectedRevision: 1,
  });
  expect(f.router.state.location.pathname).toBe('/sessions/session_new');
});

it('says a default that failed to load, sends nothing on it, and reads it again on Retry', async () => {
  let answer = down as () => Promise<{ choice: ModelChoice; revision: string }>;
  const f = await open({ standing: () => answer() });
  expect(f.notice()?.getAttribute('role')).toBe('alert');
  expect(f.notice()?.textContent).toContain(messages.Composer.models.defaultFailed);
  expect(f.picker()).not.toContain('alpha');
  await f.sendByKey();
  expect(f.repository.createSession).not.toHaveBeenCalled();
  answer = async () => ({ choice: beta, revision: '1' });
  f.named(messages.Sessions.retry)?.focus();
  await f.press(messages.Sessions.retry);
  expect(f.notice()).toBeNull();
  expect(document.activeElement).toBe(f.container.querySelector('textarea'));
  expect(f.picker()).toContain('Model beta');
});

it('keeps a model picked here usable while the default cannot be read', async () => {
  const f = await open({ standing: down, picked: alpha });
  expect(f.notice()).toBeNull();
  expect(f.picker()).toContain('Model alpha');
  await f.sendByKey();
  expect(f.repository.updateSession).toHaveBeenCalledExactlyOnceWith('session_new', {
    choice: alpha,
    expectedRevision: 1,
  });
  expect(f.models.setNewConversationModel).not.toHaveBeenCalled();
  expect(f.kept()).toBeNull();
});

it('keeps the picked model until the new conversation has it', async () => {
  const f = await open({ picked: alpha });
  f.repository.updateSession.mockResolvedValueOnce({ ok: false } as never);
  await f.sendByKey();
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe(
    messages.FirstRequest.failed,
  );
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(alpha);
  await f.sendByKey();
  expect(f.kept()).toBeNull();
  expect(f.router.state.location.pathname).toBe('/sessions/session_new');
});

it('takes the picked model over the one of the assistant, and that one over the default', async () => {
  const own = await open({ assistant: true, own: alpha });
  expect(own.picker()).toContain('Model alpha');
  for (const dispose of disposals.splice(0)) await dispose();
  const plain = await open({ assistant: true });
  expect(plain.picker()).toContain('Model beta');
  for (const dispose of disposals.splice(0)) await dispose();
  const picked = await open({ assistant: true, own: alpha, picked: beta });
  expect(picked.picker()).toContain('Model beta');
});

it('says the model list could not be read on a fresh assistant, with Retry and the settings', async () => {
  let answer = down as () => Promise<ModelProfileView[]>;
  const f = await open({
    assistant: true,
    profiles: () => answer(),
    standing: async () => ({ choice: null, revision: '1' }),
  });
  expect(f.notice()?.textContent).toContain(messages.Composer.models.listFailed);
  expect(f.notice()?.querySelector('a')?.getAttribute('href')).toContain('settings=models');
  await f.sendByKey();
  expect(f.repository.createSession).not.toHaveBeenCalled();
  answer = async () => listed;
  await f.press(messages.Sessions.retry);
  expect(f.notice()).toBeNull();
  expect(f.picker()).toContain('Model alpha');
  expect(f.send()?.disabled).toBe(false);
});

it('tells an unsupported effort from a missing model, and drops the error at a valid choice', async () => {
  const alert = (f: Awaited<ReturnType<typeof open>>) =>
    f.container.querySelector('[role="alert"]')?.textContent;
  const missing = await open({ picked: { modelProfile: 'gone' } });
  expect(alert(missing)).toContain('gone');
  expect(alert(missing)).not.toBe(messages.Composer.reasoningUnsupportedHint);
  for (const dispose of disposals.splice(0)) await dispose();
  const f = await open({
    picked: { modelProfile: 'beta', reasoning: { mode: 'fixed', level: 'max' } } as ModelChoice,
  });
  expect(alert(f)).toBe(messages.Composer.reasoningUnsupportedHint);
  expect(f.send()?.disabled).toBe(true);
  await act(async () =>
    f.container.querySelector<HTMLElement>('[data-slot="model-picker-trigger"]')?.click(),
  );
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
    row.textContent?.includes('Model alpha'),
  );
  await act(async () => option?.click());
  await settle();
  expect(alert(f)).toBeUndefined();
  expect(f.send()?.disabled).toBe(false);
  expect(JSON.parse(f.kept() ?? 'null')).toMatchObject(alpha);
});

const high = {
  modelProfile: 'beta',
  reasoning: { mode: 'fixed', level: 'high' },
} as ModelChoice;

it('saves the default advisor effort separately from the first request model', async () => {
  changePreferences({ newAdvisor: high });
  expect(parsePreferences(localStorage.getItem(PREFERENCES_KEY)).newAdvisor).toEqual(high);
  const f = await open({ picked: alpha });
  await f.sendByKey();
  expect(f.repository.updateSession).toHaveBeenCalledExactlyOnceWith('session_new', {
    choice: alpha,
    advisor: high,
    expectedRevision: 1,
  });
});

it('keeps the first draft and links to model settings for an unsupported default advisor effort', async () => {
  changePreferences({ newAdvisor: { ...alpha, reasoning: { mode: 'fixed', level: 'high' } } });
  const f = await open();
  expect(f.send()?.disabled).toBe(true);
  await f.sendByKey();
  expect(f.repository.createSession).not.toHaveBeenCalled();
  expect(f.container.querySelector('textarea')?.value).toBe('Fix the login');
  expect(f.container.querySelector('[role="alert"] a')?.getAttribute('href')).toContain(
    'settings=models',
  );
});

const leaveWhileCreating = async (to: 'session' | 'settings') => {
  const f = await open({ standing: async () => ({ choice: alpha, revision: '1' }), picked: high });
  const answer = await f.repository.createSession();
  f.repository.createSession.mockClear();
  const creating = Promise.withResolvers<typeof answer>();
  f.repository.createSession.mockReturnValueOnce(creating.promise);
  await f.sendByKey();
  expect(f.repository.createSession).toHaveBeenCalledTimes(1);
  await act(async () => {
    await (to === 'session'
      ? f.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: 'session_other' } })
      : f.router.navigate({ to: '/', search: { settings: 'models' } as never }));
  });
  const left = f.router.state.location.href;
  return {
    ...f,
    created: async () => {
      await act(async () => creating.resolve(answer));
      await settle();
      expect(f.router.state.location.href).toBe(left);
    },
    draft: () => localStorage.getItem(firstDraftKey(f.services, 'project')),
  };
};

it.each(['session', 'settings'] as const)(
  'saves the picked model to the new conversation after leaving for %s during creation',
  async (to) => {
    const f = await leaveWhileCreating(to);
    await f.created();
    expect(f.repository.updateSession).toHaveBeenCalledExactlyOnceWith('session_new', {
      choice: high,
      expectedRevision: 1,
    });
    expect(f.kept()).toBeNull();
    expect(f.draft()).toBeNull();
    expect(readComposerDraft('session_new').text).toBe('Fix the login');
  },
);

it('keeps the draft and the picked model when saving it fails after leaving', async () => {
  const f = await leaveWhileCreating('session');
  f.repository.updateSession.mockResolvedValueOnce({ ok: false } as never);
  await f.created();
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(high);
  expect(f.draft()).toBe(storedDraft);
  expect(readComposerDraft('session_new').text).toBe('');
});
