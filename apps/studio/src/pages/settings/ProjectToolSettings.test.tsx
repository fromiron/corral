// @vitest-environment jsdom
import { ApiError, type HarnessApi } from '@corral/client';
import type { ProjectToolConfig, ProjectToolConfigRevision } from '@corral/contracts';
import { act, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { WorkFolderSection } from '../FilesViews.tsx';
import { ProjectToolSettings, WorkspaceToolSettings } from './ProjectToolSettings.tsx';

// What the screen tells the unsaved-changes guard: the guard itself needs the settings frame.
const forms = vi.hoisted(() => ({ dirty: [] as boolean[] }));
vi.mock('use-intl', async (original) => ({
  ...(await original<typeof import('use-intl')>()),
  useLocale: () => services.locale,
  useTranslations: (namespace: string) =>
    useCallback((key: string) => `${namespace}.${key}`, [namespace]),
}));
const services = vi.hoisted(() => ({ current: {} as Record<string, unknown>, locale: 'en' }));
vi.mock('../../services.tsx', () => ({ useServices: () => services.current }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: (form: { dirty: boolean }) => {
    forms.dirty.push(form.dirty);
    return async () => true;
  },
  useSettingsTask: () => async (task: () => Promise<void>) => task(),
}));

it('editing language tools preserves deployment configuration with the same revision guard', async () => {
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
    configRevision: 3,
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
    expect(saveProjectTools).not.toHaveBeenCalled();
    const action = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (button) => button.textContent === label,
      );
    await vi.waitFor(() => expect(document.activeElement).toBe(action('Harness.cancelLsp')));
    await act(async () => action('Harness.cancelLsp')?.click());
    expect(saveProjectTools).not.toHaveBeenCalled();
    await act(async () => remove?.click());
    const pending = Promise.withResolvers<never>();
    saveProjectTools.mockReturnValueOnce(pending.promise);
    await act(async () => action('Harness.removeTool')?.click());
    expect(document.activeElement?.textContent).not.toBe('Harness.addLsp');
    expect(remove?.disabled || remove?.getAttribute('aria-disabled') === 'true').toBe(true);
    await act(async () => pending.reject(new Error('Offline')));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Offline');
    await vi.waitFor(() => expect(document.activeElement).toBe(remove));
    expect(saveProjectTools).toHaveBeenCalledOnce();
    await act(async () => remove?.click());
    await act(async () => action('Harness.removeTool')?.click());
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Harness.addLsp'));
    expect(saveProjectTools).toHaveBeenCalledTimes(2);
    expect(saveProjectTools).toHaveBeenCalledWith('project', 3, {
      checks: [],
      mcpServers: [],
      lspServers: [],
      deployments: config.deployments,
    });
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
  deployments: [],
});
const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
  services.current = {};
  services.locale = 'en';
  vi.unstubAllGlobals();
});
function mount() {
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
  return { container, root };
}
async function show(config: ProjectToolConfigRevision, api: Partial<HarnessApi>) {
  const { container, root } = mount();
  const render = (next: ProjectToolConfigRevision) =>
    act(async () =>
      root.render(
        <ProjectToolSettings
          api={api as HarnessApi}
          projectId={next.projectId}
          config={next}
          onChange={() => {}}
        />,
      ),
    );
  await render(config);
  return { container, render };
}
const buttonNamed = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === name,
  );
const clickNamed = (within: ParentNode, name: string) => {
  const button = buttonNamed(within, name);
  assert(button, name);
  return act(async () => button.click());
};
/** The controls a person can reach in a row as it stands: nothing inside a closed fold. */
const reachable = (row: Element) =>
  [...row.querySelectorAll<HTMLButtonElement>('button')]
    .filter((button) => !button.closest('[inert]') && !button.hasAttribute('aria-expanded'))
    .map((button) => button.textContent);
