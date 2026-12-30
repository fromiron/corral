// @vitest-environment jsdom
import type { VerificationResultView } from '@corral/client';
import type { ChecksCompareBlock } from '@corral/contracts';
import { expect, it } from 'vitest';
import {
  BASE,
  checksBlock,
  click,
  HEAD,
  OLDER,
  observed,
  render,
  stale,
  textOf,
  unavailable,
} from './brief.fixture.tsx';
import { ChecksCompare } from './ChecksCompare.tsx';

type Row = ChecksCompareBlock['rows'][number];
type Verdict = Row['base']['verdict'];

const side = (verdict: Verdict, sourceId: string | null, tree = HEAD): Row['base'] => ({
  verdict,
  provenance: sourceId === null ? unavailable('not_run') : { ...observed(tree), sourceId },
});

const row = (name: string, base: Verdict, head: Verdict, change: Row['change']): Row => ({
  commandId: `command_${name}`,
  name,
  base: side(base, base === 'not_run' ? null : `base_${name}`, BASE),
  head: side(head, head === 'not_run' ? null : `head_${name}`),
  change,
});

const report = (verificationId: string, durationMs: number, output: string) =>
  [verificationId, { verificationId, durationMs, output } as VerificationResultView] as const;

const table = (container: HTMLElement) => {
  const found = container.querySelector('[data-testid="checks-table"]');
  if (!found) throw new Error('Missing checks table');
  return found;
};
const names = (container: HTMLElement) =>
  [...table(container).querySelectorAll('[data-check-row]')].map((item) =>
    item.getAttribute('data-check-row'),
  );

it('names structural regressions and exact locations even without a command report', async () => {
  const finding = {
    file: 'src/a.ts',
    ruleId: 'no-debugger' as const,
    line: 7,
    column: 4,
    fingerprint: 'a'.repeat(64),
    severity: 'error' as const,
  };
  const base = {
    files: 1,
    errors: 0,
    unsupported: 0,
    findings: [],
    rules: [],
    verdict: 'pass' as const,
  };
  const structural = {
    sourceId: 'scan_1',
    recordedAt: '2026-01-01T00:00:00.000Z',
    baseTree: BASE,
    headTree: HEAD,
    base,
    head: { ...base, findings: [finding], verdict: 'fail' as const },
    changes: { added: [finding], existing: [], resolved: [] },
  };
  const { container } = await render(
    <ChecksCompare baseTree={BASE} headTree={HEAD} block={checksBlock({ rows: [], structural })} />,
  );
  expect(textOf(container.querySelector('[data-testid="brief-checks"] h3'))).toBe(
    'Structural checks',
  );
  expect(textOf(container).match(/Structural checks/g)).toHaveLength(1);
  expect(textOf(container)).toContain('Introduced');
  expect(textOf(container)).toContain('no-debugger');
  expect(textOf(container)).toContain('src/a.ts:7:4');
  expect(container.querySelector('[data-testid="checks-table"]')).toBeNull();
});
it('puts newly failing checks first, then uncompared ones, then fixed ones, then the rest', async () => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      block={checksBlock({
        rows: [
          row('lint', 'pass', 'pass', 'unchanged'),
          row('types', 'fail', 'pass', 'fixed'),
          row('e2e', 'not_run', 'pass', 'only_on_head'),
          row('build', 'inconclusive', 'pass', 'comparison_unavailable'),
          row('unit', 'pass', 'fail', 'newly_failing'),
        ],
      })}
    />,
  );
  expect(names(container)).toEqual([
    'command_unit',
    'command_build',
    'command_types',
    'command_lint',
    'command_e2e',
  ]);
  expect(
    [...table(container).querySelectorAll('[data-change]')].map((item) => textOf(item)),
  ).toEqual(['Newly failing', 'Comparison unavailable', 'Fixed', 'Unchanged', 'Only on head']);
  expect([...table(container).querySelectorAll('th')].map(textOf)).toEqual([
    'Check',
    `Base · ${BASE.slice(0, 7)}`,
    `Head · ${HEAD.slice(0, 7)}`,
    'Change',
  ]);
});

it('says Not run for a side without a result and shows each recorded duration', async () => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      reports={new Map([report('head_e2e', 12_340, 'ok')])}
      block={checksBlock({ rows: [row('e2e', 'not_run', 'pass', 'only_on_head')] })}
    />,
  );
  const [base, head] = [...table(container).querySelectorAll('[data-verdict]')];
  expect(base?.getAttribute('data-verdict')).toBe('not_run');
  expect(textOf(base)).toBe('Not run');
  expect(head?.getAttribute('data-verdict')).toBe('pass');
  expect(textOf(head)).toContain('Passed');
  expect(textOf(head)).toContain('12.3s');
});

it('marks a side recorded on an older tree as stale', async () => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      block={checksBlock({
        rows: [
          {
            ...row('lint', 'pass', 'pass', 'unchanged'),
            head: { verdict: 'pass', provenance: stale(OLDER, HEAD) },
          },
        ],
      })}
    />,
  );
  const head = table(container).querySelectorAll('[data-verdict]')[1];
  expect(head?.querySelector('[data-provenance="stale"]')).not.toBeNull();
  expect(textOf(head)).toContain(
    `Recorded on ${OLDER.slice(0, 7)}; the target is now ${HEAD.slice(0, 7)}`,
  );
});

