// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import type {
  PullRequestCommentWatch,
  PullRequestView,
  PullRequestWakeEvent,
  SetPullRequestWatch,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionChangesPanel } from './SessionChangesPanel.tsx';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

// docs/specs/features/pull-requests.md: the PR row under the Changes head, when it reads GitHub,
// and the dialog that pushes and opens.

Element.prototype.getAnimations ??= () => [];
const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  gitPanel: null as { revealBranch?: number } | null,
  navigate: vi.fn(),
}));
vi.mock('use-intl', () => {
  const say = (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join(',')})` : `${namespace}.${key}`;
  return {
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
    useNow: () => new Date('2026-12-07T12:00:00.000Z'),
  };
});
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../router.tsx', () => ({ reviewRoute: {} }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => fixture.navigate,
  useRouterState: ({ select }: { select: (state: { location: { href: string } }) => string }) =>
    select({ location: { href: '/sessions/s1' } }),
}));
vi.mock('./documents/store.ts', () => ({
  documentStore: () => ({ getState: () => ({ documents: {} }) }),
}));
vi.mock('../pages/FilesViews.tsx', () => ({
  WorkingCopyPanel: () => null,
  useBinding: () => ({ binding: null }),
}));
vi.mock('./CheckpointPanel.tsx', () => ({ CheckpointPanel: () => null }));
vi.mock('./GitPanel.tsx', () => ({
  GitPanel: (props: { revealBranch?: number }) => {
    fixture.gitPanel = props;
    return null;
  },
}));
vi.mock('../pages/changes/ReviewPage.tsx', () => ({
  ReviewContent: () => null,
  Checks: () => null,
  ProofBriefPanel: () => null,
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  fixture.gitPanel = null;
  fixture.navigate.mockClear();
  vi.unstubAllGlobals();
});
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};

async function render(
  view: PullRequestView,
  extra: Record<string, unknown> = {},
  {
    session: own = {},
    automation,
    terminals,
  }: { session?: Partial<WorkSession>; automation?: unknown; terminals?: unknown } = {},
) {
  const session = { sessionId: 's1', projectId: 'project', ...own } as WorkSession;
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
  const pullRequest = vi.fn(async (_sessionId: string, _remote: boolean) => view);
  fixture.services = {
    mode: 'server',
    workspaces: {
      worktree: vi.fn(async () => ({ copyGeneration: 1, missing: false })),
      gitStatus: vi.fn(async () => ({
        target: { kind: 'session', hostId: 'h', sessionId: 's1', copyGeneration: 1 },
        head: { branch: 'corral/fix-abc123', oid: 'a'.repeat(40) },
        indexHash: 'b'.repeat(64),
      })),
      parentMerge: vi.fn(async () => null),
      checkPullRequestPush: vi.fn(async () => ({ ok: true })),
      pullRequest,
      ...extra,
    },
    ...(automation ? { automation } : {}),
    ...(terminals ? { terminals } : {}),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const onViewChange = vi.fn();
  await act(async () =>
    root.render(
      <SessionChangesPanel
        session={session}
        onReviewChange={() => {}}
        onViewChange={onViewChange}
      />,
    ),
  );
  await settle();
  const row = () => container.querySelector<HTMLElement>('[data-pull-request-row]');
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    );
  const show = async (visible: boolean) => {
    await act(async () =>
      root.render(
        <SessionChangesPanel
          session={session}
          visible={visible}
          onReviewChange={() => {}}
          onViewChange={onViewChange}
        />,
      ),
    );
    await settle();
  };
  return { container, pullRequest, onViewChange, row, button, show };
}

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
    title: 'Fix',
    state: 'open',
    isDraft: false,
    checks: { passed: 3, failed: 1, pending: 0 },
    review: 'changes_requested',
    conflicting: false,
    headSha: PR_HEAD,
    baseRefName: 'main',
    headRefName: 'corral/fix-abc123',
  },
  ...seen,
};

it('shows an open PR with its checks, review and a link that opens GitHub in a new window', async () => {
  const f = await render(open);
  expect(f.row()?.textContent).toContain('PullRequests.number(12)');
  expect(f.row()?.textContent).toContain('PullRequests.state.open');
  expect(f.row()?.textContent).toContain('PullRequests.checksFailed(1)');
  expect(f.row()?.textContent).toContain('PullRequests.review.changes_requested');
  const link = f.row()?.querySelector('a[target="_blank"]');
  expect(link?.getAttribute('href')).toBe('https://github.com/acme/widgets/pull/12');
  expect(link?.getAttribute('rel')).toContain('noopener');
});

it('has no row when there is nothing to show, and names a missing gh once', async () => {
  expect((await render({ kind: 'hidden', reason: 'nothing_to_open' })).row()).toBeNull();
  expect((await render({ kind: 'gh_missing' })).row()?.textContent).toBe('PullRequests.ghMissing');
});

it('opens an addressed login shell from the signed-out conversation with a working copy', async () => {
  const target = {
    hostId: 'h',
    projectId: 'project',
    sessionId: 's1',
    bindingId: 'binding',
    copyGeneration: 1,
  };
  const terminals = {
    list: vi.fn(async () => ({
      target,
      available: true,
      terminals: [],
      shells: [{ id: 'bash', label: 'Bash' }],
    })),
    create: vi.fn(async () => ({
      terminalId: 'terminal_login',
      target,
      state: 'starting',
      generation: 'p',
      controller: null,
    })),
  };
  const signedOut = { kind: 'gh_signed_out' } as const;
  const f = await render(signedOut, {}, { terminals });
  expect(f.row()?.textContent).toContain('PullRequests.ghSignedOut(gh auth login)');
  const action = f.button('PullRequests.terminalLogin');
  expect(action).toBeDefined();
  await act(async () => action?.click());
  expect(terminals.create).toHaveBeenCalledTimes(1);
  expect(fixture.navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      params: { sessionId: 's1' },
      search: { panel: 'terminal', terminal: 'terminal_login' },
    }),
  );
  const withoutCopy = await render(signedOut, { worktree: async () => null }, { terminals });
  expect(withoutCopy.row()).toBeNull();
  expect(terminals.create).toHaveBeenCalledTimes(1);
});

it('reads GitHub when the tab shows and only the copy after a Git change', async () => {
  const f = await render(open);
  expect(f.pullRequest.mock.calls.map((call) => call[1])).toEqual([true]);
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settle();
  expect(f.pullRequest.mock.calls.map((call) => call[1])).toEqual([true, false]);
});

it('sends the person to the Git view when the remote branch differs', async () => {
  const f = await render({
    kind: 'none',
    branch: 'corral/fix-abc123',
    base: 'main',
    action: 'sync',
    previous: null,
    ...seen,
  });
  await act(async () => f.button('PullRequests.sync')?.click());
  expect(f.onViewChange).toHaveBeenCalledWith('git');
  expect(fixture.gitPanel?.revealBranch).toBe(1);
  await act(async () => f.button('PullRequests.sync')?.click());
  expect(fixture.gitPanel?.revealBranch).toBe(2);
});

it('offers the Git view for an open PR whose branch was rewritten, in its own session only', async () => {
  const own = await render({ ...open, sync: true } as PullRequestView);
  await act(async () => own.button('PullRequests.sync')?.click());
  expect(own.onViewChange).toHaveBeenCalledWith('git');
  const reviewing = await render(
    { ...reviewed(ORIGIN.headSha, false), sync: true } as PullRequestView,
    {},
    reviewSession,
  );
  expect(texts(reviewing.row())).not.toContain('PullRequests.sync');
});

it('drafts, pushes with the Git command and opens the PR at the drafted head', async () => {
  const head = { branch: 'corral/fix-abc123', commit: 'a'.repeat(40) };
  const signals: AbortSignal[] = [];
  const pullRequestDraft = vi.fn(async (_s: string, _r: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return {
      title: 'Fix the login check',
      body: '## Summary',
      head,
      base: 'main',
      repository: 'acme/widgets',
      mergeBase: null,
      source: 'model',
      blockDigest: 'd'.repeat(64),
    };
  });
  const gitChange = vi.fn(async (_s: string, command: { operationId: string }) => ({
    operationId: command.operationId,
    state: 'succeeded',
    result: { kind: 'applied' },
  }));
  const checkPullRequestPush = vi.fn(async () => ({ ok: true }));
  const gitStatus = vi.fn(async () => ({
    target: { kind: 'session', hostId: 'h', sessionId: 's1', copyGeneration: 1 },
    head: { branch: head.branch, oid: 'e'.repeat(40) },
    indexHash: 'b'.repeat(64),
  }));
  const openPullRequest = vi.fn(async () => ({ pr: open.kind === 'open' ? open.pr : null }));
  const f = await render(
    {
      kind: 'none',
      branch: head.branch,
      base: 'main',
      action: 'push_and_open',
      previous: null,
      ...seen,
    },
    { pullRequestDraft, gitChange, gitStatus, checkPullRequestPush, openPullRequest },
  );
  await act(async () => f.button('PullRequests.pushAndOpen')?.click());
  await settle();
  expect(pullRequestDraft).not.toHaveBeenCalled();
  expect(f.button('PullRequests.dialog.pushAndOpen')?.disabled).toBe(true);
  expect(document.querySelector<HTMLInputElement>('#pull-request-title')?.disabled).toBe(true);
  await pick('main');
  const title = document.querySelector<HTMLInputElement>('input[name="pull-request-title"]');
  expect(title?.value).toBe('Fix the login check');
  await act(async () => f.button('PullRequests.dialog.pushAndOpen')?.click());
  await settle();
  expect(checkPullRequestPush).toHaveBeenCalledWith('s1', {
    head,
    base: 'main',
    repository: 'acme/widgets',
    mergeBase: null,
  });
  expect(gitChange).toHaveBeenCalledWith(
    's1',
    expect.objectContaining({
      kind: 'push',
      remote: 'origin',
      branch: head.branch,
      expect: expect.objectContaining({ head: head.commit }),
    }),
  );
  expect(openPullRequest).toHaveBeenCalledWith(
    's1',
    expect.objectContaining({
      title: 'Fix the login check',
      body: '## Summary',
      head,
      blockDigest: 'd'.repeat(64),
    }),
  );
  expect(pullRequestDraft.mock.calls[0]?.[1]).toMatchObject({ via: 'dialog', base: 'main' });
  expect(f.pullRequest.mock.calls.at(-1)?.[1]).toBe(true);
  expect(signals[0]?.aborted).toBe(false);
});

it('stops the draft when the dialog closes before it arrives', async () => {
  const signals: AbortSignal[] = [];
  const pullRequestDraft = vi.fn(
    (_s: string, _r: unknown, signal: AbortSignal) =>
      new Promise(() => {
        signals.push(signal);
      }),
  );
  const f = await render(
    {
      kind: 'none',
      branch: 'corral/fix-abc123',
      base: 'main',
      action: 'open',
      previous: null,
      ...seen,
    },
    { pullRequestDraft },
  );
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pick('main');
  await act(async () => f.button('PullRequests.dialog.cancel')?.click());
  expect(signals[0]?.aborted).toBe(true);
});

it('reads GitHub again when the tab comes back on screen', async () => {
  const f = await render(open);
  await f.show(false);
  await f.show(true);
  expect(f.pullRequest.mock.calls.map((call) => call[1])).toEqual([true, true]);
});

it('after a lost push response, reads that push back by its ID instead of pushing again', async () => {
  const head = { branch: 'corral/fix-abc123', commit: 'a'.repeat(40) };
  const pullRequestDraft = vi.fn(async () => ({
    title: 'Fix',
    body: '',
    head,
    base: 'main',
    source: 'commits',
  }));
  const ids: string[] = [];
  const gitChange = vi.fn(async (_s: string, command: { operationId: string }) => {
    ids.push(command.operationId);
    throw new TypeError('Failed to fetch');
  });
  const gitOperation = vi.fn(async (_s: string, operationId: string) => ({
    operationId,
    state: 'succeeded',
    result: { kind: 'applied' },
  }));
  const openPullRequest = vi.fn(async () => ({ pr: open.kind === 'open' ? open.pr : null }));
  const f = await render(
    {
      kind: 'none',
      branch: head.branch,
      base: 'main',
      action: 'push_and_open',
      previous: null,
      ...seen,
    },
    { pullRequestDraft, gitChange, gitOperation, openPullRequest },
  );
  gitOperation.mockRejectedValueOnce(
    Object.assign(new Error('missing'), { code: 'TARGET_NOT_FOUND' }),
  );
  await act(async () => f.button('PullRequests.pushAndOpen')?.click());
  await settle();
  await pick('main');
  await act(async () => f.button('PullRequests.dialog.pushAndOpen')?.click());
  await settle();
  expect(openPullRequest).not.toHaveBeenCalled();
  await act(async () => f.button('PullRequests.dialog.pushAndOpen')?.click());
  await settle();
  expect(gitChange).toHaveBeenCalledTimes(1);
  expect(gitOperation.mock.calls.map((call) => call[1])).toEqual([ids[0], ids[0]]);
  expect(openPullRequest).toHaveBeenCalledTimes(1);
});

it('under StrictMode, the GitHub read that the first effect dropped is made again', async () => {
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
  const stale: PullRequestView = { kind: 'hidden', reason: 'nothing_to_open' };
  const pullRequest = vi.fn(async (_s: string, remote: boolean) => (remote ? open : stale));
  fixture.services = {
    mode: 'server',
    workspaces: {
      worktree: vi.fn(async () => ({ copyGeneration: 1, missing: false })),
      gitStatus: vi.fn(async () => null),
      parentMerge: vi.fn(async () => null),
      pullRequest,
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <StrictMode>
        <SessionChangesPanel
          session={{ sessionId: 's1', projectId: 'project' } as WorkSession}
          onReviewChange={() => {}}
        />
      </StrictMode>,
    ),
  );
  await settle();
  expect(pullRequest.mock.calls.at(-1)?.[1]).toBe(true);
  expect(container.querySelector('[data-pull-request-row]')?.textContent).toContain(
    'PullRequests.number(12)',
  );
});

const prHead = { branch: 'corral/fix-abc123', commit: 'a'.repeat(40) };
const PROOF_BODY = '## Summary\n\n- Fix the login check\n\n## Proof Brief\n\nRecorded by Corral';
const FINGERPRINT = 'f'.repeat(64);
const pair = (n: number, width: number, height: number, theme: 'light' | 'dark') => ({
  pairKey: `capture_b${n}/capture_h${n}`,
  scenarioId: 'login',
  scenarioRevision: 1,
  viewport: { width, height },
  theme,
  baseCaptureId: `capture_b${n}`,
  headCaptureId: `capture_h${n}`,
  pixelDiffRatio: null,
});
const proofImages = (extra: Record<string, unknown> = {}) => ({
  configured: true,
  destination: { repository: 'acme/widgets', branch: 'corral-proof-assets', visibility: 'public' },
  eligiblePairs: [pair(1, 1280, 800, 'light'), pair(2, 390, 844, 'dark')],
  stalePairCount: 0,
  unavailableReason: null,
  consentFingerprint: FINGERPRINT,
  ...extra,
});

async function openWithCaptures(
  images: Record<string, unknown> | undefined,
  openPullRequest = vi.fn(async () => ({ pr: open.kind === 'open' ? open.pr : null })),
) {
  const pullRequestDraft = vi.fn(async () => ({
    title: 'Fix',
    body: PROOF_BODY,
    head: prHead,
    base: 'main',
    mergeBase: 'b'.repeat(40),
    source: 'model',
    ...(images ? { proofImages: images } : {}),
  }));
  const f = await render(
    { kind: 'none', branch: prHead.branch, base: 'main', action: 'open', previous: null, ...seen },
    {
      pullRequestDraft,
      openPullRequest,
      proofCaptureImageUrl: (sessionId: string, captureId: string) =>
        `/api/v1/sessions/${sessionId}/proof-brief/captures/${captureId}/image`,
    },
  );
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pick('main');
  const captures = () => document.querySelector<HTMLElement>('[data-pull-request-captures]');
  const checkbox = () =>
    document.querySelector<HTMLElement>('[data-pull-request-captures] [role="checkbox"]');
  const alert = () => document.querySelector('[role="alert"]')?.textContent ?? '';
  const submit = async () => {
    await act(async () => f.button('PullRequests.dialog.open')?.click());
    await settle();
  };
  const toggle = async () => {
    await act(async () => checkbox()?.click());
  };
  const editBody = async (body: string) => {
    const node = document.querySelector<HTMLTextAreaElement>('#pull-request-body');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        node,
        body,
      );
      node?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const sent = () => (openPullRequest.mock.calls.at(-1) as unknown[] | undefined)?.[1];
  return { ...f, openPullRequest, captures, checkbox, alert, submit, toggle, editBody, sent };
}

it('shows each capture pair with its destination and uploads them by default with the exact consent', async () => {
  const f = await openWithCaptures(proofImages());
  const block = f.captures();
  expect(block?.dataset.pullRequestCaptures).toBe('ready');
  expect(block?.textContent).toContain(
    'PullRequestImages.destination(acme/widgets,corral-proof-assets)',
  );
  expect(block?.textContent).toContain('PullRequestImages.visibility.public');
  const strip = block?.querySelector<HTMLElement>('[data-capture-pairs]');
  expect(strip?.tagName).toBe('SECTION');
  expect(strip?.getAttribute('aria-label')).toBe('PullRequests.dialog.captures.pairs');
  expect(strip?.tabIndex).toBe(0);
  const images = [...(strip?.querySelectorAll('img') ?? [])];
  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    '/api/v1/sessions/s1/proof-brief/captures/capture_b1/image',
    '/api/v1/sessions/s1/proof-brief/captures/capture_h1/image',
    '/api/v1/sessions/s1/proof-brief/captures/capture_b2/image',
    '/api/v1/sessions/s1/proof-brief/captures/capture_h2/image',
  ]);
  expect(images[0]?.alt).toBe(
    'PullRequests.dialog.captures.alt(ProofBrief.visual.base,login,1280,800,ProofBrief.visual.themes.light)',
  );
  expect(images[3]?.alt).toBe(
    'PullRequests.dialog.captures.alt(ProofBrief.visual.head,login,390,844,ProofBrief.visual.themes.dark)',
  );
  expect(f.checkbox()?.getAttribute('aria-label')).toBe('PullRequests.dialog.captures.upload(2)');
  expect(f.checkbox()?.getAttribute('aria-checked')).toBe('true');
  await f.submit();
  expect(f.sent()).toEqual({
    operationId: expect.any(String),
    title: 'Fix',
    body: PROOF_BODY,
    head: prHead,
    base: 'main',
    mergeBase: 'b'.repeat(40),
    proofImages: {
      consentFingerprint: FINGERPRINT,
      pairCaptureIds: [
        ['capture_b1', 'capture_h1'],
        ['capture_b2', 'capture_h2'],
      ],
    },
  });
});

it('opens without the captures once the person clears the box', async () => {
  const f = await openWithCaptures(proofImages({ stalePairCount: 1 }));
  expect(f.captures()?.textContent).toContain('PullRequests.dialog.captures.stale(1)');
  await f.toggle();
  expect(f.checkbox()?.getAttribute('aria-checked')).toBe('false');
  await f.submit();
  expect(f.openPullRequest).toHaveBeenCalledTimes(1);
  expect(f.sent()).not.toHaveProperty('proofImages');
});

it('turns the upload off when the Proof Brief heading leaves the description, also into a code fence', async () => {
  const f = await openWithCaptures(proofImages());
  await f.editBody('## Summary\n\n- Fix the login check');
  expect(f.checkbox()?.getAttribute('aria-checked')).toBe('false');
  expect(f.checkbox()?.getAttribute('aria-disabled')).toBe('true');
  expect(f.captures()?.textContent).toContain(
    'PullRequests.dialog.captures.headingRemoved(## Proof Brief)',
  );
  await f.editBody('## Summary\n\n```md\n## Proof Brief\n```\n\n~~~\n## Proof Brief\n~~~');
  expect(f.checkbox()?.getAttribute('aria-disabled')).toBe('true');
  await f.submit();
  expect(f.sent()).not.toHaveProperty('proofImages');
});

