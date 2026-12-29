import { type ChecksRollup, type RunResultBundle, VerificationReason } from '@corral/contracts';
import { fireEvent, render } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { AttemptsTable } from '../src/components/AttemptsTable.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

function folded(
  checks: (ChecksRollup | null)[],
  changes: RunResultBundle['changes'] = { kind: 'snapshot', from: 'a', to: 'b', files: [] },
) {
  const attempts = checks.map((check, index) => ({
    id: String(index),
    runId: String(index),
    name: 'Attempt',
    status: 'succeeded',
    model: 'A',
    modelKey: 'a',
    error: null,
    usage: null,
    cost: null,
    elapsedMs: null,
    bundle: check
      ? ({
          changes,
          checks: [],
          checkQueue: [],
          verdict: { checks: check },
        } as unknown as RunResultBundle)
      : null,
  }));
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <AttemptsTable attempts={attempts} label="Attempts" />
    </IntlProvider>,
  );
  return container.querySelector('[data-attempt-fold] [data-label="Checks"]')?.textContent;
}

it('does not turn three unconfigured attempts into zero passes out of three', () => {
  expect(folded(Array.from({ length: 3 }, () => ({ kind: 'unconfigured' })))).toBe(
    'Checks not configured',
  );
});

it('counts evaluated candidates once and identifies unconfigured siblings separately', () => {
  const evaluated = {
    kind: 'evaluated',
    passed: 2,
    evaluatedTotal: 2,
    unconfiguredSiblings: 0,
  } as const;
  expect(folded([evaluated, { ...evaluated, passed: 0 }, { kind: 'unconfigured' }])).toBe(
    '1/2 passed · 1 unconfigured',
  );
});

it('keeps missing bundles and missing final snapshots out of the unconfigured count', () => {
  expect(folded([null, null, null])).toBe('No record');
  expect(
    folded(
      Array.from({ length: 3 }, () => ({ kind: 'unconfigured' })),
      {
        kind: 'unavailable',
        reason: 'snapshot_missing',
      },
    ),
  ).toBe('No record');
});

type Check = RunResultBundle['checks'][number];
type Queued = RunResultBundle['checkQueue'][number];
const check = (name: string, verdict: Check['verdict'], more: Partial<Check> = {}) =>
  ({
    verificationId: name,
    commandId: name,
    name,
    state: 'completed',
    verdict,
    matchesFinalTree: true,
    ...more,
  }) as Check;
const skipped = (name: string, reason: Queued['reason'], missingCommand?: string): Queued => ({
  commandId: name,
  name,
  state: 'skipped',
  reason,
  attempts: 0,
  ...(missingCommand ? { missingCommand } : {}),
});
const claim = (
  claimId: string,
  status: RunResultBundle['claims'][number]['status'],
  cites: RunResultBundle['claims'][number]['cites'],
  kind: RunResultBundle['claims'][number]['kind'] = 'tests',
) => ({
  claimId,
  executionId: 'e',
  toolCallId: 't',
  kind,
  text: claimId,
  status,
  cites,
});
const cite = (
  ref: string,
  outcome: RunResultBundle['claims'][number]['cites'][number]['outcome'],
  evidenceName?: string,
) => ({
  ref,
  outcome,
  evidenceId: evidenceName ? ref : null,
  ...(evidenceName ? { evidenceName } : {}),
  lines: null,
  linesValid: null,
});

function table(
  bundles: Partial<RunResultBundle>[],
  modelKey: string | null = null,
  locale: 'en' | 'ko' = 'en',
) {
  const attempts = bundles.map((bundle, index) => ({
    id: String(index),
    runId: String(index),
    name: `Attempt ${index}`,
    status: 'succeeded',
    model: 'A',
    modelKey,
    error: null,
    usage: null,
    cost: null,
    elapsedMs: null,
    bundle: {
      changes: { kind: 'snapshot', from: 'a', to: 'b', files: [] },
      checks: [],
      checkQueue: [],
      claims: [],
      claimReport: 'missing',
      ...bundle,
    } as unknown as RunResultBundle,
  }));
  const { container } = render(
    <IntlProvider locale={locale} messages={locale === 'en' ? messages : ko} timeZone="UTC">
      <AttemptsTable attempts={attempts} label="Attempts" />
    </IntlProvider>,
  );
  return (column: string) => container.querySelector(`tbody [data-label="${column}"]`);
}

it('keeps a check that never started in the cell beside the pass', () => {
  expect(
    table([{ checks: [check('Lint', 'pass')], checkQueue: [skipped('Unit', 'start_failed')] }])(
      'Checks',
    )?.textContent,
  ).toBe('1/1 passed1 not confirmed · Unit: could not start');
  expect(
    table([{ checkQueue: [skipped('Unit', 'command_not_found', 'pnpm')] }])('Checks')?.textContent,
  ).toBe('1 not confirmed · Unit: pnpm not found');
});

