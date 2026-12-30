// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  GitShipProgress,
  GitShipStep,
  GitStatus,
  GitWriteCommand,
  OpenPullRequest,
  PullRequestView,
} from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { registeredCommands } from '../commandRegistry.ts';
import { ShipChanges } from './ShipChanges.tsx';
import { DETAILS_COMMAND, SessionDetailsCard } from './session/SessionDetailsCard.tsx';
import { useSessionLinks } from './session/WorkEntry.tsx';

const f = vi.hoisted(() => ({ services: {} as object }));
vi.mock('../services.tsx', () => ({ useServices: () => f.services }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => {} }));
vi.mock('../router.tsx', () => ({ reviewRoute: {} }));
Element.prototype.getAnimations ??= () => [];
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  sessionStorage.clear();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const A = 'a'.repeat(40),
  B = 'b'.repeat(40),
  I = 'c'.repeat(64);
const target = {
  hostId: 'test-host',
  projectId: 'project',
  bindingId: 'folder',
  sessionId: 'session',
  copyGeneration: 3,
};
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  );
async function click(label: string) {
  await vi.waitFor(() => expect(button(label)).toBeDefined());
  await act(async () => button(label)?.click());
}

const toggleDetails = () =>
  act(async () =>
    registeredCommands()
      .find(({ id }) => id === DETAILS_COMMAND)
      ?.run(),
  );

function Details({ width }: { width: number }) {
  const links = useSessionLinks('session', '');
  return (
    <SessionDetailsCard
      links={links}
      sessionId="session"
      projectId="project"
      folder="project"
      mode="copy"
      workArea={width}
      panelOpen={false}
      version=""
      onOpen={() => {}}
    />
  );
}

async function setup(branch = 'feature', unknown = false, insideCard = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  let head = A,
    fail = true,
    remoteOpened = false;
  const progress: GitShipProgress = { commit: null, push: null, pr: null };
  const step = (
    operationId: string,
    state: GitShipStep['state'],
    oid: string | null,
    extra: Partial<GitShipStep> = {},
  ): GitShipStep => ({
    operationId,
    state,
    head: oid,
    copyGeneration: 3,
    number: null,
    url: null,
    code: null,
    reason: null,
    ...extra,
  });
  const pr = {
    number: 17,
    url: 'https://github.com/acme/widget/pull/17',
    title: 'Ship',
    state: 'open',
    isDraft: false,
    headSha: B,
    headRefName: branch,
    baseRefName: 'main',
  };
  const view = () =>
    (branch === 'main'
      ? { kind: 'hidden', reason: 'default_branch', branch }
      : remoteOpened
        ? { kind: 'open', branch, base: 'main', pr, head }
        : {
            kind: 'none',
            branch,
            base: 'main',
            action: 'open',
            previous: null,
            head,
          }) as PullRequestView;
  const gitStatus = vi.fn(
    async (): Promise<GitStatus> => ({
      target: { kind: 'session', ...target },
      head: { oid: head, branch, detached: false, unborn: false, shallow: false, upstream: null },
      indexHash: I,
      filtersDisabled: false,
      truncated: false,
      remotes: ['origin'],
      pushRemotes: [{ remote: 'origin', defaultBranch: 'main', firstPushCommitCount: 1 }],
      entries:
        head === A
          ? [
              {
                kind: 'ordinary',
                path: 'kept.ts',
                indexStatus: 'M',
                worktreeStatus: '.',
                submodule: false,
              },
              {
                kind: 'untracked',
                path: 'private.txt',
                indexStatus: '?',
                worktreeStatus: '?',
                submodule: false,
              },
            ]
          : [],
    }),
  );
  const gitChange = vi.fn(async (_id: string, c: GitWriteCommand) => {
    if (c.kind === 'commit') {
      head = B;
      progress.commit = step(c.operationId, 'succeeded', head);
    } else if (c.kind === 'push') progress.push = step(c.operationId, 'succeeded', head);
    return {
      state: 'succeeded',
      kind: 'git.' + c.kind,
      operationId: c.operationId,
      target,
      result: { kind: 'applied', head, commit: head },
    };
  });
  const draft = vi.fn(async (_sessionId: string, input: { base?: string }) => ({
    title: 'Ship',
    body: 'Generated body',
    head: { branch, commit: B },
    base: input.base ?? 'main',
    mergeBase: A,
    repository: 'acme/widget',
    blockDigest: 'd'.repeat(64),
    proofImages: { consentFingerprint: 'must-not-send' },
  }));
  const open = vi.fn(async (_id: string, request: OpenPullRequest) => {
    if (fail) {
      progress.pr = step(request.operationId, unknown ? 'uncertain' : 'failed', null, {
        code: unknown ? 'REQUEST_OUTCOME_UNKNOWN' : 'POLICY_ERROR',
      });
      throw new ApiError(
        unknown ? 409 : 403,
        unknown ? 'REQUEST_OUTCOME_UNKNOWN' : 'POLICY_ERROR',
        'private provider message',
      );
    }
    remoteOpened = true;
    progress.pr = step(request.operationId, 'succeeded', B, { number: pr.number, url: pr.url });
    return { pr };
  });
  const proposal = vi.fn(async (_id: string, request: object) => ({
    ...request,
    message: 'Generated commit',
  }));
  const read = vi.fn(async () => structuredClone(progress));
  const destination = vi.fn(async () => ({ ok: true }));
  f.services = {
    workspaceId: target.hostId,
    mode: 'server',
    workspaces: {
      gitStatus,
      gitRefs: async () => ({
        refs: [
          'refs/heads/local-only',
          'refs/remotes/origin/feature',
          'refs/remotes/origin/develop',
          'refs/remotes/elsewhere/develop',
        ].map((ref) => ({ ref, commit: A })),
        nextOffset: null,
      }),
      gitChange,
      gitShipProgress: read,
      checkPullRequestPush: destination,
      pullRequestDraft: draft,
      openPullRequest: open,
      pullRequest: async () => view(),
      pullRequestPassive: async () => view(),
      projectGitAuthor: async () => ({
        source: 'git',
        author: { name: 'Pat', email: 'pat@example.test' },
      }),
      proposeCommitMessage: proposal,
    },
  };
  let resize: (width: number) => Promise<void>;
  const mount = async () => {
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node);
    roots.push(root);
    resize = async (width: number) => {
      await act(async () =>
        root.render(
          <IntlProvider locale="en" messages={messages}>
            {insideCard ? (
              <Details width={width} />
            ) : (
              <ShipChanges sessionId="session" view={view()} />
            )}
          </IntlProvider>,
        ),
      );
    };
    await resize(1200);
  };
  await mount();
  return {
    resize: (width: number) => resize(width),
    gitChange,
    open,
    read,
    proposal,
    destination,
    draft,
    progress,
    recover: () => {
      fail = false;
    },
    observe: () => {
      remoteOpened = true;
    },
    remount: async () => {
      await act(async () => roots.pop()?.unmount());
      await mount();
    },
  };
}