it('checks the box again once the heading is back', async () => {
  const f = await openWithCaptures(proofImages());
  await f.editBody('## Summary');
  expect(f.checkbox()?.getAttribute('aria-checked')).toBe('false');
  await f.editBody(`## Summary\n\n  ## proof brief ##`);
  expect(f.checkbox()?.getAttribute('aria-disabled')).toBeNull();
  expect(f.checkbox()?.getAttribute('aria-checked')).toBe('true');
  await f.submit();
  expect(f.sent()).toMatchObject({
    proofImages: { consentFingerprint: FINGERPRINT },
  });
});

it('keeps a box the person cleared clear when the heading leaves and comes back', async () => {
  const f = await openWithCaptures(proofImages());
  await f.toggle();
  await f.editBody('## Summary');
  await f.editBody(PROOF_BODY);
  expect(f.checkbox()?.getAttribute('aria-disabled')).toBeNull();
  expect(f.checkbox()?.getAttribute('aria-checked')).toBe('false');
  await f.submit();
  expect(f.sent()).not.toHaveProperty('proofImages');
});

it.each([
  ['uncommitted', 'PullRequests.dialog.captures.unavailable.uncommitted'],
  ['base_differs', 'PullRequests.dialog.captures.unavailable.base_differs'],
])('says in one line why %s captures are left out', async (reason, line) => {
  const f = await openWithCaptures(
    proofImages({ unavailableReason: reason, eligiblePairs: [], consentFingerprint: null }),
  );
  expect(f.captures()?.textContent).toBe(line);
  expect(f.checkbox()).toBeNull();
  await f.submit();
  expect(f.sent()).not.toHaveProperty('proofImages');
});

