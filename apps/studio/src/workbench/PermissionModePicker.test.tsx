// @vitest-environment jsdom
import type { PermissionMode } from '@corral/contracts';
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { ConversationPermission } from './conversationPermission.ts';
import { PermissionChip, PermissionModePicker } from './PermissionModePicker.tsx';

const words = messages.Composer.permissionMode;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function shown(control: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        {control}
      </IntlProvider>,
    ),
  );
  const chip = container.querySelector<HTMLElement>('[role="combobox"]');
  if (!chip) throw new Error('no permission chip');
  return chip;
}

const picker = (
  value: PermissionMode | undefined,
  variant: 'field' | 'chip' = 'chip',
  onChange: (mode: PermissionMode | undefined) => void = () => {},
) => shown(<PermissionModePicker variant={variant} value={value} onChange={onChange} />);

async function open(chip: HTMLElement) {
  await vi.waitFor(
    () => {
      expect(chip.getAttribute('aria-expanded')).not.toBe('true');
      expect(document.querySelector('[role="listbox"]:not([data-closed])')).toBeNull();
    },
    { timeout: 10000 },
  );
  await act(async () => {
    chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    chip.click();
  });
  return vi.waitFor(
    () => {
      expect(chip.getAttribute('aria-expanded')).toBe('true');
      const rows = [
        ...document.querySelectorAll<HTMLElement>(
          '[role="listbox"]:not([data-closed]) [data-value]',
        ),
      ];
      expect(rows.length).toBeGreaterThan(0);
      return rows;
    },
    { timeout: 10000 },
  );
}

async function pick(chip: HTMLElement, value: string) {
  const row = (await open(chip)).find((item) => item.getAttribute('data-value') === value);
  if (!row) throw new Error(`no row ${value}`);
  await act(async () => row.click());
}

// features/composer-flow.md "화면 틀": only a default may give its name up for a mark on a narrow
// composer; a mode the person chose keeps its name at every width.
it('an unchosen request reads Default and carries the mark it folds to', async () => {
  const chip = await picker(undefined);
  expect(chip.getAttribute('aria-label')).toBe('Permissions for next request');
  expect(chip.textContent).toContain(words.default);
  expect(chip.querySelector('[data-policy-mark]')).not.toBeNull();
  expect(chip.hasAttribute('data-folds')).toBe(true);
});

it.each(['legacy', 'ask', 'accept_edits', 'accept_checks', 'auto'] as const)(
  'a chosen mode (%s) has no mark to fold to',
  async (mode) => {
    const chip = await picker(mode);
    expect(chip.querySelector('[data-policy-mark]')).toBeNull();
    expect(chip.hasAttribute('data-folds')).toBe(false);
    expect(chip.textContent).toContain(words[mode]);
  },
);

it('keeps the default visible and labels the permission field', async () => {
  const field = await picker(undefined, 'field');
  expect(field.getAttribute('aria-label')).toBe('Permissions');
  expect(field.hasAttribute('data-folds')).toBe(false);
});

it('sets Default apart from the five modes, which stay one group', async () => {
  const chip = await picker('ask');
  await open(chip);
  const rows = [
    ...document.querySelectorAll('[role="listbox"] :is([role="separator"], [data-value])'),
  ];
  expect(rows.map((row) => row.getAttribute('data-value') ?? '—')).toEqual([
    'default',
    '—',
    'legacy',
    'ask',
    'accept_edits',
    'accept_checks',
    'auto',
  ]);
});

it('sends the default policy by its name and Default as no choice', async () => {
  const chosen = vi.fn();
  const chip = await picker('ask', 'chip', chosen);
  await pick(chip, 'legacy');
  expect(chosen).toHaveBeenLastCalledWith('legacy');
  await pick(chip, 'default');
  expect(chosen).toHaveBeenLastCalledWith(undefined);
});

