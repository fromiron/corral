// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { PullRequestView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { registeredCommands } from '../../commandRegistry.ts';
import { useBriefReading, useHeldBrief } from '../briefReading.ts';
import { checkStanding } from '../briefStanding.ts';
import { SessionListUpdates } from '../useConversationSignals.ts';
import { CHECKS_CHANGED, WORKSPACE_CHANGED } from '../workspaceEvents.ts';
import { DETAILS_COMMAND, SessionDetailsCard } from './SessionDetailsCard.tsx';

import { useSessionLinks } from './WorkEntry.tsx';

function Details(props: Omit<React.ComponentProps<typeof SessionDetailsCard>, 'links'>) {
  const links = useSessionLinks(props.sessionId, props.version);
  return <SessionDetailsCard {...props} links={links} />;
}

Element.prototype.getAnimations ??= () => [];
const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('use-intl', () => {
  const say = (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join(',')})` : `${namespace}.${key}`;
  return {
    useLocale: () => 'en',
    useTranslations: (namespace: string) =>
      Object.assign(say(namespace), {
        rich: (key: string, values: Record<string, unknown>) =>
          say(namespace)(
            key,
            Object.fromEntries(
              Object.entries(values).filter(([, value]) => typeof value !== 'function'),
            ),
          ),
      }),
    useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
  };
});
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    search,
    params,
  }: {
    children?: React.ReactNode;
    search?: unknown;
    params?: { sessionId: string };
  }) => (
    <a href={params?.sessionId ?? '/'} data-search={JSON.stringify(search)}>
      {children}
    </a>
  ),
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};

const PR_HEAD = 'c'.repeat(40);
const seen = { head: PR_HEAD, observedAt: '2026-12-07T09:30:00.000Z', wakes: [] };
const open: PullRequestView = {
  kind: 'open',
  branch: 'corral/fix-abc123',
  base: 'main',
  push: false,
  pr: {
    number: 12,
    url: 'https://github.com/acme/widgets/pull/12',
    title: 'Fix the login check',
    state: 'open',
    isDraft: false,
    checks: { passed: 3, failed: 0, pending: 0 },
    review: null,
    conflicting: false,
    headSha: PR_HEAD,
    baseRefName: 'main',
    headRefName: 'corral/fix-abc123',
  },
  ...seen,
};

async function render(
  view: PullRequestView,
  extra: Record<string, unknown> = {},
  {
    mode = 'copy',
    childCount = 1,
    waiting = false,
    changes,
  }: {
    mode?: 'copy' | 'direct';
    childCount?: number;
    waiting?: boolean;
    changes?: React.ReactNode;
  } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const pullRequestPassive = vi.fn(async (_sessionId: string): Promise<PullRequestView> => view);
  const pullRequest = vi.fn(async (_sessionId: string, _remote: boolean) => view);
  fixture.services = { workspaces: { pullRequestPassive, pullRequest, ...extra } };
  const container = document.createElement('div');
  // The title menu its command is in: the page's own, outside the card.
  const menu = document.createElement('button');
  menu.setAttribute('data-title-menu', '');
  document.body.append(menu, container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    menu.remove();
  });
  const onOpen = vi.fn();
  const draw = async (width: number, sessionId = 's1') => {
    await act(async () =>
      root.render(
        <SessionListUpdates.Provider
          value={{
            sessions: [
              { sessionId: 'parent', title: 'Parent conversation' },
              ...Array.from({ length: childCount }, (_, index) => ({
                sessionId: index ? `child-${index}` : 'child',
                hasContent: true,
                parentSessionId: 's1',
                title: `Child conversation ${index + 1}`,
              })),
            ] as never,
            runs: [{ sessionId: 'child', status: 'running' }] as never,
          }}
        >
          {changes}
          <Details
            sessionId={sessionId}
            waiting={waiting}
            projectId="p1"
            folder="widgets"
            mode={mode}
            workArea={width}
            panelOpen={false}
            version=""
            onOpen={onOpen}
          />
        </SessionListUpdates.Provider>,
      ),
    );
    await settle();
  };
  await draw(1200);
  await settle();
  const card = () => document.querySelector<HTMLElement>('[data-session-details]');
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    );
  const reveal = async () => {
    await act(async () =>
      registeredCommands()
        .find(({ id }) => id === DETAILS_COMMAND)
        ?.run(),
    );
    await settle();
  };
  return {
    container,
    card,
    menu,
    draw,
    onOpen,
    button,
    reveal,
    pullRequestPassive,
    pullRequest,
  };
}

it('reads the PR without acknowledging it and shows the branch and PR number', async () => {
  const f = await render(open);
  expect(f.pullRequestPassive.mock.calls).toEqual([['s1']]);
  expect(f.pullRequest).not.toHaveBeenCalled();
  await f.reveal();
  expect(f.card()?.textContent).toContain('corral/fix-abc123');
  expect(f.card()?.querySelector('[data-branch-tail]')?.textContent).toBe('-abc123');
  expect(f.card()?.textContent).toContain('#12');
  expect(!!f.card()?.querySelector('[data-provenance="stale"]')).toBe(false);
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settle();
  expect(f.pullRequestPassive).toHaveBeenCalledTimes(2);
  expect(f.pullRequest).not.toHaveBeenCalled();
});

it('marks the linked PR stale when the copy moved past the PR head', async () => {
  const f = await render({ ...open, head: 'd'.repeat(40) });
  await f.reveal();
  const stale = document.querySelector<HTMLElement>('[data-provenance="stale"]');
  expect(stale?.textContent).toContain('Provenance.stale · ccccccc → ddddddd');
  const pr = [...f.card()!.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Fix the login check'),
  );
  await act(async () => pr?.click());
  expect(f.onOpen).toHaveBeenCalledWith({ panel: 'pr', repository: 'acme/widgets', pr: 12 });
});

const unopened: PullRequestView = {
  kind: 'none',
  branch: 'corral/fix-abc123',
  base: 'main',
  action: 'open',
  previous: null,
  ...seen,
};
const pullRequestDraft = () =>
  vi.fn(async () => ({
    title: 'Fix the login check',
    body: '',
    head: { branch: 'corral/fix-abc123', commit: PR_HEAD },
    base: 'main',
    source: 'commits',
  }));

const pickMain = async () => {
  await act(async () => document.getElementById('pull-request-base')?.click());
  await settle();
  const main = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
    node.textContent?.startsWith('main'),
  );
  await act(async () => main?.click());
  await settle();
};

const send = async (f: Awaited<ReturnType<typeof render>>) => {
  await f.reveal();
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pickMain();
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
};
const alert = () => document.querySelector('[role="alert"]')?.textContent;
const closed = () =>
  document
    .querySelector('input[name="pull-request-title"]')
    ?.closest('[role="dialog"]')
    ?.hasAttribute('data-closed') ?? true;

it('opens the Changes tab and the same PR dialog from its popover', async () => {
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft() });
  await f.reveal();
  expect(f.card()?.textContent).not.toContain('#');
  await act(async () => f.button('PullRequests.work.openChanges')?.click());
  expect(f.onOpen).toHaveBeenCalledWith({ panel: 'git' });
  await f.reveal();
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  await pickMain();
  expect(document.querySelector<HTMLInputElement>('input[name="pull-request-title"]')?.value).toBe(
    'Fix the login check',
  );
});

it('offers the same base choices as the Changes tab in the dialog it opens', async () => {
  const f = await render(
    {
      ...unopened,
      baseOptions: [
        { branch: 'main', parent: null },
        { branch: 'corral/parent', parent: { sessionId: 'parent', title: 'Rework sign-in' } },
      ],
    } as PullRequestView,
    { pullRequestDraft: pullRequestDraft() },
  );
  await f.reveal();
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  expect(document.querySelector('#pull-request-base')).not.toBeNull();
});

it('reads the branch’s PR from GitHub once the PR is sent, so the watch starts', async () => {
  const openPullRequest = vi.fn(async () => ({ pr: open.kind === 'open' ? open.pr : null }));
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  f.pullRequest.mockResolvedValue(open);
  await f.reveal();
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pickMain();
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
  expect(openPullRequest).toHaveBeenCalledTimes(1);
  expect(f.pullRequest.mock.calls).toEqual([['s1', true]]);
  expect(closed()).toBe(true);
});

it('settles an unknown outcome by reading the branch, and lets the person send again when no PR is there', async () => {
  const openPullRequest = vi.fn(async () => {
    throw Object.assign(new Error('gh did not finish'), { code: 'REQUEST_OUTCOME_UNKNOWN' });
  });
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  await f.reveal();
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pickMain();
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
  expect(f.pullRequest.mock.calls).toEqual([['s1', true]]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'PullRequests.dialog.unconfirmed',
  );
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
  f.pullRequest.mockResolvedValue(open);
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
  expect(closed()).toBe(true);
});

it('settles a lost response by reading the branch, as it does an unknown outcome', async () => {
  const openPullRequest = vi.fn(async () => {
    throw new TypeError('Failed to fetch');
  });
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  f.pullRequest.mockResolvedValue(open);
  await send(f);
  expect(f.pullRequest.mock.calls).toEqual([['s1', true]]);
  expect(closed()).toBe(true);
});

it('settles a server answer that carries no rejection code by reading the branch', async () => {
  const openPullRequest = vi.fn(async () => {
    throw new ApiError(502, 'UNKNOWN', 'Bad Gateway');
  });
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  f.pullRequest.mockResolvedValue(open);
  await send(f);
  expect(f.pullRequest.mock.calls).toEqual([['s1', true]]);
  expect(closed()).toBe(true);
});

it('never says no PR is there when the check after an unknown outcome answers for another branch or none', async () => {
  const openPullRequest = vi.fn(async () => {
    throw Object.assign(new Error('gh did not finish'), { code: 'REQUEST_OUTCOME_UNKNOWN' });
  });
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  f.pullRequest.mockResolvedValue({ ...unopened, branch: 'corral/other' } as PullRequestView);
  await send(f);
  expect(alert()).toBe('PullRequests.dialog.elsewhere(corral/fix-abc123)');
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  f.pullRequest.mockResolvedValue({ kind: 'hidden', reason: 'detached' });
  await act(async () => f.button('PullRequests.dialog.readAgain')?.click());
  await settle();
  expect(alert()).toBe('PullRequests.dialog.elsewhere(corral/fix-abc123)');
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  f.pullRequest.mockResolvedValue(unopened);
  await act(async () => f.button('PullRequests.dialog.readAgain')?.click());
  await settle();
  expect(alert()).toBe('PullRequests.dialog.unconfirmed');
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
  expect(openPullRequest).toHaveBeenCalledTimes(1);
});

it('stays open and offers another read when the PR opened but could not be read back', async () => {
  const openPullRequest = vi.fn(async () => ({ pr: open.kind === 'open' ? open.pr : null }));
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  f.pullRequest.mockRejectedValue(new TypeError('Failed to fetch'));
  await send(f);
  expect(closed()).toBe(false);
  expect(alert()).toBe('PullRequests.dialog.openedUnread');
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  f.pullRequest.mockResolvedValue({ kind: 'read_failed', branch: 'corral/fix-abc123' });
  await act(async () => f.button('PullRequests.dialog.readAgain')?.click());
  await settle();
  expect(alert()).toBe('PullRequests.dialog.openedUnread');
  f.pullRequest.mockResolvedValue(open);
  await act(async () => f.button('PullRequests.dialog.readAgain')?.click());
  await settle();
  expect(f.pullRequest).toHaveBeenCalledTimes(3);
  expect(openPullRequest).toHaveBeenCalledTimes(1);
  expect(closed()).toBe(true);
});

it('says GitHub could not be read, never that no PR is there, when the check after an unknown outcome fails', async () => {
  const openPullRequest = vi.fn(async () => {
    throw Object.assign(new Error('gh did not finish'), { code: 'REQUEST_OUTCOME_UNKNOWN' });
  });
  const f = await render(unopened, { pullRequestDraft: pullRequestDraft(), openPullRequest });
  f.pullRequest.mockResolvedValue({ kind: 'read_failed', branch: 'corral/fix-abc123' });
  await send(f);
  expect(alert()).toBe('PullRequests.dialog.unread');
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  f.pullRequest.mockResolvedValue(unopened);
  await act(async () => f.button('PullRequests.dialog.readAgain')?.click());
  await settle();
  expect(alert()).toBe('PullRequests.dialog.unconfirmed');
  expect(f.button('PullRequests.dialog.readAgain')).toBeUndefined();
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
  expect(openPullRequest).toHaveBeenCalledTimes(1);
});

it('offers a retry when the server could not read the copy’s branch at all', async () => {
  const f = await render({ kind: 'read_failed' });
  await f.reveal();
  expect(document.body.textContent).toContain('PullRequests.readFailed');
  f.pullRequestPassive.mockResolvedValue(open);
  await act(async () => f.button('PullRequests.retry')?.click());
  await settle();
  expect(f.card()?.textContent).toContain('#12');
});

it('says the PR could not be read instead of keeping the last branch and PR', async () => {
  const f = await render(open);
  await f.reveal();
  expect(f.card()?.textContent).toContain('#12');
  f.pullRequestPassive.mockRejectedValue(new Error('offline'));
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settle();
  expect(f.card()?.textContent).not.toContain('corral/fix-abc123');
  expect(f.card()?.textContent).not.toContain('#12');
  expect(document.body.textContent).toContain('PullRequests.readFailed');
  expect(document.querySelector('a[href="https://github.com/acme/widgets/pull/12"]')).toBeNull();
  f.pullRequestPassive.mockResolvedValue(open);
  await act(async () => f.button('PullRequests.retry')?.click());
  await settle();
  expect(f.card()?.textContent).toContain('#12');
});

it('omits detached branch controls and explains a missing GitHub CLI', async () => {
  const detached = await render({ kind: 'hidden', reason: 'detached' });
  await detached.reveal();
  expect(detached.card()?.querySelector('[data-branch-tail]')).toBeNull();
  await detached.reveal();
  const f = await render({ kind: 'gh_missing', branch: 'corral/fix-abc123' });
  await f.reveal();
  expect(f.card()?.textContent).toContain('corral/fix-abc123');
  expect(document.body.textContent).toContain('PullRequests.ghMissing');
});

it('skips shipping and empty sub-sessions when working directly in the project', async () => {
  const gitStatus = vi.fn().mockRejectedValue(new Error('no worktree'));
  const f = await render(
    open,
    { gitStatus, gitShipProgress: vi.fn() },
    { mode: 'direct', childCount: 0 },
  );
  await f.reveal();
  expect(f.card()?.textContent).toContain('SessionDetails.direct');
  expect(gitStatus).not.toHaveBeenCalled();
  expect(f.card()?.textContent).not.toContain('Git.unavailable');
  expect(f.card()?.textContent).not.toContain('SessionDetails.children');
});

it('expands and folds the sub-session list while keeping the full count', async () => {
  const f = await render(open, {}, { childCount: 2 });
  await f.reveal();
  expect(f.card()?.textContent).toContain('SessionDetails.children2');
  expect(f.card()?.textContent).not.toContain('Child conversation 2');
  await act(async () => f.button('SessionDetails.more')?.click());
  expect(f.card()?.textContent).toContain('Child conversation 2');
  await act(async () => f.button('SessionDetails.less')?.click());
  expect(f.card()?.textContent).not.toContain('Child conversation 2');
});

it('shows staged shipping in the session details popover without running it on open', async () => {
  const target = {
    kind: 'session',
    hostId: 'host',
    projectId: 'project',
    bindingId: 'binding',
    sessionId: 's1',
    copyGeneration: 1,
  };
  const change = vi.fn();
  const gitStatus = vi.fn(async () => ({
    target,
    head: { branch: unopened.branch, oid: PR_HEAD, upstream: null },
    indexHash: 'd'.repeat(64),
    remotes: ['origin'],
    pushRemotes: [{ remote: 'origin', defaultBranch: 'main', firstPushCommitCount: 1 }],
    entries: [{ kind: 'ordinary', path: 'to-ship.ts', indexStatus: 'M', worktreeStatus: '.' }],
  }));
  const f = await render(unopened, {
    gitStatus,
    gitChange: change,
    gitShipProgress: vi.fn(),
    projectGitAuthor: async () => ({
      source: 'git',
      author: { name: 'Pat', email: 'pat@example.test' },
    }),
  });
  expect(gitStatus).not.toHaveBeenCalled();
  await f.reveal();
  await vi.waitFor(() => expect(document.body.textContent).toContain('to-ship.ts'));
  expect(f.button('Git.ship.commitPushPr')).toBeDefined();
  expect(change).not.toHaveBeenCalled();
});

it('shows the workspace, latest evidence, Git, and children only, then routes Brief to the linked PR', async () => {
  const f = await render(open, {
    proofBrief: async () => ({
      overallProvenance: { kind: 'observed', tree: PR_HEAD },
      latestVerdict: 'pass',
      checksCompare: {
        rows: [
          {
            commandId: 'a',
            head: { verdict: 'pass', provenance: { kind: 'observed', tree: PR_HEAD } },
          },
          {
            commandId: 'b',
            head: { verdict: 'fail', provenance: { kind: 'observed', tree: PR_HEAD } },
          },
          {
            commandId: 'c',
            head: { verdict: 'fail', provenance: { kind: 'observed', tree: PR_HEAD } },
          },
        ],
      },
      visualCompare: { pairs: [{}] },
    }),
    verifications: async () => [{ commandId: 'c', state: 'running', tree: PR_HEAD }],
  });
  await f.reveal();
  const card = f.card()!;
  for (const text of [
    'widgets',
    'SessionDetails.copy',
    'ccccccc',
    'SessionDetails.pass',
    'SessionDetails.checks(1,1,1)',
    'SessionDetails.captured',
    'Fix the login check',
    'PullRequests.checksPassed',
    'Child conversation',
  ])
    expect(card.textContent).toContain(text);
  expect(card.textContent).not.toContain('Parent conversation');
  expect(
    card.querySelector('a[href="child"] [role="img"]')?.getAttribute('aria-label'),
  ).toBeTruthy();
  await act(async () => card.querySelector<HTMLButtonElement>('[data-details-brief]')?.click());
  expect(f.onOpen).toHaveBeenCalledWith({
    panel: 'pr',
    repository: 'acme/widgets',
    pr: 12,
    prView: 'brief',
  });
});

const reviewed = {
  baseTree: 'b'.repeat(40),
  headTree: PR_HEAD,
  overallProvenance: { kind: 'agent_summary' },
  latestVerdict: 'pass',
  checksCompare: { rows: [] },
  visualCompare: { pairs: [{}] },
};
const accepted = { from: reviewed.baseTree, to: PR_HEAD, decision: 'approved', stale: false };

it.each(['poll', 'retry', 'notification'])(
  'refreshes the shared Brief after a manual recheck finishes via %s',
  async (via) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let running = true;
    const verifications = vi.fn(async () => [
      { verificationId: 'recheck', commandId: 'unit', state: running ? 'running' : 'failed' },
    ]);
    const proofBrief = vi.fn(async () => ({
      ...reviewed,
      checksCompare: {
        provenance: reviewed.overallProvenance,
        rows: [
          {
            commandId: 'unit',
            name: 'Unit',
            head: { verdict: running ? 'pass' : 'fail', provenance: { kind: 'observed' } },
          },
        ],
      },
    }));
    function Changes() {
      const { read } = useBriefReading('s1', '', true, 0);
      const held = useHeldBrief('s1', '');
      return (
        <output>
          {read.value && checkStanding(read.value).state}/{held && checkStanding(held).state}
        </output>
      );
    }
    try {
      const f = await render(open, { proofBrief, verifications }, { changes: <Changes /> });
      const standings = () => f.container.querySelector('output')?.textContent;
      expect(standings()).toBe('pass/pass');
      await f.reveal();
      expect(f.card()?.textContent).toContain('SessionDetails.checks(0,0,1)');
      expect(standings()).toBe('pass/');
      if (via === 'retry') {
        verifications.mockRejectedValueOnce(new Error('offline'));
        await act(async () => vi.advanceTimersByTimeAsync(5_000));
        expect(f.card()?.textContent).toContain('SessionDetails.checksFailed');
      }
      running = false;
      if (via === 'retry') await act(async () => f.button('PullRequests.retry')?.click());
      else if (via === 'notification')
        await act(async () => window.dispatchEvent(new Event(CHECKS_CHANGED)));
      else await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(f.card()?.textContent).toContain('RunResult.checks.fail(1)');
      expect(standings()).toBe('fail/fail');
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(verifications).toHaveBeenCalledTimes(via === 'retry' ? 3 : 2);
      expect(proofBrief.mock.calls).toEqual([
        ['s1', 'en', { readOnly: true }],
        ['s1', 'en', { readOnly: true }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  ['awaiting a response', [], 'waiting'],
  [
    'changes requested',
    [{ ...accepted, decision: 'changes_requested' }, accepted],
    'changesRequested',
  ],
  ['approved', [accepted], 'approved'],
  ['an earlier generation', [{ ...accepted, stale: true }], 'earlierDecision'],
  ['a different head', [{ ...accepted, to: 'a'.repeat(40) }], 'earlierDecision'],
  ['a different base', [{ ...accepted, from: PR_HEAD }], 'earlierDecision'],
] as const)(
  'separates an agent pass from a user decision on %s',
  async (_, decisions, expected) => {
    const f = await render(
      open,
      {
        proofBrief: async () => reviewed,
        decisions: async () => decisions,
        verifications: async () => [],
      },
      { waiting: !decisions.length },
    );
    await f.reveal();
    const text = f.card()!.textContent;
    expect(text).toContain('SessionDetails.pass');
    expect(text).toContain('SessionDetails.' + expected);
    if (expected !== 'approved') expect(text).not.toContain('SessionDetails.approved');
  },
);

it('keeps the brief during a failed checks read and retries just the checks', async () => {
  const proofBrief = vi.fn(async () => reviewed);
  const verifications = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
  const f = await render(open, { proofBrief, verifications, decisions: async () => [accepted] });
  await f.reveal();
  expect(f.card()?.textContent).toContain('SessionDetails.checksFailed');
  expect(f.card()?.textContent).toContain('SessionDetails.captured');
  expect(f.card()?.textContent).toContain('SessionDetails.approved');
  expect(f.card()?.textContent).not.toMatch(/briefFailed|unobserved|checks\(/);
  await act(async () => f.button('PullRequests.retry')?.click());
  await settle();
  expect(f.card()?.textContent).toContain('RunVerdict.unconfigured');
  expect(f.card()?.textContent).not.toContain('SessionDetails.checks(0,0,0)');
  expect(f.card()?.textContent).not.toContain('SessionDetails.checksFailed');
  expect(proofBrief).toHaveBeenCalledTimes(1);
});

it('shows live checks while the brief is pending or unavailable without confirming an approval', async () => {
  const brief = Promise.withResolvers<unknown>();
  const f = await render(open, {
    proofBrief: () => brief.promise,
    verifications: async () => [
      { state: 'running', commandId: 'a' },
      { state: 'running', commandId: 'b', stale: true },
    ],
    decisions: async () => [accepted],
  });
  await f.reveal();
  expect(f.card()?.textContent).toContain('SessionDetails.running(1)');
  await act(async () => brief.reject(new Error('brief unavailable')));
  expect(f.card()?.textContent).toContain('SessionDetails.briefFailed');
  expect(f.card()?.textContent).toContain('SessionDetails.running(1)');
  expect(f.card()?.textContent).not.toMatch(/unobserved|approved|earlierDecision|checksFailed/);
});

it('distinguishes unavailable reads from a successful brief without evidence', async () => {
  const offline = async () => {
    throw new Error('offline');
  };
  const f = await render(open, { proofBrief: offline, verifications: offline, decisions: offline });
  await f.reveal();
  for (const key of ['briefFailed', 'checksFailed', 'decisionsFailed'])
    expect(f.card()?.textContent).toContain('SessionDetails.' + key);
  expect(f.card()?.textContent).not.toContain('SessionDetails.unobserved');
  await f.reveal();
  const empty = await render(open, {
    proofBrief: async () => ({
      ...reviewed,
      latestVerdict: null,
      overallProvenance: { kind: 'unavailable' },
      visualCompare: { pairs: [] },
    }),
    verifications: async () => [],
    decisions: async () => [],
  });
  await empty.reveal();
  expect(empty.card()?.textContent).toContain('SessionDetails.unobserved');
  expect(empty.card()?.textContent).not.toMatch(/Failed|waiting|approved|earlierDecision/);
});

it('never reuses an approval while a replacement decision read is pending or failed', async () => {
  const next = Promise.withResolvers<unknown>();
  const decisions = vi.fn().mockResolvedValueOnce([accepted]).mockReturnValue(next.promise);
  const f = await render(open, {
    proofBrief: async () => reviewed,
    verifications: async () => [],
    decisions,
  });
  await f.reveal();
  expect(f.card()?.textContent).toContain('SessionDetails.approved');
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  expect(f.card()?.textContent).not.toContain('SessionDetails.approved');
  await act(async () => next.reject(new Error('offline')));
  expect(f.card()?.textContent).toContain('SessionDetails.decisionsFailed');
  expect(f.card()?.textContent).not.toContain('SessionDetails.approved');
});

it('routes unlinked evidence to Changes Brief and branch switching to Git', async () => {
  const f = await render(unopened);
  await f.reveal();
  await act(async () =>
    f.card()?.querySelector<HTMLButtonElement>('[data-details-brief]')?.click(),
  );
  expect(f.onOpen).toHaveBeenCalledWith({ panel: 'changes', brief: true });
  await f.reveal();
  await act(async () =>
    f
      .card()
      ?.querySelector('button[aria-label="corral/fix-abc123"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
  );
  expect(f.onOpen).toHaveBeenLastCalledWith({ panel: 'git' });
});

const chooseBrief = (f: Awaited<ReturnType<typeof render>>) =>
  act(async () => f.card()!.querySelector<HTMLButtonElement>('[data-details-brief]')!.click());

it.each([open, unopened])(
  'waits for an outstanding $kind PR lookup and routes once',
  async (view) => {
    const request = Promise.withResolvers<PullRequestView>();
    const f = await render(view, { pullRequestPassive: () => request.promise });
    await f.reveal();
    await chooseBrief(f);
    expect(f.onOpen).not.toHaveBeenCalled();
    expect(f.card()?.textContent).toContain('SessionDetails.checkingPr');
    await chooseBrief(f);
    await act(async () => request.resolve(view));
    expect(f.onOpen).toHaveBeenCalledTimes(1);
    expect(f.onOpen).toHaveBeenCalledWith(
      view.kind === 'open'
        ? { panel: 'pr', repository: 'acme/widgets', pr: 12, prView: 'brief' }
        : { panel: 'changes', brief: true },
    );
  },
);

it('offers to retry a failed lookup without guessing where the brief belongs', async () => {
  const request = Promise.withResolvers<PullRequestView>();
  const pullRequestPassive = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(open);
  const f = await render(open, { pullRequestPassive });
  await f.reveal();
  await chooseBrief(f);
  await act(async () => request.reject(new Error('offline')));
  expect(f.onOpen).not.toHaveBeenCalled();
  expect(f.card()?.textContent).toContain('SessionDetails.retryBrief');
  await act(async () => f.button('SessionDetails.retryBrief')?.click());
  await settle();
  expect(f.onOpen).toHaveBeenCalledWith({
    panel: 'pr',
    repository: 'acme/widgets',
    pr: 12,
    prView: 'brief',
  });
});

it('lets a user choose local evidence after a PR read failure without implying the PR is absent', async () => {
  const f = await render({ kind: 'read_failed' });
  await f.reveal();
  const local = f.button('SessionDetails.localBrief');
  expect(local).toBeDefined();
  await act(async () => local?.click());
  expect(f.onOpen).toHaveBeenCalledExactlyOnceWith({ panel: 'changes', brief: true });
  expect(f.pullRequestPassive).toHaveBeenCalledTimes(1);
});

it.each(['dismiss', 'navigate'])('cancels the requested brief on %s', async (action) => {
  const request = Promise.withResolvers<PullRequestView>();
  const f = await render(open, {
    pullRequestPassive: (id: string) => (id === 's1' ? request.promise : Promise.resolve(unopened)),
  });
  await f.reveal();
  await chooseBrief(f);
  if (action === 'dismiss') {
    await f.reveal();
    await f.reveal();
  } else await f.draw(1200, 's2');
  await act(async () => request.resolve(open));
  await settle();
  expect(f.onOpen).not.toHaveBeenCalled();
});

it('returns focus to the title menu when an inline row disappears or the popup closes', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 1400, 600),
  );
  const f = await render(unopened);
  await f.draw(1304);
  expect(f.card()).not.toBeNull();
  f.card()!.querySelector('button')!.focus();
  await f.reveal();
  expect(f.card()).toBeNull();
  expect(document.activeElement).toBe(f.menu);
  await f.reveal();
  f.card()!.querySelector('button')!.focus();
  await f.draw(1303);
  expect(document.activeElement).toBe(f.menu);
  await f.reveal();
  await act(async () => {
    f.card()!.querySelector('button')!.focus();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  await settle();
  await vi.waitFor(() => expect(f.card()).toBeNull());
  expect(document.activeElement).toBe(f.menu);
  await f.draw(1304);
  expect(f.card()).not.toBeNull();
  expect(document.activeElement).toBe(f.menu);
});
