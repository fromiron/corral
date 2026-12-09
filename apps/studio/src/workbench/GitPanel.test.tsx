// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { GitDiff, GitStatus } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { GitPanel } from './GitPanel.tsx';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

Element.prototype.getAnimations ??= () => [];

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../router.tsx', () => ({ reviewRoute: {} }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => {} }));
const documents = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./documents/store.ts', () => ({
  documentStore: () => ({ getState: () => ({ documents: documents.value }) }),
}));
vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});
const target = {
  kind: 'session' as const,
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 1,
};
const path = 'src/한글 file.ts';
function status(): GitStatus {
  return {
    target,
    head: {
      oid: 'a'.repeat(40),
      branch: 'feature',
      detached: false,
      unborn: false,
      shallow: true,
      upstream: { name: 'origin/feature', ahead: 1, behind: 2 },
    },
    indexHash: 'b'.repeat(64),
    filtersDisabled: true,
    truncated: false,
    entries: [
      { kind: 'ordinary', path, indexStatus: 'M', worktreeStatus: 'M', submodule: false },
      {
        kind: 'untracked',
        path: 'new\nfile.ts',
        indexStatus: '?',
        worktreeStatus: '?',
        submodule: false,
      },
      {
        kind: 'unmerged',
        path: 'conflict.ts',
        indexStatus: 'U',
        worktreeStatus: 'U',
        submodule: false,
      },
    ],
  };
}
function diff(input: {
  target: GitStatus['target'];
  side: 'staged' | 'unstaged' | 'untracked';
  path: string;
  head: string | null;
  indexHash: string;
}): Extract<GitDiff, { kind: 'diff' }> {
  return {
    ...input,
    kind: 'diff',
    filtersDisabled: true,
    before: input.side === 'untracked' ? { kind: 'absent' } : { kind: 'text', text: 'before' },
    after: { kind: 'text', text: `${input.side} contents` },
  };
}
async function mount(workspaces: object, sessionId = 'session', mergeBranch?: string) {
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
  vi.stubGlobal(
    'Worker',
    class {
      postMessage() {}
      terminate() {}
    },
  );
  fixture.services = {
    mode: 'server',
    workspaceId: 'host',
    // A session has a working copy unless the test says otherwise.
    workspaces: { worktree: vi.fn(async () => ({ missing: false })), ...workspaces },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (id: string) =>
    root.render(
      <GitPanel sessionId={id} projectId="project" {...(mergeBranch ? { mergeBranch } : {})} />,
    );
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => render(sessionId));
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(
      (element) => element.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
  };
  const choose = async (side: string) => {
    const button = container.querySelector<HTMLButtonElement>(`button[data-git-side="${side}"]`);
    expect(button).not.toBeNull();
    await act(async () => button?.click());
  };
  return { container, root, render, click, choose };
}

it('staged and unstaged rows for one exact path select different read-only sides', async () => {
  const gitStatus = vi.fn(async () => status());
  const gitDiff = vi.fn(async (_scope, input) => diff(input));
  const f = await mount({ gitStatus, gitDiff });
  expect(f.container.textContent).toContain('Git.shallow');
  expect(f.container.textContent).toContain('origin/feature');
  expect(f.container.textContent).toContain('Git.conflicts');
  expect(f.container.textContent).toContain('Git.rawContent');
  expect(gitDiff).not.toHaveBeenCalled();
  await f.choose('staged');
  await f.click('Files.raw');
  expect(f.container.textContent).toContain('staged contents');
  expect(f.container.textContent).toContain('Git.comparison.staged');
  expect(f.container.textContent).not.toContain('Files.markFileReviewed');
  await f.choose('unstaged');
  await f.click('Files.raw');
  expect(f.container.textContent).toContain('unstaged contents');
  expect(gitDiff.mock.calls.map((call) => call[1])).toEqual([
    { target, side: 'staged', path, head: 'a'.repeat(40), indexHash: 'b'.repeat(64) },
    { target, side: 'unstaged', path, head: 'a'.repeat(40), indexHash: 'b'.repeat(64) },
  ]);
  await f.choose('untracked');
  await f.click('Files.raw');
  expect(gitDiff.mock.calls.at(-1)?.[1].path).toBe('new\nfile.ts');
  expect(f.container.textContent).toContain('untracked contents');
});

