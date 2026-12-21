// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { SharedConfigStatus } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { ProjectAutomationClient } from '../../workbench/automation.ts';
import { readSharedConfigAgain } from '../../workbench/workspaceEvents.ts';
import { SharedConfigSettings } from './SharedConfigSettings.tsx';

const services = vi.hoisted(() => ({ automation: undefined as unknown }));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('../../workbench/SettingsLifecycle.tsx', async (original) => ({
  ...(await original<typeof import('../../workbench/SettingsLifecycle.tsx')>()),
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));
vi.mock('../changes/ReviewPage.tsx', () => ({ FileDiff: () => null }));

Element.prototype.getAnimations ??= () => [];

const HASH = 'a'.repeat(64);
const NEXT = 'b'.repeat(64);
const check = {
  kind: 'check' as const,
  path: 'checks.json',
  definition: { id: 'unit', name: 'Unit tests', argv: ['pnpm', 'test'], timeoutMs: 60000 },
};
const status = (state: SharedConfigStatus['state'], extra: Partial<SharedConfigStatus> = {}) =>
  ({
    state,
    diskHash: HASH,
    versionHash: HASH,
    trustedHash: state === 'trusted' ? HASH : null,
    items: [check],
    trustedItems: state === 'trusted' ? [check] : [],
    commands: [{ ...check.definition, trusted: false }],
    notLoaded: [],
    invalid: [],
    diffAgainstTrusted: { added: [], modified: [], removed: [] },
    ...extra,
  }) as SharedConfigStatus;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function mount(projectId: string, automation: Partial<ProjectAutomationClient>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  services.automation = automation;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SharedConfigSettings projectId={projectId} />
      </IntlProvider>,
    );
  });
  return container;
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === name,
  );

it('shows nothing when the project has no .corral folder', async () => {
  const container = await mount('absent', { sharedConfig: async () => status('absent') });
  expect(container.textContent).toBe('');
});

it('reads again once checks are saved, so the saved check shows its review', async () => {
  let saved = false;
  const container = await mount('saved', {
    sharedConfig: async () => status(saved ? 'untrusted' : 'absent'),
  });
  expect(container.textContent).toBe('');
  saved = true;
  await act(async () => readSharedConfigAgain());
  expect(button(messages.SharedConfig.review)).toBeDefined();
});

it('trusts only from the review dialog, with the version the person read', async () => {
  const trustSharedConfig = vi.fn(async () => status('trusted'));
  const container = await mount('untrusted', {
    sharedConfig: async () => status('untrusted'),
    trustSharedConfig,
  });
  expect(container.querySelector('[data-shared-config="untrusted"]')).not.toBeNull();
  expect(button(messages.Harness.revoke)).toBeUndefined();
  await act(async () => button(messages.SharedConfig.review)?.click());
  expect(document.body.textContent).toContain(messages.SharedConfig.dialog.commands);
  expect(document.body.textContent).toContain('pnpm test');
  const dialog = document.querySelector('[role="dialog"]');
  const hint = dialog?.querySelector('[data-shared-config-hint]');
  const firstList = dialog?.querySelector(
    `section[aria-label="${messages.SharedConfig.kinds.checks}"]`,
  );
  expect(hint?.textContent).toBe(messages.SharedConfig.dialog.hint);
  expect(
    firstList && hint?.compareDocumentPosition(firstList) === Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBe(true);
  await act(async () => button(messages.SharedConfig.dialog.trust)?.click());
  expect(trustSharedConfig).toHaveBeenCalledWith('untrusted', HASH);
});

it('asks for a new review when the folder moved after the dialog opened', async () => {
  let disk = HASH;
  const sharedConfig = vi.fn(async () => status('untrusted', { diskHash: disk }));
  await mount('moved', {
    sharedConfig,
    trustSharedConfig: async () => {
      disk = NEXT;
      throw new ApiError(409, 'REVISION_CONFLICT', 'moved');
    },
  });
  await act(async () => button(messages.SharedConfig.review)?.click());
  const reads = sharedConfig.mock.calls.length;
  await act(async () => button(messages.SharedConfig.dialog.trust)?.click());
  expect(document.body.textContent).toContain(messages.SharedConfig.dialog.moved);
  expect(sharedConfig.mock.calls.length).toBeGreaterThan(reads);
});

it("shows the server's reason for a conflict when the folder did not change", async () => {
  await mount('collision', {
    sharedConfig: async () => status('untrusted'),
    trustSharedConfig: async () => {
      throw new ApiError(409, 'REVISION_CONFLICT', 'Check ID unit is already registered');
    },
  });
  await act(async () => button(messages.SharedConfig.review)?.click());
  await act(async () => button(messages.SharedConfig.dialog.trust)?.click());
  expect(document.body.textContent).toContain('Check ID unit is already registered');
  expect(document.body.textContent).not.toContain(messages.SharedConfig.dialog.moved);
});

it('revokes trust from the trusted list', async () => {
  const revokeSharedConfig = vi.fn(async () => status('untrusted'));
  await mount('trusted', { sharedConfig: async () => status('trusted'), revokeSharedConfig });
  expect(button(messages.SharedConfig.review)).toBeUndefined();
  await act(async () => button(messages.Harness.revoke)?.click());
  expect(revokeSharedConfig).toHaveBeenCalledWith('trusted');
  expect(document.body.textContent).toContain(messages.SharedConfig.revoked);
});
