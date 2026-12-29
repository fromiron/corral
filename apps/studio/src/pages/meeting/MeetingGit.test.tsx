// @vitest-environment jsdom
import type { GitComparisonInput, GitDiffRequest, GitStatus } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, assert, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { registeredCommands } from '../../commandRegistry.ts';
import { TopbarSlotContext } from '../../workbench/TopbarSlot.tsx';
import { MeetingActions } from './MeetingActions.tsx';

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../workbench/ChatView.tsx', () => ({ useChatDensityRow: () => () => null }));
vi.mock('@tanstack/react-router', () => ({
  Link: () => null,
  useNavigate: () => () => {},
  useRouter: () => ({}),
}));

Element.prototype.getAnimations ??= () => [];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanups.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

const target = {
  kind: 'project',
  projectId: 'project',
  hostId: 'host',
  bindingId: 'original',
} as const;
const scope = { kind: 'project', id: target.projectId };
const head = 'a'.repeat(40);
const from = 'b'.repeat(40);
const to = 'c'.repeat(40);
const status: GitStatus = {
  target,
  head: {
    oid: head,
    branch: 'main',
    detached: false,
    unborn: false,
    shallow: false,
    upstream: null,
  },
  indexHash: 'd'.repeat(64),
  entries: [
    {
      kind: 'ordinary',
      path: 'notes.txt',
      indexStatus: 'M',
      worktreeStatus: 'M',
      submodule: false,
    },
  ],
  filtersDisabled: true,
  truncated: false,
};
const binding = {
  projectId: target.projectId,
  bindingId: target.bindingId,
  isGit: true,
  missing: false,
};

async function mount(workspaces: object, mode = 'server') {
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
  fixture.services = { workspaces, mode, workspaceId: 'host' };
  const container = document.createElement('div');
  const actions = document.createElement('div');
  document.body.append(container, actions);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    actions.remove();
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarSlotContext.Provider value={{ actions, crumbs: null }}>
          <MeetingActions
            session={{
              sessionId: 'meeting',
              projectId: 'project',
              title: 'Planning',
              revision: 1,
              choice: null,
              objective: '',
              entries: [],
              autoStart: false,
              pinned: false,
              archivedAt: null,
              createdAt: '',
              updatedAt: '',
            }}
            activeRoundId="round"
            decisions={null}
            onParticipants={() => {}}
          />
        </TopbarSlotContext.Provider>
      </IntlProvider>,
    ),
  );
  const trigger = actions.querySelector('button');
  assert(trigger);
  await act(async () => trigger.click());
  const items = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
  expect(items.some((item) => item.textContent?.includes(messages.Meetings.participants))).toBe(
    true,
  );
  return items.find((item) => item.textContent?.includes(messages.Meetings.gitHistory));
}

function dialog() {
  const element = document.querySelector<HTMLElement>('[role=dialog]');
  assert(element);
  return element;
}
async function click(label: string) {
  const control = [...dialog().querySelectorAll<HTMLElement>('button, [role=tab]')].find((item) =>
    item.textContent?.includes(label),
  );
  expect(control, label).toBeDefined();
  await act(async () => control?.click());
}

