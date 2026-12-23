// @vitest-environment jsdom
import type {
  PrBodySync,
  PullRequestCheckLog,
  PullRequestCheckLogQuery,
  PullRequestDetail,
  PullRequestDiff,
  PullRequestDiffQuery,
  PullRequestTimeline,
  RerunPullRequestChecks,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import type { SessionSearch } from '../panels/routes.ts';
import { PullRequestPanel } from './PullRequestPanel.tsx';

const f = vi.hoisted(() => ({ services: {} as object }));
vi.mock('../../services.tsx', () => ({ useServices: () => f.services }));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/settings' }) }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/settings">{children}</a>,
  useNavigate: () => () => {},
}));
vi.mock('../../router.tsx', () => ({ reviewRoute: {} }));
vi.mock('../../pages/changes/ReviewPage.tsx', () => ({
  ProofBriefPanel: ({ fileLink }: { fileLink: (p: string) => React.ReactElement }) => (
    <div>Session evidence{fileLink('src/a.ts')}</div>
  ),
  FileDiff: () => <div>Full diff</div>,
  CommentsPanel: () => <div>Local comments</div>,
}));
Element.prototype.getAnimations ??= () => [];
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
const repository = 'org/repo',
  number = 7,
  headSha = 'a'.repeat(40),
  baseSha = 'b'.repeat(40),
  date = '2026-01-01T00:00:00Z';
const trees = { baseTree: 'c'.repeat(40), headTree: 'd'.repeat(40) },
  remote = { ...trees, mergeBase: 'e'.repeat(40) };
const common = {
  repository,
  number,
  headSha,
  baseSha,
  viewer: 'user',
  truncated: false,
  reason: null,
};
const identity = { ...remote, baseSha, headSha, viewer: 'user', copyGeneration: 2 };
const file = {
  path: 'src/a.ts',
  status: 'modified',
  binary: false,
  incomplete: false,
  reason: null,
  previousPath: null,
  additions: 1,
  deletions: 1,
};
const block = '<!-- corral:evidence:start v1 -->\n## Evidence here\n<!-- corral:evidence:end -->';
const detail: PullRequestDetail = {
  ...common,
  pr: {
    number,
    url: 'https://github.com/org/repo/pull/7',
    title: 'Long title '.repeat(12),
    state: 'open',
    isDraft: false,
    checks: null,
    review: null,
    headSha,
    headRefName: 'topic',
    baseRefName: 'main',
    conflicting: false,
  },
  author: 'dev',
  updatedAt: date,
  observedAt: date,
  changedFiles: 1,
  additions: 1,
  deletions: 1,
  labels: ['urgent'],
  reviewers: [],
  currentChecks: [
    { name: 'build', workflow: 'CI', url: null, status: 'passed', runId: null, jobId: null },
  ],
  body: block,
  context: 'author',
  comparison: { local: trees, remote, status: 'matched', reason: null },
  comparisonIdentity: identity,
  sync: { status: 'stale', action: 'refresh', reason: 'Refresh evidence' },
  mergeTarget: {
    repository,
    number,
    copyGeneration: 2,
    head: { branch: 'topic', commit: headSha },
    base: { branch: 'main', commit: baseSha },
  },
};
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name,
  );
const click = async (el: HTMLElement | undefined) => {
  expect(el).toBeDefined();
  await act(async () => el?.click());
};
const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) =>
    b.textContent?.includes(name),
  );
