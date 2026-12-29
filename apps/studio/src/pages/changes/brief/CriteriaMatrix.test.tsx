// @vitest-environment jsdom
import type { MeetingCriteriaSource } from '@corral/contracts';
import { expect, it, vi } from 'vitest';
import {
  criteriaBlock,
  HEAD,
  observed,
  render,
  stale,
  textOf,
  unavailable,
} from './brief.fixture.tsx';
import { CriteriaMatrix, type CriterionRow } from './CriteriaMatrix.tsx';

vi.mock('@tanstack/react-router', async () => (await import('./brief.fixture.tsx')).routerMock());

const check = (name: string, verdict: 'pass' | 'fail' | 'inconclusive' = 'pass') => ({
  commandId: `command_${name}`,
  name,
  verificationId: `verification_${name}`,
  verdict,
  provenance: observed(HEAD),
});

const row = (overrides: Partial<CriterionRow> = {}): CriterionRow => ({
  index: 1,
  text: 'Saving a draft keeps the cursor',
  reviewFindings: [],
  counterFindings: [],
  linkedChecks: [],
  ...overrides,
});

const source = (overrides: Partial<MeetingCriteriaSource> = {}): MeetingCriteriaSource => ({
  sessionId: 'meeting_session',
  title: 'Editor sync',
  deleted: false,
  items: [{ itemId: 'item_1' }],
  ...overrides,
});

const table = (container: HTMLElement) => {
  const found = container.querySelector('[data-testid="criteria-table"]');
  if (!found) throw new Error('Missing criteria table');
  return found;
};

it('shows what was found per criterion, with no pass column and no check marks', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      block={criteriaBlock({ rows: [row({ linkedChecks: [check('lint')] })] })}
    />,
  );
  const heads = [...table(container).querySelectorAll('th')].map(textOf);
  expect(heads).toEqual(['Criterion', 'Review findings', 'Counter-findings', 'Linked checks']);
  expect(textOf(table(container))).not.toMatch(/\bPass(ed)?\b|✓|✔/);
  expect(container.querySelector('svg.lucide-check, svg.lucide-circle-check')).toBeNull();
});

it('marks an empty cell with a dash that reads as no finding recorded', async () => {
  const { container } = await render(
    <CriteriaMatrix sessionId="session" block={criteriaBlock({ rows: [row()] })} />,
  );
  const cells = [...table(container).querySelectorAll('tbody td')];
  for (const cell of cells.slice(1)) {
    expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe('—');
    expect(cell.querySelector('.sr-only')?.textContent).toBe('No finding recorded');
  }
});

it('opens the run step a finding came from, with its severity and round', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      block={criteriaBlock({
        rows: [
          row({
            reviewFindings: [
              {
                runId: 'run_7',
                attemptId: 'attempt_review',
                artifactVersionId: 'answer_7',
                round: 2,
                severity: 'required',
                text: 'The cursor jumps to the end after saving.',
              },
            ],
            counterFindings: [
              { runId: 'run_7', executionId: 'exec_counter', round: null, text: 'Only on Safari.' },
            ],
          }),
        ],
      })}
    />,
  );
  const review = table(container).querySelector<HTMLAnchorElement>(
    '[data-finding="attempt_review"]',
  );
  expect(textOf(review?.querySelector('.text-caption'))).toBe('Required · Round 2');
  expect(textOf(review?.querySelector('.line-clamp-3'))).toBe(
    'The cursor jumps to the end after saving.',
  );
  const target = new URL(review?.getAttribute('href') ?? '', 'http://corral.test');
  expect(target.pathname).toBe('/sessions/session');
  expect(Object.fromEntries(target.searchParams)).toEqual({
    panel: 'run',
    run: 'run_7',
    view: 'run',
    artifact: 'answer_7',
  });
  const counter = table(container).querySelector('[data-finding="exec_counter"]');
  expect(textOf(counter)).toBe('Only on Safari.');
});

it('lists only explicitly linked checks in a row and the rest below, not tied to a criterion', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      block={criteriaBlock({
        rows: [row({ linkedChecks: [check('lint')] })],
        unlinkedChecks: [
          { ...check('e2e', 'fail'), provenance: stale() },
          { ...check('perf', 'inconclusive'), reason: 'timed_out' as const },
        ],
      })}
    />,
  );
  const linked = table(container).querySelector('[data-check="verification_lint"]');
  expect(textOf(linked)).toBe('Check passed · lint');
  expect(textOf(table(container))).not.toContain('e2e');
  const rest = container.querySelector('[data-testid="unlinked-checks"]');
  expect(textOf(rest?.querySelector('h4'))).toBe('Not tied to a criterion');
  expect(textOf(rest)).toContain('Check failed · e2e');
  expect(rest?.querySelector('[data-provenance="stale"]')).not.toBeNull();
  expect(textOf(rest?.querySelector('[data-check="verification_perf"]'))).toBe(
    'Check inconclusive · perftime limit reached',
  );
});

