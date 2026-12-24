// @vitest-environment jsdom
import type { ProofBriefView } from '@corral/contracts';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { anchorBrief } from '../../../workbench/briefAnchor.ts';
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
vi.mock('../../../services.tsx', () => ({ useServices: () => ({}) }));

type Check = ProofBriefView['checksCompare']['rows'][number];
const check = (name: string, verdict: Check['head']['verdict'], old = false): Check => ({
  commandId: `command_${name}`,
  name,
  base: { verdict: 'not_run', provenance: observed(BASE) },
  head: { verdict, provenance: old ? stale(OLDER, HEAD) : observed(HEAD) },
  change: 'only_on_head',
});
const mount = (brief: ProofBriefView | null, reading: Partial<ProofBriefReading> = {}) =>
  render(
    <BriefEvidence
      sessionId="session"
      shown
      reading={
        {
          read: { state: brief ? 'ready' : 'loading' },
          again: vi.fn(),
          brief,
          current: brief,
          imageUrl: () => '',
          setupAction: null,
          ...reading,
        } as unknown as ProofBriefReading
      }
    >
      <p data-evidence="writes">writes</p>
    </BriefEvidence>,
  );
const row = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLElement>(`[data-evidence="${name}"]`);
const head = (container: HTMLElement, name: string) =>
  row(container, name)?.querySelector<HTMLButtonElement>('button[aria-expanded]');

beforeEach(() => anchorBrief('session', undefined));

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
  ['that none ran', [], [], 'Not run'],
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

it('never counts a check of an earlier version as this one passing', async () => {
  const rows = [check('unit', 'pass', true)];
  const { container } = await mount(briefView({ checksCompare: checksBlock({ rows }) }));
  expect(textOf(head(container, 'checks'))).not.toContain('passed');
  expect(textOf(head(container, 'checks'))).toBe('ChecksEarlier version only');
});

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

it('opens the criteria when a link asks for one, again after they were closed', async () => {
  const { container } = await mount(briefView());
  const open = () => head(container, 'criteria')?.getAttribute('aria-expanded');
  expect(open()).toBe('false');
  await act(async () => anchorBrief('session', 0));
  expect(open()).toBe('true');
  await click(head(container, 'criteria'));
  expect(open()).toBe('false');
  await act(async () => anchorBrief('session', 0));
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
