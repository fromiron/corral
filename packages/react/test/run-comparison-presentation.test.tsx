import { fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { RunComparison } from '../src/components/RunComparison.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import koMessages from '../src/messages/ko.json' with { type: 'json' };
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
    ['second', 2, 'Baseline A'],
    ['first', 1, 'Comparison B'],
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
  expect(screen.getByRole('status')).toHaveTextContent(/Baseline A.*#2/);
  expect(screen.getByRole('status')).toHaveTextContent(/Comparison B.*#1/);
  toggle('third');
  expect(pair()).toEqual(['second', 'first']);
  expect(row('third').getByRole('button', { name: 'Replace baseline A' })).toBeVisible();
  fireEvent.click(row('third').getByRole('button', { name: 'Replace comparison B' }));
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
      .getAllByRole('link', { name: 'Baseline A · #1 · First' })
      .map((link) => link.getAttribute('href')),
  ).toEqual(['/runs/run_first']);
  expect(
    screen.getAllByRole('link', { name: 'View changes' }).map((link) => link.getAttribute('href')),
  ).toEqual(['/changes/run_first']);
  expect(screen.getByText('No record')).toBeInTheDocument();
});
