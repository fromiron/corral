// @vitest-environment jsdom

import assert from 'node:assert/strict';
import { ApiError, type ModelProfileView } from '@corral/client';
import type { AssistantProfile, ExternalAgentList, ModelChoice } from '@corral/contracts';
import { createTextAttachment, type WorkSession } from '@corral/core';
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

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  desktop: undefined as { pickFolder(): Promise<string | null> } | undefined,
}));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../desktop.tsx', async (original) => ({
  ...(await original<typeof import('../desktop.tsx')>()),
  get desktop() {
    return fixture.desktop;
  },
}));
vi.mock('../sessionPageEntry.ts', () => ({ prepareSessionScreen: () => {} }));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  changePreferences({ newAdvisor: null });
  fixture.desktop = undefined;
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

const control = (label: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll<HTMLButtonElement>('button, a, [role="menuitem"]')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === label,
  );

async function open({
  profiles = async () => listed,
  standing = async () => ({ choice: beta as ModelChoice | null, revision: '1' }),
  picked,
  own,
  assistant = false,
  mode = 'server',
  externalAgents = async () => ({ agents: [], presets: [] }),
  workspaces,
  draft = storedDraft,
  auth = async () => [],
}: {
  profiles?: () => Promise<ModelProfileView[]>;
  standing?: () => Promise<{ choice: ModelChoice | null; revision: string }>;
  picked?: ModelChoice;
  own?: ModelChoice;
  assistant?: boolean;
  mode?: 'server' | 'browser';
  externalAgents?: (includePath?: boolean) => Promise<ExternalAgentList>;
  workspaces?: { bind: (projectId: string, path: string) => Promise<unknown> };
  draft?: string;
  auth?: () => Promise<{ providerId: string; source: string }[]>;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', () => {});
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
    auth,
    newConversationModel: vi.fn(standing),
    setNewConversationModel: vi.fn(),
  };
  const automation = {
    externalAgents: vi.fn(externalAgents),
    registerExternalAgent: vi.fn(),
    checkExternalAgent: vi.fn(),
    discoverExternalAgentCatalog: vi.fn(),
  };
  const profile = { name: 'Cori', face: 'horse', model: own, revision: 1, updatedAt: '' };
  fixture.services = {
    mode,
    live: true,
    workspaceId: 'w',
    repository,
    models,
    assistant: { profile: async () => profile as AssistantProfile },
    automation,
    workspaces,
  };
  const services = fixture.services as never;
  if (picked) localStorage.setItem(firstChoiceKey(services, 'project'), JSON.stringify(picked));
  localStorage.setItem(firstDraftKey(services, 'project'), draft);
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
  const named = (label: string) => control(label, container);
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
    automation,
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

const presets: ExternalAgentList['presets'] = [
  { preset: 'codex-acp', name: 'Codex ACP', command: ['codex-acp'], onPath: true },
  {
    preset: 'claude-code-acp',
    name: 'Claude Code ACP',
    command: ['claude-agent-acp'],
    onPath: true,
  },
  { preset: 'agy-acp', name: 'Antigravity', command: ['agy', 'acp'], onPath: true },
];
const noModel = {
  profiles: async () => [],
  standing: async () => ({ choice: null, revision: '1' }),
  externalAgents: async (includePath = false) => ({
    agents: [],
    presets: includePath ? presets : [],
  }),
};
const draftWithFile = JSON.stringify(
  serializeComposerDraft({
    text: 'Fix the login',
    attachments: [createTextAttachment('notes.md', 'text/markdown', 'Test fixture')],
    references: [],
  }),
);
const dialog = () => {
  const panel = document.querySelector<HTMLElement>('[role="dialog"]');
  assert(panel);
  return panel;
};
const pressInDialog = async (name: string) => {
  const action = control(name, dialog());
  assert(action, name);
  await act(async () => action.click());
  await settle();
};

it('offers two detected presets plus More, asks before adding one and keeps the draft on cancel', async () => {
  const f = await open({ ...noModel, workspaces: { bind: vi.fn() }, draft: draftWithFile });
  const box = f.container.querySelector('textarea');
  assert(box);
  await act(async () => {
    box.focus();
    box.setSelectionRange(2, 6, 'backward');
  });
  expect(f.named('Use Codex ACP')).toBeDefined();
  expect(f.named('Use Claude Code ACP')).toBeDefined();
  expect(control('Use Antigravity')).toBeUndefined();
  expect(f.send()?.disabled).toBe(true);
  await f.press('More');
  const more = control('Use Antigravity');
  assert(more);
  await act(async () => more.click());
  await settle();
  expect(dialog().textContent).toContain('agy acp');
  expect(dialog().textContent).toContain(messages.ExternalAgents.hostPolicy);
  await pressInDialog(messages.Projects.cancel);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(f.named('More'));
  expect(f.automation.registerExternalAgent).not.toHaveBeenCalled();
  expect(f.automation.checkExternalAgent).not.toHaveBeenCalled();
  expect(f.automation.discoverExternalAgentCatalog).not.toHaveBeenCalled();
  expect(f.kept()).toBeNull();
  expect(localStorage.getItem(firstDraftKey(f.services, 'project'))).toBe(draftWithFile);
  expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([
    2,
    6,
    'backward',
  ]);
  await f.sendByKey();
  expect(document.activeElement).toBe(f.named(messages.Sessions.connectModel));
  expect(f.repository.createSession).not.toHaveBeenCalled();
});

it('chooses only the confirmed CLI for this draft, without checking, starting or sending it', async () => {
  const f = await open({ ...noModel, draft: draftWithFile });
  const box = f.container.querySelector('textarea');
  assert(box);
  box.setSelectionRange(3, 3);
  expect(f.named('Use Codex ACP')).toBeDefined();
  await f.press('Use Codex ACP');
  const adding = Promise.withResolvers<{ agentId: string }>();
  f.automation.registerExternalAgent.mockReturnValueOnce(adding.promise);
  const confirm = control('Add and use', dialog());
  assert(confirm);
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  await settle();
  expect(f.send()?.disabled).toBe(true);
  expect(f.kept()).toBeNull();
  expect(f.automation.registerExternalAgent).toHaveBeenCalledExactlyOnceWith({
    preset: 'codex-acp',
  });
  await act(async () => adding.resolve({ agentId: 'agent_codex' }));
  await settle();
  const choice = { modelProfile: 'agent_codex', externalAgent: { agentId: 'agent_codex' } };
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(choice);
  expect(f.named('Use Codex ACP')).toBeUndefined();
  expect(f.named(messages.Sessions.connectModel)).toBeUndefined();
  expect(document.activeElement).toBe(box);
  expect(box.selectionStart).toBe(3);
  expect(f.container.textContent).toContain('notes.md');
  expect(f.send()?.disabled).toBe(false);
  expect(f.automation.checkExternalAgent).not.toHaveBeenCalled();
  expect(f.automation.discoverExternalAgentCatalog).not.toHaveBeenCalled();
  expect(f.models.setNewConversationModel).not.toHaveBeenCalled();
  expect(f.repository.createSession).not.toHaveBeenCalled();
  await f.sendByKey();
  expect(f.repository.updateSession).toHaveBeenCalledExactlyOnceWith('session_new', {
    choice,
    expectedRevision: 1,
  });
  expect(readComposerDraft('session_new').attachments?.[0]?.name).toBe('notes.md');
});

it('keeps the model connection action when detection fails without showing a false suggestion', async () => {
  const f = await open({ ...noModel, externalAgents: down });
  expect(f.named(messages.Sessions.connectModel)?.getAttribute('href')).toContain(
    'settings=models',
  );
  expect(f.container.textContent).not.toMatch(/Use Codex ACP|More|STORAGE_UNAVAILABLE/);
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  expect(f.kept()).toBeNull();
});

const registered: ExternalAgentList['agents'][number] = {
  agentId: 'agent_claude',
  name: 'Claude Code ACP',
  preset: 'claude-code-acp',
  command: ['claude-agent-acp'],
  protocol: 'acp-v1',
  probeState: 'ready',
  detectedVersion: '1.4.0',
  lastCheckedAt: '2026-12-06T09:00:00Z',
  authMethods: 'advertised',
  diagnostics: null,
  disabledModels: ['off'],
  observed: {
    auth: 'accepted',
    binary: 'found',
    runnable: 'ready',
    catalog: {
      state: 'reported',
      observedAt: '2026-12-06T09:00:00Z',
      agentVersion: '1.4.0',
      modelConfigId: 'selection',
      defaultModelId: null,
      models: [
        { modelId: 'on', name: 'Allowed model', options: null },
        { modelId: 'off', name: 'Hidden model', options: null },
      ],
      options: [],
      probeWarnings: [],
      failure: null,
      confirmed: [],
    },
  },
};

it('chooses a reported model on the existing preset without re-registering it or offering disabled models', async () => {
  const f = await open({
    ...noModel,
    workspaces: { bind: vi.fn() },
    externalAgents: async () => ({ agents: [registered], presets }),
  });
  expect(f.kept()).toBeNull();
  await f.press('Use Claude Code ACP');
  const trigger = dialog().querySelector<HTMLElement>('[data-slot="model-picker-trigger"]');
  assert(trigger);
  await act(async () => trigger.click());
  await settle();
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((item) => item.textContent).join(' ')).not.toContain('Hidden model');
  const allowed = options.find((item) => item.textContent?.includes('Allowed model'));
  assert(allowed);
  await act(async () => allowed.click());
  await settle();
  expect(JSON.parse(f.kept() ?? 'null')).toEqual({
    modelProfile: 'agent_claude',
    externalAgent: {
      agentId: 'agent_claude',
      config: { model: { configId: 'selection', value: 'on' } },
    },
  });
  expect(document.activeElement).toBe(f.named(messages.Files.link));
  expect(f.send()?.disabled).toBe(false);
  expect(f.automation.registerExternalAgent).not.toHaveBeenCalled();
  expect(f.automation.checkExternalAgent).not.toHaveBeenCalled();
  expect(f.repository.createSession).not.toHaveBeenCalled();
});

