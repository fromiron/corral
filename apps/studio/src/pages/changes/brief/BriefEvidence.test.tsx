// @vitest-environment jsdom
import type { ProofBriefView } from '@corral/contracts';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { BriefTarget } from '../../../workbench/briefAnchor.ts';
import { checkStanding } from '../../../workbench/briefStanding.ts';
import { resultBundle } from '../../../workbench/runResult.fixture.ts';
import { EvidenceRow } from '../EvidenceRow.tsx';
import { BriefEvidence } from './BriefEvidence.tsx';
import {
  BASE,
  briefView,
  checksBlock,
  click,
  criteriaBlock,
  HEAD,
  OLDER,
  observed,
  render,
  stale,
  textOf,
  unavailable,
  visualBlock,
} from './brief.fixture.tsx';
import type { ProofBriefReading } from './useProofBrief.tsx';

vi.mock('@tanstack/react-router', async () => (await import('./brief.fixture.tsx')).routerMock());
const runResultBundle = vi.hoisted(() => vi.fn());
vi.mock('../../../services.tsx', () => ({
  useServices: () => ({ workspaces: { runResultBundle } }),
}));

type Check = ProofBriefView['checksCompare']['rows'][number];
const check = (name: string, verdict: Check['head']['verdict'], old = false): Check => ({
  commandId: `command_${name}`,
  name,
  base: { verdict: 'not_run', provenance: observed(BASE) },
  head: { verdict, provenance: old ? stale(OLDER, HEAD) : observed(HEAD) },
  change: 'only_on_head',
});
const readingFor = (
  brief: ProofBriefView | null,
  reading: Partial<ProofBriefReading> = {},
): ProofBriefReading =>
  ({
    read: { state: brief ? 'ready' : 'loading' },
    again: vi.fn(),
    brief,
    current: brief,
    imageUrl: () => '',
    setupAction: null,
    ...reading,
  }) as unknown as ProofBriefReading;
const mount = (
  brief: ProofBriefView | null,
  reading: Partial<ProofBriefReading> = {},
  target?: BriefTarget,
) =>
  render(
    <BriefEvidence sessionId="session" shown reading={readingFor(brief, reading)}>
      <p data-evidence="writes">writes</p>
    </BriefEvidence>,
    target,
  );
const row = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLElement>(`[data-evidence="${name}"]`);
const head = (container: HTMLElement, name: string) =>
  row(container, name)?.querySelector<HTMLButtonElement>('button[aria-expanded]');

it.each([
  [
    'one that failed, before the ones that passed',
    ['unit', 'lint'],
    ['pass', 'fail'],
    'lint failed',
  ],
  ['how many failed', ['unit', 'lint'], ['fail', 'fail'], '2 failed'],
  [
    'one that could not be judged',
    ['unit', 'lint'],
    ['pass', 'inconclusive'],
    '1 without a verdict',
  ],
  ['the only one, by name', ['unit'], ['pass'], 'unit passed'],
  ['how many passed', ['unit', 'lint'], ['pass', 'pass'], '2 passed'],
  ['how many of the registered ones ran', ['unit', 'lint'], ['pass', 'not_run'], '1 of 2 passed'],
  ['that none ran', ['unit'], ['not_run'], 'Not run'],
  ['that none are configured', [], [], 'Not configured'],
] as const)('says on the closed checks row %s', async (_what, names, verdicts, said) => {
  const rows = names.map((name, index) => check(name, verdicts[index] as 'pass'));
  const { container } = await mount(briefView({ checksCompare: checksBlock({ rows }) }));
  expect(head(container, 'checks')?.getAttribute('aria-expanded')).toBe('false');
  expect(textOf(head(container, 'checks'))).toBe(`Checks${said}`);
});

