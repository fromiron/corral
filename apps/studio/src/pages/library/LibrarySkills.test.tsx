// @vitest-environment jsdom
import type { HarnessEntryView, PackageView } from '@corral/contracts';
import { BUILTIN_SKILLS } from '@corral/core';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };

import { libraryLink, SettingsNavigationContext } from '../../workbench/navigation.ts';
import { LibrarySkills } from './LibrarySkills.tsx';

const api = {
  entries: vi.fn<() => Promise<HarnessEntryView[]>>(),
  packages: vi.fn<() => Promise<PackageView[]>>(),
  trust: vi.fn(async () => {}),
  profileManagement: vi.fn(async () => []),
  resource: vi.fn(async () => ({ files: [] })),
  readEntry: vi.fn(async () => ({
    content: '---\nname: inspect\n---\nRead the evidence.',
    hook: null,
  })),
};
function projectServices() {
  return {
    transport: {},
    harnesses: api as typeof api | null,
  };
}
let services: ReturnType<typeof projectServices>;
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsTask: () => (task: () => Promise<unknown>) => task(),
}));
vi.mock('../../workbench/harness/SkillQualityPanel.tsx', () => ({ SkillQualityPanel: () => null }));
const fixture = (name: string, resourceHash: string, changes: Partial<HarnessEntryView> = {}) =>
  ({
    kind: 'skill',
    name,
    entry: `skills/${name}/SKILL.md`,
    resourceHash,
    description: `For ${name}`,
    profiles: [],
    successor: null,
    archivedAt: null,
    managementRevision: 1,
    resource: {
      hash: resourceHash,
      trustedAt: null,
      name: 'language-pack',
      sourceKind: 'local',
      sourceLabel: '/home/private/source',
      fileCount: 2,
    },
    ...changes,
  }) as HarnessEntryView;
const projectPackage = (hash: string, status: PackageView['status']) =>
  ({ resource: { hash }, status }) as PackageView;

const cleanups: (() => void)[] = [];
beforeEach(() => {
  services = projectServices();
  policyLink.mockClear();
  api.entries.mockResolvedValue([]);
  api.packages.mockResolvedValue([]);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  for (const dispose of cleanups.splice(0)) act(dispose);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const policyLink = vi.fn((_section: string, projectId?: string, item?: string) =>
  libraryLink('harness', projectId ? { project: projectId } : {}, item),
);
async function show(projectId?: string) {
  const host = document.createElement('div');
  const toolbar = document.createElement('div');
  const page = document.createElement('div');
  host.append(toolbar, page);
  document.body.append(host);
  const root = createRoot(page);
  cleanups.push(() => {
    root.unmount();
    host.remove();
  });
  const rootRoute = createRootRoute();
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <SettingsNavigationContext.Provider
        value={{
          projects: [],
          ...(projectId ? { projectId } : {}),
          returnTo: '/',
          search: {},
          link: policyLink,
        }}
      >
        <LibrarySkills toolbar={toolbar} />
      </SettingsNavigationContext.Provider>
    ),
  });
  const harness = createRoute({ getParentRoute: () => rootRoute, path: '/library/harness' });
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, harness]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RouterProvider router={router} />
      </IntlProvider>,
    );
    await router.load();
  });
  return host;
}
const itemOf = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[data-library-item]')].find((item) =>
    item.textContent?.startsWith(name),
  );
const shelves = (host: HTMLElement) =>
  [...host.querySelectorAll('section:has([data-library-item])')].map((shelf) => [
    shelf.getAttribute('aria-label'),
    ...[...shelf.querySelectorAll('[data-library-item]')].map((item) => item.textContent),
  ]);
const listed = (host: HTMLElement) =>
  [...host.querySelectorAll('[data-library-item]')].map((item) => item.textContent);
