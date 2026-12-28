// @vitest-environment jsdom

import type { AssistantDraft, AssistantProfile, WorkspaceStatus } from '@corral/contracts';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import type { ProfileInfo } from '../../workbench/useModels.ts';
import { AssistantPage } from './AssistantPage.tsx';

const words = messages.Assistant;
const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  profiles: [] as ProfileInfo[],
  readers: new Set<() => void>(),
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../workbench/useModels.ts', async (original) => {
  const real = await original<typeof import('../../workbench/useModels.ts')>();
  const { useSyncExternalStore } = await import('react');
  const listen = (change: () => void) => {
    fixture.readers.add(change);
    return () => fixture.readers.delete(change);
  };
  return {
    reloadModelProfiles: real.reloadModelProfiles,
    useModelProfiles: () => {
      const listed = useSyncExternalStore(listen, () => fixture.profiles);
      const read = real.useModelProfiles(true);
      return fixture.services.models ? read : listed;
    },
  };
});

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const empty = { rows: [], more: 0 };
const nothing: WorkspaceStatus = {
  readAt: '2026-12-24T00:00:00.000Z',
  waiting: empty,
  finished: empty,
  running: empty,
};
const row = (sessionId: string, state: WorkspaceStatus['waiting']['rows'][number]['state']) => ({
  sessionId,
  projectId: 'default',
  projectName: '',
  title: sessionId,
  state,
  runId: `run_${sessionId}`,
  at: '2026-12-24T00:00:00.000Z',
});
const saved = (draft: AssistantDraft): AssistantProfile => ({
  ...draft,
  revision: 1,
  updatedAt: '2026-12-24T00:00:00.000Z',
});
const newConversationModel = async () => ({ choice: null, revision: '1' });
const connected: ProfileInfo = { profileId: 'model-a', label: 'Model A', available: true };

