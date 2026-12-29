// @vitest-environment jsdom
import type { ModelProfileView, ModelsApi } from '@corral/client';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { useModelProfiles } from '../../workbench/useModels.ts';
import { ModelSettingsPage } from './ModelSettingsPage.tsx';
import { click, control, field, provider, type } from './modelTestDom.ts';

const fixture = vi.hoisted(() => ({
  models: {} as ModelsApi,
  live: true,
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
vi.mock('./ModelConnections.tsx', async (importOriginal) => {
  const { ModelConnections } = await importOriginal<typeof import('./ModelConnections.tsx')>();
  const { useModelSettingsRefresh } = await import('../../workbench/modelSettings.tsx');
  return {
    ModelConnections: (props: ComponentProps<typeof ModelConnections>) => {
      const refresh = useModelSettingsRefresh();
      fixture.firstProviders ??= props.providers.length;
      return (
        <>
          <ModelConnections {...props} />
          <button type="button" onClick={() => void refresh().catch(() => {})}>
            read the lists again
          </button>
        </>
      );
    },
  };
});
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
  fixture.firstProviders = null;
  fixture.models = {
    profiles: async () => [],
    auth: async () => [provider({})],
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

it('requires confirmation to move a chat key and manages just the decision key afterward', async () => {
  const page = await render();
  try {
    const config = await fixture.models.config();
    let dedicated = false;
    const choices = () => [
      { provider: 'openai', name: 'OpenAI', dedicated, shared: !dedicated, canMove: !dedicated },
    ];
    fixture.models.config = async () => ({ ...config, decisionProviders: choices() });
    fixture.models.setDecisionKey = vi.fn(async (_provider, change) => {
      dedicated = !!change;
      return choices();
    });
    await click(page.button('read the lists again'));
    await click(control('Move to Decisions only'));
    expect(fixture.models.setDecisionKey).not.toHaveBeenCalled();
    await click(control('Confirm move'));
    expect(fixture.models.setDecisionKey).toHaveBeenCalledWith('openai', { move: true });
    expect(control('Move to Decisions only')).toBeUndefined();
    await click(control('Replace key'));
    expect(field('API key')?.value).toBe('');
    await type(field('API key'), 'test-decision-key');
    await click(control('Save key'));
    expect(fixture.models.setDecisionKey).toHaveBeenLastCalledWith('openai', {
      key: 'test-decision-key',
    });
    expect(field('API key')).toBeUndefined();
    await click(control('Remove key'));
    await click(control('Confirm removal'));
    expect(fixture.models.setDecisionKey).toHaveBeenLastCalledWith('openai', null);
  } finally {
    await page.unmount();
  }
});

const connectedModel = (id: string): ModelProfileView => ({
  profileId: `model-${id}`,
  source: 'connection',
  provider: 'openai',
  providerName: 'OpenAI',
  modelId: id,
  modelName: `Test ${id.toUpperCase()}`,
  available: true,
  method: 'oauth',
  keyConfigured: false,
  subscriptionSupported: true,
  reasoning: null,
  contextWindow: null,
  maxOutputTokens: null,
});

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
    fixture.models.profiles = async () => [connectedModel('a')];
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
    const parts = ['roles', 'Connections', 'image panel', 'local ai panel'].map((text) =>
      container.textContent?.indexOf(text),
    );
    expect(parts).not.toContain(-1);
    expect(parts).toEqual([...parts].sort((a, b) => Number(a) - Number(b)));
  } finally {
    await page.unmount();
  }
});

it('shows connections without a hidden profile editor or an empty profile prompt', async () => {
  const page = await render();
  try {
    expect(control('Connect: OpenAI')).toBeDefined();
    expect(
      page.container.querySelector('[data-settings-row="models:profiles"], #models-profiles'),
    ).toBeNull();
    expect(page.container.textContent).not.toMatch(/Profiles|Use a profile to name a model/);
    expect(control('Add profile')).toBeUndefined();
  } finally {
    await page.unmount();
  }
});

it('keeps a filtered connection and its last switch state when a config refresh fails', async () => {
  const page = await render();
  try {
    const config = await fixture.models.config();
    const models = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(connectedModel);
    fixture.models.auth = async () => [
      provider({ signedIn: true, method: 'oauth', modelCount: 6 }),
    ];
    fixture.models.profiles = async () =>
      models.map((model) =>
        model.modelId === 'b' ? { ...model, disabled: true, available: false } : model,
      );
    fixture.models.config = async () => ({
      ...config,
      disabledModels: [{ provider: 'openai', model: 'b' }],
    });
    await click(page.button('read the lists again'));
    await click(page.container.querySelector('[data-connection-row]'));
    await type(field('Filter models'), 'Test B');
    const state = () =>
      page.container.querySelector('li [role="switch"]')?.getAttribute('aria-checked');
    expect(state()).toBe('false');
    fixture.models.config = async () => {
      throw new Error('offline');
    };
    await click(page.button('read the lists again'));
    expect(field('Filter models')?.value).toBe('Test B');
    expect(state()).toBe('false');
    fixture.models.config = async () => ({ ...config, revision: 'r2' });
    fixture.models.profiles = async () => models;
    await click(page.button('read the lists again'));
    expect(field('Filter models')?.value).toBe('Test B');
    expect(state()).toBe('true');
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
