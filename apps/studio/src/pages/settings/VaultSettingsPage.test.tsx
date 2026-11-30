// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { VaultSettingsPage } from './VaultSettingsPage.tsx';

const services = vi.hoisted(() => ({
  vault: {
    state: vi.fn(),
    options: vi.fn(),
    preview: vi.fn(),
    download: vi.fn(),
  },
  repository: {
    listProjects: vi.fn(async () => []),
    list: vi.fn(async () => []),
    listSessions: vi.fn(async () => []),
    get: vi.fn(async () => null),
  },
  models: {
    profiles: vi.fn(async () => []),
    auth: vi.fn(async () => [] as unknown[]),
  },
}));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('../../locale.tsx', () => ({ useLocale: () => ({ locale: 'en', setLocale() {} }) }));
vi.mock('./SettingsPage.tsx', () => ({
  SettingsLayout: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsForm: vi.fn(),
  useSettingsTask: () => (action: () => Promise<unknown>) => action(),
}));

const state = {
  status: 'idle',
  id: null,
  s3Configured: true,
  domains: [
    { domain: 'application', available: true },
    { domain: 'providers', available: true },
    { domain: 'subagents', available: false },
    { domain: 'mcp', available: false },
  ],
};
const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  services.vault.state.mockImplementation(async () => state);
  services.vault.options.mockImplementation(async () => state);
  services.vault.preview.mockImplementation(async () => ({ previewId: 'p', entries: [] }));
  services.vault.download.mockImplementation(async () => ({ etag: 'e1', envelope: { v: 2 } }));
  services.models.auth.mockImplementation(async () => []);
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function show() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <VaultSettingsPage />
      </IntlProvider>,
    ),
  );
  return container;
}
const button = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent) === name,
  );
const checkbox = (within: ParentNode, name: string) =>
  within.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${name}"]`);
const setValue = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const password = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[type="password"]') as HTMLInputElement;
const restore = (container: HTMLElement) =>
  container.querySelector('section[aria-label="Restore settings"]') as HTMLElement;
const fileInput = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
async function choose(container: HTMLElement, name: string, body: string) {
  const input = fileInput(container);
  const file = new File([body], name, { type: 'application/json' });
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('chooses the encrypted file with a kit button and keeps the file input out of view', async () => {
  const container = await show();
  const input = fileInput(container);
  expect(input.hidden).toBe(true);
  expect(input.tabIndex).toBe(-1);
  expect(input.getAttribute('aria-label')).toBe('Encrypted settings file');
  expect(container.querySelectorAll('[aria-label="Encrypted settings file"]')).toHaveLength(1);
  const opened = vi.spyOn(input, 'click').mockImplementation(() => {});
  const chooser = button(restore(container), 'Choose file');
  expect(chooser).toBeDefined();
  await act(async () => chooser?.click());
  expect(opened).toHaveBeenCalledOnce();
});

it('shows the chosen file beside the button and clears it with the preview it fed', async () => {
  const container = await show();
  const preview = () => button(restore(container), 'Preview changes');
  await choose(container, 'corral-settings-vault.json', '{"v":1}');
  expect(restore(container).textContent).toContain('corral-settings-vault.json');
  expect(preview()?.disabled).toBe(true);
  await setValue(password(container), 'local test vault password');
  expect(preview()?.disabled).toBe(false);
  await act(async () => preview()?.click());
  expect(services.vault.preview).toHaveBeenCalledWith(
    expect.objectContaining({ envelope: { v: 1 }, password: 'local test vault password' }),
  );
  const clear = button(restore(container), 'Clear corral-settings-vault.json');
  expect(clear).toBeDefined();
  await act(async () => clear?.click());
  expect(restore(container).textContent).not.toContain('corral-settings-vault.json');
  expect(fileInput(container).value).toBe('');
  expect(preview()?.disabled).toBe(true);
  expect(button(restore(container), 'Apply selected (0)')).toBeUndefined();
});

it('keeps the file it read when the next one cannot be read', async () => {
  const container = await show();
  await choose(container, 'corral-settings-vault.json', '{"v":1}');
  await choose(container, 'broken.json', 'not json');
  expect(restore(container).textContent).not.toContain('broken.json');
  expect(restore(container).textContent).toContain('corral-settings-vault.json');
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

it('drops the file name when the remote settings replace the file', async () => {
  const container = await show();
  await choose(container, 'corral-settings-vault.json', '{"v":1}');
  await setValue(password(container), 'local test vault password');
  expect(restore(container).textContent).toContain('corral-settings-vault.json');
  await act(async () => button(container, 'Download remote settings')?.click());
  expect(services.vault.download).toHaveBeenCalledOnce();
  expect(restore(container).textContent).not.toContain('corral-settings-vault.json');
  expect(button(restore(container), 'Preview changes')?.disabled).toBe(false);
});

it('lists the settings to export, and the API keys, as one checkbox group each', async () => {
  services.models.auth.mockImplementation(async () => [
    { providerId: 'openai', name: 'OpenAI', method: 'api_key', source: 'corral' },
  ]);
  const container = await show();
  const scope = container.querySelector('section[aria-label="Settings to export"]') as HTMLElement;
  const groups = new Set(
    ['Application', 'Models and providers', 'Callable agents', 'MCP'].map((name) =>
      checkbox(scope, name)?.closest('[role="group"]'),
    ),
  );
  expect(groups.size).toBe(1);
  const [group] = groups;
  expect(group?.getAttribute('aria-label')).toBe('Settings to export');
  expect(group?.querySelectorAll('[role="checkbox"][aria-label]')).toHaveLength(4);
  const keys = checkbox(scope, 'OpenAI')?.closest('[role="group"]');
  expect(keys?.getAttribute('aria-label')).toBe('Include selected API keys');
});

it('names a choice that needs a binding plainly and says why once, beside the binding fields', async () => {
  const container = await show();
  expect(container.textContent).not.toContain('choose a local binding');
  const agents = checkbox(container, 'Callable agents');
  const mcp = checkbox(container, 'MCP');
  expect(agents?.getAttribute('aria-disabled')).toBe('true');
  const reason = document.getElementById(agents?.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe(messages.Vault.needsBinding);
  expect(mcp?.getAttribute('aria-describedby')).toBe(reason?.id);
  expect(checkbox(container, 'Application')?.hasAttribute('aria-describedby')).toBe(false);
  expect(container.textContent?.split(messages.Vault.needsBinding)).toHaveLength(2);
});

it('says nothing about bindings when every choice is available', async () => {
  services.vault.state.mockImplementation(async () => ({
    ...state,
    domains: state.domains.map((item) => ({ ...item, available: true })),
  }));
  const container = await show();
  expect(container.textContent).not.toContain(messages.Vault.needsBinding);
  expect(checkbox(container, 'MCP')?.hasAttribute('aria-describedby')).toBe(false);
});
