// @vitest-environment jsdom
import { ApiError, type ReviewDecisionView } from '@corral/client';
import type { ProofBriefView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { Button } from '@corral/react/components';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { planFile, resultBundle, wholeCopyPlan } from '../../../workbench/runResult.fixture.ts';
import {
  BASE,
  briefView,
  checksBlock,
  click,
  criteriaBlock,
  HEAD,
  messages,
  OLDER,
  render,
  stale,
  textOf,
  unavailable,
  visualBlock,
} from './brief.fixture.tsx';
import { ProofBriefPanel } from './ProofBrief.tsx';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  binding: null as { id: string } | null,
}));
vi.mock('@tanstack/react-router', async () => (await import('./brief.fixture.tsx')).routerMock());
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/projects/project/tools' }) }),
}));
vi.mock('../../FilesViews.tsx', () => ({
  useBinding: () => ({ binding: fixture.binding, failed: null }),
}));

const session = { sessionId: 'session', projectId: 'project' } as WorkSession;

function services(brief: ProofBriefView) {
  const decisions: ReviewDecisionView[] = [];
  const workspaces = {
    proofBrief: vi.fn(async () => brief),
    verifications: vi.fn(async () => []),
    proofCaptureImageUrl: (_: string, captureId: string) => `/captures/${captureId}.png`,
    captureProofBrief: vi.fn(async () => ({})),
    decisions: vi.fn(async () => [...decisions]),
    decide: vi.fn(
      async (_: string, input: Pick<ReviewDecisionView, 'from' | 'to' | 'decision'>) => {
        decisions.unshift({
          ...input,
          decisionId: `decision_${decisions.length + 1}`,
          note: '',
          createdAt: '2026-12-01T10:00:00.000Z',
          stale: false,
        });
        return decisions[0];
      },
    ),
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
  fixture.binding = null;
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};

const bar = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="brief-decision"]');

const button = (scope: Element | null, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (item) => textOf(item) === label,
  );

/** Whether a button draws as the kit's primary, told by the classes primary adds over tertiary. */
function isPrimary(element: HTMLButtonElement | undefined) {
  const classes = (variant: 'primary' | 'tertiary') => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(<Button variant={variant}>label</Button>);
    return new Set(host.querySelector('button')?.classList);
  };
  const tertiary = classes('tertiary');
  const marks = [...classes('primary')].filter((name) => !tertiary.has(name));
  if (!element) throw new Error('Missing the button');
  return marks.length > 0 && marks.every((name) => element.classList.contains(name));
}

it('puts both decisions side by side, Approve last and primary, with the scope in its name', async () => {
  services(briefView());
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  const decision = bar(container);
  expect(decision?.className).toContain('sticky');
  expect(decision?.className).toContain('pb-[env(safe-area-inset-bottom)]');
  const approve = button(decision, 'Approve all changes');
  const request = button(decision, 'Mark as needing changes');
  expect(approve?.parentElement).toBe(request?.parentElement);
  expect(request?.nextElementSibling).toBe(approve);
  expect(isPrimary(approve)).toBe(true);
  expect(decision?.querySelector('[data-testid="brief-stale-warning"]')).toBeNull();
});

it('warns of stale evidence beside the decision and drops Approve from primary', async () => {
  services(briefView({ overallProvenance: stale(OLDER, HEAD) }));
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  const decision = bar(container);
  expect(textOf(decision?.querySelector('[data-testid="brief-stale-warning"]'))).toBe(
    `Stale evidence. Recorded on ${OLDER.slice(0, 7)}; the target is now ${HEAD.slice(0, 7)}`,
  );
  const approve = button(decision, 'Approve all changes');
  expect(approve).toBeDefined();
  expect(approve?.disabled).toBe(false);
  expect(isPrimary(approve)).toBe(false);
});

it('keeps check and review status without a decision while base and head are the same tree', async () => {
  const workspaces = services(
    briefView({
      headTree: BASE,
      latestVerdict: null,
      autoCapture: {
        revision: 1,
        state: 'approved',
        status: 'completed',
        route: '/checkout',
        routeSource: 'agent_proposal',
        unselectedDetails: [{ name: 'checkout.html', reason: 'not_verified', claimed: true }],
      },
      criteriaMatrix: criteriaBlock({ provenance: unavailable('not_run') }),
      checksCompare: checksBlock({ provenance: unavailable('not_run') }),
      visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
    }),
  );
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  expect(bar(container)).toBeNull();
  const summary = container.querySelector('[data-testid="proof-brief"] > header');
  expect(textOf(container)).not.toContain('/checkout');
  expect(textOf(container)).not.toContain('checkout.html');
  expect(textOf(summary?.firstElementChild)).toBe('No differences between these versions.');
  expect(textOf(summary)).toContain('Checks not configured');
  expect(textOf(summary)).toContain('No review yet');
  expect(textOf(container)).toBe(textOf(summary));
  expect(container.querySelectorAll('button')).toHaveLength(0);
  expect(workspaces.decide).not.toHaveBeenCalled();
});

