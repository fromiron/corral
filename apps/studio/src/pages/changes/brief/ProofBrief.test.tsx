// @vitest-environment jsdom
import { ApiError, type BriefPart, type FileChangeView } from '@corral/client';
import type {
  AutoCaptureOffer,
  ExternalTurnView,
  ProofBriefAutoCapture,
  ProofBriefView,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { AnswerHostContext, Provenance } from '@corral/react/components';
import { act } from 'react';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_TURN_MS } from '../../../workbench/backgroundChecks.ts';
import { resultBundle } from '../../../workbench/runResult.fixture.ts';
import { useRunResultBundle } from '../../../workbench/runResultData.ts';
import { UnavailableNotice } from './BriefBlock.tsx';
import { BriefEvidence } from './BriefEvidence.tsx';
import {
  agentSummary,
  BASE,
  briefView,
  captureOffer,
  checksBlock,
  click,
  criteriaBlock,
  HEAD,
  OLDER,
  observed,
  orderScreen,
  pair,
  press,
  render,
  reviewGuide,
  stale,
  textOf,
  unavailable,
  visualBlock,
} from './brief.fixture.tsx';
import { HistoricalBrief, useHistoricalBrief } from './HistoricalBrief.tsx';
import { ProofBrief, ProofBriefPanel } from './ProofBrief.tsx';
import { ReviewGuideSection } from './ReviewGuideSection.tsx';
import { useProofBrief } from './useProofBrief.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('@tanstack/react-router', async () => (await import('./brief.fixture.tsx')).routerMock());
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/projects/project/tools' }) }),
}));
vi.mock('../../FilesViews.tsx', () => ({ useBinding: () => ({ binding: null, failed: null }) }));
vi.mock('../../../workbench/PierreCode.tsx', () => ({
  SourceCode: ({ text }: { text: string }) => <pre>{text}</pre>,
}));
vi.mock('../DecisionPanel.tsx', () => ({
  DecisionPanel: ({ from, to }: { from: string; to: string }) => (
    <p data-testid="decision">{`${from}..${to}`}</p>
  ),
}));

const imageUrl = (captureId: string) => `/captures/${captureId}.png`;
const short = (tree: string) => tree.slice(0, 7);

beforeEach(() => {
  fixture.services = {};
});

it('labels each provenance in words and an icon, never by color alone', async () => {
  const { container } = await render(
    <>
      <Provenance provenance={observed(HEAD)} />
      <Provenance provenance={stale(OLDER, HEAD)} />
      <Provenance provenance={agentSummary} />
      <Provenance provenance={unavailable('browser_unavailable')} />
    </>,
  );
  const [seen, old, agent] = [...container.querySelectorAll('[data-provenance]')];
  expect(container.querySelectorAll('[data-provenance]')).toHaveLength(3);

  expect(seen?.getAttribute('data-provenance')).toBe('observed');
  expect(textOf(seen)).toBe(`Observed · ${short(HEAD)}`);
  expect(seen?.querySelector('.font-mono')?.textContent).toBe(short(HEAD));
  expect(seen?.className).not.toMatch(/green|success/);
  expect(seen?.querySelector('svg.lucide-scan-eye')).not.toBeNull();

  expect(textOf(old?.querySelector('[aria-hidden="true"]:not(svg)'))).toBe('Stale');
  expect(textOf(old?.querySelector('.sr-only'))).toBe(
    `Stale. Recorded on ${short(OLDER)}; the target is now ${short(HEAD)}`,
  );
  expect(old?.querySelector('svg.lucide-history')).not.toBeNull();

  expect(textOf(agent?.querySelector('[aria-hidden="true"]:not(svg)'))).toBe('Agent summary');
  expect(textOf(agent?.querySelector('.sr-only'))).toBe('Written by an agent, not observed');
  expect(agent?.className).toContain('border-dashed');
  expect(agent?.querySelector('svg.lucide-bot')).not.toBeNull();
});

it('says why a comparison is unavailable and what to do next, in place of the block', async () => {
  const { container } = await render(
    <UnavailableNotice provenance={unavailable('source_drift')} block="visual" />,
  );
  const note = container.querySelector('[role="note"]');
  expect(note?.getAttribute('data-reason')).toBe('source_drift');
  expect(textOf(note)).toContain('Comparison unavailable');
  expect(textOf(note)).toContain(
    'The files changed while the pair was captured. Capture again while no run is changing files.',
  );
});

it('heads the brief with the compared trees, the latest verdict once and the overall provenance', async () => {
  const { container } = await render(
    <ProofBrief
      brief={briefView({ latestVerdict: 'revise', overallProvenance: stale(OLDER, HEAD) })}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container.querySelector('[data-testid="brief-range"]'))).toBe(
    `Base ${short(BASE)} → Head ${short(HEAD)}`,
  );
  expect(textOf(container.querySelector('[data-testid="brief-verdict"]'))).toBe(
    'Latest review: Revise',
  );
  expect(textOf(container).split('Latest review').length).toBe(2);
  expect(container.querySelector('header [data-provenance="stale"]')).not.toBeNull();
  expect(container.querySelector('header button[aria-label="Copy code"]')).not.toBeNull();
});

it('leads with the file changes in a sticky header and explains stale evidence', async () => {
  const { container } = await render(
    <ProofBrief brief={briefView({ overallProvenance: stale(OLDER, HEAD) })} imageUrl={imageUrl} />,
  );
  const header = container.querySelector('[data-testid="proof-brief"] > header');
  expect(header?.className).toContain('sticky');
  expect(header?.className).toContain('top-0');
  expect(header?.firstElementChild?.getAttribute('data-testid')).toBe('brief-change-summary');
  expect(textOf(header?.firstElementChild)).toContain('Changes recorded');
  expect(header?.querySelector('[data-testid="brief-verdict"]')).toBeTruthy();
  expect(header?.querySelector('[data-testid="brief-range"]')).toBeTruthy();
  expect(header?.querySelector('[data-provenance="stale"]')).toBeTruthy();
  expect(textOf(header?.querySelector('[data-testid="brief-stale-detail"]'))).toBe(
    `Stale evidence. Recorded on ${short(OLDER)}; the target is now ${short(HEAD)}`,
  );
});

it('gives no stale line to a brief whose evidence is current', async () => {
  const { container } = await render(<ProofBrief brief={briefView()} imageUrl={imageUrl} />);
  expect(container.querySelector('[data-testid="brief-stale-detail"]')).toBeNull();
});

it('identifies the source HEAD of the matching check without guessing from the file tree', async () => {
  const reports = new Map([
    [
      'verification_head',
      {
        verificationId: 'verification_head',
        report: { sourceHead: BASE },
      } as import('@corral/client').VerificationResultView,
    ],
  ]);
  const { container } = await render(
    <ProofBrief brief={briefView()} reports={reports} workingHead={OLDER} imageUrl={imageUrl} />,
  );
  const header = container.querySelector('[data-testid="proof-brief"] > header');
  expect(header?.querySelector('details')).toBeNull();
  const evidence = container.querySelector<HTMLDetailsElement>('[data-testid="brief-commits"]');
  expect(textOf(evidence)).toContain(`Check source HEAD when recorded · ${short(BASE)}`);
  expect(evidence?.open).toBe(true);
});

it('shows a changed worktree HEAD alongside the distinct commit recorded by the guide', async () => {
  const { container } = await render(
    <ProofBrief brief={briefView({ reviewGuide })} workingHead={OLDER} imageUrl={imageUrl} />,
  );
  const evidence = container.querySelector('[data-testid="brief-commits"]');
  expect(textOf(evidence)).toContain(`Current worktree HEAD · ${short(OLDER)}`);
  expect(textOf(evidence)).toContain(
    `Review guide recorded at · ${short(reviewGuide.comparison.headSha)}`,
  );
});

type Extra = ProofBriefView['extraBlocks'][number];
const chart: Extra = {
  kind: 'data_chart',
  title: 'Build seconds',
  provenance: agentSummary,
  series: [
    {
      name: 'Build',
      points: [
        { label: 'Base', value: 41 },
        { label: 'Head', value: 38 },
      ],
    },
  ],
};
const diagram: Extra = {
  kind: 'diagram_diff',
  title: 'Modules touched',
  provenance: agentSummary,
  nodes: [
    { nodeId: 'parser', label: 'parser', change: 'changed' },
    { nodeId: 'lexer', label: 'lexer', change: 'unchanged' },
  ],
  edges: [{ from: 'parser', to: 'lexer' }],
  fileBindings: [{ nodeId: 'parser', path: 'src/parser.ts', line: 12 }],
};

const parts = (container: HTMLElement) =>
  [...(container.querySelector('[data-testid="proof-brief"]')?.children ?? [])].map(
    (item) => item.getAttribute('data-testid') ?? item.tagName.toLowerCase(),
  );

const drawn = (container: HTMLElement, title: string) =>
  vi.waitFor(
    async () => {
      await act(async () => {});
      const found = [...container.querySelectorAll('h3')].find((item) => textOf(item) === title);
      if (!found) throw new Error(`${title} is not drawn yet`);
      return found;
    },
    { timeout: 10000 },
  );

it('prioritizes comparisons and groups checks and criteria with their own provenance', async () => {
  const brief = briefView({
    criteriaMatrix: criteriaBlock({ provenance: agentSummary }),
    checksCompare: checksBlock({ provenance: observed(HEAD) }),
    extraBlocks: [
      { kind: 'metric_compare', title: 'Bundle size', provenance: observed(HEAD), metrics: [] },
    ],
  });
  const { container } = await render(<ProofBrief brief={brief} imageUrl={imageUrl} />);
  await drawn(container, 'Bundle size');
  const root = container.querySelector('[data-testid="proof-brief"]');
  expect(root?.className).toContain('max-w-(--chat-content-max-width)');
  expect(root?.className).toContain('gap-6');
  expect(parts(container)).toEqual([
    'header',
    'brief-visual',
    'brief-extra',
    'brief-review-details',
  ]);
  expect(
    [...container.querySelectorAll('[data-testid="brief-review-details"] > div > section')].map(
      (el) => el.getAttribute('data-testid'),
    ),
  ).toEqual(['brief-checks', 'brief-criteria']);
  const badge = (id: string) =>
    container
      .querySelector(`[data-testid="${id}"] > header [data-provenance]`)
      ?.getAttribute('data-provenance');
  expect(badge('brief-criteria')).toBe('agent_summary');
  expect(badge('brief-checks')).toBe('observed');
  expect(
    container.querySelector('[data-testid="brief-visual"] [data-testid="unavailable-visual"]'),
  ).not.toBeNull();
  for (const id of ['brief-criteria', 'brief-checks', 'brief-visual']) {
    const block = container.querySelector(`[data-testid="${id}"]`);
    expect(block?.className).toContain('fill-group');
    expect(block?.className).toContain('p-3');
    expect(block?.querySelector('h3')?.className).toContain('text-subtitle');
  }
  expect(
    container.querySelector('[data-testid="brief-extra"] [data-provenance="observed"]'),
  ).not.toBeNull();
});

it('draws a chart and a diagram and opens a bound file at its line', async () => {
  const openFile = vi.fn();
  const { container } = await render(
    <AnswerHostContext.Provider value={{ openFile }}>
      <ProofBrief brief={briefView({ extraBlocks: [chart, diagram] })} imageUrl={imageUrl} />
    </AnswerHostContext.Provider>,
  );
  const extra = container.querySelector('[data-testid="brief-extra"]');
  expect(extra?.contains(await drawn(container, 'Build seconds'))).toBe(true);
  expect(extra?.contains(await drawn(container, 'Modules touched'))).toBe(true);
  const regions = [...(extra?.children ?? [])];
  expect(regions.map((region) => region.getAttribute('aria-label'))).toEqual([
    'Build seconds, scrolls sideways',
    'Modules touched, scrolls sideways',
  ]);
  for (const region of regions) {
    expect(region.tagName).toBe('SECTION');
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(region.className).toContain('overflow-x-auto');
  }
  expect(textOf(extra)).toContain('Files in this diagram');
  await click(
    [...(extra?.querySelectorAll('button') ?? [])].find(
      (button) => textOf(button) === 'src/parser.ts:12',
    ),
  );
  expect(openFile).toHaveBeenCalledWith('src/parser.ts', 12);
});

it('leaves out the extra blocks and the external turns when the brief has none', async () => {
  const { container } = await render(<ProofBrief brief={briefView()} imageUrl={imageUrl} />);
  expect(parts(container)).toEqual(['header', 'brief-visual', 'brief-review-details']);
});

it('sets an external agent turn apart and never shows an unreported count as 0', async () => {
  const turn: ExternalTurnView = {
    label: 'External agent unobserved area',
    executionId: 'execution_review',
    attemptNo: 1,
    unobserved: ['model_request_payload', 'provider_cost', 'per_call_permits'],
    inputTokens: 1_200,
    outputTokens: null,
    totalTokens: null,
  };
  const { container } = await render(
    <ProofBrief
      brief={briefView({ extraBlocks: [chart], externalTurns: [turn] })}
      imageUrl={imageUrl}
    />,
  );
  await drawn(container, 'Build seconds');
  expect(parts(container).slice(-3)).toEqual([
    'brief-extra',
    'brief-review-details',
    'brief-external',
  ]);
  const group = container.querySelector(
    '[data-testid="brief-external"] [role="group"][aria-label="External agent unobserved area"]',
  );
  expect(textOf(group)).toContain('Not observed');
  expect(textOf(group)).toContain('Model request payload');
  expect(textOf(group)).toContain('Provider cost');
  const counts = [...(group?.querySelectorAll('dd.tabular-nums') ?? [])].map(textOf);
  expect(counts).toEqual(['1,200', 'Not reported', 'Not reported']);
});

const session = { sessionId: 'session', projectId: 'project' } as WorkSession;

const valueChange = {
  path: 'settings.ts',
  before: [{ line: 4, text: 'const timeout = 500;' }],
  after: [{ line: 4, text: 'const timeout = 1500;' }],
  partial: false,
};

it('shows a real value comparison before review details, without a configured scenario', async () => {
  const { container } = await render(
    <ProofBrief
      brief={briefView({
        latestVerdict: null,
        checksCompare: checksBlock({ provenance: unavailable('not_run') }),
        criteriaMatrix: criteriaBlock({ provenance: unavailable('not_run') }),
        visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
      })}
      presentation={{ excerpts: [valueChange], sources: [], provisional: true }}
      imageUrl={imageUrl}
    />,
  );
  const comparison = container.querySelector('[data-testid="brief-comparison"]');
  expect(textOf(comparison)).toContain('settings.ts');
  const literal = comparison?.querySelector('figure dl');
  expect.soft([...literal!.querySelectorAll('dd')].map(textOf)).toEqual(['500', '1500']);
  expect
    .soft(textOf(comparison?.querySelector('figure details summary') ?? null))
    .toBe('View code');
  expect(textOf(comparison)).toContain('const timeout = 500;');
  expect(textOf(comparison)).toContain('const timeout = 1500;');
  expect(textOf(comparison)).toContain('Work in progress');
  expect(textOf(container.querySelector('header'))).toContain('Checks not configured');
  expect(textOf(container)).not.toContain('Not configured');
  expect(container.querySelector('[data-testid="brief-checks"]')).toBeNull();
});

it.each([
  [
    'index.html',
    '<p><span>배송비</span><b>3,000원</b></p></section>',
    '<p><span>배송비</span><strong>무료배송</strong></p></section>',
    '3,000원',
    '무료배송',
  ],
  [
    'Cart.tsx',
    '<button>Pay now</button>',
    '<button>Review order</button>',
    'Pay now',
    'Review order',
  ],
  [
    'offer.js',
    "document.querySelector('#amount').textContent = '3,000원 할인';",
    "document.querySelector('#amount').textContent = '5,000원 할인';",
    '3,000원 할인',
    '5,000원 할인',
  ],
])(
  'compares literal labels in %s and keeps the complete source on demand',
  async (path, old, next, before, after) => {
    const excerpt = {
      path,
      partial: false,
      before: [{ line: 8, text: old }],
      after: [{ line: 8, text: next }],
    };
    const { container } = await render(
      <ProofBrief
        brief={briefView({ latestVerdict: null })}
        presentation={{ excerpts: [excerpt], sources: [], provisional: false }}
        imageUrl={imageUrl}
      />,
    );
    const figure = container.querySelector('[data-testid="brief-comparison"] figure');
    expect(textOf(figure)).toContain('Text in source');
    expect([...(figure?.querySelector('dl')?.querySelectorAll('dd') ?? [])].map(textOf)).toEqual([
      before,
      after,
    ]);
    expect(textOf(figure?.querySelector('details') ?? null)).toContain(next);
    expect(figure?.querySelector('details')?.open).toBe(false);
  },
);

it.each([
  ['<label>Amount</label>', '<label>Quantity</label><p>Amount</p>'],
  ['<p>Old</p>', '<p>{newLabel}</p>'],
  ['<script>start()</script>', '<script>stop()</script>'],
  ['<button disabled>Old</button>', '<button>New</button>'],
  ['const automatic = "false";', 'const automatic = false;'],
  ['const message = "Save now";', 'const message = "Save  now";'],
  ['<p>Pay now</p>', '<p>Pay  now</p>'],
])('leaves dynamic or shifted labels as code for %s', async (old, next) => {
  const excerpt = {
    path: 'Checkout.tsx',
    partial: false,
    before: [{ line: 8, text: old }],
    after: [{ line: 8, text: next }],
  };
  const { container } = await render(
    <ProofBrief
      brief={briefView({ latestVerdict: null })}
      presentation={{ excerpts: [excerpt], sources: [], provisional: false }}
      imageUrl={imageUrl}
    />,
  );
  const figure = container.querySelector('[data-testid="brief-comparison"] figure');
  expect(figure?.querySelector('details')).toBeNull();
  expect([...(figure?.querySelectorAll('dd code') ?? [])].map((side) => side.textContent)).toEqual([
    old,
    next,
  ]);
});