it('shows no capture block when nothing was captured or uploads are off', async () => {
  const none = await openWithCaptures(
    proofImages({
      unavailableReason: 'none_captured',
      eligiblePairs: [],
      consentFingerprint: null,
    }),
  );
  expect(none.captures()).toBeNull();
  await act(async () => none.button('PullRequests.dialog.cancel')?.click());
  const off = await openWithCaptures(
    proofImages({ configured: false, destination: null, consentFingerprint: null }),
  );
  expect(off.captures()).toBeNull();
});

it.each([
  ['consent_changed', 'REVISION_CONFLICT'],
  ['upload_failed', 'CAPABILITY_DENIED'],
  ['pr_create_failed_after_upload', 'POLICY_ERROR'],
  ['upload_outcome_unknown', 'REQUEST_OUTCOME_UNKNOWN'],
])('names the %s refusal in the screen language, not the server message', async (reason, code) => {
  const openPullRequest = vi.fn(async () => {
    throw Object.assign(new Error('Captures were uploaded. GitHub could not create the PR.'), {
      code,
      reason,
    });
  });
  const f = await openWithCaptures(proofImages(), openPullRequest);
  await f.submit();
  expect(f.alert()).toBe(
    `PullRequests.dialog.captures.errors.${reason}(acme/widgets,corral-proof-assets)`,
  );
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
});

