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
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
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
const show = async (locale = 'en') => {
  await act(async () =>
    root.render(
      <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
        <DesignKitProvider>
          <ModelConnections providers={[]} catalog={[]} profiles={[]} config={config} />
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
  it.each([
    ['codex-acp', 'codex-acp'],
    ['claude-code-acp', 'claude-acp'],
    ['agy-acp', 'antigravity-acp'],
    ['custom', ''],
  ] as const)('opens the Registry from a missing %s connection', async (preset, query) => {
    const missing = agent(
      { name: 'Missing agent', preset, probeState: 'not_found', detectedVersion: null },
      { binary: 'missing', runnable: 'blocked' },
    );
    const installExternalAgent = vi.fn();
    fixture.automation = {
      externalAgents: async () => ({ agents: [missing], presets }),
      externalAgentRegistry: async () => ({ agents: [] }),
      installExternalAgent,
    };
    await show();
    const connection = row('Missing agent');
    await click(connection?.querySelector('[data-connection-row]'));
    const details = connection?.querySelector('[data-external-agent]');
    expect(visibleText(details)).toMatch(
      preset === 'codex-acp'
        ? /codex CLI.*does not include codex-acp.*ACP Registry/
        : /adapter.*ACP Registry/,
    );
    await click(control('Install from ACP Registry', details ?? document.body));
    await faceSettles();
    expect(field('Search ACP Registry')?.value).toBe(query);
    expect(installExternalAgent).not.toHaveBeenCalled();
  });

  it('keeps the missing PATH preset manageable inside its healthy Registry connection until repaired', async () => {
    const missing = agent(
      {
        agentId: 'preset',
        name: 'Codex ACP',
        preset: 'codex-acp',
        command: ['codex-acp'],
        probeState: 'not_found',
      },
      { binary: 'missing', runnable: 'blocked' },
    );
    const ready = agent(
      {
        agentId: 'registered',
        name: 'Codex',
        preset: 'custom',
        installation: {
          id: 'codex-acp',
          version: '2.0.0',
          distribution: 'npx',
          integrity: 'registry',
        },
      },
      { auth: 'accepted', catalog: { ...reported, state: 'reported', failure: null } },
    );
    const custom = agent(
      { ...missing, agentId: 'custom', preset: 'custom', name: 'Custom command' },
      missing.observed,
    );
    const repaired = agent({ ...missing, probeState: 'ready' }, { ...ready.observed });
    let direct = missing;
    const checkExternalAgent = vi.fn(async (id: string) => {
      expect(id).toBe('preset');
      direct = repaired;
      return repaired;
    });
    const discoverExternalAgentCatalog = vi.fn(async () => repaired);
    fixture.automation = {
      externalAgents: async () => ({ agents: [direct, ready, custom], presets }),
      checkExternalAgent,
      discoverExternalAgentCatalog,
    };
    await show();
    expect(row('Codex ACP')).toBeUndefined();
    expect(row('Custom command')).toBeDefined();
    const connection = row('Codex');
    expect(coloredWords(connection)).toEqual([]);
    await click(connection?.querySelector('[data-connection-row]'));
    expect(connection?.querySelector('[data-model="gemini-3-pro"]')).not.toBeNull();
    const path = control(/Codex ACP.*PATH/, connection);
    expect(path?.getAttribute('aria-expanded')).toBe('false');
    await click(path);
    const details = connection?.querySelector('[data-external-agent="preset"]');
    expect(details).toBeTruthy();
    expect(control('Ask for models', details ?? undefined)?.hasAttribute('disabled')).toBe(true);
    expect(control('Install from ACP Registry', details ?? undefined)).toBeUndefined();
    expect(control('Configure agent', details ?? undefined)).toBeDefined();
    expect(control('Remove Codex ACP', details ?? undefined)).toBeDefined();
    expect(checkExternalAgent).not.toHaveBeenCalled();
    await click(control('Check install', details ?? undefined));
    await settle();
    expect(checkExternalAgent).toHaveBeenCalledWith('preset');
    expect(discoverExternalAgentCatalog).toHaveBeenCalledWith('preset');
    expect(row('Codex ACP')).toBeDefined();
    expect(all('article[data-connection]')).toHaveLength(3);
  });

  it.each(['en', 'ko'])(
    'separates host observations, reports and unknowns in %s without probing',
    async (locale) => {
      const checkExternalAgent = vi.fn();
      const discoverExternalAgentCatalog = vi.fn();
      fixture.automation = {
        externalAgents: async () => ({
          agents: [
            agent(
              {
                probeState: 'not_checked',
                detectedVersion: null,
                lastCheckedAt: null,
                protocolPreference: 'v2',
              },
              { binary: 'unknown', runnable: 'unknown' },
            ),
          ],
          presets,
        }),
        checkExternalAgent,
        discoverExternalAgentCatalog,
      };
      await show(locale);
      const connection = row('Claude Code ACP');
      await click(connection?.querySelector('[data-connection-row]'));
      const details = connection?.querySelector('[data-external-agent]');
      const korean = locale === 'ko';
      expect(visibleText(details)).toMatch(korean ? /워크트리 밖/ : /outside the worktree/);
      expect(visibleText(details)).toMatch(korean ? /샌드박스/ : /no Corral sandbox/i);
      const entries = all('dl > div', details ?? document.body).map(visibleText);
      expect(entries).toEqual([
        expect.stringMatching(
          korean
            ? /Corral.*스냅숏.*권한.*클라이언트 터미널/
            : /Corral.*snapshots.*permission.*client terminal/i,
        ),
        expect.stringMatching(
          korean ? /에이전트 보고.*도구.*출력 토큰/ : /agent.*tool activity.*output tokens/i,
        ),
        expect.stringMatching(
          korean
            ? /미관측.*내부 모델 요청.*전체 맥락.*청구/
            : /unobserved.*internal model requests.*full context.*billing/i,
        ),
      ]);
      expect(entries.join(' ')).not.toContain('0');
      expect(visibleText(connection)).not.toMatch(
        /Ready to run|Check passed|진단 통과|실행 가능|ACP v2/,
      );
      expect(checkExternalAgent).not.toHaveBeenCalled();
      expect(discoverExternalAgentCatalog).not.toHaveBeenCalled();
    },
  );

  it.each([
    [undefined, 'auto', 'v1'],
    ['v1', 'v1', 'auto'],
  ] as const)(
    'shows the diagnosed ACP version separately and changes %s from %s to %s',
    async (preference, initial, next) => {
      let saved = agent({
        ...(preference && { protocolPreference: preference }),
        detectedProtocolVersion: 1,
      });
      const configureExternalAgent = vi.fn(async () => {
        saved = agent({ protocolPreference: next, detectedProtocolVersion: null });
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
      const labels = messages.ExternalAgents.protocol;
      expect(visibleText(protocol)).toBe(labels[initial]);
      expect(visibleText(dialog)).toContain('Detected protocol · ACP v1');
      expect(visibleText(dialog)).toContain('no Corral sandbox');
      await click(protocol);
      expect(control('ACP v2')).toBeDefined();
      await click(control(next === 'auto' ? /^Auto / : 'ACP v1'));
      await click(control('Save', dialog));
      await faceSettles();
      expect(configureExternalAgent).toHaveBeenCalledExactlyOnceWith('agent_claude', {
        protocolPreference: next,
      });
      expect(visibleText(row('Claude Code ACP'))).not.toContain('Detected protocol · ACP v1');
    },
  );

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
    const discoverExternalAgentCatalog = vi.fn(async () => {
      agents[0] = agent(
        {},
        { auth: 'accepted', catalog: { ...reported, state: 'reported', failure: null } },
      );
      return agents[0];
    });
    fixture.automation = {
      externalAgents: async () => ({ agents, presets }),
      checkExternalAgent,
      discoverExternalAgentCatalog,
    };
    await show();
    const line = row('Claude Code ACP');
    expect(coloredWords(line)).toEqual(['Not installed=var(--destructive)']);
    expect(visibleText(line)).toContain(
      'Not installed · Sign-in not observed · Models not asked · Check failed',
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
      'Installed · Session accepted · 2 models reported · Check passed',
    );
    expect(coloredWords(ready)).toEqual([]);
    expect(discoverExternalAgentCatalog).toHaveBeenCalledExactlyOnceWith('agent_claude');
  });

  it('switches reported and manually added ACP models independently without removing them', async () => {
    let current = agent({ customModels: ['private-model'] }, { catalog: reported });
    fixture.automation = {
      externalAgents: async () => ({ agents: [current], presets }),
      configureExternalAgent: async (id, { modelAvailability }) => {
        if (id !== current.agentId || !modelAvailability) throw new Error('Wrong agent or update');
        const next = new Set(current.disabledModels);
        if (modelAvailability.enabled) next.delete(modelAvailability.modelId);
        else next.add(modelAvailability.modelId);
        current = { ...current, disabledModels: [...next] };
        return current;
      },
    };
    await show();
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    const model = (id: string) =>
      row('Claude Code ACP')?.querySelector(`[data-model="${id}"] [role="switch"]`);
    await click(model('gemini-3-pro'));
    await settle();
    expect(model('gemini-3-pro')?.getAttribute('aria-checked')).toBe('false');
    expect(model('gemini-3-flash')?.getAttribute('aria-checked')).toBe('true');
    await click(model('private-model'));
    await settle();
    expect(model('private-model')?.getAttribute('aria-checked')).toBe('false');
    await click(model('gemini-3-pro'));
    await settle();
    expect(current.disabledModels).toEqual(['private-model']);
    expect(current.customModels).toEqual(['private-model']);
  });

  it('shows the newest reported model first without changing the agent default', async () => {
    const catalog = {
      ...reported,
      models: [
        ...reported.models,
        { modelId: 'gemini-4-flash', name: 'Gemini 4 Flash', options: null },
      ],
    };
    fixture.automation = {
      externalAgents: async () => ({ agents: [agent({}, { catalog })], presets }),
    };
    await show();
    await click(row('Claude Code ACP')?.querySelector('[data-connection-row]'));
    const items = all('[data-external-agent="agent_claude"] [data-model]');
    expect(items.map((item) => item.dataset.model)).toEqual([
      'gemini-4-flash',
      'gemini-3-pro',
      'gemini-3-flash',
    ]);
    expect(items[1]?.textContent).toContain('Default');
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
      'Installed · Sign-in required · Model list failed · Check passed',
    );
    expect(details?.querySelector('[data-observed]')).toBeNull();
    expect(all('[data-provenance="agent_reported"]', details ?? undefined)).toHaveLength(1);
    expect(details?.textContent).toMatch(/Models\s*Reported by agent · 1\.4\.0 · /);
    expect(details?.textContent).toContain(messages.ExternalAgents.teardownUnconfirmed);
    expect(control('Check install', details ?? document.body)).toBeDefined();
    const pro = details?.querySelector('[data-model="gemini-3-pro"]');
    expect(pro?.textContent).toContain('Default');
    const toggle = pro?.querySelector('[aria-expanded]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    await click(toggle);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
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
  it('opens the filtered Registry from a failed Codex check without installing or discovering', async () => {
    const agents: ExternalAgentView[] = [];
    const codex = agent(
      {
        name: 'Codex ACP',
        preset: 'codex-acp',
        command: ['codex-acp'],
        probeState: 'not_checked',
        detectedVersion: null,
      },
      { binary: 'unknown', runnable: 'unknown' },
    );
    const installExternalAgent = vi.fn();
    const discoverExternalAgentCatalog = vi.fn();
    fixture.automation = {
      externalAgents: async () => ({ agents, presets }),
      registerExternalAgent: async () => codex,
      checkExternalAgent: async () => {
        const missing = agent(
          { ...codex, probeState: 'not_found' },
          { binary: 'missing', runnable: 'blocked' },
        );
        agents.push(missing);
        return missing;
      },
      externalAgentRegistry: async () => ({
        agents: ['codex-acp', 'claude-acp'].map((id) => ({
          id,
          name: id === 'codex-acp' ? 'Codex' : 'Claude',
          description: '',
          version: '1.2.3',
          distribution: 'npx' as const,
          integrity: 'registry' as const,
        })),
      }),
      installExternalAgent,
      discoverExternalAgentCatalog,
    };
    await show();
    await click(control('Add provider'));
    await faceSettles();
    await click(control('ACP agents'));
    await click(directoryRow('Codex ACP'));
    await faceSettles();
    await click(control('Add'));
    await faceSettles();
    const found = document.querySelector('[role="dialog"] [data-external-agent]');
    expect(visibleText(found)).toMatch(/codex CLI.*does not include codex-acp.*ACP Registry/);
    await click(control('Install from ACP Registry', found ?? document.body));
    await faceSettles();
    expect(field('Search ACP Registry')?.value).toBe('codex-acp');
    expect(directoryRow('Codex')).toBeDefined();
    expect(directoryRow('Claude')).toBeUndefined();
    await click(directoryRow('Codex'));
    expect(visibleText(document.querySelector('[role="dialog"]'))).toContain('1.2.3');
    expect(installExternalAgent).not.toHaveBeenCalled();
    expect(discoverExternalAgentCatalog).not.toHaveBeenCalled();
  });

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
    const checkExternalAgent = vi.fn(async () => {
      agents[0] = agent({ ...agents[0], probeState: 'ready' });
      return agents[0];
    });
    const discoverExternalAgentCatalog = vi.fn(async () => {
      agents[0] = agent(
        { ...agents[0] },
        { auth: 'accepted', catalog: { ...reported, state: 'reported', failure: null } },
      );
      return agents[0];
    });
    fixture.automation = {
      externalAgents: async () => ({ agents, presets }),
      externalAgentRegistry,
      installExternalAgent,
      checkExternalAgent,
      discoverExternalAgentCatalog,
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
    expect(visibleText(dialog)).toContain('no Corral sandbox');
    await click(control('Install', dialog ?? document.body));
    await faceSettles();
    expect(installExternalAgent).toHaveBeenCalledExactlyOnceWith({
      id: 'fixture-agent',
      version: '2.4.1',
    });
    expect(checkExternalAgent).toHaveBeenCalledExactlyOnceWith('agent_fixture');
    expect(discoverExternalAgentCatalog).toHaveBeenCalledExactlyOnceWith('agent_fixture');
    expect(visibleText(document.querySelector('[role="dialog"] h2'))).toBe('Fixture Agent');
    expect(visibleText(document.querySelector('[role="dialog"]'))).toContain('Gemini 3 Pro');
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
    const discoverExternalAgentCatalog = vi.fn(async () => {
      agents[0] = agent(
        {},
        { auth: 'accepted', catalog: { ...reported, state: 'reported', failure: null } },
      );
      return agents[0];
    });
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
    const first = all('[data-directory-row]').find((el) => !el.closest('[hidden], [inert]'));
    expect(visibleText(first)).toMatch(/^ACP Registry .*recommended/i);
    expect(visibleText(directoryRow('Codex ACP'))).toMatch(/Codex ACP .*codex-acp.*PATH/);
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
      'Sign-in: Session accepted',
      'Models: 2 models reported',
      'Run: Check passed',
    ]);
    expect(discoverExternalAgentCatalog).toHaveBeenCalledExactlyOnceWith('agent_claude');
    await click(control('Refresh models', found ?? document.body));
    expect(discoverExternalAgentCatalog).toHaveBeenCalledTimes(2);
    expect(discoverExternalAgentCatalog).toHaveBeenLastCalledWith('agent_claude');
  });
});