it.each([
  ['not_run', 'unchanged', '1/2 checks passed'],
  ['pass', 'unchanged', '2 checks passed'],
  ['not_run', 'comparison_unavailable', '1/2 checks passed · Comparison unavailable'],
] as const)(
  'shows current checks with details closed for %s and %s',
  async (verdict, change, label) => {
    const row = (name: string, result: 'pass' | 'not_run') => ({
      commandId: name,
      name,
      base: { verdict: 'pass' as const, provenance: observed(BASE) },
      head: {
        verdict: result,
        provenance: result === 'pass' ? observed(HEAD) : unavailable('not_run'),
      },
      change: result === 'not_run' ? ('not_run' as const) : change,
    });
    const { container } = await render(
      <ProofBrief
        brief={briefView({
          latestVerdict: null,
          checksCompare: checksBlock({ rows: [row('lint', 'pass'), row('test', verdict)] }),
        })}
        presentation={{ excerpts: [valueChange], sources: [], provisional: false }}
        imageUrl={imageUrl}
      />,
    );
    expect(
      container.querySelector<HTMLDetailsElement>('[data-testid="brief-review-details"]')?.open,
    ).toBe(false);
    expect(textOf(container.querySelector('header'))).toContain(label);
  },
);

it('labels the matching final answer and reports how many excerpts are actually open', async () => {
  const explanation = 'Updated the retry delay. Slow connections get another second to respond.';
  const excerpts = [valueChange, { ...valueChange, path: 'preview.ts' }];
  const { container } = await render(
    <ProofBrief
      brief={briefView({ latestVerdict: null, visualCompare: visualBlock({ pairs: [] }) })}
      files={excerpts.map(({ path }) => ({
        path,
        status: 'modified',
        additions: 1,
        deletions: 1,
        binary: false,
        provenance: 'managed_agent',
        beforeBlob: null,
        afterBlob: null,
      }))}
      presentation={{
        excerpts,
        sources: [],
        provisional: false,
        explanation,
        run: { runId: 'run_1', status: 'succeeded', matches: true },
      }}
      imageUrl={imageUrl}
    />,
  );
  const comparison = container.querySelector('[data-testid="brief-comparison"]');
  expect.soft(textOf(comparison)).toContain('AI explanation');
  expect.soft(textOf(comparison)).toContain(explanation);
  expect.soft(textOf(comparison?.querySelector('figcaption') ?? null)).toContain('File changes');
  expect.soft(textOf(comparison)).toContain('Showing 1 of 2 changed files');
  expect(textOf(comparison)).not.toContain('preview.ts');
  await click(comparison?.querySelector('button[aria-expanded="false"]'));
  expect(textOf(comparison)).toContain('preview.ts');
  expect(textOf(comparison)).not.toContain('Showing 1 of 2');
});

it.each([
  [
    'const previous = readTimeout(500);',
    'const current = readTimeout(1500);',
    ['previous', '500', 'current', '1500'],
  ],
  ['  알림("결제 처리 중");', '  알림("주문 처리 중");', ['결제', '주문']],
  [
    '    const profile = await fetchProfile(userId);',
    '    const summary = await calculateTotal(order);',
    [],
  ],
] as const)('highlights only local edits in %s', async (before, after, marks) => {
  const { container } = await render(
    <ProofBrief
      brief={briefView()}
      presentation={{
        excerpts: [
          {
            ...valueChange,
            before: [{ line: 4, text: before }],
            after: [{ line: 4, text: after }],
          },
        ],
        sources: [],
        provisional: false,
      }}
      imageUrl={imageUrl}
    />,
  );
  const excerpt = container.querySelector('[data-testid="brief-comparison"] figure');
  const text = (selector: string) =>
    [...(excerpt?.querySelectorAll(selector) ?? [])].map((element) => element.textContent);
  expect(text('dd code')).toEqual([before, after]);
  expect(text('mark')).toEqual(marks);
});

it('keeps unattributed changes visible without calling a completed run active or combined', async () => {
  const { container } = await render(
    <ProofBrief
      brief={briefView()}
      presentation={{
        excerpts: [valueChange],
        sources: [],
        provisional: true,
        ownerUnconfirmed: true,
        run: { runId: 'run_1', status: 'succeeded', matches: false },
      }}
      imageUrl={imageUrl}
    />,
  );
  const comparison = textOf(container.querySelector('[data-testid="brief-comparison"]'));
  expect(comparison).toContain('const timeout = 1500;');
  expect(comparison).toContain('may include edits from outside this run');
  expect(comparison).not.toMatch(/Work in progress|Combined changes|Run history/);
});

it('shows the explanation and impact beside current captures and folds the related flow', async () => {
  const explanation = 'Parsing now runs before the preview opens.';
  const impact = 'Incomplete input stays in the editor.';
  const flow: Extra = { ...diagram, view: 'flow', explanation, impact };
  const { container } = await render(
    <ProofBrief
      brief={briefView({
        visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
        extraBlocks: [flow],
      })}
      presentation={{
        excerpts: [],
        sources: [{ path: 'src/parser.ts', side: 'head', line: 12, text: 'parse()' }],
        provisional: false,
      }}
      imageUrl={imageUrl}
    />,
  );
  const comparison = container.querySelector('[data-testid="brief-comparison"]');
  expect(comparison?.getAttribute('data-primary')).toBe('visual');
  expect(textOf(comparison)).toContain('AI explanation');
  expect(textOf(comparison)).toContain(explanation);
  expect(textOf(comparison)).toContain(impact);
  const more = container.querySelector<HTMLDetailsElement>('[data-testid="brief-extra"] details');
  expect(more?.open).toBe(false);
  expect(textOf(more?.querySelector('summary') ?? null)).toContain(flow.title);
  expect(textOf(more)).not.toContain(explanation);
  expect(textOf(more)).not.toContain(impact);
});

it('promotes only current images and never presents a stale guide as the change summary', async () => {
  const draw = (current: boolean) => (
    <ProofBrief
      brief={briefView({
        reviewGuide: {
          ...reviewGuide,
          status: 'stale',
          staleReason: 'files_changed',
          summary: 'Outdated explanation',
        },
        visualCompare: visualBlock({
          pairs: [current ? pair() : pair({ headTree: OLDER, provenance: stale() })],
          provenance: current ? observed() : stale(),
        }),
      })}
      presentation={{ excerpts: [valueChange], sources: [], provisional: false }}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw(true));
  const main = () => container.querySelector('[data-testid="brief-comparison"]');
  expect(main()?.querySelector('[data-testid="brief-visual"]')).toBeTruthy();
  expect(textOf(main())).not.toContain('Outdated explanation');
  await rerender(draw(false));
  expect(main()?.querySelector('[data-testid="brief-visual"]')).toBeNull();
  expect(textOf(main())).toContain('const timeout = 1500;');
  expect(textOf(main())).not.toContain('Outdated explanation');
});

function services(overrides: Record<string, unknown> = {}) {
  const workspaces = {
    proofBrief: vi.fn(async () =>
      briefView({
        checksCompare: checksBlock({
          rows: [
            {
              commandId: 'command_unit',
              name: 'unit',
              base: { verdict: 'pass', provenance: observed(BASE) },
              head: {
                verdict: 'fail',
                provenance: { ...observed(HEAD), sourceId: 'verification_unit' },
              },
              change: 'newly_failing',
            },
          ],
        }),
      }),
    ),
    verifications: vi.fn(async () => [
      { verificationId: 'verification_unit', durationMs: 4_200, output: 'FAIL' },
    ]),
    proofCaptureImageUrl: (_: string, captureId: string) => `/captures/${captureId}.png`,
    captureProofBrief: vi.fn(async () => ({})),
    ...overrides,
  };
  fixture.services = {
    mode: 'server',
    workspaces,
    transport: { listRuns: vi.fn(async () => []) },
  };
  return workspaces;
}