it.each([
  ['no_push_permission', 'PullRequestImages.reasons.no_push_permission(owner/name,gh auth login)'],
  ['uncommitted', 'PullRequests.dialog.captures.unavailable.uncommitted'],
  ['base_differs', 'PullRequests.dialog.captures.unavailable.base_differs'],
])(
  'names the %s refusal found while opening with the wording the dialog already uses',
  async (reason, line) => {
    const openPullRequest = vi.fn(async () => {
      throw Object.assign(new Error(reason), { code: 'CAPABILITY_DENIED', reason });
    });
    const f = await openWithCaptures(proofImages(), openPullRequest);
    await f.submit();
    expect(f.alert()).toBe(line);
    expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
  },
);

it('after an upload whose pull request is unconfirmed, reads the branch from GitHub and says where the captures went when no PR is there', async () => {
  const openPullRequest = vi.fn(async () => {
    throw Object.assign(new Error('Captures were uploaded. PR creation is unconfirmed.'), {
      code: 'REQUEST_OUTCOME_UNKNOWN',
      reason: 'pr_outcome_unknown_after_upload',
    });
  });
  const f = await openWithCaptures(proofImages(), openPullRequest);
  const reads = f.pullRequest.mock.calls.length;
  await f.submit();
  expect(f.pullRequest.mock.calls.slice(reads)).toContainEqual(['s1', true]);
  expect(f.alert()).toBe(
    'PullRequests.dialog.captures.errors.pr_not_found_after_upload(acme/widgets,corral-proof-assets)',
  );
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
  f.pullRequest.mockResolvedValue({
    ...open,
    pr: { ...open.pr, headSha: prHead.commit },
  } as PullRequestView);
  await f.submit();
  const ids = openPullRequest.mock.calls.map(
    (call) => ((call as unknown[])[1] as { operationId: string }).operationId,
  );
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  expect(document.querySelector('[role="dialog"]:not([data-closed])')).toBeNull();
});

it('marks the PR head observed while the copy is at it, and stale with both commits once it moves on', async () => {
  const at = await render(open);
  const observed = at.row()?.querySelector<HTMLElement>('[data-provenance="observed"]');
  expect(observed?.textContent).toContain('ccccccc');
  expect(at.row()?.querySelector('[data-provenance="stale"]')).toBeNull();

  const moved = await render({ ...open, head: 'd'.repeat(40) });
  const stale = moved.row()?.querySelector<HTMLElement>('[data-provenance="stale"]');
  expect(stale?.textContent).toContain('ccccccc');
  expect(stale?.textContent).toContain('ddddddd');
  expect(stale?.textContent).toContain('2026-12-07T09:30:00.000Z');
  expect(moved.row()?.querySelector('[data-provenance="observed"]')).toBeNull();

  const unread = await render({ ...open, pr: { ...open.pr, headSha: null } } as PullRequestView);
  expect(unread.row()?.querySelector('[data-provenance]')).toBeNull();
});

const inheritedDraft = (commits: number | null) =>
  vi.fn(async () => ({
    title: 'Try the cookie fix',
    body: '',
    head: prHead,
    base: 'main',
    source: 'commits',
    inheritedFromParent: {
      commits,
      parentSessionId: 'parent',
      parentTitle: 'Rework sign-in',
      forkCommit: 'e'.repeat(40),
      baseTree: 'f'.repeat(40),
    },
  }));

it.each([2, 0, null])(
  'keeps the Brief and PR comparisons apart in a sub-session dialog with %s inherited commits',
  async (commits) => {
    const f = await render(
      {
        kind: 'none',
        branch: prHead.branch,
        base: 'main',
        action: 'open',
        previous: null,
        ...seen,
      },
      { pullRequestDraft: inheritedDraft(commits) },
    );
    await act(async () => f.button('PullRequests.open')?.click());
    await settle();
    await pick('main');
    const comparison = document.querySelector<HTMLElement>('[data-pull-request-comparison]');
    expect(comparison?.textContent).toContain(
      'PullRequests.dialog.compare.sessionRange(eeeeeee,fffffff)',
    );
    expect(comparison?.querySelector('[data-pull-request-range]')?.textContent).toBe(
      'main←corral/fix-abc123· aaaaaaa',
    );
    const inherited = document.querySelector('[data-pull-request-inherited]');
    if (commits)
      expect(inherited?.textContent).toBe('PullRequests.dialog.inherited(2,Rework sign-in)');
    else if (commits === null)
      expect(inherited?.textContent).toBe(
        'PullRequests.dialog.inheritedUnknown(Rework sign-in,origin/main)',
      );
    else expect(inherited).toBeNull();
  },
);

const wake = (
  extra: Partial<PullRequestWakeEvent> & Pick<PullRequestWakeEvent, 'outcome' | 'reason'>,
): PullRequestWakeEvent => ({
  at: '2026-12-07T09:40:00.000Z',
  number: 12,
  headSha: PR_HEAD,
  nextHeadSha: null,
  changes: [],
  checks: [],
  ...extra,
});

it('offers the wake log only when it has records, and lists them newest first', async () => {
  const quiet = await render(open);
  expect(
    [...(quiet.row()?.querySelectorAll('button') ?? [])].some((node) =>
      node.textContent?.startsWith('PullRequests.wakes.button'),
    ),
  ).toBe(false);

  const f = await render({
    ...open,
    wakes: [
      wake({ outcome: 'discarded', reason: 'newer_push', nextHeadSha: 'd'.repeat(40) }),
      wake({
        at: '2026-12-07T09:35:00.000Z',
        outcome: 'woke',
        reason: 'new_change',
        changes: ['checks_failed'],
        checks: ['test'],
      }),
    ],
  });
  await act(async () => f.button('PullRequests.wakes.button(2)')?.click());
  await settle();
  const events = [...document.querySelectorAll<HTMLElement>('[data-wake-event]')];
  expect(events.map((node) => node.dataset.wakeEvent)).toEqual([
    'discarded:newer_push',
    'woke:new_change',
  ]);
  expect(events[0]?.textContent).toContain('ccccccc');
  expect(events[0]?.textContent).toContain('ddddddd');
  expect(events[0]?.textContent).toContain('2026-12-07T09:40:00.000Z');
  expect(events[1]?.textContent).toContain('test');
});