async function selectBase(branch: string) {
  await vi.waitFor(() => expect(document.getElementById('ship-pr-base')).toBeTruthy());
  await act(async () => document.getElementById('ship-pr-base')?.click());
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const chosen = () => options().find((option) => option.textContent?.startsWith(branch));
  await vi.waitFor(() => expect(chosen()).toBeDefined());
  expect(
    options().some((option) => /local-only|feature|elsewhere/.test(option.textContent ?? '')),
  ).toBe(false);
  await act(async () => chosen()?.click());
}

it('waits for an explicit PR target and pins the same choice through draft, push, open and retry', async () => {
  const f = await setup();
  await vi.waitFor(() => expect(button('Commit, push and open PR')?.disabled).toBe(true));
  expect(f.gitChange).not.toHaveBeenCalled();
  await selectBase('develop');
  await click('Commit, push and open PR');
  for (const call of [f.draft, f.destination, f.open])
    expect(call).toHaveBeenCalledWith('session', expect.objectContaining({ base: 'develop' }));
  f.recover();
  await f.remount();
  await click('Retry opening PR');
  expect(f.open.mock.calls[1]?.[1].base).toBe('develop');
  expect(f.gitChange).toHaveBeenCalledTimes(2);
});

it('shows the staged set, restores receipts on reopen and retries only the original PR request without publishing images', async () => {
  const f = await setup();
  await vi.waitFor(() => expect(document.body.textContent).toContain('kept.ts'));
  expect(document.body.textContent).not.toContain('private.txt');
  await selectBase('main');
  await click('Commit, push and open PR');
  expect(f.gitChange.mock.calls.map(([, c]) => c.kind)).toEqual(['commit', 'push']);
  expect(f.gitChange.mock.calls[0]?.[1]).toMatchObject({
    expect: { head: A, indexHash: I },
    staged: ['kept.ts'],
    message: 'Generated commit',
  });
  expect(f.open.mock.calls[0]?.[1]).not.toHaveProperty('proofImages');
  expect(f.draft).toHaveBeenCalledWith('session', expect.objectContaining({ via: 'one_click' }));
  expect(f.open.mock.calls[0]?.[1]).toMatchObject({ blockDigest: 'd'.repeat(64) });
  const req = f.open.mock.calls[0]?.[1];
  await f.remount();
  expect(document.body.textContent).toContain(B.slice(0, 7));
  f.recover();
  await click('Retry opening PR');
  expect(f.open.mock.calls[1]?.[1]).toEqual(req);
  expect(f.gitChange).toHaveBeenCalledTimes(2);
  expect(document.querySelector('a[href="https://github.com/acme/widget/pull/17"]')).not.toBeNull();
});