const text = () => document.body.textContent;
async function setup(
  patch: Partial<PullRequestDetail> = {},
  start?: SessionSearch['prView'],
  generation = 2,
  locale: 'en' | 'ko' = 'en',
) {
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
      disconnect() {}
      unobserve() {}
    },
  );
  const data = { ...detail, ...patch };
  const timeline = vi.fn(
    async (): Promise<PullRequestTimeline> => ({ ...common, items: [], nextCursor: null }),
  );
  const diff = vi.fn(
    async (_id: string, q: PullRequestDiffQuery): Promise<PullRequestDiff> => ({
      ...common,
      source:
        data.context === 'author' && data.comparison.status === 'matched'
          ? 'local_copy'
          : 'gh_diff',
      nextCursor: null,
      files: [file],
      file: q.file
        ? {
            ...file,
            before: 'old',
            after: 'new',
            patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new',
            ...(data.context === 'unlinked' ? { incomplete: true, reason: 'patch_limit' } : {}),
          }
        : null,
      truncated: data.context === 'unlinked',
    }),
  );
  const target = {
    sessionId: 's',
    projectId: 'p',
    bindingId: 'b',
    hostId: 'h',
    copyGeneration: generation,
  };
  const readDocument = vi.fn(async () => ({
    path: file.path,
    target,
    content: { kind: 'text', text: 'new' },
  }));
  const attach = vi.fn(async () => ({ state: 'written' })),
    refresh = vi.fn(async () => ({
      sync: { ...data.sync, status: 'synced', action: null },
      state: 'written',
    }));
  const checkLog = vi.fn(
    async (_id: string, q: PullRequestCheckLogQuery): Promise<PullRequestCheckLog> => ({
      jobId: q.jobId,
      step: 'Run tests',
      firstLine: 41,
      lines: [
        { text: 'setup', error: false },
        { text: `broken ${q.jobId}`, error: true },
      ],
      truncated: true,
    }),
  );
  const rerun = vi.fn(async (_id: string, q: RerunPullRequestChecks) => ({
    runs: q.runIds.map((runId) => ({ runId, status: 'requested' as const })),
  }));
  const open = vi.fn(),
    changes = vi.fn(async () => ({ from: trees.baseTree, to: trees.headTree, files: [file] }));
  f.services = {
    workspaceId: 'h',
    automation: {},
    workspaces: {
      pullRequestDetail: async () => data,
      pullRequestTimeline: timeline,
      pullRequestDiff: diff,
      pullRequestCheckLog: checkLog,
      rerunPullRequestChecks: rerun,
      comments: async () => [],
      decisions: async () => [
        {
          decisionId: 'j',
          from: trees.baseTree,
          to: trees.headTree,
          decision: 'approved',
          note: 'Looks good',
          createdAt: date,
        },
      ],
      changes,
      addPullRequestEvidenceBlock: attach,
      refreshPullRequestEvidenceBlock: refresh,
      readDocument,
      worktree: async () => target,
      fileVersions: async () => ({ path: file.path, after: { kind: 'text', text: 'new' } }),
    },
  };
  const session = {
    sessionId: 's',
    projectId: 'p',
    ...(data.context === 'review'
      ? {
          reviewPrOrigin: {
            repository,
            number,
            headSha,
            baseSha: 'f'.repeat(40),
            baseRefName: 'main',
            headRefName: 'topic',
          },
        }
      : {}),
  } as WorkSession;
  const container = document.createElement('div');
  container.style.width = '360px';
  document.body.append(container);
  root = createRoot(container);
  function Host({ visible }: { visible: boolean }) {
    const [search, set] = useState<SessionSearch>({ prView: start });
    return (
      <IntlProvider timeZone="UTC" locale={locale} messages={locale === 'en' ? messages : ko}>
        <PullRequestPanel
          session={session}
          repository={repository}
          number={number}
          visible={visible}
          search={search}
          onView={(prView, prFile) => set({ prView, prFile })}
          onDocument={open}
          runs={[]}
        />
      </IntlProvider>
    );
  }
  const render = async (visible: boolean) =>
    act(async () => root.render(<Host visible={visible} />));
  await render(true);
  return { checkLog, rerun, timeline, diff, attach, refresh, readDocument, open, changes, render };
}
it('keeps one active Brief and defers timeline and code until chosen', async () => {
  const f = await setup();
  expect(text()).toContain('Session evidence');
  expect(button('Merge PR')).toBeDefined();
  expect(f.timeline).not.toHaveBeenCalled();
  expect(f.diff).not.toHaveBeenCalled();
  await f.render(false);
  expect(text()).not.toContain('Session evidence');
  await f.render(true);
  await click(tab('Timeline'));
  expect(text()).toContain('Looks good');
  expect(text()).toContain('Local only');
  expect(f.diff).not.toHaveBeenCalled();
  await click(tab('Code'));
  await click(button(file.path));
  expect(text()).toContain('Full diff');
  expect(text()).toContain('Local comments');
});
it.each(['binary', 'more_files'])(
  'keeps complete text and local comments on a page limited by %s',
  async (reason) => {
    const f = await setup();
    const normal = f.diff.getMockImplementation()!;
    f.diff.mockImplementation(async (id, q) => ({
      ...(await normal(id, q)),
      truncated: true,
      reason,
      nextCursor: reason === 'more_files' ? '2' : null,
      files:
        reason === 'binary'
          ? [file, { ...file, path: 'logo.png', binary: true, incomplete: true, reason }]
          : [file],
    }));
    await click(tab('Code'));
    await click(button(file.path));
    expect(text()).toContain('Truncated · ' + reason);
    expect(text()).toContain('Full diff');
    expect(text()).toContain('Local comments');
    expect(f.diff).toHaveBeenCalledTimes(2);
  },
);
it('shows the selected binary file without offering local comments', async () => {
  const f = await setup();
  const normal = f.diff.getMockImplementation()!;
  f.diff.mockImplementation(async (id, q) => {
    const result = await normal(id, q);
    const binary = { ...file, path: 'logo.png', binary: true, incomplete: true, reason: 'binary' };
    return {
      ...result,
      files: [file, binary],
      file: q.file ? { ...binary, before: null, after: null, patch: null } : null,
      truncated: true,
      reason: 'binary',
    };
  });
  await click(tab('Code'));
  await click(button('logo.png'));
  expect(text()).toContain(messages.PrPanel.binary);
  expect(text()).not.toContain('Full diff');
  expect(text()).not.toContain('Local comments');
});
it('restores a saved path on a later page and queries the file at the same cursor', async () => {
  const f = await setup({ changedFiles: 101 });
  const normal = f.diff.getMockImplementation()!;
  f.diff.mockImplementation(async (id, q) => {
    const result = await normal(id, q);
    return q.cursor === '2'
      ? result
      : {
          ...result,
          files: [{ ...file, path: 'first.ts' }],
          truncated: true,
          reason: 'more_files',
          nextCursor: '2',
        };
  });
  await click(tab('Code'));
  await click(button(messages.PrPanel.moreItems));
  await click(button(file.path));
  await f.render(false);
  f.diff.mockClear();
  await f.render(true);
  expect(button(file.path)?.getAttribute('aria-pressed')).toBe('true');
  expect(text()).toContain('Full diff');
  expect(f.diff).toHaveBeenLastCalledWith(
    's',
    expect.objectContaining({
      cursor: '2',
      file: file.path,
      expectedHeadSha: headSha,
      expectedBaseSha: baseSha,
      expectedViewer: 'user',
    }),
  );
});
it.each([null, 'missing_files', 'more_files'])(
  'returns to the list for an unrestorable path (%s)',
  async (reason) => {
    const f = await setup();
    await click(button(file.path));
    await f.render(false);
    f.diff.mockClear().mockImplementation(async (_id, q) => ({
      ...common,
      source: 'gh_diff',
      file: null,
      files: [{ ...file, path: q.cursor ? 'last.ts' : 'other.ts' }],
      truncated: !!reason,
      reason,
      nextCursor: reason === 'more_files' ? '2' : null,
    }));
    await f.render(true);
    expect(text()).toContain(
      reason ? 'Could not check all changed files.' : messages.PrPanel.notChanged,
    );
    expect(f.diff.mock.calls.length).toBeLessThanOrEqual(2);
    await click(button('Back to changed files'));
    expect(button('other.ts')).toBeDefined();
    expect(text()).not.toContain('Back to changed files');
    await f.render(false);
    await f.render(true);
    expect(text()).not.toContain('Back to changed files');
  },
);
it.each(['en', 'ko'] as const)(
  'groups large counts and localizes review states in %s',
  async (locale) => {
    const labels = (locale === 'en' ? messages : ko).PrPanel;
    const f = await setup(
      {
        changedFiles: 1024,
        additions: 1126,
        deletions: 2000,
        reviewers: [
          { name: 'dev', state: 'aPpRoVeD' },
          { name: 'team', state: 'REQUESTED' },
          { name: 'guest', state: 'FUTURE_STATE' },
        ],
        truncated: true,
      },
      'summary',
      2,
      locale,
    );
    expect(text()).toContain(locale === 'en' ? '1,024 files' : '파일 1,024개');
    expect(text()).toContain('+1,126');
    expect(text()).toContain('−2,000');
    expect(text()).toContain(labels.reviewState.approved);
    expect(text()).toContain(labels.reviewState.requested);
    expect(text()).toContain(labels.reviewState.unknown);
    expect(text()).not.toContain('FUTURE_STATE');
    expect(text()).toContain(labels.truncated);
    expect(text()).not.toContain(`${labels.truncated} ·`);
    f.timeline.mockResolvedValueOnce({
      ...common,
      nextCursor: null,
      truncated: true,
      reason: '  ',
      items: [
        {
          kind: 'review',
          id: 'r',
          author: 'dev',
          createdAt: date,
          body: 'Please revise.',
          url: detail.pr.url,
          threadId: null,
          reviewState: 'CHANGES_REQUESTED',
          path: null,
          line: null,
        },
      ],
    });
    await click(tab(labels.timeline));
    expect(text()).toContain(labels.reviewState.changes_requested);
    expect(text()).not.toContain('CHANGES_REQUESTED');
    expect(text()).toContain(labels.truncated);
    expect(text()).not.toContain(`${labels.truncated} ·`);
  },
);