const layer = (number: number | null, branch: string, extra: Record<string, unknown> = {}) => ({
  branch,
  pr:
    number === null
      ? null
      : {
          number,
          url: `https://github.com/acme/widgets/pull/${number}`,
          isDraft: false,
          headSha: `${number}`.padStart(40, 'a'),
        },
  current: false,
  commits: null,
  session: null,
  ...extra,
});
const lineage = (stack: Record<string, unknown>) => ({
  stack: {
    status: 'linear',
    root: 'main',
    openBelow: false,
    openAbove: false,
    position: null,
    total: null,
    observedAt: '2026-12-07T09:30:00.000Z',
    ...stack,
  },
  parent: null,
});

it('shows the stack the PR sits in with its place, the PR below it and the parent session', async () => {
  const f = await render({
    ...open,
    lineage: lineage({
      position: 2,
      total: 3,
      layers: [
        layer(41, 'corral/parent', {
          session: {
            sessionId: 'parent',
            title: 'Rework sign-in',
            decision: { decision: 'approved', stale: true },
          },
        }),
        layer(12, 'corral/fix-abc123', { current: true }),
        layer(43, 'corral/next'),
      ],
    }),
  } as PullRequestView);
  const rail = f.row()?.querySelector<HTMLElement>('[data-pull-request-lineage="linear"]');
  expect(rail?.querySelector('[data-lineage-position]')?.textContent).toBe(
    '2/3PullRequests.lineage.position(2,3)',
  );
  expect(
    [...(rail?.querySelectorAll('li') ?? [])].map((item) => item.firstChild?.textContent),
  ).toEqual(['main', '←', '←', '←']);
  const below = rail?.querySelector<HTMLAnchorElement>('a[data-lineage-layer="41"]');
  expect(below?.getAttribute('href')).toBe('https://github.com/acme/widgets/pull/41');
  expect(below?.target).toBe('_blank');
  expect(rail?.querySelector('[aria-current="true"]')?.textContent).toBe('#12');
  expect(rail?.textContent).toContain('Rework sign-in');
  expect(rail?.querySelector('[data-lineage-decision]')?.textContent).toBe(
    'PullRequests.lineage.decision.approved · PullRequests.lineage.stale',
  );
});

it('says why a stack has no place instead of a position, and marks the unknown end', async () => {
  const f = await render({
    ...open,
    lineage: lineage({
      status: 'broken',
      root: 'corral/gone',
      openBelow: true,
      layers: [layer(12, 'corral/fix-abc123', { current: true })],
    }),
  } as PullRequestView);
  const rail = f.row()?.querySelector<HTMLElement>('[data-pull-request-lineage="broken"]');
  expect(rail?.querySelector('[data-lineage-position]')).toBeNull();
  const status = rail?.querySelector<HTMLButtonElement>('button[data-lineage-status="broken"]');
  expect(status?.textContent).toBe('PullRequests.lineage.status.broken');
  expect(document.getElementById(status?.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    'PullRequests.lineage.reason.broken(corral/gone)',
  );
  await act(async () => status?.click());
  await settle();
  expect(document.querySelector('[data-lineage-reason]')?.textContent).toBe(
    'PullRequests.lineage.reason.broken(corral/gone)',
  );
  expect(rail?.querySelector('li')?.textContent).toBe('?PullRequests.lineage.unknown←');
  expect((await render(open)).row()?.querySelector('[data-pull-request-lineage]')).toBeNull();
});

it('names no base below a branch that two open PRs share as head', async () => {
  const f = await render({
    ...open,
    lineage: lineage({
      status: 'forked',
      root: null,
      openBelow: true,
      openAbove: true,
      layers: [{ ...layer(12, 'corral/fix-abc123', { current: true }), pr: null }],
    }),
  } as PullRequestView);
  const rail = f.row()?.querySelector<HTMLElement>('[data-pull-request-lineage="forked"]');
  expect([...(rail?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
    '?PullRequests.lineage.unknown',
    '←corral/fix-abc123',
    '←?PullRequests.lineage.unknown',
  ]);
});

it('re-drafts against the parent branch picked as the base, and opens the PR into it', async () => {
  const PARENT = 'corral/parent';
  const pullRequestDraft = vi.fn(async (_s: string, request: { base?: string }) => {
    const base = request.base ?? 'main';
    return {
      title: 'Try the cookie fix',
      body: '',
      head: prHead,
      base,
      repository: 'acme/widgets',
      mergeBase: (base === 'main' ? '1' : '2').repeat(40),
      source: 'commits',
      inheritedFromParent: {
        commits: base === 'main' ? 2 : 0,
        parentSessionId: 'parent',
        parentTitle: 'Rework sign-in',
        forkCommit: 'e'.repeat(40),
        baseTree: 'f'.repeat(40),
      },
    };
  });
  const openPullRequest = vi.fn(async () => ({ pr: open.kind === 'open' ? open.pr : null }));
  const f = await render(
    {
      kind: 'none',
      branch: prHead.branch,
      base: 'main',
      action: 'open',
      previous: null,
      baseOptions: [
        { branch: 'main', parent: null },
        { branch: PARENT, parent: { sessionId: 'parent', title: 'Rework sign-in' } },
      ],
      ...seen,
    },
    { pullRequestDraft, openPullRequest },
  );
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pick('main');
  const comparison = () =>
    document.querySelector<HTMLElement>('[data-pull-request-comparison]')?.textContent;
  const range = () => document.querySelector<HTMLElement>('[data-pull-request-range]');
  expect(comparison()).toContain('PullRequests.dialog.inherited(2,Rework sign-in)');
  expect(range()?.querySelector('#pull-request-base')?.textContent).toContain('main');
  expect(range()?.textContent).toContain('←corral/fix-abc123· aaaaaaa');
  const option = await pick(PARENT);
  expect(option?.textContent).toBe(`${PARENT}PullRequests.dialog.baseParent(Rework sign-in)`);
  expect(pullRequestDraft.mock.calls.map((call) => call[1].base)).toEqual(['main', PARENT]);
  expect(range()?.querySelector('#pull-request-base')?.textContent).toContain(PARENT);
  expect(document.querySelector('[data-pull-request-inherited]')).toBeNull();
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
  expect(openPullRequest).toHaveBeenCalledWith(
    's1',
    expect.objectContaining({
      base: PARENT,
      repository: 'acme/widgets',
      mergeBase: '2'.repeat(40),
      head: prHead,
    }),
  );
});

const pick = async (branch: string) => {
  await act(async () => document.querySelector<HTMLElement>('#pull-request-base')?.click());
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
    node.textContent?.startsWith(branch),
  );
  await act(async () => option?.click());
  await settle();
  return option;
};

it('opens only with the draft of the latest base choice, even after switching away and back', async () => {
  const PARENT = 'corral/parent';
  const waiting: (() => void)[] = [];
  let calls = 0;
  const pullRequestDraft = vi.fn((_s: string, request: { base?: string }) => {
    const draft = {
      title: 'Try the cookie fix',
      body: '',
      head: prHead,
      base: request.base ?? 'main',
      repository: 'acme/widgets',
      mergeBase: '1'.repeat(40),
      source: 'commits',
    };
    calls += 1;
    return calls === 1
      ? Promise.resolve(draft)
      : new Promise((resolve) => waiting.push(() => resolve(draft)));
  });
  const f = await render(
    {
      kind: 'none',
      branch: prHead.branch,
      base: 'main',
      action: 'open',
      previous: null,
      baseOptions: [
        { branch: 'main', parent: null },
        { branch: PARENT, parent: { sessionId: 'parent', title: 'Rework sign-in' } },
      ],
      ...seen,
    },
    { pullRequestDraft },
  );
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pick('main');
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
  await pick(PARENT);
  await pick('main');
  expect(pullRequestDraft.mock.calls.map((call) => call[1].base)).toEqual(['main', PARENT, 'main']);
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  await act(async () => waiting[0]?.());
  await settle();
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  await act(async () => waiting[1]?.());
  await settle();
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(false);
});

it('pushes nothing when origin points at another repository than the draft', async () => {
  const pullRequestDraft = vi.fn(async () => ({
    title: 'Fix',
    body: '',
    head: prHead,
    base: 'main',
    repository: 'acme/widgets',
    mergeBase: null,
    source: 'commits',
  }));
  const checkPullRequestPush = vi.fn(async () => {
    throw Object.assign(new Error('this copy pushes to another repository now'), {
      code: 'REVISION_CONFLICT',
      reason: 'repository_changed',
    });
  });
  const gitChange = vi.fn();
  const openPullRequest = vi.fn();
  const f = await render(
    {
      kind: 'none',
      branch: prHead.branch,
      base: 'main',
      action: 'push_and_open',
      previous: null,
      ...seen,
    },
    { pullRequestDraft, checkPullRequestPush, gitChange, openPullRequest },
  );
  await act(async () => f.button('PullRequests.pushAndOpen')?.click());
  await settle();
  await pick('main');
  await act(async () => f.button('PullRequests.dialog.pushAndOpen')?.click());
  await settle();
  expect(checkPullRequestPush).toHaveBeenCalledTimes(1);
  expect(gitChange).not.toHaveBeenCalled();
  expect(openPullRequest).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'PullRequests.dialog.repositoryChanged',
  );
});

