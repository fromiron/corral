// @vitest-environment jsdom
import type { AgentRole, ExternalAgentCatalog, ExternalAgentView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { RunBySetting } from './RunBySetting.tsx';

const agents = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('../services.tsx', () => ({
  useServices: () => ({
    automation: { externalAgents: async () => ({ agents: agents.list, presets: [] }) },
  }),
}));

const catalog: ExternalAgentCatalog = {
  state: 'reported',
  observedAt: '2026-12-06T09:30:00Z',
  agentVersion: '0.9.1',
  modelConfigId: 'model',
  defaultModelId: 'gpt-6',
  models: [
    {
      modelId: 'gpt-6',
      name: 'GPT-6',
      options: [
        {
          id: 'reasoning_effort',
          name: 'Reasoning',
          category: 'thought_level',
          currentValue: 'medium',
          choices: [
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    },
    { modelId: 'gpt-6-mini', name: 'GPT-6 Mini', options: [] },
  ],
  options: [],
  probeWarnings: [],
  failure: null,
  confirmed: [
    { modelId: 'gpt-6', configId: 'reasoning_effort', value: 'high', at: '2026-12-06T11:00:00Z' },
  ],
};

const agent = (extra: Partial<ExternalAgentView>): ExternalAgentView => ({
  agentId: 'agent_codex',
  name: 'Codex ACP',
  preset: 'codex-acp',
  command: ['codex-acp'],
  protocol: 'acp-v1',
  probeState: 'ready',
  detectedVersion: '0.9.1',
  lastCheckedAt: null,
  diagnostics: null,
  authMethods: 'none',
  observed: { binary: 'found', auth: 'not_required', catalog, runnable: 'ready' },
  ...extra,
});

Element.prototype.getAnimations ??= () => [];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

type Role = Pick<AgentRole, 'externalAgentId' | 'externalAgentConfig'>;

async function mount(role: Role, onConfigChange = vi.fn(), locale = 'en') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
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
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
        <RunBySetting role={role} onChange={() => {}} onConfigChange={onConfigChange} />
      </IntlProvider>,
    );
  });
  return container;
}

