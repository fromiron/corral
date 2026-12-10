// @vitest-environment jsdom
import type { ModelsApi } from '@corral/client';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import koMessages from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import type { WorkspacesClient } from '../../demo/workspaces-client.ts';
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { DiagnosticsSettingsPage } from './DiagnosticsSettingsPage.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('./SettingsPage.tsx', () => ({
  SettingsLayout: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => undefined,
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => (
    <a {...props} href={to}>
      {children}
    </a>
  ),
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(projectId?: string, locale: 'en' | 'ko' = 'en') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const show = (id?: string) =>
    act(async () =>
      root.render(
        <IntlProvider
          locale={locale}
          messages={locale === 'ko' ? koMessages : messages}
          timeZone="UTC"
        >
          <SettingsNavigationContext.Provider
            value={{
              projects: [],
              ...(id ? { projectId: id } : {}),
              returnTo: '/projects',
              search: {},
              link: (section) => ({ to: `/settings/${section}`, search: {}, resetScroll: false }),
            }}
          >
            <DiagnosticsSettingsPage />
          </SettingsNavigationContext.Provider>
        </IntlProvider>,
      ),
    );
  await show(projectId);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  return { container, show };
}

async function render(projectId?: string, locale: 'en' | 'ko' = 'en') {
  return (await mount(projectId, locale)).container;
}

