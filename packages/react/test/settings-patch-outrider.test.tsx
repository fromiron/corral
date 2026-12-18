// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsPatchPanel } from '../src/components/SettingsPatchPanel.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { advisorRunSession } from '../src/stories/advisorRunFixture.ts';

// The kit's select as a native one, so its options can be read and chosen here.
vi.mock('../src/components/index.ts', async (original) => ({
  ...(await original<typeof import('../src/components/index.ts')>()),
  Select: ({
    value,
    label,
    options,
    onValueChange,
  }: {
    value: string;
    label: string;
    options: { value: string; label: string }[];
    onValueChange: (value: string) => void;
  }) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

afterEach(cleanup);

// A conversation's own Advisor has no name of its own: the settings change's purpose choice calls
// it by the one word, never by the name stored for the model (features/advisor.md, 보이는 곳).
it.each(['en', 'ko'] as const)(
  'names the conversation’s Advisor by the one word among the purposes a change can target (%s)',
  async (locale) => {
    const text = locale === 'ko' ? ko : en;
    render(
      <IntlProvider locale={locale} messages={locale === 'ko' ? ko : en} timeZone="UTC">
        <SettingsPatchPanel session={advisorRunSession()} />
      </IntlProvider>,
    );
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: text.SettingsPatch.heading })),
    );
    const scope = screen.getByRole('combobox', { name: text.SettingsPatch.scope });
    await act(async () => fireEvent.change(scope, { target: { value: 'execution_future' } }));
    const purpose = screen.getByRole('combobox', { name: text.SettingsPatch.purpose });
    const options = [...purpose.querySelectorAll('option')];
    expect(options.map((option) => option.value)).toEqual(['main', 'advisor']);
    expect(options.find((option) => option.value === 'advisor')?.textContent).toBe(
      text.Advice.advisor,
    );
    expect(options.map((option) => option.textContent).join('\n')).not.toContain('Stored observer');
  },
);
