import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionTree } from '../src/components/RunView.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { advisorRunSession } from '../src/stories/advisorRunFixture.ts';

const wrap =
  (locale: 'en' | 'ko' = 'en') =>
  ({ children }: { children: ReactNode }) => (
    <IntlProvider locale={locale} messages={locale === 'en' ? en : ko} timeZone="UTC">
      {children}
    </IntlProvider>
  );

describe('inspecting a run', () => {
  it.each(['en', 'ko'] as const)(
    'opens the selected worker with the advisor visible (%s)',
    (locale) => {
      const onInspect = vi.fn();
      render(<ExecutionTree session={advisorRunSession()} onInspect={onInspect} />, {
        wrapper: wrap(locale),
      });
      const advisor = screen.getByTestId('execution-advisor_1');
      // Its card, an item of the tree's list, says its name and state.
      const status = advisor.querySelector('[data-presence-label="execution:advisor_1"]');
      expect(status?.textContent).toBeTruthy();
      expect(advisor.closest('li')).not.toBeNull();
      expect(advisor).toHaveTextContent(locale === 'en' ? 'Advisor' : '어드바이저');
      fireEvent.click(within(screen.getByTestId('execution-impl_1')).getAllByRole('button')[0]!);
      expect(onInspect).toHaveBeenCalledExactlyOnceWith('impl_1');
    },
  );

  it('a tree that only selects what to read still selects the Advisor', () => {
    const onSelect = vi.fn();
    render(<ExecutionTree session={advisorRunSession()} onInspect={onSelect} />, {
      wrapper: wrap(),
    });
    const advisor = screen.getByTestId('execution-advisor_1');
    const select = within(advisor).getAllByRole('button')[0];
    if (!select) throw new Error('the Advisor’s card has no control');
    fireEvent.click(select);
    expect(onSelect).toHaveBeenCalledWith('advisor_1');
  });
});
