import { fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { RunComparison } from '../src/components/RunComparison.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import koMessages from '../src/messages/ko.json' with { type: 'json' };
import type { RunCheckLine } from '../src/run/compare.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

it('keeps two same-model slots in selection order until the user names the slot to replace', () => {
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunComparison
        runs={['first', 'second', 'third'].map((id) => ({
          projection: projectionWith({ runId: id, status: 'succeeded' }),
          name: 'Same title',
          request: 'Same request',
          model: 'Same model',
          output: id,
        }))}
      />
    </IntlProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Same model.*3 repeats/i }));
  const row = (id: string) =>
    within(container.querySelector<HTMLElement>(`[data-attempt="${id}"]`)!);
  const toggle = (id: string) => fireEvent.click(row(id).getByRole('checkbox'));
  const pair = () =>
    [...container.querySelectorAll('[data-part="run"]')].map((el) => el.getAttribute('data-run'));
  toggle('second');
  toggle('first');
  expect(pair()).toEqual(['second', 'first']);
  for (const [id, number, role] of [
    ['second', 2, /^A · /],
    ['first', 1, /^B · /],
  ] as const) {
    for (const item of [
      row(id).getByRole('rowheader'),
      container.querySelector(`[data-part="run"][data-run="${id}"] h4`),
    ]) {
      expect(item).toHaveTextContent(`#${number}`);
      expect(item).toHaveTextContent('Same model');
      expect(item).toHaveTextContent(role);
    }
  }
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '#3' } });
  expect(screen.getByRole('status')).toHaveTextContent(/A · .*#2/);
  expect(screen.getByRole('status')).toHaveTextContent(/B · .*#1/);
  toggle('third');
  expect(pair()).toEqual(['second', 'first']);
  expect(row('third').getByRole('button', { name: 'Replace A' })).toBeVisible();
  fireEvent.click(row('third').getByRole('button', { name: 'Replace B' }));
  expect(pair()).toEqual(['second', 'third']);
});

it.each([
  ['en', messages, 'Applied reasoning by request'],
  ['ko', koMessages, '요청별 추론 적용 기록'],
] as const)('names the applied-reasoning disclosure in %s', (locale, catalog, name) => {
  render(
    <IntlProvider locale={locale} messages={catalog} timeZone="UTC" onError={() => {}}>
      <RunComparison
        runs={[
          {
            projection: projectionWith({ runId: 'run_first', startedAt: '2026-10-30T01:00:00Z' }),
            name: 'First',
            output: 'First result',
          },
          {
            projection: projectionWith({ runId: 'run_second', startedAt: '2026-10-30T02:00:00Z' }),
            name: 'Second',
            output: 'Second result',
          },
        ]}
      />
    </IntlProvider>,
  );
  expect(screen.getByRole('button', { name })).toBeInTheDocument();
});

it('keeps unknown run names generic and exact identifiers inside the existing disclosure', () => {
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunComparison
        runs={[
          {
            projection: projectionWith({
              runId: 'run_unlabelled_first',
              startedAt: '2026-10-30T01:00:00Z',
            }),
            name: null,
            output: 'First result',
          },
          {
            projection: projectionWith({
              runId: 'run_unlabelled_second',
              startedAt: '2026-10-30T02:00:00Z',
            }),
            name: null,
            output: 'Second result',
          },
        ]}
      />
    </IntlProvider>,
  );
  expect(screen.queryByRole('heading', { name: 'run_unlabelled_first' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'run_unlabelled_second' })).not.toBeInTheDocument();
  expect(document.querySelector('time[datetime="2026-10-30T01:00:00Z"]')).not.toBeNull();
});

it('tells a released result from no result, and offers no difference without both bodies', () => {
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunComparison
        runs={[
          {
            projection: projectionWith({
              runId: 'run_released',
              status: 'succeeded',
              startedAt: '2026-10-30T01:00:00Z',
            }),
            name: 'Original',
            output: null,
            released: true,
          },
          {
            projection: projectionWith({
              runId: 'run_none',
              status: 'failed',
              startedAt: '2026-10-30T02:00:00Z',
            }),
            name: 'Failed',
            output: null,
          },
        ]}
      />
    </IntlProvider>,
  );
  expect(screen.getByText('Released')).toBeInTheDocument();
  expect(screen.getByText('No output.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show differences' })).not.toBeInTheDocument();
  expect(screen.getByRole('table', { name: 'Run figures' })).toBeInTheDocument();
});