it('opens the project’s working changes and commit diffs from an active meeting without using a copy', async () => {
  const gitStatus = vi.fn(async () => status);
  const gitDiff = vi.fn(async (_scope, input: GitDiffRequest) => ({
    ...input,
    kind: 'diff',
    before: { kind: 'text', text: 'before' },
    after: { kind: 'text', text: 'staged version' },
  }));
  const gitCommits = vi.fn(async (_scope, { offset }: { offset: number }) => ({
    head,
    commits: [
      offset === 0
        ? { sha: head, subject: 'Plan milestones', committedAt: '2026-10-01T00:00:00Z' }
        : { sha: 'e'.repeat(40), subject: 'First draft', committedAt: '2026-09-30T00:00:00Z' },
    ],
    nextOffset: offset === 0 ? 1 : null,
    truncated: false,
  }));
  const more = Promise.withResolvers<void>();
  const gitComparison = vi.fn(async (_scope, input: GitComparisonInput) =>
    input.path
      ? { kind: 'patch', from, to, path: input.path, binary: true, patch: '', truncated: false }
      : input.offset
        ? more.promise.then(() => ({
            kind: 'files',
            from,
            to,
            files: [
              { path: 'plan.md', status: 'modified', additions: 3, deletions: 1, binary: false },
            ],
            nextOffset: null,
          }))
        : {
            kind: 'files',
            from,
            to,
            files: [
              {
                path: 'chart.png',
                status: 'added',
                additions: null,
                deletions: null,
                binary: true,
              },
            ],
            nextOffset: 1,
          },
  );
  const worktree = vi.fn(async () => ({ missing: false }));
  const createWorktree = vi.fn();
  const gitChange = vi.fn();
  const item = await mount({
    binding: async () => binding,
    worktree,
    createWorktree,
    gitStatus,
    gitDiff,
    gitCommits,
    gitComparison,
    gitChange,
  });
  expect(gitStatus).not.toHaveBeenCalled();
  expect(item).toBeDefined();
  await act(async () => item?.click());
  expect(dialog().textContent).toContain(messages.Git.projectSource);
  expect(dialog().textContent).toContain('notes.txt');
  expect(
    dialog().querySelector('[role=combobox], textarea, form, [aria-label="Stage notes.txt"]'),
  ).toBeNull();
  expect(dialog().textContent).not.toContain(messages.Git.branchActions);
  expect(gitStatus).toHaveBeenCalledWith(scope);
  await click('notes.txt');
  await click(messages.Files.raw);
  expect(dialog().textContent).toContain('staged version');
  expect(gitDiff).toHaveBeenCalledWith(scope, {
    target,
    side: 'staged',
    path: 'notes.txt',
    head,
    indexHash: status.indexHash,
  });
  await click(messages.Git.history.commits);
  expect(gitCommits).toHaveBeenCalledWith(scope, { offset: 0 });
  await click(messages.Git.history.more);
  expect(gitCommits).toHaveBeenLastCalledWith(scope, { head, offset: 1 });
  expect(dialog().textContent).toContain('First draft');
  await click('Plan milestones');
  await click('chart.png');
  expect(gitComparison).toHaveBeenLastCalledWith(scope, {
    commit: head,
    from,
    to,
    path: 'chart.png',
  });
  expect(dialog().textContent).toContain(messages.Files.binary);
  await click(messages.Git.history.more);
  expect(gitComparison).toHaveBeenLastCalledWith(scope, { commit: head, from, to, offset: 1 });
  expect(dialog().textContent).toContain(messages.Files.binary);
  await act(async () => more.resolve());
  expect(dialog().textContent).toContain('plan.md');
  expect(dialog().textContent).toContain(messages.Files.binary);
  expect(worktree).not.toHaveBeenCalled();
  expect(createWorktree).not.toHaveBeenCalled();
  expect(gitChange).not.toHaveBeenCalled();
});

it('explains an unavailable source and retries in place without offering another folder', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...binding, missing: true })
    .mockResolvedValueOnce({ ...binding, isGit: false })
    .mockResolvedValue(binding);
  const gitStatus = vi
    .fn(async () => status)
    .mockResolvedValueOnce({ ...status, target: { ...target, bindingId: 'replaced' } });
  await mount({ binding: read, gitStatus });
  const command = registeredCommands().find((item) => item.title === messages.Meetings.gitHistory);
  expect(command).toBeDefined();
  await act(async () => command?.run());
  expect(dialog().querySelector('[role=alert]')?.textContent).toContain(messages.Git.unavailable);
  await click(messages.Git.refresh);
  expect(dialog().textContent).toContain(messages.Meetings.gitUnlinked);
  await click(messages.Git.refresh);
  expect(dialog().textContent).toContain(messages.Sessions.agentFolderMissing);
  await click(messages.Git.refresh);
  expect(dialog().textContent).toContain(messages.Meetings.gitNotRepository);
  expect(gitStatus).not.toHaveBeenCalled();
  await click(messages.Git.refresh);
  expect(dialog().textContent).toContain(messages.Git.unavailable);
  expect(dialog().textContent).not.toContain('notes.txt');
  await click(messages.Git.refresh);
  expect(dialog().textContent).toContain('notes.txt');
});

it('keeps project Git actions out of the browser demo', async () => {
  expect(await mount({}, 'browser')).toBeUndefined();
  expect(registeredCommands().some((item) => item.title === messages.Meetings.gitHistory)).toBe(
    false,
  );
});
