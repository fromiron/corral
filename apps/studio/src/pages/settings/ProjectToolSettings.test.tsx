// @vitest-environment jsdom
import type { HarnessApi } from '@corral/client';
import type { ProjectToolConfig, ProjectToolConfigRevision } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectToolSettings } from './ProjectToolSettings.tsx';

// What the screen tells the unsaved-changes guard: the guard itself needs the settings frame.
const forms = vi.hoisted(() => ({ dirty: [] as boolean[] }));
vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('../../services.tsx', () => ({ useServices: () => ({}) }));
vi.mock('../FilesViews.tsx', () => ({ WORKSPACE_CHANGED: 'corral:workspace-changed' }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: (form: { dirty: boolean }) => {
    forms.dirty.push(form.dirty);
    return async () => true;
  },
  useSettingsTask: () => async (task: () => Promise<void>) => task(),
}));

it('editing language tools preserves debugger and deployment configuration with the same revision guard', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const config = {
    projectId: 'project',
    revision: 3,
    hash: 'a'.repeat(64),
    createdAt: '2026-10-23T00:00:00Z',
    checks: [],
    mcpServers: [],
    lspServers: [
      {
        id: 'typescript',
        name: 'TypeScript',
        argv: ['typescript-language-server', '--stdio'],
        languageIds: ['typescript'],
        fileExtensions: ['.ts'],
        timeoutMs: 30000,
      },
    ],
    debugAdapters: [
      { id: 'js_debug', name: 'JavaScript', argv: ['node', 'adapter.js'], timeoutMs: 30000 },
    ],
    debugConfigurations: [
      {
        id: 'debug_app',
        name: 'App',
        adapterId: 'js_debug',
        runtime: 'node',
        request: 'launch',
        program: 'app.js',
        cwd: '.',
        args: [],
        envRefs: [],
      },
    ],
    deployments: [
      {
        id: 'deploy_test',
        name: 'Test',
        environment: 'local',
        argv: ['node', 'deploy.js'],
        readbackArgv: ['node', 'read.js'],
        timeoutMs: 30000,
        envRefs: [],
      },
    ],
  };
  const saveProjectTools = vi.fn(
    async (_projectId: string, _revision: number, _values: ProjectToolConfig) => config,
  );
  const inspectProjectTool = vi.fn(async () => ({
    command: { argv: ['typescript-language-server', '--stdio'] },
    fingerprint: 'f'.repeat(64),
    trustedAt: null,
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ProjectToolSettings
          api={{ saveProjectTools, inspectProjectTool } as unknown as HarnessApi}
          projectId="project"
          config={config as unknown as ProjectToolConfigRevision}
          onChange={() => {}}
        />,
      ),
    );
    const row = container.querySelector<HTMLButtonElement>('li button[aria-expanded]');
    await act(async () => row?.click());
    const remove = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Harness.removeTool',
    );
    expect(remove).toBeDefined();
    await act(async () => remove?.click());
    expect(saveProjectTools).toHaveBeenCalledWith('project', 3, {
      checks: [],
      mcpServers: [],
      lspServers: [],
      debugAdapters: config.debugAdapters,
      debugConfigurations: config.debugConfigurations,
      deployments: config.deployments,
    });
    const editConfiguration = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) =>
        button.textContent === 'DebuggerSettings.edit' &&
        button.parentElement?.textContent?.includes('App · node'),
    );
    await act(async () => editConfiguration?.click());
    const saveDebugger = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'DebuggerSettings.save',
    );
    expect(saveDebugger?.disabled).toBe(false);
    await act(async () => saveDebugger?.click());
    const saved = saveProjectTools.mock.calls.at(-1)?.[2] as ProjectToolConfigRevision | undefined;
    expect(saved?.debugConfigurations?.[0]).not.toHaveProperty('outFiles');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

const languageServer = {
  id: 'typescript',
  name: 'TypeScript',
  argv: ['typescript-language-server', '--stdio'],
  languageIds: ['typescript'],
  fileExtensions: ['.ts'],
  timeoutMs: 30000,
};
const toolConfig = (lspServers: (typeof languageServer)[]) => ({
  projectId: 'project',
  revision: 3,
  hash: 'a'.repeat(64),
  createdAt: '2026-10-23T00:00:00Z',
  checks: [],
  mcpServers: [],
  lspServers,
  debugAdapters: [],
  debugConfigurations: [],
  deployments: [],
});
const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
  vi.unstubAllGlobals();
});
async function show(config: ReturnType<typeof toolConfig>, api: Partial<HarnessApi>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  unmounts.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <ProjectToolSettings
        api={api as HarnessApi}
        projectId="project"
        config={config as unknown as ProjectToolConfigRevision}
        onChange={() => {}}
      />,
    ),
  );
  return container;
}
const buttonNamed = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === name,
  );