it('does not take an open PR at another head as the outcome of a lost open', async () => {
  const pullRequestDraft = vi.fn(async () => ({
    title: 'Fix',
    body: '',
    head: prHead,
    base: 'main',
    mergeBase: null,
    source: 'commits',
  }));
  const openPullRequest = vi.fn(async () => {
    throw new TypeError('Failed to fetch');
  });
  const f = await render(
    { kind: 'none', branch: prHead.branch, base: 'main', action: 'open', previous: null, ...seen },
    { pullRequestDraft, openPullRequest },
  );
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pick('main');
  f.pullRequest.mockResolvedValue(open);
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('PullRequests.dialog.moved');
  expect(document.querySelector('[role="dialog"]')?.hasAttribute('data-closed')).toBe(false);
});

it('does not take an open PR into another base as the outcome of a lost open', async () => {
  const pullRequestDraft = vi.fn(async () => ({
    title: 'Fix',
    body: '',
    head: prHead,
    base: 'main',
    mergeBase: null,
    source: 'commits',
  }));
  const openPullRequest = vi.fn(async () => {
    throw new TypeError('Failed to fetch');
  });
  const f = await render(
    { kind: 'none', branch: prHead.branch, base: 'main', action: 'open', previous: null, ...seen },
    { pullRequestDraft, openPullRequest },
  );
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  await pick('main');
  f.pullRequest.mockResolvedValue({
    ...open,
    pr: { ...open.pr, baseRefName: 'release' },
  } as PullRequestView);
  await act(async () => f.button('PullRequests.dialog.open')?.click());
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'PullRequests.dialog.otherBase',
  );
  expect(f.button('PullRequests.dialog.open')?.disabled).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.hasAttribute('data-closed')).toBe(false);
});

const ORIGIN = {
  repository: 'acme/widgets',
  number: 128,
  headRefName: 'feature/widgets',
  headSha: 'a'.repeat(40),
  baseRefName: 'main',
  baseSha: 'e'.repeat(40),
  mergeBase: 'e'.repeat(40),
  observedAt: '2026-12-07T09:30:00.000Z',
};
const reviewed = (github: string, stale: boolean): PullRequestView =>
  ({
    ...open,
    branch: '',
    push: true,
    pr: { ...open.pr, number: 128, headSha: github },
    head: ORIGIN.headSha,
    reviewObservation: { baseSha: ORIGIN.baseSha, stale },
    wakes: [wake({ outcome: 'woke', reason: 'new_change' })],
    lineage: lineage({ position: 2, total: 3, layers: [] }),
  }) as PullRequestView;
const reviewSession = { session: { reviewPrOrigin: ORIGIN } };
const texts = (row: HTMLElement | null) =>
  [...(row?.querySelectorAll('button, a') ?? [])].map((node) => node.textContent);

it('shows a review session its PR facts and observed head, and none of the actions of its own branch', async () => {
  const f = await render(reviewed(ORIGIN.headSha, false), {}, reviewSession);
  const row = f.row();
  expect(row?.textContent).toContain('PullRequests.number(128)');
  expect(row?.textContent).toContain('PullRequests.state.open');
  expect(row?.textContent).toContain('PullRequests.checksFailed(1)');
  expect(row?.textContent).toContain('PullRequests.review.changes_requested');
  expect(row?.querySelector('[data-provenance="observed"]')?.textContent).toContain('aaaaaaa');
  expect(row?.querySelector('[data-provenance="stale"]')).toBeNull();
  expect(row?.querySelector('[data-pull-request-lineage]')).toBeNull();
  expect(texts(row)).toEqual(['PullRequests.viewOnGitHub']);
});

it('marks a moved PR stale from the pinned head to GitHub’s, and fetches it with one operation', async () => {
  const refreshPrReviewSession = vi.fn(
    async (_sessionId: string, _input: { operationId: string }) => ({
      session: {},
      copyGeneration: 2,
    }),
  );
  const f = await render(
    reviewed('b'.repeat(40), true),
    {},
    {
      ...reviewSession,
      automation: { refreshPrReviewSession },
    },
  );
  const stale = f.row()?.querySelector<HTMLElement>('[data-provenance="stale"]');
  expect(stale?.textContent).toContain('aaaaaaa → bbbbbbb');
  const fetch = f.button('PullRequests.fetchLatest');
  expect(fetch).toBeTruthy();
  expect(
    [...(f.row()?.querySelectorAll('button') ?? [])]
      .filter((node) => node.className.includes('text-background'))
      .map((node) => node.textContent),
  ).toEqual(['PullRequests.fetchLatest']);
  const reads = f.pullRequest.mock.calls.length;
  await act(async () => fetch?.click());
  await settle();
  expect(refreshPrReviewSession).toHaveBeenCalledTimes(1);
  expect(refreshPrReviewSession.mock.calls[0]?.[0]).toBe('s1');
  expect(refreshPrReviewSession.mock.calls[0]?.[1].operationId).toMatch(/\S/);
  expect(f.pullRequest.mock.calls.length).toBeGreaterThan(reads);
  expect(f.pullRequest.mock.calls.at(-1)?.[1]).toBe(true);
});