it("opens a row to show the check's output", async () => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      reports={new Map([report('head_unit', 800, 'FAIL editor.test.ts\n  expected 3')])}
      block={checksBlock({ rows: [row('unit', 'pass', 'fail', 'newly_failing')] })}
    />,
  );
  const toggle = table(container).querySelector<HTMLButtonElement>('button[aria-expanded]');
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  expect(table(container).querySelector('pre')).toBeNull();
  await click(toggle);
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  const output = document.getElementById(toggle?.getAttribute('aria-controls') ?? '');
  const region = output?.querySelector('[data-output-side="head"] section');
  expect(region?.getAttribute('aria-label')).toBe('Head output · unit');
  expect(region?.getAttribute('tabindex')).toBe('0');
  const pre = region?.querySelector('pre');
  expect(pre?.className).toContain('font-mono');
  expect(pre?.textContent).toBe('FAIL editor.test.ts\n  expected 3');
  await click(toggle);
  expect(table(container).querySelector('pre')).toBeNull();
});

it('stacks each check as a definition list for a narrow block', async () => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      block={checksBlock({ rows: [row('lint', 'pass', 'pass', 'unchanged')] })}
    />,
  );
  const list = container.querySelector('[data-testid="checks-list"]');
  expect(list?.className).toContain('@min-[36rem]/block:hidden');
  expect([...(list?.querySelectorAll('dt') ?? [])].map(textOf)).toEqual([
    'Check',
    `Base · ${BASE.slice(0, 7)}`,
    `Head · ${HEAD.slice(0, 7)}`,
    'Change',
  ]);
});

it('replaces the table with the reason and next step when no check has run', async () => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      block={checksBlock({ provenance: unavailable('not_run') })}
    />,
  );
  const note = container.querySelector('[data-testid="unavailable-checks"]');
  expect(textOf(note)).toContain('No check has run on either side. Run a check from Checks.');
  expect(container.querySelector('[data-testid="checks-table"]')).toBeNull();
});

const opened = async (compared: Row, reports: Parameters<typeof ChecksCompare>[0]['reports']) => {
  const { container } = await render(
    <ChecksCompare
      baseTree={BASE}
      headTree={HEAD}
      {...(reports ? { reports } : {})}
      block={checksBlock({ rows: [compared] })}
    />,
  );
  await click(table(container).querySelector('button[aria-expanded]'));
  return {
    row: table(container).querySelector('[data-check-row]'),
    base: table(container).querySelector('[data-output-side="base"]'),
    head: table(container).querySelector('[data-output-side="head"]'),
  };
};

it('keeps a Head failure visible when the check conditions differ, without calling it new or old', async () => {
  const { row: shown } = await opened(
    {
      ...row('unit', 'fail', 'fail', 'comparison_unavailable'),
      comparisonReason: 'configuration_changed',
    },
    new Map(),
  );
  const change = shown?.querySelector('[data-change]');
  expect(textOf(change)).toBe('Comparison unavailableCheck conditions differ');
  expect(change?.className).toContain('text-warning');
  const [, head] = [...(shown?.querySelectorAll('[data-verdict]') ?? [])];
  expect(textOf(head)).toBe('Failed');
  expect(textOf(shown)).not.toMatch(/newly|before/i);
});

it('gives the reason on the side without a verdict and its next step once opened', async () => {
  const compared = row('unit', 'pass', 'inconclusive', 'comparison_unavailable');
  const {
    row: shown,
    base,
    head,
  } = await opened(
    { ...compared, head: { ...compared.head, reason: 'runtime_unavailable' } },
    new Map([report('base_unit', 10, 'base ok'), report('head_unit', 20, '')]),
  );
  const [before, after] = [...(shown?.querySelectorAll('[data-verdict]') ?? [])];
  expect(textOf(before)).not.toContain('tool version');
  expect(after?.querySelector('.text-warning')?.textContent).toBe(
    'required tool version not available',
  );
  expect(textOf(head)).toBe(
    'Head outputCheck that the required tool version is installed, then run the check again.No output was recorded.',
  );
  expect(textOf(base)).toBe('Base outputbase ok');
});

it.each([
  ['base', 'head', 'base ok'],
  ['head', 'base', 'head failed'],
] as const)(
  'says the %s output could be read and the %s one could not, never one in place of the other',
  async (read, unread, output) => {
    const sides = await opened(
      row('unit', 'pass', 'fail', 'newly_failing'),
      new Map([report(`${read}_unit`, 10, output)]),
    );
    expect(sides[read]?.querySelector('pre')?.textContent).toBe(output);
    expect(sides[unread]?.querySelector('pre')).toBeNull();
    expect(textOf(sides[unread])).toBe(
      `${unread === 'head' ? 'Head' : 'Base'} outputThe output for this check record is unavailable.`,
    );
  },
);

it('does not call an output missing while the check records are still being read', async () => {
  const { head } = await opened(row('unit', 'pass', 'fail', 'newly_failing'), undefined);
  expect(textOf(head)).toBe('Head output');
  expect(head?.getAttribute('aria-busy')).toBe('true');
});

it('offers no output for a side that never ran', async () => {
  const sides = await opened(
    row('unit', 'not_run', 'pass', 'only_on_head'),
    new Map([report('head_unit', 10, 'ok')]),
  );
  expect(sides.base).toBeNull();
  expect(textOf(sides.head)).toBe('Head outputok');
});