const row = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-diagnostic="${id}"]`);

const browserDemo = () => ({
  mode: 'browser',
  live: false,
  models: null,
  harnesses: null,
  workspaces: {
    binding: async () => ({
      bindingId: 'b',
      projectId: 'p',
      path: 'demo://example-repo',
      isGit: true,
      trusted: false,
      verifyCommands: [],
      setupCommand: null,
      setupRevision: 0,
      status: null,
      missing: false,
    }),
  } as unknown as WorkspacesClient,
});

it('says which parts need the local server in the browser demo instead of leaving them blank', async () => {
  fixture.services = browserDemo();
  const container = await render('p');
  for (const id of ['models', 'localAi'])
    expect(row(container, id)?.textContent).toContain('Available with the local server');
  expect(row(container, 'server')?.textContent).toContain('Browser demo');
  expect(row(container, 'pathEngine')).toBeNull();
  expect(row(container, 'folder')?.textContent).toContain('Linked');
});

it('copies a summary without the folder path, a key or a login link', async () => {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  fixture.services = {
    mode: 'server',
    serverVersion: '1.4.0+sk-live-1234567890abcdef',
    live: true,
    harnesses: null,
    models: {
      profiles: async () => [
        {
          profileId: 'default',
          provider: 'openai',
          providerName: 'OpenAI',
          modelId: 'gpt-5',
          modelName: 'GPT-5',
          available: true,
          reasoning: true,
          contextWindow: null,
          maxOutputTokens: null,
          method: 'api_key',
          keyConfigured: true,
          subscriptionSupported: null,
        },
      ],
      auth: async () => [
        {
          providerId: 'openai',
          name: 'OpenAI',
          signedIn: true,
          method: 'api_key',
          methods: { oauth: true, apiKey: true },
          endpoint: null,
          endpointChanged: false,
          subscription: false,
          expiresAt: null,
          login: { state: 'waiting', authUrl: 'https://auth.example/?code=secret-code' },
          source: 'corral',
          permissionsOk: true,
        },
      ],
      catalog: async () => [],
      config: async () => null,
      localAi: async () => ({
        release: 'r',
        models: { meeting: 'm' },
        state: 'error',
        downloadBytes: null,
        progress: null,
        error: 'cannot open /home/someone/.corral/local-ai/model.bin',
        device: { requested: 'cpu', actual: null },
      }),
    } as unknown as ModelsApi,
    workspaces: {
      binding: async () => ({
        bindingId: 'b',
        projectId: 'p',
        path: '/home/someone/private/project',
        isGit: true,
        trusted: true,
        verifyCommands: [],
        setupCommand: null,
        setupRevision: 0,
        status: null,
        missing: false,
      }),
    } as unknown as WorkspacesClient,
  };
  const container = await render('p');
  expect(row(container, 'models')?.textContent).toContain('Connected');
  expect(row(container, 'server')?.textContent).toContain('1.4.0');
  expect(row(container, 'localAi')?.textContent).toContain('Error');
  const copy = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Copy diagnostics',
  );
  expect(copy).toBeDefined();
  await act(async () => copy?.click());
  expect(writeText).toHaveBeenCalledOnce();
  const text = writeText.mock.calls[0]?.[0] ?? '';
  expect(text.split('\n')).toEqual([
    'Corral diagnostics',
    'Model connection: Connected · 1 of 1 models ready · 1 of 1 providers signed in',
    'Server: Local server · 1.4.0',
    'Project source folder: Linked · trusted',
    'File path search: Built-in',
    'Local AI: Error · localAiError',
  ]);
  for (const secret of ['/home/', 'secret-code', 'auth.example', 'model.bin', 'sk-live'])
    expect(text).not.toContain(secret);
  expect(container.textContent).toContain('Diagnostics copied');
});

it('copies the summary in the screen language', async () => {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  fixture.services = browserDemo();
  const container = await render('p', 'ko');
  const copy = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === '진단 정보 복사',
  );
  await act(async () => copy?.click());
  expect(writeText.mock.calls[0]?.[0]?.split('\n')).toEqual([
    'Corral 진단',
    '모델 연결: 로컬 서버에서 사용할 수 있습니다',
    '서버: 브라우저 데모',
    '프로젝트 원본 폴더: 연결됨 · 신뢰하지 않음',
    '파일 경로 검색: 내장',
    '로컬 AI: 로컬 서버에서 사용할 수 있습니다',
  ]);
});

it('gives an endpoint whose last model list fetch failed as the models row cause, in the words of its connection row', async () => {
  const endpoint = (providerId: string, modelFetch: unknown) => ({
    providerId,
    name: providerId,
    signedIn: true,
    method: 'api_key',
    methods: { oauth: false, apiKey: true },
    endpoint: `${providerId}.example.test`,
    endpointChanged: false,
    subscription: false,
    expiresAt: null,
    login: null,
    source: 'corral',
    permissionsOk: true,
    modelCount: 1,
    modelFetch,
  });
  const fetchedAt = '2026-11-11T00:00:00Z';
  let providers = [
    endpoint('never', null),
    endpoint('listed', { kind: 'connected', status: 200, fetchedAt }),
  ];
  fixture.services = {
    mode: 'server',
    serverVersion: '1.4.0',
    live: true,
    harnesses: null,
    workspaces: null,
    models: {
      profiles: async () => [
        {
          profileId: 'listed:alpha',
          source: 'connection',
          provider: 'listed',
          providerName: 'listed',
          modelId: 'alpha',
          modelName: 'alpha',
          available: true,
          reasoning: false,
          contextWindow: null,
          maxOutputTokens: null,
          method: 'api_key',
          keyConfigured: true,
          subscriptionSupported: null,
        },
      ],
      auth: async () => providers,
      catalog: async () => [],
      config: async () => null,
      localAi: async () => ({
        release: 'r',
        models: { meeting: 'm' },
        state: 'ready',
        downloadBytes: null,
        progress: null,
        error: null,
        device: { requested: 'cpu', actual: 'cpu' },
      }),
    } as unknown as ModelsApi,
  };
  const words = messages.Connections.cause.fetch;
  const fine = row(await render(), 'models');
  expect(fine?.textContent).toContain('Connected');
  for (const text of Object.values(words)) expect(fine?.textContent).not.toContain(text);
  expect(fine?.querySelectorAll('p')).toHaveLength(0);

  providers = [
    ...providers,
    endpoint('refused', { kind: 'authentication', status: 401, fetchedAt }),
    endpoint('offline', { kind: 'connection', status: null, fetchedAt }),
  ];
  const failed = row(await render(), 'models');
  expect([...(failed?.querySelectorAll('p') ?? [])].map((p) => p.textContent)).toEqual([
    words.authentication,
    words.connection,
  ]);
  expect(failed?.querySelector('a')?.getAttribute('href')).toBe('/settings/models');
});

const missingFolderA = {
  bindingId: 'binding-a',
  projectId: 'a',
  path: '/srv/project-a',
  isGit: true,
  trusted: true,
  verifyCommands: [],
  setupCommand: null,
  setupRevision: 0,
  status: null,
  missing: true,
};

/** Each project's binding answers only when the test resolves it. */
function heldBindings() {
  const pending = new Map<string, (binding: unknown) => void>();
  fixture.services = {
    mode: 'server',
    live: false,
    models: null,
    harnesses: null,
    workspaces: {
      binding: (projectId: string) =>
        new Promise((resolve) => {
          pending.set(projectId, resolve);
        }),
    } as unknown as WorkspacesClient,
  };
  return (projectId: string, binding: unknown) =>
    act(async () => pending.get(projectId)?.(binding));
}

it("shows the server's path engine and the reason it fell back to the built-in engine", async () => {
  let status: { engine: 'fff' | 'builtIn'; reason?: 'loadFailed' } = {
    engine: 'builtIn',
    reason: 'loadFailed',
  };
  fixture.services = {
    mode: 'server',
    live: false,
    models: null,
    harnesses: null,
    workspaces: null,
    pathEngine: async () => status,
  };
  const container = await render();
  const pathEngine = () => row(container, 'pathEngine')?.textContent ?? '';
  expect(pathEngine()).toContain('Built-in');
  expect(pathEngine()).toContain('The FFF module could not be loaded');
  status = { engine: 'fff' };
  expect(pathEngine()).toContain('File path search');
  const again = await render();
  expect(row(again, 'pathEngine')).toBeNull();
});

it('says the path engine could not be checked when the server does not answer', async () => {
  fixture.services = {
    mode: 'server',
    live: false,
    models: null,
    harnesses: null,
    workspaces: null,
    pathEngine: async () => {
      throw new Error('SERVER_UNAVAILABLE');
    },
  };
  const container = await render();
  expect(row(container, 'pathEngine')?.textContent).toContain('Could not check');
});

it("shows the new settings project's folder when the previous project's answer arrives last", async () => {
  const answer = heldBindings();
  const { container, show } = await mount('a');
  const folder = () => row(container, 'folder')?.textContent ?? '';
  await show('b');
  expect(folder()).toContain('Checking');
  await answer('b', null);
  expect(folder()).toContain('Not linked');
  await answer('a', missingFolderA);
  expect(folder()).toContain('Not linked');
  expect(folder()).not.toContain('project-a');
  expect(folder()).not.toContain('Folder missing');
});

it("does not keep showing the previous project's folder while the new one is checked", async () => {
  const answer = heldBindings();
  const { container, show } = await mount('a');
  const folder = () => row(container, 'folder')?.textContent ?? '';
  await answer('a', missingFolderA);
  expect(folder()).toContain('project-a');
  await show('b');
  expect(folder()).toContain('Checking');
  expect(folder()).not.toContain('project-a');
});
