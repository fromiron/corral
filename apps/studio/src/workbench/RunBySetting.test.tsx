// @vitest-environment jsdom
import type { AgentRole, ExternalAgent } from '@corral/contracts';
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

const agent = (extra: Partial<ExternalAgent>): ExternalAgent => ({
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
  ...extra,
});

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

it('marks a role run by an external agent and ties its limits to the field', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  agents.list = [agent({})];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const role = { externalAgentId: 'agent_codex', outputContract: 'review' } as Pick<
    AgentRole,
    'externalAgentId' | 'outputContract'
  >;
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunBySetting role={role} onChange={() => {}} />
      </IntlProvider>,
    );
  });
  expect(container.textContent).toContain(messages.TeamEditor.tags.external);
  const trigger = container.querySelector<HTMLElement>('[data-slot="select-trigger"]');
  const note = document.getElementById(trigger?.getAttribute('aria-describedby') ?? '');
  expect(note?.textContent).toBe(messages.Inspector.externalLimits.replace('{agent}', 'Codex ACP'));
});