it('leads to the connection settings if every model of a registered preset is disabled', async () => {
  const f = await open({
    ...noModel,
    externalAgents: async () => ({
      agents: [{ ...registered, disabledModels: ['off', 'on'] }],
      presets,
    }),
  });
  await f.press('Use Claude Code ACP');
  expect(control(messages.Sessions.connectModel, dialog())?.getAttribute('href')).toContain(
    'settings=models',
  );
  expect(f.kept()).toBeNull();
  expect(f.automation.registerExternalAgent).not.toHaveBeenCalled();
});

it('drops a late detection result when a model connection becomes available', async () => {
  const late = Promise.withResolvers<ExternalAgentList>();
  let connected = false;
  const f = await open({
    ...noModel,
    profiles: async () => (connected ? listed : []),
    externalAgents: async (includePath) =>
      includePath ? late.promise : { agents: [], presets: [] },
  });
  expect(f.automation.externalAgents).toHaveBeenCalledWith(true);
  connected = true;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await act(async () => late.resolve({ agents: [], presets }));
  await settle();
  expect(f.named('Use Codex ACP')).toBeUndefined();
  expect(f.named(messages.Sessions.connectModel)).toBeUndefined();
  expect(f.picker()).toContain('Model alpha');
  expect(f.kept()).toBeNull();
  expect(f.repository.createSession).not.toHaveBeenCalled();
});