it.each([
  ['newly_failing', 'pass', 'unit failed · newly failing'],
  ['unchanged', 'fail', 'unit failed · failed before the change too'],
  ['only_on_head', 'not_run', 'unit failed'],
  ['comparison_unavailable', 'fail', 'unit failed'],
  ['comparison_unavailable', 'inconclusive', 'unit failed'],
] as const)(
  'says whether a failure is new when the base was checked: %s',
  async (change, base, said) => {
    const rows = [
      { ...check('unit', 'fail'), base: { verdict: base, provenance: observed(BASE) }, change },
    ];
    const { container } = await mount(briefView({ checksCompare: checksBlock({ rows }) }));
    expect(textOf(head(container, 'checks'))).toBe(`Checks${said}`);
  },
);

it.each([
  [['pass'], 'unit passed · Comparison unavailable'],
  [['pass', 'pass'], '2 passed · Comparison unavailable'],
  [['pass', 'not_run'], '1 of 2 passed · Comparison unavailable'],
] as const)(
  'never reads as a plain pass while a check cannot be compared: %j',
  async (heads, said) => {
    const rows = heads.map((verdict, index): Check => {
      const row = check(['unit', 'lint'][index] as string, verdict);
      return index ? row : { ...row, change: 'comparison_unavailable' };
    });
    const brief = briefView({ checksCompare: checksBlock({ rows }) });
    expect(checkStanding(brief).state).not.toBe('pass');
    const { container } = await mount(brief);
    expect(textOf(head(container, 'checks'))).toBe(`Checks${said}`);
  },
);

it('keeps the comparison standing in view beside a long check name', async () => {
  const name = 'ProductionIntegrationDependencyCompatibilityVerificationAndReconciliationCheck';
  const rows: Check[] = [{ ...check(name, 'pass'), change: 'comparison_unavailable' }];
  const { container } = await mount(briefView({ checksCompare: checksBlock({ rows }) }));
  const result = [...(head(container, 'checks')?.querySelectorAll('span') ?? [])].find((part) =>
    part.textContent?.includes(name),
  );
  expect(result?.textContent).toBe(`${name} passed · Comparison unavailable`);
  expect(result?.classList).toContain('wrap-anywhere');
  expect(result?.classList).not.toContain('truncate');
});

it('never counts a check of an earlier version as this one passing', async () => {
  const rows = [check('unit', 'pass', true)];
  const { container } = await mount(briefView({ checksCompare: checksBlock({ rows }) }));
  expect(textOf(head(container, 'checks'))).not.toContain('passed');
  expect(textOf(head(container, 'checks'))).toBe('ChecksEarlier version only');
});

it.each([
  [stale(OLDER, HEAD), 'Earlier version only'],
  [unavailable('not_run'), 'Not run'],
] as const)(
  'distinguishes earlier checks from checks never run when Head has no report (%s)',
  async (provenance, label) => {
    const missing = { verdict: 'not_run' as const, provenance: unavailable('not_run') };
    const rows: Check[] = [
      { commandId: 'unit', name: 'Unit', base: missing, head: missing, change: 'not_run' },
    ];
    const { container } = await mount(
      briefView({
        overallProvenance: { ...stale(), sourceKind: 'capture' },
        checksCompare: checksBlock({ rows, provenance }),
      }),
    );
    expect(textOf(head(container, 'checks'))).toBe('Checks' + label);
  },
);

it('unfolds a row in place, and the checks lead to their records', async () => {
  const onOpenChecks = vi.fn();
  const rows = [check('unit', 'fail')];
  const { container } = await render(
    <BriefEvidence
      sessionId="session"
      shown
      onOpenChecks={onOpenChecks}
      reading={
        {
          read: { state: 'ready' },
          brief: briefView({ checksCompare: checksBlock({ rows }) }),
        } as unknown as ProofBriefReading
      }
    />,
  );
  await click(head(container, 'checks'));
  expect(head(container, 'checks')?.getAttribute('aria-expanded')).toBe('true');
  await click(
    [...container.querySelectorAll('button')].find((b) => textOf(b) === 'Open check records'),
  );
  expect(onOpenChecks).toHaveBeenCalledTimes(1);
});

