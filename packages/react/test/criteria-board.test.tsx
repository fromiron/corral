import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { CriteriaBoard } from '../src/components/CriteriaBoard.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import type { CriteriaBoard as Board } from '../src/run/criteria.ts';

// docs/specs/features/criteria-links.md: Run info's criteria.

const issue = (reviewVersionId: string, round: number, reason: string, criterionId: string) => ({
  reviewVersionId,
  round,
  latest: reviewVersionId === 'rev_2',
  severity: 'required' as const,
  reason,
  criterionId,
});

const board = (more: Partial<Board> = {}): Board => ({
  lines: [
    { no: 1, text: 'Names its sources.', issues: [], advice: [] },
    {
      no: 2,
      text: 'Fits one page.',
      issues: [issue('rev_2', 2, 'Still two pages.', 'c2'), issue('rev_1', 1, 'Two pages.', 'c2')],
      advice: [],
    },
  ],
  outside: [issue('rev_2', 2, 'Typos.', 'general')],
  outsideAdvice: [],
  last: { reviewVersionId: 'rev_2', verdict: 'revise', round: 2 },
  earlier: 0,
  changed: false,
  pending: false,
  judged: true,
  decision: null,
  ...more,
});

function show(value: Board, open = vi.fn()) {
  render(
    <IntlProvider locale="en" messages={messages}>
      <CriteriaBoard
        board={value}
        onOpenReview={open}
        decision={(label) => <a href="/sessions/session_meeting">{label}</a>}
      />
    </IntlProvider>,
  );
  return open;
}

describe('CriteriaBoard', () => {
  it('lists each issue under the criterion it names and the verdict once, and opens the review', async () => {
    const user = userEvent.setup();
    const open = show(board());
    const lines = screen.getAllByRole('listitem').filter((item) => item.dataset.criterion);
    expect(lines.map((line) => line.dataset.criterion)).toEqual(['1', '2']);
    expect(within(lines[0] as HTMLElement).queryByRole('button')).toBeNull();
    const second = within(lines[1] as HTMLElement).getAllByRole('button');
    expect(second.map((button) => button.textContent)).toEqual([
      'Round 2 · Required · Still two pages.',
      'Round 1 · Required · Two pages.',
    ]);
    const outside = screen.getByRole('region', { name: 'Outside the criteria' });
    expect(within(outside).getByRole('button')).toHaveTextContent('Round 2 · Required · Typos.');
    expect(screen.getAllByText(/Revise/)).toHaveLength(1);
    expect(screen.queryByText(/Pass/)).toBeNull();
    await user.click(second[1] as HTMLElement);
    expect(open).toHaveBeenCalledWith('rev_1');
  });

  it('lists an advice under the criterion it named, by its adviser and severity, and opens its target', async () => {
    const openAdvice = vi.fn();
    const base = board();
    render(
      <IntlProvider locale="en" messages={messages}>
        <CriteriaBoard
          board={{
            ...base,
            lines: base.lines.map((line) =>
              line.no === 1
                ? {
                    ...line,
                    advice: [
                      {
                        adviceId: 'adv_1',
                        observerExecutionId: 'exec_outrider',
                        targetExecutionId: 'exec_writer',
                        severity: 'concern' as const,
                        text: 'The second source is a blog.\nSee the list.',
                        criterionId: 'c1',
                      },
                    ],
                  }
                : line,
            ),
          }}
          adviser={() => 'Outrider'}
          onOpenAdvice={openAdvice}
        />
      </IntlProvider>,
    );
    const first = within(document.querySelector('[data-criterion="1"]') as HTMLElement);
    await userEvent.click(
      first.getByRole('button', { name: 'Outrider · Concern · The second source is a blog.' }),
    );
    expect(openAdvice).toHaveBeenCalledWith('exec_writer');
  });

  it('names an adviser once for several advice on one criterion, and opens to each', async () => {
    const openAdvice = vi.fn();
    const base = board();
    const advice = (adviceId: string, severity: 'concern' | 'blocker', text: string) => ({
      adviceId,
      observerExecutionId: 'exec_outrider',
      targetExecutionId: `exec_${adviceId}`,
      severity,
      text,
      criterionId: 'c1',
    });
    render(
      <IntlProvider locale="en" messages={messages}>
        <CriteriaBoard
          board={{
            ...base,
            lines: base.lines.map((line) =>
              line.no === 1
                ? {
                    ...line,
                    advice: [
                      advice('adv_1', 'concern', 'A blog is no source.'),
                      advice('adv_2', 'blocker', 'Stop: nothing is cited.'),
                      advice('adv_3', 'concern', 'Still no source.'),
                    ],
                  }
                : line,
            ),
          }}
          adviser={() => 'Outrider'}
          onOpenAdvice={openAdvice}
        />
      </IntlProvider>,
    );
    const first = within(document.querySelector('[data-criterion="1"]') as HTMLElement);
    const group = first.getByRole('button', { name: 'Outrider · Blocker · 3 pieces of advice' });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(first.queryByRole('button', { name: /A blog is no source/ })).toBeNull();
    await userEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
    expect(first.getAllByText(/Outrider/)).toHaveLength(1);
    await userEvent.click(first.getByRole('button', { name: 'Blocker · Stop: nothing is cited.' }));
    expect(openAdvice).toHaveBeenCalledWith('exec_adv_2');
  });

  it('says changed criteria wait for the next round while the board stays on the ones in force', () => {
    show(board({ pending: true }));
    expect(screen.getByText('Changed criteria apply from the next round')).toBeVisible();
  });

  it('says that no review step judges the criteria instead of a verdict', () => {
    show(
      board({
        judged: false,
        last: null,
        outside: [],
        lines: [{ no: 1, text: 'A', issues: [], advice: [] }],
      }),
    );
    expect(screen.getByText('No review step in this team judges these criteria.')).toBeVisible();
  });

  it('names the meeting whose decision the criteria came from, and reviews of earlier criteria', () => {
    show(
      board({
        decision: { sourceSessionId: 'session_meeting', title: 'Checkout meeting', deleted: false },
        changed: true,
        earlier: 1,
      }),
    );
    expect(
      screen.getByRole('link', { name: 'Adopted in Checkout meeting · changed during this run' }),
    ).toHaveAttribute('href', '/sessions/session_meeting');
    expect(screen.getByText('1 review read earlier criteria')).toBeVisible();
  });

  it('gives no link to a deleted meeting', () => {
    show(
      board({
        decision: { sourceSessionId: 'session_meeting', title: 'Checkout meeting', deleted: true },
      }),
    );
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Adopted in Checkout meeting (deleted)')).toBeVisible();
  });
});
