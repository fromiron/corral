// @vitest-environment jsdom
import {
  DEFAULT_WORKTREE_CLEANUP,
  type WorktreeCandidate,
  type WorktreeCleanupReceipt,
  type WorktreeCleanupRules,
} from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsPage } from './SettingsPage.tsx';
import { WorktreeReclaimSettings } from './WorktreeReclaimSettings.tsx';

vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    mode: 'server',
    workspaces: { worktreeCandidates: async () => candidates },
    repository: { listSessions: async () => [{ sessionId: 's', title: 'Alpha' }] },
  }),
}));
vi.mock('../../CommandPalette.tsx', () => ({ ShortcutTable: () => null }));
vi.mock('./PermissionDefaults.tsx', () => ({ PermissionDefaults: () => null }));
vi.mock('./AppearanceSettings.tsx', () => ({ AppearanceSettings: () => null }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children, params }: { children: ReactNode; params: { sessionId: string } }) => (
    <a href={'/sessions/' + params.sessionId}>{children}</a>
  ),
}));
let candidates: WorktreeCandidate[], history: WorktreeCleanupReceipt[], rules: WorktreeCleanupRules;
let removeResult: 'removed' | 'kept' | 'lost' | 'stale', refuseSave: boolean;
let revision: number;
let writes: WorktreeCleanupRules[], attempts: { commandId: string; copyGeneration: number }[];
const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => {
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
  Element.prototype.getAnimations ??= () => [];
  candidates = [
    {
      title: 'Alpha',
      sessionId: 's',
      copyGeneration: 4,
      branch: 'work/alpha',
      status: 'reclaimable',
      reasons: [],
    },
    {
      title: 'Protected child',
      sessionId: 'child',
      copyGeneration: 2,
      branch: 'child',
      status: 'protected',
      reasons: [{ kind: 'retained_checkpoint', count: 1 }],
    },
  ];
  history = [];
  rules = { ...DEFAULT_WORKTREE_CLEANUP };
  revision = 1;
  writes = [];
  attempts = [];
  removeResult = 'removed';
  refuseSave = false;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (path === '/api/v1/settings/worktree-cleanup') {
      if (init.method === 'PUT') {
        const payload = JSON.parse(String(init.body));
        writes.push(payload.rules);
        if (refuseSave || payload.revision !== String(revision))
          return Response.json(
            { error: { code: 'REVISION_CONFLICT', message: 'changed' } },
            { status: 409 },
          );
        rules = payload.rules;
        revision++;
      }
      return Response.json({ rules, revision: String(revision) });
    }
    if (path.endsWith('/worktree-cleanup/receipts')) return Response.json(history);
    if (init.method === 'POST' && path.endsWith('/worktree-candidates/s/remove')) {
      const body = JSON.parse(String(init.body));
      attempts.push(body);
      const prior = history.find((record) => record.commandId === body.commandId);
      if (prior) return Response.json(prior);
      if (removeResult === 'stale')
        return Response.json(
          { error: { code: 'REVISION_CONFLICT', message: 'changed' } },
          { status: 409 },
        );
      const receipt: WorktreeCleanupReceipt = {
        ...body,
        projectId: 'p',
        sessionId: 's',
        trigger: 'manual',
        rule: 'candidate',
        outcome: removeResult === 'kept' ? 'kept' : 'removed',
        recordedAt: '2026-01-01T12:00:00Z',
        reasons: removeResult === 'kept' ? [{ kind: 'active_run', count: 1 }] : [],
      };
      history = [receipt, ...history];
      if (receipt.outcome === 'removed') candidates = candidates.filter((c) => c.sessionId !== 's');
      if (removeResult === 'lost') throw new TypeError('response lost after deletion');
      return Response.json(receipt);
    }
    throw new Error('Unknown request ' + path);
  });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});
async function mount(content: ReactNode) {
  const div = document.createElement('div');
  document.body.append(div);
  const root = createRoot(div);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    div.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        {content}
      </IntlProvider>,
    ),
  );
  return div;
}
function button(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  );
}
function card(label: string, scope: ParentNode = document) {
  return scope.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${label}"]`);
}
async function click(el: HTMLElement | undefined | null) {
  expect(el).toBeTruthy();
  await act(async () => el?.click());
}
const list = () => mount(<WorktreeReclaimSettings projectId="p" />);
const modal = () => document.querySelector<HTMLElement>('[role="alertdialog"],[role="dialog"]');