it('reads the brief for the session with its check reports and the decision bar', async () => {
  const workspaces = services();
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(workspaces.proofBrief).toHaveBeenCalledWith('session', 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(textOf(container.querySelector('[data-testid="brief-checks"]'))).toContain('4.2s');
  expect(textOf(container.querySelector('[data-testid="decision"]'))).toBe(`${BASE}..${HEAD}`);
  expect(container.querySelector('[data-testid="brief-decision"]')?.className).toContain('sticky');
});

it('shows unconfigured inline evidence without loading unrelated plans, reports or tools', async () => {
  const wholeCopyPlan = vi.fn(async () => null);
  const projectTools = vi.fn(async () => ({ visualScenarios: [] }));
  const api = services({
    proofBrief: async () =>
      briefView({
        checksCompare: checksBlock({ provenance: unavailable('not_run') }),
        visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
      }),
    gitStatus: async () => ({ head: { oid: HEAD } }),
    wholeCopyPlan,
  });
  fixture.services.harnesses = { projectTools };
  function Inline() {
    const reading = useProofBrief({ session, inline: true });
    return <BriefEvidence sessionId={session.sessionId} reading={reading} shown />;
  }
  const { container } = await render(<Inline />);
  expect(textOf(container.querySelector('[data-evidence="checks"]'))).toContain('Not configured');
  expect(textOf(container.querySelector('[data-evidence="commits"]'))).toContain(short(HEAD));
  expect.soft(api.verifications).not.toHaveBeenCalled();
  expect.soft(projectTools).not.toHaveBeenCalled();
  expect(wholeCopyPlan).not.toHaveBeenCalled();
});

it.each(['server', 'component', 'unsupported', 'unknown', 'saved', 'stale'])(
  'puts the appropriate capture action first for a %s edit',
  async (kind) => {
    const path = kind === 'server' ? 'settings.ts' : 'src/Checkout.tsx';
    const saved = kind === 'saved' || kind === 'stale';
    const discover = vi.fn();
    const api = services({
      proofCaptureOptions: discover,
      captureProofBriefOnce: vi.fn(),
      proofBrief: async () => ({
        ...briefView({
          visualCompare:
            kind === 'stale'
              ? visualBlock({
                  pairs: [pair({ headTree: OLDER, provenance: stale(OLDER, HEAD) })],
                  provenance: stale(OLDER, HEAD),
                })
              : visualBlock({
                  provenance: unavailable(saved ? 'not_run' : 'scenario_not_configured'),
                }),
        }),
        details: {
          presentation: { excerpts: [{ ...valueChange, path }], sources: [], provisional: false },
          ...(kind === 'unknown' ? {} : { captureCandidateAvailable: kind === 'component' }),
          files: [{ path, status: 'modified' }],
          workingHead: null,
          reports: [],
          scenarios: saved ? [{ scenarioId: 'home', name: 'Checkout', revision: 1 }] : [],
        },
      }),
    });
    function Inline() {
      const reading = useProofBrief({ session, inline: true });
      return <BriefEvidence sessionId={session.sessionId} reading={reading} shown />;
    }
    const { container } = await render(<Inline />);
    const manual = [...container.querySelectorAll('button')].find(
      (node) => textOf(node) === (kind === 'stale' ? 'New capture' : 'Capture screens'),
    );
    expect(manual).toBeDefined();
    expect(discover).not.toHaveBeenCalled();
    expect(api.captureProofBrief).not.toHaveBeenCalled();
    const visibleSettings = [...container.querySelectorAll('a')].filter(
      (node) =>
        textOf(node) === 'Open project settings' && !node.closest('[hidden],details:not([open])'),
    );
    if (kind === 'unsupported') {
      expect(visibleSettings).toHaveLength(1);
      expect(visibleSettings[0]?.getAttribute('href')).toContain('/projects/project/tools');
    } else if (!saved) {
      expect(visibleSettings).toHaveLength(0);
    }
    if (kind === 'component') {
      expect(manual?.closest('details:not([open])')).toBeNull();
    } else {
      expect(manual?.closest('details:not([open])')).toBeTruthy();
    }
    if (saved) {
      if (kind === 'stale') {
        const row = container.querySelector('[data-evidence="visual"] button[aria-expanded]');
        expect.soft(textOf(row)).toContain('Out of date');
        expect.soft(row?.getAttribute('aria-expanded')).toBe('true');
      }
      const capture = [...container.querySelectorAll('button')].find(
        (node) => textOf(node) === (kind === 'stale' ? 'Capture Checkout again' : 'Capture pair'),
      );
      expect(capture).toBeDefined();
      expect(capture?.closest('[hidden],details:not([open])')).toBeNull();
      await click(capture);
      expect(api.captureProofBrief).toHaveBeenCalledExactlyOnceWith('session', 'home');
    }
  },
);

it.each([
  [true, false],
  [false, false],
  [false, true],
])(
  'preserves the open capture through the Brief refresh (promoted=%s, failed=%s)',
  async (promoted, failed) => {
    let captured = false;
    const block = visualBlock({ pairs: [pair()], provenance: observed() });
    const captureProofBriefOnce = vi.fn(async () => {
      captured = true;
      return block;
    });
    services({
      captureProofBriefOnce,
      proofCaptureOptions: async () => ({
        candidates: [
          {
            id: 'package_root',
            source: 'package',
            command: 'node preview.js',
            cwd: '.',
            route: '/',
            readiness: { kind: 'selector', value: 'main', timeoutMs: 8000 },
            viewports: [pair().viewport],
            themes: ['light'],
          },
        ],
        baseTree: BASE,
        headTree: HEAD,
        copyGeneration: 1,
        fingerprint: 'f'.repeat(64),
        canSave: false,
      }),
      proofBrief: async () => {
        if (captured && failed) throw new Error('offline');
        return {
          ...briefView({
            visualCompare: captured
              ? block
              : visualBlock({ provenance: unavailable('scenario_not_configured') }),
          }),
          details: {
            presentation: { excerpts: [valueChange], sources: [], provisional: false },
            captureCandidateAvailable: promoted,
            files: [],
            scenarios: [],
            reports: [],
            workingHead: null,
          },
        };
      },
    });
    function Inline() {
      const reading = useProofBrief({ session, inline: true });
      return <BriefEvidence sessionId={session.sessionId} reading={reading} shown />;
    }
    const { container } = await render(<Inline />);
    if (!promoted) await click(container.querySelector('[data-evidence="setup"] summary'));
    const button = (name: string) =>
      [...document.querySelectorAll('button')].find((node) => textOf(node) === name);
    await click(button('Capture screens'));
    await click(button('Run and capture'));
    expect(captureProofBriefOnce).toHaveBeenCalledOnce();
    if (failed) expect(container.querySelector('[data-primary="visual"]')).toBeNull();
    else expect(container.querySelector('[data-primary="visual"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"] img')).not.toBeNull();
    await click(button('Done'));
    if (!failed) expect(container.querySelector('[data-primary="visual"] img')).not.toBeNull();
  },
);

it.each(['panel', 'reader'])(
  'keeps an optional new guide and mark-read action together in settings on small edits in the %s',
  async (surface) => {
    const generateReviewGuide = vi.fn();
    services({
      generateReviewGuide,
      proofBrief: async () => ({
        ...briefView({
          latestVerdict: null,
          guideContext: { totalFiles: 1, readTree: null, copyGeneration: 1 },
          visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
        }),
        details: {
          presentation: { excerpts: [valueChange], sources: [], provisional: false },
          files: [{ path: valueChange.path, status: 'modified' }],
          workingHead: null,
          reports: [],
          scenarios: [],
        },
      }),
    });
    function Inline() {
      const reading = useProofBrief({ session, inline: true });
      return <BriefEvidence sessionId={session.sessionId} reading={reading} shown />;
    }
    const { container } = await render(
      surface === 'panel' ? <Inline /> : <ProofBriefPanel session={session} />,
    );
    expect(textOf(container)).not.toContain('Not generated');
    const settings = [...container.querySelectorAll('summary')]
      .find((item) => textOf(item) === 'Comparison and review settings')
      ?.closest('details');
    expect(settings?.open).toBe(false);
    await click(settings?.querySelector('summary'));
    expect(textOf(settings ?? null)).toContain('Generate review guide');
    expect(textOf(settings ?? null)).toContain('Mark all read');
    expect(generateReviewGuide).not.toHaveBeenCalled();
  },
);

it('keeps the opened comparison settings in place while an earlier check is replaced', async () => {
  const view = {
    ...briefView({
      latestVerdict: null,
      guideContext: { totalFiles: 1, readTree: null, copyGeneration: 1 },
      visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
    }),
    details: {
      presentation: { excerpts: [valueChange], sources: [], provisional: false },
      files: [{ path: 'Checkout.tsx', status: 'modified' }],
      captureCandidateAvailable: false,
      workingHead: null,
      reports: [],
      scenarios: [],
    },
  };
  const next = Promise.withResolvers<typeof view>();
  services({
    proofBrief: vi
      .fn()
      .mockResolvedValueOnce({ ...view, overallProvenance: stale() })
      .mockReturnValue(next.promise),
  });
  function Panel({ version }: { version: string }) {
    const reading = useProofBrief({ session, inline: true, copyChanged: version });
    return <BriefEvidence sessionId={session.sessionId} reading={reading} shown />;
  }
  const { container, rerender } = await render(<Panel version="earlier" />);
  const settings = container.querySelector<HTMLDetailsElement>('[data-evidence="setup"]');
  await click(settings?.querySelector('summary'));
  expect(textOf(settings)).toContain('Generate review guide');
  expect(textOf(settings)).not.toContain('Mark all read');
  await rerender(<Panel version="current" />);
  expect(settings?.isConnected).toBe(true);
  expect(textOf(container)).toContain('Open project settings');
  await act(async () => next.resolve(view));
  expect(settings?.isConnected && settings.open).toBe(true);
  expect(textOf(settings)).toContain('Mark all read');
});

it('keeps a failed refresh readable without offering a decision or a new capture for the previous Brief', async () => {
  const api = services();
  const { container, rerender } = await render(<ProofBriefPanel session={session} />);
  expect(container.querySelector('[data-testid=decision]')).not.toBeNull();
  api.proofBrief.mockRejectedValueOnce(new Error('offline'));
  await rerender(<ProofBriefPanel session={session} copyChanged="next" />);
  expect(textOf(container)).toContain('Showing the previous Brief');
  expect(textOf(container)).toContain('1 check failed');
  expect(container.querySelector('[data-testid=decision]')).toBeNull();
  expect(container.querySelector('[data-testid=brief-decision]')).toBeNull();
  expect(container.querySelector('[data-testid=proof-brief]')?.textContent).not.toContain(
    'Capture again',
  );
  await click(container.querySelector('[aria-label="Try again: Brief"]'));
  expect(container.querySelector('[data-testid=decision]')).not.toBeNull();
});

it('renders the recorded guide while the independent original-apply plan is still pending', async () => {
  const proofBrief = vi.fn(async () => briefView());
  let generated = false;
  let resolvePlan: (() => void) | undefined;
  services({
    proofBrief,
    generateReviewGuide: async () => {
      generated = true;
      proofBrief.mockResolvedValue(briefView({ reviewGuide }));
      return reviewGuide;
    },
    wholeCopyPlan: async () =>
      generated
        ? new Promise<null>((resolve) => {
            resolvePlan = () => resolve(null);
          })
        : null,
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  const button = [...container.querySelectorAll('button')].find(
    (el) => textOf(el) === 'Generate review guide',
  );
  await click(button);
  try {
    expect(resolvePlan).toBeDefined();
    expect(textOf(container.querySelector('[data-testid="brief-review-guide"]'))).toContain(
      '2 of 5 changed files covered',
    );
  } finally {
    await act(async () => resolvePlan?.());
  }
});

it('shows the saved guide while rereading the Brief and uses the newer comparison when it arrives', async () => {
  let finishReread: ((brief: ProofBriefView) => void) | undefined;
  const proofBrief = vi
    .fn(
      () =>
        new Promise<ProofBriefView>((resolve) => {
          finishReread = resolve;
        }),
    )
    .mockResolvedValueOnce(briefView());
  services({ proofBrief, generateReviewGuide: async () => reviewGuide });
  const { container } = await render(<ProofBriefPanel session={session} />);
  const section = () => container.querySelector('[data-testid="brief-review-guide"]');
  const generate = [...container.querySelectorAll('button')].find(
    (button) => textOf(button) === 'Generate review guide',
  );
  await click(generate);
  try {
    expect(finishReread).toBeDefined();
    expect(textOf(section())).toContain('2 of 5 changed files covered');
    expect(section()?.querySelector('ol button')).not.toBeNull();
  } finally {
    await act(async () =>
      finishReread?.(
        briefView({
          headTree: OLDER,
          reviewGuide: { ...reviewGuide, status: 'stale', staleReason: 'head_changed' },
        }),
      ),
    );
  }
  expect(textOf(section())).toContain('Stale');
  expect(section()?.querySelector('ol button')).toBeNull();
});

it('generates on demand and labels the ordered guide as an agent summary with exact file coverage', async () => {
  const guide = { ...reviewGuide, diagram: { ...diagram, provenance: reviewGuide.provenance } };
  const proofBrief = vi.fn(async () => briefView());
  const generateReviewGuide = vi.fn(async () => {
    proofBrief.mockResolvedValue(briefView({ reviewGuide: guide }));
    return guide;
  });
  const reviewGuideFile = vi.fn(async () => {
    throw new Error('Pinned Head unavailable');
  });
  services({ proofBrief, generateReviewGuide, reviewGuideFile });
  const openFile = vi.fn();
  const { container } = await render(
    <AnswerHostContext.Provider value={{ openFile }}>
      <ProofBriefPanel session={session} />
    </AnswerHostContext.Provider>,
  );
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((item) => textOf(item) === label);
  expect(generateReviewGuide).not.toHaveBeenCalled();
  await click(button('Generate review guide'));
  expect(generateReviewGuide).toHaveBeenCalledWith('session', { locale: 'en', scope: 'session' });
  await drawn(container, 'Modules touched');
  const section = container.querySelector('[data-testid="brief-review-guide"]');
  expect(textOf(section)).toContain('Agent summary');
  expect(section?.querySelector('[data-provenance="observed"]')).toBeNull();
  expect(textOf(section?.querySelector('ol li'))).toContain('Follow the new token handling.');
  expect(textOf(section)).toContain('2 of 5 changed files covered');
  expect(textOf(section?.querySelector('summary'))).toContain('Uncovered files');
  expect([...(section?.querySelectorAll('details a') ?? [])].map(textOf)).toEqual([
    'a.ts',
    'b.ts',
    'c.ts',
  ]);
  expect(section?.querySelector('details a')?.getAttribute('href')).toContain('file=a.ts');
  expect(section?.querySelector('details a')?.getAttribute('href')).not.toContain('line=');
  await click(button('src/parser.ts:12–15'));
  expect(reviewGuideFile).toHaveBeenCalledWith('session', {
    guideId: guide.guideId,
    headTree: HEAD,
    path: 'src/parser.ts',
    line: 12,
    endLine: 15,
  });
  expect(openFile).not.toHaveBeenCalled();
  expect(textOf(document.querySelector('[role="dialog"] [role="alert"]'))).toContain(
    'The file from the compared Head could not be verified.',
  );
  expect(button('Generate review guide')).toBeUndefined();
});

it('features the diagram once before the review details and opens deleted lines on Base', async () => {
  const source = vi.fn(async () => ({
    guideId: reviewGuide.guideId,
    baseTree: BASE,
    headTree: HEAD,
    path: 'legacy.ts',
    line: 1,
    endLine: 1,
    side: 'base',
    text: 'Previous dispatch',
  }));
  services({ reviewGuideFile: source });
  const brief = briefView({
    reviewGuide: {
      ...reviewGuide,
      summary: 'Headline shown by the Brief',
      highlights: ['Removed an obsolete path'],
      diagram: {
        kind: 'diagram_diff',
        view: 'flow',
        title: 'Routing changes',
        explanation: 'Headline shown by the Brief',
        provenance: reviewGuide.provenance,
        nodes: [{ nodeId: 'old', label: 'Legacy route', change: 'removed' }],
        edges: [],
        fileBindings: [{ nodeId: 'old', path: 'legacy.ts', side: 'base', line: 1 }],
      },
    },
  });
  const { container, rerender } = await render(<ReviewGuideSection brief={brief} featured />);
  await drawn(container, 'Routing changes');
  const rendered = textOf(container);
  expect(rendered).not.toContain('Headline shown by the Brief');
  expect(rendered).toContain('Agent summary');
  expect(rendered.indexOf('Routing changes')).toBeLessThan(
    rendered.indexOf('Removed an obsolete path'),
  );
  expect(rendered).toContain('Read the parser');
  await rerender(<ReviewGuideSection brief={{ ...brief, guideContext: ranges }} featured />);
  expect(textOf(container).match(/Headline shown by the Brief/g)).toHaveLength(1);
  await click(guideButton(container, 'Since marked read'));
  expect(textOf(container)).not.toContain('Headline shown by the Brief');
  await click(guideButton(container, 'All changes'));
  expect(textOf(container)).toContain('Headline shown by the Brief');
  await click(
    [...container.querySelectorAll('button')].find((button) => textOf(button) === 'legacy.ts:1'),
  );
  expect(source).toHaveBeenCalledWith('session', {
    guideId: reviewGuide.guideId,
    headTree: HEAD,
    path: 'legacy.ts',
    line: 1,
    endLine: 1,
    side: 'base',
  });
  const dialog = document.querySelector('[role="dialog"]');
  expect(textOf(dialog)).toContain(`Base ${short(BASE)}`);
  expect(textOf(dialog)).toContain('Previous dispatch');
});

it('reopens the same guide anchor after a transient file read failure', async () => {
  const anchor = {
    guideId: reviewGuide.guideId,
    headTree: HEAD,
    path: 'src/parser.ts',
    line: 12,
    endLine: 15,
  };
  const reviewGuideFile = vi
    .fn()
    .mockRejectedValueOnce(new Error('Temporary file read failure'))
    .mockResolvedValue({ ...anchor, baseTree: BASE, text: 'Pinned parser source' });
  services({ proofBrief: vi.fn(async () => briefView({ reviewGuide })), reviewGuideFile });
  const { container } = await render(<ProofBriefPanel session={session} />);
  const link = [...container.querySelectorAll('button')].find(
    (button) => textOf(button) === 'src/parser.ts:12–15',
  );
  const dialog = () => document.querySelector('[role="dialog"]');
  await click(link);
  expect(textOf(dialog()?.querySelector('[role="alert"]'))).toContain(
    'The file from the compared Head could not be verified.',
  );
  await click(dialog()?.querySelector('button'));
  expect(reviewGuideFile).toHaveBeenCalledOnce();
  await click(link);
  expect(reviewGuideFile).toHaveBeenNthCalledWith(2, 'session', anchor);
  await vi.waitFor(() =>
    expect(textOf(dialog()?.querySelector('pre'))).toBe('Pinned parser source'),
  );
  expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
});

it('offers regeneration for a retargeted guide and leaves its old lines inactive', async () => {
  const generateReviewGuide = vi.fn(async () => reviewGuide);
  services({
    generateReviewGuide,
    proofBrief: vi.fn(async () =>
      briefView({ reviewGuide: { ...reviewGuide, status: 'stale', staleReason: 'base_changed' } }),
    ),
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  const section = container.querySelector('[data-testid="brief-review-guide"]');
  expect(textOf(section)).toContain('Stale');
  expect(textOf(section)).toContain('The comparison base changed.');
  expect(textOf(section)).toContain('src/parser.ts:12–15');
  expect(section?.querySelector('ol :is(a, button)')).toBeNull();
  await click(
    [...(section?.querySelectorAll('button') ?? [])].find((item) => textOf(item) === 'Regenerate'),
  );
  expect(generateReviewGuide).toHaveBeenCalledWith('session', { locale: 'en', scope: 'session' });
});

it('says when the brief could not be read and reads it again on request', async () => {
  const proofBrief = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(briefView());
  services({ proofBrief });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container.querySelector('[role="alert"]'))).toContain(
    'The brief could not be read: offline',
  );
  await click(
    [...container.querySelectorAll('button')].find((button) => textOf(button) === 'Try again'),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[data-testid="proof-brief"]')).not.toBeNull();
});

it('reads the brief again when the panel comes back into view', async () => {
  const workspaces = services();
  const { rerender } = await render(<ProofBriefPanel session={session} shown />);
  await rerender(<ProofBriefPanel session={session} shown={false} />);
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(1);
  await rerender(<ProofBriefPanel session={session} shown />);
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(workspaces.proofBrief).toHaveBeenCalledTimes(2);
});

const changed = (path: string, more: Record<string, unknown> = {}) => ({
  path,
  status: 'modified',
  additions: 3,
  deletions: 1,
  binary: false,
  provenance: 'managed_agent',
  beforeBlob: 'a',
  afterBlob: 'b',
  ...more,
});

it('lists the changed files in the row the review uses, each opening the review of the conversation at that file', async () => {
  const changes = vi.fn(async () => ({
    from: BASE,
    to: HEAD,
    unavailable: null,
    files: [
      changed('src/app.ts'),
      changed('up/merged.ts', { provenance: 'pulled_in' }),
      ...Array.from({ length: 8 }, (_, index) => changed(`src/more-${index}.ts`)),
    ],
  }));
  services({ changes });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(changes).toHaveBeenCalledExactlyOnceWith('session', { kind: 'session' });
  const rows = () => [
    ...container.querySelectorAll<HTMLAnchorElement>(
      '[data-testid="brief-files"] a[data-review-file]',
    ),
  ];
  expect(rows()).toHaveLength(8);
  expect(textOf(rows()[1])).toContain('Pulled in');
  const target = new URL(rows()[0]?.getAttribute('href') ?? '', 'http://corral.test');
  expect(target.pathname).toBe('/sessions/session');
  expect(Object.fromEntries(target.searchParams)).toEqual({
    panel: 'changes',
    review: 'true',
    scope: 'session',
    file: 'src/app.ts',
  });
  await click(
    [...container.querySelectorAll('[data-testid="brief-files"] button')].find(
      (button) => textOf(button) === '2 more',
    ),
  );
  expect(rows()).toHaveLength(10);
  expect(parts(container).slice(0, 5)).toEqual([
    'header',
    'brief-visual',
    'brief-review-guide',
    'brief-review-details',
    'brief-files',
  ]);
});

it('draws no file block when nothing changed or the changes cannot be read', async () => {
  services({ changes: vi.fn(async () => Promise.reject(new Error('offline'))) });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(container.querySelector('[data-testid="proof-brief"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="brief-files"]')).toBeNull();
});

it('consolidates unconfigured proof and keeps an actionable setup link', async () => {
  const { container } = await render(
    <ProofBrief
      brief={briefView({
        latestVerdict: null,
        criteriaMatrix: criteriaBlock({ provenance: unavailable('not_run') }),
        checksCompare: checksBlock({ provenance: unavailable('not_run') }),
        visualCompare: {
          kind: 'visual_compare',
          pairs: [],
          provenance: unavailable('scenario_not_configured'),
        },
      })}
      setupAction={<a href="/project/checks">Open project tools</a>}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container)).not.toContain('Not configured · Checks · Criteria · Visual comparison');
  const settings = container.querySelector('a')?.closest('details');
  expect(settings?.open).toBe(false);
  expect(textOf(settings?.querySelector('summary') ?? null)).toBe('Comparison and review settings');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/project/checks');
  expect(container.querySelector('[data-testid="unavailable-visual"]')).toBeNull();
});

it('describes the working copy and only confirms a matching unreverted receipt', async () => {
  const files = [{ path: 'app.ts', outcome: 'apply' }];
  const plan = {
    copyTree: HEAD,
    sourceIdentity: 'copy',
    original: { identity: 'original' },
    files,
  };
  const receipt = { state: 'applied', approval: plan, files };
  let reverted = false;
  services({
    wholeCopyPlan: async () => plan,
    integrations: async () => [{ integrationId: 'apply_one', state: 'applied' }],
    runIntegration: async () => receipt,
    runIntegrationRevert: async () => (reverted ? { state: 'reverted' } : null),
  });
  const { container, rerender } = await render(<ProofBriefPanel session={session} />);
  const changeLine = () => textOf(container.querySelector('[data-testid="brief-change-summary"]'));
  expect(changeLine()).toContain('Worktree differs from the original');
  files[0]!.outcome = 'skip';
  await rerender(<ProofBriefPanel session={session} copyChanged="applied" />);
  expect(changeLine()).toContain('Applied to original');
  reverted = true;
  await rerender(<ProofBriefPanel session={session} copyChanged="reverted" />);
  expect(changeLine()).not.toContain('Applied to original');
});

it('keeps the linked PR verdict and criteria current after reading an older answer', async () => {
  const row = (text: string) => ({
    index: 1,
    text,
    reviewFindings: [],
    counterFindings: [],
    linkedChecks: [],
  });
  const old = { runId: 'run_2', versionId: 'old', criterion: 1, number: 2 };
  services({
    proofBrief: async () =>
      briefView({
        criteriaRef: { runId: 'run_3', versionId: 'current' },
        criteriaMatrix: criteriaBlock({ rows: [row('Current wording')], latestVerdict: 'revise' }),
      }),
    runResultBundle: async () =>
      resultBundle({
        criteria: {
          versionId: old.versionId,
          candidateVersionId: null,
          rows: [row('Old wording')],
          latestVerdict: 'pass',
        },
      }),
  });
  const { container } = await render(
    <ProofBriefPanel
      session={session}
      fileLink={(path) => <button type="button">{path}</button>}
    />,
    old,
  );
  expect(textOf(container.querySelector('[data-testid="brief-verdict"]'))).toBe(
    'Latest review: Revise',
  );
  expect(textOf(container.querySelector('[data-testid="brief-criteria"]'))).toContain(
    'Current wording',
  );
  expect(container.querySelector('[aria-current="true"]')).toBeNull();
});

it('opens at the criterion a result row named, and at the top again when opened without one', async () => {
  const brought: (string | null)[] = [];
  const scrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    brought.push(this.getAttribute('data-criterion'));
  };
  try {
    const rowOf = (index: number) => ({
      index,
      text: `Criterion ${index}`,
      reviewFindings: [],
      counterFindings: [],
      linkedChecks: [],
    });
    const criteriaRef = { runId: 'run_1', versionId: 'version_1' };
    const target = (criterion: number) => ({ ...criteriaRef, number: 1, criterion });
    services({
      proofBrief: vi.fn(async () =>
        briefView({ criteriaRef, criteriaMatrix: criteriaBlock({ rows: [rowOf(1), rowOf(2)] }) }),
      ),
    });
    const { container, rerender, anchorBrief } = await render(
      <ProofBriefPanel session={session} shown />,
      target(2),
    );
    expect(new Set(brought)).toEqual(new Set(['2']));
    const before = brought.length;
    await anchorBrief('another_session', target(1));
    expect(brought).toHaveLength(before);
    await rerender(<ProofBriefPanel session={session} shown={false} />);
    await anchorBrief('session', target(1));
    expect(brought).toHaveLength(before);
    await rerender(<ProofBriefPanel session={session} shown />);
    for (let i = 0; i < 3; i++) await act(async () => {});
    expect(new Set(brought.slice(before))).toEqual(new Set(['1']));
    await anchorBrief('session', undefined);
    expect(container.querySelector('[aria-current="true"]')).toBeNull();
  } finally {
    Element.prototype.scrollIntoView = scrollIntoView;
  }
});

const ranges = {
  copyGeneration: 1,
  readTree: OLDER,
  totalFiles: 5,
  sinceRead: { baseTree: OLDER, totalFiles: 2, reviewGuide: null },
};
const guideButton = (container: HTMLElement, name: string) =>
  [
    ...container.querySelectorAll<HTMLButtonElement>('[data-testid="brief-review-guide"] button'),
  ].find((el) => textOf(el).includes(name));

it('refreshes the settled answer after saving the first full guide, even after closing Changes', async () => {
  let saved = false;
  const runResultBundle = vi.fn(async (sessionId: string, runId: string) =>
    resultBundle({
      sessionId,
      runId,
      sessionReview:
        runId === 'run_1'
          ? null
          : {
              check: null,
              integration: null,
              pullRequest: null,
              guide: sessionId === session.sessionId && saved,
            },
    }),
  );
  const proofBrief = vi.fn(async () => briefView(saved ? { reviewGuide } : {}));
  services({
    runResultBundle,
    proofBrief,
    generateReviewGuide: async () => {
      saved = true;
      return reviewGuide;
    },
  });
  function Answers() {
    const answer = useRunResultBundle(session.sessionId, 'run_2');
    useRunResultBundle('other', 'other_run');
    useRunResultBundle(session.sessionId, 'run_1');
    return <output>{String(answer.value?.sessionReview?.guide)}</output>;
  }
  const { container, rerender } = await render(
    <>
      <Answers />
      <ProofBriefPanel session={session} />
    </>,
  );
  const guided = () => textOf(container.querySelector('output'));
  expect(guided()).toBe('false');
  expect(runResultBundle.mock.calls.map(([, id]) => id).sort()).toEqual([
    'other_run',
    'run_1',
    'run_2',
  ]);
  runResultBundle.mockClear();
  await click(guideButton(container, 'Generate review guide'));
  expect(textOf(container)).toContain('Read the parser');
  await rerender(<Answers />);
  expect(guided()).toBe('true');
  expect(proofBrief).toHaveBeenCalledTimes(2);
  expect(runResultBundle).toHaveBeenCalledExactlyOnceWith(session.sessionId, 'run_2');
});

it('keeps a late guide save in its own workspace when session and answer IDs match', async () => {
  const saving = Promise.withResolvers<typeof reviewGuide>();
  const answer = (guideFiles: number) =>
    resultBundle({
      sessionReview: { check: null, integration: null, pullRequest: null, guideFiles },
    });
  services({
    generateReviewGuide: () => saving.promise,
    runResultBundle: async () => answer(5),
  });
  fixture.services.workspaceId = 'first';
  function Screen() {
    const result = useRunResultBundle(session.sessionId, 'run_2');
    return (
      <>
        <output>{result.value?.sessionReview?.guideFiles}</output>
        <ProofBriefPanel session={session} />
      </>
    );
  }
  const { container, rerender } = await render(<Screen />);
  const files = () => textOf(container.querySelector('output'));
  expect(files()).toBe('5');
  await click(guideButton(container, 'Generate review guide'));
  const otherAnswer = vi.fn(async () => answer(2));
  const other = services({ runResultBundle: otherAnswer });
  fixture.services.workspaceId = 'second';
  await rerender(<Screen />);
  await act(async () => saving.resolve(reviewGuide));
  expect(files()).toBe('2');
  expect(textOf(container)).not.toContain('Read the parser');
  expect(otherAnswer).toHaveBeenCalledTimes(1);
  expect(other.proofBrief).toHaveBeenCalledTimes(1);
});

it('changes just the AI scope and opens uncovered files within the same range', async () => {
  const full = {
    ...reviewGuide,
    summary: 'Full summary',
    highlights: ['New token handling'],
    reviewPoints: ['Check empty input'],
  };
  const delta = {
    ...reviewGuide,
    scope: 'since_read' as const,
    comparison: { ...reviewGuide.comparison, baseTree: OLDER },
    summary: 'Only the follow-up',
    coverage: { totalFiles: 2, coveredFiles: 1, uncoveredFiles: ['follow-up.ts'] },
  };
  const proofBrief = vi.fn(async () => briefView({ reviewGuide: full, guideContext: ranges }));
  const generateReviewGuide = vi.fn(async () => {
    proofBrief.mockResolvedValue(
      briefView({
        reviewGuide: full,
        guideContext: { ...ranges, sinceRead: { ...ranges.sinceRead, reviewGuide: delta } },
      }),
    );
    return delta;
  });
  services({ proofBrief, generateReviewGuide });
  const { container, anchorBrief } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container)).toContain('Full summary');
  expect(textOf(container)).toContain('New token handling');
  expect(textOf(container)).toContain('Check empty input');
  await click(guideButton(container, 'Since marked read'));
  expect(generateReviewGuide).not.toHaveBeenCalled();
  expect(textOf(container)).not.toContain('Full summary');
  await click(guideButton(container, 'Generate review guide'));
  expect(generateReviewGuide).toHaveBeenCalledExactlyOnceWith('session', {
    scope: 'since_read',
    locale: 'en',
    expected: { baseTree: OLDER, headTree: HEAD, copyGeneration: 1 },
  });
  expect(textOf(container)).toContain('Only the follow-up');
  expect(textOf(container.querySelector('[data-testid="decision"]'))).toBe(`${BASE}..${HEAD}`);
  expect(
    container.querySelector('[data-testid="brief-review-guide"] details a')?.getAttribute('href'),
  ).toContain('scope=review');
  await anchorBrief('session', 'guide');
  expect(textOf(container)).toContain('Full summary');
  expect(textOf(document.activeElement)).toBe('AI review guide');
});

