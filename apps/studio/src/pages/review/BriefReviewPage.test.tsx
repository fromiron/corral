// @vitest-environment jsdom
import type { WorkSession } from '@corral/core';
import { isNotFound } from '@tanstack/react-router';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadBriefReview } from '../../briefReviewEntry.ts';
import { CHECK_TURN_MS } from '../../workbench/backgroundChecks.ts';
import { bundleCheck, resultBundle } from '../../workbench/runResult.fixture.ts';
import { TopbarSlotContext } from '../../workbench/TopbarSlot.tsx';
import {
  BASE,
  briefView,
  captureOffer,
  checksBlock,
  click,
  HEAD,
  messages,
  observed,
  pair,
  render,
  reviewGuide,
  stale,
  textOf,
  unavailable,
  visualBlock,
} from '../changes/brief/brief.fixture.tsx';
import { BriefReview } from './BriefReviewPage.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  ...(await import('../changes/brief/brief.fixture.tsx')).routerMock(),
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/projects/project/tools' }) }),
}));
vi.mock('../FilesViews.tsx', () => ({ useBinding: () => ({ binding: null, failed: null }) }));

const session = {
  sessionId: 'session',
  projectId: 'project',
  title: 'Tighten the parser',
} as WorkSession;

function services() {
  const workspaces = {
    proofBrief: vi.fn(async () =>
      briefView({ visualCompare: visualBlock({ provenance: unavailable('not_run') }) }),
    ),
    changes: vi.fn(async () => null),
    gitStatus: vi.fn(async () => null),
    verifications: vi.fn(async () => []),
    proofCaptureImageUrl: (_: string, captureId: string) => `/captures/${captureId}.png`,
    captureProofBrief: vi.fn(async () => ({})),
    generateReviewGuide: vi.fn(async () => reviewGuide),
    reviewGuideFile: vi.fn(async () => {
      throw new Error('Pinned Head unavailable');
    }),
    decisions: vi.fn(async () => []),
    integrations: vi.fn(async () => []),
    decide: vi.fn(),
  };
  fixture.services = {
    mode: 'server',
    workspaces,
    harnesses: {
      projectTools: vi.fn(async () => ({
        visualScenarios: [{ scenarioId: 'home', name: 'Home' }],
      })),
    },
    transport: { listRuns: vi.fn(async () => []) },
  };
  return workspaces;
}

beforeEach(() => {
  fixture.services = {};
});

async function show(worktree: boolean) {
  const crumbs = document.createElement('span');
  const actions = document.createElement('div');
  document.body.append(crumbs, actions);
  const view = await render(
    <TopbarSlotContext.Provider value={{ crumbs, actions }}>
      <BriefReview session={session} worktree={worktree} />
    </TopbarSlotContext.Provider>,
  );
  for (let i = 0; i < 4; i++) await act(async () => {});
  return { ...view, crumbs, actions };
}

function linkTo(scope: Element | null, label: string) {
  const link = [...(scope?.querySelectorAll('a') ?? [])].find((a) => textOf(a) === label);
  if (!link) throw new Error(`Missing link to ${label}`);
  return new URL(link.href);
}

it('reads the conversation and whether it has a worktree', async () => {
  const worktree = vi.fn(async () => ({ missing: false }));
  const repository = { getSession: vi.fn(async () => session) };
  await expect(
    loadBriefReview({ repository, workspaces: { worktree } } as never, 'session'),
  ).resolves.toEqual({ session, worktree: true });
  worktree.mockResolvedValueOnce({ missing: true });
  await expect(
    loadBriefReview({ repository, workspaces: { worktree } } as never, 'session'),
  ).resolves.toMatchObject({ worktree: false });
  worktree.mockResolvedValueOnce(null as never);
  await expect(
    loadBriefReview({ repository, workspaces: { worktree } } as never, 'session'),
  ).resolves.toMatchObject({ worktree: false });
  await expect(
    loadBriefReview({ repository, workspaces: null } as never, 'session'),
  ).resolves.toMatchObject({ worktree: false });
});

it('leaves a worktree it could not read to the Brief, which says the failure', async () => {
  const repository = { getSession: vi.fn(async () => session) };
  const worktree = vi.fn(async () => Promise.reject(new Error('offline')));
  await expect(
    loadBriefReview({ repository, workspaces: { worktree } } as never, 'session'),
  ).resolves.toMatchObject({ worktree: true });
});