it('preserves the previous choice and hides host details if registration fails or finishes after cancellation', async () => {
  const f = await open({ ...noModel, picked: high, draft: draftWithFile });
  f.automation.registerExternalAgent.mockRejectedValueOnce(new Error('private host detail'));
  await f.press('Use Codex ACP');
  await pressInDialog('Add and use');
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(
    messages.FirstRequest.agentFailed,
  );
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(high);
  const delayed = Promise.withResolvers<{ agentId: string }>();
  f.automation.registerExternalAgent.mockReturnValueOnce(delayed.promise);
  await pressInDialog('Add and use');
  await pressInDialog(messages.Projects.cancel);
  await act(async () => delayed.resolve({ agentId: 'late' }));
  await settle();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(high);
  expect(localStorage.getItem(firstDraftKey(f.services, 'project'))).toBe(draftWithFile);
  expect(f.repository.createSession).not.toHaveBeenCalled();
});

it('does not replace a picked model with a late preset registration after navigation', async () => {
  const f = await open({ ...noModel, picked: high });
  expect(f.named('Use Codex ACP')).toBeDefined();
  await f.press('Use Codex ACP');
  const adding = Promise.withResolvers<{ agentId: string }>();
  f.automation.registerExternalAgent.mockReturnValueOnce(adding.promise);
  await pressInDialog('Add and use');
  await act(async () => {
    await f.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: 'session_other' } });
    adding.resolve({ agentId: 'agent_codex' });
  });
  await settle();
  expect(f.router.state.location.pathname).toBe('/sessions/session_other');
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(high);
  expect(f.repository.createSession).not.toHaveBeenCalled();
  expect(f.automation.checkExternalAgent).not.toHaveBeenCalled();
});