async function fill(within: ParentNode, label: string, value: string) {
  const field =
    within.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`) ??
    [...within.querySelectorAll('label')]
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
  const { container } = await show(config, { saveProjectTools } as Partial<HarnessApi>);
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

async function registeredCheck() {
  const { container, root } = mount();
  let revision = 7;
  let check = { id: 'check_1', name: 'Unit', argv: ['pnpm', 'test'], timeoutMs: 42000 };
  const replace = () => {
    revision++;
    check = { ...check, argv: ['pnpm', 'lint'] };
  };
  const inspect = vi.fn(async () => ({
    command: check,
    configRevision: revision,
    fingerprint: String(revision).repeat(64),
    trustedAt: null,
  }));
  const configure = vi.fn(async () => replace());
  const waitForBinding = vi.fn<() => Promise<void>>();
  const binding = async () => {
    await waitForBinding();
    return {
      bindingId: 'binding_1',
      projectId: 'project',
      path: '/folder',
      isGit: true,
      checksRevision: revision,
      verifyCommands: [check],
    };
  };
  services.current = {
    mode: 'server',
    workspaces: { binding, configure },
    harnesses: {
      projectTools: async () => ({ ...toolConfig([]), revision, checks: [check] }),
      inspectProjectTool: inspect,
    },
  };
  await act(async () =>
    root.render(
      <>
        <WorkFolderSection projectId="project" />
        <WorkspaceToolSettings projectId="project" />
      </>,
    ),
  );
  const row = container.querySelector<HTMLElement>('ul[aria-label="Harness.projectChecks"] li');
  const control = row?.querySelector<HTMLButtonElement>('button[aria-expanded]');
  const field = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Files.checksHeading"]',
  );
  assert(row && control && field);
  const toggle = () => act(async () => control.click());
  const edit = (value: string) => fill(container, 'Files.checksHeading', value);
  const save = () => clickNamed(container, 'Files.saveChecks');
  const discard = () => clickNamed(container, 'Files.checkConflict.discard');
  return { field, edit, save, discard, row, toggle, replace, configure, waitForBinding, inspect };
}

it('hides the previous fingerprint while the saved binding is still loading', async () => {
  const { field, edit, save, row, toggle, waitForBinding } = await registeredCheck();
  await toggle();
  expect(row.textContent).toContain('7'.repeat(64));
  await edit('Unit = pnpm lint');
  const held = Promise.withResolvers<void>();
  waitForBinding.mockReturnValueOnce(held.promise);
  try {
    await save();
    expect(field.matches(':disabled')).toBe(true);
    expect(row.textContent).not.toContain('7'.repeat(64));
    expect(row.textContent).not.toContain('pnpm test');
  } finally {
    await act(async () => held.resolve());
  }
  expect(row.textContent).toContain('8'.repeat(64));
  expect(row.textContent).toContain('pnpm lint');
});

it('refreshes an expanded command and fingerprint when discarding a conflicting draft', async () => {
  const { field, edit, save, discard, row, toggle, replace, configure } = await registeredCheck();
  await toggle();
  expect(row.textContent).toContain('7'.repeat(64));
  await edit('Unit = pnpm build');
  replace();
  configure.mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'changed'));
  await save();
  await discard();
  expect(field.value).toBe('Unit = pnpm lint');
  expect(row.textContent).toContain('pnpm lint');
  expect(row.textContent).toContain('8'.repeat(64));
  expect(row.textContent).not.toContain('7'.repeat(64));
});

it('refreshes the parent when inspection finds a newer tool revision', async () => {
  const { row, toggle, replace } = await registeredCheck();
  replace();
  await toggle();
  expect(row.textContent).toContain('pnpm lint');
  expect(row.textContent).toContain('8'.repeat(64));
  expect(row.querySelector('[role="alert"]')).toBeNull();
});

it('recovers when Read again finds a newer revision after an inspection failure', async () => {
  const { row, toggle, replace, inspect } = await registeredCheck();
  inspect.mockRejectedValueOnce(new Error('offline'));
  await toggle();
  expect(row.querySelector('[role="alert"]')?.textContent).toBe('Harness.launchUnread');
  replace();
  await clickNamed(row, 'Harness.readLaunchAgain');
  expect(row.textContent).toContain('pnpm lint');
  expect(row.textContent).toContain('8'.repeat(64));
});

it('ignores a late inspection after the same check changes and never reuses it across projects', async () => {
  const config = (projectId: string, revision: number, flag: string) => ({
    ...toolConfig([]),
    projectId,
    revision,
    checks: [{ id: 'unit', name: 'Unit', argv: ['node', flag], timeoutMs: 1000 }],
  });
  const initial = config('first', 1, '--version');
  const saved = config('first', 2, '--help');
  const other = config('other', 2, '--check');
  const launch = (value: ProjectToolConfigRevision, fingerprint: string) => ({
    command: value.checks[0]!,
    configRevision: value.revision,
    fingerprint: fingerprint.repeat(64),
    trustedAt: null,
  });
  const pending = Promise.withResolvers<ReturnType<typeof launch>>();
  const inspectProjectTool = vi
    .fn<HarnessApi['inspectProjectTool']>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(launch(saved, 'b'))
    .mockResolvedValueOnce(launch(other, 'c'));
  const { container, render } = await show(initial, { inspectProjectTool });
  const toggle = () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('li button[aria-expanded]')!.click(),
    );
  await toggle();
  await render(saved);
  await act(async () => pending.resolve(launch(initial, 'a')));
  expect(container.textContent).toContain('node --help');
  expect(container.textContent).toContain('b'.repeat(64));
  expect(container.textContent).not.toContain('a'.repeat(64));
  await toggle();
  await render(other);
  await toggle();
  expect(container.textContent).toContain('node --check');
  expect(container.textContent).toContain('c'.repeat(64));
  expect(container.textContent).not.toContain('b'.repeat(64));
});

it("reads a tool's command when its row first opens, and keeps edit and remove in the details", async () => {
  const inspectProjectTool = vi.fn(async () => ({
    command: { argv: ['typescript-language-server', '--stdio'] },
    configRevision: 3,
    fingerprint: 'f'.repeat(64),
    trustedAt: null,
  }));
  const { container } = await show(toolConfig([languageServer]), {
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
  expect(reachable(row)).toEqual(['Harness.editTool', 'Harness.removeTool']);
  await act(async () => toggle.click());
  await act(async () => toggle.click());
  expect(inspectProjectTool).toHaveBeenCalledOnce();
});

it('opening a saved language server to edit it is not an unsaved change until a field changes', async () => {
  const inspectProjectTool = vi.fn(async () => ({
    command: { argv: ['typescript-language-server', '--stdio'] },
    configRevision: 3,
    fingerprint: 'f'.repeat(64),
    trustedAt: null,
  }));
  const { container } = await show(toolConfig([languageServer]), {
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

it('keeps an open language server edit bound to its opening revision across automatic refreshes', async () => {
  const { container, root } = mount();
  let revision = 2;
  let servers = [{ ...languageServer, argv: ['node', '--version'] }];
  const check = { id: 'check_1', name: 'Unit', argv: ['node', '--version'], timeoutMs: 30000 };
  const inspectDeferred = Promise.withResolvers<{
    command: typeof check;
    configRevision: number;
    fingerprint: string;
    trustedAt: null;
  }>();
  const saveProjectTools = vi.fn(async (_project: string, expectedRevision: number) => {
    if (expectedRevision !== revision) throw new ApiError(409, 'REVISION_CONFLICT', 'stale');
    return { ...toolConfig(servers), revision: revision + 1, checks: [check] };
  });
  services.current = {
    mode: 'server',
    harnesses: {
      projectTools: async () => ({
        ...toolConfig(servers),
        revision,
        checks: [check],
      }),
      inspectProjectTool: vi.fn(async (_project: string, kind: string) => {
        if (kind === 'check') return inspectDeferred.promise;
        const [server] = servers;
        assert(server);
        return {
          command: server,
          configRevision: revision,
          fingerprint: 'a'.repeat(64),
          trustedAt: null,
        };
      }),
      saveProjectTools,
    },
  };
  await act(async () => root.render(<WorkspaceToolSettings projectId="project" />));
  const checkToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectChecks"] button[aria-expanded]',
  );
  const lspToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectLsp"] button[aria-expanded]',
  );
  assert(checkToggle && lspToggle);
  await act(async () => checkToggle.click());
  await act(async () => lspToggle.click());
  await clickNamed(container, 'Harness.editTool');
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert(dialog);
  await fill(dialog, 'Harness.lspName', 'Renamed');
  revision = 3;
  servers = [{ ...languageServer, argv: ['node', '--help'] }];
  await act(async () =>
    inspectDeferred.resolve({
      command: check,
      configRevision: 3,
      fingerprint: 'b'.repeat(64),
      trustedAt: null,
    }),
  );
  await clickNamed(dialog, 'Harness.saveLsp');
  expect(saveProjectTools).toHaveBeenCalledWith(
    'project',
    2,
    expect.objectContaining({
      lspServers: [expect.objectContaining({ name: 'Renamed', argv: ['node', '--version'] })],
    }),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('stale');
});

it('preserves an open language server draft and offers retry when automatic refresh fails', async () => {
  const { container, root } = mount();
  let revision = 2;
  let failRefresh = false;
  const projectTools = vi.fn(async () => {
    if (failRefresh) throw new Error('network failed');
    return {
      ...toolConfig([languageServer]),
      revision,
      checks: [{ id: 'check_1', name: 'Unit', argv: ['node', '--version'], timeoutMs: 30000 }],
    };
  });
  const inspectProjectTool = vi.fn(async (_project: string, kind: string) => ({
    command:
      kind === 'check'
        ? { id: 'check_1', name: 'Unit', argv: ['node', '--version'], timeoutMs: 30000 }
        : languageServer,
    configRevision: revision,
    fingerprint: 'a'.repeat(64),
    trustedAt: null,
  }));
  services.current = {
    mode: 'server',
    harnesses: { projectTools, inspectProjectTool },
  };
  await act(async () => root.render(<WorkspaceToolSettings projectId="project" />));
  const lspToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectLsp"] button[aria-expanded]',
  );
  assert(lspToggle);
  await act(async () => lspToggle.click());
  await clickNamed(container, 'Harness.editTool');
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert(dialog);
  await fill(dialog, 'Harness.lspName', 'Unsaved draft name');
  revision = 3;
  failRefresh = true;
  const checkToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectChecks"] button[aria-expanded]',
  );
  assert(checkToggle);
  await act(async () => checkToggle.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  const nameField = [...dialog.querySelectorAll('label')]
    .find((candidate) => candidate.textContent?.startsWith('Harness.lspName'))
    ?.querySelector<HTMLInputElement>('input');
  expect(nameField?.value).toBe('Unsaved draft name');
  expect(container.textContent).toContain('Harness.loadFailed');
  failRefresh = false;
  await clickNamed(container, 'Files.retry');
  expect(container.textContent).not.toContain('Harness.loadFailed');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(nameField?.value).toBe('Unsaved draft name');
});

it('refreshes the parent configuration when Read again is pressed on a check removed elsewhere', async () => {
  const { container, root } = mount();
  let checks = [{ id: 'check_1', name: 'Unit', argv: ['node', '--version'], timeoutMs: 30000 }];
  services.current = {
    mode: 'server',
    harnesses: {
      projectTools: vi.fn(async () => ({
        ...toolConfig([]),
        revision: checks.length ? 2 : 3,
        checks,
      })),
      inspectProjectTool: vi.fn(async () => {
        throw new ApiError(400, 'TARGET_NOT_FOUND', 'missing');
      }),
    },
  };
  await act(async () => root.render(<WorkspaceToolSettings projectId="project" />));
  const checkToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectChecks"] button[aria-expanded]',
  );
  assert(checkToggle);
  await act(async () => checkToggle.click());
  checks = [];
  await clickNamed(container, 'Harness.readLaunchAgain');
  expect(container.querySelector('ul[aria-label="Harness.projectChecks"]')).toBeNull();
});

it('keeps an open setup draft bound to its opening binding and setupRevision across automatic refresh', async () => {
  for (const scenario of [
    { nextBindingId: 'binding_1', startSetupRevision: 0, nextSetupRevision: 1 },
    { nextBindingId: 'binding_2', startSetupRevision: 1, nextSetupRevision: 1 },
  ]) {
    const { container, root } = mount();
    let bindingId = 'binding_1';
    let revision = 1;
    let setupRevision = scenario.startSetupRevision;
    let setupCommand: string | null = 'echo initial';
    const check = { id: 'check_1', name: 'Unit', argv: ['node', '--version'], timeoutMs: 30000 };
    const configure = vi.fn(async () => {});
    services.current = {
      mode: 'server',
      workspaces: {
        binding: async () => ({
          bindingId,
          projectId: 'project',
          path: '/folder',
          isGit: true,
          checksRevision: revision,
          verifyCommands: [check],
          setupCommand,
          setupRevision,
        }),
        configure,
      },
      harnesses: {
        projectTools: async () => ({ ...toolConfig([]), revision, checks: [check] }),
        inspectProjectTool: async () => ({
          command: check,
          configRevision: revision,
          fingerprint: String(revision).repeat(64),
          trustedAt: null,
        }),
      },
    };
    await act(async () =>
      root.render(
        <>
          <WorkFolderSection projectId="project" />
          <WorkspaceToolSettings projectId="project" />
        </>,
      ),
    );
    await fill(container, 'Files.setupHeading', 'echo window-a');
    bindingId = scenario.nextBindingId;
    revision = 2;
    setupRevision = scenario.nextSetupRevision;
    setupCommand = 'echo window-b';
    const checkToggle = container.querySelector<HTMLButtonElement>(
      'ul[aria-label="Harness.projectChecks"] button[aria-expanded]',
    );
    assert(checkToggle);
    await act(async () => checkToggle.click());
    await clickNamed(container, 'Files.saveSetup');
    expect(configure).toHaveBeenCalledWith('project', {
      setupCommand: 'echo window-a',
      setupRevision: scenario.startSetupRevision,
      expectedBindingId: 'binding_1',
    });
    await act(async () => root.unmount());
  }
});

it('binds open LSP and deployment removal confirmations to their opening revision', async () => {
  const { container, root } = mount();
  let revision = 2;
  const deployment = {
    id: 'prod',
    name: 'Prod',
    environment: 'production',
    argv: ['deploy', '--v1'],
    readbackArgv: ['status'],
    envRefs: [],
    timeoutMs: 30000,
  };
  const check = { id: 'check_1', name: 'Unit', argv: ['node', '--version'], timeoutMs: 30000 };
  const inspectDeferred = Promise.withResolvers<{
    command: typeof check;
    configRevision: number;
    fingerprint: string;
    trustedAt: null;
  }>();
  const saveProjectTools = vi.fn(async (_project: string, expectedRevision: number) => {
    if (expectedRevision !== revision) throw new ApiError(409, 'REVISION_CONFLICT', 'stale');
    return { ...toolConfig([]), revision: revision + 1, checks: [check] };
  });
  services.current = {
    mode: 'server',
    harnesses: {
      projectTools: async () => ({
        ...toolConfig([languageServer]),
        deployments: [deployment],
        revision,
        checks: [check],
      }),
      inspectProjectTool: vi.fn(async (_project: string, kind: string) => {
        if (kind === 'check') return inspectDeferred.promise;
        return {
          command: languageServer,
          configRevision: revision,
          fingerprint: 'a'.repeat(64),
          trustedAt: null,
        };
      }),
      saveProjectTools,
    },
  };
  await act(async () => root.render(<WorkspaceToolSettings projectId="project" />));
  const checkToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectChecks"] button[aria-expanded]',
  );
  const lspToggle = container.querySelector<HTMLButtonElement>(
    'ul[aria-label="Harness.projectLsp"] button[aria-expanded]',
  );
  assert(checkToggle && lspToggle);
  await act(async () => checkToggle.click());
  await act(async () => lspToggle.click());
  await clickNamed(container, 'Harness.removeTool');
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert(dialog);
  revision = 3;
  await act(async () =>
    inspectDeferred.resolve({
      command: check,
      configRevision: 3,
      fingerprint: 'b'.repeat(64),
      trustedAt: null,
    }),
  );
  await clickNamed(dialog, 'Harness.removeTool');
  expect(saveProjectTools).toHaveBeenCalledWith('project', 2, expect.any(Object));
});

it('suppresses outdated check commands and fingerprints when automatic refresh fails', async () => {
  const { container, root } = mount();
  let revision = 7;
  let argv = ['node', '--version'];
  let failTools = false;
  const check = () => ({ id: 'check_1', name: 'Unit', argv, timeoutMs: 30000 });
  services.current = {
    mode: 'server',
    workspaces: {
      binding: async () => ({
        bindingId: 'binding_1',
        projectId: 'project',
        path: '/folder',
        isGit: true,
        checksRevision: revision,
        verifyCommands: [check()],
      }),
      configure: async () => {
        revision = 8;
        argv = ['node', '--help'];
      },
    },
    harnesses: {
      projectTools: async () => {
        if (failTools) throw new Error('refresh failed');
        return { ...toolConfig([]), revision, checks: [check()] };
      },
      inspectProjectTool: async () => ({
        command: check(),
        configRevision: revision,
        fingerprint: String(revision).repeat(64),
        trustedAt: null,
      }),
    },
  };
  await act(async () =>
    root.render(
      <>
        <WorkFolderSection projectId="project" />
        <WorkspaceToolSettings projectId="project" />
      </>,
    ),
  );
  const row = container.querySelector<HTMLElement>('ul[aria-label="Harness.projectChecks"] li');
  const control = row?.querySelector<HTMLButtonElement>('button[aria-expanded]');
  assert(row && control);
  await act(async () => control.click());
  expect(row.textContent).toContain('node --version');
  expect(row.textContent).toContain('7'.repeat(64));
  await fill(container, 'Files.checksHeading', 'Unit = node --help');
  failTools = true;
  await clickNamed(container, 'Files.saveChecks');
  expect(row.textContent).not.toContain('node --version');
  expect(row.textContent).not.toContain('7'.repeat(64));
  expect(row.textContent).toContain('Harness.launchUnread');
  failTools = false;
  await clickNamed(container, 'Files.retry');
  expect(row.textContent).toContain('node --help');
  expect(row.textContent).toContain('8'.repeat(64));
});

const previewProject = (): ProjectToolConfigRevision => {
  const home = {
    scenarioId: 'home',
    name: 'Home',
    revision: 4,
    serviceCommandId: 'web',
    route: '/',
    readiness: { kind: 'text' as const, value: 'Welcome', timeoutMs: 5500 },
    fixtureNote: 'Seeded home',
    viewports: [{ label: 'small', width: 350, height: 800 }],
    themes: ['dark' as const],
  };
  return {
    ...toolConfig([languageServer]),
    checks: [{ id: 'check', name: 'Unit', argv: ['pnpm', 'test'], timeoutMs: 5000 }],
    allowedSecretEnvVars: ['TOKEN'],
    previewServices: [
      { id: 'web', command: 'pnpm dev', cwd: 'apps/site', timeoutMs: 45000, shellId: 'bash' },
      { id: 'docs', command: 'pnpm docs' },
    ],
    visualScenarios: [
      home,
      { ...home, scenarioId: 'about', name: 'About', revision: 1, route: '/about' },
      { ...home, scenarioId: 'docs', name: 'Docs', serviceCommandId: 'docs', revision: 9 },
    ],
  };
};

function previewSave(config: ProjectToolConfigRevision) {
  return vi.fn(async (_project: string, _revision: number, next: ProjectToolConfig) => ({
    ...config,
    ...next,
    revision: config.revision + 1,
  }));
}

async function expandPreview(container: Element, group: string, index = 0) {
  const row = container.querySelectorAll(`[data-settings-row="${group}"] li`)[index];
  const toggle = row?.querySelector<HTMLButtonElement>('button[aria-expanded]');
  assert(row && toggle, group);
  await act(async () => toggle.click());
  return row;
}

function previewDialog() {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert(dialog, 'Expected a preview settings dialog');
  return dialog;
}

it('changes the preview command and only advances the scenarios that rely on it', async () => {
  const config = previewProject();
  const saveProjectTools = previewSave(config);
  const { container } = await show(config, { saveProjectTools });
  const row = await expandPreview(container, 'preview-services');
  expect(buttonNamed(row, 'BriefCapture.removeService')?.getAttribute('aria-disabled')).toBe(
    'true',
  );
  await clickNamed(row, 'BriefCapture.editService');
  await fill(previewDialog(), 'BriefCapture.command', 'pnpm dev:site');
  await clickNamed(previewDialog(), 'BriefCapture.saveService');
  expect(saveProjectTools).toHaveBeenCalledExactlyOnceWith('project', 3, {
    checks: config.checks,
    lspServers: config.lspServers,
    allowedSecretEnvVars: config.allowedSecretEnvVars,
    mcpServers: [],
    deployments: [],
    previewServices: [
      { ...config.previewServices?.[0], command: 'pnpm dev:site' },
      config.previewServices?.[1],
    ],
    visualScenarios: config.visualScenarios?.map((scenario) =>
      scenario.serviceCommandId === 'web'
        ? { ...scenario, revision: scenario.revision + 1 }
        : scenario,
    ),
  });
});

it('validates scenario routes, preserves custom variants and refuses a stale draft', async () => {
  const config = previewProject();
  const saveProjectTools = previewSave(config);
  const { container, render } = await show(config, { saveProjectTools });
  const row = await expandPreview(container, 'visual-scenarios');
  await clickNamed(row, 'BriefCapture.editScenario');
  await fill(previewDialog(), 'BriefCapture.route', '//elsewhere');
  await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
  expect(saveProjectTools).not.toHaveBeenCalled();
  expect(previewDialog().querySelector('[role=alert]')?.textContent).toContain(
    'BriefCapture.invalidRoute',
  );
  await fill(previewDialog(), 'BriefCapture.route', '/products');
  await render({ ...config, revision: 5 });
  expect(previewDialog().querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe(
    '/products',
  );
  await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
  expect(saveProjectTools).not.toHaveBeenCalled();
  expect(previewDialog().querySelector('[role=alert]')?.textContent).toContain(
    'BriefCapture.settingsChanged',
  );
});

it('updates a scenario in place without replacing its custom dimensions, fixture, service or sibling', async () => {
  const config = previewProject();
  const saveProjectTools = previewSave(config);
  const { container } = await show(config, { saveProjectTools });
  const row = await expandPreview(container, 'visual-scenarios');
  await clickNamed(row, 'BriefCapture.editScenario');
  await fill(previewDialog(), 'BriefCapture.route', '/shop');
  await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
  expect(saveProjectTools).toHaveBeenCalledExactlyOnceWith(
    'project',
    3,
    expect.objectContaining({
      previewServices: config.previewServices,
      visualScenarios: [
        { ...config.visualScenarios?.[0], route: '/shop', revision: 5 },
        ...(config.visualScenarios ?? []).slice(1),
      ],
    }),
  );
});

it.each([
  ['en', 'Serve static files directly', 'No install', 'isolated browser'],
  ['ko', '정적 파일 직접 제공', '설치 없음', '격리된 브라우저'],
] as const)(
  'describes the approved static preview in %s settings',
  async (locale, method, install, scripts) => {
    services.locale = locale;
    services.current = {
      workspaces: {
        projectAutoCapture: async () => ({
          projectId: 'project',
          state: 'approved',
          revision: 2,
          approvedRecipe: {
            source: 'static',
            command: 'static-preview',
            cwd: '.',
            preparation: null,
          },
        }),
      },
    };
    const { container } = await show(toolConfig([]), {});
    expect(container.textContent).toContain(method);
    expect(container.textContent).toContain(install);
    expect(container.textContent).toContain(scripts);
    expect(container.textContent).not.toContain('static-preview');
  },
);

it.each([
  ['en', 'Install command', 'Automatic capture is on'],
  ['ko', '설치 명령', '자동 캡처 켜짐'],
] as const)(
  'shows approved and saved npm commands and switches a pnpm scenario to npm in %s',
  async (locale, install, approved) => {
    services.locale = locale;
    services.current = {
      workspaces: {
        projectAutoCapture: async () => ({
          projectId: 'project',
          state: 'approved',
          revision: 2,
          approvedRecipe: { command: 'npm run dev', cwd: '.', preparation: 'npm_ci' },
        }),
      },
    };
    const config = previewProject();
    const [home, about] = config.visualScenarios ?? [];
    assert(home && about);
    home.preparation = 'pnpm_frozen';
    about.preparation = 'npm_ci';
    const saveProjectTools = previewSave(config);
    const { container } = await show(config, { saveProjectTools });
    expect(container.textContent).toContain(approved);
    expect(container.querySelector('dl')?.textContent).toContain('npm ci --ignore-scripts');
    const npm = await expandPreview(container, 'visual-scenarios', 1);
    expect(npm.textContent).toContain('npm ci --ignore-scripts');
    const pnpm = await expandPreview(container, 'visual-scenarios');
    expect(pnpm.textContent).toContain('pnpm install --frozen-lockfile --ignore-scripts');
    await clickNamed(pnpm, 'BriefCapture.editScenario');
    const select = previewDialog().querySelector<HTMLElement>(
      `[role="combobox"][aria-label="${install}"]`,
    );
    assert(select);
    expect(select.textContent).toBe('pnpm');
    await act(async () => select.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
      item.textContent?.startsWith('npm'),
    );
    assert(option);
    await act(async () => option.click());
    expect(previewDialog().textContent).toContain('npm ci --ignore-scripts');
    expect(previewDialog().textContent).not.toContain('pnpm install');
    await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
    expect(saveProjectTools.mock.calls[0]?.[2].visualScenarios?.[0]).toEqual({
      ...home,
      revision: home.revision + 1,
      preparation: 'npm_ci',
    });
  },
);

it('identifies saved components in the collapsed scenario list and retains their timing on rename', async () => {
  const config = previewProject();
  const scenario = config.visualScenarios?.[0];
  assert(scenario);
  scenario.component = { selector: '#basket', state: 'focus' };
  const saveProjectTools = previewSave(config);
  const { container } = await show(config, { saveProjectTools });
  const closed = container.querySelector('[data-settings-row="visual-scenarios"] li');
  assert(closed);
  const summary = [...closed.querySelectorAll('span')]
    .filter((span) => !span.closest('[inert]'))
    .map((span) => span.textContent)
    .join(' ');
  expect(summary).toContain('Home');
  expect(summary).toContain('BriefCapture.componentTitle');
  expect(summary).not.toContain('#basket');
  const row = await expandPreview(container, 'visual-scenarios');
  await clickNamed(row, 'BriefCapture.editScenario');
  const timing = [...previewDialog().querySelectorAll('button')].find((button) =>
    button.textContent.startsWith('BriefCapture.timing'),
  );
  assert(timing);
  expect(timing.getAttribute('aria-expanded')).toBe('false');
  expect(timing.getAttribute('aria-label') ?? timing.textContent).toContain(
    'BriefCapture.timingText',
  );
  expect(previewDialog().querySelector<HTMLInputElement>('input[name="selector"]')?.value).toBe(
    '#basket',
  );
  await fill(previewDialog(), 'BriefCapture.name', 'Basket');
  await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
  expect(saveProjectTools.mock.calls[0]?.[2].visualScenarios?.[0]).toEqual({
    ...scenario,
    name: 'Basket',
    revision: scenario.revision + 1,
  });
});

it('removes only a confirmed scenario and keeps services available for reuse', async () => {
  const config = previewProject();
  const saveProjectTools = previewSave(config);
  const { container } = await show(config, { saveProjectTools });
  const row = await expandPreview(container, 'visual-scenarios');
  await clickNamed(row, 'BriefCapture.removeScenario');
  await clickNamed(previewDialog(), 'BriefCapture.cancel');
  expect(saveProjectTools).not.toHaveBeenCalled();
  await clickNamed(row, 'BriefCapture.removeScenario');
  await clickNamed(previewDialog(), 'BriefCapture.removeScenario');
  expect(saveProjectTools).toHaveBeenCalledExactlyOnceWith(
    'project',
    3,
    expect.objectContaining({
      previewServices: config.previewServices,
      visualScenarios: config.visualScenarios?.slice(1),
    }),
  );
});

it('registers and removes a preview service without running the command', async () => {
  const config = toolConfig([]);
  const saveProjectTools = previewSave(config);
  const { container, render } = await show(config, { saveProjectTools });
  expect(buttonNamed(container, 'BriefCapture.addScenario')?.disabled).toBe(true);
  await clickNamed(container, 'BriefCapture.addService');
  await fill(previewDialog(), 'BriefCapture.serviceId', 'web');
  await fill(previewDialog(), 'BriefCapture.command', 'pnpm dev');
  expect(saveProjectTools).not.toHaveBeenCalled();
  await clickNamed(previewDialog(), 'BriefCapture.saveService');
  expect(saveProjectTools).toHaveBeenCalledExactlyOnceWith(
    'project',
    3,
    expect.objectContaining({
      previewServices: [{ id: 'web', command: 'pnpm dev' }],
    }),
  );
  const result = saveProjectTools.mock.results[0];
  assert(result?.type === 'return');
  await render(await result.value);
  const row = await expandPreview(container, 'preview-services');
  await clickNamed(row, 'BriefCapture.removeService');
  await clickNamed(previewDialog(), 'BriefCapture.removeService');
  expect(saveProjectTools).toHaveBeenLastCalledWith(
    'project',
    4,
    expect.objectContaining({ previewServices: [] }),
  );
});

it('creates a scenario for a registered preview and keeps a rejected draft editable', async () => {
  const config = { ...toolConfig([]), previewServices: [{ id: 'web', command: 'pnpm dev' }] };
  const saveProjectTools = previewSave(config);
  const { container } = await show(config, { saveProjectTools });
  await clickNamed(container, 'BriefCapture.addScenario');
  await fill(previewDialog(), 'BriefCapture.name', 'Checkout');
  await fill(previewDialog(), 'BriefCapture.route', '/checkout');
  saveProjectTools.mockRejectedValueOnce(new ApiError(400, 'SCHEMA_INVALID', 'Invalid'));
  await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
  expect(previewDialog().querySelector('[role=alert]')).not.toBeNull();
  expect(previewDialog().querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe(
    '/checkout',
  );
  await fill(previewDialog(), 'BriefCapture.route', '/check');
  await clickNamed(previewDialog(), 'BriefCapture.saveScenario');
  expect(saveProjectTools).toHaveBeenLastCalledWith(
    'project',
    3,
    expect.objectContaining({
      previewServices: config.previewServices,
      visualScenarios: [
        expect.objectContaining({
          name: 'Checkout',
          scenarioId: expect.stringMatching(/^[a-zA-Z]/),
          serviceCommandId: 'web',
          revision: 1,
          route: '/check',
        }),
      ],
    }),
  );
});

it('reads back preview settings after a lost save reply and blocks a duplicate write', async () => {
  const { root, container } = mount();
  let config = previewProject();
  const saveProjectTools = vi.fn(
    async (_project: string, _revision: number, next: ProjectToolConfig) => {
      config = { ...config, ...next, revision: config.revision + 1 };
      throw new TypeError('Lost reply');
    },
  );
  services.current = {
    mode: 'server',
    harnesses: { projectTools: async () => config, saveProjectTools },
  };
  await act(async () => root.render(<WorkspaceToolSettings projectId="project" />));
  const row = await expandPreview(container, 'preview-services');
  await clickNamed(row, 'BriefCapture.editService');
  await fill(previewDialog(), 'BriefCapture.command', 'pnpm dev:new');
  await clickNamed(previewDialog(), 'BriefCapture.saveService');
  expect(row.textContent).toContain('pnpm dev:new');
  expect(buttonNamed(previewDialog(), 'BriefCapture.saveService')?.disabled).toBe(true);
  await clickNamed(previewDialog(), 'BriefCapture.saveService');
  expect(saveProjectTools).toHaveBeenCalledOnce();
});

it('shows the approved recipe and cancellation notice, then reviews the next offer before enabling again', async () => {
  const recipe = {
    command: 'pnpm dev',
    cwd: 'web',
    installCommand: 'pnpm install --frozen-lockfile',
    preparation: 'pnpm_frozen',
  };
  const currentOffer = {
    sessionId: 'session',
    runId: 'run_2',
    candidateId: 'option',
    scenarioName: 'Checkout',
    route: '/checkout',
    viewports: ['Desktop'],
    scopeHash: 'd'.repeat(64),
    mayRetryScreens: true,
    guidedScreens: true,
    recipe: { ...recipe, command: 'pnpm preview' },
  };
  const approved = { projectId: 'project', state: 'approved', revision: 2, approvedRecipe: recipe };
  const off = { projectId: 'project', state: 'off', revision: 3, currentOffer };
  let status: unknown = approved;
  const decideProjectAutoCapture = vi.fn(async (_id: string, body: { action: string }) => {
    status =
      body.action === 'off'
        ? off
        : { ...approved, revision: 4, approvedRecipe: currentOffer.recipe };
    return status;
  });
  services.current = {
    workspaces: { projectAutoCapture: async () => status, decideProjectAutoCapture },
  };
  const { container } = await show(toolConfig([]), {});
  expect(container.textContent).toContain('pnpm dev');
  expect(container.textContent).toContain('pending captures');
  await clickNamed(container, 'Turn off automatic capture');
  expect(decideProjectAutoCapture).toHaveBeenCalledWith('project', {
    operationId: expect.any(String),
    expectedRevision: 2,
    action: 'off',
  });
  expect(container.textContent).toContain('pnpm preview');
  expect(container.textContent).toContain('web');
  expect(container.textContent).toContain('pnpm install --frozen-lockfile');
  const choice = container.querySelector<HTMLElement>(
    '[role="checkbox"][aria-label="Guided screen search"]',
  );
  assert(choice);
  expect(choice.getAttribute('aria-checked')).toBe('true');
  await act(async () => choice.click());
  await clickNamed(container, 'Allow and compare · auto next time');
  expect(decideProjectAutoCapture).toHaveBeenCalledWith('project', {
    action: 'approve',
    guidedScreens: false,
    operationId: expect.any(String),
    sessionId: 'session',
    runId: 'run_2',
    candidateId: 'option',
    expectedRevision: 3,
    expectedHash: currentOffer.scopeHash,
  });
  expect(buttonNamed(container, 'Turn off automatic capture')).toBeDefined();
});

it('shows dependency changes and both installation policies before project reapproval', async () => {
  const previousRecipe = {
    source: 'suggested',
    command: 'python server.py',
    cwd: 'src',
    preparation: null,
    installCwd: 'env',
    installCommand: 'pip install -r requirements.txt',
    dependencyFiles: ['env/requirements.txt'],
  };
  const currentOffer = {
    sessionId: 'session',
    candidateId: 'option',
    scenarioName: 'Store',
    route: '/store',
    viewports: ['Desktop'],
    scopeHash: 'b'.repeat(64),
    recipe: {
      ...previousRecipe,
      installCwd: 'app',
      installCommand: 'npm ci --ignore-scripts --offline',
      installMayRunCode: false,
      installMayUseNetwork: false,
      dependencyFiles: ['app/package.json', 'app/package-lock.json'],
    },
    previousRecipe,
    changedReasons: ['dependencies_changed', 'install_changed'],
  };
  const decideProjectAutoCapture = vi.fn();
  services.current = {
    workspaces: {
      projectAutoCapture: async () => ({
        projectId: 'project',
        state: 'approved',
        revision: 2,
        approvedRecipe: previousRecipe,
        currentOffer,
      }),
      decideProjectAutoCapture,
    },
  };
  const { container } = await show(toolConfig([]), {});
  expect(container.textContent).toMatch(/dependency files.*install method/);
  expect(container.textContent).toContain('Previously approved');
  const installation = (command: string) =>
    [...container.querySelectorAll('dl')].filter((item) => item.textContent.includes(command));
  const current = installation(currentOffer.recipe.installCommand);
  const previous = installation(previousRecipe.installCommand);
  expect(current).toHaveLength(1);
  expect(previous).toHaveLength(1);
  expect(current[0]?.textContent).toMatch(/won’t run package code.*won’t use the network/i);
  expect(current[0]?.textContent).toContain('app/package-lock.json');
  expect(previous[0]?.textContent).toMatch(/may run package code.*may use the network/i);
  expect(previous[0]?.textContent).toContain('env/requirements.txt');
  expect(buttonNamed(container, 'Turn off automatic capture')).toBeDefined();
  expect(buttonNamed(container, 'Allow and compare · auto next time')).toBeDefined();
  expect(decideProjectAutoCapture).not.toHaveBeenCalled();
});

it('changes guided search without disabling approved capture and reads back the project revision', async () => {
  const scopeHash = 'a'.repeat(64);
  let status = {
    state: 'approved',
    projectId: 'project',
    scopeHash,
    revision: 2,
    guidedScreens: false,
  };
  const decideProjectAutoCapture = vi.fn(async (_id: string, body: { guidedScreens: boolean }) => {
    status = { ...status, revision: status.revision + 1, guidedScreens: body.guidedScreens };
    return status;
  });
  services.current = {
    workspaces: { projectAutoCapture: async () => status, decideProjectAutoCapture },
  };
  const { container } = await show(toolConfig([]), {});
  expect(container.textContent).toContain('6 extra calls');
  expect(container.textContent).toContain('external agents');
  for (const [expectedRevision, guidedScreens] of [
    [2, true],
    [3, false],
  ] as const) {
    const toggle = container.querySelector<HTMLElement>('[role="switch"]');
    assert(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe(String(!guidedScreens));
    await act(async () => toggle.click());
    expect(decideProjectAutoCapture).toHaveBeenLastCalledWith('project', {
      action: 'guidance',
      expectedHash: scopeHash,
      expectedRevision,
      guidedScreens,
      operationId: expect.stringMatching(/^capture_/),
    });
    expect(toggle.getAttribute('aria-checked')).toBe(String(guidedScreens));
    expect(container.textContent).toContain('Automatic capture is on');
  }
  expect(decideProjectAutoCapture).toHaveBeenCalledTimes(2);
});

it.each(['command_changed', 'project_folder_changed'])(
  'only allows revoking guided search for a still-bound preview while reviewing %s',
  async (reason) => {
    const approvedRecipe = { command: 'pnpm dev', cwd: '.', preparation: null };
    let status = {
      state: 'approved',
      projectId: 'project',
      revision: 2,
      scopeHash: 'a'.repeat(64),
      guidedScreens: true,
      approvedRecipe,
      currentOffer: {
        sessionId: 'session',
        candidateId: 'option',
        scenarioName: 'Checkout',
        route: '/checkout',
        viewports: ['Desktop'],
        scopeHash: 'b'.repeat(64),
        recipe: { ...approvedRecipe, command: 'pnpm preview' },
        changedReasons: [reason],
      },
    };
    const decideProjectAutoCapture = vi.fn(async () => {
      status = { ...status, revision: 3, guidedScreens: false };
      return status;
    });
    services.current = {
      workspaces: { projectAutoCapture: async () => status, decideProjectAutoCapture },
    };
    const { container } = await show(toolConfig([]), {});
    const disable = 'Turn off guided search for the approved preview';
    expect(container.textContent).not.toContain('6 extra calls');
    if (reason === 'project_folder_changed') {
      expect(buttonNamed(container, disable)).toBeUndefined();
      expect(buttonNamed(container, 'Turn off automatic capture')).toBeDefined();
      return;
    }
    await clickNamed(container, disable);
    expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith('project', {
      action: 'guidance',
      expectedHash: status.scopeHash,
      expectedRevision: 2,
      guidedScreens: false,
      operationId: expect.stringMatching(/^capture_/),
    });
    expect(buttonNamed(container, disable)).toBeUndefined();
    expect(buttonNamed(container, 'Allow and compare · auto next time')).toBeDefined();
  },
);
