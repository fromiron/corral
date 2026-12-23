// @vitest-environment jsdom
import type { HarnessApi } from '@corral/client';
import type { ProjectToolConfigRevision } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentSettings } from './DeploymentSettings.tsx';

vi.mock('use-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: () => async () => true,
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function showDeployments() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const deployment = {
    id: 'preview',
    name: 'Preview',
    environment: 'test',
    argv: ['node', 'deploy.mjs'],
    readbackArgv: ['node', 'check.mjs'],
    envRefs: ['DEPLOY_TOKEN'],
    timeoutMs: 30000,
  };
  const config = {
    projectId: 'project',
    revision: 3,
    hash: 'a'.repeat(64),
    createdAt: '2026-10-23T00:00:00Z',
    checks: [{ id: 'check', name: 'Check', argv: ['node', 'test.mjs'], timeoutMs: 1000 }],
    lspServers: [],
    mcpServers: [],
    deployments: [deployment],
  } as ProjectToolConfigRevision;
  const saveProjectTools = vi.fn(async (_id, _revision, next) => ({
    ...config,
    ...next,
    revision: 4,
  }));
  const onChange = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <DeploymentSettings
        api={{ saveProjectTools } as unknown as HarnessApi}
        projectId="project"
        config={config}
        onChange={onChange}
      />,
    ),
  );
  const button = (key: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === key,
    );
  const expand = async () => {
    const row = container.querySelector<HTMLButtonElement>('li button[aria-expanded]');
    await act(async () => row?.click());
  };
  return { saveProjectTools, config, onChange, deployment, button, container, expand };
}

it('keeps a deployment on cancel and on a failed confirmed removal', async () => {
  const { saveProjectTools, onChange, button, container, expand } = await showDeployments();
  await expand();
  await act(async () => button('remove')?.click());
  expect(saveProjectTools).not.toHaveBeenCalled();
  const action = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (candidate) => candidate.textContent === label,
    );
  expect(action('cancel')).toBeDefined();
  await act(async () => action('cancel')?.click());
  expect(saveProjectTools).not.toHaveBeenCalled();
  await act(async () => button('remove')?.click());
  const pending = Promise.withResolvers<never>();
  saveProjectTools.mockReturnValueOnce(pending.promise);
  await act(async () => action('remove')?.click());
  expect(document.activeElement).not.toBe(button('add'));
  await act(async () => pending.reject(new Error('Offline')));
  expect(saveProjectTools).toHaveBeenCalledOnce();
  expect(saveProjectTools).toHaveBeenCalledWith(
    'project',
    3,
    expect.objectContaining({ deployments: [] }),
  );
  expect(onChange).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Offline');
  await vi.waitFor(() => expect(document.activeElement).toBe(button('remove')));
  expect(container.textContent).toContain('Preview');
});

it('opens no empty deployment form, and saves an edit from the dialog its row opens, keeping the other project tools', async () => {
  const { saveProjectTools, onChange, button, config, deployment, expand } =
    await showDeployments();
  expect(saveProjectTools).not.toHaveBeenCalled();
  expect(document.body.querySelector('input[name=environment]')).toBeNull();
  await expand();
  await act(async () => button('edit')?.click());
  const environment = document.body.querySelector<HTMLInputElement>('input[name=environment]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter || !environment) throw new Error('Environment input missing');
  await act(async () => {
    setter.call(environment, 'staging');
    environment.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(saveProjectTools).not.toHaveBeenCalled();
  const save = [
    ...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((candidate) => candidate.textContent === 'save');
  await act(async () => save?.click());
  expect(saveProjectTools).toHaveBeenCalledWith(
    'project',
    3,
    expect.objectContaining({
      checks: config.checks,
      lspServers: [],
      mcpServers: [],
      deployments: [{ ...deployment, environment: 'staging' }],
    }),
  );
  expect(onChange).toHaveBeenCalledOnce();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});
