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
import { ProjectInstructions } from './ProjectInstructions.tsx';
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
        {automation.projectInstructions ? (
          <ProjectInstructions key={projectId} projectId={projectId} />
        ) : (
          <SharedConfigSettings projectId={projectId} />
        )}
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

const off = { state: 'off' as const, approved: null, revision: '1'.repeat(64) };
const approved = {
  source: 'CLAUDE.md' as const,
  imported: 'AGENTS.md' as const,
  hash: HASH,
  bytes: 42,
};
const trusted = { state: 'trusted' as const, approved, revision: NEXT };
const sample = {
  ...approved,
  trusted: false,
  text: '<b>Review this text</b>\nNo file changes.',
  expectedHash: 'c'.repeat(64),
};
const radio = (name: string) =>
  document.querySelector<HTMLElement>(`[role="radio"][aria-label="${name}"]`);
async function choose(item: HTMLElement | null | undefined) {
  if (!item) throw new Error('Missing control');
  await act(async () => {
    item.focus();
    item.click();
  });
}

it('keeps project instructions off until the exact reviewed preview is trusted, and revokes against the shown revision', async () => {
  const projectInstructions = vi.fn().mockResolvedValueOnce(off).mockResolvedValue(trusted);
  const previewProjectInstructions = vi.fn(async () => sample);
  const trustProjectInstructions = vi.fn(async () => trusted);
  const revokeProjectInstructions = vi.fn(async () => off);
  await mount('project', {
    projectInstructions,
    previewProjectInstructions,
    trustProjectInstructions,
    revokeProjectInstructions,
  });
  expect(radio('Off')?.getAttribute('aria-checked')).toBe('true');
  expect(previewProjectInstructions).not.toHaveBeenCalled();
  await choose(radio('CLAUDE.md'));
  const dialog = () => document.querySelector('[role=dialog]');
  expect(dialog()?.textContent).toContain('CLAUDE.md → AGENTS.md');
  expect(dialog()?.querySelector('pre')?.textContent).toBe(sample.text);
  expect(dialog()?.querySelector('pre b')).toBeNull();
  expect(
    dialog()
      ?.querySelector('[role="region"][aria-label="AGENTS.md"] [data-slot="scroll-area-viewport"]')
      ?.getAttribute('tabindex'),
  ).toBe('0');
  expect(dialog()?.textContent).toContain(HASH.slice(0, 7));
  expect(
    button('Copy SHA-256 ' + HASH) ??
      dialog()?.querySelector('[aria-label="Copy SHA-256 ' + HASH + '"]'),
  ).toBeTruthy();
  await choose(button('Not now'));
  expect(trustProjectInstructions).not.toHaveBeenCalled();
  expect(radio('Off')?.getAttribute('aria-checked')).toBe('true');
  await choose(radio('CLAUDE.md'));
  await choose(button('Trust and use this version'));
  expect(trustProjectInstructions).toHaveBeenCalledExactlyOnceWith(
    'project',
    'CLAUDE.md',
    sample.expectedHash,
  );
  expect(dialog()).toBeNull();
  expect(radio('CLAUDE.md')?.getAttribute('aria-checked')).toBe('true');
  previewProjectInstructions.mockResolvedValueOnce({ ...sample, trusted: true });
  await choose(button('View'));
  expect(dialog()?.querySelector('pre')?.textContent).toBe(sample.text);
  expect(dialog()?.querySelector('button[type="submit"]')).toBeNull();
  await choose(button('Close'));
  projectInstructions.mockResolvedValue(off);
  await choose(radio('Off'));
  expect(revokeProjectInstructions).toHaveBeenCalledExactlyOnceWith('project', trusted.revision);
  expect(radio('Off')?.getAttribute('aria-checked')).toBe('true');
});

it('offers reapproval for a replaced file with the same body while settings are open', async () => {
  const trustProjectInstructions = vi.fn(async () => trusted);
  const projectInstructions = vi
    .fn()
    .mockResolvedValueOnce(trusted)
    .mockResolvedValue({ ...trusted, state: 'changed' });
  await mount('project', {
    projectInstructions,
    previewProjectInstructions: async () => sample,
    trustProjectInstructions,
  });
  await choose(button('View'));
  expect(document.querySelector('[role=dialog] pre')?.textContent).toBe(sample.text);
  expect(button('Trust and use this version')?.disabled).toBe(false);
  await choose(button('Not now'));
  expect(trustProjectInstructions).not.toHaveBeenCalled();
  expect(button('Review changes')).toBeDefined();
  await choose(button('Review changes'));
  await choose(button('Trust and use this version'));
  expect(trustProjectInstructions).toHaveBeenCalledExactlyOnceWith(
    'project',
    'CLAUDE.md',
    sample.expectedHash,
  );
});

it('explains the rejected instruction preview without exposing raw details or changing trust', async () => {
  const trustProjectInstructions = vi.fn();
  await mount('project', {
    projectInstructions: async () => off,
    previewProjectInstructions: async () => {
      throw new ApiError(400, 'SCHEMA_INVALID', 'private file', { reason: 'unsupported_import' });
    },
    trustProjectInstructions,
  });
  await choose(radio('CLAUDE.md'));
  const alert = document.querySelector('[role=dialog] [role=alert]');
  expect(alert?.textContent).toBe(messages.ProjectInstructions.unsupported_import);
  expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('private file');
  expect(radio('Off')?.getAttribute('aria-checked')).toBe('true');
  expect(trustProjectInstructions).not.toHaveBeenCalled();
});

it('never retries trust with changed project instructions without re-reading and a new explicit decision', async () => {
  const latest = { ...sample, hash: NEXT, expectedHash: 'd'.repeat(64), text: 'New rules' };
  const previewProjectInstructions = vi
    .fn()
    .mockResolvedValueOnce(sample)
    .mockResolvedValue(latest);
  const trustProjectInstructions = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'private/message'))
    .mockResolvedValue(trusted);
  await mount('project', {
    projectInstructions: async () => ({ ...trusted, state: 'changed' }),
    previewProjectInstructions,
    trustProjectInstructions,
    revokeProjectInstructions: async () => off,
  });
  await choose(button('Review changes'));
  await choose(button('Trust and use this version'));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    messages.SharedConfig.dialog.moved,
  );
  expect(button('Trust and use this version')?.disabled).toBe(true);
  expect(previewProjectInstructions).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('private/message');
  await choose(
    [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(
      (b) => b.textContent === 'Check again',
    ),
  );
  expect(document.querySelector('[role=dialog] pre')?.textContent).toBe(latest.text);
  expect(trustProjectInstructions).toHaveBeenCalledTimes(1);
  await choose(button('Trust and use this version'));
  expect(trustProjectInstructions).toHaveBeenLastCalledWith(
    'project',
    'CLAUDE.md',
    latest.expectedHash,
  );
});