/** The controls a person can reach in a row as it stands: nothing inside a closed fold. */
const reachable = (row: Element) =>
  [...row.querySelectorAll<HTMLButtonElement>('button')]
    .filter((button) => !button.closest('[inert]') && !button.hasAttribute('aria-expanded'))
    .map((button) => button.textContent);
async function fill(within: ParentNode, label: string, value: string) {
  const field = [...within.querySelectorAll('label')]
    .find((candidate) => candidate.textContent?.startsWith(label))
    ?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!field) throw new Error(`No field ${label}`);
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('opens no empty language server form, and adds a server from the dialog the list head opens', async () => {
  const config = toolConfig([]);
  const saveProjectTools = vi.fn(
    async (_project: string, _revision: number, values: ProjectToolConfig) => ({
      ...config,
      ...values,
      revision: 4,
    }),
  );
  const container = await show(config, { saveProjectTools } as Partial<HarnessApi>);
  expect(document.body.textContent).not.toContain('Harness.lspId');
  await act(async () => buttonNamed(container, 'Harness.addLsp')?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error('No dialog');
  expect(dialog.textContent).toContain('Harness.lspId');
  await fill(dialog, 'Harness.lspId', 'typescript');
  await fill(dialog, 'Harness.lspName', 'TypeScript');
  await fill(dialog, 'Harness.lspLanguages', 'typescript');
  await fill(dialog, 'Harness.lspExtensions', '.ts');
  await fill(dialog, 'Harness.lspArgv', 'typescript-language-server\n--stdio');
  await act(async () => buttonNamed(dialog, 'Harness.saveLsp')?.click());
  expect(saveProjectTools).toHaveBeenCalledWith(
    'project',
    3,
    expect.objectContaining({ lspServers: [languageServer] }),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("reads a tool's command when its row first opens, and keeps trust, edit and remove in the details", async () => {
  const inspectProjectTool = vi.fn(async () => ({
    command: { argv: ['typescript-language-server', '--stdio'] },
    fingerprint: 'f'.repeat(64),
    trustedAt: null,
  }));
  const container = await show(toolConfig([languageServer]), {
    inspectProjectTool,
  } as unknown as Partial<HarnessApi>);
  const row = container.querySelector('li');
  const toggle = row?.querySelector<HTMLButtonElement>('button[aria-expanded]');
  if (!row || !toggle) throw new Error('No row');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(reachable(row)).toEqual([]);
  expect(inspectProjectTool).not.toHaveBeenCalled();
  await act(async () => toggle.click());
  expect(inspectProjectTool).toHaveBeenCalledExactlyOnceWith('project', 'lsp', 'typescript');
  expect(row.textContent).toContain('typescript-language-server');
  expect(row.textContent).toContain('f'.repeat(64));
  expect(reachable(row)).toEqual(['Harness.trustCheck', 'Harness.editTool', 'Harness.removeTool']);
  await act(async () => toggle.click());
  await act(async () => toggle.click());
  expect(inspectProjectTool).toHaveBeenCalledOnce();
});

it('opening a saved language server to edit it is not an unsaved change until a field changes', async () => {
  const inspectProjectTool = vi.fn(async () => ({
    command: { argv: ['typescript-language-server', '--stdio'] },
    fingerprint: 'f'.repeat(64),
    trustedAt: null,
  }));
  const container = await show(toolConfig([languageServer]), {
    inspectProjectTool,
  } as unknown as Partial<HarnessApi>);
  const toggle = container.querySelector<HTMLButtonElement>('li button[aria-expanded]');
  await act(async () => toggle?.click());
  forms.dirty.length = 0;
  await act(async () => buttonNamed(container, 'Harness.editTool')?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error('No dialog');
  expect(forms.dirty).not.toContain(true);
  await fill(dialog, 'Harness.lspName', 'Renamed');
  expect(forms.dirty).toContain(true);
});
