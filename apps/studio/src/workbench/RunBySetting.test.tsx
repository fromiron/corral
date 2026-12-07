// @vitest-environment jsdom
import type { AgentRole, ExternalAgentCatalog, ExternalAgentView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { RunBySetting, runnerChoice } from './RunBySetting.tsx';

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
  accessLevel: 'read_only',
  probeState: 'ready',
  detectedVersion: '0.9.1',
  writeCheckPassed: null,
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

it('offers an agent only where Corral can hold what it does', () => {
  const reader = agent({});
  const writer = agent({
    accessLevel: 'brokered_write',
    writeCheckPassed: { version: '0.9.1', checkedAt: '2026-12-06T00:00:00Z' },
  });
  const unproven = agent({
    accessLevel: 'brokered_write',
    writeCheckPassed: { version: '0.8.0', checkedAt: '2026-12-06T00:00:00Z' },
  });
  expect(runnerChoice(reader, true)).toEqual({ disabled: false, reason: null });
  expect(runnerChoice(reader, false)).toEqual({ disabled: true, reason: 'reviewOnly' });
  expect(runnerChoice(unproven, false)).toEqual({ disabled: true, reason: 'reviewOnly' });
  expect(runnerChoice(writer, false)).toEqual({ disabled: false, reason: null });
  expect(runnerChoice(agent({ probeState: 'not_found' }), true)).toEqual({
    disabled: true,
    reason: 'unavailable',
  });
});

type Role = Pick<
  AgentRole,
  'externalAgentId' | 'externalAgentConfig' | 'outputContract' | 'allowedWorkTools'
>;

async function mount(
  partial: Omit<Role, 'allowedWorkTools'> & Partial<Pick<Role, 'allowedWorkTools'>>,
  onConfigChange = vi.fn(),
) {
  const role: Role = { allowedWorkTools: ['read_file'], ...partial };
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
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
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
  const container = await mount({ externalAgentId: 'agent_codex', outputContract: 'review' });
  expect(container.textContent).toContain(messages.Provenance.unobservedArea);
  const trigger = container.querySelector<HTMLElement>('[data-slot="select-trigger"]');
  const note = document.getElementById(trigger?.getAttribute('aria-describedby') ?? '');
  expect(note?.textContent).toBe(messages.Inspector.externalLimits);
});

it('names the unobserved area on the agent choice before it is picked', async () => {
  agents.list = [agent({})];
  await mount({ outputContract: 'review' });
  const options = await openOptions(messages.Inspector.runBy);
  const codex = options.find((option) => option.textContent?.includes('Codex ACP'));
  expect(codex?.textContent).toContain(
    `${messages.ExternalAgents.access.read} · ${messages.Provenance.unobservedArea}`,
  );
  expect(options.find((option) => option.textContent === 'Corral')?.textContent).not.toContain(
    messages.Provenance.unobservedArea,
  );
});

it('sets a reported model and reasoning on a review role and marks only what a run confirmed', async () => {
  agents.list = [agent({})];
  const onConfigChange = vi.fn();
  const container = await mount(
    {
      externalAgentId: 'agent_codex',
      externalAgentConfig: { model: { configId: 'model', value: 'gpt-6' } },
      outputContract: 'review',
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
});

it('offers no agent model setting on a role that writes', async () => {
  agents.list = [
    agent({
      accessLevel: 'brokered_write',
      writeCheckPassed: { version: '0.9.1', checkedAt: '2026-12-06T00:00:00Z' },
    }),
  ];
  await mount({ externalAgentId: 'agent_codex', outputContract: 'draft' });
  expect(combobox(messages.Inspector.agentModel)).toBeNull();
});

it('treats a review role that can write files as a writer, as the server does', async () => {
  agents.list = [agent({})];
  await mount({
    externalAgentId: 'agent_codex',
    outputContract: 'review',
    allowedWorkTools: ['read_file', 'write_file'],
  });
  expect(combobox(messages.Inspector.agentModel)).toBeNull();
});
