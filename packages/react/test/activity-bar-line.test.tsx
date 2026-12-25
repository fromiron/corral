import { render } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { ActivityBar } from '../src/components/ActivityBar.tsx';
import en from '../src/messages/en.json' with { type: 'json' };

it('takes no place with nothing to say, and one line with words or a control', () => {
  const height = (props: Partial<Parameters<typeof ActivityBar>[0]>) => {
    const { container, unmount } = render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <ActivityBar line={null} {...props} />
      </IntlProvider>,
    );
    const lines = container.querySelectorAll('[data-activity-bar] > .h-8').length;
    unmount();
    return lines;
  };
  expect(height({})).toBe(0);
  expect(height({ line: { glyph: 'running', tone: 'active' } })).toBe(1);
  expect(height({ end: <button type="button">Resume</button> })).toBe(1);
});
