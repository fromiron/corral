import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { Button, TabItem, Tabs, TabsList } from '../src/components/index.ts';
import { TermHint, TermTooltip } from '../src/components/TermHint.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

// features/term-hints.md: a coined name explains itself in one sentence where it stands as a name,
// by an info icon after a title or in the tooltip a control already has.

const execution = en.Terms.execution;

function show(node: React.ReactNode, locale: 'en' | 'ko' = 'en') {
  return render(
    <IntlProvider locale={locale} messages={locale === 'en' ? en : ko} timeZone="UTC">
      <h2>Executions {node}</h2>
      <p>Below the title</p>
    </IntlProvider>,
  );
}

const hint = () => screen.getByRole('button', { name: 'About Execution' });
const shown = () => screen.queryByText(execution.meaning, { selector: '[data-term-meaning]' });

it('names the icon after its term and reads the meaning as its description while closed', () => {
  show(<TermHint term="execution" />);
  expect(hint()).toHaveAccessibleName('About Execution');
  expect(hint()).toHaveAccessibleDescription(execution.meaning);
  // Drawn only when open.
  expect(shown()).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

// After a title that may wrap, the icon centres on one line of the row it stands in (the row
// carries the title's line height and aligns to its start), so it stays on the first line. On one
// line that is where it stood centred.
it('stands on the first line of a title that may wrap', () => {
  const { unmount } = show(<TermHint term="execution" />);
  expect(hint()).toHaveClass('-my-1');
  unmount();
  show(<TermHint term="execution" firstLine />);
  expect(hint()).toHaveClass('my-[calc((1lh-1.5rem)/2)]');
  expect(hint()).not.toHaveClass('-my-1');
});

it('opens on a press, showing the name and its one sentence, and closes on a press outside', async () => {
  const user = userEvent.setup();
  show(<TermHint term="execution" />);
  await user.click(hint());
  await waitFor(() => expect(shown()).not.toBeNull());
  const name = screen.getByText(execution.name, { selector: '[data-term-name]' });
  expect(name).toBeVisible();
  await user.click(screen.getByText('Below the title'));
  await waitFor(() => expect(shown()).toBeNull());
});

it('opens on keyboard focus; Escape closes it and leaves the focus on the icon', async () => {
  const user = userEvent.setup();
  show(<TermHint term="execution" />);
  await user.tab();
  expect(hint()).toHaveFocus();
  await waitFor(() => expect(shown()).not.toBeNull());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(shown()).toBeNull());
  expect(hint()).toHaveFocus();
});

it('centres the icon on the first line when a title wraps', () => {
  show(<TermHint term="harness" firstLine />);
  const icon = screen.getByRole('button', { name: 'About Harness' });
  expect(icon).toHaveAccessibleDescription(en.Terms.harness.meaning);
  expect(icon).toHaveClass('my-[calc((1lh-1.5rem)/2)]');
  expect(icon).not.toHaveClass('-my-1');
});

it('opens when the pointer rests on the icon', async () => {
  const user = userEvent.setup();
  show(<TermHint term="execution" />);
  await user.hover(hint());
  await waitFor(() => expect(shown()).not.toBeNull());
});

it('says the name and meaning in the screen language', async () => {
  const user = userEvent.setup();
  show(<TermHint term="outrider" />, 'ko');
  const icon = screen.getByRole('button', { name: '어드바이저 설명' });
  expect(icon).toHaveAccessibleDescription(ko.Terms.outrider.meaning);
  await user.click(icon);
  await waitFor(() =>
    expect(
      screen.getByText(ko.Terms.outrider.meaning, { selector: '[data-term-meaning]' }),
    ).toBeVisible(),
  );
  expect(screen.getByText('어드바이저', { selector: '[data-term-name]' })).toBeVisible();
});

it('in a control’s tooltip, keeps the control’s name, adds the meaning as its description and no icon', async () => {
  const user = userEvent.setup();
  render(
    <IntlProvider locale="en" messages={en} timeZone="UTC">
      <TermTooltip term="outrider">
        <Button variant="ghost" aria-label="Advisor settings">
          A
        </Button>
      </TermTooltip>
    </IntlProvider>,
  );
  const control = screen.getByRole('button', { name: 'Advisor settings' });
  expect(control).toHaveAccessibleDescription(en.Terms.outrider.meaning);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  await user.hover(control);
  const tip = await screen.findByRole('tooltip');
  expect(tip.querySelector('[data-term-name]')?.textContent).toBe(en.Terms.outrider.name);
  expect(tip.querySelector('[data-term-meaning]')?.textContent).toBe(en.Terms.outrider.meaning);
  expect(control).toHaveAccessibleName('Advisor settings');
});

it('has the same Terms keys in both languages, each term with a name and a meaning', () => {
  const keys = (tree: object, prefix = ''): string[] =>
    Object.entries(tree).flatMap(([key, value]) =>
      typeof value === 'string' ? [`${prefix}${key}`] : keys(value, `${prefix}${key}.`),
    );
  expect(keys(ko.Terms).sort()).toEqual(keys(en.Terms).sort());
  for (const [id, value] of Object.entries(en.Terms))
    if (id !== 'about') expect(Object.keys(value).sort(), id).toEqual(['meaning', 'name']);
});

it('keeps the state a control said on the name line and in its description', async () => {
  const user = userEvent.setup();
  render(
    <IntlProvider locale="en" messages={en} timeZone="UTC">
      <TermTooltip term="outrider" state="On · Model B">
        <Button variant="ghost" aria-label="Advisor">
          A
        </Button>
      </TermTooltip>
    </IntlProvider>,
  );
  const control = screen.getByRole('button', { name: 'Advisor' });
  expect(control).toHaveAccessibleDescription(`On · Model B ${en.Terms.outrider.meaning}`);
  await user.hover(control);
  const tip = await screen.findByRole('tooltip');
  expect(tip.querySelector('[data-term-name]')?.textContent).toBe('Advisor · On · Model B');
  expect(tip.querySelector('[data-term-meaning]')?.textContent).toBe(en.Terms.outrider.meaning);
});

it('stays closed while the control says so, as while its own menu is open', async () => {
  const user = userEvent.setup();
  render(
    <IntlProvider locale="en" messages={en} timeZone="UTC">
      <TermTooltip term="execution" closed>
        <Button variant="ghost">Team</Button>
      </TermTooltip>
    </IntlProvider>,
  );
  await user.hover(screen.getByRole('button', { name: 'Team' }));
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('keeps the description a control already had, before the term’s', () => {
  render(
    <IntlProvider locale="en" messages={en} timeZone="UTC">
      <span id="own-note">Saved per project</span>
      <TermTooltip term="execution">
        <Button variant="ghost" aria-label="Team" aria-describedby="own-note">
          Team
        </Button>
      </TermTooltip>
    </IntlProvider>,
  );
  expect(screen.getByRole('button', { name: 'Team' })).toHaveAccessibleDescription(
    `Saved per project ${execution.meaning}`,
  );
});

// A tab list orders its tabs by their values and numbers them by place: a wrapped tab that is not
// the first keeps both, so choosing it, and the tabs after it, report the right place.
it('keeps a wrapped tab in its tab list’s order, wherever it stands', async () => {
  const user = userEvent.setup();
  const chosen: number[] = [];
  render(
    <IntlProvider locale="en" messages={en} timeZone="UTC">
      <Tabs onSelect={(index) => chosen.push(index)}>
        <TabsList aria-label="Views">
          <TabItem value="templates" label="Templates" />
          <TermTooltip term="execution" value="teams">
            <TabItem value="teams" label="Executions" />
          </TermTooltip>
          <TabItem value="resources" label="Resources" />
        </TabsList>
      </Tabs>
    </IntlProvider>,
  );
  const tabs = screen.getAllByRole('tab');
  // Uncontrolled, the first tab is the one chosen.
  expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
  expect(tabs.map((tab) => tab.dataset.fluidHoverIndex)).toEqual(['0', '1', '2']);
  await user.click(screen.getByRole('tab', { name: /Executions/ }));
  await user.click(screen.getByRole('tab', { name: /Resources/ }));
  expect(chosen).toEqual([1, 2]);
  expect(screen.getByRole('tab', { name: /Resources/ })).toHaveAttribute('aria-selected', 'true');
});