it('shows the read-only sentence in place of the decision when the brief is read only', async () => {
  const workspaces = services(briefView());
  const { container } = await render(<ProofBriefPanel session={session} readOnly />);
  await settle();
  const decision = bar(container);
  expect(textOf(decision)).toBe('Read only on this device. Decide on the computer running Corral.');
  expect(decision?.querySelectorAll('button')).toHaveLength(0);
  expect(button(container, messages.ProofBrief.visual.capture)).toBeUndefined();
  expect(container.querySelector('[data-testid="review-decision"]')).toBeNull();
  expect(workspaces.decisions).not.toHaveBeenCalled();
});

it('records the decision for the compared trees and moves focus to its state', async () => {
  const workspaces = services(briefView());
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  await click(button(bar(container), 'Approve all changes'));
  await settle();
  expect(workspaces.decide).toHaveBeenCalledWith('session', {
    from: BASE,
    to: HEAD,
    decision: 'approved',
    note: '',
  });
  const state = bar(container)?.querySelector('[data-testid="decision"]');
  expect(textOf(state)).toBe('Approved');
  expect(state?.getAttribute('tabindex')).toBe('-1');
  expect(document.activeElement).toBe(state);
});

it('binds review decisions to the displayed copy generation and pinned PR comparison', async () => {
  const origin = {
    repository: 'acme/widget',
    number: 128,
    headRefName: 'feat/pr-128',
    headSha: 'c'.repeat(40),
    baseRefName: 'main',
    baseSha: 'd'.repeat(40),
    mergeBase: 'e'.repeat(40),
    observedAt: '2026-12-08T08:00:00.000Z',
  };
  const workspaces = services(
    briefView({
      reviewComparison: {
        origin,
        copyGeneration: 4,
        workingTree: HEAD,
        remote: null,
      },
    }),
  );
  const { container } = await render(
    <ProofBriefPanel session={{ ...session, reviewPrOrigin: origin }} />,
  );
  await settle();
  await click(button(bar(container), 'Approve all changes'));
  await settle();
  expect(workspaces.decide).toHaveBeenCalledWith('session', {
    from: BASE,
    to: HEAD,
    decision: 'approved',
    note: '',
    expectedCopyGeneration: 4,
    expectedComparison: {
      headSha: origin.headSha,
      baseRefName: origin.baseRefName,
      baseSha: origin.baseSha,
      mergeBase: origin.mergeBase,
    },
  });
});

it('rereads the Proof Brief when a stale decision returns 409 REVISION_CONFLICT', async () => {
  const workspaces = services(briefView());
  workspaces.decide.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'The displayed Proof Brief comparison changed.'),
  );
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(1);
  await click(button(bar(container), 'Approve all changes'));
  await settle();
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
});

it('reloads decisions and re-shows Approve when copyGeneration advances with identical trees', async () => {
  const origin = {
    repository: 'acme/widget',
    number: 128,
    headRefName: 'feat/pr-128',
    headSha: 'c'.repeat(40),
    baseRefName: 'main',
    baseSha: 'd'.repeat(40),
    mergeBase: 'e'.repeat(40),
    observedAt: '2026-12-08T08:00:00.000Z',
  };
  let generation = 1;
  let staleDecision = false;
  const workspaces = services(
    briefView({
      reviewComparison: { origin, copyGeneration: 1, workingTree: HEAD, remote: null },
    }),
  );
  workspaces.proofBrief.mockImplementation(async () =>
    briefView({
      reviewComparison: { origin, copyGeneration: generation, workingTree: HEAD, remote: null },
    }),
  );
  workspaces.decisions.mockImplementation(async () => [
    {
      decisionId: 'decision_1',
      from: BASE,
      to: HEAD,
      decision: 'approved',
      note: '',
      createdAt: '2026-12-01T10:00:00.000Z',
      stale: staleDecision,
    },
  ]);
  const view = await render(
    <ProofBriefPanel session={{ ...session, reviewPrOrigin: origin }} copyChanged="gen-1" />,
  );
  await settle();
  expect(button(bar(view.container), 'Approve all changes')).toBeUndefined();
  generation = 2;
  staleDecision = true;
  await view.rerender(
    <ProofBriefPanel session={{ ...session, reviewPrOrigin: origin }} copyChanged="gen-2" />,
  );
  await settle();
  expect(button(bar(view.container), 'Approve all changes')).toBeDefined();
});