function permission(given: Partial<ConversationPermission> = {}): ConversationPermission {
  return {
    sessionId: 'session',
    default: { mode: 'auto', source: 'project' },
    effective: { mode: 'auto', source: 'project' },
    mode: 'auto',
    chosen: false,
    saving: false,
    unread: false,
    failed: false,
    retry: vi.fn(),
    dismissFailure: vi.fn(),
    reload: vi.fn(async () => {}),
    choose: vi.fn(),
    remembered: vi.fn(async () => null),
    ...given,
  };
}

const conversationChip = (
  value: ConversationPermission,
  grants: { count?: number; onOpen?: () => void } | null = {},
) =>
  shown(
    <PermissionChip
      permission={value}
      grantCount={grants?.count ?? 0}
      onOpen={() => {}}
      {...(grants ? { onOpenGrants: grants.onOpen ?? (() => {}) } : {})}
      projectId="project"
      harnesses={null}
    />,
  );

// features/permission-surface.md "권한 칩".
it('a conversation following the default names the mode that applies and where it comes from', async () => {
  const chip = await conversationChip(permission());
  expect(chip.getAttribute('aria-label')).toBe('Permissions in this conversation');
  expect(chip.textContent).toContain(words.auto);
  expect(chip.textContent).not.toContain(words.default);
  expect(chip.hasAttribute('data-folds')).toBe(true);
  const rows = await open(chip);
  const followed = rows.find((row) => row.getAttribute('data-value') === 'default');
  expect(followed?.getAttribute('aria-selected')).toBe('true');
  expect(followed?.textContent).toBe(`Follow defaults${words.auto} · ${words.source.project}`);
});

it('the Follow defaults row says what the defaults give even while a mode is chosen', async () => {
  const chip = await conversationChip(
    permission({ effective: { mode: 'ask', source: 'conversation' }, mode: 'ask', chosen: true }),
  );
  const followed = (await open(chip)).find((row) => row.getAttribute('data-value') === 'default');
  expect(followed?.getAttribute('aria-selected')).not.toBe('true');
  expect(followed?.textContent).toBe(`Follow defaults${words.auto} · ${words.source.project}`);
});

it('a conversation with a chosen mode keeps its name, and Default clears the choice', async () => {
  const value = permission({
    effective: { mode: 'ask', source: 'conversation' },
    mode: 'ask',
    chosen: true,
  });
  const chip = await conversationChip(value);
  expect(chip.textContent).toContain(words.ask);
  expect(chip.hasAttribute('data-folds')).toBe(false);
  await pick(chip, 'default');
  expect(value.choose).toHaveBeenLastCalledWith(null);
  await pick(chip, 'legacy');
  expect(value.choose).toHaveBeenLastCalledWith('legacy');
});

it('reaches what the conversation allowed from its menu without changing the mode', async () => {
  const value = permission();
  const onOpen = vi.fn();
  const chip = await conversationChip(value, { count: 2, onOpen });
  const rows = await open(chip);
  expect(rows.at(-1)?.textContent).toContain(`${words.grants}2`);
  await act(async () => rows.at(-1)?.click());
  expect(onOpen).toHaveBeenCalledOnce();
  expect(value.choose).not.toHaveBeenCalled();
});

it('has no list of allowances where there is no server to hold one', async () => {
  const rows = await open(await conversationChip(permission(), null));
  expect(rows.map((row) => row.getAttribute('data-value'))).not.toContain('grants');
});

it('a setting that could not be read names no mode and offers to read it again', async () => {
  const value = permission({ effective: null, mode: null, unread: true });
  const chip = await conversationChip(value);
  expect(chip.textContent).toContain(words.fieldLabel);
  const rows = await open(chip);
  expect(rows.map((row) => row.getAttribute('data-value'))).toEqual(['reload']);
  expect(rows[0]?.textContent).toContain(words.unread);
  await act(async () => rows[0]?.click());
  expect(value.reload).toHaveBeenCalledOnce();
  expect(value.choose).not.toHaveBeenCalled();
});
