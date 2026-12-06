// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { PullRequestImagesConfig, PullRequestImagesInspection } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { ProjectAutomationClient } from '../../workbench/automation.ts';
import { PullRequestImagesSettings } from './PullRequestImagesSettings.tsx';

// docs/specs/features/pull-requests.md, "캡처 게시": the project setting that chooses where a
// pull request's capture pairs go, and what checking that destination found.

const services = vi.hoisted(() => ({ automation: undefined as unknown }));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
  useSettingsForm: () => async () => true,
}));
vi.mock('@corral/react/components', async (original) => ({
  ...(await original<typeof import('@corral/react/components')>()),
  Select: ({
    label,
    options,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    options: { value: string; label: string }[];
    value: string;
    disabled?: boolean;
    onValueChange: (value: string) => void;
  }) => (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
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

Element.prototype.getAnimations ??= () => [];

const SAME: PullRequestImagesConfig = { mode: 'same_repo_branch', branch: 'corral-proof-assets' };
const inspection = (
  extra: Partial<PullRequestImagesInspection> = {},
): PullRequestImagesInspection => ({
  config: SAME,
  resolvedRepository: 'acme/widgets',
  branch: 'corral-proof-assets',
  visibility: 'public',
  canPush: true,
  branchState: 'absent',
  errorReason: null,
  ...extra,
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function mount(
  config: PullRequestImagesConfig,
  automation: Partial<ProjectAutomationClient> = {},
  originRepository: string | null = 'acme/widgets',
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const prImages = vi.fn(async () => ({ config, originRepository }));
  services.automation = { prImages, ...automation };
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
        <PullRequestImagesSettings projectId="project" />
      </IntlProvider>,
    );
  });
  await act(async () => {});
  const select = () => container.querySelector<HTMLSelectElement>('select');
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(`input[name="pr-images-${name}"]`);
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    );
  const status = () =>
    [...container.querySelectorAll('[role="status"] p')].map((line) => ({
      text: line.textContent,
      refusal: line.classList.contains('text-danger'),
    }));
  const alert = () => container.querySelector('[role="alert"]')?.textContent ?? '';
  const choose = async (mode: string) => {
    const node = select() as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(node, mode);
      node.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  const type = async (name: string, value: string) => {
    const node = input(name) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(node, value);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const click = async (label: string) => {
    await act(async () => button(label)?.click());
    await act(async () => {});
  };
  return { container, prImages, select, input, button, status, alert, choose, type, click };
}

it('shows nothing for a project whose origin is not on GitHub', async () => {
  const f = await mount({ mode: 'off' }, {}, null);
  expect(f.prImages).toHaveBeenCalledWith('project');
  expect(f.container.textContent).toBe('');
});

it('offers the three destinations and asks for nothing while captures stay off', async () => {
  const f = await mount({ mode: 'off' });
  expect(f.container.textContent).toContain('Captures in pull requests');
  expect([...(f.select()?.options ?? [])].map((option) => option.textContent)).toEqual([
    'Not uploaded',
    'A branch of this GitHub repository',
    'Another GitHub repository',
  ]);
  expect(f.select()?.value).toBe('off');
  expect(f.input('branch')).toBeNull();
  expect(f.button('Save')).toBeUndefined();
});

it('saves a branch of this repository and shows what the check found', async () => {
  const savePrImages = vi.fn(async (_projectId: string, config: PullRequestImagesConfig) => ({
    config,
    inspection: inspection(),
  }));
  const f = await mount({ mode: 'off' }, { savePrImages });
  await f.choose('same_repo_branch');
  expect(f.input('branch')?.value).toBe('corral-proof-assets');
  expect(f.input('repository')).toBeNull();
  expect(f.button('Check again')).toBeUndefined();
  await f.click('Save');
  expect(savePrImages).toHaveBeenCalledWith('project', SAME);
  expect(f.container.textContent).toContain('acme/widgets · corral-proof-assets');
  expect(f.status()).toEqual([
    {
      text: 'Public repository. Anyone can open captures uploaded here. Corral makes the branch corral-proof-assets on the first upload.',
      refusal: false,
    },
  ]);
  expect(f.button('Save')?.disabled).toBe(true);
  expect(f.button('Check again')).toBeDefined();
});

it('saves another repository with its branch and reads a private, ready destination', async () => {
  const dedicated: PullRequestImagesConfig = {
    mode: 'dedicated_repo',
    repository: 'acme/assets',
    branch: 'captures',
  };
  const savePrImages = vi.fn(async () => ({
    config: dedicated,
    inspection: inspection({
      config: dedicated,
      resolvedRepository: 'acme/assets',
      branch: 'captures',
      visibility: 'private',
      branchState: 'marker_verified',
    }),
  }));
  const f = await mount({ mode: 'off' }, { savePrImages });
  await f.choose('dedicated_repo');
  expect(f.input('repository')?.placeholder).toBe('owner/name or a GitHub URL');
  expect(f.button('Save')?.disabled).toBe(true);
  await f.type('repository', 'https://github.com/acme/assets');
  await f.type('branch', 'captures');
  await f.click('Save');
  expect(savePrImages).toHaveBeenCalledWith('project', {
    mode: 'dedicated_repo',
    repository: 'https://github.com/acme/assets',
    branch: 'captures',
  });
  expect(f.input('repository')?.value).toBe('acme/assets');
  expect(f.status()).toEqual([
    {
      text: "Private repository. People who can read it can open the captures. captures is Corral's capture branch, ready for uploads.",
      refusal: false,
    },
  ]);
});

it('refuses a branch name Git does not accept before saving', async () => {
  const savePrImages = vi.fn();
  const f = await mount(SAME, { savePrImages });
  await f.type('branch', 'bad..name');
  expect(f.input('branch')?.getAttribute('aria-invalid')).toBe('true');
  expect(f.container.textContent).toContain('Git does not accept this branch name.');
  expect(f.button('Save')?.disabled).toBe(true);
  expect(f.button('Check again')).toBeUndefined();
});

it('saves off at once when captures are switched off', async () => {
  const savePrImages = vi.fn(async () => ({
    config: { mode: 'off' as const },
    inspection: inspection({ config: { mode: 'off' }, branch: null, errorReason: null }),
  }));
  const f = await mount(SAME, { savePrImages });
  await f.choose('off');
  await act(async () => {});
  expect(savePrImages).toHaveBeenCalledWith('project', { mode: 'off' });
  expect(f.select()?.value).toBe('off');
  expect(f.input('branch')).toBeNull();
  expect(f.alert()).toBe('');
});

it.each([
  [
    'an unmarked branch',
    inspection({ branchState: 'unmarked_conflict', errorReason: 'unmarked_conflict' }),
    'Public repository. Anyone can open captures uploaded here.',
    'corral-proof-assets already holds other files. Choose a branch Corral can keep for captures.',
  ],
  [
    'an empty repository',
    inspection({ visibility: 'private', branchState: 'empty_repo', errorReason: 'empty_repo' }),
    'Private repository. People who can read it can open the captures.',
    'The repository has no commits yet. Captures can be uploaded after its first commit.',
  ],
  [
    'a sign-in without push permission',
    inspection({ canPush: false, branchState: 'unknown', errorReason: 'no_push_permission' }),
    'Public repository. Anyone can open captures uploaded here.',
    'This GitHub sign-in cannot push to the repository.',
  ],
  [
    'an untrusted project',
    inspection({
      visibility: null,
      canPush: null,
      branchState: 'unknown',
      errorReason: 'untrusted_project',
    }),
    null,
    'Trust the project source folder to upload captures.',
  ],
])('checks again and reports %s apart from the visibility', async (_name, found, fact, refusal) => {
  const checkPrImages = vi.fn(async () => ({ config: SAME, inspection: found }));
  const f = await mount(SAME, { checkPrImages });
  await f.click('Check again');
  expect(checkPrImages).toHaveBeenCalledWith('project');
  expect(f.status()).toEqual([
    ...(fact ? [{ text: fact, refusal: false }] : []),
    { text: refusal, refusal: true },
  ]);
});

it('names a repository that is not on GitHub instead of the server message', async () => {
  const savePrImages = vi.fn(async () => {
    throw new ApiError(400, 'SCHEMA_INVALID', 'not_github', { reason: 'not_github' });
  });
  const f = await mount({ mode: 'off' }, { savePrImages });
  await f.choose('dedicated_repo');
  await f.type('repository', 'gitlab.com/acme/assets');
  await f.click('Save');
  expect(f.alert()).toBe('Enter a GitHub repository as owner/name or its URL.');
  expect(f.input('repository')?.value).toBe('gitlab.com/acme/assets');
});
