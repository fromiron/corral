// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { ApiError, type PaddockSetup, type VerifyCommand } from '@corral/client';
import type { ProjectCheckCandidates } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { frozenRecipe } from '../../../server/src/files/check-preparation.ts';
import { PaddockSetupStatus } from '../workbench/PaddockSetupStatus.tsx';
import { WORKSPACE_CHANGED, WorkFolderSection } from './FilesViews.tsx';

// features/paddock-setup.md 적기 · 화면: the setup command under the checks, and the setup's
// state with its one action and its kept output.

const fixture = vi.hoisted(() => ({
  checksRevision: 7,
  bindingId: 'binding_1',
  setup: null as PaddockSetup | null,
  checks: [] as VerifyCommand[],
  candidates: vi.fn<() => Promise<ProjectCheckCandidates>>(async () => Promise.reject(new Error())),
  configure: vi.fn(async (..._args: unknown[]) => ({})),
  stopSetup: vi.fn(async (..._args: unknown[]) => ({})),
  startSetup: vi.fn(async (..._args: unknown[]) => ({})),
}));
const target = {
  hostId: 'local',
  projectId: 'project',
  bindingId: 'binding_1',
  sessionId: 'session_1',
  copyGeneration: 2,
};
vi.mock('../services.tsx', () => {
  const workspaces = {
    binding: async () => ({
      bindingId: fixture.bindingId,
      checksRevision: fixture.checksRevision,
      projectId: 'project',
      path: '/folder',
      missing: false,
      isGit: true,
      status: { branch: 'main', head: 'abc', changed: 0 },
      verifyCommands: fixture.checks,
      setupCommand: 'pnpm install',
      setupRevision: 4,
    }),
    configure: fixture.configure,
    checkCandidates: fixture.candidates,
    worktree: async () => ({
      sessionId: 'session_1',
      bindingId: 'binding_1',
      copyGeneration: 2,
      baseCommit: 'abc1234abc1234',
      createdAt: '2026-11-26T00:00:00.000Z',
      removedAt: null,
      reviewed: false,
      missing: false,
      setup: fixture.setup,
    }),
    setup: async () => ({
      ...fixture.setup,
      target,
      output: { text: 'lockfile is stale', truncated: false },
    }),
    stopSetup: fixture.stopSetup,
    startSetup: fixture.startSetup,
  };
  return { useServices: () => ({ workspaces, mode: 'server' }) };
});
vi.mock('../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: () => {},
  useSettingsTask: () => (work: () => Promise<unknown>) => work(),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock('../workbench/CopyRemovalDialog.tsx', () => ({ CopyRemovalDialog: () => null }));
vi.mock('../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/' }) }),
}));

let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fixture.checksRevision = 7;
  fixture.bindingId = 'binding_1';
  fixture.checks = [];
});

async function render(node: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        {node}
      </IntlProvider>,
    ),
  );
  unmount = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return container;
}
const button = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll('button')].find((item) => item.textContent === name);

async function edit(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function checksEditor() {
  const container = await render(<WorkFolderSection projectId="project" />);
  const field = container.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${messages.Files.checksHeading}"]`,
  );
  const save = button(container, messages.Files.saveChecks);
  assert(field && save);
  const alert = () => container.querySelector('[role="alert"]');
  return { field, save, alert };
}