it('marks only the viewed copy read after an explicit action and clears the delta choice', async () => {
  const proofBrief = vi.fn(async () => briefView({ guideContext: ranges, reviewGuide }));
  const markReviewed = vi.fn(async () => {
    proofBrief.mockResolvedValue(
      briefView({ guideContext: { ...ranges, readTree: HEAD, sinceRead: undefined }, reviewGuide }),
    );
  });
  services({ proofBrief, markReviewed });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(markReviewed).not.toHaveBeenCalled();
  await click(guideButton(container, 'Mark all read'));
  expect(markReviewed).toHaveBeenCalledExactlyOnceWith('session', {
    baseTree: BASE,
    headTree: HEAD,
    copyGeneration: 1,
    readTree: OLDER,
  });
  expect(guideButton(container, 'Since marked read')).toBeUndefined();
  expect(textOf(container)).toContain('Marked all read');
});

it('does not regenerate an unavailable comparison or mark stale evidence read', async () => {
  const generateReviewGuide = vi.fn();
  const proofBrief = vi.fn(async () =>
    briefView({
      guideContext: ranges,
      overallProvenance: stale(),
      reviewGuide: { ...reviewGuide, status: 'stale', staleReason: 'comparison_unavailable' },
    }),
  );
  services({ proofBrief, generateReviewGuide, markReviewed: vi.fn() });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(guideButton(container, 'Regenerate')).toBeUndefined();
  expect(guideButton(container, 'Mark all read')?.disabled ?? true).toBe(true);
  await click(guideButton(container, 'Reload'));
  expect(proofBrief).toHaveBeenCalledTimes(2);
  expect(generateReviewGuide).not.toHaveBeenCalled();
});

it('offers a fresh read instead of generation if the initial comparison could not be verified', async () => {
  const proofBrief = vi.fn(async () =>
    briefView({
      guideContext: { totalFiles: null, readTree: null, copyGeneration: 1 },
    }),
  );
  services({ proofBrief });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(guideButton(container, 'Generate review guide')).toBeUndefined();
  expect(guideButton(container, 'Mark all read')).toBeUndefined();
  await click(guideButton(container, 'Reload brief'));
  expect(proofBrief).toHaveBeenCalledTimes(2);
});

it('keeps the since-read comparison available when earlier changes were reverted', async () => {
  const proofBrief = vi.fn(async () =>
    briefView({
      headTree: BASE,
      guideContext: { ...ranges, totalFiles: 0 },
      reviewGuide: { ...reviewGuide, status: 'stale', staleReason: 'files_changed' },
    }),
  );
  services({ proofBrief });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container)).toContain('There are no changes to explain');
  expect(guideButton(container, 'Regenerate')).toBeUndefined();
  await click(guideButton(container, 'Since marked read'));
  expect(guideButton(container, 'Generate review guide')).toBeTruthy();
});

const captureButton = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? textOf(node)) === label,
  );
async function enterRoute(field: HTMLInputElement, path: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, path);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const auto = { state: 'approved', revision: 4, runId: 'run_2' } as const;
const withScreens = (brief: Partial<ProofBriefView>) => ({
  ...briefView({
    visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
    ...brief,
  }),
  details: {
    presentation: { excerpts: [valueChange], sources: [], provisional: false },
    captureCandidateAvailable: true,
    scenarios: [],
    reports: [],
    workingHead: null,
  },
});

it('discloses the proposed steps and keeps a one-time comparison on the manual route', async () => {
  const offer: AutoCaptureOffer = {
    ...captureOffer,
    screens: [
      orderScreen,
      {
        ...orderScreen,
        route: '/search',
        actions: [
          { kind: 'hover', role: 'button', name: 'Search' },
          { kind: 'fill', role: 'textbox', name: 'Query', value: 'Notebook' },
          { kind: 'press', role: 'textbox', name: 'Query', key: 'Enter' },
        ],
        ready: { role: 'heading', name: 'Results' },
      },
    ],
  };
  const captureProofBriefOnce = vi.fn(async (_session: string, _request: unknown) =>
    visualBlock({ pairs: [pair()], provenance: observed() }),
  );
  services({
    decideProjectAutoCapture: async () => ({ state: 'declined', revision: 5 }),
    captureProofBriefOnce,
    proofCaptureOptions: async () => ({
      baseTree: BASE,
      headTree: HEAD,
      fingerprint: 'c'.repeat(64),
      candidates: [
        {
          id: offer.candidateId,
          ...offer.recipe,
          route: offer.route,
          viewports: offer.viewports.map((label) => ({ ...pair().viewport, label })),
          themes: ['light'],
          readiness: { kind: 'selector', value: 'main', timeoutMs: 5000 },
        },
      ],
    }),
  });
  const draw = (mayRetryScreens: boolean) => (
    <ProofBrief
      brief={withScreens({
        autoCapture: {
          ...auto,
          state: 'ask',
          status: 'idle',
          offer: { ...offer, mayRetryScreens },
        },
      })}
      imageUrl={imageUrl}
      captureProjectId="project"
    />
  );
  const { container, rerender } = await render(draw(true), undefined, 'ko');
  const card = container.querySelector('section[aria-label="자동 화면 캡처"]');
  expect(textOf(card)).toContain('에이전트가 고른 화면');
  expect(textOf(card)).toContain('모델을 1번 더 부를 수 있습니다');
  expect(textOf(card)).toMatch(/화면에 보이는 글.*요소 이름.*스크린샷/);
  expect(textOf(card)).toMatch(/6번.*90초.*8번.*비용/);
  expect(textOf(card)).toMatch(/이번만 비교.*\/checkout.*수동.*제안한 동작/);
  expect(textOf(card)).toMatch(/\/orders.*Filters.*클릭.*Status.*Pending.*선택.*Matching orders/);
  expect(textOf(card)).toMatch(
    /\/search.*Search.*마우스.*Query.*Notebook.*입력.*Enter.*누르기.*Results/,
  );
  await rerender(draw(false));
  expect(textOf(card)).not.toContain('모델을 1번 더');
  expect(textOf(card)).not.toContain('6번');
  expect(card?.querySelector('[role="checkbox"]')).toBeNull();
  await click(captureButton(container, '이번만 비교'));
  const request = captureProofBriefOnce.mock.calls[0]?.[1];
  expect(request).toMatchObject({ route: '/checkout', readiness: { value: 'main' } });
  expect(request).not.toHaveProperty('screens');
  expect(request).not.toHaveProperty('actions');
});

it('reviews an agent launch and its install before an explicit automatic capture decision', async () => {
  const offer: AutoCaptureOffer = {
    ...captureOffer,
    screens: [orderScreen],
    routeSource: 'agent_navigation',
    recipe: {
      source: 'suggested',
      command: 'node server.mjs  --host 127.0.0.1 --port 3100',
      cwd: 'packages/store/web',
      preparation: null,
      installCommand: 'node install.cjs --no-cache',
      installCwd: 'packages/store',
      installMayRunCode: true,
      installMayUseNetwork: true,
      dependencyFiles: ['packages/store/package.json', 'packages/store/package-lock.json'],
    },
    mayRetryScreens: true,
    guidedScreens: true,
  };
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'approved', revision: 5 }));
  const captureProofBriefOnce = vi.fn();
  services({ decideProjectAutoCapture, captureProofBriefOnce });
  const { container } = await render(
    <ProofBrief
      brief={withScreens({ autoCapture: { ...auto, state: 'ask', status: 'idle', offer } })}
      imageUrl={imageUrl}
      captureProjectId="project"
    />,
  );
  const card = container.querySelector('section[aria-label="Automatic screen capture"]');
  expect(captureButton(container, 'Compare this time only')).toBeUndefined();
  expect(textOf(card)).not.toMatch(/Compare this time only|Screen chosen by the agent/);
  expect(textOf(card)).toContain('Opened in preview during this run');
  expect(textOf(card)).toMatch(/suggested by the agent/i);
  for (const value of [
    offer.recipe.command,
    offer.recipe.cwd,
    offer.recipe.installCommand,
    offer.recipe.installCwd,
  ]) {
    const field = [...(card?.querySelectorAll('dd') ?? [])].find(
      (item) => item.textContent === value,
    );
    expect(field?.closest('details:not([open])')).toBeNull();
  }
  expect(textOf(card)).toMatch(/may run package code.*may use the network/i);
  expect(textOf(card)).toMatch(/automatically run.*app.*agent/i);
  const choice = card?.querySelector('[role="checkbox"]');
  if (!choice) throw new Error('Missing guided screen search choice');
  expect(choice.getAttribute('aria-checked')).toBe('true');
  expect(textOf(card?.querySelector('[role="status"]'))).toContain('6 extra');
  await press(choice, ' ');
  expect(textOf(card?.querySelector('[role="status"]'))).toMatch(/1 extra.*text-only/i);
  expect(decideProjectAutoCapture).not.toHaveBeenCalled();
  await click(captureButton(container, 'Allow and compare · auto next time'));
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith(
    'project',
    expect.objectContaining({
      action: 'approve',
      expectedHash: offer.scopeHash,
      guidedScreens: false,
    }),
  );
  expect(captureProofBriefOnce).not.toHaveBeenCalled();
});

it('keeps replayed actions distinct from agent suggestions and external capture explicit', async () => {
  const offer: AutoCaptureOffer = {
    ...captureOffer,
    screens: [orderScreen],
    routeSource: 'saved_method',
    recipe: { source: 'suggested', command: 'python app.py', cwd: 'app', preparation: null },
  };
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'declined', revision: 5 }));
  services({ decideProjectAutoCapture });
  const { container, rerender } = await render(
    <ProofBrief
      brief={withScreens({ autoCapture: { ...auto, state: 'ask', status: 'idle', offer } })}
      imageUrl={imageUrl}
      captureProjectId="project"
    />,
    undefined,
    'ko',
  );
  const card = container.querySelector('section[aria-label="자동 화면 캡처"]');
  expect(textOf(card)).toContain('이전 촬영의 동작을 다시 사용');
  expect(textOf(card)).toMatch(/에이전트가 제안한.*python app.py.*설치 단계 없음/);
  expect(textOf(card)).toContain('모델 추가 호출 0회');
  expect(textOf(card)).not.toMatch(/이번만 비교|에이전트가 고른 화면|모델로 화면 다시 찾기/);
  expect(decideProjectAutoCapture).not.toHaveBeenCalled();
  await click(captureButton(container, '자동 캡처 제안 닫기'));
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith(
    'project',
    expect.objectContaining({ action: 'decline', expectedHash: offer.scopeHash }),
  );
  await rerender(
    <ProofBrief
      brief={withScreens({
        autoCapture: { ...auto, status: 'completed', routeSource: 'saved_method' },
        visualCompare: visualBlock({
          pairs: [pair({ screen: orderScreen, routeSource: 'saved_method' })],
          provenance: observed(),
        }),
      })}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container.querySelector('[data-testid="brief-visual"]'))).toContain(
    '이전 촬영의 동작을 다시 사용',
  );
});

it('only opts in to guided search for the offer the user checked', async () => {
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'approved', revision: 6 }));
  services({ decideProjectAutoCapture });
  const draw = (revision: number) => (
    <ProofBrief
      brief={withScreens({
        autoCapture: {
          ...auto,
          revision,
          state: 'ask',
          status: 'idle',
          offer: { ...captureOffer, mayRetryScreens: true },
        },
      })}
      imageUrl={imageUrl}
      captureProjectId="project"
    />
  );
  const { container, rerender } = await render(draw(4));
  const choice = () =>
    container.querySelector('[role="checkbox"][aria-label="Guided screen search"]');
  expect(choice()?.getAttribute('aria-checked')).toBe('false');
  const details = textOf(document.getElementById(choice()?.getAttribute('aria-describedby') ?? ''));
  expect(details).toMatch(
    /action fails.*identical.*same model.*visible text.*element names.*screenshot/i,
  );
  expect(details).toMatch(/6 extra calls.*90 seconds.*8 actions.*charges/i);
  await click(choice());
  expect(choice()?.getAttribute('aria-checked')).toBe('true');
  await rerender(draw(5));
  const fresh = choice();
  if (!fresh) throw new Error('Missing guided screen search choice');
  expect(fresh.getAttribute('aria-checked')).toBe('false');
  await press(fresh, ' ');
  expect(decideProjectAutoCapture).not.toHaveBeenCalled();
  await click(captureButton(container, 'Allow and compare · auto next time'));
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith(
    'project',
    expect.objectContaining({ action: 'approve', expectedRevision: 5, guidedScreens: true }),
  );
});

it.each([
  ['Keep off', false],
  ['Enable guided search', true],
] as const)('records the legacy project’s choice once with %s', async (action, guidedScreens) => {
  const scopeHash = 'a'.repeat(64);
  const approved = { ...auto, scopeHash, status: 'completed' } as const;
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'approved', revision: 5 }));
  const proofBrief = vi
    .fn()
    .mockResolvedValueOnce(withScreens({ autoCapture: { ...approved, guidanceNotice: true } }))
    .mockResolvedValue(withScreens({ autoCapture: { ...approved, revision: 5, guidedScreens } }));
  services({ decideProjectAutoCapture, proofBrief });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container)).toContain('6 extra calls');
  expect(textOf(container)).toContain('project settings');
  expect(decideProjectAutoCapture).not.toHaveBeenCalled();
  await click(captureButton(container, action));
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith('project', {
    action: 'guidance',
    expectedHash: scopeHash,
    expectedRevision: 4,
    guidedScreens,
    operationId: expect.stringMatching(/^capture_/),
  });
  expect(captureButton(container, action)).toBeUndefined();
});

it.each([
  ['missing', 0, '지정한 요소를 찾지 못했습니다.', undefined],
  ['timeout', 3, '90초', 0.2],
  ['limit', 6, '한도', 0],
] as const)(
  'keeps the failed search separate from comparisons and lets the user specify a route after %s',
  async (screenFailure, screenCalls, reason, pixelDiffRatio) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    services({ retryProofAutoCapture });
    const lastScreen = { captureId: 'last', route: '/orders', width: 800, height: 600 };
    const brief = withScreens({
      autoCapture: {
        ...auto,
        status: pixelDiffRatio === undefined ? 'failed' : 'completed',
        route: '/orders/details',
        routeSource: 'direct_file',
        screenCalls,
        screenFailure,
        screenRetried: screenCalls > 0,
        canRetry: true,
        ...(pixelDiffRatio === undefined
          ? { failureStage: 'readiness', needsRoutePrompt: true }
          : { lastScreen }),
      },
      ...(pixelDiffRatio === undefined
        ? {}
        : {
            visualCompare: visualBlock({
              pairs: [pair({ pixelDiffRatio })],
              provenance: observed(),
            }),
          }),
    });
    const { container } = await render(
      <ProofBrief brief={brief} imageUrl={imageUrl} captureProjectId="project" />,
      undefined,
      'ko',
    );
    expect(textOf(container)).toContain('/orders/details');
    expect(textOf(container)).toContain(reason);
    expect(textOf(container)).toContain(`모델 추가 호출 ${screenCalls}회`);
    expect(textOf(container)).not.toMatch(/규칙에 따라|차이가 보이지|1번 더 불렀습니다/);
    const last = container.querySelector('img[alt="여기까지 열림"]');
    if (pixelDiffRatio === undefined) {
      expect(last).toBeNull();
      expect(textOf(container)).not.toContain('6번');
    } else {
      expect(last?.getAttribute('src')).toBe('/captures/last.png');
      expect(textOf(last?.closest('figure'))).toContain('/orders');
      expect(last?.closest('[data-testid="brief-visual"]')).toBeNull();
      expect(container.querySelector('[data-testid="brief-visual"]')).not.toBeNull();
    }
    await click(captureButton(container, '화면 지정'));
    const field = container.querySelector<HTMLInputElement>('input[name="route"]');
    if (!field?.form) throw new Error('Missing screen search recovery');
    await enterRoute(field, '/orders/7');
    await click(captureButton(field.form, '다시 찍기'));
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^capture_/),
      runId: 'run_2',
      route: '/orders/7',
    });
  },
);

