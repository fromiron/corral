// @vitest-environment jsdom
import type { GitSequenceState, GitStatus, WorkspaceTarget } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { DocumentBuffer, DocumentStore } from './documents/store.ts';
import type { GitAuthorModel } from './GitAuthorField.tsx';
import { GitSequence } from './GitSequence.tsx';

vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
const target: WorkspaceTarget = {
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 2,
};
const status: GitStatus = {
  target: { kind: 'session', ...target },
  head: {
    oid: 'a'.repeat(40),
    branch: 'main',
    detached: false,
    unborn: false,
    shallow: false,
    upstream: null,
  },
  indexHash: 'b'.repeat(64),
  entries: [],
  truncated: false,
  filtersDisabled: true,
  branches: ['main', 'feature'],
};
const state: GitSequenceState = {
  target,
  head: status.head.oid,
  indexHash: status.indexHash,
  workingTreeHash: 'c'.repeat(64),
  sequence: null,
  conflicts: [],
  ownerOperationId: null,
  localBranches: [
    { name: 'main', oid: 'a'.repeat(40) },
    { name: 'feature', oid: 'd'.repeat(40) },
  ],
};
const active: GitSequenceState = {
  ...state,
  ownerOperationId: 'git_merge',
  sequence: {
    kind: 'merge',
    identity: 'e'.repeat(64),
    originalHead: 'a'.repeat(40),
    onto: 'd'.repeat(40),
    headName: 'refs/heads/main',
    reason: null,
  },
};
const openReview = () => document.querySelector('[role="dialog"]:not([data-closed])');
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});
const authorModel = (over: Partial<GitAuthorModel> = {}): GitAuthorModel => ({
  known: { name: 'Person', email: 'person@example.test' },
  draft: null,
  open: false,
  asked: false,
  invalid: false,
  blocked: false,
  provided: undefined,
  edit: vi.fn(),
  revert: vi.fn(),
  change: vi.fn(),
  require: vi.fn(),
  settled: vi.fn(),
  ...over,
});
async function mount(
  initial = state,
  initialStatus = status,
  preferredBranch?: string,
  author = authorModel(),
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const owner = createStore<{ documents: Record<string, DocumentBuffer> }>(() => ({
    documents: {},
  })) as DocumentStore;
  const onCommand = vi.fn(async (): Promise<'author_required' | undefined> => undefined);
  const onRunHooksChange = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async (
    value = initial,
    observation = initialStatus,
    preferred = preferredBranch,
  ) =>
    act(async () =>
      root.render(
        <GitSequence
          sessionId="session"
          status={observation}
          state={value}
          owner={owner}
          disabled={false}
          runHooks
          author={author}
          onRunHooksChange={onRunHooksChange}
          onCommand={onCommand}
          {...(preferred ? { preferredBranch: preferred, openReview: true } : {})}
        />,
      ),
    );
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await render();
  const button = (key: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === `GitSequence.${key}`,
    );
  const click = async (key: string) => {
    expect(button(key), key).toBeDefined();
    await act(async () => button(key)?.click());
  };
  return { owner, onCommand, onRunHooksChange, render, button, click };
}

it('confirms the reviewed branch commit and policy with the complete Git snapshot', async () => {
  const view = await mount();
  await view.click('reviewMerge');
  expect(view.onCommand).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('feature');
  await view.render({ ...state, workingTreeHash: 'f'.repeat(64) });
  expect(view.button('run.merge')?.disabled).toBe(true);
  await view.click('run.merge');
  expect(view.onCommand).not.toHaveBeenCalled();
  await view.click('cancel');
  await view.render();
  await view.click('reviewMerge');
  await view.click('run.merge');
  expect(view.onCommand).toHaveBeenCalledWith({
    target,
    expect: { head: state.head, indexHash: state.indexHash },
    workingTreeHash: state.workingTreeHash,
    sequenceIdentity: null,
    kind: 'merge',
    branch: 'feature',
    branchCommit: 'd'.repeat(40),
    runHooks: true,
  });
});