it.each([
  ['its base branch name', { baseRefName: 'release' }, ORIGIN.baseSha, 'base main → release'],
  ['its base commit', {}, 'f'.repeat(40), 'base eeeeeee → fffffff'],
] as const)(
  'marks a PR whose head stayed but %s moved stale by the base, never by the same head twice',
  async (_, pr, baseSha, chip) => {
    const view = reviewed(ORIGIN.headSha, true) as Extract<PullRequestView, { kind: 'open' }>;
    const f = await render(
      { ...view, pr: { ...view.pr, ...pr }, reviewObservation: { baseSha, stale: true } },
      {},
      reviewSession,
    );
    const stale = f.row()?.querySelector<HTMLElement>('[data-provenance="stale"]');
    expect(stale?.textContent).toContain(chip);
    expect(stale?.textContent).not.toContain('aaaaaaa → aaaaaaa');
  },
);

it('offers no fetch while the pinned comparison is current', async () => {
  const f = await render(reviewed(ORIGIN.headSha, false), {}, reviewSession);
  expect(f.button('PullRequests.fetchLatest')).toBeUndefined();
});

it('says why uncommitted changes blocked the fetch, and lets it be tried again', async () => {
  const refreshPrReviewSession = vi.fn(async () => {
    throw new ApiError(
      409,
      'REVISION_CONFLICT',
      'Commit or remove local changes and finish active writes before refreshing',
    );
  });
  const f = await render(
    reviewed('b'.repeat(40), true),
    {},
    {
      ...reviewSession,
      automation: { refreshPrReviewSession },
    },
  );
  await act(async () => f.button('PullRequests.fetchLatest')?.click());
  await settle();
  const alerts = f.row()?.querySelectorAll('[role="alert"]');
  expect(alerts).toHaveLength(1);
  expect(alerts?.[0]?.textContent).toBe('PullRequests.fetchUncommitted');
  expect(f.button('PullRequests.fetchLatest')?.disabled).toBe(false);
});

it('fetches again under the same operation until a final answer, across a remount, then under a new one', async () => {
  window.sessionStorage.clear();
  const answers: (() => unknown)[] = [
    () => {
      throw new TypeError('Failed to fetch');
    },
    () => {
      throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'The host is busy');
    },
    () => ({ session: {}, copyGeneration: 2 }),
    () => {
      throw new ApiError(
        409,
        'REVISION_CONFLICT',
        'Git refused checkout and the original review copy is intact',
      );
    },
    () => ({ session: {}, copyGeneration: 3 }),
  ];
  const refreshPrReviewSession = vi.fn(
    async (_sessionId: string, _input: { operationId: string }) => answers.shift()?.(),
  );
  const mountRow = () =>
    render(
      reviewed('b'.repeat(40), true),
      {},
      {
        ...reviewSession,
        automation: { refreshPrReviewSession },
      },
    );
  const press = async (f: Awaited<ReturnType<typeof mountRow>>) => {
    await act(async () => f.button('PullRequests.fetchLatest')?.click());
    await settle();
  };
  let f = await mountRow();
  await press(f);
  await press(f);
  await cleanups.pop()?.();
  f = await mountRow();
  await press(f);
  await press(f);
  await press(f);
  const operations = refreshPrReviewSession.mock.calls.map(([, input]) => input.operationId);
  expect(operations).toHaveLength(5);
  expect(new Set(operations.slice(0, 3)).size).toBe(1);
  expect(operations[3]).not.toBe(operations[2]);
  expect(operations[4]).not.toBe(operations[3]);
});

it('opens the pinned merge confirmation and copies the PR link from the session changes row', async () => {
  const target = {
    repository: 'acme/widgets',
    number: 12,
    copyGeneration: 1,
    head: { branch: 'corral/fix-abc123', commit: PR_HEAD },
    base: { branch: 'main', commit: 'd'.repeat(40) },
  };
  const changed = vi.fn();
  const f = await render({ ...open, kind: 'open', mergeTarget: target } as PullRequestView, {
    mergePullRequest: changed,
  });
  const cluster = f.row()?.querySelector('[data-pull-request-actions]');
  const merge = [...cluster!.querySelectorAll('button')].find(
    (b) => b.textContent === 'PullRequests.settlement.mergePr',
  );
  expect(merge).toBeDefined();
  expect(cluster?.querySelector('[aria-label="PullRequests.settlement.copy"]')).not.toBeNull();
  await act(async () => merge?.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(target.head.branch);
  expect(changed).not.toHaveBeenCalled();
});

const watchSetting = (extra: Partial<PullRequestCommentWatch> = {}): PullRequestCommentWatch => ({
  enabled: false,
  number: 12,
  stopReason: null,
  events: [],
  ...extra,
});
const currentWatch = (node: Element | null | undefined) =>
  node?.querySelector<HTMLElement>('[role="switch"]');

it('offers the evidence block once on a PR without markers and marks a removed, denied or CI-rerunning block', async () => {
  const addPullRequestEvidenceBlock = vi.fn(async () => ({ state: 'written' as const }));
  const bare = await render(
    { ...open, evidenceBlock: { state: 'no_markers', headSha: PR_HEAD } },
    { addPullRequestEvidenceBlock },
  );
  const add = [...(bare.row()?.querySelectorAll('button') ?? [])].filter(
    (button) => button.textContent === 'PullRequests.addEvidenceBlock',
  );
  expect(add).toHaveLength(1);
  expect(bare.row()?.querySelector('[data-evidence-block]')).toBeNull();
  await act(async () => add[0]?.click());
  await settle();
  expect(addPullRequestEvidenceBlock.mock.calls).toEqual([['s1', 12]]);
  expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();

  for (const state of ['section_removed', 'body_write_denied', 'edited_listener'] as const) {
    const f = await render(
      { ...open, evidenceBlock: { state, headSha: PR_HEAD } },
      { addPullRequestEvidenceBlock },
    );
    expect(f.row()?.querySelector(`[data-evidence-block="${state}"]`)?.textContent).toBe(
      `PullRequests.bodyState.${state}`,
    );
    expect(f.row()?.textContent).not.toContain('PullRequests.addEvidenceBlock');
    expect(f.row()?.querySelector('[data-evidence-block]')?.className).not.toMatch(
      /danger|destructive/,
    );
  }
  const written = await render(
    { ...open, evidenceBlock: { state: 'written', headSha: PR_HEAD } },
    { addPullRequestEvidenceBlock },
  );
  expect(written.row()?.querySelector('[data-evidence-block]')).toBeNull();
  expect(written.row()?.textContent).not.toContain('PullRequests.addEvidenceBlock');
  expect(addPullRequestEvidenceBlock).toHaveBeenCalledTimes(1);
});

it('shows the confirmed comment watch at the PR, locks pending changes and resumes after a stop', async () => {
  let value = watchSetting({ stopReason: 'comment_limit' });
  const load = Promise.withResolvers<PullRequestCommentWatch>();
  const save = Promise.withResolvers<PullRequestCommentWatch>();
  const pullRequestWatch = vi.fn(async () => value).mockReturnValueOnce(load.promise);
  const setPullRequestWatch = vi.fn((_session: string, _body: SetPullRequestWatch) => save.promise);
  const f = await render(open, { pullRequestWatch, setPullRequestWatch });
  const control = () => currentWatch(f.row());
  expect(control()?.getAttribute('aria-disabled')).toBe('true');
  expect(setPullRequestWatch).not.toHaveBeenCalled();
  await act(async () => load.resolve(value));
  expect(control()?.getAttribute('aria-checked')).toBe('false');
  expect(f.row()?.textContent?.split('PullRequests.commentWatch.stop.comment_limit')).toHaveLength(
    2,
  );
  await act(async () => {
    control()?.focus();
    for (const type of ['keydown', 'keyup'])
      control()?.dispatchEvent(new KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true }));
  });
  expect(control()?.getAttribute('aria-disabled')).toBe('true');
  expect(control()?.getAttribute('aria-checked')).toBe('false');
  await act(async () => control()?.click());
  expect(setPullRequestWatch.mock.calls).toEqual([['s1', { enabled: true, number: 12 }]]);
  value = watchSetting({ enabled: true });
  await act(async () => save.resolve(value));
  await settle();
  expect(control()?.getAttribute('aria-checked')).toBe('true');
  expect(f.row()?.textContent).not.toContain('PullRequests.commentWatch.stop.');
  value = watchSetting({ stopReason: 'read_failure_limit' });
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  expect(control()?.getAttribute('aria-checked')).toBe('false');
  expect(f.row()?.textContent).toContain('PullRequests.commentWatch.stop.read_failure_limit');
  pullRequestWatch.mockRejectedValueOnce(new Error('offline'));
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  expect(f.row()?.textContent).toContain('PullRequests.commentWatch.readFailed');
  expect(control()?.getAttribute('aria-checked')).toBe('false');
  expect(setPullRequestWatch).toHaveBeenCalledTimes(1);
});