it('answers not found for a conversation that does not exist', async () => {
  const repository = { getSession: vi.fn(async () => undefined) };
  const failure = await loadBriefReview({ repository, workspaces: null } as never, 'gone').catch(
    (error: unknown) => error,
  );
  expect(isNotFound(failure)).toBe(true);
});

it('says there is no Brief without a worktree and leads back to the conversation', async () => {
  services();
  const { container } = await show(false);
  const empty = container.querySelector('[data-slot="empty-state"]');
  expect(textOf(empty?.querySelector('b'))).toBe(messages.ProofBrief.noWorktree);
  expect(linkTo(empty, messages.ProofBrief.openConversation).pathname).toBe('/sessions/session');
  expect(container.querySelector('[data-testid="proof-brief"]')).toBeNull();
});

it('reads the Brief alone in the page frame, with no capture or setup action', async () => {
  const workspaces = services();
  const { container, crumbs, actions } = await show(true);
  expect(container.querySelectorAll('main')).toHaveLength(1);
  expect(container.querySelector('main [data-testid="proof-brief"]')).not.toBeNull();
  expect(workspaces.proofBrief).toHaveBeenCalledWith('session', 'en', {
    readOnly: true,
    includeDetails: true,
  });
  const visual = container.querySelector('[data-testid="brief-visual"]');
  expect(visual?.querySelector('[data-testid="unavailable-visual"]')).not.toBeNull();
  expect(
    [...(visual?.querySelectorAll('button') ?? [])].map((button) => textOf(button)),
  ).not.toContain(messages.ProofBrief.visual.capture);
  expect(textOf(crumbs.querySelector('[data-testid="review-session-title"]'))).toBe(
    'Tighten the parser',
  );
  expect(document.activeElement).toBe(container.querySelector('[data-slot="page-title"]'));
  const back = linkTo(actions, messages.ProofBrief.backToChanges);
  expect(back.pathname).toBe('/sessions/session');
  expect(Object.fromEntries(back.searchParams)).toEqual({ panel: 'changes', brief: 'true' });
  expect(container.querySelector('[data-testid="brief-decision"]')).toBeNull();
  expect(container.querySelector('[data-testid="review-decision"]')).toBeNull();
  expect(textOf(container)).not.toContain(messages.ProofBrief.readOnly);
  expect(workspaces.decisions).not.toHaveBeenCalled();
  expect(workspaces.verifications).not.toHaveBeenCalled();
  expect(workspaces.gitStatus).not.toHaveBeenCalled();
  expect(workspaces.changes).not.toHaveBeenCalled();
  expect((fixture.services.transport as { listRuns: unknown }).listRuns).not.toHaveBeenCalled();
});

function checkedBrief(current: boolean) {
  const provenance = current ? observed() : stale();
  return {
    ...briefView({
      latestVerdict: null,
      overallProvenance: provenance,
      checksCompare: checksBlock({
        provenance,
        rows: [
          {
            commandId: 'command_unit',
            name: 'Unit',
            base: { verdict: 'pass', provenance: observed(BASE) },
            head: { verdict: 'pass', provenance },
            change: 'unchanged',
          },
        ],
      }),
    }),
    details: {
      presentation: {
        run: { runId: 'run_2', status: 'succeeded' as const, matches: true },
        excerpts: [],
        sources: [],
        provisional: false,
      },
      workingHead: HEAD,
      reports: [],
      scenarios: [],
    },
  };
}