it.each(VerificationReason.options)(
  'names a check without a verdict by its reason, apart from the failures: %s',
  (reason) => {
    const checks = [check('Unit', 'inconclusive', { state: 'error', reason })];
    const cell = table([{ checks }])('Checks');
    expect(cell?.textContent).toBe(`1 not confirmed · Unit: ${messages.CheckQueue.reason[reason]}`);
    expect(cell?.querySelector('.text-destructive')).toBeNull();
    expect(table([{ checks }], null, 'ko')('검사')?.textContent).toBe(
      `미확인 1 · Unit: ${ko.CheckQueue.reason[reason]}`,
    );
  },
);

it('counts several unconfirmed checks and opens their names and reasons', () => {
  const cell = table([
    {
      checks: [check('Lint', 'pass'), check('Unit', 'not_evaluated', { state: 'cancelled' })],
      checkQueue: [skipped('Types', 'command_not_found')],
    },
  ])('Checks');
  expect(cell?.textContent).toBe('1/1 passed2 not confirmed');
  const opener = cell?.querySelector('button');
  expect(opener?.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(opener as HTMLElement);
  expect(opener?.getAttribute('aria-expanded')).toBe('true');
  expect([...(cell?.querySelectorAll('li') ?? [])].map((item) => item.textContent).sort()).toEqual([
    'Types: command not found',
    'Unit: cancelled',
  ]);
});

it('sets a failure from before the work apart from the failures', () => {
  const text = table([
    { checks: [check('Unit', 'pass'), check('Lint', 'fail', { advisory: 'already_failing' })] },
  ])('Checks')?.textContent;
  expect(text).toBe('1/1 passedAlready failing before the work: Lint');
});

it('says on a folded group how many attempts hold unconfirmed checks', () => {
  const passed = { checks: [check('Lint', 'pass')] };
  const cell = table(
    [passed, passed, { ...passed, checkQueue: [skipped('Unit', 'start_failed')] }],
    'a',
  );
  expect(cell('Checks')?.textContent).toBe('3/3 passed1 attempt has unconfirmed checks');
});

it('shows how far a backed claim’s citations were confirmed, and opens each one', () => {
  const cell = table([
    {
      claimReport: 'present',
      claims: [
        claim('Tests pass', 'backed', [
          cite('verify_aa11', 'pass_end', 'Unit'),
          cite('verify_bb22', 'not_found'),
          { ...cite('verify_cc33', 'pass_end', 'Lint'), linesValid: false },
        ]),
      ],
    },
  ])('Claims');
  expect(cell?.textContent).toBe('Backed 11/3 citations confirmed');
  fireEvent.click(cell?.querySelector('button') as HTMLElement);
  const detail = cell?.querySelector('li')?.textContent;
  expect(detail).toBe(
    'Tests passBackedUnit: ConfirmedCited reference: Not foundLint: Cited lines not found',
  );
});

it('keeps an uncited claim discoverable and labels its disclosure', () => {
  const cell = table([{ claimReport: 'present', claims: [claim('Tests pass', 'unbacked', [])] }])(
    'Claims',
  );
  const button = cell?.querySelector('button');
  expect(button?.textContent).toBe('View claims · No citations');
  fireEvent.click(button as HTMLElement);
  expect(cell?.querySelector('li')?.textContent).toBe('Tests passNothing backs it');
});

it('counts each claim’s own citations and a repeated one once', () => {
  const cell = table([
    {
      claimReport: 'present',
      claims: [
        claim('Tests pass', 'backed', [
          cite('verify_aa11', 'pass_end', 'Unit'),
          cite('verify_aa11', 'pass_end', 'Unit'),
          cite('verify_bb22', 'not_found'),
        ]),
        claim('Build works', 'contradicted', [cite('command_cc33', 'fail_end', 'pnpm')]),
      ],
    },
  ])('Claims');
  expect(cell?.querySelector('button')?.textContent).toBe('1/3 citations confirmed');
  fireEvent.click(cell?.querySelector('button') as HTMLElement);
  expect([...(cell?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
    'Tests passBacked · 1/2 citations confirmedUnit: ConfirmedCited reference: Not found',
    'Build worksEvidence contradicts it · 0/1 citation confirmedpnpm: Contradicts the claim',
  ]);
});

it('never shows the raw record or machine path of a citation that was not found', () => {
  const cell = table([
    {
      claimReport: 'present',
      claims: [
        claim('Tests pass', 'unbacked', [
          cite('call_0f3e', 'not_found'),
          cite('/home/someone/app/run.log', 'not_found'),
        ]),
        claim(
          'Files changed',
          'unbacked',
          [
            cite('src/app.ts', 'not_found'),
            cite('/home/someone/app/src/app.ts', 'not_found'),
            cite('C:\\Users\\someone\\app.ts', 'not_found'),
          ],
          'files',
        ),
      ],
    },
  ])('Claims');
  fireEvent.click(cell?.querySelector('button') as HTMLElement);
  expect(cell?.textContent).not.toMatch(/call_|someone/);
  expect([...(cell?.querySelectorAll('li') ?? [])].at(-1)?.textContent).toContain(
    'src/app.ts: Not foundFile: Not foundFile: Not found',
  );
});