it('retains local Brief on base mismatch without attributing a patch to local changes', async () => {
  const f = await setup({
    comparison: {
      local: { ...trees, baseTree: headSha },
      remote,
      status: 'stale',
      reason: 'comparison_changed',
    },
    comparisonIdentity: null,
    mergeTarget: undefined,
  });
  expect(text()).toContain('Stale');
  expect(text()).toContain('Session evidence');
  expect(button('Merge PR')).toBeUndefined();
  await click(tab('Code'));
  await click(button(file.path));
  expect(text()).not.toContain('Local comments');
  expect(f.changes).not.toHaveBeenCalled();
});
it('offers a pinned review refresh on a base-only move and never publishes or merges', async () => {
  await setup({ context: 'review' });
  expect(text()).toContain('Session evidence');
  expect(button(messages.PullRequests.fetchLatest)).toBeDefined();
  expect(button('Merge PR')).toBeUndefined();
  expect(button('Refresh evidence')).toBeUndefined();
});
it('defaults a stack parent to read-only Summary even when trees coincide', async () => {
  await setup({ context: 'unlinked' });
  expect(tab('Summary')?.getAttribute('aria-selected')).toBe('true');
  expect(button('Merge PR')).toBeUndefined();
  expect(button('Refresh evidence')).toBeUndefined();
  await click(tab('Code'));
  await click(button(file.path));
  expect(document.querySelector('pre')?.textContent).toBe(
    '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new',
  );
  expect(text()).not.toContain('Truncated · —');
  expect(text()).toContain('Truncated · patch_limit');
  expect(text()).toContain('Truncated');
  expect(text()).not.toContain('Full diff');
  expect(text()).not.toContain('Local comments');
});
it.each([2, 3])(
  'renders prose and the v1 card and validates the checkout generation %i',
  async (generation) => {
    const f = await setup(
      {
        body:
          '<script>oops()</script>\n\n![tracking](https://bad.example/img)\n\n[valid](src/a.ts) [up](../x) [abs](/x) [encoded](%2e%2e/x)\n\n~~~corral-canvas\n<html></html>\n~~~\n\n' +
          block,
      },
      'summary',
      generation,
    );
    expect(document.querySelector('img,script,iframe')).toBeNull();
    expect(text()).toContain('Evidence here');
    expect(button('Open Brief')).toBeDefined();
    for (const invalid of ['up', 'abs', 'encoded']) expect(button(invalid)).toBeUndefined();
    await click(button('valid'));
    expect(f.readDocument).toHaveBeenCalledOnce();
    expect(f.open).toHaveBeenCalledTimes(generation === 2 ? 1 : 0);
  },
);
it.each([
  'no_markers',
  'stale',
  'pending_input',
  'section_removed',
  'edited_listener',
  'cap_reached',
] as const)('uses the server sync action only for %s', async (status) => {
  const action: PrBodySync['action'] =
    status === 'no_markers' ? 'attach' : status === 'stale' ? 'refresh' : null;
  const f = await setup({
    body: action === 'attach' ? '' : block,
    sync: { status, reason: 'Server reason', action },
  });
  expect(text()).toContain('Server reason');
  if (action) expect(text()).toContain(messages.PrPanel.race);
  if (action === 'attach') {
    await click(button(messages.PullRequests.addEvidenceBlock));
    expect(f.attach).toHaveBeenCalledWith('s', 7);
  } else if (action === 'refresh') {
    await click(button('Refresh evidence'));
    expect(f.refresh).toHaveBeenCalledWith(
      's',
      expect.objectContaining({
        comparisonIdentity: identity,
        branch: 'topic',
        expectedHeadSha: headSha,
        expectedRepository: repository,
        number,
        operationId: expect.any(String),
      }),
    );
  } else {
    expect(button('Refresh evidence')).toBeUndefined();
    expect(button(messages.PullRequests.addEvidenceBlock)).toBeUndefined();
  }
});
it('refuses a stale refresh when the visible body contains repeated markers', async () => {
  await setup({ body: block + '\n' + block });
  expect(button('Refresh evidence')).toBeUndefined();
});
it('reuses the exact refresh operation after an uncertain result across tab switches', async () => {
  const f = await setup();
  f.refresh.mockRejectedValueOnce(new Error('lost'));
  await click(button('Refresh evidence'));
  expect(text()).toContain(messages.PrPanel.writeFailed);
  await click(tab('Summary'));
  await click(button('Refresh evidence'));
  expect(f.refresh.mock.calls).toHaveLength(2);
  expect(f.refresh.mock.calls[1]).toEqual(f.refresh.mock.calls[0]);
});
it('opens a Brief file in the PR Code view', async () => {
  const f = await setup();
  await click(button(file.path));
  expect(tab('Code')?.getAttribute('aria-selected')).toBe('true');
  expect(f.diff).toHaveBeenLastCalledWith('s', {
    expectedRepository: repository,
    number,
    expectedHeadSha: headSha,
    expectedBaseSha: baseSha,
    expectedViewer: 'user',
    file: file.path,
  });
});