it('reports the first five bad check lines, updates as they are fixed and keeps quoted arguments', async () => {
  const { field, save, alert } = await checksEditor();
  const valid = `Notes = node -e "console.log('a b')"\n\nLint = runner 'a b' it's --color=off`;
  await edit(
    field,
    [valid, 'Bad', '= node', 'Empty =', `${'x'.repeat(81)} = a`, 'Q = "a', 'A = a ""'].join('\n'),
  );
  expect(alert()).toBeNull();
  await act(async () => save.click());
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(alert()?.textContent).toContain('Not saved. Fix 6 lines.');
  expect(Array.from(alert()?.querySelectorAll('li') ?? [], (item) => item.textContent)).toEqual([
    'Line 4: write it as name = command',
    'Line 5: the name is missing',
    'Line 6: the command is missing',
    'Line 7: the name can have up to 80 characters',
    'Line 8: a quote is not closed',
  ]);
  expect(alert()?.textContent).toContain('1 more line to fix.');
  await edit(field, `A = a ""\nB = ${'b '.repeat(31)}\nC = ${'c'.repeat(501)}\nD = d\0`);
  expect(alert()?.textContent).toContain('Line 1: an argument can’t be empty');
  expect(alert()?.textContent).toContain(
    'Line 2: the command and arguments can have up to 30 parts',
  );
  expect(alert()?.textContent).toContain(
    'Line 3: each command or argument can have up to 500 characters',
  );
  expect(alert()?.textContent).toContain('Line 4: contains a character that can’t be used (NUL)');
  expect(fixture.configure).not.toHaveBeenCalled();
  await edit(field, valid);
  expect(alert()).toBeNull();
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [
      expect.objectContaining({ id: 'check_1', argv: ['node', '-e', "console.log('a b')"] }),
      expect.objectContaining({ id: 'check_2', argv: ['runner', 'a b', "it's", '--color=off'] }),
    ],
  });
});

it('keeps saved arguments, identities and timeouts when a different check is inserted', async () => {
  const original = {
    id: 'check_1',
    name: 'Notes',
    argv: ['node', '-e', 'console.log("a b")', `"it's ready"`, 'C:\\path with spaces\\'],
    timeoutMs: 45000,
  };
  fixture.checks = [original];
  const { field, save, alert } = await checksEditor();
  await edit(field, `Lint = lint\n${field.value}`);
  await act(async () => save.click());
  expect(alert()).toBeNull();
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [
      expect.objectContaining({ name: 'Lint', id: expect.not.stringMatching(/^check_1$/) }),
      original,
    ],
  });
});

it('counts nonblank checks for the list limit and selects the first excess line', async () => {
  const { field, save, alert } = await checksEditor();
  const checks = 'Unit = node\n'.repeat(10);
  await edit(field, `${checks}  \nExtra = lint`);
  await act(async () => save.click());
  expect(alert()?.textContent).toContain('You can save up to 10 checks. Remove 1 check.');
  expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('Extra = lint');
  await edit(field, `${checks}  \nExtra = lint\nBad`);
  expect(alert()?.textContent).toContain('Not saved. Fix 1 line.');
  expect(alert()?.textContent).toContain('You can save up to 10 checks. Remove 2 checks.');
  expect(alert()?.textContent).toContain('Line 13: write it as name = command');
  expect(fixture.configure).not.toHaveBeenCalled();
  await edit(field, '   \n\t');
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedBindingId: 'binding_1',
    expectedChecksRevision: 7,
    verifyCommands: [],
  });
});

it('saves the setup command with the revision it was read at', async () => {
  const container = await render(<WorkFolderSection projectId="project" />);
  const field = container.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${messages.Files.setupHeading}"]`,
  );
  expect(field?.value).toBe('pnpm install');
  expect(field?.placeholder).toContain('$CORRAL_SOURCE_DIR');
  expect(button(container, messages.Files.saveSetup)?.disabled).toBe(true);
  assert(field);
  await edit(field, 'pnpm install --frozen-lockfile');
  await act(async () => button(container, messages.Files.saveSetup)?.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    setupCommand: 'pnpm install --frozen-lockfile',
    setupRevision: 4,
    expectedBindingId: 'binding_1',
  });
});

