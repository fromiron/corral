import { render } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { ActivityBar } from '../src/components/ActivityBar.tsx';
import en from '../src/messages/en.json' with { type: 'json' };

const QUIET = { glyph: 'running', tone: 'active' } as const;
const lineRow = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-activity-bar] > div');
it('holds one line with nothing to say, unless its place asks for none', () => {
  const bar = (props: Partial<Parameters<typeof ActivityBar>[0]>) => {
    const { container, unmount } = render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <ActivityBar line={null} {...props} />
      </IntlProvider>,
    );
    const classes = [...(lineRow(container)?.classList ?? [])];
    unmount();
    return classes;
  };
  expect(bar({})).toContain('h-8');
  expect(bar({ keepLine: false })).toContain('h-0');
  expect(bar({ keepLine: false })).not.toContain('h-8');
  // Something to say or to press still takes the line.
  expect(bar({ keepLine: false, line: QUIET })).toContain('h-8');
  expect(bar({ keepLine: false, end: <button type="button">Overview</button> })).toContain('h-8');
});
