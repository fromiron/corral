// @vitest-environment jsdom
import type { ModelsApi } from '@corral/client';
import { act, type ReactNode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { useModelProfiles } from '../../workbench/useModels.ts';
import { ModelSettingsPage } from './ModelSettingsPage.tsx';
import { provider } from './modelTestDom.ts';

const fixture = vi.hoisted(() => ({
  models: {} as ModelsApi,
  live: true,
  applied: [] as number[],
  // The providers the connections were first drawn with.
  firstProviders: null as number | null,
}));
vi.mock('../../services.tsx', () => ({
  useServices: () => ({ mode: 'server', live: fixture.live, models: fixture.models }),
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: () => async () => true,
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));
vi.mock('../settings/SettingsPage.tsx', () => ({
  SettingsLayout: ({ children }: { children: ReactNode }) => children,
}));
// Each part has its own test; here they only show what the page hands them.
vi.mock('./ModelConnections.tsx', async () => {
  const { useModelSettingsRefresh } = await import('../../workbench/modelSettings.tsx');
  return {
    ModelConnections: ({
      providers,
      onMakeProfile,
      onOpenProfile,
    }: {
      providers: unknown[];
      onMakeProfile: (provider: string, model: string) => void;
      onOpenProfile: (profileId: string) => void;
    }) => {
      const refresh = useModelSettingsRefresh();
      fixture.firstProviders ??= providers.length;
      return (
        <div data-testid="connections">
          <button type="button" onClick={() => onMakeProfile('openai', 'o9')}>
            make o9
          </button>
          <button type="button" onClick={() => onOpenProfile('model-a')}>
            open model-a
          </button>
          <button type="button" onClick={() => void refresh().catch(() => {})}>
            read the lists again
          </button>
        </div>
      );
    },
  };
});
vi.mock('./ModelProfilesEditor.tsx', () => ({
  // Like the editor, it makes the profile a request asks for once per mount and says so.
  ModelProfilesEditor: ({
    request,
    focus,
    onRequestHandled,
  }: {
    request?: { provider: string; model: string; nonce: number } | null;
    focus?: { profileId: string } | null;
    onRequestHandled?: (nonce: number) => void;
  }) => {
    const [draft, setDraft] = useState('');
    const [made, setMade] = useState<string[]>([]);
    const handled = useRef<number | null>(null);
    useEffect(() => {
      if (!request || handled.current === request.nonce) return;
      handled.current = request.nonce;
      fixture.applied.push(request.nonce);
      setMade((list) => [...list, `${request.provider}/${request.model}`]);
      onRequestHandled?.(request.nonce);
    });
    return (
      <div data-testid="profiles">
        <input aria-label="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <span data-testid="request">{made.join(',')}</span>
        <span data-testid="focus">{focus?.profileId ?? ''}</span>
      </div>
    );
  },
}));
vi.mock('./ImageProfileSettings.tsx', () => ({ ImageProfileSettings: () => <p>image panel</p> }));
vi.mock('./LocalAiPanel.tsx', () => ({ LocalAiPanel: () => <p>local ai panel</p> }));
vi.mock('./ModelRoles.tsx', () => ({ ModelRoles: () => <p>roles</p> }));

afterEach(() => {
  vi.unstubAllGlobals();
  fixture.live = true;
});

async function render(behind?: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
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
  fixture.applied = [];
  fixture.firstProviders = null;
  fixture.models = {
    profiles: async () => [],
    auth: async () => [{ providerId: 'openai', name: 'OpenAI' }],
    catalog: async () => [],
    config: async () => ({
      revision: 'r1',
      usingDefaults: false,
      modelProviders: [],
      modelProfiles: [],
    }),
  } as unknown as ModelsApi;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        {behind}
        <ModelSettingsPage />
      </IntlProvider>,
    ),
  );
  return {
    container,
    button: (text: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (item) => item.textContent === text,
      ),
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it('updates open model lists from Settings without another sign-in read or a late rollback', async () => {
  function AvailableModels() {
    const profiles = useModelProfiles();
    return (
      <output>
        {profiles
          ?.filter((p) => p.available)
          .map((p) => p.label)
          .join(', ')}
      </output>
    );
  }
  const page = await render(
    <>
      <AvailableModels />
      <AvailableModels />
    </>,
  );
  try {
    const old = Promise.withResolvers<Awaited<ReturnType<ModelsApi['profiles']>>>();
    fixture.models.profiles = () => old.promise;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const auth = vi.fn(async () => [provider({ signedIn: true, method: 'oauth' })]);
    fixture.models.auth = auth;
    fixture.models.profiles = async () => [
      {
        profileId: 'model-a',
        source: 'connection',
        provider: 'openai',
        providerName: 'OpenAI',
        modelId: 'a',
        modelName: 'Test A',
        available: true,
        method: 'oauth',
        keyConfigured: false,
        subscriptionSupported: true,
        reasoning: null,
        contextWindow: null,
        maxOutputTokens: null,
      },
    ];
    await act(async () => page.button('read the lists again')?.click());
    const names = () =>
      Array.from(page.container.querySelectorAll('output'), (node) => node.textContent);
    expect(names()).toEqual(['OpenAI · Test A', 'OpenAI · Test A']);
    expect(auth).toHaveBeenCalledTimes(1);
    await act(async () => old.resolve([]));
    expect(names()).toEqual(['OpenAI · Test A', 'OpenAI · Test A']);
    fixture.models.profiles = async () => [];
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(names()).toEqual(['', '']);
  } finally {
    await page.unmount();
  }
});

it('shows what is used where, then every part of the models, on one page', async () => {
  const page = await render();
  try {
    const { container } = page;
    expect(container.querySelector('[role="tab"]')).toBeNull();
    const parts = ['roles', 'make o9', 'image panel', 'local ai panel'].map((text) =>
      container.textContent?.indexOf(text),
    );
    expect(parts).not.toContain(-1);
    expect(parts).toEqual([...parts].sort((a, b) => Number(a) - Number(b)));
  } finally {
    await page.unmount();
  }
});

it('hands the profiles a model to make into one, or a profile to open', async () => {
  const page = await render();
  try {
    const { container, button } = page;
    await act(async () => button('make o9')?.click());
    expect(container.querySelector('[data-testid="request"]')?.textContent).toBe('openai/o9');
    await act(async () => button('open model-a')?.click());
    expect(container.querySelector('[data-testid="focus"]')?.textContent).toBe('model-a');
  } finally {
    await page.unmount();
  }
});

it('keeps an unsaved profile when one read of the config fails, and makes a request once', async () => {
  const page = await render();
  try {
    const { container, button } = page;
    await act(async () => button('make o9')?.click());
    expect(fixture.applied).toHaveLength(1);
    const draft = () => container.querySelector<HTMLInputElement>('input[aria-label="draft"]');
    await act(async () => {
      const input = draft();
      if (!input) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'typed-but-unsaved',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const config = fixture.models.config;
    fixture.models.config = async () => {
      throw new Error('offline');
    };
    await act(async () => button('read the lists again')?.click());
    expect(draft()?.value).toBe('typed-but-unsaved');
    fixture.models.config = config;
    await act(async () => button('read the lists again')?.click());
    expect(draft()?.value).toBe('typed-but-unsaved');
    // The request was made into a profile once, not again on a later read.
    expect(fixture.applied).toHaveLength(1);
  } finally {
    await page.unmount();
  }
});

it('draws the connections once the lists are read, so its first rows are not news', async () => {
  const page = await render();
  try {
    expect(fixture.firstProviders).toBe(1);
  } finally {
    await page.unmount();
  }
});

it('on a server started with models off, says so in one line and how to connect one, naming no option', async () => {
  fixture.live = false;
  const page = await render();
  const state = page.container.querySelector('[data-slot="empty-state"]') as HTMLElement;
  expect(state.textContent).toBe(messages.Models.noLive);
  expect(state.querySelectorAll('p')).toHaveLength(0);
  // The server, the CLI and the desktop app each turn models off under another name, so the line
  // names none of them; the word the header already shows is not repeated.
  for (const line of [messages.Models.noLive, ko.Models.noLive])
    expect(line).not.toMatch(/--|no-live|demo|mock-only/);
  expect(messages.Models.noLive).not.toMatch(/simulat/i);
  expect(ko.Models.noLive).not.toContain('시뮬레이션');
  await page.unmount();
});