it('distinguishes two failed states on the same route from a captured screen', async () => {
  const { container } = await render(
    <ProofBrief
      brief={withScreens({
        autoCapture: {
          ...auto,
          status: 'completed',
          route: '/checkout',
          screenFailure: 'missing',
          screenCalls: 2,
          missedScreens: [
            { route: '/checkout', focus: 'Coupon dialog', reason: 'missing', files: [] },
            { route: '/checkout', focus: 'Billing details', reason: 'replay', files: [] },
          ],
        },
        visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
      })}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container)).toMatch(/Coupon dialog.*Billing details.*replay/i);
  expect(container.querySelector('[data-testid="brief-visual"]')).not.toBeNull();
});

it.each([
  ['en', 'Not confirmed on screen', 'Captures of other screens', 'could not find the requested'],
  ['ko', '화면에서 확인하지 못한 변경', '다른 화면을 찍은 사진', '지정한 요소를 찾지 못했습니다'],
] as const)(
  'leads with the changed source of an unreached dialog, not a changed photo of the same path (%s)',
  async (locale, heading, others, cause) => {
    services({ retryProofAutoCapture: vi.fn() });
    const coupon = {
      route: '/checkout',
      actions: [{ kind: 'click' as const, role: 'button', name: 'Coupon' }],
      focus: 'Larger coupon',
      files: ['offer.js'],
    };
    const draw = (pairs: ReturnType<typeof pair>[]) => (
      <ProofBrief
        brief={withScreens({
          autoCapture: {
            ...auto,
            status: 'completed',
            canRetry: true,
            screenReport: 'present',
            screenFailure: 'missing',
            routeSource: 'direct_file',
            route: '/checkout',
            missedScreens: [{ ...coupon, reason: 'missing', reached: true }],
            lastScreen: { captureId: 'last', route: '/checkout', width: 800, height: 600 },
          },
          visualCompare: visualBlock({ pairs, provenance: observed() }),
        })}
        presentation={{
          excerpts: [
            {
              path: 'offer.js',
              before: [{ line: 1, text: "label.textContent = 'Save 3,000'" }],
              after: [{ line: 1, text: "label.textContent = 'Save 5,000'" }],
              partial: false,
            },
          ],
          sources: [],
          provisional: false,
        }}
        captureProjectId="project"
        imageUrl={imageUrl}
      />
    );
    const plain = pair({ route: '/checkout', routeSource: 'direct_file' });
    const { container, rerender } = await render(draw([plain]), undefined, locale);
    const lead = container.querySelector('[data-testid="brief-comparison"]');
    expect(lead?.getAttribute('data-primary')).toBe('text');
    expect([...lead!.querySelectorAll('figure dl dd')].slice(0, 2).map(textOf)).toEqual([
      'Save 3,000',
      'Save 5,000',
    ]);
    const gap = lead?.querySelector(`section[aria-label="${heading}"]`);
    assert(gap);
    expect(textOf(gap)).toContain('Larger coupon');
    expect(textOf(gap)).toContain('/checkout → ');
    expect(textOf(gap)).toContain(cause);
    expect(gap.querySelector('img')?.getAttribute('src')).toBe('/captures/last.png');
    expect(
      lead!.querySelector('figure')!.compareDocumentPosition(gap) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const other = container
      .querySelector('[data-testid="brief-visual"]')
      ?.closest<HTMLDetailsElement>('details');
    expect(other?.open).toBe(false);
    expect(textOf(other?.querySelector('summary'))).toBe(others);

    const confirmed = pair({
      route: '/checkout',
      routeSource: 'agent_proposal',
      screen: { route: '/checkout', focus: 'New price', reason: 'Total', files: ['index.html'] },
    });
    await rerender(draw([plain, { ...confirmed, routeSource: 'agent_retry' }]));
    expect(lead?.getAttribute('data-primary')).toBe('text');
    const otherDialog = {
      ...confirmed,
      screen: { ...confirmed.screen!, actions: orderScreen.actions },
    };
    await rerender(draw([plain, { ...otherDialog, routeSource: 'agent_retry' }]));
    expect(lead?.getAttribute('data-primary')).toBe('text');
    await rerender(draw([plain, confirmed]));
    expect(lead?.getAttribute('data-primary')).toBe('visual');
    await rerender(draw([plain, otherDialog]));
    expect(lead?.getAttribute('data-primary')).toBe('visual');
    expect(textOf(lead)).toContain('New price');
    expect(textOf(lead)).toContain(heading);
  },
);

it('does not attach the previous search failure to a newly queued route in a read-only Brief', async () => {
  services({ decideProjectAutoCapture: vi.fn(), retryProofAutoCapture: vi.fn() });
  const draw = (autoCapture: ProofBriefView['autoCapture']) => (
    <ProofBrief brief={withScreens({ autoCapture })} imageUrl={imageUrl} />
  );
  const stopped = {
    ...auto,
    status: 'skipped',
    route: '/cart',
    canRetry: true,
    needsRoutePrompt: true,
    screenCalls: 1,
    screenRetried: true,
    screenFailure: 'stopped',
    lastScreen: { captureId: 'last', route: '/cart', width: 800, height: 600 },
    guidanceNotice: true,
    scopeHash: captureOffer.scopeHash,
  } as const;
  const { container, rerender } = await render(draw(stopped));
  expect(textOf(container)).toContain('The search was stopped before reaching this screen.');
  expect(textOf(container)).toContain('Last state reached');
  expect(textOf(container)).not.toMatch(/Specify route|Enable guided search|Keep off/);
  await rerender(draw({ ...stopped, status: 'queued', route: '/orders', canRetry: false }));
  expect(textOf(container)).toContain('Capturing screens');
  expect(textOf(container)).not.toMatch(/search was stopped|Could not find|Last state reached/);
  expect(container.querySelector('img[src="/captures/last.png"]')).toBeNull();
  await rerender(draw({ ...auto, status: 'completed', screenCalls: 1, screenRetried: true }));
  expect(textOf(container)).toContain('1 extra model call');
  expect(textOf(container)).not.toContain('one more time');
});

it('reports the extra model call, fallback reason and each unverified page or file', async () => {
  const brief = withScreens({
    autoCapture: {
      ...auto,
      status: 'completed',
      screenRetried: true,
      screenFailure: 'ambiguous',
      routeSource: 'direct_file',
      route: '/checkout',
      unselectedScreens: ['/cart'],
      unselectedDetails: [
        { name: '/cart', reason: 'not_captured' },
        { name: 'src/Card.tsx', reason: 'not_verified', claimed: true },
        { name: '/orders', reason: 'failed' },
        { name: '/list', reason: 'not_captured' },
      ],
    },
    visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
  });
  const { container } = await render(
    <ProofBrief brief={brief} imageUrl={imageUrl} />,
    undefined,
    'ko',
  );
  expect(textOf(container)).toContain('화면을 다시 고르느라 모델을 1번 더 불렀습니다');
  expect(textOf(container)).toMatch(/같은.*여러.*규칙/);
  const row = (name: string) =>
    [...container.querySelectorAll('li')].find((item) => textOf(item).includes(name));
  expect(textOf(row('/cart'))).toContain('촬영하지 않음');
  expect(textOf(row('/list'))).toContain('촬영하지 않음');
  expect(textOf(row('/orders'))).toContain('촬영 실패');
  expect(textOf(row('src/Card.tsx'))).toContain('확인하지 못함');
  expect(textOf(row('src/Card.tsx'))).toContain('에이전트가 포함됐다고 설명함');
  expect(textOf(row('/orders'))).not.toContain('에이전트가');
  expect(textOf(container).match(/\/cart/g)).toHaveLength(1);
});

it.each([
  [
    'en',
    'AI explanation',
    'No visible change expected.',
    'No screens were captured for this change.',
  ],
  [
    'ko',
    'AI 설명',
    '화면은 달라지지 않을 것으로 예상합니다.',
    '이번 변경에서 촬영한 화면이 없습니다.',
  ],
] as const)(
  'reads as one agent explanation, then the evidence, then what was not captured in %s',
  async (locale, agent, judgment, uncaptured) => {
    const noVisibleChange = 'Only the comment changed.';
    const explanation = 'Names the team that handles orders.';
    const draw = (
      autoCapture: Pick<ProofBriefAutoCapture, 'status'> & Partial<ProofBriefAutoCapture>,
      runId = 'run_1',
    ) => {
      const brief = withScreens({
        autoCapture: {
          ...auto,
          runId: 'run_1',
          screenReport: 'no_visible_change',
          noVisibleChange,
          ...autoCapture,
        },
        ...(autoCapture.status === 'completed'
          ? { visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }) }
          : {}),
      });
      return (
        <ProofBrief
          brief={brief}
          presentation={{
            sources: [],
            provisional: false,
            explanation,
            run: { runId, status: 'succeeded', matches: true },
            excerpts: [
              {
                path: 'app.py',
                before: [{ line: 1, text: '# Orders' }],
                after: [{ line: 1, text: '# Orders: Fulfilment' }],
                partial: false,
              },
            ],
          }}
          imageUrl={imageUrl}
        />
      );
    };
    const inOrder = (parts: string[]) => {
      const text = textOf(container);
      const found = parts.map((part) => text.indexOf(part));
      expect(found).not.toContain(-1);
      expect(found).toEqual([...found].sort((x, y) => x - y));
      expect(text.split(agent)).toHaveLength(2);
    };
    const { container, rerender } = await render(
      draw({ status: 'skipped', skipCode: 'no_visual_changes' }),
      undefined,
      locale,
    );
    inOrder([agent, explanation, judgment, noVisibleChange, 'app.py', uncaptured]);
    await rerender(
      draw({
        status: 'completed',
        routeSource: 'direct_file',
        unselectedDetails: [{ name: '/cart', reason: 'not_captured' }],
      }),
    );
    expect(container.querySelector('img')).not.toBeNull();
    inOrder([agent, explanation, judgment, noVisibleChange, '/cart']);
    expect(textOf(container)).not.toContain(uncaptured);
    expect(textOf(container)).not.toMatch(/did not suggest a screen|화면을 제안하지 않았습니다/);
    await rerender(draw({ status: 'skipped', skipCode: 'no_visual_changes' }, 'run_2'));
    expect(textOf(container)).toContain(uncaptured);
    expect(textOf(container)).not.toContain(noVisibleChange);
  },
);

it('labels the agent’s judgment when only file changes head the brief', async () => {
  const { container } = await render(
    <ProofBrief
      brief={withScreens({
        autoCapture: {
          ...auto,
          runId: 'run_1',
          status: 'skipped',
          skipCode: 'no_visual_changes',
          screenReport: 'no_visible_change',
          noVisibleChange: 'Only the retry interval changed.',
        },
      })}
      presentation={{
        sources: [],
        excerpts: [],
        provisional: false,
        run: { runId: 'run_1', status: 'succeeded', matches: true },
      }}
      files={[changed('app.py') as FileChangeView]}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container)).toMatch(
    /File changes.*app\.py.*AI explanation · No visible change expected/,
  );
});

it.each([
  ['en', /identified as screen files.*agent suggested but Corral did not capture.*\/orders/],
  ['ko', /화면 파일로 확인된 변경이 없습니다.*에이전트가 제안했지만 촬영하지 않은 화면.*\/orders/],
] as const)(
  'names a suggested screen which was not captured instead of claiming that no screen changed in %s',
  async (locale, notice) => {
    const { container } = await render(
      <ProofBrief
        brief={withScreens({
          autoCapture: {
            ...auto,
            status: 'skipped',
            skipCode: 'no_visual_changes',
            screenReport: 'present',
            uncapturedProposals: {
              runId: 'run_2',
              screens: [{ route: '/orders', focus: 'Team filter' }],
            },
          },
        })}
        imageUrl={imageUrl}
      />,
      undefined,
      locale,
    );
    expect(textOf(container)).toMatch(notice);
  },
);

it('distinguishes a missing proposal from a run which never offered screen selection', async () => {
  const draw = (screenReport: 'missing' | 'not_offered') => (
    <ProofBrief
      brief={withScreens({
        autoCapture: { ...auto, status: 'completed', screenReport, routeSource: 'direct_file' },
        visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
      })}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw('missing'));
  expect(textOf(container)).toContain('The agent did not suggest a screen.');
  expect(textOf(container)).toContain('route selection rules');
  expect(textOf(container)).not.toContain('called the model');
  await rerender(draw('not_offered'));
  expect(textOf(container)).not.toContain('The agent did not suggest a screen.');
  await rerender(
    <ProofBrief
      brief={withScreens({
        autoCapture: {
          ...auto,
          status: 'completed',
          screenReport: 'missing',
          screenRetried: true,
          routeSource: 'agent_retry',
        },
        visualCompare: visualBlock({
          pairs: [pair({ screen: orderScreen, routeSource: 'agent_retry' })],
          provenance: observed(),
        }),
      })}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container)).toContain('called the model one more time');
  expect(textOf(container)).not.toContain('route selection rules');
});

it.each([
  [
    'ko',
    '앱을 종료해 촬영을 멈췄습니다.',
    '촬영한 화면에서 차이를 확인하지 못했습니다.',
    '제안한 화면',
  ],
  [
    'en',
    'Capture stopped because the app closed.',
    'The captured screens showed no visible difference.',
    'proposed screens',
  ],
] as const)(
  'explains app closure and identical captures without a proposal in %s',
  async (locale, closed, identical, proposed) => {
    const draw = (autoCapture: ProofBriefView['autoCapture']) => (
      <ProofBrief brief={withScreens({ autoCapture })} imageUrl={imageUrl} />
    );
    const { container, rerender } = await render(
      draw({ ...auto, status: 'skipped', skipCode: 'app_closed' }),
      undefined,
      locale,
    );
    expect(textOf(container)).toContain(closed);
    for (const screenRetried of [false, true]) {
      await rerender(
        draw({
          ...auto,
          status: 'completed',
          routeSource: 'direct_file',
          screenReport: 'missing',
          screenFailure: 'identical',
          screenRetried,
        }),
      );
      expect(textOf(container)).toContain(identical);
      expect(textOf(container)).not.toContain(proposed);
    }
  },
);

it('does not claim a fallback or another call when an unstable proposal still needs a route', async () => {
  services({ retryProofAutoCapture: vi.fn() });
  const { container } = await render(
    <ProofBrief
      brief={withScreens({
        autoCapture: {
          ...auto,
          status: 'skipped',
          canRetry: true,
          screenFailure: 'unstable',
          needsRoutePrompt: true,
        },
      })}
      imageUrl={imageUrl}
      captureProjectId="project"
    />,
  );
  expect(textOf(container)).toContain('The proposed screen kept changing.');
  expect(textOf(container)).not.toMatch(/route selection rules|called the model/);
  expect(container.querySelector('input[name="route"]')).not.toBeNull();
});

it.each([
  [
    'en',
    'Serve static files directly',
    'No install',
    'without running repository commands',
    'isolated browser',
    'Found from changed file',
  ],
  [
    'ko',
    '정적 파일 직접 제공',
    '설치 없음',
    '저장소 명령을 실행하지 않고',
    '격리된 브라우저',
    '바뀐 파일에서 찾음',
  ],
] as const)(
  'explains static HTML before approval in %s',
  async (locale, method, install, direct, browser, reason) => {
    const offer = {
      ...captureOffer,
      routeSource: 'direct_file' as const,
      recipe: { ...captureOffer.recipe, source: 'static' as const },
    };
    services({
      decideProjectAutoCapture: vi.fn(),
      proofBrief: async () =>
        withScreens({ autoCapture: { ...auto, state: 'ask', status: 'idle', offer } }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />, undefined, locale);
    const card = container.querySelector('[data-testid="brief-comparison"] section[aria-label]');
    expect(textOf(card)).toContain(reason);
    expect(textOf(card)).toContain(direct);
    expect(textOf(card)).toContain(browser);
    expect(textOf(card)).toContain(
      locale === 'ko' ? '에이전트가 수정한 스크립트' : 'scripts an agent edits',
    );
    await click(card?.querySelector('summary'));
    expect(textOf(card)).toContain(method);
    expect(textOf(card)).toContain(install);
    expect(textOf(card)).not.toMatch(/npm|pnpm/);
  },
);

it.each([
  [
    'en',
    'Opened in preview during this run',
    'Page importing changed component',
    'Saved route from earlier choice',
    'Route from a recent capture',
  ],
  [
    'ko',
    '실행 중 연 미리보기 경로',
    '바뀐 컴포넌트를 쓰는 화면',
    '이전에 지정한 경로',
    '최근에 촬영한 경로',
  ],
] as const)(
  'shows how automatic capture found the route in %s',
  async (locale, navigation, component, saved, recent) => {
    const view = (
      routeSource: 'agent_navigation' | 'component_import' | 'saved_route' | 'recent_capture',
    ) => (
      <ProofBrief
        brief={withScreens({
          autoCapture: { ...auto, status: 'completed', route: '/orders', routeSource },
        })}
        imageUrl={imageUrl}
      />
    );
    const { container, rerender } = await render(view('agent_navigation'), undefined, locale);
    expect(textOf(container)).toContain(navigation);
    await rerender(view('component_import'));
    expect(textOf(container)).toContain(component);
    await rerender(view('saved_route'));
    expect(textOf(container)).toContain(saved);
    await rerender(view('recent_capture'));
    expect(textOf(container)).toContain(recent);
  },
);

it.each([
  ['en', 'Allow automatic capture and enter path', 'Compare this time only'],
  ['ko', '자동 캡처 허용 후 경로 입력', '이번만 비교'],
] as const)('keeps the missing path behind approval in %s', async (locale, approve, once) => {
  const unresolved = {
    ...auto,
    route: '/',
    routeSource: 'home_fallback',
    needsRoutePrompt: true,
  } as const;
  const offer = { ...captureOffer, route: '/', routeSource: unresolved.routeSource };
  const retryProofAutoCapture = vi.fn();
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'approved', revision: 5 }));
  const proofBrief = vi
    .fn()
    .mockResolvedValueOnce(
      withScreens({
        autoCapture: { ...unresolved, status: 'idle', state: 'ask', offer, canRetry: false },
      }),
    )
    .mockResolvedValue(
      withScreens({ autoCapture: { ...unresolved, status: 'skipped', canRetry: true } }),
    );
  services({ proofBrief, decideProjectAutoCapture, retryProofAutoCapture });
  const { container } = await render(<ProofBriefPanel session={session} />, undefined, locale);
  expect(container.querySelector('input[name="route"]')).toBeNull();
  expect(captureButton(container, once)).toBeUndefined();
  expect(textOf(container)).not.toContain(locale === 'ko' ? '기본 홈 화면' : 'Default home screen');
  await click(captureButton(container, approve));
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith(
    'project',
    expect.objectContaining({ action: 'approve', runId: 'run_2' }),
  );
  expect(container.querySelectorAll('input[name="route"]')).toHaveLength(1);
  expect(container.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe('');
  expect(retryProofAutoCapture).not.toHaveBeenCalled();
});