it('shows a running setup with Stop, and nothing once it succeeded', async () => {
  fixture.setup = {
    operationId: 'setup_1',
    state: 'running',
    reason: null,
    exitCode: null,
    startedAt: '2026-11-26T00:00:00.000Z',
    endedAt: null,
  };
  const status = () => (
    <PaddockSetupStatus sessionId="session_1" setup={fixture.setup} onChanged={() => {}} />
  );
  let container = await render(status());
  expect(container.querySelector('[role="status"]')?.textContent).toBe(messages.Files.setupRunning);
  await act(async () => button(container, messages.Files.setupStop)?.click());
  expect(fixture.stopSetup).toHaveBeenCalledWith('session_1', 'setup_1', target);
  await unmount?.();

  fixture.setup = { ...fixture.setup, state: 'succeeded', exitCode: 0, endedAt: 'x' };
  container = await render(status());
  expect(container.textContent).not.toContain(messages.Files.setupRunning);
  expect(container.textContent).not.toContain(messages.Files.setupFailed);
});

it('shows a failed setup with its kept output and runs it again on request', async () => {
  fixture.setup = {
    operationId: 'setup_1',
    state: 'failed',
    reason: 'command_failed',
    exitCode: 1,
    startedAt: '2026-11-26T00:00:00.000Z',
    endedAt: '2026-11-26T00:01:00.000Z',
  };
  const container = await render(
    <PaddockSetupStatus sessionId="session_1" setup={fixture.setup} onChanged={() => {}} />,
  );
  expect(container.querySelector('[role="status"]')?.textContent).toBe(messages.Files.setupFailed);
  const details = container.querySelector('details');
  await act(async () => {
    if (details) details.open = true;
    details?.dispatchEvent(new Event('toggle'));
  });
  await vi.waitFor(() =>
    expect(container.querySelector('pre')?.textContent).toBe('lockfile is stale'),
  );
  await act(async () => button(container, messages.Files.setupAgain)?.click());
  expect(fixture.startSetup).toHaveBeenCalledWith('session_1', {
    operationId: expect.stringMatching(/^setup_[0-9a-f]{32}$/),
    target,
  });
});

it('appends the locked install example to a draft without saving or copying the source environment', async () => {
  const container = await render(<WorkFolderSection projectId="project" />);
  const preset = button(container, 'Add uv sync');
  expect(preset).toBeDefined();
  await act(async () => preset!.click());
  const field = container.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${messages.Files.setupHeading}"]`,
  );
  expect(field?.value).toBe('pnpm install\nuv sync --frozen');
  expect(field?.placeholder).not.toContain('.env');
  expect(fixture.configure).not.toHaveBeenCalled();
});

it('keeps opt-in with the same command after a rename and reorder and never gives it to a replacement', async () => {
  const prepared = {
    id: 'check_1',
    name: 'Notes',
    argv: ['pnpm', 'test'],
    timeoutMs: 42000,
    preparation: 'pnpm_frozen' as const,
  };
  fixture.checks = [prepared];
  const { field, save } = await checksEditor();
  await edit(field, 'Notes = node other.cjs\nUnit = pnpm test');
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [
      { id: 'check_2', name: 'Notes', argv: ['node', 'other.cjs'], timeoutMs: 600000 },
      { ...prepared, name: 'Unit' },
    ],
  });
});

const toggle = async (name: string) => {
  const control = () =>
    [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find(
      (item) =>
        document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent === name,
    );
  assert(control());
  await act(async () => control()?.click());
  return control()?.getAttribute('aria-checked');
};

it('turns dependency installation on and off for one check, and omits it when off', async () => {
  const unit = { id: 'check_1', name: 'Unit', argv: ['pnpm', 'test'], timeoutMs: 42000 };
  const types = { id: 'check_2', name: 'Types', argv: ['tsc'], timeoutMs: 9000 };
  fixture.checks = [unit, { ...types, preparation: 'pnpm_frozen' }];
  const { field, save } = await checksEditor();
  expect(field.closest('[data-settings-row]')?.getAttribute('data-settings-row')).toBe('checks');
  const about = document.querySelector('fieldset[aria-describedby]');
  const hint = document.getElementById(about?.getAttribute('aria-describedby') ?? '')?.textContent;
  const command = ['pnpm', ...frozenRecipe.args].join(' ');
  for (const fact of [command, 'network', 'linux-bwrap']) expect(hint).toContain(fact);
  expect(save.disabled).toBe(true);
  expect(await toggle('Unit')).toBe('true');
  expect(await toggle('Types')).toBe('false');
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [{ ...unit, preparation: 'pnpm_frozen' }, types],
  });
});