it.each([
  [true, 'No new structural findings'],
  [false, 'Structural scan incomplete'],
] as const)(
  'separates the structural scan from the absence of registered checks (%s)',
  async (complete, label) => {
    const scan = {
      verdict: 'pass' as const,
      files: 1,
      errors: 0,
      unsupported: 0,
      findings: [],
      rules: [],
    };
    const { container } = await mount(
      briefView({
        criteriaMatrix: criteriaBlock({ provenance: unavailable('not_run') }),
        checksCompare: checksBlock({
          provenance: { ...observed(), sourceKind: 'structural_scan' },
          structural: {
            baseTree: BASE,
            headTree: HEAD,
            sourceId: 'scan',
            recordedAt: observed().recordedAt,
            base: scan,
            head: complete ? scan : { ...scan, verdict: 'inconclusive', errors: 1 },
            changes: complete ? { added: [], existing: [], resolved: [] } : null,
          },
        }),
      }),
    );
    expect(textOf(head(container, 'checks'))).toBe('ChecksNot configured · ' + label);
    expect(textOf(row(container, 'absent'))).not.toContain('Checks');
    expect(textOf(row(container, 'absent'))).toContain('Not configured · Criteria');
  },
);

it('keeps a proposal open and focused when the brief finishes loading', async () => {
  const panel = (brief: ProofBriefView | null) => (
    <BriefEvidence sessionId="session" shown reading={readingFor(brief)}>
      <EvidenceRow
        name="proposals"
        icon={null}
        title="Language server proposals"
        result="1 to review"
      >
        <button type="button">Review Rename to renamed</button>
      </EvidenceRow>
    </BriefEvidence>
  );
  const { container, rerender } = await render(panel(null));
  await click(head(container, 'proposals'));
  const review = row(container, 'proposals')?.querySelector<HTMLButtonElement>(
    'button:not([aria-expanded])',
  );
  review?.focus();
  await rerender(panel(briefView()));
  expect(row(container, 'presentation')).not.toBeNull();
  expect(head(container, 'proposals')?.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(review);
});

it('gathers what has nothing to show in one last line instead of empty rows', async () => {
  const { container } = await mount(
    briefView({
      criteriaMatrix: criteriaBlock({ provenance: unavailable('not_run') }),
      visualCompare: visualBlock({ provenance: unavailable('scenario_not_configured') }),
    }),
  );
  expect(row(container, 'criteria')).toBeNull();
  expect(row(container, 'visual')).toBeNull();
  const names = [...container.querySelectorAll<HTMLElement>('[data-evidence]')].map(
    (item) => item.dataset.evidence,
  );
  expect(names.slice(-2)).toEqual(['writes', 'absent']);
});

it('leaves out the criterion Corral filled in until something is recorded against it', async () => {
  const filled = {
    index: 1,
    text: 'Do what the request asks.',
    isDefault: true as const,
    linkedChecks: [],
    reviewFindings: [],
    counterFindings: [],
  };
  const { container } = await mount(
    briefView({ criteriaMatrix: criteriaBlock({ rows: [filled] }) }),
  );
  expect(row(container, 'criteria')).toBeNull();
  expect(container.textContent).not.toContain(filled.text);
});

const first = (text: string) => ({
  index: 1,
  text,
  reviewFindings: [],
  counterFindings: [],
  linkedChecks: [],
});
const old = { criterion: 1, runId: 'run_2', versionId: 'earlier', number: 2 };
const latest = { criterion: 1, runId: 'run_3', versionId: 'current', number: 3 };
const recent = () =>
  briefView({
    criteriaRef: { runId: latest.runId, versionId: latest.versionId },
    criteriaMatrix: criteriaBlock({ rows: [first('Current wording')], latestVerdict: 'revise' }),
  });
const earlier = () =>
  resultBundle({
    criteria: {
      versionId: old.versionId,
      candidateVersionId: null,
      rows: [first('Old wording')],
      latestVerdict: 'pass',
    },
  });

it('reads an older criterion and verdict by run and version even when the same index has been reassigned', async () => {
  runResultBundle.mockResolvedValueOnce(earlier());
  const { container, anchorBrief } = await mount(recent(), {}, old);
  expect(textOf(head(container, 'criteria'))).toContain('Criteria from Run #2');
  expect(textOf(container.querySelector('[aria-current="true"]'))).toContain('Old wording');
  expect(textOf(row(container, 'criteria'))).toContain('Latest review: Pass');
  expect(textOf(row(container, 'criteria'))).not.toContain('Current wording');
  await anchorBrief('session', latest);
  expect(textOf(container.querySelector('[aria-current="true"]'))).toContain('Current wording');
  expect(textOf(head(container, 'criteria'))).not.toContain('Criteria from Run #');
  expect(textOf(row(container, 'criteria'))).toContain('Latest review: Revise');
});

it('labels older criteria even if the conversation has not supplied a run number', async () => {
  runResultBundle.mockResolvedValueOnce(earlier());
  const { container } = await mount(recent(), {}, { ...old, number: undefined });
  expect(textOf(head(container, 'criteria'))).toContain('Criteria from the selected run');
  expect(textOf(container.querySelector('[aria-current="true"]'))).toContain('Old wording');
});

it.each(['wrong run', 'wrong version', 'unreadable'] as const)(
  'keeps the current brief and highlights nothing for a historical criterion with %s',
  async (cause) => {
    const record = earlier();
    if (cause === 'wrong run') record.runId = 'run_other';
    if (cause === 'wrong version') record.criteria.versionId = 'later';
    if (cause === 'unreadable') runResultBundle.mockRejectedValueOnce(new Error('offline'));
    else runResultBundle.mockResolvedValueOnce(record);
    const { container } = await mount(recent(), {}, old);
    expect(container.querySelector('[aria-current="true"]')).toBeNull();
    expect(textOf(container.querySelector('[role="status"]'))).toContain(
      'This run’s criteria can’t be read. Showing the current criteria.',
    );
    expect(textOf(row(container, 'criteria'))).toContain('Current wording');
  },
);

it('does not promise to show current criteria when neither version is available', async () => {
  runResultBundle.mockRejectedValueOnce(new Error('offline'));
  const { container } = await mount(
    briefView({
      criteriaMatrix: criteriaBlock({ provenance: unavailable('not_run') }),
    }),
    {},
    old,
  );
  expect(row(container, 'criteria')).toBeNull();
  expect(textOf(row(container, 'criteria-unavailable'))).toBe('This run’s criteria can’t be read.');
});

it('explains a missing answer criterion even when there is no current brief', async () => {
  const { container } = await render(
    <BriefEvidence
      sessionId="session"
      shown
      criteriaUnavailable
      reading={
        {
          read: { state: 'failed', error: { code: 'TARGET_NOT_FOUND' } },
          brief: null,
          current: null,
        } as unknown as ProofBriefReading
      }
    />,
  );
  expect(textOf(row(container, 'criteria-unavailable'))).toBe('This run’s criteria can’t be read.');
});

it('never lets a late criteria read replace a newer selection', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof earlier>>();
  runResultBundle.mockReturnValueOnce(pending.promise);
  const { container, anchorBrief } = await mount(recent(), {}, old);
  expect(container.querySelector('[aria-current="true"]')).toBeNull();
  await anchorBrief('session', latest);
  await act(async () => pending.resolve(earlier()));
  expect(textOf(container.querySelector('[aria-current="true"]'))).toContain('Current wording');
  expect(textOf(container)).not.toContain('Old wording');
});

it('opens the criteria when a link asks for one, again after they were closed', async () => {
  const { container, anchorBrief } = await mount(recent());
  const open = () => head(container, 'criteria')?.getAttribute('aria-expanded');
  expect(open()).toBe('false');
  await anchorBrief('session', latest);
  expect(open()).toBe('true');
  await click(head(container, 'criteria'));
  expect(open()).toBe('false');
  await anchorBrief('session', latest);
  expect(open()).toBe('true');
});

it('says a failed read once with a way to read again, and keeps the other records', async () => {
  const again = vi.fn();
  const { container } = await mount(null, {
    read: { state: 'failed', message: 'offline' } as ProofBriefReading['read'],
    again,
  });
  expect(textOf(container.querySelector('[role="alert"]'))).toContain('offline');
  expect(row(container, 'writes')).not.toBeNull();
  await click(container.querySelector('[role="alert"] button'));
  expect(again).toHaveBeenCalledTimes(1);
});