it.each([
  ['en', 'Couldn’t find the changed screen.', 'use it next time', 'Screen path', 'Capture screen'],
  [
    'ko',
    '바뀐 화면의 경로를 찾지 못했습니다.',
    '다음부터 이 경로를 씁니다',
    '화면 경로',
    '화면 찍기',
  ],
] as const)(
  'asks for one missing path and captures it for this run in %s',
  async (locale, prompt, remember, label, action) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    const proofBrief = vi
      .fn()
      .mockResolvedValueOnce(
        withScreens({
          autoCapture: { ...auto, status: 'skipped', canRetry: true, needsRoutePrompt: true },
        }),
      )
      .mockResolvedValue(withScreens({ autoCapture: { ...auto, status: 'queued' } }));
    services({ retryProofAutoCapture, proofBrief });
    const { container } = await render(<ProofBriefPanel session={session} />, undefined, locale);
    expect(textOf(container)).toContain(prompt);
    expect(textOf(container)).toContain(remember);
    const fields = container.querySelectorAll<HTMLInputElement>('input[name="route"]');
    expect(fields).toHaveLength(1);
    const field = fields.item(0);
    expect(field.getAttribute('aria-label')).toBe(label);
    for (const path of [
      '',
      'orders/7',
      '/orders?token=1',
      '/orders#details',
      '/iframe.html?id=atoms-widget--demo',
      '/orders/7',
    ]) {
      await enterRoute(field, path);
      await click(captureButton(container, action));
      if (path !== '/orders/7') {
        expect(retryProofAutoCapture).not.toHaveBeenCalled();
        expect(textOf(container.querySelector('[role="alert"]'))).toContain('/checkout');
      }
    }
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^capture_/),
      runId: 'run_2',
      route: '/orders/7',
    });
    expect(container.querySelector('input[name="route"]')).toBeNull();
  },
);

it.each([
  ['en', 'Reference images (captured during work · unverified version)'],
  ['ko', '참고 이미지 (작업 중 촬영 · 버전 미확인)'],
] as const)(
  'keeps reference images separate from the primary comparison in %s',
  async (locale, label) => {
    const image = {
      evidenceId: 'photo',
      runId: 'run_2',
      url: '/api/v1/sessions/session/preview-evidence/photo',
      recordedAt: observed().recordedAt,
    };
    const brief = withScreens({
      referenceImages: [
        { ...image, route: '/cart' },
        { ...image, evidenceId: 'second', url: '/api/v1/sessions/session/preview-evidence/second' },
      ],
    });
    services({ proofBrief: async () => brief });
    function Inline() {
      const reading = useProofBrief({ session, inline: true });
      return <BriefEvidence sessionId="session" shown reading={reading} />;
    }
    const { container, rerender } = await render(
      <ProofBriefPanel session={session} />,
      undefined,
      locale,
    );
    const check = async () => {
      const primary = container.querySelector('[data-testid="brief-comparison"]');
      expect(primary?.getAttribute('data-primary')).toBe('text');
      expect(primary?.querySelector('img')).toBeNull();
      const summary = [...container.querySelectorAll('summary')].find(
        (node) => textOf(node) === label,
      );
      const group = summary?.closest('details');
      expect(group?.open).toBe(false);
      expect(primary?.contains(group ?? null)).toBe(false);
      await click(summary);
      expect(textOf(group)).toContain('/cart');
      expect(
        [...(group?.querySelectorAll('img') ?? [])].map((item) => item.getAttribute('src')),
      ).toEqual(brief.referenceImages?.map((item) => item.url));
    };
    await check();
    await rerender(<Inline />);
    await check();
    await rerender(
      <HistoricalBrief
        history={{ read: { state: 'ready', value: brief }, retry: vi.fn() }}
        fileLink={() => <a href="/file">Code</a>}
      />,
    );
    await check();
  },
);

it.each([
  ['Allow and compare · auto next time', 'approve', false],
  ['Compare this time only', 'decline', true],
  ['Dismiss automatic capture', 'decline', false],
] as const)('reviews the exact offer, then handles %s', async (button, action, once) => {
  const offer = captureOffer;
  const decideProjectAutoCapture = vi.fn(async () => ({
    state: action === 'approve' ? 'approved' : 'declined',
    revision: 5,
  }));
  const captureProofBriefOnce = vi.fn(async () =>
    visualBlock({ pairs: [pair()], provenance: observed() }),
  );
  const proofBrief = vi
    .fn()
    .mockResolvedValueOnce(
      withScreens({ autoCapture: { ...auto, state: 'ask', status: 'idle', offer } }),
    )
    .mockResolvedValue(withScreens({}));
  services({
    decideProjectAutoCapture,
    proofBrief,
    captureProofBriefOnce,
    proofCaptureOptions: async () => ({
      baseTree: BASE,
      headTree: HEAD,
      fingerprint: 'c'.repeat(64),
      copyGeneration: 1,
      candidates: [
        { id: 'different' },
        {
          id: offer.candidateId,
          ...offer.recipe,
          route: offer.route,
          viewports: offer.viewports.map((label) => ({ ...pair().viewport, label })),
          themes: ['light'],
          readiness: { kind: 'selector', value: 'main', timeoutMs: 5000 },
        },
      ],
    }),
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  const slot = container.querySelector('[data-testid="brief-comparison"]');
  expect(textOf(slot)).toContain('Compare before and after for Checkout.');
  expect(textOf(slot)).toContain('/checkout · Desktop and Mobile');
  expect(textOf(slot)).toContain('const timeout = 1500;');
  const details = slot?.querySelector('section[aria-label="Automatic screen capture"] details') as
    | HTMLDetailsElement
    | null
    | undefined;
  expect(details?.open).toBe(false);
  await click(details?.querySelector('summary'));
  for (const part of [offer.recipe.command, offer.recipe.cwd, offer.recipe.installCommand])
    expect(textOf(details)).toContain(part);
  await click(captureButton(container, button));
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith('project', {
    operationId: expect.stringMatching(/^[A-Za-z]/),
    action,
    ...(action === 'approve' ? { guidedScreens: false } : {}),
    expectedRevision: 4,
    expectedHash: offer.scopeHash,
    sessionId: 'session',
    runId: 'run_2',
    candidateId: offer.candidateId,
  });
  expect(captureProofBriefOnce).toHaveBeenCalledTimes(once ? 1 : 0);
  if (once)
    expect(captureProofBriefOnce).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({
        candidateId: offer.candidateId,
        fingerprint: 'c'.repeat(64),
        route: '/checkout',
        operationId: expect.stringMatching(/^[A-Za-z]/),
      }),
    );
  expect(captureButton(container, 'Allow and compare · auto next time')).toBeUndefined();
  expect(captureButton(container, 'Capture screens')).toBeDefined();
});

it.each([
  ['en', 'Install command', 'Previously approved'],
  ['ko', '설치 명령', '이전에 허용한 설정'],
] as const)(
  'compares the new npm and previous pnpm commands in the %s approval card',
  async (locale, install, previous) => {
    const offer = {
      ...captureOffer,
      recipe: { command: 'npm run dev', cwd: 'apps/web', preparation: 'npm_ci' as const },
      previousRecipe: captureOffer.recipe,
      changedReasons: ['install_changed' as const],
    };
    services({
      decideProjectAutoCapture: vi.fn(),
      proofBrief: async () =>
        withScreens({ autoCapture: { ...auto, state: 'ask', status: 'idle', offer } }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />, undefined, locale);
    const card = container.querySelector('[data-testid="brief-comparison"] section[aria-label]');
    expect(textOf(card)).toContain(install);
    expect(textOf(card)).toContain(previous);
    const [current, approved] = card?.querySelectorAll('dl') ?? [];
    expect(current?.closest('details:not([open])')).toBeNull();
    expect(approved?.closest('details:not([open])')).toBeNull();
    expect(textOf(current)).toContain('npm ci --ignore-scripts');
    expect(textOf(approved)).toContain(captureOffer.recipe.installCommand);
    for (const recipe of [current, approved])
      expect(textOf(recipe)).toContain(
        locale === 'ko' ? '패키지 코드를 실행하지 않습니다' : 'won’t run package code',
      );
  },
);

it.each([
  ['missing candidate', []],
  ['replaced command', [{ id: captureOffer.candidateId, command: 'pnpm different' }]],
  [
    'changed static serving mode',
    [
      {
        ...captureOffer.recipe,
        source: 'static',
        id: captureOffer.candidateId,
        route: captureOffer.route,
        viewports: captureOffer.viewports.map((label) => ({ ...pair().viewport, label })),
      },
    ],
  ],
] as const)('keeps the offer undecided when a one-time capture has a %s', async (_, candidates) => {
  const captureProofBriefOnce = vi.fn();
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'declined', revision: 5 }));
  services({
    decideProjectAutoCapture,
    proofBrief: async () =>
      withScreens({
        autoCapture: {
          ...auto,
          status: 'idle',
          offer: {
            ...captureOffer,
            changedReasons: [
              'command_changed',
              'cwd_changed',
              'install_changed',
              'project_folder_changed',
            ],
          },
        },
      }),
    proofCaptureOptions: async () => ({
      baseTree: BASE,
      headTree: HEAD,
      candidates,
    }),
    captureProofBriefOnce,
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  const notice = textOf(container.querySelector('[data-testid="brief-comparison"]'));
  for (const reason of ['start command', 'working directory', 'install method', 'project folder'])
    expect(notice).toContain(reason);
  await click(captureButton(container, 'Compare this time only'));
  expect(decideProjectAutoCapture).not.toHaveBeenCalled();
  expect(captureProofBriefOnce).not.toHaveBeenCalled();
  expect(textOf(container.querySelector('[role="alert"]'))).toContain('configuration changed');
  expect(captureButton(container, 'Compare this time only')?.disabled).toBe(false);
});

it.each(['agent_proposal', 'agent_retry', 'saved_method', 'agent_navigation'] as const)(
  'retries the completed %s capture for the same run',
  async (routeSource) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    const api = services({
      retryProofAutoCapture,
      proofBrief: async () =>
        withScreens({
          autoCapture: {
            ...auto,
            status: 'completed',
            candidateId: 'option_orders',
            routeSource,
            screenReport: routeSource === 'agent_proposal' ? 'present' : 'missing',
            route: orderScreen.route,
            canRetry: true,
          },
          visualCompare: visualBlock({
            pairs: [
              pair({
                scenarioId: 'screen_abcdef0123456789abcdef01',
                screen: orderScreen,
                routeSource,
              }),
            ],
            provenance: observed(),
          }),
        }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />);
    expect(textOf(container)).not.toContain('route selection rules');
    if (routeSource === 'agent_navigation' || routeSource === 'saved_method')
      expect(textOf(container)).not.toContain(orderScreen.reason);
    const retry = captureButton(container, 'Retry capture');
    expect(retry?.disabled).toBe(false);
    await click(retry);
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^capture_/),
      runId: 'run_2',
    });
    expect(api.captureProofBrief).not.toHaveBeenCalled();
  },
);

it('retries a synthetic scenario as an automatic capture for its run', async () => {
  const scenarioId = 'auto_option_checkout';
  const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
  const brief = withScreens({
    autoCapture: { ...auto, status: 'completed', candidateId: 'option_checkout', canRetry: true },
    visualCompare: visualBlock({ pairs: [pair({ scenarioId })], provenance: observed() }),
  });
  const api = services({
    retryProofAutoCapture,
    proofBrief: async () => ({
      ...brief,
      details: { ...brief.details, scenarios: [{ scenarioId, revision: 1, name: 'Checkout' }] },
    }),
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(captureButton(container, 'Capture Checkout again')).toBeUndefined();
  await click(captureButton(container, 'Retry capture'));
  expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
    operationId: expect.stringMatching(/^[A-Za-z]/),
    runId: 'run_2',
  });
  expect(api.captureProofBrief).not.toHaveBeenCalled();
});

it.each(['home_fallback', 'saved_route'] as const)(
  'allows route correction after an unchanged %s alongside an identical proposal',
  async (routeSource) => {
    const home = routeSource === 'home_fallback';
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    services({
      retryProofAutoCapture,
      proofBrief: async () =>
        withScreens({
          autoCapture: {
            ...auto,
            status: 'completed',
            candidateId: 'option_orders',
            routeSource,
            route: home ? '/' : '/cart',
            canRetry: true,
            needsRoutePrompt: home,
            screenFailure: 'identical',
          },
          visualCompare: visualBlock({
            pairs: [
              pair({ scenarioId: 'auto_option_orders', routeSource, pixelDiffRatio: 0 }),
              pair({
                scenarioId: 'screen_abcdef0123456789abcdef01',
                screen: orderScreen,
                routeSource: 'agent_proposal',
                relatedScreen: true,
                pixelDiffRatio: 0,
              }),
            ],
            provenance: observed(),
          }),
        }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />);
    if (!home) await click(captureButton(container, 'Specify route'));
    const field = container.querySelector<HTMLInputElement>('input[name="route"]');
    if (!field?.form) throw new Error('Missing the route correction form');
    expect(textOf(container)).toContain(
      home
        ? 'No difference was visible on the home screen.'
        : 'No difference was visible on /cart.',
    );
    await enterRoute(field, '/orders/7');
    await click(captureButton(field.form, home ? 'Capture screen' : 'Retry capture'));
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^capture_/),
      runId: 'run_2',
      route: '/orders/7',
    });
  },
);

it.each([
  ['en', 'Could not confirm a difference', 'Specify route'],
  ['ko', '차이를 확인하지 못했습니다', '화면 지정'],
] as const)(
  'keeps identical photos of the changed screen without redirecting the reviewer in %s',
  async (locale, notice, specify) => {
    services({ retryProofAutoCapture: vi.fn() });
    const brief = withScreens({
      autoCapture: { ...auto, status: 'completed', route: '/', canRetry: true },
      visualCompare: visualBlock({
        pairs: [pair({ pixelDiffRatio: 0, relatedScreen: true })],
        provenance: observed(),
      }),
    });
    const { container } = await render(
      <ProofBrief
        brief={brief}
        presentation={brief.details.presentation}
        imageUrl={imageUrl}
        captureProjectId="project"
      />,
      undefined,
      locale,
    );
    expect(textOf(container)).toContain(notice);
    expect(textOf(container)).not.toMatch(/another screen|다른 곳/);
    expect(captureButton(container, specify)).toBeUndefined();
    expect(container.querySelector('[data-primary="text"]')).not.toBeNull();
    const disclosure = container.querySelector('[data-testid="brief-visual"]')?.closest('details');
    expect(disclosure?.open).toBe(false);
    await click(disclosure?.querySelector('summary'));
    expect(disclosure?.querySelectorAll('img')).toHaveLength(2);
  },
);

it('uses only captures verified for the current version and labels the real trees and run', async () => {
  const reusedFrom = { runId: 'run_1', runNumber: 1, forTree: HEAD };
  const shot = pair({
    headTree: OLDER,
    head: { ...pair().head, provenance: observed(OLDER) },
    provenance: observed(OLDER),
    reusedFrom,
  });
  const draw = (capture: typeof shot) => (
    <ProofBrief
      brief={withScreens({
        visualCompare: visualBlock({ pairs: [capture], provenance: capture.provenance }),
        autoCapture: { ...auto, status: 'skipped', skipCode: 'no_visual_changes' },
      })}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw(shot), undefined, 'ko');
  const label = '실행 #1에서 촬영, 이후 화면 파일은 바뀌지 않음';
  const primary = container.querySelector('[data-primary="visual"]');
  expect(textOf(primary)).toContain(label);
  expect(textOf(primary)).toContain(short(OLDER));
  expect(textOf(container)).not.toContain('촬영한 화면이 없습니다');
  await click(primary?.querySelector('button[aria-label="화면 비교 크게 보기"]'));
  const dialog = document.querySelector('[role="dialog"]');
  expect(textOf(dialog)).toContain(label);
  await press(dialog ?? document.body, 'Escape');
  for (const invalid of [
    { ...shot, reusedFrom: { ...reusedFrom, forTree: BASE } },
    { ...shot, head: pair().head },
    { ...pair(), reusedFrom: { ...reusedFrom, forTree: BASE } },
  ]) {
    await rerender(draw(invalid));
    expect(container.querySelector('img')).toBeNull();
    expect(textOf(container)).not.toContain(label);
  }
});

it('leads with a state only the current version can open instead of an older change', async () => {
  const older = pair({
    screen: orderScreen,
    capturedRunNumber: 2,
    headTree: OLDER,
    head: { ...pair().head, captureId: 'older', provenance: observed(OLDER) },
    provenance: observed(OLDER),
    reusedFrom: { runId: 'run_2', runNumber: 2, forTree: HEAD },
  });
  const current = pair({
    screen: { ...orderScreen, actions: [{ kind: 'click', role: 'button', name: 'Get coupon' }] },
    routeSource: 'agent_retry',
    capturedRunNumber: 3,
    previousStateUnavailable: true,
    pixelDiffRatio: undefined,
  });
  const { container } = await render(
    <ProofBrief
      brief={withScreens({
        visualCompare: visualBlock({ pairs: [older, current], provenance: observed() }),
        autoCapture: { ...auto, status: 'completed' },
      })}
      imageUrl={imageUrl}
    />,
  );
  const primary = container.querySelector('[data-primary="visual"]');
  expect(textOf(primary)).toContain('Click Get coupon');
  expect(textOf(primary)).toContain('The previous version could not open this state.');
  expect(textOf(primary)).not.toContain('#2');
});