it('never attaches a different PR’s recorded stop reason to the current or historical row', async () => {
  const at = '2026-12-07T11:00:00.000Z';
  const ended = watchSetting({
    number: null,
    stopReason: 'pr_closed',
    events: [{ kind: 'stopped', number: 11, headSha: PR_HEAD, at, reason: 'pr_closed' }],
  });
  const api = { pullRequestWatch: async () => ended, setPullRequestWatch: vi.fn() };
  const f = await render(open, api);
  expect(currentWatch(f.row())?.matches('[aria-disabled=true]')).toBe(false);
  expect(f.row()?.textContent).not.toContain('PullRequests.commentWatch.stop.');
  const previous = { ...open.pr, state: 'merged' as const };
  const closed = {
    kind: 'none' as const,
    branch: open.branch,
    base: 'main',
    previous,
    action: null,
    ...seen,
  };
  const other = await render(closed, api);
  expect(currentWatch(other.row())).toBeNull();
  expect(other.row()?.textContent).not.toContain('PullRequests.commentWatch.stop.');
  const matching = await render(closed, {
    ...api,
    pullRequestWatch: async () =>
      watchSetting({
        ...ended,
        events: [{ kind: 'stopped', number: 12, headSha: PR_HEAD, at, reason: 'pr_closed' }],
      }),
  });
  expect(matching.row()?.textContent).toContain('PullRequests.commentWatch.stop.merged');
  expect(currentWatch(matching.row())).toBeNull();
});

it('rereads a failed watch setting without repeating the write', async () => {
  let value = watchSetting({ enabled: true });
  const pullRequestWatch = vi.fn(async () => value).mockRejectedValueOnce(new Error('read failed'));
  const setPullRequestWatch = vi.fn(async () => {
    throw new Error('reply lost');
  });
  const f = await render(open, { pullRequestWatch, setPullRequestWatch });
  expect(f.row()?.textContent).toContain('PullRequests.commentWatch.readFailed');
  await act(async () => f.button('PullRequests.retry')?.click());
  await settle();
  expect(currentWatch(f.row())?.getAttribute('aria-checked')).toBe('true');
  await act(async () => currentWatch(f.row())?.click());
  expect(f.row()?.textContent).toContain('PullRequests.commentWatch.writeFailed');
  expect(setPullRequestWatch.mock.calls).toEqual([['s1', { number: 12, enabled: false }]]);
  value = watchSetting();
  await act(async () => f.button('PullRequests.retry')?.click());
  await settle();
  expect(currentWatch(f.row())?.getAttribute('aria-checked')).toBe('false');
  expect(f.row()?.textContent).not.toContain('PullRequests.commentWatch.writeFailed');
  expect(setPullRequestWatch).toHaveBeenCalledTimes(1);
});

it('shows an archived stop without a switch and leaves signed-out and review sessions to their existing controls', async () => {
  const read = vi.fn(async () =>
    watchSetting({
      number: null,
      stopReason: 'session_archived',
      events: [
        {
          kind: 'stopped',
          number: 12,
          headSha: PR_HEAD,
          at: seen.observedAt,
          reason: 'session_archived',
        },
      ],
    }),
  );
  const api = { pullRequestWatch: read, setPullRequestWatch: vi.fn() };
  const archived = await render(open, api, { session: { archivedAt: seen.observedAt } });
  expect(archived.row()?.textContent).toContain('PullRequests.commentWatch.stop.session_archived');
  expect(currentWatch(archived.row())).toBeNull();
  const review = await render(open, api, reviewSession);
  const signedOut = await render({ kind: 'gh_signed_out' }, api);
  expect(currentWatch(review.row())).toBeNull();
  expect(signedOut.row()?.textContent).toBe('PullRequests.ghSignedOut(gh auth login)');
  expect(read).toHaveBeenCalledTimes(1);
});

it('rereads the displayed PR when a watch change is refused for a replaced PR', async () => {
  let activePr = open;
  const different = { ...open, pr: { ...open.pr, number: 13 } };
  const setPullRequestWatch = vi.fn(async () => {
    activePr = different;
    throw new ApiError(409, 'REVISION_CONFLICT', 'REVISION_CONFLICT');
  });
  const f = await render(open, {
    pullRequest: async () => activePr,
    pullRequestWatch: async () => watchSetting({ number: activePr.pr.number }),
    setPullRequestWatch,
  });
  await act(async () => currentWatch(f.row())?.click());
  await settle();
  expect(f.row()?.textContent).toContain('PullRequests.number(13)');
  expect(currentWatch(f.row())?.getAttribute('aria-checked')).toBe('false');
  expect(setPullRequestWatch.mock.calls).toEqual([['s1', { number: 12, enabled: true }]]);
});

it('opens the numbered PR in the session panel without replacing the GitHub link', async () => {
  const f = await render(open);
  await act(async () => f.button('PullRequests.number(12)')?.click());
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/sessions/$sessionId',
    params: { sessionId: 's1' },
    search: { panel: 'pr', repository: 'acme/widgets', pr: 12 },
  });
  expect(f.row()?.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(
    'https://github.com/acme/widgets/pull/12',
  );
});
