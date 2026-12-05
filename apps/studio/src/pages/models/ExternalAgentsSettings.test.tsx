// @vitest-environment jsdom
import type { ExternalAgent, ExternalAgentList } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { ProjectAutomationClient } from '../../workbench/automation.ts';
import { ExternalAgentsSettings } from './ExternalAgentsSettings.tsx';

const services = vi.hoisted(() => ({ automation: undefined as unknown }));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));

Element.prototype.getAnimations ??= () => [];

const presets: ExternalAgentList['presets'] = [
  { preset: 'codex-acp', name: 'Codex ACP', command: ['npx', '@zed-industries/codex-acp'] },
];
const agent = (extra: Partial<ExternalAgent> = {}): ExternalAgent => ({
  agentId: 'agent_codex',
  name: 'Codex ACP',
  preset: 'codex-acp',
  command: ['npx', '@zed-industries/codex-acp'],
  protocol: 'acp-v1',
  accessLevel: 'write_denied',
  probeState: 'not_found',
  detectedVersion: null,
  writeCheckPassed: null,
  lastCheckedAt: null,
  diagnostics: null,
  ...extra,
});

beforeEach(() => {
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
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function mount(automation: Partial<ProjectAutomationClient>) {
  services.automation = automation;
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
        <ExternalAgentsSettings />
      </IntlProvider>,
    );
  });
  return container;
}

const buttons = (name: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].filter(
    (item) => item.textContent?.trim() === name,
  );

it('lists an agent that cannot run with its cause and one way to check it again', async () => {
  let agents = [agent()];
  const checkExternalAgent = vi.fn(async () => {
    agents = [agent({ probeState: 'ready', accessLevel: 'read_only', detectedVersion: '0.9.1' })];
    return agents[0] as ExternalAgent;
  });
  const container = await mount({
    externalAgents: async () => ({ agents, presets }),
    checkExternalAgent,
  });
  expect(container.textContent).toContain(messages.ExternalAgents.heading);
  expect(container.textContent).toContain(messages.ExternalAgents.cause.notFound);
  const check = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${messages.Connections.actionNamed
      .replace('{action}', messages.ExternalAgents.checkAgain)
      .replace('{name}', 'Codex ACP')}"]`,
  );
  await act(async () => check?.click());
  expect(checkExternalAgent).toHaveBeenCalledWith('agent_codex');
  expect(container.textContent).toContain(
    messages.ExternalAgents.summary
      .replace('{protocol}', 'ACP v1')
      .replace('{access}', messages.ExternalAgents.access.read),
  );
});

const openDetails = async (container: HTMLElement) => {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[data-connection-row]')?.click(),
  );
  return container.querySelector<HTMLElement>('[data-external-agent]');
};

it('claims no access for an agent that cannot run', async () => {
  const container = await mount({
    externalAgents: async () => ({ agents: [agent()], presets }),
  });
  const details = await openDetails(container);
  expect(details?.textContent).toContain('npx @zed-industries/codex-acp');
  expect(details?.querySelector('[data-access]')).toBeNull();
  expect(details?.textContent).not.toContain(messages.ExternalAgents.accessDetail.denied);
});

it('marks a write agent read-only until a write check passed for the version it runs', async () => {
  const container = await mount({
    externalAgents: async () => ({
      agents: [
        agent({
          probeState: 'ready',
          accessLevel: 'brokered_write',
          detectedVersion: '0.9.2',
          writeCheckPassed: { version: '0.9.1', checkedAt: '2026-12-01T00:00:00Z' },
        }),
      ],
      presets,
    }),
  });
  expect(container.textContent).toContain(
    messages.ExternalAgents.summary
      .replace('{protocol}', 'ACP v1')
      .replace('{access}', messages.ExternalAgents.access.read),
  );
  const details = await openDetails(container);
  expect(details?.querySelector('[data-access]')?.getAttribute('data-access')).toBe('read_only');
  expect(details?.textContent).toContain(
    messages.ExternalAgents.accessDetail.unproven.replace('{version}', '0.9.2'),
  );
  expect(details?.textContent).not.toContain(messages.ExternalAgents.access.write);
});

it('adds a preset agent by its exact command and checks it right away', async () => {
  const agents: ExternalAgent[] = [];
  const registerExternalAgent = vi.fn(async () => {
    agents.push(agent({ probeState: 'not_checked' }));
    return agents[0] as ExternalAgent;
  });
  const checkExternalAgent = vi.fn(async () => agents[0] as ExternalAgent);
  await mount({
    externalAgents: async () => ({ agents, presets }),
    registerExternalAgent,
    checkExternalAgent,
  });
  await act(async () => buttons(messages.ExternalAgents.add)[0]?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.querySelector('[data-testid="external-agent-argv"]')?.textContent).toContain(
    'npx @zed-industries/codex-acp',
  );
  expect(dialog?.textContent).toContain(messages.ExternalAgents.launchHint);
  await act(async () =>
    buttons(messages.ExternalAgents.add, dialog ?? document)
      .at(-1)
      ?.click(),
  );
  expect(registerExternalAgent).toHaveBeenCalledWith({ preset: 'codex-acp' });
  expect(checkExternalAgent).toHaveBeenCalledWith('agent_codex');
});