it('links each run by name once, and offers its changes where its files are listed', () => {
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunComparison
        runs={[
          {
            projection: projectionWith({
              runId: 'run_first',
              status: 'succeeded',
              startedAt: '2026-10-30T01:00:00Z',
            }),
            name: 'First',
            output: 'One',
            evidence: { changes: [{ path: 'a.md', status: 'added' }], checks: [] },
          },
          {
            projection: projectionWith({
              runId: 'run_second',
              status: 'succeeded',
              startedAt: '2026-10-30T02:00:00Z',
            }),
            name: 'Second',
            output: 'Two',
            evidence: { changes: null, checks: [] },
          },
        ]}
        nameAs={(run, name) => <a href={`/runs/${run.projection.runId}`}>{name}</a>}
        changesAction={(run) => <a href={`/changes/${run.projection.runId}`}>View changes</a>}
      />
    </IntlProvider>,
  );
  expect(
    screen
      .getAllByRole('link', { name: 'A · First · #1' })
      .map((link) => link.getAttribute('href')),
  ).toEqual(['/runs/run_first']);
  expect(
    screen.getAllByRole('link', { name: 'View changes' }).map((link) => link.getAttribute('href')),
  ).toEqual(['/changes/run_first']);
  expect(screen.getByText('No record')).toBeInTheDocument();
});

it('says why a check of one run has no verdict, and keeps its way to the checks', () => {
  const line = (id: string, name: string, more: object) => ({ id, name, ...more }) as RunCheckLine;
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunComparison
        checkAs={(run, verdict, label) => (
          <a href={`#${run.projection.runId}`} aria-label={label}>
            {verdict}
          </a>
        )}
        runs={[
          {
            projection: projectionWith({ runId: 'one', status: 'succeeded' }),
            name: 'One',
            output: 'one',
            evidence: {
              changes: [],
              checks: [
                line('unit', 'Unit', {
                  verdict: 'inconclusive',
                  unconfirmed: { commandId: 'unit', name: 'Unit', reason: 'timed_out' },
                }),
                line('lint', 'Lint', { verdict: 'fail', advisory: 'already_failing' }),
              ],
            },
          },
          {
            projection: projectionWith({ runId: 'two', status: 'succeeded' }),
            name: 'Two',
            output: 'two',
            evidence: {
              changes: [],
              checks: [
                line('unit', 'Unit', { verdict: 'pass' }),
                line('lint', 'Lint', { verdict: 'fail' }),
              ],
            },
          },
        ]}
      />
    </IntlProvider>,
  );
  const [unit, unitTwo, lint, lintTwo] = container.querySelectorAll('[data-part="check"]');
  expect(unit).toHaveTextContent(/Not confirmed\s*time limit reached$/);
  expect(unit?.querySelector('a')?.getAttribute('aria-label')).toBe(
    'Unit: Not confirmed, open checks',
  );
  expect(unitTwo).toHaveTextContent(/Passed$/);
  expect(lint).toHaveTextContent(/Already failing before the work$/);
  expect(lintTwo).toHaveTextContent(/Failed$/);
});

it('separates checks with reused IDs and links each verdict to its own run', () => {
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunComparison
        checkAs={(run, verdict, label, id) => (
          <a href={`#${run.projection.runId}/${id}`} aria-label={label}>
            {verdict}
          </a>
        )}
        runs={['Unit', 'Lint'].map((name) => ({
          projection: projectionWith({ runId: name, status: 'succeeded' }),
          name,
          output: name,
          evidence: {
            changes: [],
            checks: [{ id: 'check_1', name, verdict: name === 'Unit' ? 'fail' : 'pass' }],
          },
        }))}
      />
    </IntlProvider>,
  );
  const labels = container.querySelectorAll('[data-part="check-name"]');
  expect(labels).toHaveLength(2);
  expect(labels[0]).toHaveTextContent('Unit');
  expect(labels[1]).toHaveTextContent('Lint');
  const cells = container.querySelectorAll('[data-part="check"]');
  expect(cells[0]?.querySelector('a')).toHaveAttribute('href', '#Unit/check_1');
  expect(cells[1]).toHaveTextContent('Not checked');
  expect(cells[1]?.querySelector('a')).toBeNull();
  expect(cells[2]).toHaveTextContent('Not checked');
  expect(cells[3]?.querySelector('a')).toHaveAttribute('href', '#Lint/check_1');
});