const chosen = (host: HTMLElement) => host.querySelector('aside h2')?.textContent;
const choose = async (host: HTMLElement, name: string) => {
  const item = itemOf(host, name);
  if (!item) throw new Error(`Missing skill: ${name}`);
  await act(async () => item.click());
};
const click = async (host: HTMLElement, label: string) => {
  const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => button.click());
};
it('lists each skill in a package and hides archived entries until requested, with exactly one state on each', async () => {
  const newer = fixture('Newer', 'new');
  newer.resource.trustedAt = 'now';
  const older = fixture('Older', 'old', { successor: newer });
  older.resource.trustedAt = 'now';
  api.entries.mockResolvedValue([
    ...['Alpha', 'Beta', 'Gamma'].map((n) => fixture(n, 'multi', { successor: newer })),
    fixture('Off', 'off', { successor: newer }),
    fixture('Archived', 'off', { archivedAt: 'now', successor: newer }),
    older,
    newer,
  ]);
  api.packages.mockResolvedValue([
    projectPackage('multi', 'enabled'),
    projectPackage('off', 'disabled'),
    projectPackage('old', 'enabled'),
    projectPackage('new', 'enabled'),
  ]);
  const host = await show();
  expect(listed(host)).toEqual([
    ...['Alpha', 'Beta', 'Gamma'].map((n) => `${n}Needs trustFor ${n}`),
    'OffDisabledFor Off',
    'OlderNew version availableFor Older',
    'NewerFor Newer',
  ]);
  await act(async () => host.querySelector<HTMLElement>('[role="switch"]')?.click());
  expect(listed(host)).toContain('ArchivedArchivedFor Archived');
});
it('walks a successor chain in order, renders the chosen version and its execution policies', async () => {
  const last = fixture('Third', '3');
  const middle = fixture('Second', '2', {
    successor: last,
    profiles: [{ name: 'Review policy', profileId: 'p', revision: 2 }],
  });
  api.entries.mockResolvedValue([middle, last, fixture('First', '1', { successor: middle })]);
  const host = await show();
  await choose(host, 'Second');
  expect(host.textContent).toContain('Version 2');
  expect(host.textContent).toContain('Review policy');
  expect(host.textContent).toContain('Read the evidence.');
  expect(host.querySelector('details')?.open).toBe(false);
  expect(host.querySelector('details')?.textContent).toContain('language-pack');
  expect(host.textContent).not.toContain('/home/private');
  await click(host, 'Previous version');
  expect(chosen(host)).toBe('First');
  await click(host, 'Next version');
  expect(chosen(host)).toBe('Second');
});
it('retries a failed package lookup rather than showing an empty or usable list', async () => {
  api.entries.mockResolvedValue([fixture('Review', 'r')]);
  api.packages
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue([projectPackage('r', 'disabled')]);
  const host = await show();
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(host.textContent).not.toContain(messages.Resources.emptySkills);
  await click(host, 'Try again');
  expect(listed(host)).toEqual(['ReviewDisabledFor Review']);
});
it('shows only local-server availability without a harness service', async () => {
  services.harnesses = null;
  expect((await show()).textContent).toBe(messages.Library.localOnly);
});

it('keeps bundled packs, what was made here and installed packages on shelves of their own', async () => {
  const bundled = BUILTIN_SKILLS.find((skill) => skill.name === 'doc-writing');
  if (!bundled) throw new Error('missing doc-writing');
  const builtin = fixture(bundled.name, bundled.resourceHash, { entry: bundled.entry });
  builtin.resource.name = '@corral/builtin-coding';
  const installed = fixture('Sketch', 's');
  installed.resource.name = 'sketch-pack';
  installed.resource.sourceKind = 'npm';
  api.entries.mockResolvedValue([builtin, installed, fixture('Mine', 'm')]);
  const host = await show();
  const words = messages.Library.skills;
  expect(shelves(host).map(([name, ...items]) => [name, items.length])).toEqual([
    [words.mine, 1],
    [words.packs.coding, 1],
    ['sketch-pack', 1],
  ]);
  expect(shelves(host)[1]?.[1]).toContain(messages.BuiltinSkillNames['doc-writing']);
  expect(host.textContent).not.toContain('/home/private');
});

it('searches names, descriptions and package names, with a distinct no-matches result', async () => {
  const first = fixture('Alpha', 'a', { description: 'Review images' });
  const second = fixture('Beta', 'b');
  second.resource.name = 'copy-edit';
  api.entries.mockResolvedValue([first, second]);
  const host = await show();
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search skills"]');
  const search = async (query: string) => {
    if (!field) throw new Error('Missing search');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, query);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return listed(host).map((text) => ['Alpha', 'Beta'].find((name) => text?.startsWith(name)));
  };
  expect(await search('alph')).toEqual(['Alpha']);
  expect(await search('IMAGES')).toEqual(['Alpha']);
  expect(await search('copy-edit')).toEqual(['Beta']);
  expect(await search('missing')).toEqual([]);
  expect(host.textContent).toContain(messages.Resources.noMatches);
  expect(host.textContent).not.toContain(messages.Resources.emptySkills);
});