it.each([
  ['unchanged', 0],
  ['unknown', undefined],
] as const)('features a previous change when the current comparison is %s', async (_, ratio) => {
  const current = pair({ route: '/cart', capturedRunNumber: 3, pixelDiffRatio: ratio });
  const previous = pair({
    route: '/orders',
    capturedRunNumber: 1,
    headTree: OLDER,
    head: { ...current.head, captureId: 'orders', provenance: observed(OLDER) },
    provenance: observed(OLDER),
    reusedFrom: {
      runId: 'run_2',
      runNumber: 2,
      forTree: HEAD,
      changes: { kind: 'changed', path: 'cart.html', count: 1 },
    },
  });
  const brief = withScreens({
    visualCompare: visualBlock({ pairs: [current, previous], provenance: observed() }),
    autoCapture: { ...auto, runId: 'run_3', status: 'completed' },
  });
  const { container } = await render(
    <ProofBrief brief={brief} presentation={brief.details.presentation} imageUrl={imageUrl} />,
  );
  const primary = container.querySelector('[data-primary="visual"]');
  expect(textOf(primary)).toContain('/orders');
  expect(textOf(primary)).toContain(
    'Captured in Run #1. cart.html changed since then. Its effect on the screen was not checked.',
  );
  expect(primary?.querySelector('img[src="/captures/orders.png"]')).not.toBeNull();
});

it.each(['whole', 'embedded'])(
  'keeps retry and capture provenance with the selected screen in the %s Brief',
  async (surface) => {
    const current = pair({ scenarioId: 'auto_option_cart', capturedRunNumber: 2, route: '/cart' });
    const prior = pair({
      ...current,
      route: '/orders',
      capturedRunNumber: 1,
      headTree: OLDER,
      head: { ...current.head, captureId: 'orders', provenance: observed(OLDER) },
      provenance: observed(OLDER),
      reusedFrom: {
        runId: 'run_1',
        runNumber: 1,
        forTree: HEAD,
        changes: { kind: 'changed', path: 'src/app.ts', count: 1 },
      },
    });
    services({
      retryProofAutoCapture: vi.fn(),
      proofBrief: async () =>
        withScreens({
          autoCapture: { ...auto, status: 'completed', candidateId: 'option_cart', canRetry: true },
          visualCompare: visualBlock({ pairs: [current, prior], provenance: observed() }),
        }),
    });
    function Inline() {
      const reading = useProofBrief({ session, inline: true });
      return <BriefEvidence sessionId="session" shown reading={reading} />;
    }
    const { container } = await render(
      surface === 'whole' ? <ProofBriefPanel session={session} /> : <Inline />,
    );
    const visual = container.querySelector('[data-testid="brief-visual"]');
    expect(textOf(visual)).toContain('Captured in Run #2');
    expect(textOf(visual)).toContain('/cart');
    expect(textOf(container)).not.toContain('Captured in Run #1');
    expect(captureButton(container, 'Retry capture')).toBeDefined();
    await click(visual?.querySelector('[role="combobox"]'));
    await click(
      [...document.querySelectorAll('[role="option"]')].find((item) =>
        textOf(item).includes('/orders'),
      ),
    );
    expect(textOf(visual)).toContain(
      'Captured in Run #1. src/app.ts changed since then. Its effect on the screen was not checked.',
    );
    expect(textOf(visual)).toContain('/orders');
    expect(textOf(container)).not.toContain('Captured in Run #2');
    expect(captureButton(container, 'Retry capture')).toBeUndefined();
  },
);

it('shows a reused identical pair as secondary evidence without a stale warning', async () => {
  const shot = pair({
    headTree: OLDER,
    head: { ...pair().head, provenance: observed(OLDER) },
    provenance: observed(OLDER),
    routeSource: 'agent_navigation',
    route: '/orders',
    reusedFrom: { runId: 'run_1', runNumber: 1, forTree: HEAD, changes: { kind: 'documentation' } },
    pixelDiffRatio: 0,
    relatedScreen: true,
  });
  services({
    proofBrief: async () =>
      withScreens({
        autoCapture: {
          ...auto,
          runId: 'run_1',
          status: 'completed',
          route: '/orders',
          routeSource: 'agent_navigation',
        },
        visualCompare: visualBlock({ pairs: [shot], provenance: shot.provenance }),
      }),
  });
  function Inline() {
    const reading = useProofBrief({ session, inline: true });
    return <BriefEvidence sessionId="session" shown reading={reading} />;
  }
  const { container } = await render(<Inline />);
  const row = container.querySelector('[data-evidence="visual"]');
  expect(textOf(row)).toContain('1 pair');
  await click(row?.querySelector('button[aria-expanded]'));
  expect(textOf(row)).toContain('Captured in Run #1');
  expect(textOf(row)).toContain('No screen files have changed since then.');
  expect(textOf(container)).not.toContain('during this run');
  expect(textOf(row)).toContain('Opened in preview');
  expect(row?.querySelector('img')).toBeTruthy();
});

it.each([
  ['unchanged', pair({ pixelDiffRatio: 0 }), 'text'],
  ['moving', pair({ stability: 'unstable' }), 'text'],
  ['resized', pair({ pixelDiffRatio: 0, head: { ...pair().head, width: 640 } }), 'visual'],
  ['unknown', pair({ pixelDiffRatio: undefined }), 'visual'],
  [
    'unreachable previous state',
    pair({ screen: orderScreen, previousStateUnavailable: true, pixelDiffRatio: 0 }),
    'visual',
  ],
] as const)('places a %s pair in the right part of the Brief', async (kind, shot, primary) => {
  const brief = withScreens({
    visualCompare: visualBlock({ pairs: [shot], provenance: observed() }),
    autoCapture: { ...auto, status: 'completed', route: '/' },
  });
  const { container } = await render(
    <ProofBrief brief={brief} presentation={brief.details.presentation} imageUrl={imageUrl} />,
  );
  expect(
    container.querySelector('[data-testid="brief-comparison"]')?.getAttribute('data-primary'),
  ).toBe(primary);
  if (primary === 'visual') return;
  const disclosure = container.querySelector('[data-testid="brief-visual"]')?.closest('details');
  expect(disclosure?.open).toBe(false);
  expect(textOf(container)).toContain(
    kind === 'moving'
      ? 'Screen kept moving, so the difference could not be confirmed'
      : 'No difference was visible on the home screen.',
  );
  await click(disclosure?.querySelector('summary'));
  expect(disclosure?.querySelector('img')).toBeTruthy();
});

it.each([
  [
    'en',
    'No difference was visible on /orders.',
    'Specify route',
    'use this path next time',
    'Retry capture',
  ],
  [
    'ko',
    '/orders에서는 차이가 보이지 않았습니다.',
    '화면 지정',
    '다음부터 이 경로를 씁니다',
    '다시 찍기',
  ],
] as const)(
  'keeps identical photos secondary in the evidence row and retries with a path only in %s',
  async (locale, unchanged, specify, remember, retry) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    services({
      retryProofAutoCapture,
      proofBrief: async () =>
        withScreens({
          autoCapture: { ...auto, status: 'completed', route: '/orders' },
          visualCompare: visualBlock({
            pairs: [pair({ pixelDiffRatio: 0 })],
            provenance: observed(),
          }),
        }),
    });
    function Inline() {
      const reading = useProofBrief({ session, inline: true });
      return <BriefEvidence sessionId="session" shown reading={reading} />;
    }
    const { container } = await render(<Inline />, undefined, locale);
    expect(textOf(container)).toContain(unchanged);
    const toggle = container.querySelector('[data-evidence="visual"] button[aria-expanded]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    await click(toggle);
    expect(container.querySelector('[data-evidence="visual"] img')).toBeTruthy();
    await click(captureButton(container, specify));
    expect(textOf(container)).toContain(remember);
    const input = container.querySelector<HTMLInputElement>('input[placeholder="/checkout"]');
    if (!input) throw new Error('Missing route field');
    for (const path of ['//example.com', '/checkout']) {
      await enterRoute(input, path);
      await click(captureButton(container, retry));
      if (path.startsWith('//')) expect(retryProofAutoCapture).not.toHaveBeenCalled();
    }
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^[A-Za-z]/),
      runId: 'run_2',
      route: '/checkout',
    });
  },
);

it.each([
  ['en', 'Specify route', 'Retry capture', '/iframe.html?id=atoms-widget--preview'],
  ['ko', '화면 지정', '다시 찍기', '/iframe.html?viewMode=story&id=atoms-widget--preview'],
] as const)(
  'validates Storybook paths after identical captures in %s',
  async (locale, specify, retry, correction) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    services({
      retryProofAutoCapture,
      proofBrief: async () =>
        withScreens({
          autoCapture: { ...auto, status: 'completed', storybook: true, route: '/' },
          visualCompare: visualBlock({
            pairs: [pair({ pixelDiffRatio: 0 })],
            provenance: observed(),
          }),
        }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />, undefined, locale);
    await click(captureButton(container, specify));
    const field = container.querySelector<HTMLInputElement>('input[name="route"]');
    if (!field) throw new Error('Missing route field');
    for (const invalid of ['/checkout', `${correction}&extra=1`]) {
      await enterRoute(field, invalid);
      await click(captureButton(container, retry));
      expect(retryProofAutoCapture).not.toHaveBeenCalled();
      expect(textOf(container.querySelector('[role="alert"]'))).toContain('/iframe.html?id=');
    }
    await enterRoute(field, correction);
    await click(captureButton(container, retry));
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^capture_/),
      runId: 'run_2',
      route: correction,
    });
  },
);

it.each([
  ['/iframe.html?id=atoms-widget--demo&viewMode=story', undefined],
  ['/checkout', undefined],
  ['/checkout', ' /checkout '],
] as const)(
  'retries a readiness failure on %s without overriding the route (edit: %s)',
  async (route, edit) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    services({
      retryProofAutoCapture,
      proofBrief: async () =>
        withScreens({
          autoCapture: {
            ...auto,
            status: 'failed',
            canRetry: true,
            failureStage: 'readiness',
            needsRoutePrompt: false,
            route,
          },
        }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />);
    if (edit) {
      const field = container.querySelector<HTMLInputElement>('input[name="route"]');
      if (!field) throw new Error('Missing route field');
      await enterRoute(field, edit);
    }
    await click(captureButton(container, 'Retry capture'));
    expect(retryProofAutoCapture.mock.calls).toStrictEqual([
      ['session', { operationId: expect.stringMatching(/^capture_/), runId: 'run_2' }],
    ]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  },
);

it.each([
  ['readiness', false, '/checkout', '/billing'],
  [
    'readiness',
    false,
    '/iframe.html?id=atoms-widget--demo',
    '/iframe.html?id=atoms-widget--preview&viewMode=story',
  ],
  ['browser', true, '/typo', '/orders/42'],
] as const)(
  'lets the user correct the failed path after a %s failure (prompt: %s, path: %s)',
  async (failureStage, needsRoutePrompt, route, correction) => {
    const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
    services({
      retryProofAutoCapture,
      proofBrief: async () =>
        withScreens({
          autoCapture: {
            ...auto,
            status: 'failed',
            canRetry: true,
            failureStage,
            needsRoutePrompt,
            route,
          },
        }),
    });
    const { container } = await render(<ProofBriefPanel session={session} />);
    const fields = container.querySelectorAll<HTMLInputElement>('input[name="route"]');
    expect(fields).toHaveLength(1);
    const field = fields.item(0);
    expect(field.value).toBe(route);
    await enterRoute(field, correction);
    await click(captureButton(container, 'Retry capture'));
    expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
      operationId: expect.stringMatching(/^capture_/),
      runId: 'run_2',
      route: correction,
    });
  },
);

it.each([
  ['install', 'Could not install dependencies'],
  ['start', 'Could not start the preview'],
  ['browser', 'Could not capture the screen in the browser'],
  ['readiness', 'The screen was not ready in time'],
  ['cleanup', 'Could not confirm cleanup'],
  ['other', 'Could not capture the screen'],
] as const)('describes a failed %s and offers a single retry', async (failureStage, reason) => {
  const retryProofAutoCapture = vi.fn(async () => ({ ...auto, status: 'queued' }));
  services({
    retryProofAutoCapture,
    proofBrief: async () =>
      withScreens({ autoCapture: { ...auto, status: 'failed', failureStage } }),
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container)).toContain(reason);
  await click(captureButton(container, 'Retry capture'));
  expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith('session', {
    operationId: expect.stringMatching(/^[A-Za-z]/),
    runId: 'run_2',
  });
});

it.each([
  ['en', 'npm executable', 'outside the repository'],
  ['ko', 'npm 실행 파일', '저장소 밖'],
] as const)(
  'explains a missing host npm after automatic capture fails in %s',
  async (locale, tool, hint) => {
    const brief = withScreens({
      autoCapture: { ...auto, status: 'failed', failureStage: 'install', reason: 'missing_npm' },
    });
    const { container } = await render(
      <ProofBrief brief={brief} imageUrl={imageUrl} />,
      undefined,
      locale,
    );
    const message = [...container.querySelectorAll('[role="status"]')].map(textOf).join(' ');
    expect(message).toContain(tool);
    expect(message).toContain(hint);
    expect(message).not.toMatch(/Could not install dependencies|의존성을 설치하지 못했습니다/);
  },
);

it.each(['yarn', 'bun'] as const)('explains why %s was skipped', async (manager) => {
  const brief = withScreens({
    autoCapture: { ...auto, status: 'skipped', skipCode: `unsupported_manager_${manager}` },
  });
  const { container } = await render(<ProofBrief brief={brief} imageUrl={imageUrl} />);
  expect(textOf(container).toLowerCase()).toContain(`${manager} projects`);
});

it.each([
  [
    'en',
    'start command changed',
    'start of the conversation',
    'next edit',
    'Changed screens not captured',
  ],
  ['ko', '시작 명령이 바뀌어', '대화 시작', '다음 수정', '바뀌었지만 촬영하지 않은 화면'],
] as const)(
  'explains an omitted version and unselected screens alongside a valid comparison in %s',
  async (locale, reason, version, next, unselected) => {
    const view = (autoCapture: ProofBriefView['autoCapture']) => (
      <ProofBrief
        brief={withScreens({
          autoCapture,
          visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
        })}
        imageUrl={imageUrl}
      />
    );
    const { container, rerender } = await render(
      view({
        ...auto,
        status: 'completed',
        omitted: { sessionBase: 'scope_changed' },
        unselectedScreens: ['/cart', '/confirm'],
      }),
      undefined,
      locale,
    );
    expect(container.querySelector('[data-primary="visual"] img')).toBeTruthy();
    const message = textOf(container);
    for (const label of [reason, version, next, unselected, '/cart', '/confirm'])
      expect(message).toContain(label);
    expect(message).not.toMatch(/Could not install dependencies|의존성을 설치하지 못했습니다/);
    await rerender(view({ ...auto, status: 'completed', omitted: { runStart: 'unavailable' } }));
    expect(textOf(container)).toContain(locale === 'ko' ? '실행 시작' : 'start of the run');
    expect(textOf(container)).not.toContain(reason);
    await rerender(view({ ...auto, status: 'skipped', skipCode: 'unsupported_manager_pnpm' }));
    expect(textOf(container)).toContain('pnpm 9');
    expect(textOf(container)).toContain('pnpm 12');
  },
);

it('explains a changed start command without asking for a new preview service when both baselines were omitted', async () => {
  const brief = withScreens({
    autoCapture: {
      ...auto,
      status: 'completed',
      omitted: { sessionBase: 'scope_changed', runStart: 'scope_changed' },
    },
  });
  services({
    proofBrief: async () => ({
      ...brief,
      details: {
        ...brief.details,
        files: [{ path: 'Checkout.tsx', status: 'modified' }],
        captureCandidateAvailable: false,
      },
    }),
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container)).toContain('start of the conversation and the start of the run');
  expect(textOf(container)).toContain('next edit');
  expect(textOf(container)).not.toMatch(/add a preview service|Could not install dependencies/);
});

it.each([
  ['en', 'npm on this computer'],
  ['ko', '이 컴퓨터의 npm'],
] as const)('explains npm prerequisites for a skipped capture in %s', async (locale, runtime) => {
  const brief = withScreens({
    autoCapture: { ...auto, status: 'skipped', skipCode: 'unsupported_manager_npm' },
  });
  const { container } = await render(
    <ProofBrief brief={brief} imageUrl={imageUrl} />,
    undefined,
    locale,
  );
  expect(textOf(container)).toContain(runtime);
  expect(textOf(container)).toContain('package-lock.json');
  expect(textOf(container)).toContain('npm-shrinkwrap.json');
});

it('refreshes the panel in place when capture finishes before other checks', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const active = { ...auto, status: 'queued' } as const;
  const done = { ...auto, status: 'completed' } as const;
  const proofBrief = vi
    .fn()
    .mockResolvedValueOnce(withScreens({ autoCapture: active }))
    .mockResolvedValue(
      withScreens({
        autoCapture: done,
        visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
      }),
    );
  const runResultBundle = vi
    .fn()
    .mockResolvedValueOnce(resultBundle({ autoCapture: active }))
    .mockResolvedValue(
      resultBundle({
        autoCapture: done,
        checkQueue: [
          { commandId: 'test', name: 'test', state: 'running', reason: null, attempts: 1 },
        ],
      }),
    );
  services({ proofBrief, runResultBundle });
  const { container } = await render(<ProofBriefPanel session={session} />);
  expect(textOf(container)).toContain('Capturing screens');
  expect(container.querySelector('[data-primary="text"]')).not.toBeNull();
  const setup = container.querySelector('details');
  if (!setup) throw new Error('Missing setup');
  await click(setup.querySelector('summary'));
  setup.querySelector('summary')?.focus();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
  });
  expect(container.querySelector('[data-primary="visual"] img')).not.toBeNull();
  expect(setup.open).toBe(true);
  expect(document.activeElement).toBe(setup.querySelector('summary'));
  expect(proofBrief).toHaveBeenCalledTimes(2);
});