it('sends an author only when the person provided one, and holds the action while the author is incomplete', async () => {
  const provided = { name: 'Ada Lovelace', email: 'ada@example.test' };
  const edited = await mount(state, status, undefined, authorModel({ provided }));
  await edited.click('reviewMerge');
  await edited.click('run.merge');
  expect(edited.onCommand).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'merge', author: provided }),
  );
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const incomplete = await mount(
    state,
    status,
    undefined,
    authorModel({ known: null, open: true, blocked: true }),
  );
  await incomplete.click('reviewMerge');
  expect(incomplete.button('run.merge')?.disabled).toBe(true);
  await incomplete.click('run.merge');
  expect(incomplete.onCommand).not.toHaveBeenCalled();
});

it('writes the branch that changes first with short hashes, and calls the rebase identity the committer', async () => {
  const view = await mount();
  await view.click('reviewMerge');
  const merge = document.querySelector('[role="dialog"]');
  expect(merge?.textContent).toContain(`main ${'a'.repeat(7)} ← feature ${'d'.repeat(7)}`);
  expect(merge?.textContent).not.toContain('a'.repeat(8));
  expect(merge?.querySelector(`[title*="${'d'.repeat(40)}"]`)).not.toBeNull();
  expect(merge?.textContent).toContain('Git.author.label');
  expect(merge?.textContent).not.toContain('GitSequence.rebaseHistory');
  await view.click('cancel');
  await view.click('reviewRebase');
  const rebase = document.querySelector('[role="dialog"]');
  expect(rebase?.textContent).toContain(`main ${'a'.repeat(7)} → feature ${'d'.repeat(7)}`);
  expect(rebase?.textContent).toContain('Git.author.committer');
  expect(rebase?.textContent).toContain('GitSequence.rebaseHistory');
  await view.click('run.rebase');
  expect(view.onCommand).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'rebase', branch: 'feature', branchCommit: 'd'.repeat(40) }),
  );
});

it('keeps the hook switch inside the review and sends the choice made there', async () => {
  const view = await mount();
  const hooks = () =>
    [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find(
      (element) =>
        document.getElementById(element.getAttribute('aria-labelledby') ?? '')?.textContent ===
        'GitSequence.runHooks',
    );
  expect(hooks()).toBeUndefined();
  await view.click('reviewMerge');
  expect(hooks()?.closest('[role="dialog"]')).not.toBeNull();
  await act(async () => hooks()?.click());
  expect(view.onRunHooksChange).toHaveBeenCalledWith(false);
});

it('stays open when the command comes back asking for an author', async () => {
  const view = await mount();
  view.onCommand.mockResolvedValueOnce('author_required');
  await view.click('reviewMerge');
  await view.click('run.merge');
  expect(view.button('run.merge')).toBeDefined();
  await view.click('run.merge');
  expect(view.onCommand).toHaveBeenCalledTimes(2);
  expect(view.button('run.merge')).toBeUndefined();
});

it('preserves every draft in the copy and requires a separate abort loss confirmation', async () => {
  const changed: GitStatus = {
    ...status,
    entries: [
      {
        kind: 'ordinary',
        path: 'resolved.ts',
        indexStatus: 'M',
        worktreeStatus: '.',
        submodule: false,
      },
    ],
  };
  const view = await mount(active, changed);
  await view.click('reviewAbort');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('resolved.ts');
  expect(view.button('run.abort')?.disabled).toBe(true);
  const confirm = document.querySelector<HTMLElement>(
    '[role="checkbox"][aria-label="GitSequence.abortConfirm"]',
  );
  expect(confirm).not.toBeNull();
  await act(async () => confirm?.click());
  const draft = {
    key: 'other',
    target,
    path: 'unrelated.ts',
    text: 'keep my draft',
    dirty: true,
    saving: false,
    pendingSave: null,
    conflict: null,
  } as DocumentBuffer;
  await act(async () => view.owner.setState({ documents: { other: draft } }));
  expect(view.button('run.abort')?.disabled).toBe(true);
  await view.click('run.abort');
  expect(view.onCommand).not.toHaveBeenCalled();
  expect(view.owner.getState().documents.other?.text).toBe('keep my draft');
  await act(async () =>
    view.owner.setState({
      documents: { other: { ...draft, target: { ...target, copyGeneration: 1 } } },
    }),
  );
  await view.click('run.abort');
  expect(view.onCommand).toHaveBeenCalledWith({
    target,
    expect: { head: state.head, indexHash: state.indexHash },
    workingTreeHash: state.workingTreeHash,
    sequenceIdentity: active.sequence?.identity,
    kind: 'abort',
    confirmed: true,
  });
});

it('offers no sequence action for unsupported or external state and pins an owned continue', async () => {
  const view = await mount({
    ...active,
    sequence: {
      kind: 'unsupported',
      identity: 'e'.repeat(64),
      originalHead: null,
      onto: null,
      headName: null,
      reason: 'Interactive exec is unsupported',
    },
  });
  expect(document.body.textContent).toContain('Interactive exec is unsupported');
  expect(view.button('reviewContinue')).toBeUndefined();
  expect(view.button('reviewAbort')).toBeUndefined();
  await view.render({ ...active, ownerOperationId: null });
  expect(document.body.textContent).toContain('GitSequence.external');
  expect(view.button('reviewAbort')).toBeUndefined();
  await view.render(active);
  await view.click('reviewContinue');
  await view.click('run.continue');
  expect(view.onCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'continue',
      sequenceIdentity: active.sequence?.identity,
      runHooks: true,
    }),
  );
});