it('carries an unsaved opt-in through a rename and a reorder, never to another command', async () => {
  const unit = { id: 'check_1', name: 'Unit', argv: ['pnpm', 'test'], timeoutMs: 42000 };
  fixture.checks = [unit];
  const { field, save } = await checksEditor();
  await toggle('Unit');
  await edit(field, 'Unit = pnpm lint\nTests = pnpm test');
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenLastCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [
      { id: 'check_2', name: 'Unit', argv: ['pnpm', 'lint'], timeoutMs: 600000 },
      { ...unit, name: 'Tests', preparation: 'pnpm_frozen' },
    ],
  });
});

it('freezes the check IDs, preparation and revision through an external binding refresh', async () => {
  const original = {
    id: 'old_id',
    name: 'Unit',
    argv: ['pnpm', 'test'],
    timeoutMs: 49000,
    preparation: 'pnpm_frozen' as const,
  };
  fixture.checks = [original];
  const { field, save } = await checksEditor();
  await edit(field, `${field.value}\nLint = pnpm lint`);
  fixture.checks = [];
  fixture.checksRevision++;
  fixture.bindingId = 'binding_2';
  await act(async () => {
    window.dispatchEvent(new Event(WORKSPACE_CHANGED));
  });
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [original, expect.objectContaining({ name: 'Lint', argv: ['pnpm', 'lint'] })],
  });
});

const unit = { id: 'check_1', name: 'Unit', argv: ['pnpm', 'test'], timeoutMs: 42000 };
const types = { id: 'check_2', name: 'Types', argv: ['pnpm', 'typecheck'], timeoutMs: 9000 };
const found = (more: Partial<ProjectCheckCandidates> = {}): ProjectCheckCandidates => ({
  bindingId: 'binding_1',
  checksRevision: 7,
  packageManager: 'pnpm',
  candidates: [
    { name: 'test', argv: ['pnpm', 'run', 'test'] },
    { name: 'a=b', argv: ['pnpm', 'run', 'a=b'] },
    { name: 'lint', argv: ['pnpm', 'run', 'lint'] },
  ],
  ...more,
});
const suggestions = () =>
  [...document.querySelectorAll('button')].filter((item) => item.textContent?.startsWith('Add '));

it('adds a suggested command to the draft only, after what was already written', async () => {
  fixture.candidates.mockResolvedValueOnce(found());
  const { field, save } = await checksEditor();
  const names = () => suggestions().map((item) => item.textContent);
  expect(names().slice(0, 2)).toEqual(['Add pnpm run test', 'Add pnpm run lint']);
  await edit(field, 'Unfinished');
  await act(async () => suggestions()[0]?.click());
  expect(field.value).toBe('Unfinished\ntest = pnpm run test');
  expect(document.activeElement).toBe(field);
  expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('test = pnpm run test');
  expect(names()).not.toContain('Add pnpm run test');
  expect(names()).toContain('Add pnpm run lint');
  expect(fixture.configure).not.toHaveBeenCalled();
  await edit(field, 'test = pnpm run test');
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenCalledWith('project', {
    expectedChecksRevision: 7,
    expectedBindingId: 'binding_1',
    verifyCommands: [
      { id: 'check_1', name: 'test', argv: ['pnpm', 'run', 'test'], timeoutMs: 600000 },
    ],
  });
});