async function settle() {
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function open({
  held = null,
  profiles = [],
  status = nothing,
  agents = [],
  models,
}: {
  held?: AssistantProfile | null | Error;
  profiles?: ProfileInfo[];
  status?: WorkspaceStatus | Error;
  agents?: object[];
  models?: object;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let kept = held;
  const save = vi.fn(async ({ draft }: { draft: AssistantDraft }) => {
    kept = saved(draft);
    return kept;
  });
  const client = {
    profile: vi.fn(async () => {
      if (kept instanceof Error) throw kept;
      return kept;
    }),
    save,
    status: vi.fn(async () => {
      if (status instanceof Error) throw status;
      return status;
    }),
  };
  const createSession = vi.fn();
  fixture.profiles = profiles;
  fixture.services = {
    mode: 'server',
    live: true,
    workspaceId: 'w',
    assistant: client,
    meetingBots: {
      list: async () => ({
        bots: [
          { botId: 'b', revision: 1, name: 'Loop', aliases: ['고리'], prompt: '', face: 'cat' },
        ],
        teams: [],
      }),
    },
    repository: { listSessions: async () => [], createSession },
    workspaces: {},
    models,
    automation: { externalAgents: async () => ({ presets: [], agents }) },
  };
  const root = createRootRoute({
    component: () => (
      <SettingsNavigationContext.Provider
        value={{
          projects: [],
          returnTo: '/assistant',
          search: {},
          link: (section) => ({
            to: '/assistant',
            search: { settings: section },
            resetScroll: false,
          }),
        }}
      >
        <Outlet />
      </SettingsNavigationContext.Provider>
    ),
  });
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: path === '/assistant' ? AssistantPage : () => null,
    });
  const router = createRouter({
    routeTree: root.addChildren([page('/assistant'), page('/inbox'), page('/sessions/$sessionId')]),
    history: createMemoryHistory({ initialEntries: ['/assistant'] }),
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
  const input = () => container.querySelector('textarea')!;
  return {
    container,
    client,
    save,
    createSession,
    input,
    write: async (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
      const type = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    async connect() {
      fixture.profiles = [connected];
      await act(async () => {
        for (const read of fixture.readers) read();
      });
      await settle();
    },
    heal: () => {
      kept = null;
    },
  };
}

const dialog = () => document.querySelector('[role="dialog"]');
const button = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find(
    (item) => item.textContent?.trim() === label,
  );
const press = async (label: string) => {
  await act(async () => button(label)!.click());
  await settle();
};

it('keeps what was written while a model is connected, and asks for the setup once', async () => {
  const f = await open();
  expect(f.container.textContent).toContain('안녕하세요, 코리입니다.');
  expect(f.container.textContent).not.toContain(words.status);
  expect(dialog()).toBeNull();
  await f.write(f.input(), '이 저장소를 정리해 줘');
  expect(button(words.connect)).toBeDefined();
  await f.connect();
  expect(dialog()?.textContent).toContain(words.start);
  expect(f.input().value).toBe('이 저장소를 정리해 줘');
  await press(words.start);
  expect(f.save).toHaveBeenCalledExactlyOnceWith({
    expectedRevision: 0,
    draft: { name: '코리', face: 'horse' },
  });
  expect(dialog()).toBeNull();
  expect(f.input().value).toBe('이 저장소를 정리해 줘');
  expect(f.createSession).not.toHaveBeenCalled();
});

it.each([
  ['a key in the environment', async () => [{ providerId: 'cloud', source: 'environment' }], true],
  ['a key saved here', async () => [{ providerId: 'cloud', source: 'corral' }], false],
  ['a source that cannot be read', async () => Promise.reject(new Error('offline')), false],
])(
  'the first setup keeps its model and shows where its key comes from: %s',
  async (_, auth, environment) => {
    const profile = {
      profileId: 'cloud:one',
      source: 'connection',
      provider: 'cloud',
      providerName: 'Cloud',
      modelId: 'one',
      modelName: 'Cloud One',
      available: true,
    };
    await open({ models: { profiles: async () => [profile], auth, newConversationModel } });
    const field = dialog()?.querySelector('[data-slot="model-picker-trigger"]');
    expect(field?.textContent).toContain('Cloud One');
    expect(field?.textContent?.includes(messages.Connections.environmentCredential)).toBe(
      environment,
    );
  },
);

it('keeps the defaults when the setup is put off after a change', async () => {
  const f = await open({ profiles: [connected] });
  await f.write(dialog()!.querySelector('input')!, '다른 이름');
  await press(words.later);
  expect(f.save).toHaveBeenCalledExactlyOnceWith({
    expectedRevision: 0,
    draft: { name: '코리', face: 'horse' },
  });
  expect(dialog()).toBeNull();
});

it('does not save a name a bot is already called by, in either language', async () => {
  const f = await open({ profiles: [connected] });
  await f.write(dialog()!.querySelector('input')!, '고리');
  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(words.nameTaken);
  expect((button(words.start) as HTMLButtonElement).disabled).toBe(true);
  await f.write(dialog()!.querySelector('input')!, 'Moa');
  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(words.nameTaken);
  expect((button(words.start) as HTMLButtonElement).disabled).toBe(true);
});

it('neither greets nor asks for the setup when the profile cannot be read', async () => {
  const f = await open({ held: new Error('unreadable'), profiles: [connected] });
  expect(f.container.textContent).toContain(words.unreadable);
  expect(f.container.textContent).not.toContain('안녕하세요');
  expect(dialog()).toBeNull();
  f.heal();
  await press(words.again);
  expect(f.container.textContent).toContain('안녕하세요, 코리입니다.');
  expect(dialog()).not.toBeNull();
});

it('never folds what waits for an answer, and folds the rest after three', async () => {
  const many = (name: string, state: 'question' | 'succeeded' | 'running') => ({
    rows: Array.from({ length: 5 }, (_, index) => row(`${name}${index + 1}`, state)),
    more: 0,
  });
  const f = await open({
    held: saved({ name: '코리', face: 'horse' }),
    profiles: [connected],
    status: {
      ...nothing,
      waiting: many('질문', 'question'),
      finished: many('끝', 'succeeded'),
      running: many('작업', 'running'),
    },
  });
  const shown = () =>
    [...f.container.querySelectorAll('[data-work-state]')].map((item) =>
      item.getAttribute('data-work-state'),
    );
  const times = (count: number, state: string) => Array.from({ length: count }, () => state);
  expect(shown()).toEqual([
    ...times(5, 'question'),
    ...times(3, 'succeeded'),
    ...times(3, 'running'),
  ]);
  await press('4개 더 보기');
  expect(shown()).toHaveLength(15);
});

it('shows what a finished run left, before calling it done', async () => {
  const left = (
    sessionId: string,
    result: NonNullable<WorkspaceStatus['finished']['rows'][number]['result']>,
  ) => ({ ...row(sessionId, 'succeeded'), result });
  const f = await open({
    held: saved({ name: '코리', face: 'horse' }),
    profiles: [connected],
    status: {
      ...nothing,
      finished: {
        more: 0,
        rows: [
          left('검사', { changedFiles: 2, checks: 'fail', unapplied: true }),
          left('반영', { changedFiles: 1, checks: 'pass', unapplied: true }),
          left('끝', { changedFiles: null, checks: null, unapplied: null }),
        ],
      },
    },
  });
  const said = [...f.container.querySelectorAll<HTMLElement>('[data-work-state]')].map(
    (item) => item.textContent,
  );
  expect(said[0]).toMatch(/파일 2개 변경 · 반영 전검사 실패$/);
  expect(said[1]).toMatch(/파일 1개 변경 · 검사 통과반영 전$/);
  expect(said[2]).toMatch(/완료$/);
});

it('says the status could not be read, apart from having nothing to show', async () => {
  const held = saved({ name: '코리', face: 'horse' });
  const quiet = await open({ held, profiles: [connected] });
  expect(quiet.container.textContent).toContain(words.nothing);
  for (const dispose of disposals.splice(0)) await dispose();
  const f = await open({ held, profiles: [connected], status: new Error('down') });
  expect(f.container.textContent).toContain(words.statusFailed);
  expect(f.container.textContent).not.toContain(words.nothing);
});

it('starts with an external agent when no managed model is connected', async () => {
  const agent = (agentId: string, modes: string[]) => ({
    agentId,
    name: agentId,
    preset: 'custom',
    command: [agentId],
    observed: {
      binary: 'found',
      auth: 'accepted',
      runnable: 'ready',
      catalog: {
        state: 'reported',
        modelConfigId: 'model',
        defaultModelId: null,
        options: [],
        probeWarnings: [],
        failure: null,
        confirmed: [],
        models: [
          {
            modelId: `${agentId}-model`,
            name: `${agentId} model`,
            options: [
              {
                id: 'mode',
                category: 'mode',
                choices: modes.map((value) => ({ value, name: value })),
              },
            ],
          },
        ],
      },
    },
  });
  const f = await open({ agents: [agent('writer', ['default']), agent('reader', ['read-only'])] });
  expect(dialog()?.textContent).toContain('reader model');
  expect(dialog()?.textContent).not.toContain('writer model');
  await press(words.start);
  expect(button(words.connect)).toBeUndefined();
  expect(f.container.textContent).toContain('reader model');
});
