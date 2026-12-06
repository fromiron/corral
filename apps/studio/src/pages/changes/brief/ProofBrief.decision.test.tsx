// @vitest-environment jsdom
import type { ReviewDecisionView } from '@corral/client';
import type { ProofBriefView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { Button } from '@corral/react/components';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  BASE,
  briefView,
  click,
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

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('@tanstack/react-router', async () => (await import('./brief.fixture.tsx')).routerMock());
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/projects/project/tools' }) }),
}));
vi.mock('../../FilesViews.tsx', () => ({ useBinding: () => ({ binding: null, failed: null }) }));

const session = { sessionId: 'session', projectId: 'project' } as WorkSession;

function services(brief: ProofBriefView) {
  const decisions: ReviewDecisionView[] = [];
  const workspaces = {
    proofBrief: vi.fn(async () => brief),
    verifications: vi.fn(async () => []),
    proofCaptureImageUrl: (_: string, captureId: string) => `/captures/${captureId}.png`,
    captureProofBrief: vi.fn(async () => ({})),
    decisions: vi.fn(async () => [...decisions]),
    integrations: vi.fn(async () => []),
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

it('puts both decisions side by side under the scope sentence, Approve first and primary', async () => {
  services(briefView());
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  const decision = bar(container);
  expect(decision?.className).toContain('sticky');
  expect(decision?.className).toContain('pb-[env(safe-area-inset-bottom)]');
  expect(textOf(decision)).toContain(messages.Review.decisionScope);
  const approve = button(decision, 'Approve these changes');
  const request = button(decision, 'Mark as needing changes');
  expect(approve?.parentElement).toBe(request?.parentElement);
  expect(approve?.parentElement?.className).toContain('grid-cols-2');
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
  const approve = button(decision, 'Approve these changes');
  expect(approve).toBeDefined();
  expect(approve?.disabled).toBe(false);
  expect(isPrimary(approve)).toBe(false);
});

it('offers no decision while base and head are the same tree', async () => {
  const workspaces = services(briefView({ headTree: BASE }));
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  const decision = bar(container);
  expect(decision?.getAttribute('data-state')).toBe('noChanges');
  expect(textOf(decision)).toBe('No changes to judge yet.');
  expect(decision?.querySelectorAll('button')).toHaveLength(0);
  expect(workspaces.decide).not.toHaveBeenCalled();
});

it('shows the read-only sentence in place of the decision when the brief is read only', async () => {
  const workspaces = services(briefView());
  const { container } = await render(<ProofBriefPanel session={session} readOnly />);
  await settle();
  const decision = bar(container);
  expect(textOf(decision)).toBe('Read only on this device. Decide on the computer running Corral.');
  expect(decision?.querySelectorAll('button')).toHaveLength(0);
  expect(container.querySelector('[data-testid="review-decision"]')).toBeNull();
  expect(workspaces.decisions).not.toHaveBeenCalled();
});

it('records the decision for the compared trees and moves focus to its state', async () => {
  const workspaces = services(briefView());
  const { container } = await render(<ProofBriefPanel session={session} />);
  await settle();
  await click(button(bar(container), 'Approve these changes'));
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
  expect(tools(panel.container.querySelector('[data-testid="brief-visual"]'))).toBeDefined();

  services(brief);
  const page = await render(<ProofBriefPanel session={session} frame="page" />);
  await settle();
  const visual = page.container.querySelector('[data-testid="brief-visual"]');
  expect(visual?.querySelector('[data-reason="scenario_not_configured"]')).not.toBeNull();
  expect(tools(visual)).toBeUndefined();
});