it('an index conflict requests explicit refresh without silently changing the captured target', async () => {
  const gitStatus = vi.fn(async () => status());
  const gitDiff = vi.fn(async () => {
    throw new ApiError(409, 'REVISION_CONFLICT', 'index changed');
  });
  const f = await mount({ gitStatus, gitDiff });
  await f.choose('staged');
  expect(f.container.textContent).toContain('Git.stateChanged');
  expect(gitStatus).toHaveBeenCalledTimes(1);
  expect(gitDiff).toHaveBeenCalledTimes(1);
});

it('without a copy the Git view starts on the original, and worktree can still be chosen without creating a copy', async () => {
  const project: GitStatus = {
    ...status(),
    target: { kind: 'project', hostId: 'host', projectId: 'project', bindingId: 'binding' },
    head: {
      oid: null,
      branch: 'main',
      detached: false,
      unborn: true,
      shallow: false,
      upstream: null,
    },
    entries: [],
  };
  const gitStatus = vi.fn(async (scope) => {
    if (scope.kind === 'session') throw new ApiError(404, 'TARGET_NOT_FOUND', 'No working copy');
    return project;
  });
  const createWorktree = vi.fn();
  const worktree = vi.fn(async () => null);
  const f = await mount({ gitStatus, createWorktree, worktree });
  // The original's state first, not worktree over an empty view (workbench.md).
  expect(gitStatus.mock.calls.map((call) => call[0])).toEqual([{ kind: 'project', id: 'project' }]);
  expect(f.container.querySelector('[role=combobox]')?.textContent).toContain('Git.projectSource');
  expect(f.container.textContent).toContain('Git.unborn');
  expect(f.container.textContent).toContain('Git.noUpstream');
  // worktree is still there to choose: without a copy nothing of it is read, and the copy setup
  // above the view says so; this view says nothing of its own.
  await act(async () => f.container.querySelector<HTMLButtonElement>('[role=combobox]')?.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (item) => item.textContent === 'Git.sessionSource',
  );
  expect(option).toBeDefined();
  await act(async () => option?.focus());
  await act(async () =>
    option?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(f.container.querySelector('[role=combobox]')?.textContent).toContain('Git.sessionSource');
  expect(gitStatus).toHaveBeenCalledTimes(1);
  expect(f.container.querySelector('[role="status"]')).toBeNull();
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  expect(f.container.textContent).not.toContain('Git.unborn');
  expect(createWorktree).not.toHaveBeenCalled();
});

it('a late diff cannot cross a session target change', async () => {
  let release!: (value: GitDiff) => void;
  const pending = new Promise<GitDiff>((resolve) => {
    release = resolve;
  });
  const nextTarget = { ...target, sessionId: 'second', copyGeneration: 2 };
  const gitStatus = vi.fn(async (scope) => ({
    ...status(),
    target: scope.id === 'second' ? nextTarget : target,
  }));
  const gitDiff = vi.fn((_scope, input) =>
    input.target.sessionId === 'session' ? pending : Promise.resolve(diff(input)),
  );
  const f = await mount({ gitStatus, gitDiff });
  await f.choose('staged');
  await act(async () => f.render('second'));
  await f.choose('unstaged');
  await f.click('Files.raw');
  await act(async () =>
    release({
      ...diff(gitDiff.mock.calls[0]?.[1]),
      after: { kind: 'text', text: 'OLD SESSION CONTENT' },
    }),
  );
  expect(f.container.textContent).toContain('unstaged contents');
  expect(f.container.textContent).not.toContain('OLD SESSION CONTENT');
  expect(gitDiff.mock.calls[1]?.[1].target).toEqual(nextTarget);
});

const control = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (element) => element.getAttribute('aria-label') === label || element.textContent === label,
  );

