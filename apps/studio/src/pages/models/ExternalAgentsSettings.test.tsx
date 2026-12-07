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
import { all, click, control, settle, stubBrowser, visibleText } from './modelTestDom.ts';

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
  { preset: 'agy-acp', name: 'Antigravity ACP', command: ['agy', 'acp'] },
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
  agentId: 'agent_agy',
  name: 'Antigravity ACP',
  preset: 'agy-acp',
  command: ['agy', 'acp'],
  protocol: 'acp-v1',
  accessLevel: 'read_only',
  probeState: 'ready',
  detectedVersion: '1.4.0',
  writeCheckPassed: null,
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
  all('[data-directory-row]').find((el) => visibleText(el).startsWith(`${name} `));
const faceSettles = () => settle(300);

beforeEach(() => {
  stubBrowser();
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
    const line = row('Antigravity ACP');
    expect(coloredWords(line)).toEqual(['Not installed=var(--destructive)']);
    expect(visibleText(line)).toContain(
      'Not installed · Sign-in not observed · Models not asked · Cannot run',
    );
    const groups = all('[data-connection-section]');
    expect(groups.map(visibleText)).toEqual(['External agents']);
    expect(groups[0]?.textContent).toContain('External agent unobserved area');
    expect(all('[data-provenance="unobserved"]')).toHaveLength(1);
    expect(all('button').filter((el) => visibleText(el) === 'Add provider')).toHaveLength(1);
    await click(control('Check again: Antigravity ACP'));
    await settle();
    expect(checkExternalAgent).toHaveBeenCalledWith('agent_agy');
    const ready = row('Antigravity ACP');
    expect(visibleText(ready)).toContain(
      'Installed · Sign-in not observed · Models not asked · Ready to run',
    );
    expect(coloredWords(ready)).toEqual([]);
    expect(control('Ask for models: Antigravity ACP')).toBeDefined();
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
    await click(row('Antigravity ACP')?.querySelector('[data-connection-row]'));
    const details = document.querySelector<HTMLElement>('[data-external-agent="agent_agy"]');
    expect(details?.querySelector('[role="alert"]')?.textContent).toBe(
      messages.ExternalAgents.failure.auth_required,
    );
    expect(visibleText(row('Antigravity ACP'))).toContain(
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
    expect(discoverExternalAgentCatalog).toHaveBeenCalledWith('agent_agy');
  });
});

describe('Add provider', () => {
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
      expect(directoryRow('Antigravity ACP')?.textContent?.includes('Connected')).toBe(marked);
    },
  );

  it('offers API providers and ACP agents in one directory, registers, checks, then asks for models', async () => {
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
    expect(directoryRow('OpenAI-compatible address')).toBeDefined();
    expect(visibleText(directoryRow('Codex ACP'))).toBe('Codex ACP External agent');
    expect(visibleText(directoryRow('Custom command'))).toBe('Custom command External agent · ACP');
    await click(directoryRow('Antigravity ACP'));
    await faceSettles();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(visibleText(dialog?.querySelector('h2'))).toBe('Antigravity ACP');
    expect(dialog?.querySelector('[data-testid="external-agent-argv"]')?.textContent).toBe(
      'agy acp',
    );
    expect(dialog?.textContent).toContain('External agent unobserved area');
    await click(control('Add', dialog ?? document.body));
    await faceSettles();
    expect(registerExternalAgent).toHaveBeenCalledWith({ preset: 'agy-acp' });
    expect(checkExternalAgent).toHaveBeenCalledWith('agent_agy');
    const found = document.querySelector<HTMLElement>('[role="dialog"] [data-external-agent]');
    expect(observedPairs(found)).toEqual([
      'Install: Installed',
      'Sign-in: Sign-in not observed',
      'Models: Models not asked',
      'Run: Ready to run',
    ]);
    expect(discoverExternalAgentCatalog).not.toHaveBeenCalled();
    await click(control('Ask for models', found ?? document.body));
    expect(discoverExternalAgentCatalog).toHaveBeenCalledWith('agent_agy');
  });
});