it('refreshes the standalone reader when checks settle without losing the open check, scroll or focus', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const workspaces = services();
  const refresh = Promise.withResolvers<void>();
  workspaces.proofBrief
    .mockResolvedValueOnce(checkedBrief(false))
    .mockImplementation(() => refresh.promise.then(() => checkedBrief(true)));
  const sessionReview = { guide: false, check: null, integration: null, pullRequest: null };
  const runResultBundle = vi
    .fn()
    .mockResolvedValueOnce(
      resultBundle({
        sessionReview,
        checkQueue: [
          { commandId: 'command_unit', name: 'Unit', state: 'running', reason: null, attempts: 1 },
        ],
      }),
    )
    .mockResolvedValue(
      resultBundle({ sessionReview, checks: [bundleCheck('unit', 'pass', { tree: HEAD })] }),
    );
  Object.assign(workspaces, { runResultBundle, worktree: async () => ({ missing: false }) });
  const repository = { getSession: async () => session };
  const entry = await loadBriefReview({ repository, workspaces } as never, 'session', 'en');
  const { container } = await render(<BriefReview {...entry} />);
  const header = () => textOf(container.querySelector('header'));
  expect(header()).toContain(messages.ReviewEvidence.earlierChecks);
  const page = container.querySelector<HTMLElement>('main > .overflow-y-auto');
  const details = container.querySelector<HTMLDetailsElement>(
    '[data-testid="brief-review-details"]',
  );
  if (!page || !details) throw new Error('Missing reader or review details');
  await click(details.querySelector('summary'));
  const check = details.querySelector<HTMLButtonElement>('[data-testid="checks-table"] button');
  if (!check) throw new Error('Missing check disclosure');
  await click(check);
  check.focus();
  page.scrollTop = 120;
  const expectReadingPosition = () => {
    expect(details.open).toBe(true);
    expect(check.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(check);
    expect(page.scrollTop).toBe(120);
  };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
  });
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
  expect(header()).toContain(messages.ReviewEvidence.earlierChecks);
  expectReadingPosition();
  await act(async () => refresh.resolve());
  expect(header()).not.toContain(messages.ReviewEvidence.earlierChecks);
  expect(header()).toContain('1 check passed');
  expectReadingPosition();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS * 3);
  });
  expect(runResultBundle).toHaveBeenCalledTimes(2);
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
  expect(workspaces.proofBrief).toHaveBeenLastCalledWith('session', 'en', {
    readOnly: true,
    includeDetails: true,
  });
});

it('links the files in the read-only comparison without asking Git to pin a second snapshot', async () => {
  const workspaces = services();
  const result = {
    ...briefView(),
    details: {
      workingHead: HEAD,
      reports: [],
      scenarios: [],
      files: [
        {
          path: 'src/reader.ts',
          status: 'modified',
          additions: 2,
          deletions: 1,
          binary: false,
          provenance: 'external_observed',
          beforeBlob: 'a',
          afterBlob: 'b',
        },
      ],
    },
  };
  workspaces.proofBrief.mockResolvedValue(result);
  const { container } = await show(true);
  const link = container.querySelector<HTMLAnchorElement>('a[data-review-file="src/reader.ts"]');
  if (!link) throw new Error('Missing reader file link');
  expect(link.pathname).toBe('/sessions/session');
  expect(new URL(link.href).searchParams.get('file')).toBe('src/reader.ts');
  expect(workspaces.changes).not.toHaveBeenCalled();
});

it('shows an already loaded comparison on the first paint and reads again on a later visit', async () => {
  const workspaces = services();
  Object.assign(workspaces, { worktree: async () => ({ missing: false }) });
  const repository = { getSession: async () => session };
  const entry = await loadBriefReview({ repository, workspaces } as never, 'session', 'en');
  await workspaces.proofBrief.mock.results[0]?.value;
  let visible = false;
  const { rerender, container } = await render(
    <div
      ref={(node) => {
        if (node) visible = !!node.querySelector('[data-testid="brief-visual"]');
      }}
    >
      <BriefReview {...entry} />
    </div>,
  );
  expect(visible).toBe(true);
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(1);
  await rerender(null);
  workspaces.proofBrief.mockRejectedValueOnce(new Error('Offline'));
  await rerender(<BriefReview {...entry} />);
  expect(textOf(container.querySelector('[role=alert]'))).toContain('Offline');
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
});

it('uses the request begun on entry only once and lets a failed reader retry', async () => {
  const workspaces = services();
  Object.assign(workspaces, { worktree: async () => ({ missing: false }) });
  const repository = { getSession: async () => session };
  workspaces.proofBrief.mockRejectedValueOnce(new Error('Offline'));
  const entry = await loadBriefReview({ repository, workspaces } as never, 'session', 'en');
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(1);
  const { container } = await render(<BriefReview {...entry} />);
  expect(textOf(container.querySelector('[role=alert]'))).toContain('Offline');
  await click(container.querySelector('[role=alert] button'));
  expect(container.querySelector('[data-testid=proof-brief]')).not.toBeNull();
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
});

it('shows the saved review guide on the reader without a generation action', async () => {
  const workspaces = services();
  workspaces.proofBrief.mockResolvedValue(
    briefView({ reviewGuide: { ...reviewGuide, status: 'stale', staleReason: 'base_changed' } }),
  );
  const { container } = await show(true);
  const guide = container.querySelector('[data-testid="brief-review-guide"]');
  expect(textOf(guide)).toContain('Read the parser');
  expect(textOf(guide)).toContain('Agent summary');
  expect(textOf(guide)).toContain('Stale');
  expect(textOf(container)).not.toMatch(/Generate review guide|Regenerate/);
  expect(workspaces.generateReviewGuide).not.toHaveBeenCalled();
});