const failing = (name: string, runId: string | null, jobId: string | null) => ({
  name,
  workflow: 'CI',
  status: 'failed' as const,
  url: `https://github.com/org/repo/actions/runs/${runId}/job/${jobId}`,
  runId,
  jobId,
});
const passing = { ...failing('lint', '1', '12'), status: 'passed' as const };
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[aria-expanded]')].find((b) =>
    b.textContent?.includes(name),
  );
it('opens the checks view from the header and shows each error once', async () => {
  const f = await setup({
    currentChecks: [passing, failing('unit', '1', '10'), failing('e2e', '1', '11')],
  });
  expect(f.checkLog).not.toHaveBeenCalled();
  await click(button('Checks Passed 1 Failed 2 '));
  expect(f.checkLog.mock.calls.map(([, q]) => q.jobId)).toEqual(['10', '11']);
  const log = document.querySelector('[aria-label="Run tests log"]');
  expect(log?.textContent).toContain('40 earlier lines omitted');
  expect(log?.textContent).toContain('42Error broken 10');
  expect(text()?.split('broken 10')).toHaveLength(2);
  expect(row('unit')?.getAttribute('aria-expanded')).toBe('true');
  await click(row('e2e'));
  expect(row('unit')?.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('[data-error]')?.textContent).toContain('broken 11');
  await click(tab('Timeline'));
  await click(tab('Checks'));
  expect(f.checkLog).toHaveBeenCalledTimes(2);
});
it('names a missing log without hiding the others and retries only a failed read', async () => {
  const g = await setup({
    currentChecks: [
      failing('gone', '1', '10'),
      failing('flaky', '1', '11'),
      failing('ext', null, null),
    ],
  });
  const normal = g.checkLog.getMockImplementation()!;
  let down = true;
  g.checkLog.mockImplementation(async (id, q) => {
    if (q.jobId === '10') return { jobId: '10', unavailable: 'no_log' };
    if (down) throw new Error('offline');
    return normal(id, q);
  });
  await click(tab('Checks'));
  expect(text()).toContain(messages.PrPanel.logMissing);
  expect(row('gone')).toBeUndefined();
  expect(row('ext')).toBeUndefined();
  expect(row('flaky')?.getAttribute('aria-expanded')).toBe('true');
  expect(text()).toContain(messages.PrPanel.logFailed);
  down = false;
  await click(button(messages.PrPanel.retryLog));
  expect(text()).toContain('broken 11');
  expect(g.checkLog.mock.calls.filter(([, q]) => q.jobId === '10')).toHaveLength(1);
});
it('reruns failed checks of its own PR and shows them pending until a new job arrives', async () => {
  const busy = { ...failing('slow', '2', '21'), status: 'pending' as const };
  const f = await setup({
    currentChecks: [failing('unit', '1', '10'), failing('held', '2', '20'), busy],
  });
  await click(tab('Checks'));
  await click(button(messages.PrPanel.rerunChecks));
  expect(f.rerun).toHaveBeenCalledExactlyOnceWith('s', {
    operationId: expect.any(String),
    expectedRepository: repository,
    number,
    expectedHeadSha: headSha,
    runIds: ['1'],
  });
  expect(button('Checks Pending 2 Failed 1 ')).toBeDefined();
  expect(row('unit')).toBeUndefined();
  expect(button(messages.PrPanel.rerunChecks)).toBeUndefined();
});
it('keeps one operation while the rerun answer is lost and offers none for another PR', async () => {
  const f = await setup({ currentChecks: [failing('unit', '1', '10')] }, 'checks');
  f.rerun.mockRejectedValueOnce(new TypeError('network'));
  await click(button(messages.PrPanel.rerunChecks));
  expect(text()).toContain(messages.PrPanel.rerunProblem.unknown);
  await click(button(messages.PrPanel.rerunChecks));
  const ids = f.rerun.mock.calls.map(([, q]) => q.operationId);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  await act(async () => root.unmount());
  document.body.replaceChildren();
  const other = await setup(
    { context: 'review', currentChecks: [failing('unit', '1', '10')] },
    'checks',
  );
  expect(other.checkLog).toHaveBeenCalledOnce();
  expect(button(messages.PrPanel.rerunChecks)).toBeUndefined();
});
