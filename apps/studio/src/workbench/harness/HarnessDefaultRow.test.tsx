// @vitest-environment jsdom
import type { HarnessApi } from '@corral/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HarnessDefaultRow } from './HarnessDefaultRow.tsx';

const fixture = vi.hoisted(() => ({ api: {} as HarnessApi, text: (key: string) => key }));
vi.mock('use-intl', () => ({ useTranslations: () => fixture.text }));
vi.mock('../../services.tsx', () => ({ useServices: () => ({ harnesses: fixture.api }) }));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/library/harness' }) }),
}));
vi.mock('../SettingsLifecycle.tsx', () => ({
  useSettingsForm: () => {},
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));
vi.mock('@tanstack/react-router', () => ({ Link: () => null }));
vi.mock('@corral/react/components', () => ({
  Button: ({
    children,
    render: _render,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { render?: unknown }) => (
    <button {...props}>{children}</button>
  ),
  Select: ({
    options,
    value,
    onValueChange,
  }: {
    options: { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select value={value} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

it.each([1, 2])(
  'keeps the name and selection of pinned r%s after the next revision is saved and reloaded',
  async (revision) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const binding = { profileId: 'harness_named', revision };
    const profile = vi.fn(async () => ({ ...binding, name: `Original ${revision}` }));
    const setDefault = vi.fn();
    fixture.api = {
      default: async () => ({ scope: 'project', scopeId: 'project', revision: 4, binding }),
      profileManagement: async () => [
        { ...binding, revision: revision + 1, name: 'Latest', archivedAt: null },
      ],
      profile,
      setDefault,
    } as unknown as HarnessApi;
    for (let reload = 0; reload < 2; reload++) {
      const container = document.createElement('div');
      const root = createRoot(container);
      await act(async () => root.render(<HarnessDefaultRow projectId="project" />));
      const select = container.querySelector('select')!;
      expect(select.value).toBe(`harness_named:${revision}`);
      expect(select.selectedOptions[0]?.textContent).toBe(`Original ${revision} · r${revision}`);
      await act(async () => root.unmount());
    }
    expect(profile).toHaveBeenCalledWith(binding);
    expect(setDefault).not.toHaveBeenCalled();
  },
);

it('saves the chosen Harness for the project and puts the old one back when saving fails', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const empty = { scope: 'project', scopeId: 'project', revision: 1, binding: null };
  const binding = { profileId: 'writer', revision: 2 };
  const setDefault = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ...empty, revision: 2, binding });
  fixture.api = {
    default: async () => empty,
    profileManagement: async () => [{ ...binding, name: 'Writer', archivedAt: null }],
    setDefault,
  } as unknown as HarnessApi;
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<HarnessDefaultRow projectId="project" />));
  const select = container.querySelector('select')!;
  const choose = () =>
    act(async () => {
      select.value = 'writer:2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  document.body.append(container);
  await choose();
  expect(select.value).toBe('');
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await choose();
  expect(setDefault).toHaveBeenLastCalledWith(empty, binding);
  expect(select.value).toBe('writer:2');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => root.unmount());
  container.remove();
});
