// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { HarnessRefusal, useHarnessRefusal } from './HarnessRefusal.tsx';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => (
    <a {...props} href={to}>
      {children}
    </a>
  ),
}));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: (section: string) => ({ to: `/settings/${section}` }) }),
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

function Refused({ failure, onChangePolicy }: { failure: unknown; onChangePolicy?: () => void }) {
  const refused = useHarnessRefusal();
  return <HarnessRefusal refusal={refused(failure)} onChangePolicy={onChangePolicy} />;
}

async function mount(locale: 'en' | 'ko', failure: unknown, onChangePolicy?: () => void) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale={locale} messages={locale === 'en' ? en : ko} timeZone="UTC">
        <Refused failure={failure} {...(onChangePolicy ? { onChangePolicy } : {})} />
      </IntlProvider>,
    ),
  );
  return container;
}

const reviewNeeded = new ApiError(
  403,
  'REPOSITORY_TRUST_REQUIRED',
  'review the repository content before configuring tools',
  { recovery: { kind: 'review_repository_trust' } },
);
const strict = new ApiError(
  403,
  'MCP_TRUSTED_NATIVE_REQUIRED',
  'MCP requires trusted-native policy',
  {
    recovery: { kind: 'change_harness_policy', policy: 'trusted-native' },
  },
);

it.each([
  ['en', en],
  ['ko', ko],
] as const)(
  'a repository refusal points to the content to review even when the folder is linked (%s)',
  async (locale, catalog) => {
    const container = await mount(locale, reviewNeeded);
    expect(container.textContent).toContain(catalog.Errors.trust);
    expect(container.textContent).toMatch(/shared config|공유 구성/);
    expect(container.textContent).not.toMatch(/link the project folder|폴더를 연결/i);
    expect(container.textContent).not.toMatch(/review the repository|REPOSITORY_TRUST_REQUIRED/);
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/settings/project');
    expect(link?.textContent).toBe(catalog.Errors.actions.openFolderSettings);
  },
);

it.each([
  ['en', en],
  ['ko', ko],
] as const)(
  'a strict Harness names the policy MCP needs and offers the change (%s)',
  async (locale, catalog) => {
    const change = vi.fn();
    const container = await mount(locale, strict, change);
    expect(container.textContent).toContain(catalog.Errors.mcpPolicy);
    expect(container.textContent).toContain(catalog.Harness['trusted-native']);
    expect(container.textContent).not.toMatch(
      /requires trusted-native|MCP_TRUSTED_NATIVE_REQUIRED/,
    );
    const button = container.querySelector('button');
    expect(button?.textContent).toBe(catalog.Errors.actions.changePolicy);
    await act(async () => button?.click());
    expect(change).toHaveBeenCalledOnce();
  },
);

it('away from the policy, the same refusal leads to the Harness in the library', async () => {
  const container = await mount('en', strict);
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/settings/harness');
});

it('a refusal with no recovery is a sentence alone', async () => {
  const container = await mount('en', new ApiError(409, 'REVISION_CONFLICT', 'revision 4 != 5'));
  expect(container.textContent).toBe(en.Errors.changed);
  expect(container.querySelector('a, button')).toBeNull();
});