const combobox = (label: string) =>
  document.querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`);
const openOptions = async (label: string) => {
  await act(async () => combobox(label)?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  const popup = [...document.querySelectorAll('[data-slot="select-popup"]')].at(-1);
  return [...(popup?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
};

it('marks a role run by an external agent and ties its limits to the field', async () => {
  agents.list = [agent({})];
  const container = await mount({ externalAgentId: 'agent_codex' });
  expect(container.textContent).toContain(messages.Provenance.unobservedArea);
  const trigger = container.querySelector<HTMLElement>('[data-slot="select-trigger"]');
  const note = document.getElementById(trigger?.getAttribute('aria-describedby') ?? '');
  expect(note?.textContent).toContain(messages.Inspector.externalLimits);
  expect(note?.textContent).toContain('Check passed');
  expect(note?.textContent).toContain('2 models reported');
  expect(note?.textContent).toMatch(/Pi harness tools/i);
  expect(note?.textContent).toMatch(/supported permission requests/i);
  expect(note?.textContent).toMatch(/no Corral sandbox/i);
});

it('distinguishes catalog-only protocol evidence from a run check in Korean', async () => {
  agents.list = [
    agent({
      probeState: 'not_checked',
      detectedVersion: null,
      protocolPreference: 'v1',
      observed: {
        binary: 'unknown',
        auth: 'accepted',
        runnable: 'unknown',
        catalog: { ...catalog, protocolVersion: 2 },
      },
    }),
  ];
  const container = await mount({ externalAgentId: 'agent_codex' }, vi.fn(), 'ko');
  const text = container.textContent;
  expect(text).toContain('모델 목록 · ACP v2');
  expect(text).toContain('진단 전');
  expect(text).toContain('내부 모델 요청');
  expect(text).toContain('전체 맥락');
  expect(text).not.toMatch(/실행 가능|진단 통과|ACP v1/);
});

it('keeps a missing role runner visible without borrowing another agent’s status', async () => {
  agents.list = [agent({ detectedProtocolVersion: 2 })];
  const container = await mount({ externalAgentId: 'gone' });
  expect(container.textContent).toContain('gone');
  expect(container.textContent).toContain('Agent unavailable');
  expect(container.textContent).not.toMatch(/Check passed|Ready to run|ACP v2/);
});

it('names the unobserved area on the agent choice before it is picked', async () => {
  agents.list = [agent({})];
  await mount({});
  const options = await openOptions(messages.Inspector.runBy);
  const codex = options.find((option) => option.textContent?.includes('Codex ACP'));
  expect(codex?.textContent).toBe(`Codex ACP${messages.Provenance.unobservedArea}`);
  expect(options.find((option) => option.textContent === 'Corral (Pi)')?.textContent).not.toContain(
    messages.Provenance.unobservedArea,
  );
});

it.each(['thought_level', 'thinking'])(
  'sets a reported model and %s and marks only what a run confirmed',
  async (category) => {
    const selected = agent({ observed: structuredClone(agent({}).observed) });
    selected.observed.catalog.models[0]!.options![0]!.category = category;
    agents.list = [selected];
    const onConfigChange = vi.fn();
    const container = await mount(
      {
        externalAgentId: 'agent_codex',
        externalAgentConfig: { model: { configId: 'model', value: 'gpt-6' } },
      },
      onConfigChange,
    );
    expect(container.querySelectorAll('[data-provenance="agent_reported"]')).toHaveLength(1);
    const models = await openOptions(messages.Inspector.agentModel);
    expect(models.map((option) => option.textContent)).toEqual([
      messages.Inspector.agentDefault,
      'GPT-6',
      'GPT-6 Mini',
    ]);
    await act(async () => models[2]?.click());
    expect(onConfigChange).toHaveBeenLastCalledWith({
      model: { configId: 'model', value: 'gpt-6-mini' },
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    const levels = await openOptions(messages.Inspector.agentReasoning);
    expect(levels.map((option) => option.textContent)).toEqual([
      messages.Inspector.agentDefault,
      'Medium',
      `High${messages.ExternalAgents.confirmedShort}`,
    ]);
    await act(async () => levels[2]?.click());
    expect(onConfigChange).toHaveBeenLastCalledWith({
      model: { configId: 'model', value: 'gpt-6' },
      reasoning: { configId: 'reasoning_effort', value: 'high' },
    });
  },
);

it.each([false, true])(
  'groups an unavailable Codex preset without changing a saved runner (saved=%s)',
  async (saved) => {
    agents.list = [
      agent({
        probeState: 'not_found',
        observed: { binary: 'missing', auth: 'unknown', catalog, runnable: 'blocked' },
      }),
      agent({
        agentId: 'installed',
        name: 'Codex',
        preset: 'custom',
        installation: {
          id: 'codex-acp',
          version: '2.14.1',
          distribution: 'npx',
          integrity: 'registry',
        },
      }),
    ];
    const container = await mount(saved ? { externalAgentId: 'agent_codex' } : {});
    const choices = await openOptions(messages.Inspector.runBy);
    expect(choices.some((choice) => choice.textContent?.startsWith('Codex ACP'))).toBe(saved);
    expect(
      choices.some((choice) => choice.textContent === `Codex${messages.Provenance.unobservedArea}`),
    ).toBe(true);
    expect(container.querySelector('[data-run-by]')?.getAttribute('data-run-by')).toBe(
      saved ? 'agent_codex' : 'corral',
    );
  },
);

it('offers every registered agent, whatever its check says', async () => {
  agents.list = [
    agent({}),
    agent({ agentId: 'agent_missing', name: 'Missing ACP', probeState: 'not_found' }),
    agent({ agentId: 'agent_new', name: 'New ACP', probeState: 'not_checked' }),
  ];
  await mount({});
  const options = await openOptions(messages.Inspector.runBy);
  expect(
    options.map((option) => [option.textContent, option.getAttribute('aria-disabled')]),
  ).toEqual([
    ['Corral (Pi)', null],
    [`Codex ACP${messages.Provenance.unobservedArea}`, null],
    [`Missing ACP${messages.Provenance.unobservedArea}`, null],
    [`New ACP${messages.Provenance.unobservedArea}`, null],
  ]);
});

it('selects a custom model with its source and keeps a reported duplicate only once', async () => {
  agents.list = [agent({ customModels: ['gpt-6', 'custom-runner'] })];
  const onConfigChange = vi.fn();
  await mount({ externalAgentId: 'agent_codex' }, onConfigChange);
  const models = await openOptions(messages.Inspector.agentModel);
  expect(models.filter((option) => option.textContent === 'GPT-6')).toHaveLength(1);
  const custom = models.find((option) => option.textContent?.includes('custom-runner'));
  expect(custom?.textContent).toContain('User-configured');
  await act(async () => custom?.click());
  expect(onConfigChange).toHaveBeenLastCalledWith({
    model: { configId: 'model', value: 'custom-runner' },
  });
});