it('saves independent cleanup cards in General, and writes a period only once one is chosen', async () => {
  const view = await mount(<SettingsPage section="general" />);
  const scope = view.querySelector('[role="group"][aria-label="Automatic worktree cleanup"]');
  if (!scope) throw new Error('No cleanup cards');
  const deleted = card('When a conversation is deleted', scope);
  expect(deleted?.getAttribute('aria-checked')).toBe('false');
  await click(deleted);
  await click(card('After inactivity', scope));
  await click(card('After inactivity', scope));
  expect(button('After inactivity duration', view)).toBeUndefined();
  await click(card('After inactivity', scope));
  expect(writes).toHaveLength(1);
  await click(button('After inactivity duration', view));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
      (row) => row.textContent === '90 days' || row.getAttribute('aria-label') === '90 days',
    ),
  );
  expect(writes).toEqual([
    { ...DEFAULT_WORKTREE_CLEANUP, worktreeOnDelete: true },
    { ...DEFAULT_WORKTREE_CLEANUP, worktreeOnDelete: true, worktreeAfterDays: 90 },
  ]);
  expect(card('When a conversation is deleted', view)?.getAttribute('aria-checked')).toBe('true');
  await click(card('After inactivity', view));
  expect(rules.worktreeAfterDays).toBeNull();
  refuseSave = true;
  rules = { ...rules, worktreeOnMerge: true };
  revision++;
  await click(card('When unchanged', view));
  expect(view.textContent).toContain('Settings changed. Choose again.');
  expect(card('When its PR is merged', view)?.getAttribute('aria-checked')).toBe('true');
});
it('confirms one visible generation, retries a lost response with the same command, and shows its recorded outcome', async () => {
  const view = await list();
  expect(view.textContent).toContain('1 retained file checkpoint');
  const alpha = [...view.querySelectorAll('li')].find((row) => row.textContent?.includes('Alpha'));
  const child = [...view.querySelectorAll('li')].find((row) =>
    row.textContent?.includes('Protected child'),
  );
  expect(button('Remove', child)).toBeUndefined();
  await click(button('Remove', alpha));
  expect(modal()?.textContent).toContain('work/alpha');
  expect(modal()?.textContent).toMatch(/ignored files/i);
  await click(button('Cancel', modal() ?? document));
  expect(modal()).toBeNull();
  expect(attempts).toHaveLength(0);
  await click(button('Remove', alpha));
  removeResult = 'lost';
  await click(button('Remove worktree', modal() ?? document));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(candidates.map((c) => c.sessionId)).not.toContain('s');
  removeResult = 'removed';
  await click(button('Retry', modal() ?? document));
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0]?.copyGeneration).toBe(4);
  expect(history).toHaveLength(1);
  await click(
    view.querySelector<HTMLElement>('[role="tab"][aria-label="Cleanup history"]') ??
      button('Cleanup history', view),
  );
  expect(view.textContent).toContain('Removed');
  expect(view.textContent).toContain('Manual removal');
});

it.each([
  ['After inactivity', 'worktreeAfterDays', 1, 3650],
  ['After a conversation is settled', 'worktreeSettledAfterDays', 0, 0],
] as const)(
  'saves a custom period for %s only on Apply, within its range',
  async (name, rule, min, days) => {
    const view = await mount(<SettingsPage section="general" />);
    const label = `${name} duration`;
    expect(button(label, view)).toBeUndefined();
    await click(card(name, view));
    expect(rules[rule]).toBeNull();
    expect(writes).toHaveLength(0);
    const choose = async (option: string) => {
      await click(button(label, view));
      await click(
        [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
          (row) => row.textContent === option || row.getAttribute('aria-label') === option,
        ),
      );
    };
    await choose('30 days');
    expect(rules[rule]).toBe(30);
    await choose('Custom');
    const field = view.querySelector<HTMLInputElement>(
      `input[aria-label="Custom days for ${name}"]`,
    );
    expect(field).toBeInstanceOf(HTMLInputElement);
    const enter = async (value: number) =>
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          field,
          String(value),
        );
        field?.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await enter(min - 1);
    expect(button('Apply', view)?.disabled).toBe(true);
    await enter(days);
    expect(writes).toHaveLength(1);
    await click(button('Apply', view));
    expect(rules[rule]).toBe(days);
    await click(card(name, view));
    expect(button(label, view)).toBeUndefined();
  },
);

it('shows one empty title per list and names the recorded automatic rule without a present-day duration', async () => {
  candidates = [];
  const view = await list();
  expect(view.querySelector('[data-slot=empty-view]')?.textContent).toBe('No worktree candidates');
  await click(button('Cleanup history', view));
  expect(view.querySelector('[data-slot=empty-view]')?.textContent).toBe('No cleanup history');
  history = [
    {
      projectId: 'p',
      sessionId: 's',
      copyGeneration: 1,
      commandId: 'auto',
      trigger: 'automatic',
      rule: 'inactive',
      outcome: 'removed',
      reasons: [],
      recordedAt: '2026-02-13T12:00:00Z',
    },
  ];
  rules.worktreeAfterDays = 90;
  await click(button('Refresh', view));
  expect(view.textContent).toContain('Inactivity');
  expect(view.textContent).not.toMatch(/90 days/);
  expect(view.querySelector('time')?.dateTime).toBe('2026-02-13T12:00:00Z');
});
it('shows kept reasons after the final check and asks again after a replaced generation', async () => {
  const view = await list();
  await click(button('Remove', view));
  removeResult = 'kept';
  await click(button('Remove worktree', modal() ?? document));
  expect(view.textContent).toContain('Kept');
  expect(view.textContent).toContain('1 unfinished Run');
  await click(button('Remove', view));
  removeResult = 'stale';
  candidates = candidates.map((c) => (c.sessionId === 's' ? { ...c, copyGeneration: 5 } : c));
  await click(button('Remove worktree', modal() ?? document));
  expect(modal()).toBeNull();
  expect(view.textContent).toContain(
    'The worktree changed. Confirm the new worktree to remove it.',
  );
  await click(button('Remove', view));
  removeResult = 'removed';
  await click(button('Remove worktree', modal() ?? document));
  expect(attempts.map((a) => a.copyGeneration)).toEqual([4, 4, 5]);
  expect(new Set(attempts.map((a) => a.commandId)).size).toBe(3);
});