it('adds a command back without the installation it was given before it was removed', async () => {
  fixture.candidates.mockResolvedValueOnce(found());
  const { field } = await checksEditor();
  await act(async () => suggestions()[0]?.click());
  expect(await toggle('test')).toBe('true');
  await edit(field, '');
  await act(async () => suggestions()[0]?.click());
  expect(field.value).toBe('test = pnpm run test');
  expect(
    [...document.querySelectorAll('[role="switch"]')].map((item) =>
      item.getAttribute('aria-checked'),
    ),
  ).toEqual(['false']);
});

it.each([
  ['the manifest is unavailable', found({ candidates: [], reason: 'manifest_unavailable' })],
  ['the manager is ambiguous', found({ candidates: [], reason: 'manager_ambiguous' })],
  ['another folder answered', found({ bindingId: 'binding_2' })],
  ['an old revision answered', found({ checksRevision: 6 })],
  ['the read failed', null],
])('suggests nothing and reports nothing when %s', async (_why, answer) => {
  if (answer) fixture.candidates.mockResolvedValueOnce(answer);
  const { alert } = await checksEditor();
  expect(suggestions().filter((item) => item.textContent?.includes('pnpm run'))).toEqual([]);
  expect(alert()).toBeNull();
});

it('keeps the draft through a revision conflict and saves it only after a choice', async () => {
  fixture.checks = [unit];
  const { field, save, alert } = await checksEditor();
  const draft = `${field.value}\nLint = pnpm lint`;
  await edit(field, draft);
  fixture.configure.mockImplementationOnce(async () => {
    fixture.checks = [types];
    fixture.checksRevision = 8;
    throw new ApiError(409, 'REVISION_CONFLICT', 'changed');
  });
  await act(async () => save.click());
  expect(field.value).toBe(draft);
  expect(alert()?.textContent).toContain(messages.Files.checkConflict.heading);
  expect(alert()?.querySelector('pre')?.textContent).toBe('Types = pnpm typecheck');
  expect(save.disabled).toBe(true);
  await act(async () => button(document.body, messages.Files.checkConflict.keep)?.click());
  expect(alert()).toBeNull();
  expect(field.value).toBe(draft);
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenLastCalledWith('project', {
    expectedChecksRevision: 8,
    expectedBindingId: 'binding_1',
    verifyCommands: [
      expect.objectContaining({ name: unit.name, argv: unit.argv }),
      expect.objectContaining({ name: 'Lint' }),
    ],
  });
});

it('keeps the draft’s installation opt-out when resolving a concurrent edit to the same checks', async () => {
  const installing = { ...unit, preparation: 'pnpm_frozen' as const };
  fixture.checks = [installing];
  const { save } = await checksEditor();
  expect(await toggle('Unit')).toBe('false');
  fixture.configure.mockImplementationOnce(async () => {
    fixture.checks = [installing, types];
    fixture.checksRevision++;
    throw new ApiError(409, 'REVISION_CONFLICT', 'changed');
  });
  await act(async () => save.click());
  await act(async () => button(document.body, messages.Files.checkConflict.keep)?.click());
  expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
  await act(async () => save.click());
  expect(fixture.configure).toHaveBeenLastCalledWith('project', {
    expectedBindingId: 'binding_1',
    expectedChecksRevision: 8,
    verifyCommands: [unit],
  });
});

it('can drop the draft for the checks saved meanwhile', async () => {
  fixture.checks = [unit];
  const { field, save, alert } = await checksEditor();
  await edit(field, 'Mine = node mine.cjs');
  fixture.configure.mockImplementationOnce(async () => {
    fixture.checks = [types];
    throw new ApiError(409, 'REVISION_CONFLICT', 'changed');
  });
  await act(async () => save.click());
  await act(async () => button(document.body, messages.Files.checkConflict.discard)?.click());
  expect(alert()).toBeNull();
  expect(field.value).toBe('Types = pnpm typecheck');
  expect(save.disabled).toBe(true);
});