function usageGroup(host: HTMLElement, name: string) {
  const group = host.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
  if (!group) throw new Error(`Missing usage group: ${name}`);
  return group;
}
const groupLinks = (group: HTMLElement) =>
  [...group.querySelectorAll('a')].map((link) => [link.textContent, link.getAttribute('href')]);

it('links only the Harnesses that use the exact chosen version', async () => {
  const oldRef = { resourceHash: 'a'.repeat(64), entry: 'skills/review/SKILL.md' };
  const newest = fixture('Revised', 'b'.repeat(64), { entry: oldRef.entry });
  api.entries.mockResolvedValue([
    fixture('Review', oldRef.resourceHash, {
      entry: oldRef.entry,
      successor: newest,
      profiles: [{ profileId: 'policy', revision: 2, name: 'Review policy' }],
    }),
    newest,
  ]);
  const host = await show('default');
  await choose(host, 'Review');
  expect(groupLinks(usageGroup(host, messages.Resources.usedBy))).toEqual([
    ['Review policy', '/library/harness?project=default'],
  ]);
  expect(policyLink).toHaveBeenCalledWith('harness', 'default', 'policy:2');
  await click(host, 'Next version');
  expect(usageGroup(host, messages.Resources.usedBy).textContent).toContain(
    messages.Resources.unused,
  );
});

it('retries execution policy usage without reloading the catalog', async () => {
  const ref = { resourceHash: 'd'.repeat(64), entry: 'skills/notes/SKILL.md' };
  const newer = fixture('Revised', 'e'.repeat(64), { entry: ref.entry });
  const selected = fixture('Notes', ref.resourceHash, {
    entry: ref.entry,
    successor: newer,
    profiles: [{ profileId: 'old', revision: 1, name: 'Outdated policy' }],
  });
  let reject!: (error: Error) => void;
  const pending = new Promise<HarnessEntryView[]>((_, fail) => {
    reject = fail;
  });
  api.entries
    .mockClear()
    .mockResolvedValueOnce([selected, newer])
    .mockReturnValueOnce(pending)
    .mockResolvedValue([
      { ...selected, profiles: [{ profileId: 'fresh', revision: 3, name: 'Notes policy' }] },
      newer,
      fixture('Other path', ref.resourceHash, {
        profiles: [{ profileId: 'other', revision: 1, name: 'Wrong policy' }],
      }),
    ]);
  api.packages.mockClear();
  const host = await show('default');
  await choose(host, 'Notes');
  const policies = usageGroup(host, messages.Resources.usedBy);
  expect(policies.querySelector('[role="status"]')).not.toBeNull();
  expect(policies.textContent).not.toContain('Outdated policy');
  await act(async () => reject(new Error('offline')));
  expect(policies.querySelector('[role="alert"]')).not.toBeNull();
  expect(policies.textContent).not.toContain(messages.Resources.unused);
  await click(policies, 'Try again');
  expect(groupLinks(policies)).toEqual([['Notes policy', '/library/harness?project=default']]);
  expect(policyLink).toHaveBeenCalledWith('harness', 'default', 'fresh:3');
  await click(host, 'Next version');
  expect(usageGroup(host, messages.Resources.usedBy).textContent).toContain(
    messages.Resources.unused,
  );
  expect(api.packages).toHaveBeenCalledTimes(1);
});

it('invalidates open skill lists after trust changes, but not after a refused change', async () => {
  const item = fixture('Review', 'r');
  api.entries.mockResolvedValue([item]);
  api.trust.mockRejectedValueOnce(Error('offline'));
  const host = await show('default');
  const changed = vi.fn();
  window.addEventListener('corral:harness-changed', changed);
  try {
    await choose(host, 'Review');
    await click(host, 'Trust for use');
    expect(changed).not.toHaveBeenCalled();
    await click(host, 'Trust for use');
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener('corral:harness-changed', changed);
  }
});
