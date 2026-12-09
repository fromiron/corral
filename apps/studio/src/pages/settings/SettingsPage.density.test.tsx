// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { parsePreferences, preferences } from '../../workbench/preferences.ts';
import { SettingsPage } from './SettingsPage.tsx';

const setting = vi.hoisted(() => ({
  mode: 'off' as 'off' | 'notifications' | 'sound' | 'notifications-and-sound',
  revision: 0,
}));
const workspace = {
  runNotificationSettings: async () => ({ ...setting }),
  setRunNotificationMode: async (mode: typeof setting.mode, revision: number) => {
    expect(revision).toBe(setting.revision);
    setting.mode = mode;
    setting.revision++;
    return { ...setting };
  },
};
vi.mock('../../services.tsx', () => ({
  useServices: () => ({ mode: 'browser', workspaces: workspace }),
}));
vi.mock('../../CommandPalette.tsx', () => ({ ShortcutTable: () => null }));
vi.mock('../FilesViews.tsx', () => ({ WorkFolderSection: () => null }));
vi.mock('./ProjectToolSettings.tsx', () => ({ WorkspaceToolSettings: () => null }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@corral/react/components', async (original) => ({
  ...(await original<typeof import('@corral/react/components')>()),
  Select: ({
    label,
    options,
    value,
    onValueChange,
  }: {
    label: string;
    options: { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  preferences.setState(parsePreferences(null));
});

it('General offers the interface density and saves the choice', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <SettingsPage section="general" />
        </IntlProvider>,
      ),
    );
    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Interface density"]',
    );
    expect(select).not.toBeNull();
    expect([...(select?.options ?? [])].map((option) => option.textContent)).toEqual([
      'Default',
      'Compact',
    ]);
    expect(select?.value).toBe('default');
    await act(async () => {
      if (!select) return;
      select.value = 'compact';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(preferences.getState().density).toBe('compact');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('saves completion modes from one General row and keeps the previous choice on denied or unsupported notifications', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('isSecureContext', true);
  let permission: NotificationPermission = 'denied';
  const request = vi.fn(async () => permission);
  vi.stubGlobal(
    'Notification',
    class {
      static permission: NotificationPermission = 'default';
      static requestPermission = request;
    },
  );
  setting.mode = 'off';
  setting.revision = 0;
  const container = document.createElement('div'),
    root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <SettingsPage section="general" />
        </IntlProvider>,
      ),
    );
    const control = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Run completion alerts"]',
    );
    expect(control).not.toBeNull();
    expect([...control!.options].map((o) => o.text)).toEqual([
      'Off',
      'Notifications only',
      'Sound only',
      'Notifications and sound',
    ]);
    const select = async (mode: string) =>
      act(async () => {
        control!.value = mode;
        control!.dispatchEvent(new Event('change', { bubbles: true }));
      });
    expect(control!.value).toBe('off');
    await select('sound');
    expect(setting.mode).toBe('sound');
    expect(request).not.toHaveBeenCalled();
    await select('notifications');
    expect(control!.value).toBe('sound');
    expect(container.textContent).toContain('Allow notifications in browser settings.');
    permission = 'granted';
    await select('notifications-and-sound');
    expect(setting.mode).toBe('notifications-and-sound');
    expect(container.textContent).not.toContain('Allow notifications in browser settings.');
    await select('off');
    vi.stubGlobal('Notification', undefined);
    await select('notifications');
    expect(control!.value).toBe('off');
    expect(container.textContent).toContain(
      'Notifications are unavailable here. Sound only is available.',
    );
    await select('sound');
    expect(setting.mode).toBe('sound');
    expect(container.textContent).not.toContain('Notifications are unavailable here.');
  } finally {
    await act(async () => root.unmount());
  }
});
