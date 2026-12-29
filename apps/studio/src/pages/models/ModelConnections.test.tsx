// @vitest-environment jsdom
import {
  ApiError,
  type CatalogProvider,
  type ModelConfig,
  type ModelProfileView,
  type ModelsApi,
  type ProviderAuthView,
} from '@corral/client';
import { DesignKitProvider } from '@corral/react/components';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ModelConnections } from './ModelConnections.tsx';
import {
  all,
  click,
  control,
  field,
  key,
  provider,
  settle,
  stubBrowser,
  type,
  visibleText,
} from './modelTestDom.ts';

const fixture = vi.hoisted(() => ({ models: {} as Partial<ModelsApi>, refresh: vi.fn() }));
vi.mock('../../services.tsx', () => ({
  useServices: () => ({ mode: 'server', live: true, models: fixture.models }),
}));
vi.mock('../../workbench/modelSettings.tsx', () => ({
  useModelSettingsRefresh: () => fixture.refresh,
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: () => async () => true,
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));

const view = (patch: Partial<ModelProfileView>): ModelProfileView => ({
  profileId: `${patch.provider}:${patch.modelId}`,
  source: 'connection',
  provider: 'openai',
  providerName: 'OpenAI',
  modelId: 'gpt-6',
  modelName: null,
  available: true,
  reasoning: false,
  imageInput: false,
  contextWindow: 128_000,
  maxOutputTokens: 4096,
  method: 'oauth',
  keyConfigured: true,
  subscriptionSupported: null,
  ...patch,
});

const config: ModelConfig = {
  revision: 'r1',
  usingDefaults: false,
  modelProfiles: [{ id: 'model-a', provider: 'openai', model: 'gpt-6-luna' }],
  modelProviders: [
    {
      id: 'hive',
      name: 'Hive',
      baseUrl: 'https://api.hive.example/v1',
      access: 'api_key',
      models: [],
    },
  ],
};

const providers: ProviderAuthView[] = [
  provider({
    providerId: 'openai',
    name: 'OpenAI',
    signedIn: true,
    method: 'oauth',
    subscription: true,
    source: 'corral',
    modelCount: 14,
    expiresAt: '2026-11-12T08:00:00Z',
  }),
  provider({
    providerId: 'anthropic',
    name: 'Anthropic',
    methods: { oauth: true, apiKey: true },
    signedIn: true,
    method: 'api_key',
    source: 'corral',
    modelCount: 44,
  }),
  provider({
    providerId: 'google',
    name: 'Google',
    methods: { oauth: false, apiKey: true },
    signedIn: true,
    method: 'api_key',
    source: 'environment',
    modelCount: 12,
  }),
  provider({ providerId: 'mistral', name: 'Mistral', methods: { oauth: false, apiKey: true } }),
  provider({
    providerId: 'hive',
    name: 'Hive',
    endpoint: 'api.hive.example',
    methods: { oauth: false, apiKey: true },
    signedIn: true,
    method: 'api_key',
    source: 'corral',
    modelCount: 2,
    modelFetch: { kind: 'authentication', status: 401, fetchedAt: '2026-11-11T00:00:00Z' },
  }),
];

const profiles: ModelProfileView[] = [
  view({ profileId: 'model-a', source: 'profile', modelId: 'gpt-6-luna', modelName: 'GPT-6 Luna' }),
  ...Array.from({ length: 13 }, (_, i) =>
    view({
      modelId: `gpt-6-${i}`,
      modelName: `GPT-6 Mini ${i}`,
      reasoning: i === 0,
      imageInput: i === 0,
      reasoningCapabilities: { providerDefault: true, levels: ['low', 'medium', 'high'] },
    }),
  ),
  view({
    provider: 'hive',
    providerName: 'Hive',
    modelId: 'deepseek-v4',
    modelName: null,
    reasoning: true,
    // The levels are the server's, for the address the endpoint is on.
    reasoningCapabilities: {
      providerDefault: true,
      levels: ['off', 'minimal', 'low', 'medium', 'high'],
    },
  }),
  view({ provider: 'hive', providerName: 'Hive', modelId: 'qwen-4', modelName: null }),
];

const catalog: CatalogProvider[] = [
  {
    providerId: 'hive',
    name: 'Hive',
    endpoint: true,
    methods: { oauth: false, apiKey: true },
    models: ['deepseek-v4', 'qwen-4'].map((id) => ({
      id,
      name: id,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      limits: {
        contextWindow: { value: 128_000, source: id === 'qwen-4' ? 'catalog' : 'config' },
        maxOutput: { value: 4096, source: 'default' },
        reasoning: { value: id === 'deepseek-v4', source: 'response' },
        imageInput: { value: false, source: 'default' },
      },
    })),
  },
];

let root: Root;
let container: HTMLElement;
async function show(
  list = providers,
  {
    models = profiles,
    settings = config,
  }: { models?: ModelProfileView[]; settings?: ModelConfig } = {},
) {
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider>
          <ModelConnections
            providers={list}
            catalog={catalog}
            profiles={models}
            config={settings}
          />
        </DesignKitProvider>
      </IntlProvider>,
    ),
  );
}
const row = (name: string) =>
  all('article[data-connection]').find((el) => el.getAttribute('aria-label') === name);
