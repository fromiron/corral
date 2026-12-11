// @vitest-environment jsdom
import type { ModelConfig, ModelsApi } from '@corral/client';
import type {
  ExternalAgentCatalog,
  ExternalAgentList,
  ExternalAgentObserved,
  ExternalAgentView,
} from '@corral/contracts';
import { DesignKitProvider } from '@corral/react/components';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { ProjectAutomationClient } from '../../workbench/automation.ts';
import { ModelConnections } from './ModelConnections.tsx';
import {
  all,
  click,
  control,
  field,
  settle,
  stubBrowser,
  type,
  visibleText,
} from './modelTestDom.ts';

const fixture = vi.hoisted(() => ({
  models: {} as Partial<ModelsApi>,
  automation: {} as Partial<ProjectAutomationClient>,
}));
vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    mode: 'server',
    live: true,
    models: fixture.models,
    automation: fixture.automation,
  }),
}));
vi.mock('../../workbench/modelSettings.tsx', () => ({
  useModelSettingsRefresh: () => async () => {},
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: () => async () => true,
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));

const presets: ExternalAgentList['presets'] = [
  { preset: 'codex-acp', name: 'Codex ACP', command: ['codex-acp'] },
  { preset: 'claude-code-acp', name: 'Claude Code ACP', command: ['claude-agent-acp'] },
];
const notQueried: ExternalAgentCatalog = {
  state: 'not_queried',
  observedAt: null,
  agentVersion: null,
  modelConfigId: null,
  defaultModelId: null,
  models: [],
  options: [],
  probeWarnings: [],
  failure: null,
  confirmed: [],
};
const agent = (
  extra: Partial<ExternalAgentView> = {},
  observed: Partial<ExternalAgentObserved> = {},
): ExternalAgentView => ({
  agentId: 'agent_claude',
  name: 'Claude Code ACP',
  preset: 'claude-code-acp',
  command: ['claude-agent-acp'],
  protocol: 'acp-v1',
  probeState: 'ready',
  detectedVersion: '1.4.0',
  lastCheckedAt: '2026-12-06T09:00:00Z',
  diagnostics: null,
  authMethods: 'advertised',
  ...extra,
  observed: {
    binary: 'found',
    auth: 'unknown',
    catalog: notQueried,
    runnable: 'ready',
    ...observed,
  },
});
const reported: ExternalAgentCatalog = {
  ...notQueried,
  state: 'failed',
  observedAt: '2026-12-06T09:30:00Z',
  agentVersion: '1.4.0',
  modelConfigId: 'model',
  defaultModelId: 'gemini-3-pro',
  models: [
    {
      modelId: 'gemini-3-pro',
      name: 'Gemini 3 Pro',
      options: [
        {
          id: 'thinking',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: 'high',
          choices: [
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    },
    { modelId: 'gemini-3-flash', name: 'Gemini 3 Flash', options: null },
  ],
  failure: {
    reason: 'auth_required',
    at: '2026-12-06T10:00:00Z',
    warnings: [{ code: 'teardown_unconfirmed', modelId: null }],
  },
  confirmed: [
    {
      modelId: 'gemini-3-pro',
      configId: 'model',
      value: 'gemini-3-pro',
      at: '2026-12-06T11:00:00Z',
    },
  ],
};
const config: ModelConfig = {
  revision: 'r1',
  usingDefaults: false,
  modelProfiles: [],
  modelProviders: [],
};

let root: Root;
let container: HTMLElement;
const show = async () => {
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider>
          <ModelConnections
            providers={[]}
            catalog={[]}
            profiles={[]}
            config={config}
            onMakeProfile={() => {}}
            onOpenProfile={() => {}}
          />
        </DesignKitProvider>
      </IntlProvider>,
    ),
  );
  await settle();
};
const row = (name: string) =>
  all('article[data-connection]').find((el) => el.getAttribute('aria-label')?.startsWith(name));
const coloredWords = (connection: Element | undefined) => [
  ...new Set(
    all('span', all('span[id$="-line"]', connection ?? undefined).at(-1))
      .filter((el) => el.style.color)
      .map((el) => `${el.textContent}=${el.style.color}`),
  ),
];
const observedPairs = (scope: Element | null | undefined) =>
  all('[data-observed]', scope ?? document.body).map(
    (el) => `${visibleText(el.querySelector('dt'))}: ${visibleText(el.querySelector('dd'))}`,
  );
const directoryRow = (name: string) =>
  all('[data-directory-row]').find(
    (el) => !el.closest('[hidden], [inert]') && visibleText(el).startsWith(`${name} `),
  );
const faceSettles = () => settle(300);

beforeEach(() => {
  stubBrowser();
  Element.prototype.getAnimations ??= () => [];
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

describe('External agents in the connection list', () => {
  it('shows the diagnosed ACP version separately and saves an explicit protocol preference', async () => {
    let saved = agent({ detectedProtocolVersion: 1 });
    const configureExternalAgent = vi.fn(async () => {
      saved = agent({ protocolPreference: 'auto', detectedProtocolVersion: null });
      return saved;
    });
    fixture.automation = {
      externalAgents: async () => ({ agents: [saved], presets }),
      configureExternalAgent,
    };
    await show();
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    const details = document.querySelector<HTMLElement>('[data-external-agent="agent_claude"]');
    expect(visibleText(details)).toContain('1.4.0');
    expect(visibleText(details)).toContain('Detected protocol · ACP v1');
    await click(control('Configure agent'));
    await faceSettles();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body;
    const protocol = control('ACP protocol', dialog);
    expect(visibleText(protocol)).toBe('ACP v1');
    await click(protocol);
    expect(control('ACP v2 (Preview)')).toBeDefined();
    await click(control(/^Auto negotiate \(v2 Preview\)/));
    await click(control('Save', dialog));
    await faceSettles();
    expect(configureExternalAgent).toHaveBeenCalledExactlyOnceWith('agent_claude', {
      protocolPreference: 'auto',
    });
    expect(visibleText(row('Claude Code ACP'))).not.toContain('Detected protocol · ACP v1');
  });

  it('saves a hidden environment override by name while adding a custom model', async () => {
    let saved = agent({
      environment: [{ name: 'TOKEN', kind: 'set' }],
      customModels: ['custom-old'],
    });
    const configureExternalAgent = vi.fn(async () => {
      saved = agent({
        environment: [{ name: 'TOKEN', kind: 'set' }],
        customModels: ['custom-new'],
      });
      return saved;
    });
    fixture.automation = {
      externalAgents: async () => ({ agents: [saved], presets }),
      configureExternalAgent,
    };
    await show();
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    await click(control('Configure agent'));
    await faceSettles();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body;
    const value = field('Value for TOKEN', dialog);
    expect(value?.type).toBe('password');
    expect(value?.value).toBe('');
    await type(field('Custom model IDs, one per line', dialog), 'custom-new');
    await click(control('Save', dialog));
    await faceSettles();
    expect(configureExternalAgent).toHaveBeenCalledExactlyOnceWith('agent_claude', {
      customModels: ['custom-new'],
    });
    expect(row('Claude Code ACP')?.textContent).toContain('custom-new');
  });

  it('retains saved values by name and removes only the deleted override', async () => {
    const saved = agent({
      environment: [
        { name: 'TOKEN', kind: 'set' },
        { name: 'LEGACY', kind: 'unset' },
        { name: 'INHERITED', kind: 'unset' },
      ],
    });
    const configureExternalAgent = vi.fn(async () => saved);
    fixture.automation = {
      externalAgents: async () => ({ agents: [saved], presets }),
      configureExternalAgent,
    };
    await show();
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    await click(control('Configure agent'));
    await faceSettles();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body;
    await click(control('Remove override for LEGACY', dialog));
    await click(control('Add variable', dialog));
    await type(field('Variable 3', dialog), 'ACP_SAMPLE');
    await type(field('Value for ACP_SAMPLE', dialog), 'fixture-only');
    await click(control('Save', dialog));
    expect(configureExternalAgent).toHaveBeenCalledExactlyOnceWith('agent_claude', {
      environment: [
        { name: 'TOKEN' },
        { name: 'INHERITED', value: null },
        { name: 'ACP_SAMPLE', value: 'fixture-only' },
      ],
    });
  });

  it('shows an agent by its four observed states under one unobserved-area group, coloring only the failed one', async () => {
    const codex = agent({ agentId: 'agent_codex', name: 'Codex ACP', preset: 'codex-acp' });
    let agents = [
      agent(
        { probeState: 'not_found', detectedVersion: null },
        { binary: 'missing', runnable: 'blocked' },
      ),
      codex,
    ];
    const checkExternalAgent = vi.fn(async () => {
      agents = [agent(), codex];
      return agents[0] as ExternalAgentView;
    });
    fixture.automation = { externalAgents: async () => ({ agents, presets }), checkExternalAgent };
    await show();
    const line = row('Claude Code ACP');
    expect(coloredWords(line)).toEqual(['Not installed=var(--destructive)']);
    expect(visibleText(line)).toContain(
      'Not installed · Sign-in not observed · Models not asked · Cannot run',
    );
    const groups = all('[data-connection-section]');
    expect(groups.map(visibleText)).toEqual(['External agents']);
    expect(groups[0]?.textContent).toContain('External agent unobserved area');
    expect(all('[data-provenance="unobserved"]')).toHaveLength(1);
    expect(all('button').filter((el) => visibleText(el) === 'Add provider')).toHaveLength(1);
    await click(control('Check again: Claude Code ACP'));
    await settle();
    expect(checkExternalAgent).toHaveBeenCalledWith('agent_claude');
    const ready = row('Claude Code ACP');
    expect(visibleText(ready)).toContain(
      'Installed · Sign-in not observed · Models not asked · Ready to run',
    );
    expect(coloredWords(ready)).toEqual([]);
    expect(control('Ask for models: Claude Code ACP')).toBeDefined();
  });

  it('keeps the models an agent reported after a failed request, names their source once, and asks again', async () => {
    const discoverExternalAgentCatalog = vi.fn(async () => agent({}, { catalog: reported }));
    fixture.automation = {
      externalAgents: async () => ({
        agents: [agent({}, { auth: 'required', catalog: reported })],
        presets,
      }),
      discoverExternalAgentCatalog,
    };
    await show();
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    const details = document.querySelector<HTMLElement>('[data-external-agent="agent_claude"]');
    expect(details?.querySelector('[role="alert"]')?.textContent).toBe(
      messages.ExternalAgents.failure.auth_required,
    );
    expect(visibleText(row('Claude Code ACP'))).toContain(
      'Installed · Sign-in required · Model list failed · Ready to run',
    );
    expect(details?.querySelector('[data-observed]')).toBeNull();
    expect(all('[data-provenance="agent_reported"]', details ?? undefined)).toHaveLength(1);
    expect(details?.textContent).toMatch(/Models\s*Reported by agent · 1\.4\.0 · /);
    expect(details?.textContent).toContain(messages.ExternalAgents.teardownUnconfirmed);
    expect(control('Check install', details ?? document.body)).toBeDefined();
    const pro = details?.querySelector('[data-model="gemini-3-pro"]');
    expect(pro?.textContent).toContain('Default');
    expect(pro?.textContent).toMatch(/Confirmed on a Corral run · /);
    expect(pro?.textContent).toContain('Thinking · Low, High');
    const flash = details?.querySelector('[data-model="gemini-3-flash"]');
    expect(flash?.textContent).toContain('Options not read');
    expect(flash?.textContent).not.toContain('Confirmed on a Corral run');
    await click(control('Refresh models', details ?? document.body));
    expect(discoverExternalAgentCatalog).toHaveBeenCalledWith('agent_claude');
  });

  it('signs in from the row of an agent whose model request asked for sign-in, and shows no access mark', async () => {
    const loginExternalAgent = vi.fn(async () => ({ url: 'https://example.com/device?code=ABCD' }));
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    fixture.automation = {
      externalAgents: async () => ({
        agents: [
          agent({}, { auth: 'required', catalog: reported }),
          agent(
            { agentId: 'agent_codex', name: 'Codex ACP', preset: 'codex-acp', authMethods: 'none' },
            { auth: 'not_required' },
          ),
        ],
        presets,
      }),
      loginExternalAgent,
    };
    await show();
    await click(control('Sign in: Claude Code ACP'));
    await settle();
    expect(loginExternalAgent).toHaveBeenCalledWith('agent_claude');
    expect(opened).toHaveBeenCalledWith(
      'https://example.com/device?code=ABCD',
      '_blank',
      'noopener,noreferrer',
    );
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    const details = document.querySelector<HTMLElement>('[data-external-agent="agent_claude"]');
    expect(
      all('a', details ?? undefined)
        .filter((el) => visibleText(el) === 'Sign in')
        .map((el) => el.getAttribute('href')),
    ).toEqual(['https://example.com/device?code=ABCD']);
    expect(details?.querySelector('[data-access]')).toBeNull();
    expect(details?.textContent).not.toMatch(/read-only|write check/i);
    await click(row('Codex ACP')?.querySelector('[data-connection-row]'));
    const silent = document.querySelector<HTMLElement>('[data-external-agent="agent_codex"]');
    expect(control('Sign in', silent ?? document.body)).toBeUndefined();
    expect(control('Ask for models: Codex ACP')).toBeDefined();
  });
});

describe('Add provider', () => {
  it('searches the Registry and installs only the version the person confirms', async () => {
    const agents: ExternalAgentView[] = [];
    const externalAgentRegistry = vi.fn(async () => ({
      agents: [
        {
          id: 'fixture-agent',
          name: 'Fixture Agent',
          description: 'A Registry test agent',
          version: '2.4.1',
          distribution: 'binary' as const,
          integrity: 'sha256' as const,
        },
        {
          id: 'another-agent',
          name: 'Another Agent',
          description: 'Another Registry test agent',
          version: '1.0.0',
          distribution: 'npx' as const,
          integrity: 'registry' as const,
        },
      ],
    }));
    const installExternalAgent = vi.fn(async () => {
      const installed = agent({
        agentId: 'agent_fixture',
        name: 'Fixture Agent',
        preset: 'custom',
        probeState: 'not_checked',
        installation: {
          id: 'fixture-agent',
          version: '2.4.1',
          distribution: 'binary',
          integrity: 'sha256',
        },
      });
      agents.push(installed);
      return installed;
    });
    const checkExternalAgent = vi.fn();
    fixture.automation = {
      externalAgents: async () => ({ agents, presets }),
      externalAgentRegistry,
      installExternalAgent,
      checkExternalAgent,
    };
    await show();
    await click(control('Add provider'));
    await faceSettles();
    expect(externalAgentRegistry).not.toHaveBeenCalled();
    await click(control('ACP agents'));
    await click(directoryRow('ACP Registry'));
    await faceSettles();
    expect(externalAgentRegistry).toHaveBeenCalledOnce();
    await type(field('Search ACP Registry'), 'fixture-agent');
    expect(directoryRow('Another Agent')).toBeUndefined();
    await click(directoryRow('Fixture Agent'));
    await faceSettles();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(visibleText(dialog)).toContain('2.4.1');
    expect(installExternalAgent).not.toHaveBeenCalled();
    await click(control('Install', dialog ?? document.body));
    await faceSettles();
    expect(installExternalAgent).toHaveBeenCalledExactlyOnceWith({
      id: 'fixture-agent',
      version: '2.4.1',
    });
    expect(checkExternalAgent).not.toHaveBeenCalled();
    expect(visibleText(document.querySelector('[role="dialog"] h2'))).toBe('Fixture Agent');
  });

  it.each([
    [agent({ probeState: 'not_found' }, { binary: 'missing', runnable: 'blocked' }), false],
    [
      agent({}, { auth: 'accepted', catalog: { ...reported, state: 'reported', failure: null } }),
      true,
    ],
  ])(
    'marks an added agent connected in the directory only when all four states hold',
    async (added, marked) => {
      fixture.automation = { externalAgents: async () => ({ agents: [added], presets }) };
      await show();
      await click(control('Add provider'));
      await faceSettles();
      await click(control('ACP agents'));
      expect(directoryRow('Claude Code ACP')?.textContent?.includes('Connected')).toBe(marked);
    },
  );

  it('keeps providers and ACP agents in separate searchable tabs and registers from ACP', async () => {
    const agents: ExternalAgentView[] = [];
    const registerExternalAgent = vi.fn(async () => {
      agents.push(agent({ probeState: 'not_checked' }, { binary: 'unknown', runnable: 'unknown' }));
      return agents[0] as ExternalAgentView;
    });
    const checkExternalAgent = vi.fn(async () => {
      agents[0] = agent();
      return agents[0];
    });
    const discoverExternalAgentCatalog = vi.fn(async () => agents[0] as ExternalAgentView);
    fixture.automation = {
      externalAgents: async () => ({ agents, presets }),
      registerExternalAgent,
      checkExternalAgent,
      discoverExternalAgentCatalog,
    };
    await show();
    await click(control('Add provider'));
    await faceSettles();
    expect(control('Model providers')?.getAttribute('aria-selected')).toBe('true');
    expect(directoryRow('OpenAI-compatible address')).toBeDefined();
    expect(directoryRow('Codex ACP')).toBeUndefined();
    await type(field('Search providers'), 'ollama');
    await click(control('ACP agents'));
    expect(directoryRow('OpenAI-compatible address')).toBeUndefined();
    expect(field('Search ACP agents')?.value).toBe('');
    expect(document.body.textContent).toContain('Each agent manages its own account and sign-in.');
    expect(visibleText(directoryRow('Codex ACP'))).toBe('Codex ACP External agent');
    expect(visibleText(directoryRow('Custom command'))).toBe('Custom command External agent · ACP');
    await type(field('Search ACP agents'), 'Claude');
    expect(directoryRow('Codex ACP')).toBeUndefined();
    await click(control('Model providers'));
    expect(field('Search providers')?.value).toBe('ollama');
    await click(control('ACP agents'));
    expect(field('Search ACP agents')?.value).toBe('Claude');
    await click(directoryRow('Claude Code ACP'));
    await faceSettles();
    await click(control('Back'));
    await faceSettles();
    expect(control('ACP agents')?.getAttribute('aria-selected')).toBe('true');
    expect(field('Search ACP agents')?.value).toBe('Claude');
    await click(directoryRow('Claude Code ACP'));
    await faceSettles();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(visibleText(dialog?.querySelector('h2'))).toBe('Claude Code ACP');
    expect(dialog?.querySelector('[data-testid="external-agent-argv"]')?.textContent).toBe(
      'claude-agent-acp',
    );
    expect(dialog?.textContent).toContain('External agent unobserved area');
    await click(control('Add', dialog ?? document.body));
    await faceSettles();
    expect(registerExternalAgent).toHaveBeenCalledWith({ preset: 'claude-code-acp' });
    expect(checkExternalAgent).toHaveBeenCalledWith('agent_claude');
    const found = document.querySelector<HTMLElement>('[role="dialog"] [data-external-agent]');
    expect(observedPairs(found)).toEqual([
      'Install: Installed',
      'Sign-in: Sign-in not observed',
      'Models: Models not asked',
      'Run: Ready to run',
    ]);
    expect(discoverExternalAgentCatalog).not.toHaveBeenCalled();
    await click(control('Ask for models', found ?? document.body));
    expect(discoverExternalAgentCatalog).toHaveBeenCalledWith('agent_claude');
  });
});