it('opens a reader anchor with the saved Head and both line numbers', async () => {
  const workspaces = services();
  workspaces.proofBrief.mockResolvedValue(briefView({ reviewGuide }));
  const { container } = await show(true);
  const guide = container.querySelector('[data-testid="brief-review-guide"]');
  await click(
    [...(guide?.querySelectorAll('button, a') ?? [])].find(
      (element) => textOf(element) === 'src/parser.ts:12–15',
    ),
  );
  expect(workspaces.reviewGuideFile).toHaveBeenCalledWith('session', {
    guideId: reviewGuide.guideId,
    headTree: HEAD,
    path: 'src/parser.ts',
    line: 12,
    endLine: 15,
  });
  expect(workspaces.generateReviewGuide).not.toHaveBeenCalled();
});

it('refreshes the standalone reader after capture and preserves open details, focus and scroll', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const workspaces = services();
  const active = { state: 'approved', revision: 4, status: 'capturing', runId: 'run_2' } as const;
  const done = { ...active, status: 'completed' } as const;
  workspaces.proofBrief
    .mockResolvedValueOnce({ ...checkedBrief(true), autoCapture: active })
    .mockResolvedValue({
      ...checkedBrief(true),
      autoCapture: done,
      visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
    });
  const runResultBundle = vi
    .fn()
    .mockResolvedValueOnce(resultBundle({ autoCapture: active }))
    .mockResolvedValue(resultBundle({ autoCapture: done }));
  Object.assign(workspaces, { runResultBundle });
  const { container } = await show(true);
  expect(textOf(container)).toContain('Capturing screens');
  const page = container.querySelector<HTMLElement>('main > .overflow-y-auto');
  const details = container.querySelector<HTMLDetailsElement>(
    '[data-testid="brief-review-details"]',
  );
  if (!details || !page) throw new Error('Missing review');
  const summary = details.querySelector('summary');
  await click(summary);
  summary?.focus();
  page.scrollTop = 100;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
  });
  expect(container.querySelector('[data-primary="visual"] img')).not.toBeNull();
  expect(document.activeElement).toBe(summary);
  expect(page.scrollTop).toBe(100);
  expect(details.open).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS * 2);
  });
  expect(runResultBundle).toHaveBeenCalledTimes(2);
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
});

it.each(['ko', 'en'] as const)(
  'never asks for a missing path on /review/$sessionId in %s',
  async (locale) => {
    const workspaces = services();
    Object.assign(workspaces, { retryProofAutoCapture: vi.fn() });
    workspaces.proofBrief.mockResolvedValue({
      ...checkedBrief(true),
      autoCapture: {
        state: 'approved',
        revision: 4,
        status: 'skipped',
        canRetry: true,
        needsRoutePrompt: true,
        runId: 'run_2',
      },
    });
    const { container } = await render(
      <BriefReview session={session} worktree />,
      undefined,
      locale,
    );
    expect(container.querySelector('[data-testid="proof-brief"]')).not.toBeNull();
    expect(container.querySelector('input[name="route"]')).toBeNull();
    expect(textOf(container)).not.toMatch(
      /바뀐 화면의 경로|Couldn’t find the changed screen|화면 찍기|Capture screen/,
    );
  },
);

it.each(['idle', 'failed', 'completed'] as const)(
  'shows no approval, retry or route controls for %s in the reader',
  async (status) => {
    const workspaces = services();
    Object.assign(workspaces, {
      decideProjectAutoCapture: vi.fn(),
      retryProofAutoCapture: vi.fn(),
    });
    workspaces.proofBrief.mockResolvedValue({
      ...checkedBrief(true),
      autoCapture: {
        state: 'ask',
        revision: 4,
        status,
        ...(status === 'idle' ? { offer: captureOffer } : {}),
      },
      visualCompare: visualBlock({ pairs: [pair({ pixelDiffRatio: 0 })], provenance: observed() }),
    });
    const { container } = await show(true);
    expect(textOf(container)).not.toMatch(
      /Allow and compare|Compare this time only|Retry capture|Specify route/,
    );
    expect(container.querySelector('[data-testid="brief-visual"]')?.closest('details')?.open).toBe(
      false,
    );
  },
);