const toggle = (name: string) => click(row(name)?.querySelector('[data-connection-row]'));
const live = () =>
  container.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? '';
const hive = (patch: Partial<ProviderAuthView> = {}) =>
  provider({
    providerId: 'hive',
    name: 'Hive',
    endpoint: 'api.hive.example',
    methods: { oauth: false, apiKey: true },
    signedIn: true,
    method: 'api_key',
    source: 'corral',
    modelCount: 2,
    modelFetch: { kind: 'connected', status: 200, fetchedAt: '2026-11-11T00:00:00Z' },
    ...patch,
  });
const unused: ModelConfig = { ...config, modelProfiles: [] };
const fetched = {
  kind: 'connected' as const,
  status: 200,
  fetchedAt: '2026-11-11T00:00:00Z',
  modelCount: 2,
};

beforeEach(() => {
  stubBrowser();
  fixture.refresh = vi.fn(async () => {});
  fixture.models = {};
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Connections tab', () => {
  it('can star a model without changing availability or reloading settings', async () => {
    await show();
    await toggle('OpenAI');
    await click(control('Add GPT-6 Mini 3 to favorites'));
    expect(control('Remove GPT-6 Mini 3 from favorites')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    const availability = control('Remove GPT-6 Mini 3 from favorites')
      ?.closest('li')
      ?.querySelector('[role="switch"]');
    expect(availability?.getAttribute('aria-checked')).toBe('true');
    expect(fixture.refresh).not.toHaveBeenCalled();
    await click(control('Remove GPT-6 Mini 3 from favorites'));
    expect(control('Add GPT-6 Mini 3 to favorites')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps switched-off models in place and limits bulk changes to the filtered connection', async () => {
    fixture.models.setModelAvailability = vi.fn(async () => ({
      revision: 'r3',
      disabledModels: [],
    }));
    const luna = () =>
      all('li', row('OpenAI'))
        .find((item) => visibleText(item).startsWith('GPT-6 Luna'))
        ?.querySelector('[role="switch"]');
    await show();
    await toggle('OpenAI');
    expect(luna()?.getAttribute('aria-checked')).toBe('true');
    await click(luna());
    expect(fixture.models.setModelAvailability).toHaveBeenCalledWith({
      revision: 'r1',
      provider: 'openai',
      models: ['gpt-6-luna'],
      enabled: false,
    });
    await show(providers, {
      models: profiles.map((item) =>
        item.modelId === 'gpt-6-luna' ? { ...item, available: false, disabled: true } : item,
      ),
      settings: {
        ...config,
        revision: 'r2',
        disabledModels: [{ provider: 'openai', model: 'gpt-6-luna' }],
      },
    });
    expect(luna()?.getAttribute('aria-checked')).toBe('false');
    expect(visibleText(row('OpenAI'))).toContain('13 of 14 enabled');
    await click(luna());
    expect(fixture.models.setModelAvailability).toHaveBeenLastCalledWith({
      revision: 'r2',
      provider: 'openai',
      models: ['gpt-6-luna'],
      enabled: true,
    });
    await type(field(messages.Connections.filter), 'Mini 1');
    await click(control('Disable matches'));
    expect(fixture.models.setModelAvailability).toHaveBeenLastCalledWith({
      revision: 'r2',
      provider: 'openai',
      models: expect.arrayContaining(['gpt-6-1', 'gpt-6-10', 'gpt-6-11', 'gpt-6-12']),
      enabled: false,
    });
    expect(vi.mocked(fixture.models.setModelAvailability).mock.lastCall?.[0].models).toHaveLength(
      4,
    );
  });

  it('refreshes a stale toggle without retrying it or changing the displayed setting', async () => {
    fixture.models.setModelAvailability = vi
      .fn()
      .mockRejectedValue(new ApiError(409, 'REVISION_CONFLICT', 'Changed'));
    await show([hive()]);
    await toggle('Hive');
    await click(row('Hive')?.querySelector('[role="switch"]'));
    expect(fixture.refresh).toHaveBeenCalledOnce();
    expect(fixture.models.setModelAvailability).toHaveBeenCalledOnce();
    expect(row('Hive')?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(row('Hive')?.querySelector('[role="alert"]')?.textContent).toContain('Changed');
  });

  it('reads quota on demand and gives a meter only to a reported positive limit', async () => {
    fixture.models.providerQuota = vi.fn(async () => ({
      providerId: 'openai',
      source: 'response_headers' as const,
      observedAt: '2026-12-07T00:00:00.000Z',
      status: 'reported' as const,
      windows: [
        { label: 'Requests', unit: 'requests', remaining: 12, limit: null, resetAt: null },
        { label: 'Tokens', unit: 'tokens', remaining: 0, limit: 100, resetAt: null },
      ],
    }));
    await show();
    await toggle('OpenAI');
    expect(fixture.models.providerQuota).not.toHaveBeenCalled();
    await click(control('Check remaining quota'));
    expect(fixture.models.providerQuota).toHaveBeenCalledWith('openai');
    const open = row('OpenAI');
    expect(open?.textContent).toContain('12 remaining');
    expect(open?.textContent).toContain('Observed at');
    expect(open?.textContent).toContain('Model response headers');
    expect(open?.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(open?.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('Tokens');
  });

  it('clears the previous connection quota and labels a response without a quota report', async () => {
    fixture.models.providerQuota = vi.fn(async () => ({
      providerId: 'hive',
      source: 'response_headers' as const,
      observedAt: '2026-12-07T00:00:00.000Z',
      status: 'not_reported' as const,
      windows: [],
    }));
    await show([hive({ quotaRevision: '1' })]);
    await toggle('Hive');
    await click(control('Check remaining quota'));
    expect(row('Hive')?.textContent).toContain('Remaining quota was not reported.');
    expect(row('Hive')?.textContent).toContain('Observed at');
    expect(row('Hive')?.querySelector('[role="progressbar"]')).toBeNull();

    await show([hive({ quotaRevision: '2' })]);
    expect(row('Hive')?.textContent).not.toContain('Remaining quota was not reported.');
    expect(control('Check remaining quota')).toBeDefined();
    expect(fixture.models.providerQuota).toHaveBeenCalledTimes(1);
  });

  it('says nothing was observed yet for an unsupported quota, and names a failed check and its next step', async () => {
    fixture.models.providerQuota = vi.fn(async () => ({
      providerId: 'hive',
      source: 'response_headers' as const,
      observedAt: '2026-12-07T00:00:00.000Z',
      status: 'unsupported' as const,
      windows: [],
    }));
    await show([hive({ quotaRevision: '1' })]);
    await toggle('Hive');
    await click(control('Check remaining quota'));
    const unsupported = row('Hive')?.textContent ?? '';
    expect(unsupported).toContain(messages.ProviderQuota.unsupported);
    expect(unsupported).not.toContain(messages.ProviderQuota.source.response_headers);
    expect(unsupported).not.toContain('Checked at');

    fixture.models.providerQuota = vi.fn(async () => {
      throw new Error('offline');
    });
    await click(control('Check remaining quota'));
    const alert = row('Hive')?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(messages.ProviderQuota.failed);
    expect(alert?.textContent).toContain(messages.ProviderQuota.failedNext);
  });

  it('shows each connection as one line: the method and count, or the one thing to do', async () => {
    await show();
    // Rows that need the person come first, then the connected ones, each by name.
    expect(all('article[data-connection]').map((el) => el.getAttribute('aria-label'))).toEqual([
      'Hive',
      'Mistral',
      'Anthropic',
      'Google',
      'OpenAI',
    ]);
    expect(visibleText(row('OpenAI'))).toBe('OpenAI Subscription · 14 models');
    expect(visibleText(row('Anthropic'))).toBe('Anthropic API key · 44 models');
    expect(visibleText(row('Google'))).toBe('Google Environment key · 12 models');
    // Nothing to do about a token's expiry, so it is not on the row.
    expect(container.textContent).not.toMatch(/valid until|expires/i);
    expect(visibleText(row('Mistral'))).toBe('Mistral Not connected Connect');
    expect(control('Connect: Mistral')).toBeDefined();
    expect(visibleText(row('Hive'))).toBe('Hive Key refused Enter the key again');
    // The page shows the list and one Add action; no description paragraph.
    expect(control('Add provider')).toBeDefined();
    expect(all('p', container).filter((p) => visibleText(p).length > 40)).toEqual([]);
  });

  it('shows the latest release before an older model with a saved profile in the connection list', async () => {
    await show(providers, {
      models: [
        view({
          source: 'profile',
          profileId: 'saved',
          modelId: 'nova-4',
          modelName: 'Nova 4',
          releaseDate: '2026-05-03',
        }),
        view({ modelId: 'nova-flash', modelName: 'Nova Flash', releaseDate: '2026-11-18' }),
        view({ modelId: 'nova-3', modelName: 'Nova 3', releaseDate: '2025-01-01' }),
      ],
    });
    await toggle('OpenAI');
    const list = all('ul').find((el) => el.getAttribute('aria-label') === 'Models of OpenAI');
    expect(all('li', list).map((li) => visibleText(li).split(' 128k')[0])).toEqual([
      'Nova Flash',
      'Nova 4',
      'Nova 3',
    ]);
  });

  it('a connected provider expands into its models, with a filter for a long list', async () => {
    await show();
    await click(row('OpenAI')?.querySelector('[data-connection-row]'));
    const list = all('ul').find((el) => el.getAttribute('aria-label') === 'Models of OpenAI');
    expect(list).toBeDefined();
    // The named profile's model and the 13 connected ones.
    expect(all('li', list).length).toBe(14);
    const mini = all('li', list).find((li) => visibleText(li).startsWith('GPT-6 Mini 0'));
    expect(mini?.querySelector('[data-mark="context"]')?.textContent).toBe('128k');
    expect(mini?.querySelector('[data-mark="reasoning"]')).not.toBeNull();
    expect(mini?.querySelector('[data-mark="image"]')).not.toBeNull();
    expect(control('Add GPT-6 Luna to favorites', list)).toBeDefined();
    expect(control('Add GPT-6 Mini 3 to favorites', list)).toBeDefined();
    expect(control(/^(Open profile|Make a profile)/, list)).toBeUndefined();
    expect(list?.textContent).not.toContain('model-a');

    const filter = field('Filter models', row('OpenAI'));
    expect(filter).toBeDefined();
    await type(filter, 'mini 1');
    expect(all('li', list).map((li) => visibleText(li).split(' ').slice(0, 4).join(' '))).toEqual([
      'GPT-6 Mini 1 128k',
      'GPT-6 Mini 10 128k',
      'GPT-6 Mini 11 128k',
      'GPT-6 Mini 12 128k',
    ]);
    expect(control('Disconnect OpenAI')).toBeDefined();
  });

  it('a connection kept only for the profiles that use it says so, not "no models"', async () => {
    // The borrowed Codex sign-in, still named by a profile after Corral's own OpenAI sign-in.
    const codex = provider({
      providerId: 'openai-codex',
      name: 'Codex CLI',
      methods: { oauth: true, apiKey: false },
      signedIn: true,
      method: 'oauth',
      source: 'codex-cli',
      modelCount: 0,
    });
    const named = {
      ...config,
      modelProfiles: [{ id: 'old-codex', provider: 'openai-codex', model: 'gpt-6' }],
    };
    await show([codex], { settings: named });
    expect(visibleText(row('Codex CLI'))).toBe('Codex CLI Used by saved models · old-codex');
  });

  it("an endpoint's values say where they came from unless the config set them", async () => {
    fixture.models = {
      refreshEndpointModels: vi.fn(async () => ({
        kind: 'connected' as const,
        status: 200,
        fetchedAt: '2026-11-11T00:00:00Z',
        modelCount: 2,
      })),
    };
    await show();
    await click(row('Hive')?.querySelector('[data-connection-row]'));
    const hive = row('Hive');
    const qwen = all('li', hive).find((li) => visibleText(li).startsWith('qwen-4'));
    const deepseek = all('li', hive).find((li) => visibleText(li).startsWith('deepseek-v4'));
    expect(qwen?.querySelector('[data-mark="context"]')?.getAttribute('title')).toContain(
      'from models.dev',
    );
    expect(deepseek?.querySelector('[data-mark="context"]')?.getAttribute('title')).not.toContain(
      '(',
    );
    expect(deepseek?.querySelector('[data-mark="reasoning"]')?.getAttribute('title')).toContain(
      'from the address',
    );
    expect(deepseek?.querySelector('[data-mark="reasoning"]')?.getAttribute('title')).toContain(
      'Off, Minimal, Low, Medium, High',
    );
    expect(control('Edit address')).toBeDefined();
    expect(control('Remove Hive')).toBeDefined();
    await click(control('Refresh models'));
    await settle();
    expect(fixture.models.refreshEndpointModels).toHaveBeenCalledWith('hive', 'r1');
    expect(fixture.refresh).toHaveBeenCalled();
  });
  it('offers Disconnect only for a sign-in or key Corral holds itself', async () => {
    const borrowed = provider({
      providerId: 'openai-codex',
      name: 'Codex CLI',
      methods: { oauth: true, apiKey: false },
      signedIn: true,
      method: 'oauth',
      source: 'codex-cli',
      modelCount: 0,
    });
    await show([...providers, borrowed]);
    const offered = async (name: string) => {
      await toggle(name);
      const found = control(`Disconnect ${name}`, row(name));
      await toggle(name);
      return found !== undefined;
    };
    expect(await offered('OpenAI')).toBe(true);
    expect(await offered('Anthropic')).toBe(true);
    // A key from the environment and a borrowed login are not Corral's to remove.
    expect(await offered('Google')).toBe(false);
    await toggle('Codex CLI');
    expect(control('Disconnect Codex CLI')).toBeUndefined();
    expect(control('Sign in to Corral instead', row('Codex CLI'))).toBeDefined();
  });

  it('removes an endpoint from the config first and its key only after that is saved', async () => {
    const calls: string[] = [];
    fixture.models = {
      saveConfig: vi.fn(async () => {
        calls.push('saveConfig');
        return { ...unused, modelProviders: [] };
      }),
      logout: vi.fn(async () => {
        calls.push('logout');
        return [];
      }),
    };
    await show([hive()], { settings: unused });
    await toggle('Hive');
    await click(control('Remove Hive'));
    await settle();
    expect(calls).toEqual(['saveConfig', 'logout']);
    expect(fixture.models.saveConfig).toHaveBeenCalledWith({
      revision: 'r1',
      modelProfiles: [],
      modelProviders: [],
    });
  });

  it('keeps the key of an endpoint whose removal was not saved', async () => {
    fixture.models = {
      saveConfig: vi.fn(async () => {
        throw new ApiError(409, 'REVISION_CONFLICT', 'the config changed');
      }),
      config: vi.fn(async () => {
        throw new Error('offline');
      }),
      logout: vi.fn(async () => []),
    };
    await show([hive()], { settings: unused });
    await toggle('Hive');
    await click(control('Remove Hive'));
    await settle();
    expect(fixture.models.logout).not.toHaveBeenCalled();
    expect(row('Hive')?.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('refuses to remove an endpoint a profile uses and names the profiles', async () => {
    fixture.models = { saveConfig: vi.fn(), logout: vi.fn() };
    await show([hive()], {
      settings: { ...config, modelProfiles: [{ id: 'fast', provider: 'hive', model: 'qwen-4' }] },
    });
    await toggle('Hive');
    await click(control('Remove Hive'));
    expect(fixture.models.saveConfig).not.toHaveBeenCalled();
    expect(fixture.models.logout).not.toHaveBeenCalled();
    expect(row('Hive')?.querySelector('[role="alert"]')?.textContent).toBe(
      'Used by saved models · fast',
    );
  });

  it('refreshes models again on the new revision when only the revision moved', async () => {
    fixture.models = {
      refreshEndpointModels: vi
        .fn()
        .mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'the config changed'))
        .mockResolvedValue(fetched),
      config: vi.fn(async () => ({ ...config, revision: 'r2' })),
    };
    await show();
    await toggle('Hive');
    await click(control('Refresh models'));
    await settle();
    expect(fixture.models.refreshEndpointModels).toHaveBeenLastCalledWith('hive', 'r2');
    expect(row('Hive')?.querySelector('[role="alert"]')).toBeNull();
  });

  it('does not say an action failed when only reading the lists after it failed', async () => {
    fixture.models = { refreshEndpointModels: vi.fn(async () => fetched) };
    fixture.refresh = vi.fn(async () => {
      throw new Error('offline');
    });
    await show();
    await toggle('Hive');
    await click(control('Refresh models'));
    await settle();
    expect(row('Hive')?.querySelector('[role="alert"]')).toBeNull();
  });

  it('clears the model filter when the list folds or shrinks below the filter', async () => {
    await show();
    await toggle('OpenAI');
    const list = () => all('ul').find((el) => el.getAttribute('aria-label') === 'Models of OpenAI');
    await type(field('Filter models', row('OpenAI')), 'mini 1');
    expect(all('li', list()).length).toBe(4);
    await toggle('OpenAI');
    await toggle('OpenAI');
    expect(field('Filter models', row('OpenAI'))?.value).toBe('');
    expect(all('li', list()).length).toBe(14);
    // Filtered again, then the list shrinks below the filter: no hidden filter stays applied.
    await type(field('Filter models', row('OpenAI')), 'mini 12');
    expect(all('li', list()).length).toBe(1);
    await show(providers, { models: profiles.slice(0, 5) });
    expect(field('Filter models', row('OpenAI'))).toBeUndefined();
    expect(all('li', list()).length).toBe(5);
    expect(all('[role="switch"]', list()).filter((el) => el.tabIndex === 0)).toHaveLength(1);
  });

  it('keeps the list’s tab stop on a row that is still there when the list shrinks', async () => {
    await show();
    await toggle('OpenAI');
    const list = () => all('ul').find((el) => el.getAttribute('aria-label') === 'Models of OpenAI');
    const actions = () => all('[role="switch"]', list());
    await act(async () => actions()[10]?.focus());
    expect(document.activeElement).toBe(actions()[10]);
    await show(providers, { models: profiles.slice(0, 4) });
    expect(actions().filter((el) => el.tabIndex === 0)).toHaveLength(1);
    expect(actions().at(-1)?.tabIndex).toBe(0);
  });

  it('keeps keyboard navigation on the same control and falls back to the switch for a disabled star', async () => {
    await show([hive()]);
    await toggle('Hive');
    const list = all('ul', row('Hive')).find(
      (el) => el.getAttribute('aria-label') === 'Models of Hive',
    );
    const move = async (from: HTMLElement | undefined, direction: string) => {
      await act(async () => from?.focus());
      await key(from, direction);
      await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    };
    const [first, second] = all('[data-mark="context"]', list);
    await move(first, 'ArrowDown');
    expect(document.activeElement).toBe(second);
    const deepseek = control('Add deepseek-v4 to favorites', list);
    await move(deepseek, 'End');
    expect(document.activeElement).toBe(control('Add qwen-4 to favorites', list));
    await show([hive()], {
      settings: { ...config, disabledModels: [{ provider: 'hive', model: 'qwen-4' }] },
    });
    await move(deepseek, 'ArrowDown');
    const switches = all('[role="switch"]', list);
    expect(document.activeElement).toBe(switches[1]);
    await move(switches[1], 'Home');
    expect(document.activeElement).toBe(switches[0]);
  });

  it('announces a connection that changed, not every row on first load or a busy action', async () => {
    const pending = new Promise<never>(() => {});
    fixture.models = { refreshEndpointModels: vi.fn(() => pending) };
    await show();
    expect(live()).toBe('');
    await toggle('Hive');
    await click(control('Refresh models'));
    expect(live()).toBe('');
  });

  describe('a context window set per model (model-connections.md 연결)', () => {
    const policy = (contextWindow: number, own: number, source: 'model' | 'catalog') => ({
      version: 2 as const,
      contextWindow,
      reserveTokens: 16_384,
      keepRecentTokens: 20_000,
      explicit: source === 'model',
      configRevision: 'r1',
      baseContextWindow: own,
      baseSource: 'catalog' as const,
      sources: {
        contextWindow: source,
        reserveTokens: 'adaptive' as const,
        keepRecentTokens: 'adaptive' as const,
      },
      warnings: [],
    });
    const windows = {
      ...config,
      modelContextWindows: [
        { provider: 'openai', model: 'gpt-6-1', contextWindow: 200_000 },
        { provider: 'hive', model: 'qwen-4', contextWindow: 64_000 },
      ],
    };
    const withSet = profiles.map((p) =>
      p.modelId === 'gpt-6-1'
        ? { ...p, contextWindow: 200_000, contextPolicy: policy(200_000, 128_000, 'model') }
        : p,
    );
    const mark = (provider: string, name: string) =>
      all('li', row(provider))
        .find((li) => visibleText(li).startsWith(`${name} `))
        ?.querySelector<HTMLElement>('[data-mark="context"]');

    it('shows the value in effect, a set one apart from the model’s own and named with both', async () => {
      await show(providers, { models: withSet, settings: windows });
      await toggle('OpenAI');
      const set = mark('OpenAI', 'GPT-6 Mini 1');
      expect(set?.textContent).toBe('200k');
      expect(set?.dataset.state).toBe('set');
      expect(set?.getAttribute('title')).toBe('Context window 200,000; the model’s own is 128,000');
      expect(set?.getAttribute('aria-label')).toBe(set?.getAttribute('title'));
      const own = mark('OpenAI', 'GPT-6 Mini 3');
      expect(own?.textContent).toBe('128k');
      expect(own?.dataset.state).toBe('own');
      expect(own?.getAttribute('title')).toBe('Context window 128,000');
      // An endpoint model's own value comes from its limits and keeps its source.
      await toggle('Hive');
      const qwen = mark('Hive', 'qwen-4');
      expect(qwen?.textContent).toBe('64k');
      expect(qwen?.dataset.state).toBe('set');
      expect(qwen?.getAttribute('title')).toBe(
        'Context window 64,000; the model’s own is 128,000 (from models.dev)',
      );
      // The marks are not extra tab stops.
      const list = all('ul').find((el) => el.getAttribute('aria-label') === 'Models of OpenAI');
      expect(
        all('[data-mark="context"]', list).filter((el) => el.tabIndex === 0).length,
      ).toBeLessThanOrEqual(1);
    });

    it('saves a value from the row, clears one back to the model’s own, and refuses one it cannot read', async () => {
      fixture.models = {
        setModelContextWindow: vi.fn(async () => ({ modelContextWindows: [], revision: 'r2' })),
      };
      await show(providers, { models: withSet, settings: windows });
      await toggle('OpenAI');
      await click(mark('OpenAI', 'GPT-6 Mini 3'));
      const input = field('Context window for GPT-6 Mini 3');
      expect(input?.placeholder).toBe('128,000');
      // Arrow keys in the field stay in the field.
      const arrow = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        input?.dispatchEvent(arrow);
      });
      expect(arrow.defaultPrevented).toBe(false);
      await type(input, 'lots');
      await click(control('Save'));
      expect(fixture.models.setModelContextWindow).not.toHaveBeenCalled();
      expect(input?.getAttribute('aria-invalid')).toBe('true');
      await type(input, '200k');
      await click(control('Save'));
      await settle();
      expect(fixture.models.setModelContextWindow).toHaveBeenCalledWith({
        revision: 'r1',
        provider: 'openai',
        model: 'gpt-6-3',
        contextWindow: 200_000,
      });
      expect(fixture.refresh).toHaveBeenCalled();

      await click(mark('OpenAI', 'GPT-6 Mini 1'));
      expect(field('Context window for GPT-6 Mini 1')?.placeholder).toBe('128,000');
      await click(control('Clear'));
      await settle();
      expect(fixture.models.setModelContextWindow).toHaveBeenLastCalledWith({
        revision: 'r1',
        provider: 'openai',
        model: 'gpt-6-1',
        contextWindow: null,
      });
    });

    it('a row whose profile sets its own window shows that value and changes or clears the profile', async () => {
      const owned = {
        ...config,
        modelProfiles: [
          { id: 'model-a', provider: 'openai', model: 'gpt-6-luna', contextWindow: 500_000 },
        ],
      };
      const saveConfig = vi.fn(async () => ({ ...owned, revision: 'r2' }));
      fixture.models = { saveConfig, setModelContextWindow: vi.fn() };
      const ownedProfiles = profiles.map((p) =>
        p.profileId === 'model-a'
          ? {
              ...p,
              contextWindow: 500_000,
              contextPolicy: {
                ...policy(500_000, 272_000, 'catalog'),
                explicit: true,
                sources: {
                  contextWindow: 'profile' as const,
                  reserveTokens: 'adaptive' as const,
                  keepRecentTokens: 'adaptive' as const,
                },
              },
            }
          : p,
      );
      await show(providers, { models: ownedProfiles, settings: owned });
      await toggle('OpenAI');
      const luna = mark('OpenAI', 'GPT-6 Luna');
      expect(luna?.textContent).toBe('500k');
      expect(luna?.dataset.state).toBe('set');
      await click(luna);
      const input = field('Context window for GPT-6 Luna');
      expect(input?.placeholder).toBe('272,000');
      await type(input, '300k');
      await click(control('Save'));
      await settle();
      expect(saveConfig).toHaveBeenLastCalledWith({
        revision: 'r1',
        modelProfiles: [
          { id: 'model-a', provider: 'openai', model: 'gpt-6-luna', contextWindow: 300_000 },
        ],
        modelProviders: owned.modelProviders,
      });
      await click(mark('OpenAI', 'GPT-6 Luna'));
      await click(control('Clear'));
      await settle();
      expect(saveConfig).toHaveBeenLastCalledWith({
        revision: 'r1',
        modelProfiles: [{ id: 'model-a', provider: 'openai', model: 'gpt-6-luna' }],
        modelProviders: owned.modelProviders,
      });
      expect(fixture.models.setModelContextWindow).not.toHaveBeenCalled();
    });

    it('saves again on the new revision when only the revision moved, and says a refusal on the row', async () => {
      fixture.models = {
        setModelContextWindow: vi
          .fn()
          .mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'the config changed'))
          .mockResolvedValueOnce({ modelContextWindows: [], revision: 'r3' })
          .mockRejectedValue(new ApiError(400, 'SCHEMA_INVALID', 'luna-kept: context policy')),
        config: vi.fn(async () => ({ ...config, revision: 'r2' })),
      };
      await show(providers, { models: withSet, settings: windows });
      await toggle('OpenAI');
      await click(mark('OpenAI', 'GPT-6 Mini 3'));
      await type(field('Context window for GPT-6 Mini 3'), '300000');
      await click(control('Save'));
      await settle();
      expect(fixture.models.setModelContextWindow).toHaveBeenLastCalledWith(
        expect.objectContaining({ revision: 'r2', contextWindow: 300_000 }),
      );
      expect(row('OpenAI')?.querySelector('[role="alert"]')).toBeNull();
      await click(mark('OpenAI', 'GPT-6 Mini 3'));
      await type(field('Context window for GPT-6 Mini 3'), '10000');
      await click(control('Save'));
      await settle();
      expect(row('OpenAI')?.querySelector('[role="alert"]')?.textContent).toContain(
        'luna-kept: context policy',
      );
    });
  });

  it('lists only models the connection can call, by the pickers’ rule', async () => {
    await show(providers, {
      models: [
        ...profiles.slice(0, 10),
        view({ modelId: 'gpt-6.3-astra', modelName: 'GPT-6.3 Astra', subscriptionSupported: true }),
        view({ modelId: 'gpt-6-pro', modelName: 'GPT-6 Pro', subscriptionSupported: false }),
      ],
    });
    await toggle('OpenAI');
    expect(row('OpenAI')?.textContent).not.toContain('GPT-6 Pro');
    const filter = field('Filter models', row('OpenAI'));
    expect(filter).toBeDefined();
    await type(filter, '6.3-astra');
    expect(visibleText(row('OpenAI'))).toContain('GPT-6.3 Astra');
    expect(visibleText(row('OpenAI'))).not.toContain('GPT-6 Luna');
    expect(visibleText(row('OpenAI'))).toMatch(/Pi.*Corral update/);
  });
});