it('asks once before pushing the default branch and records the skipped PR step', async () => {
  const f = await setup('main');
  await click('Commit and push');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'This confirms one push of this commit. Retrying requires confirmation.',
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('origin/main');
  expect(f.gitChange.mock.calls.map(([, c]) => c.kind)).toEqual(['commit']);
  const push = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (b) => b.textContent === 'Push',
  );
  expect(push).toBeDefined();
  await act(async () => push?.click());
  expect(f.gitChange.mock.calls.map(([, c]) => c.kind)).toEqual(['commit', 'push']);
  expect(document.body.textContent).toContain('Skipped');
  expect(f.open).not.toHaveBeenCalled();
});

it('checks the remote PR on an unknown result without resending it', async () => {
  const f = await setup('feature', true);
  await selectBase('main');
  await click('Commit, push and open PR');
  f.observe();
  await click('Check PR');
  expect(f.open).toHaveBeenCalledOnce();
  expect(document.querySelector('a[href="https://github.com/acme/widget/pull/17"]')).not.toBeNull();
});

it('uses the existing PR after pushing and leaves the commit message editable if generation fails', async () => {
  const f = await setup();
  f.observe();
  await f.remount();
  f.proposal.mockRejectedValueOnce(new ApiError(503, 'MODEL_UNAVAILABLE', 'private detail'));
  await click('Commit and push');
  expect(f.gitChange).not.toHaveBeenCalled();
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Commit message"]');
  expect(input?.disabled).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'Hand written',
    );
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Commit and push');
  expect(f.gitChange.mock.calls.map(([, c]) => c.kind)).toEqual(['commit', 'push']);
  expect(f.gitChange.mock.calls[0]?.[1]).toMatchObject({ message: 'Hand written' });
  expect(f.open).not.toHaveBeenCalled();
  expect(f.draft).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Skipped');
});

it('keeps the commit and sends no push when the existing PR destination check refuses the reviewed repository', async () => {
  const f = await setup();
  f.destination.mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'repository changed'));
  await selectBase('main');
  await click('Commit, push and open PR');
  expect(f.gitChange.mock.calls.map(([, c]) => c.kind)).toEqual(['commit']);
  expect(f.open).not.toHaveBeenCalled();
});

it('continues at push after a lost commit response is confirmed by its receipt', async () => {
  const f = await setup();
  f.recover();
  const accepted = f.gitChange.getMockImplementation()!;
  f.gitChange.mockImplementationOnce(async (id, cmd) => {
    await accepted(id, cmd);
    throw new TypeError('connection lost');
  });
  await selectBase('main');
  await click('Commit, push and open PR');
  await click('Check status');
  expect(button('Check status')).toBeUndefined();
  await click('Push');
  expect(f.gitChange.mock.calls.map(([, cmd]) => cmd.kind)).toEqual(['commit', 'push']);
  expect(f.open).toHaveBeenCalledOnce();
});

it('keeps the default-branch confirmation usable from the session details popover', async () => {
  const f = await setup('main', false, true);
  expect(f.gitChange).not.toHaveBeenCalled();
  await toggleDetails();
  await click('Commit and push');
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) =>
    node.querySelector('h2')?.textContent?.includes('origin/main'),
  );
  expect(dialog?.textContent).toContain('origin/main');
  const send = [...dialog!.querySelectorAll('button')].find((b) => b.textContent === 'Push');
  expect(send).toBeDefined();
  await act(async () => send?.click());
  expect(f.gitChange.mock.calls.map(([, cmd]) => cmd.kind)).toEqual(['commit', 'push']);
  expect(f.open).not.toHaveBeenCalled();
});

it('keeps the selected target and PR operation through collapse, relocation and recovery', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 1400, 600),
  );
  const f = await setup('feature', true, true);
  await toggleDetails();
  await selectBase('develop');
  await f.resize(1400);
  await toggleDetails();
  expect(button('Commit, push and open PR')).toBeUndefined();
  await toggleDetails();
  await click('Commit, push and open PR');
  expect(f.open.mock.calls[0]?.[1].base).toBe('develop');
  const request = f.open.mock.calls[0]?.[1];
  await f.resize(1200);
  await toggleDetails();
  expect(document.body.textContent).toContain(B.slice(0, 7));
  f.progress.pr = { ...f.progress.pr!, state: 'failed', code: 'POLICY_ERROR' };
  await click('Check PR');
  f.recover();
  await click('Retry opening PR');
  expect(f.open.mock.calls[1]?.[1]).toEqual(request);
  expect(f.gitChange.mock.calls.map(([, c]) => c.kind)).toEqual(['commit', 'push']);
});