it('workspace changes refresh an existing copy and trust without losing the draft or pending command', async () => {
  sessionStorage.clear();
  let hasCopy = false;
  let trusted = false;
  const gitStatus = vi.fn(async (_scope: unknown) => status());
  const binding = vi.fn(async () => ({ trusted }));
  const gitChange = vi.fn(async () => {
    throw new Error('response lost');
  });
  const f = await mount({
    gitStatus,
    binding,
    gitChange,
    worktree: vi.fn(async () => (hasCopy ? { missing: false } : null)),
  });
  // No copy: the original's Git is read first; nothing of the session's is read or offered.
  expect(gitStatus.mock.calls.map((call) => call[0])).toEqual([{ kind: 'project', id: 'project' }]);
  expect(control(f.container, 'Git.stage')).toEqual([]);
  hasCopy = true;
  trusted = true;
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  expect(gitStatus).toHaveBeenCalledWith({ kind: 'session', id: 'session' });
  expect(control(f.container, 'Git.stage').length).toBeGreaterThan(0);
  const message = f.container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Git.commitMessage"]',
  );
  expect(message).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      message,
      'Keep this commit draft',
    );
    message?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => control(f.container, 'Git.commit')[0]?.click());
  const pending = sessionStorage.getItem('corral:git-operation:v1:session');
  expect(pending).not.toBeNull();
  expect(f.container.textContent).toContain('Git.unconfirmed');
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  expect(
    f.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Git.commitMessage"]')
      ?.value,
  ).toBe('Keep this commit draft');
  expect(sessionStorage.getItem('corral:git-operation:v1:session')).toBe(pending);
  expect(f.container.textContent).toContain('Git.unconfirmed');
  expect(gitChange).toHaveBeenCalledTimes(1);
});

it('a trusted copy stages a row and commits the confirmed staged list with one receipt each', async () => {
  sessionStorage.clear();
  const gitStatus = vi.fn(async () => status());
  const gitChange = vi.fn(
    async (_session: string, command: { operationId: string; kind: string }) => ({
      operationId: command.operationId,
      target: { ...target, kind: undefined },
      kind: `git.${command.kind}`,
      state: 'succeeded',
      result: { kind: 'applied' },
    }),
  );
  const f = await mount({ gitStatus, gitChange, binding: vi.fn(async () => ({ trusted: true })) });
  const { kind: _kind, ...copy } = target;
  // The untracked row offers Stage; the staged row offers Unstage.
  const stage = control(f.container, 'Git.stage');
  expect(stage.length).toBeGreaterThan(0);
  expect(control(f.container, 'Git.unstage').length).toBe(1);
  await act(async () => stage.at(-1)?.click());
  expect(gitChange).toHaveBeenLastCalledWith('session', {
    kind: 'stage',
    operationId: expect.stringMatching(/^git_/),
    target: copy,
    expect: { head: 'a'.repeat(40), indexHash: 'b'.repeat(64) },
    paths: ['new\nfile.ts'],
  });
  expect(gitStatus).toHaveBeenCalledTimes(2);
  const message = f.container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Git.commitMessage"]',
  );
  expect(message).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(message, 'Explain the change');
    message?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // A commit moves HEAD: the Changes header (branch, merge into the parent) reads the copy again.
  const notices = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, notices);
  cleanups.push(async () => window.removeEventListener(WORKSPACE_CHANGED, notices));
  await act(async () => control(f.container, 'Git.commit')[0]?.click());
  expect(notices).toHaveBeenCalledTimes(1);
  expect(gitChange).toHaveBeenLastCalledWith('session', {
    kind: 'commit',
    operationId: expect.stringMatching(/^git_/),
    target: copy,
    expect: { head: 'a'.repeat(40), indexHash: 'b'.repeat(64) },
    message: 'Explain the change',
    staged: [path],
    runHooks: true,
  });
});

const commitField = (container: HTMLElement) =>
  container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Git.commitMessage"]');