it('keeps capture and project tools on the panel frame only', async () => {
  const brief = briefView({ visualCompare: visualBlock({ provenance: unavailable('not_run') }) });
  services(brief);
  const panel = await render(<ProofBriefPanel session={session} />);
  await settle();
  const visual = () => panel.container.querySelector('[data-testid="brief-visual"]');
  expect(button(visual(), messages.ProofBrief.visual.capture)).toBeDefined();

  services(brief);
  const page = await render(<ProofBriefPanel session={session} frame="page" />);
  await settle();
  const pageVisual = page.container.querySelector('[data-testid="brief-visual"]');
  expect(pageVisual?.querySelector('[data-testid="unavailable-visual"]')).not.toBeNull();
  expect(button(pageVisual, messages.ProofBrief.visual.capture)).toBeUndefined();
  expect(
    page.container.querySelector('[data-testid="proof-brief"]')?.parentElement?.className,
  ).not.toContain('px-3');
});

it('leads to project tools from the panel frame only when no scenario is set up', async () => {
  const brief = briefView({
    visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
  });
  services(brief);
  const panel = await render(<ProofBriefPanel session={session} />);
  await settle();
  const tools = (scope: Element | null) =>
    [...(scope?.querySelectorAll('a') ?? [])].find(
      (link) => textOf(link) === messages.Checks.openProjectTools,
    );
  expect(tools(panel.container)?.closest('details')?.open).toBe(false);
  expect(tools(panel.container)?.getAttribute('href')?.split('?')[0]).toBe(
    '/projects/project/tools',
  );

  services(brief);
  const page = await render(<ProofBriefPanel session={session} frame="page" />);
  await settle();
  expect(textOf(page.container)).not.toContain('Not configured · Visual comparison');
  expect(tools(page.container)).toBeUndefined();
});

it.each([
  ['an ordinary session', true, session],
  ['a PR review session', false, { ...session, reviewPrOrigin: { number: 128 } } as WorkSession],
] as const)(
  'in %s, offers applying the latest finished run to the source folder with no approval first: %s',
  async (_, applies, own) => {
    fixture.binding = { id: 'binding' };
    const runResultBundle = vi.fn(async () => resultBundle({ runId: 'run_2' }));
    Object.assign(services(briefView()), {
      runResultBundle,
      wholeCopyPlan: vi.fn(async () => wholeCopyPlan([planFile('src/app.ts')])),
    });
    (fixture.services as { transport: unknown }).transport = {
      listRuns: vi.fn(async () => [
        {
          runId: 'run_1',
          sessionId: 'session',
          status: 'succeeded',
          startedAt: '2026-12-01T09:00:00Z',
        },
        {
          runId: 'run_2',
          sessionId: 'session',
          status: 'succeeded',
          startedAt: '2026-12-01T10:00:00Z',
        },
        {
          runId: 'run_9',
          sessionId: 'other',
          status: 'succeeded',
          startedAt: '2026-12-01T11:00:00Z',
        },
      ]),
    };
    const { container } = await render(<ProofBriefPanel session={own} />);
    await settle();
    const apply = button(bar(container), 'Apply 1 file');
    expect(Boolean(apply)).toBe(applies);
    if (!applies) return;
    expect(runResultBundle).toHaveBeenCalledWith('session', 'run_2');
    expect(apply?.disabled).toBe(false);
    expect(isPrimary(apply)).toBe(true);
    expect(isPrimary(button(bar(container), 'Approve all changes'))).toBe(false);
  },
);

it('with no finished run, offers applying the whole worktree, held while a run is going', async () => {
  fixture.binding = { id: 'binding' };
  const runResultBundle = vi.fn(async () => resultBundle({ runId: 'run_1' }));
  const plan = vi.fn(async () => ({
    ...wholeCopyPlan([planFile('src/app.ts')]),
    scope: { kind: 'whole_copy' as const },
  }));
  Object.assign(services(briefView()), {
    runResultBundle,
    wholeCopyPlan: plan,
    integrations: vi.fn(async () => []),
  });
  (fixture.services as { transport: unknown }).transport = {
    listRuns: vi.fn(async () => [
      {
        runId: 'run_1',
        sessionId: 'session',
        status: 'running',
        startedAt: '2026-12-01T09:00:00Z',
      },
    ]),
  };
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  expect(plan).toHaveBeenCalledWith('session', undefined);
  expect(runResultBundle).not.toHaveBeenCalled();
  expect(button(bar(container), 'Apply 1 file')?.disabled).toBe(true);
});

