import { render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { Select, type SelectOption } from '../src/components/ui/select.tsx';
import en from '../src/messages/en.json' with { type: 'json' };

async function openWith(options: readonly SelectOption<string>[]) {
  render(
    <IntlProvider locale="en" messages={en}>
      <Select label="Mode" value="a" open options={options} onValueChange={() => {}} />
    </IntlProvider>,
  );
  const listbox = await screen.findByRole('listbox');
  const sequence = [...listbox.querySelectorAll('[role="separator"], [data-value]')];
  return sequence.flatMap((node, index) =>
    node.getAttribute('role') === 'separator'
      ? [sequence[index + 1]?.getAttribute('data-value')]
      : [],
  );
}

it('keeps hinted peer options together, with no line between them', async () => {
  const breaks = await openWith([
    { value: 'a', label: 'Ask', hint: 'Every time' },
    { value: 'b', label: 'Edits', hint: 'Files only' },
    { value: 'c', label: 'Auto', hint: 'Everything' },
  ]);
  expect(breaks).toEqual([]);
});

it('draws a line only where a separator or a new group starts', async () => {
  const breaks = await openWith([
    { value: 'a', label: 'Default', hint: 'Inherited' },
    { value: 'b', label: 'Ask', hint: 'Every time', separatorBefore: true },
    { value: 'c', label: 'Auto', hint: 'Everything' },
    { value: 'd', label: 'Review team', group: 'Saved' },
    { value: 'e', label: 'Build team', group: 'Saved' },
    { value: 'f', label: 'Manage', separatorBefore: true },
  ]);
  expect(breaks).toEqual(['b', 'd', 'f']);
  expect(screen.getAllByText('Saved')).toHaveLength(1);
});