it('links a criterion back to the meeting that adopted it, with its dissent', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      source={source()}
      block={criteriaBlock({
        rows: [
          row({ meetingItemId: 'item_1' }),
          row({
            index: 2,
            text: 'Undo restores the text',
            meetingItemId: 'item_2',
            meetingDissentCardIds: ['card_a', 'card_b'],
          }),
        ],
      })}
    />,
  );
  const quiet = table(container).querySelector<HTMLAnchorElement>('[data-meeting="item_1"]');
  expect(quiet?.getAttribute('aria-label')).toBe('Open the meeting card for criterion 1');
  expect(quiet?.getAttribute('href')).toBe('/sessions/meeting_session?item=item_1');
  expect(table(container).querySelector('[data-meeting="item_2"]')).toBeNull();
});

it('names the dissent, a deleted meeting and a criterion changed during the run', async () => {
  const dissenting = row({ meetingItemId: 'item_1', meetingDissentCardIds: ['card_a', 'card_b'] });
  const live = await render(
    <CriteriaMatrix
      sessionId="session"
      source={source({ items: [{ itemId: 'item_1', original: 'Saving keeps the cursor' }] })}
      block={criteriaBlock({ rows: [dissenting] })}
    />,
  );
  const link = table(live.container).querySelector('[data-meeting="item_1"]');
  expect(textOf(link)).toBe('Open the meeting card for criterion 1 Dissent · 2');
  expect(link?.getAttribute('href')).toBe('/sessions/meeting_session?card=card_a');
  expect(textOf(table(live.container))).toContain('Changed during this run');
  expect(table(live.container).querySelector('details')?.textContent).toContain(
    'Saving keeps the cursor',
  );

  const deleted = await render(
    <CriteriaMatrix
      sessionId="session"
      source={source({ deleted: true })}
      block={criteriaBlock({ rows: [dissenting] })}
    />,
  );
  expect(table(deleted.container).querySelector('a[href^="/sessions/meeting_session"]')).toBeNull();
  expect(textOf(table(deleted.container))).toContain(
    'Adopted in Editor sync (deleted) · Dissent · 2',
  );
  expect(textOf(table(deleted.container))).not.toContain('Changed during this run');
});

it('lets the host draw the end of each criterion row', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      source={source()}
      block={criteriaBlock({ rows: [row({ meetingItemId: 'item_1' })] })}
      renderCriterionEnd={(item) => <span data-testid="end">end {item.index}</span>}
    />,
  );
  expect(textOf(table(container).querySelector('[data-testid="end"]'))).toBe('end 1');
  expect(table(container).querySelector('[data-meeting]')).toBeNull();
});

it('can still read and highlight a saved criterion without a review or check', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      block={criteriaBlock({ rows: [row()], provenance: unavailable('not_run') })}
      anchor={{ criterion: 1, at: 1 }}
    />,
  );
  expect(textOf(container.querySelector('[aria-current="true"]'))).toContain(row().text);
  expect(textOf(container)).not.toContain('Passed');
});

it('replaces the matrix with the reason and next step when no review was recorded', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      block={criteriaBlock({ provenance: unavailable('not_run') })}
    />,
  );
  const note = container.querySelector('[data-testid="unavailable-criteria"]');
  expect(note?.getAttribute('role')).toBe('note');
  expect(textOf(note)).toContain('Comparison unavailable');
  expect(textOf(note)).toContain(
    'No review has been recorded for these criteria. A run with a review step records one.',
  );
  expect(container.querySelector('[data-testid="criteria-table"]')).toBeNull();
});

it('stacks each criterion for a narrow block and leaves out what nothing was recorded for', async () => {
  const { container } = await render(
    <CriteriaMatrix
      sessionId="session"
      block={criteriaBlock({ rows: [row({ linkedChecks: [check('lint')] })] })}
    />,
  );
  const list = container.querySelector('[data-testid="criteria-list"]');
  expect(list?.className).toContain('@min-[36rem]/block:hidden');
  expect(table(container).closest('.hidden')?.className).toContain('@min-[36rem]/block:block');
  expect([...(list?.querySelectorAll('dt') ?? [])].map(textOf)).toEqual([
    'Criterion',
    'Linked checks',
  ]);
});

it('brings the criterion a result row named into view and marks it, once for each time it is opened', async () => {
  const brought: string[] = [];
  const scrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    brought.push(`${this.tagName.toLowerCase()}:${this.getAttribute('data-criterion')}`);
  };
  try {
    const block = criteriaBlock({
      rows: [row(), row({ index: 2, text: 'Undo restores it' }), row({ index: 3, text: 'Third' })],
    });
    const drawn = await render(<CriteriaMatrix sessionId="session" block={block} />);
    expect(brought).toEqual([]);
    expect(drawn.container.querySelector('[aria-current="true"]')).toBeNull();
    await drawn.rerender(
      <CriteriaMatrix sessionId="session" block={block} anchor={{ criterion: 2, at: 1 }} />,
    );
    expect(brought).toEqual(['tr:2', 'li:2']);
    expect(
      [...drawn.container.querySelectorAll('[aria-current="true"]')].map((node) =>
        node.getAttribute('data-criterion'),
      ),
    ).toEqual(['2', '2']);
    await drawn.rerender(
      <CriteriaMatrix sessionId="session" block={{ ...block }} anchor={{ criterion: 2, at: 1 }} />,
    );
    expect(brought).toHaveLength(2);
    await drawn.rerender(
      <CriteriaMatrix sessionId="session" block={block} anchor={{ criterion: 2, at: 2 }} />,
    );
    expect(brought).toHaveLength(4);
  } finally {
    Element.prototype.scrollIntoView = scrollIntoView;
  }
});