it('says a review session’s decision stays in Corral, in words and not behind an info button', async () => {
  services(briefView());
  const review = { ...session, reviewPrOrigin: { number: 128 } } as WorkSession;
  const { container } = await render(<ProofBriefPanel session={review} />);
  await settle();
  const decision = bar(container);
  const line = [...(decision?.querySelectorAll('p') ?? [])].find(
    (node) => textOf(node) === messages.Review.decisionCorralOnly,
  );
  expect(line).toBeTruthy();
  expect(line?.className).not.toContain('hidden');
});

const pinned = {
  repository: 'acme/widgets',
  number: 128,
  headRefName: 'feature',
  headSha: 'a'.repeat(40),
  baseRefName: 'main',
  baseSha: 'b'.repeat(40),
  mergeBase: 'b'.repeat(40),
  observedAt: '2026-12-01T10:00:00.000Z',
};
const remoteMoved = 'The PR changed on GitHub. Fetch the latest PR commits before deciding.';

it('says the PR moved on GitHub, once in the bar, when the worktree still holds the pinned head', async () => {
  const fetchLatest = vi.fn(async () => {});
  services(
    briefView({
      overallProvenance: { ...stale(HEAD, HEAD), sourceKind: 'pr_review' },
      reviewComparison: {
        origin: pinned,
        workingTree: HEAD,
        remote: {
          headSha: 'c'.repeat(40),
          baseRefName: 'main',
          baseSha: 'b'.repeat(40),
          observedAt: pinned.observedAt,
        },
      },
    }),
  );
  const review = { ...session, reviewPrOrigin: pinned } as WorkSession;
  const { container } = await render(
    <ProofBriefPanel session={review} prRefresh={{ fetching: false, fetchLatest }} />,
  );
  await settle();
  const guide = container.querySelector('[data-testid="brief-review-guide"]');
  expect(button(guide, 'Generate review guide')).toBeUndefined();
  await click(button(guide, 'Fetch latest PR commits'));
  expect(fetchLatest).toHaveBeenCalledOnce();
  expect(textOf(bar(container)?.querySelector('[data-testid="brief-stale-warning"]'))).toBe(
    remoteMoved,
  );
  expect(container.querySelector('[data-testid="brief-stale-detail"]')).toBeNull();
  expect(textOf(container)).not.toContain(`Recorded on ${HEAD.slice(0, 7)}`);
  expect(textOf(container.querySelector('header'))).toContain(remoteMoved);
});

it('keeps the recorded-and-current sentence when the worktree differs from the pinned head', async () => {
  services(
    briefView({
      overallProvenance: { ...stale(OLDER, HEAD), sourceKind: 'pr_review' },
      reviewComparison: { origin: pinned, workingTree: OLDER, remote: null },
    }),
  );
  const review = { ...session, reviewPrOrigin: pinned } as WorkSession;
  const { container } = await render(<ProofBriefPanel session={review} />);
  await settle();
  expect(textOf(bar(container)?.querySelector('[data-testid="brief-stale-warning"]'))).toBe(
    `Stale evidence. Recorded on ${OLDER.slice(0, 7)}; the target is now ${HEAD.slice(0, 7)}`,
  );
  expect(textOf(container)).not.toContain(remoteMoved);
  const guide = container.querySelector('[data-testid="brief-review-guide"]');
  expect(button(guide, 'Generate review guide')).toBeUndefined();
  expect(guide?.querySelector('a')?.getAttribute('href')).toContain('scope=session');
});

it('does not ask to fetch the PR for an old check if the comparison has not moved', async () => {
  services(
    briefView({
      overallProvenance: stale(OLDER, HEAD),
      reviewComparison: { origin: pinned, workingTree: HEAD, remote: null },
    }),
  );
  const { container } = await render(
    <ProofBriefPanel session={{ ...session, reviewPrOrigin: pinned }} />,
  );
  await settle();
  expect(textOf(container)).not.toContain(remoteMoved);
  expect(textOf(bar(container)?.querySelector('[data-testid="brief-stale-warning"]'))).toContain(
    'Stale evidence',
  );
  expect(button(container, 'Generate review guide')).toBeDefined();
});