// features/sub-sessions.md: "부모에 합치기" arrives with the sub-session branch picked.
it('starts on the branch the address names, even when it is not the first choice', async () => {
  const three: GitSequenceState = {
    ...state,
    localBranches: [...state.localBranches, { name: 'corral/sub-abc123', oid: '9'.repeat(40) }],
  };
  const view = await mount(three, status, 'corral/sub-abc123');
  expect(openReview()?.textContent).toContain(`← corral/sub-abc123 ${'9'.repeat(7)}`);
  expect(view.onCommand).not.toHaveBeenCalled();
  await view.click('run.merge');
  expect(view.onCommand).toHaveBeenCalledWith(
    expect.objectContaining({ branch: 'corral/sub-abc123', branchCommit: '9'.repeat(40) }),
  );
});

it('opens the review of an address once: closing it keeps it closed, and a worktree that could not start opens none later', async () => {
  const three: GitSequenceState = {
    ...state,
    localBranches: [...state.localBranches, { name: 'corral/sub-abc123', oid: '9'.repeat(40) }],
  };
  const view = await mount(three, status, 'corral/sub-abc123');
  await view.click('cancel');
  await view.render(three, status, 'corral/sub-abc123');
  expect(openReview()).toBeNull();
  expect(view.onCommand).not.toHaveBeenCalled();
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const dirty: GitStatus = {
    ...status,
    entries: [
      { kind: 'ordinary', path: 'a.ts', indexStatus: '.', worktreeStatus: 'M', submodule: false },
    ],
  };
  const held = await mount(three, dirty, 'corral/sub-abc123');
  expect(openReview()).toBeNull();
  expect(document.body.textContent).toContain('GitSequence.cleanFirst');
  await held.render(three, status, 'corral/sub-abc123');
  expect(openReview()).toBeNull();
  expect(held.button('reviewMerge')?.disabled).toBe(false);
});

it('picks the branch a later address names while the view stays open', async () => {
  const arms: GitSequenceState = {
    ...state,
    localBranches: [
      ...state.localBranches,
      { name: 'corral/run_1/split_1/arm-0', oid: '7'.repeat(40) },
      { name: 'corral/run_1/split_1/arm-1', oid: '8'.repeat(40) },
    ],
  };
  const view = await mount(arms, status, 'corral/run_1/split_1/arm-0');
  await view.render(arms, status, 'corral/run_1/split_1/arm-1');
  expect(openReview()?.textContent).toContain('← corral/run_1/split_1/arm-1');
  await view.click('run.merge');
  expect(view.onCommand).toHaveBeenCalledWith(
    expect.objectContaining({ branch: 'corral/run_1/split_1/arm-1', branchCommit: '8'.repeat(40) }),
  );
});

it('disables merge preparation while a requested branch is missing instead of falling back', async () => {
  const view = await mount(state, status, 'corral/run_1/split_1/arm-missing');
  expect(view.button('reviewMerge')?.disabled).toBe(true);
  await view.click('reviewMerge');
  expect(view.onCommand).not.toHaveBeenCalled();
});
