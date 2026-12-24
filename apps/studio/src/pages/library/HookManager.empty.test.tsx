// @vitest-environment jsdom

import type { HarnessApi } from '@corral/client';
import type { HarnessEntryView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { HookManager } from './HookManager.tsx';

const HOOK = {
  kind: 'extension',
  resourceHash: 'h1',
  entry: 'extensions/hook.ts',
  name: 'Review',
  description: '',
  profiles: [],
  resource: {
    name: 'Review',
    trustedAt: '2026-11-11T00:00:00.000Z',
    sourceLabel: 'Created in Corral',
    sourceKind: 'local',
    version: 'v1',
  },
} as unknown as HarnessEntryView;
let library: HarnessEntryView[] = [];
const pending = () => new Promise<never>(() => {});
const api = {
  entries: vi.fn(async () => library),
  packages: vi.fn(async () => []),
  readEntry: vi.fn(pending),
  resource: vi.fn(pending),
};
vi.mock('../../services.tsx', () => ({ useServices: () => ({ harnesses: api }) }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null }));
vi.mock('../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/' }) }),
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsTask: () => (action: () => Promise<unknown>) => action(),
}));
vi.mock('../../workbench/harness/ConfirmAction.tsx', () => ({
  useManagementConfirmation: () => ({ request: () => {}, dialog: null }),
}));
// The editor saves the one skill the library then lists.
vi.mock('../../workbench/harness/ResourceEditor.tsx', () => ({
  ResourceEditor: ({ onSaved }: { onSaved: (hash: string, entry?: string) => void }) => (
    <button type="button" onClick={() => onSaved('h1', 'extensions/hook.ts')}>
      Save hook
    </button>
  ),
}));
vi.mock('../../workbench/harness/SkillQualityPanel.tsx', () => ({ SkillQualityPanel: () => null }));
vi.mock('../../workbench/harness/PackageManager.tsx', () => ({ PackageManager: () => null }));

const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  library = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
});

async function open() {
  const container = document.createElement('div');
  const toolbar = document.createElement('div');
  const host = document.createElement('div');
  container.append(toolbar, host);
  document.body.append(container);
  const root = createRoot(host);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <HookManager api={api as unknown as HarnessApi} toolbar={toolbar} />
      </IntlProvider>,
    ),
  );
  return container;
}
const adds = (container: HTMLElement) =>
  [...container.querySelectorAll('button')].filter(
    (button) =>
      button.textContent === messages.Resources.add ||
      button.textContent === messages.Resources.addHook,
  );

it('has one Add while the library is empty, and moves focus to the one above the list once it is not', async () => {
  const container = await open();
  expect(container.querySelector('[data-slot="empty-state"]')?.textContent).toContain(
    messages.Resources.emptyHooks,
  );
  expect(adds(container)).toHaveLength(1);
  await act(async () => adds(container)[0]?.click());
  library = [HOOK];
  const save = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Save hook');
  await act(async () => save?.click());
  expect(container.querySelector('[data-slot="empty-state"]')).toBeNull();
  expect(container.querySelector('aside h2')?.textContent).toBe('Review');
  expect(adds(container)).toHaveLength(1);
  expect(document.activeElement).toBe(adds(container)[0]);
});