it.for(['queued', 'capturing'] as const)(
  'refreshes an open historical Brief after a %s capture settles',
  async (status, { onTestFinished }) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const active = { ...auto, status };
    const done = { ...auto, status: 'completed' } as const;
    const recorded = (changes: Partial<ProofBriefView>) => {
      const brief = withScreens(changes);
      const run = { runId: auto.runId, status: 'succeeded', matches: true };
      return {
        ...brief,
        details: { ...brief.details, presentation: { ...brief.details.presentation, run } },
      };
    };
    const proofBrief = vi
      .fn()
      .mockResolvedValueOnce(recorded({ autoCapture: active }))
      .mockResolvedValue(
        recorded({
          autoCapture: done,
          visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }),
        }),
      );
    const runResultBundle = vi
      .fn()
      .mockResolvedValueOnce(resultBundle({ autoCapture: active }))
      .mockResolvedValue(resultBundle({ autoCapture: done }));
    services({ proofBrief, runResultBundle });
    const past = { ...resultBundle(), from: BASE, to: HEAD, notice: null };
    function History() {
      const history = useHistoricalBrief(past);
      return <HistoricalBrief history={history} fileLink={() => <a href="/file">Code</a>} />;
    }
    const { container } = await render(<History />);
    expect(textOf(container)).toContain('Capturing screens');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
    });
    expect(container.querySelector('[data-primary="visual"] img')).not.toBeNull();
    expect(textOf(container)).not.toContain('Capturing screens');
    expect(proofBrief).toHaveBeenLastCalledWith('session', 'en', {
      readOnly: true,
      includeDetails: true,
      runId: 'run_2',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_TURN_MS * 2);
    });
    expect(proofBrief).toHaveBeenCalledTimes(2);
    expect(runResultBundle).toHaveBeenCalledTimes(2);
  },
);

it('restricts historical approval and retry to the recorded run and hides conflicting setup advice', async () => {
  const decideProjectAutoCapture = vi.fn(async () => ({ state: 'approved', revision: 5 }));
  const retryProofAutoCapture = vi.fn();
  services({ decideProjectAutoCapture, retryProofAutoCapture });
  const draw = (
    autoCapture: ProofBriefView['autoCapture'],
    state: 'ready' | 'loading' = 'ready',
  ) => {
    const brief = withScreens({ autoCapture });
    const value = {
      ...brief,
      details: {
        ...brief.details,
        presentation: {
          ...brief.details.presentation,
          excerpts: [{ ...valueChange, path: 'Checkout.tsx' }],
          run: { runId: auto.runId, status: 'succeeded' as const, matches: true },
        },
      },
    };
    return (
      <HistoricalBrief
        history={{ read: { state, value }, retry: vi.fn() }}
        fileLink={() => <a href="/file">Code</a>}
        previewProjectId="project"
      />
    );
  };
  const offered = { ...auto, state: 'ask', status: 'idle', offer: captureOffer } as const;
  const { container, rerender } = await render(draw(offered));
  const approve = () => captureButton(container, 'Allow and compare · auto next time');
  const fallback = 'A capture compares the entire conversation';
  expect(textOf(container)).not.toContain(fallback);
  await click(approve());
  expect(decideProjectAutoCapture).toHaveBeenCalledExactlyOnceWith(
    'project',
    expect.objectContaining({ action: 'approve', sessionId: 'session', runId: 'run_2' }),
  );
  await rerender(draw(offered, 'loading'));
  expect(approve()).toBeUndefined();
  for (const runId of ['run_3', undefined]) {
    await rerender(draw({ ...offered, offer: { ...captureOffer, runId } }));
    expect(approve()).toBeUndefined();
    expect(textOf(container)).toContain(fallback);
  }
  await rerender(draw({ ...auto, status: 'capturing' }));
  expect(textOf(container)).toContain('Capturing screens');
  expect(textOf(container)).not.toContain(fallback);
  const failure = { ...auto, status: 'failed', failureStage: 'browser', canRetry: true } as const;
  await rerender(draw({ ...failure, runId: 'run_3' }));
  expect(captureButton(container, 'Retry capture')).toBeUndefined();
  await rerender(draw(failure));
  expect(textOf(container)).not.toContain(fallback);
  await click(captureButton(container, 'Retry capture'));
  expect(retryProofAutoCapture).toHaveBeenCalledExactlyOnceWith(
    'session',
    expect.objectContaining({ runId: 'run_2' }),
  );
});

it('keeps distinct proposals in one historical run when only their ready signals differ', async () => {
  services();
  const pairs = ['Matching orders', 'No orders'].map((text, index) =>
    pair({
      scenarioId: `screen_orders_${index}`,
      capturedRunNumber: 2,
      screen: { ...orderScreen, ready: { text } },
      head: { ...pair().head, captureId: `orders_${index}` },
    }),
  );
  const brief = withScreens({
    visualCompare: visualBlock({ pairs, provenance: observed() }),
  });
  const { container } = await render(
    <HistoricalBrief
      history={{ read: { state: 'ready', value: brief }, retry: vi.fn() }}
      fileLink={() => <a href="/file">Code</a>}
    />,
  );
  const selector = container.querySelector('[role="combobox"][aria-label="Scenario"]');
  expect(selector).not.toBeNull();
  await click(selector);
  const options = [...document.querySelectorAll('[role="option"]')];
  expect(options.map(textOf)).toEqual([
    expect.stringContaining('Matching orders'),
    expect.stringContaining('No orders'),
  ]);
  await click(options[1]);
  expect(container.querySelector('img[src="/captures/orders_1.png"]')).not.toBeNull();
  expect(textOf(container)).toContain('Captured in Run #2');
});

it('shows historical code before an unchanged capture without offering to run its recipe', async () => {
  services();
  const brief = withScreens({
    autoCapture: { ...auto, status: 'completed', route: '/checkout' },
    visualCompare: visualBlock({ pairs: [pair({ pixelDiffRatio: 0 })], provenance: observed() }),
  });
  const { container } = await render(
    <HistoricalBrief
      history={{ read: { state: 'ready', value: brief }, retry: vi.fn() }}
      fileLink={() => <a href="/file">Code</a>}
    />,
  );
  expect(container.querySelector('[data-primary="text"]')).not.toBeNull();
  expect(textOf(container)).toContain('No difference was visible on /checkout.');
  expect(container.querySelector('[data-testid="brief-visual"]')?.closest('details')?.open).toBe(
    false,
  );
  expect(captureButton(container, 'Specify route')).toBeUndefined();
});

it.each([
  [
    'en',
    'suggested start command',
    'server template',
    'No changed files were identified as screen files',
  ],
  ['ko', '제안한 시작 명령', '서버 템플릿', '화면 파일로 확인된 변경이 없습니다'],
] as const)(
  'explains skipped launches and limits the screen file claim in %s',
  async (locale, launch, template, files) => {
    const view = (skipCode: 'unsupported_launch' | 'template_source' | 'no_visual_changes') => (
      <ProofBrief
        brief={withScreens({ autoCapture: { ...auto, status: 'skipped', skipCode } })}
        imageUrl={imageUrl}
      />
    );
    const { container, rerender } = await render(view('unsupported_launch'), undefined, locale);
    expect(textOf(container)).toContain(launch);
    await rerender(view('template_source'));
    expect(textOf(container)).toContain(template);
    await rerender(view('no_visual_changes'));
    expect(textOf(container)).toContain(files);
  },
);

it('shows npm runtime guidance when compare-this-time-only fails with missing_npm', async () => {
  const npmOffer = {
    ...captureOffer,
    recipe: {
      ...captureOffer.recipe,
      preparation: 'npm_ci' as const,
      installCommand: 'npm ci --ignore-scripts',
    },
  };
  const captureProofBriefOnce = vi.fn().mockRejectedValue(
    new ApiError(
      403,
      'CAPABILITY_DENIED',
      'Couldn’t verify the host npm executable (missing_npm).',
      {
        reason: 'runtime_unavailable',
      },
    ),
  );
  const brief = withScreens({
    autoCapture: { state: 'ask', revision: 0, status: 'idle', offer: npmOffer },
  });
  services({
    proofBrief: async () => brief,
    proofCaptureOptions: vi.fn().mockResolvedValue({
      baseTree: BASE,
      headTree: HEAD,
      copyGeneration: 1,
      fingerprint: 'b'.repeat(64),
      canSave: true,
      candidates: [
        {
          id: npmOffer.candidateId,
          source: 'package',
          command: npmOffer.recipe.command,
          cwd: npmOffer.recipe.cwd,
          preparation: 'npm_ci',
          route: npmOffer.route,
          readiness: { kind: 'selector', value: 'body', timeoutMs: 15000 },
          viewports: [
            { label: 'Desktop', width: 1440, height: 900 },
            { label: 'Mobile', width: 390, height: 844 },
          ],
          themes: ['light'],
        },
      ],
    }),
    decideProjectAutoCapture: vi.fn().mockResolvedValue({
      projectId: 'project_1',
      state: 'declined',
      revision: 1,
    }),
    captureProofBriefOnce,
  });
  const { container } = await render(<ProofBriefPanel session={session} />);
  await click(captureButton(container, 'Compare this time only'));
  expect(captureProofBriefOnce).toHaveBeenCalledTimes(1);
  expect(textOf(container)).toContain('npm executable on this computer');
  expect(textOf(container)).not.toContain('Could not start capture');
});

describe('a brief the agent composed', () => {
  const { route, actions, ready, focus } = orderScreen;
  const screen = { route, actions, ready, focus };
  const ran = { runId: 'run_1', status: 'succeeded', matches: true } as const;
  const base = { sources: [], excerpts: [], provisional: false, run: ran };
  type Screen = Extract<BriefPart, { kind: 'screen' }>;
  const draw = (slot: Partial<Screen>, brief: Partial<ProofBriefView>) => (
    <ProofBrief
      brief={withScreens(brief)}
      presentation={{
        ...base,
        composition: {
          title: 'Orders can be filtered by status',
          sections: [
            {
              columns: 2,
              cells: [
                {
                  column: [1, 1],
                  row: [0, 0],
                  part: {
                    id: 'rule',
                    kind: 'values',
                    rows: [
                      {
                        label: 'Largest page',
                        before: '14',
                        after: '30',
                        source: { path: 'src/page.ts', line: 4, side: 'head', text: 'max = 30' },
                      },
                      { label: 'Retries', before: '3', after: '7' },
                    ],
                  },
                },
                {
                  column: [0, 0],
                  row: [0, 0],
                  part: { id: 'panel', kind: 'screen', view: 'after', screen, pairs: [], ...slot },
                },
              ],
            },
          ],
        },
        uncovered: { paths: ['src/other.ts'], count: 3 },
      }}
      imageUrl={imageUrl}
    />
  );
  const placed = (container: HTMLElement) =>
    container.querySelector('[data-composition-item="panel"]');

  it('shows the ordinary comparison alongside a plan without confirmed evidence', async () => {
    const explain = (part: BriefPart, brief: Partial<ProofBriefView> = {}) => (
      <ProofBrief
        brief={withScreens(brief)}
        presentation={{
          ...base,
          excerpts: [valueChange],
          composition: {
            title: 'Wait longer',
            sections: [{ columns: 1, cells: [{ column: [0, 0], row: [0, 0], part }] }],
          },
        }}
        imageUrl={imageUrl}
      />
    );
    const words = { id: 'note', kind: 'text', text: 'Allow time for large orders.' } as const;
    const { container, rerender } = await render(explain(words));
    const comparison = () => container.querySelector('[data-testid="brief-comparison"]');
    expect(textOf(comparison())).toContain(words.text);
    expect.soft(textOf(comparison())).toContain('const timeout = 1500;');
    const missed = {
      id: 'panel',
      kind: 'screen',
      screen,
      view: 'change',
      pairs: [],
      gap: { state: 'missed', reason: 'missing' },
    } satisfies Screen;
    await rerender(explain({ ...missed, fallback: words }));
    expect(textOf(placed(container))).toContain('could not find the requested element');
    expect.soft(textOf(comparison())).toContain('const timeout = 1500;');
    await rerender(
      explain({
        ...missed,
        fallback: {
          id: 'change',
          kind: 'code',
          path: valueChange.path,
          excerpt: valueChange,
        },
      }),
    );
    expect(textOf(comparison()).split('const timeout = 1500;')).toHaveLength(2);
    await rerender(
      explain(words, { visualCompare: visualBlock({ pairs: [pair()], provenance: observed() }) }),
    );
    expect(comparison()?.querySelector('[data-testid="brief-visual"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="brief-visual"]')).toHaveLength(1);
  });

  it('fills a waiting place with its own capture and never with another screen', async () => {
    const running = { ...auto, runId: 'run_1', status: 'capturing' } as const;
    const other = pair({ route: '/home' });
    const captures = { visualCompare: visualBlock({ pairs: [other], provenance: observed() }) };
    const { container, rerender } = await render(
      draw({ gap: { state: 'pending' } }, { autoCapture: running, ...captures }),
    );
    expect(textOf(placed(container))).toContain('Capturing screens');
    expect(placed(container)?.querySelector('img')).toBeNull();
    // The full comparison stays available, folded away from the explanation.
    expect(container.querySelector('[data-testid="brief-visual"]')?.closest('details')?.open).toBe(
      false,
    );
    const missed: ProofBriefAutoCapture = {
      ...running,
      status: 'completed',
      missedScreens: [{ ...screen, files: [] }],
    };
    await rerender(
      draw({ gap: { state: 'missed', reason: 'missing' } }, { autoCapture: missed, ...captures }),
    );
    expect(textOf(placed(container))).toContain('could not find the requested element');
    expect(placed(container)?.querySelector('img')).toBeNull();
    expect(textOf(container).split('could not find the requested element')).toHaveLength(2);

    const own = pair({ screen: orderScreen, head: { ...pair().head, captureId: 'capture_own' } });
    await rerender(
      draw({ pairs: [own] }, { autoCapture: { ...running, status: 'completed' }, ...captures }),
    );
    const images = [...(placed(container)?.querySelectorAll('img') ?? [])];
    expect(images.map((image) => image.getAttribute('src'))).toEqual([imageUrl('capture_own')]);
    await click(placed(container)?.querySelector('button'));
    expect(document.querySelector('[role="dialog"] [role="tab"]')).not.toBeNull();
  });

  it('shows the fallback for a missed screen and separates confirmed values from claims', async () => {
    const { container } = await render(
      draw(
        {
          gap: {
            state: 'missed',
            reason: 'missing',
            reached: { captureId: 'capture_stopped', width: 390, height: 844 },
          },
          fallback: { id: 'words', kind: 'text', text: 'Pending orders come first.' },
        },
        {},
      ),
    );
    expect(textOf(placed(container))).toContain('Pending orders come first.');
    expect(textOf(placed(container))).toContain('could not find the requested element');
    expect(textOf(placed(container))).toContain('/orders');
    expect(textOf(placed(container))).toContain('Filters');
    expect(
      placed(container)?.querySelector('img[alt="Last state reached"]')?.getAttribute('src'),
    ).toBe(imageUrl('capture_stopped'));
    // Reading order follows the grid, not the order in the report.
    expect(
      [...container.querySelectorAll('[data-composition-item]')].map((item) =>
        item.getAttribute('data-composition-item'),
      ),
    ).toEqual(['panel', 'rule']);
    const rows = [...container.querySelectorAll('[data-verified]')].map(textOf);
    expect(rows[0]).toContain('src/page.ts:4');
    expect(rows[0]).not.toContain('Not confirmed');
    expect(rows[1]).toContain('Not confirmed in the code changes');
    const rest = container.querySelector('[data-testid="brief-uncovered"]');
    expect(textOf(rest)).toContain('3 changed files not covered above');
    expect(textOf(rest)).toContain('src/other.ts');
  });

  it('opens a chapter source and its file in the recorded run even if the session has a different baseline', async () => {
    const anchor = { path: 'src/parser.ts', side: 'base', line: 12 } as const;
    const { container } = await render(
      <ProofBrief
        brief={withScreens({})}
        presentation={{
          ...base,
          combined: true,
          sources: [{ ...anchor, text: 'parseOriginal()' }],
          chapters: [
            {
              runId: 'run_2',
              number: 2,
              title: 'Queue parsing',
              files: { total: 1, later: 0, gone: 0 },
              part: {
                id: 'parser',
                kind: 'diagram',
                block: {
                  ...diagram,
                  view: 'flow',
                  fileBindings: [{ nodeId: 'parser', ...anchor }],
                },
              },
              sources: [{ ...anchor, text: 'parseIntermediate()' }],
            },
          ],
        }}
        fileLink={() => <a href="/session-file">Code</a>}
        imageUrl={imageUrl}
      />,
    );
    const trigger = () =>
      [...container.querySelectorAll('[data-brief-chapter] button')].find((button) =>
        textOf(button).includes('src/parser.ts:12'),
      );
    await vi.waitFor(
      async () => {
        await act(async () => {});
        expect(trigger()).toBeDefined();
      },
      { timeout: 10000 },
    );
    await click(trigger());
    const dialog = document.querySelector('[role="dialog"]');
    expect(textOf(dialog)).toContain('parseIntermediate()');
    expect(textOf(dialog)).not.toContain('parseOriginal()');
    const link = new URL(
      dialog?.querySelector('a')?.getAttribute('href') ?? '',
      'http://corral.test',
    );
    expect(Object.fromEntries(link.searchParams)).toMatchObject({
      scope: 'run',
      runId: 'run_2',
      file: 'src/parser.ts',
    });
  });

  it('tells a combined comparison run by run and says which files changed since', async () => {
    const { container } = await render(
      <ProofBrief
        brief={withScreens({})}
        presentation={{
          ...base,
          combined: true,
          recentEdits: [3, 2, 1].map((number) => ({ runId: `run_${number}`, number })),
          chapters: [
            {
              runId: 'run_3',
              number: 3,
              title: 'Refunds show their reason',
              files: { total: 1, later: 0, gone: 0 },
              part: { id: 'why', kind: 'text', text: 'The reason sits under the total.' },
            },
            {
              runId: 'run_1',
              number: 1,
              title: 'Orders have a filter',
              files: { total: 4, later: 2, gone: 1 },
            },
          ],
        }}
        imageUrl={imageUrl}
      />,
    );
    const [recent, early] = [...container.querySelectorAll('[data-brief-chapter]')].map(textOf);
    expect(recent).toContain('The reason sits under the total.');
    expect(recent).not.toContain('edited again');
    expect(recent).not.toContain('Description from Run');
    expect(textOf(container.querySelector('[data-brief-chapter="run_1"] h3'))).toContain(
      'Description from Run #1',
    );
    expect(early).toContain('2 of 4 files edited again later.');
    expect(early).toContain('1 of 4 files back to the original.');
    // Runs without a composed brief stay reachable, each run once.
    expect(
      [...container.querySelectorAll('[data-brief-run]')].map((link) =>
        link.getAttribute('data-brief-run'),
      ),
    ).toEqual(['run_2', 'run_3', 'run_1']);
  });
});
