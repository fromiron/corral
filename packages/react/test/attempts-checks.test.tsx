import type { ChecksRollup, RunResultBundle } from '@corral/contracts';
import { render } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { AttemptsTable } from '../src/components/AttemptsTable.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };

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