it('leaves a usable environment model and the assistant flow alone', async () => {
  const ready = await open({
    ...noModel,
    profiles: async () => listed,
    auth: async () => [{ providerId: 'alpha', source: 'environment' }],
  });
  expect(ready.picker()).toContain(messages.Connections.environmentCredential);
  expect(ready.named(messages.Sessions.connectModel)).toBeUndefined();
  expect(ready.automation.externalAgents).not.toHaveBeenCalledWith(true);
  expect(ready.kept()).toBeNull();
  expect(ready.send()?.disabled).toBe(false);
  for (const dispose of disposals.splice(0)) await dispose();
  const assistant = await open({ ...noModel, assistant: true, workspaces: { bind: vi.fn() } });
  expect(assistant.named(messages.Assistant.connect)).toBeDefined();
  expect(assistant.named(messages.Files.link)).toBeUndefined();
  expect(assistant.named('Use Codex ACP')).toBeUndefined();
  expect(assistant.automation.externalAgents).not.toHaveBeenCalledWith(true);
});

it('rejects an invalid folder without losing the model or file, then cancels back to the chip', async () => {
  const bind = vi.fn(down);
  bind.mockRejectedValueOnce(new ApiError(404, 'TARGET_NOT_FOUND', 'that folder does not exist'));
  const f = await open({ workspaces: { bind }, picked: high, draft: draftWithFile });
  const box = f.container.querySelector('textarea');
  assert(box);
  box.setSelectionRange(3, 8, 'forward');
  expect(f.named(messages.Files.link)).toBeDefined();
  await f.press(messages.Files.link);
  const path = dialog().querySelector<HTMLInputElement>(
    `input[aria-label="${messages.Files.pathLabel}"]`,
  );
  assert(path);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      path,
      '/missing',
    );
    path.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await pressInDialog(messages.Files.link);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
    messages.Projects.folderRefused.TARGET_NOT_FOUND,
  );
  expect(path?.value).toBe('/missing');
  await pressInDialog(messages.Projects.cancel);
  expect(document.activeElement).toBe(f.named(messages.Files.link));
  expect([box.selectionStart, box.selectionEnd]).toEqual([3, 8]);
  expect(JSON.parse(f.kept() ?? 'null')).toEqual(high);
  expect(localStorage.getItem(firstDraftKey(f.services, 'project'))).toBe(draftWithFile);
  expect(f.send()?.disabled).toBe(false);
  expect(f.repository.createSession).not.toHaveBeenCalled();
});

it('links only the in-memory example from a browser project without offering a host path', async () => {
  const bind = vi.fn();
  const pickFolder = vi.fn();
  fixture.desktop = { pickFolder };
  const f = await open({ ...noModel, mode: 'browser', workspaces: { bind } });
  await f.press(messages.Files.link);
  expect(dialog().textContent).toContain('demo://example-repo');
  expect(dialog().querySelector('input')).toBeNull();
  expect(bind).not.toHaveBeenCalled();
  await pressInDialog(messages.Files.linkExample);
  expect(bind).toHaveBeenCalledExactlyOnceWith('project', 'demo://example-repo');
  expect(pickFolder).not.toHaveBeenCalled();
  expect(f.automation.externalAgents).not.toHaveBeenCalledWith(true);
});

it('does not link a folder or apply an old desktop selection after closing and reopening', async () => {
  const picked = Promise.withResolvers<string | null>();
  const pickFolder = vi.fn(() => picked.promise);
  fixture.desktop = { pickFolder };
  const bind = vi.fn();
  const f = await open({ workspaces: { bind } });
  expect(f.named(messages.Files.link)).toBeDefined();
  await f.press(messages.Files.link);
  const select = control(messages.Files.chooseFolder, dialog());
  assert(select);
  await act(async () => {
    select.click();
    select.click();
  });
  expect(pickFolder).toHaveBeenCalledOnce();
  await pressInDialog(messages.Projects.cancel);
  await f.press(messages.Files.link);
  await act(async () => picked.resolve('/old'));
  await settle();
  expect(dialog().querySelector('input')?.value).toBe('');
  expect(control(messages.Files.link, dialog())?.matches(':disabled')).toBe(true);
  expect(bind).not.toHaveBeenCalled();
  pickFolder.mockRejectedValueOnce(new Error('private host detail')).mockResolvedValueOnce('/new');
  await pressInDialog(messages.Files.chooseFolder);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(
    messages.FirstRequest.pickFailed,
  );
  await pressInDialog(messages.Files.chooseFolder);
  expect(dialog().querySelector('input')?.value).toBe('/new');
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  expect(bind).not.toHaveBeenCalled();
  await pressInDialog(messages.Files.link);
  expect(bind).toHaveBeenCalledExactlyOnceWith('project', '/new');
  expect(document.activeElement).toBe(f.container.querySelector('textarea'));
});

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