async function typeInto(field: HTMLTextAreaElement | HTMLInputElement | null, value: string) {
  expect(field).not.toBeNull();
  await act(async () => {
    const proto = field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps an unsent commit message for its conversation after the screen goes, until a commit lets it go (features/session-panel.md)', async () => {
  sessionStorage.clear();
  const workspaces = {
    gitStatus: vi.fn(async () => status()),
    binding: vi.fn(async () => ({ trusted: true })),
    gitChange: vi.fn(async (_session: string, command: { operationId: string; kind: string }) => ({
      operationId: command.operationId,
      target: { ...target, kind: undefined },
      kind: `git.${command.kind}`,
      state: 'succeeded',
      result: { kind: 'applied' },
    })),
  };
  const first = await mount(workspaces);
  await typeInto(commitField(first.container), 'Explain the change');
  await act(async () => first.root.unmount());

  const again = await mount(workspaces);
  expect(commitField(again.container)?.value).toBe('Explain the change');
  // Another conversation and back: still there.
  await act(async () => again.render('other_session'));
  await act(async () => again.render('session'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(commitField(again.container)?.value).toBe('Explain the change');
  // Committed: it goes.
  await act(async () => control(again.container, 'Git.commit')[0]?.click());
  await act(async () => again.root.unmount());
  const after = await mount(workspaces);
  expect(commitField(after.container)?.value).toBe('');
});

it('the linked original and an untrusted copy offer no Git writes', async () => {
  sessionStorage.clear();
  const gitStatus = vi.fn(async () => status());
  const f = await mount({ gitStatus, binding: vi.fn(async () => ({ trusted: false })) });
  expect(control(f.container, 'Git.stage')).toHaveLength(0);
  expect(f.container.querySelector('textarea')).toBeNull();
});

it('an unconfirmed operation is read back by its own ID after reopening, never resent', async () => {
  sessionStorage.clear();
  sessionStorage.setItem(
    'corral:git-operation:v1:session',
    JSON.stringify({ operationId: 'git_pending', kind: 'commit' }),
  );
  const gitStatus = vi.fn(async () => status());
  const gitChange = vi.fn();
  const gitOperation = vi.fn(async () => ({
    operationId: 'git_pending',
    target: { ...target, kind: undefined },
    kind: 'git.commit',
    state: 'uncertain',
    result: { kind: 'pending' },
  }));
  const f = await mount({
    gitStatus,
    gitChange,
    gitOperation,
    binding: vi.fn(async () => ({ trusted: true })),
  });
  expect(gitOperation).toHaveBeenCalledWith('session', 'git_pending');
  expect(f.container.textContent).toContain('Git.unconfirmed');
  await act(async () => control(f.container, 'Git.checkAgain')[0]?.click());
  expect(gitOperation).toHaveBeenCalledTimes(2);
  expect(gitChange).not.toHaveBeenCalled();
});

function branchStatus(): GitStatus {
  return {
    ...status(),
    entries: [],
    head: { ...status().head, branch: 'feature', detached: false },
    branches: ['feature', 'main'],
    remotes: ['origin'],
  };
}

it('the branch section creates a branch and fetches, and holds no ordinary push', async () => {
  sessionStorage.clear();
  documents.value = {};
  const gitStatus = vi.fn(async () => branchStatus());
  const gitChange = vi.fn(
    async (_session: string, command: { operationId: string; kind: string }) => ({
      operationId: command.operationId,
      target: { ...target, kind: undefined },
      kind: `git.${command.kind}`,
      state: 'succeeded',
      result: { kind: 'applied' },
    }),
  );
  const f = await mount({ gitStatus, gitChange, binding: vi.fn(async () => ({ trusted: true })) });
  const name = f.container.querySelector<HTMLInputElement>('input[aria-label="Git.newBranch"]');
  expect(name).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(name, 'topic');
    name?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => control(f.container, 'Git.createBranch')[0]?.click());
  expect(gitChange).toHaveBeenLastCalledWith(
    'session',
    expect.objectContaining({ kind: 'branch', name: 'topic' }),
  );
  await act(async () => control(f.container, 'Git.fetch')[0]?.click());
  expect(gitChange).toHaveBeenLastCalledWith(
    'session',
    expect.objectContaining({ kind: 'fetch', remote: 'origin' }),
  );
  const inside = [...(f.container.querySelector('details')?.querySelectorAll('button') ?? [])].map(
    (button) => button.textContent,
  );
  expect(inside).toContain('Git.fetch');
  for (const label of ['Git.push', 'Git.pushCount', 'Git.publish'])
    expect(inside).not.toContain(label);
  // No force, reset or clean controls exist.
  expect(f.container.textContent).not.toMatch(/force|reset|clean/i);
});

it('reopens an uncertain advanced operation by the same ID and explicitly reconciles it without resending', async () => {
  sessionStorage.clear();
  documents.value = {};
  const { kind: _kind, ...copy } = target;
  const pending = {
    operationId: 'git_hunk_pending',
    kind: 'stage_hunks',
    advanced: true,
    target: copy,
  };
  sessionStorage.setItem('corral:git-operation:v1:session', JSON.stringify(pending));
  const receipt = {
    operationId: pending.operationId,
    target: copy,
    kind: 'git.stage_hunks',
    state: 'uncertain',
    result: { kind: 'pending' },
  };
  const gitAdvancedOperation = vi.fn(async () => receipt);
  const gitOperation = vi.fn(),
    changeGitHunks = vi.fn();
  const reconcileGitAdvanced = vi.fn(async () => ({
    ...receipt,
    state: 'succeeded',
    result: { kind: 'applied' },
  }));
  const f = await mount({
    gitStatus: vi.fn(async () => status()),
    gitOperation,
    gitAdvancedOperation,
    changeGitHunks,
    reconcileGitAdvanced,
    binding: vi.fn(async () => ({ trusted: true })),
  });
  expect(gitAdvancedOperation).toHaveBeenCalledWith('session', pending.operationId);
  expect(gitOperation).not.toHaveBeenCalled();
  await f.click('Git.reconcile');
  expect(reconcileGitAdvanced).toHaveBeenCalledWith('session', {
    target: copy,
    operationId: pending.operationId,
  });
  expect(changeGitHunks).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('corral:git-operation:v1:session')).toBeNull();
});

it('a switch is not sent while this copy has an unsaved document', async () => {
  sessionStorage.clear();
  documents.value = {
    doc: { target: { sessionId: 'session' }, path: 'a.ts', dirty: true },
  };
  const gitStatus = vi.fn(async () => branchStatus());
  const gitChange = vi.fn();
  const f = await mount({ gitStatus, gitChange, binding: vi.fn(async () => ({ trusted: true })) });
  await act(async () => control(f.container, 'Git.switchTo')[0]?.click());
  expect(gitChange).not.toHaveBeenCalled();
  expect(f.container.textContent).toContain('Git.unsavedDocuments');
  documents.value = {};
});

// features/sub-sessions.md: "부모에 합치기" opens the parent's Git view with the merge in sight.
it('opens the branch section when the address names a branch to merge, and not otherwise', async () => {
  sessionStorage.clear();
  documents.value = {};
  const workspaces = {
    gitStatus: vi.fn(async () => branchStatus()),
    gitChange: vi.fn(),
    binding: vi.fn(async () => ({ trusted: true })),
  };
  const branchSection = (container: HTMLElement) =>
    [...container.querySelectorAll('details')].find((details) =>
      details.querySelector('summary')?.textContent?.includes('Git.branchActions'),
    );
  const plain = await mount(workspaces);
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(branchSection(plain.container)?.open).toBe(false);
  const merging = await mount(workspaces, 'session', 'corral/sub-abc123');
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(branchSection(merging.container)?.open).toBe(true);
  // The panel already on screen opens the section when the address names a branch later.
  await act(async () =>
    plain.root.render(
      <GitPanel sessionId="session" projectId="project" mergeBranch="corral/sub-abc123" />,
    ),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(branchSection(plain.container)?.open).toBe(true);
});

// features/sub-sessions.md: Refresh in the Git view also re-reads the Changes header.
it('does not repeat a failed worktree read its host already says, and says the original’s own', async () => {
  sessionStorage.clear();
  documents.value = {};
  const gitStatus = vi.fn(async (_scope: { kind: string; id: string }): Promise<GitStatus> => {
    throw new ApiError(503, 'UNKNOWN', 'the Git request failed');
  });
  const f = await mount({ gitStatus });
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('Git.unavailable');
  await act(async () =>
    f.root.render(<GitPanel sessionId="session" projectId="project" paddockFailureSaid />),
  );
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => f.container.querySelector<HTMLButtonElement>('[role=combobox]')?.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (item) => item.textContent === 'Git.projectSource',
  );
  await act(async () => option?.focus());
  await act(async () =>
    option?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(gitStatus.mock.calls.at(-1)?.[0]).toEqual({ kind: 'project', id: 'project' });
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('Git.unavailable');
});

it('with no source folder linked, the view says nothing of Git it could not read: the copy setup above names the step', async () => {
  const gitStatus = vi.fn(async (): Promise<GitStatus> => {
    throw new ApiError(404, 'TARGET_NOT_FOUND', 'this project has no folder');
  });
  const f = await mount({ gitStatus, binding: async () => null, worktree: async () => null });
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(f.container.querySelector('[role=combobox]')?.textContent).toContain('Git.projectSource');
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  expect(f.container.querySelector('[role="status"]')).toBeNull();
});

it('tells its host when the person refreshes', async () => {
  sessionStorage.clear();
  documents.value = {};
  const onRefresh = vi.fn();
  const f = await mount({
    gitStatus: vi.fn(async () => branchStatus()),
    binding: vi.fn(async () => ({ trusted: true })),
  });
  await act(async () =>
    f.root.render(<GitPanel sessionId="session" projectId="project" onRefresh={onRefresh} />),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
  await f.click('Git.refresh');
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

const lease = { expectedRemoteOid: 'c'.repeat(40), submittedHead: 'a'.repeat(40) };
const anywhere = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
    (element) => element.getAttribute('aria-label') === label || element.textContent === label,
  );
async function settled() {
  for (let i = 0; i < 3; i++) await act(async () => {});
}

it('draws no rewritten-history push unless the server says the branch is eligible', async () => {
  sessionStorage.clear();
  documents.value = {};
  for (const rewrittenPush of [
    null,
    { ...lease, eligible: false, remoteCommitCount: 2, reason: 'history_changed' },
  ]) {
    const f = await mount({
      gitStatus: vi.fn(async () => ({ ...branchStatus(), rewrittenPush })),
      gitChange: vi.fn(),
      binding: vi.fn(async () => ({ trusted: true })),
    });
    await settled();
    expect(control(f.container, 'Git.pushCount')).toHaveLength(1);
    expect(control(f.container, 'Git.pushRewritten')).toHaveLength(0);
    for (const cleanup of cleanups.splice(0)) await cleanup();
  }
});

it('asks before replacing the remote history, keeps it by default and pushes exactly the lease it showed', async () => {
  sessionStorage.clear();
  documents.value = {};
  let rewrittenPush = { ...lease, eligible: true, remoteCommitCount: 3 };
  const gitStatus = vi.fn(async () => ({ ...branchStatus(), rewrittenPush }));
  const gitChange = vi.fn(
    async (_session: string, command: { operationId: string; kind: string }) => ({
      operationId: command.operationId,
      target: { ...target, kind: undefined },
      kind: `git.${command.kind}`,
      state: 'succeeded',
      result: { kind: 'applied' },
    }),
  );
  const f = await mount({ gitStatus, gitChange, binding: vi.fn(async () => ({ trusted: true })) });
  await settled();
  expect(control(f.container, 'Git.pushCount')).toHaveLength(0);
  await act(async () => control(f.container, 'Git.pushRewritten')[0]?.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('Git.rewritten.title');
  expect(dialog?.textContent).toContain(`origin/feature ${'c'.repeat(7)} → ${'a'.repeat(7)}`);
  expect(dialog?.textContent).toContain('Git.rewritten.count');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.activeElement?.textContent).toBe('Git.rewritten.keep');
  await act(async () => anywhere('Git.rewritten.keep')[0]?.click());
  await settled();
  expect(document.querySelector('[role="dialog"]:not([data-closed])')).toBeNull();
  await act(async () => control(f.container, 'Git.pushRewritten')[0]?.click());
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  await settled();
  expect(document.querySelector('[role="dialog"]:not([data-closed])')).toBeNull();
  expect(gitChange).not.toHaveBeenCalled();

  await act(async () => control(f.container, 'Git.pushRewritten')[0]?.click());
  rewrittenPush = {
    expectedRemoteOid: 'd'.repeat(40),
    submittedHead: 'e'.repeat(40),
    eligible: true,
    remoteCommitCount: 5,
  };
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settled();
  expect(gitStatus.mock.calls.length).toBeGreaterThan(1);
  await act(async () => anywhere('Git.rewritten.confirm')[0]?.click());
  await settled();
  expect(gitChange).toHaveBeenCalledTimes(1);
  expect(gitChange).toHaveBeenLastCalledWith(
    'session',
    expect.objectContaining({ kind: 'push', remote: 'origin', branch: 'feature', lease }),
  );
});

it('says the remote is ahead when a lease push is refused for unincorporated commits', async () => {
  sessionStorage.clear();
  documents.value = {};
  const gitChange = vi.fn(
    async (_session: string, command: { operationId: string; kind: string }) => ({
      operationId: command.operationId,
      target: { ...target, kind: undefined },
      kind: `git.${command.kind}`,
      state: 'failed',
      result: { kind: 'error', reason: 'remote_ahead_unincorporated', message: 'raw' },
    }),
  );
  const f = await mount({
    gitStatus: vi.fn(async () => ({
      ...branchStatus(),
      rewrittenPush: { ...lease, eligible: true, remoteCommitCount: 1 },
    })),
    gitChange,
    binding: vi.fn(async () => ({ trusted: true })),
  });
  await settled();
  await act(async () => control(f.container, 'Git.pushRewritten')[0]?.click());
  await act(async () => anywhere('Git.rewritten.confirm')[0]?.click());
  await settled();
  expect(f.container.textContent).toContain('Git.remoteAheadUnincorporated');
});

const branchSection = (container: HTMLElement) =>
  [...container.querySelectorAll('details')].find((details) =>
    details.querySelector('summary')?.textContent?.includes('Git.branchActions'),
  );

it('opens and focuses the branch section once for each Sync in Git', async () => {
  sessionStorage.clear();
  documents.value = {};
  const f = await mount({
    gitStatus: vi.fn(async () => branchStatus()),
    gitChange: vi.fn(),
    binding: vi.fn(async () => ({ trusted: true })),
  });
  const reveal = async (revealBranch: number) => {
    await act(async () =>
      f.root.render(
        <GitPanel sessionId="session" projectId="project" revealBranch={revealBranch} />,
      ),
    );
    await settled();
  };
  await settled();
  expect(branchSection(f.container)?.open).toBe(false);
  await reveal(1);
  const section = branchSection(f.container);
  expect(section?.open).toBe(true);
  expect(document.activeElement).toBe(section?.querySelector('summary'));
  await act(async () => {
    if (section) section.open = false;
    section?.dispatchEvent(new Event('toggle'));
  });
  (document.activeElement as HTMLElement | null)?.blur();
  await reveal(1);
  expect(branchSection(f.container)?.open).toBe(false);
  expect(document.activeElement).toBe(document.body);
  await reveal(2);
  expect(branchSection(f.container)?.open).toBe(true);
});

it('holds the rewritten push under the head line once it is possible, and opens no section and moves no focus for it', async () => {
  sessionStorage.clear();
  documents.value = {};
  let rewrittenPush = { ...lease, eligible: false, remoteCommitCount: 2 };
  const gitStatus = vi.fn(async () => ({ ...branchStatus(), rewrittenPush }));
  const f = await mount({
    gitStatus,
    gitChange: vi.fn(),
    binding: vi.fn(async () => ({ trusted: true })),
  });
  await settled();
  expect(control(f.container, 'Git.pushRewritten')).toHaveLength(0);
  const typing = document.createElement('textarea');
  document.body.append(typing);
  typing.focus();
  rewrittenPush = { ...lease, eligible: true, remoteCommitCount: 2 };
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settled();
  const [rewrite] = control(f.container, 'Git.pushRewritten');
  expect(control(f.container, 'Git.pushRewritten')).toHaveLength(1);
  expect(rewrite?.closest('details')).toBeNull();
  expect(branchSection(f.container)?.open).toBe(false);
  expect(document.activeElement).toBe(typing);
  expect(f.container.textContent).toContain('Git.ahead');
  expect(f.container.textContent).toContain('Git.behind');
  expect(f.container.textContent).not.toContain('Git.pushDiverged');
  expect(control(f.container, 'Git.pull')).toHaveLength(0);
  typing.remove();
});

it('hides rewritten push and keeps the branch section closed when tracking a non-origin remote', async () => {
  sessionStorage.clear();
  documents.value = {};
  const base = branchStatus();
  const f = await mount({
    gitStatus: vi.fn(async () => ({
      ...base,
      remotes: ['origin', 'upstream'],
      head: { ...base.head, upstream: { name: 'upstream/feat', ahead: 1, behind: 1 } },
      rewrittenPush: { ...lease, eligible: true, remoteCommitCount: 2 },
    })),
    gitChange: vi.fn(),
    binding: vi.fn(async () => ({ trusted: true })),
  });
  await settled();
  expect(control(f.container, 'Git.pushRewritten')).toHaveLength(0);
  expect(branchSection(f.container)?.open).toBe(false);
});

it('pages commits against the original head, reads a pinned file, wraps locally and refreshes a stale branch comparison', async () => {
  const head = 'a'.repeat(40),
    older = 'b'.repeat(40),
    from = 'c'.repeat(40),
    to = 'd'.repeat(40);
  const gitCommits = vi.fn(async (_scope, query) => ({
    head,
    commits: [
      {
        sha: query.offset ? older : head,
        subject: query.offset ? 'Earlier change' : 'Latest change',
        committedAt: '2026-10-02T00:00:00Z',
      },
    ],
    nextOffset: query.offset ? null : 1,
    truncated: false,
  }));
  let stale = false;
  const gitComparison = vi.fn(async (_scope, input) => {
    if (stale && input.baseRef)
      throw new ApiError(409, 'REVISION_CONFLICT', 'private backend detail');
    return input.path
      ? { kind: 'patch', from, to, path: input.path, patch: '', binary: true, truncated: false }
      : {
          kind: 'files',
          from,
          to,
          files: [
            {
              path: 'preview.bin',
              status: 'added',
              additions: null,
              deletions: null,
              binary: true,
            },
          ],
          nextOffset: null,
        };
  });
  const gitRefs = vi.fn(async () => ({
    refs: [{ ref: 'refs/heads/release', commit: head }],
    nextOffset: null,
    truncated: false,
  }));
  const f = await mount({ gitStatus: async () => status(), gitCommits, gitRefs, gitComparison });
  const select = async (label: string, value: string) => {
    const control = f.container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    expect(control).not.toBeNull();
    await act(async () => control?.click());
    const option = () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (row) => row.textContent === value,
      );
    await vi.waitFor(() => expect(option()).toBeDefined());
    await act(async () => option()?.click());
  };
  await select('Git.history.source', 'Git.history.commits');
  await f.click('Git.history.more');
  expect(gitCommits).toHaveBeenLastCalledWith(
    { kind: 'session', id: 'session' },
    expect.objectContaining({ offset: 1, head }),
  );
  const prior = [...f.container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Earlier change'),
  );
  expect(prior).toBeDefined();
  await act(async () => prior?.click());
  const file = () =>
    [...f.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('preview.bin'),
    );
  await vi.waitFor(() => expect(file()).toBeDefined());
  await act(async () => file()?.click());
  expect(gitComparison).toHaveBeenLastCalledWith(
    { kind: 'session', id: 'session' },
    expect.objectContaining({ commit: older, from, to, path: 'preview.bin' }),
  );
  expect(f.container.textContent).toContain('Files.binary');
  const n = gitComparison.mock.calls.length;
  await f.click('Git.history.wrap');
  expect(gitComparison).toHaveBeenCalledTimes(n);
  await f.click('Git.history.whitespace');
  expect(gitComparison).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ ignoreWhitespace: true }),
  );
  await select('Git.history.source', 'Git.history.compareBranch');
  stale = true;
  await select('Git.baseBranch', 'release');
  await vi.waitFor(() => expect(f.container.textContent).toContain('Git.history.changed'));
  expect(f.container.textContent).not.toContain('private backend detail');
  stale = false;
  await act(async () =>
    f.container.querySelector<HTMLButtonElement>('[role="alert"] button')?.click(),
  );
  await vi.waitFor(() => expect(file()).toBeDefined());
});
