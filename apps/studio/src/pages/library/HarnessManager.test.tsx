// @vitest-environment jsdom
import type { HarnessApi } from '@corral/client';
import type { HarnessProfileRevision, HarnessResourceView } from '@corral/contracts';
import { BUILTIN_SKILLS, type ProjectSummary } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { HarnessManager } from './HarnessManager.tsx';

const fixture = vi.hoisted(() => ({ api: {} as HarnessApi }));
const lifecycle = vi.hoisted(() => ({ leave: true, asked: 0 }));
vi.mock('../../services.tsx', () => ({ useServices: () => ({ harnesses: fixture.api }) }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsCommand: () => ({ current: null }),
  useSettingsForm:
    ({ dirty, pending }: { dirty: boolean; pending?: boolean }) =>
    async () => {
      if (!dirty || pending) return true;
      lifecycle.asked += 1;
      return lifecycle.leave;
    },
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
}));
const mcpTools = vi.hoisted(() => ({ mounts: 0 }));
vi.mock('./HarnessMcpTools.tsx', async () => {
  const { useState } = await import('react');
  return {
    HarnessMcpTools: () => {
      useState(() => {
        mcpTools.mounts += 1;
        return null;
      });
      return <p data-testid="mcp-tools" />;
    },
  };
});
vi.mock('../../workbench/harness/PermissionPolicyEditor.tsx', () => ({
  PermissionPolicyEditor: () => null,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}));

const H = messages.Harness;
const R = messages.Resources;

const revision = (name: string, extra: Partial<HarnessProfileRevision> = {}) =>
  ({
    profileId: `id_${name}`,
    revision: 1,
    name,
    policy: 'strict',
    resources: [],
    allowedTools: ['read'],
    startupCommands: [],
    ...extra,
  }) as HarnessProfileRevision;
const managed = (profile: HarnessProfileRevision) => ({
  ...profile,
  managementRevision: 0,
  archivedAt: null,
  usages: [],
});
const writingPack = {
  hash: 'hash_w',
  name: 'writing-pack',
  version: '1.0.0',
  trustedAt: '2026-01-01T00:00:00.000Z',
  skills: [
    {
      entry: 'skills/writing/SKILL.md',
      name: 'writing',
      description: 'Write with sources, citing each claim where it came from.',
    },
  ],
  extensions: ['extensions/lint.ts'],
} as unknown as HarnessResourceView;

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
  lifecycle.leave = true;
  lifecycle.asked = 0;
  mcpTools.mounts = 0;
});

function api(
  over: {
    profiles?: HarnessProfileRevision[];
    resources?: HarnessResourceView[];
    projectTools?: unknown;
    publish?: (input: { profile: { name: string } }) => Promise<unknown>;
  } = {},
) {
  const list = (over.profiles ?? []).map(managed);
  const publish = vi.fn(
    over.publish ??
      (async (input: {
        profileId: string;
        expectedRevision: number;
        profile: { name: string };
      }) => {
        const saved = {
          ...revision(input.profile.name),
          ...input.profile,
          profileId: input.profileId,
          revision: input.expectedRevision + 1,
        };
        const at = list.findIndex((item) => item.profileId === saved.profileId);
        list.splice(at < 0 ? list.length : at, at < 0 ? 0 : 1, managed(saved));
        return { profile: saved };
      }),
  );
  fixture.api = {
    resources: async () => over.resources ?? [],
    profileManagement: async () => [...list],
    projectTools: async () => over.projectTools ?? null,
    entries: async () => [],
    publish,
  } as unknown as HarnessApi;
  return { publish };
}

async function show(projects: { projectId: string; name: string }[] = []) {
  const container = document.createElement('div');
  const toolbar = document.createElement('div');
  const host = document.createElement('div');
  container.append(toolbar, host);
  document.body.append(container);
  const root = createRoot(host);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SettingsNavigationContext.Provider
          value={{
            projects: projects as ProjectSummary[],
            projectId: 'a',
            returnTo: '/projects',
            search: {},
            overlay: true,
            link: (section) => ({ to: `/settings/${section}`, search: {}, resetScroll: false }),
            selectProject: vi.fn(),
          }}
        >
          <HarnessManager api={fixture.api} projectId="a" toolbar={toolbar} />
        </SettingsNavigationContext.Provider>
      </IntlProvider>,
    ),
  );
  return container;
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (within: ParentNode | null, name: string) =>
  [...(within?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
const spoken = (element: Element) => {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent;
};
const field = (within: ParentNode | null, label: string) =>
  [...(within?.querySelectorAll<HTMLInputElement>('input') ?? [])].find(
    (input) =>
      input.getAttribute('aria-label') === label ||
      [...(input.labels ?? [])].some((name) => spoken(name) === label),
  ) ?? null;
const click = (target: Element | null | undefined) =>
  act(async () => {
    expect(target).toBeTruthy();
    (target as HTMLElement).click();
  });
async function type(input: HTMLInputElement | null, value: string) {
  expect(input).toBeTruthy();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const row = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[data-library-item]')].find((item) =>
    item.textContent?.includes(name),
  );
const openHarness = (container: HTMLElement, name: string) => click(row(container, name));
const part = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('aside button[aria-controls]')].find(
    (item) => item.querySelector('span')?.textContent === name,
  );
const inside = (container: HTMLElement, name: string) =>
  document.getElementById(part(container, name)?.getAttribute('aria-controls') ?? '');
const menuItem = async (container: HTMLElement, name: string) => {
  const more = container.querySelector<HTMLElement>(
    `[aria-label="${messages.Library.skills.more}"]`,
  );
  await act(async () => {
    more?.click();
    await new Promise((done) => setTimeout(done, 10));
  });
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes(name),
    ),
  );
};

it('arrives on the list alone', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  expect(field(container, H.name)).toBeNull();
  expect(button(container, H.save)).toBeUndefined();
  expect(field(container, R.profileSearch)).toBeNull();
  expect(row(container, 'Existing')).toBeTruthy();
  expect(button(container, H.newProfile)).toBeTruthy();
  expect(dialog()).toBeNull();
});

it('New Harness opens the editor on an empty draft with its name in focus, and only Save publishes', async () => {
  const { publish } = api({ profiles: [revision('Existing')] });
  const container = await show();
  await click(button(container, H.newProfile));
  expect(dialog()).toBeNull();
  const name = field(container, H.name);
  expect(name?.value).toBe('');
  expect(document.activeElement).toBe(name);
  expect(publish).not.toHaveBeenCalled();

  await type(name, 'Fresh writer');
  expect(publish).not.toHaveBeenCalled();
  await click(button(container, H.save));
  expect(publish).toHaveBeenCalledTimes(1);
  for (const hostTool of ['write_artifact', 'submit_result']) {
    expect(publish.mock.calls[0]?.[0]).not.toMatchObject({
      profile: { allowedTools: expect.arrayContaining([hostTool]) },
    });
  }
  expect(publish.mock.calls[0]?.[0]).toMatchObject({
    expectedRevision: 0,
    profile: { name: 'Fresh writer', policy: 'strict' },
  });
  expect(container.querySelector('[data-testid="harness-status"]')?.textContent).toBe(
    'Saved revision 1',
  );
  expect(row(container, 'Fresh writer')?.getAttribute('aria-pressed')).toBe('true');
});

it('asks before leaving a new draft whose name was typed', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  await click(button(container, H.newProfile));
  await type(field(container, H.name), 'Half typed');
  lifecycle.leave = false;
  await click(row(container, 'Existing'));
  expect(lifecycle.asked).toBe(1);
  expect(field(container, H.name)?.value).toBe('Half typed');
  lifecycle.leave = true;
  await click(row(container, 'Existing'));
  expect(lifecycle.asked).toBe(2);
  expect(field(container, H.name)?.value).toBe('Existing');
});

it('opens a chosen Harness in the editor, and Duplicate keeps its unsaved copy there', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  await openHarness(container, 'Existing');
  expect(field(container, H.name)?.value).toBe('Existing');
  await menuItem(container, R.copy);
  expect(field(container, H.name)?.value).toBe('Copy of Existing');
  expect(button(container, H.save)?.disabled).toBe(false);
});

it('says how much of each part a Harness holds, and opens one part at a time in place', async () => {
  api({
    profiles: [
      revision('Existing', {
        resources: [
          { resourceHash: 'hash_w', entry: 'skills/writing/SKILL.md', kind: 'skill' },
        ] as HarnessProfileRevision['resources'],
      }),
    ],
    resources: [writingPack],
  });
  const container = await show();
  expect(row(container, 'Existing')?.textContent).toContain('1 skill');
  await openHarness(container, 'Existing');
  expect(part(container, R.skills)?.textContent).toContain('1');
  expect(part(container, R.hooks)?.textContent).toContain(H.none);
  expect(part(container, R.skills)?.getAttribute('aria-expanded')).toBe('false');
  await click(part(container, R.skills));
  expect(part(container, R.skills)?.getAttribute('aria-expanded')).toBe('true');
  const writing = inside(container, R.skills)?.querySelector('[aria-label="writing"]');
  expect(writing?.getAttribute('aria-checked')).toBe('true');
  expect(
    document.getElementById(writing?.getAttribute('aria-describedby') ?? '')?.textContent,
  ).toBe(writingPack.skills[0]?.description);
  expect(inside(container, R.hooks)?.querySelector('[role="checkbox"]')).toBeTruthy();
  expect(inside(container, R.mcp)?.textContent).toContain(H.selectMcp);
});

it('keeps the MCP tools mounted while their part is folded', async () => {
  api({
    profiles: [revision('Native', { policy: 'trusted-native' })],
    projectTools: { revision: 1, checks: [], lspServers: [], mcpServers: [] },
  });
  const container = await show();
  await openHarness(container, 'Native');
  await click(part(container, R.mcp));
  await click(part(container, R.mcp));
  await click(part(container, R.mcp));
  expect(container.querySelector('[data-testid="mcp-tools"]')).toBeTruthy();
  expect(mcpTools.mounts).toBe(1);
});

it('is used where its switch is on: it sets that default, clears it, and moves an older revision', async () => {
  api({ profiles: [revision('Existing', { revision: 3 })] });
  const usages = [{ id: 'project:a', scope: 'project', name: 'Alpha', revision: 2 }];
  const management = fixture.api.profileManagement;
  const setDefault = vi.fn(
    async (current: { scope: string; scopeId: string }, binding: { revision: number } | null) => {
      const id = `${current.scope}:${current.scopeId}`;
      const at = usages.findIndex((usage) => usage.id === id);
      if (at >= 0) usages.splice(at, 1);
      if (binding) usages.push({ id, scope: current.scope, name: '', revision: binding.revision });
    },
  );
  Object.assign(fixture.api, {
    profileManagement: async () => (await management()).map((item) => ({ ...item, usages })),
    default: async (scope: string, scopeId: string) => ({ scope, scopeId, revision: 7 }),
    setDefault,
  });
  const container = await show([
    { projectId: 'a', name: 'Alpha' },
    { projectId: 'b', name: 'Beta' },
  ]);
  await openHarness(container, 'Existing');
  const at = (name: string) =>
    [...container.querySelectorAll<HTMLElement>('[role="switch"]')].find(
      (item) =>
        document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent ===
        `Use in ${name}`,
    );
  expect(at('Alpha')?.getAttribute('aria-checked')).toBe('true');
  expect(at('Beta')?.getAttribute('aria-checked')).toBe('false');

  await click(container.querySelector('[aria-label="Move Alpha to r3"]'));
  expect(setDefault).toHaveBeenLastCalledWith(
    { scope: 'project', scopeId: 'a', revision: 7 },
    { profileId: 'id_Existing', revision: 3 },
  );
  expect(container.querySelector('[aria-label="Move Alpha to r3"]')).toBeNull();

  await click(at('Beta'));
  expect(at('Beta')?.getAttribute('aria-checked')).toBe('true');
  await click(at('Alpha'));
  expect(setDefault).toHaveBeenLastCalledWith(
    { scope: 'project', scopeId: 'a', revision: 7 },
    null,
  );
  expect(at('Alpha')?.getAttribute('aria-checked')).toBe('false');
  await click(at(H.personal));
  expect(setDefault).toHaveBeenLastCalledWith(
    { scope: 'personal', scopeId: 'default', revision: 7 },
    { profileId: 'id_Existing', revision: 3 },
  );
});

it('stays on a draft the person chose not to leave when it is closed', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  await openHarness(container, 'Existing');
  await type(field(container, H.name), 'Renamed');
  lifecycle.leave = false;
  await click(container.querySelector('[data-library-close]'));
  expect(field(container, H.name)?.value).toBe('Renamed');
  lifecycle.leave = true;
  await click(container.querySelector('[data-library-close]'));
  expect(container.querySelector('aside')).toBeNull();
});

it("describes a built-in skill in the screen's words, and any other skill, a changed copy included, as written", async () => {
  const builtin = BUILTIN_SKILLS.find((skill) => skill.name === 'doc-writing');
  if (!builtin) throw new Error('doc-writing is bundled');
  const pack = (hash: string, name: string) =>
    ({
      hash,
      name,
      version: '1.0.0',
      trustedAt: '2026-01-01T00:00:00.000Z',
      skills: [
        { entry: builtin.entry, name: builtin.name, description: builtin.description },
        { entry: 'skills/notes/SKILL.md', name: 'notes', description: 'Keeps my notes.' },
      ],
      extensions: [],
    }) as unknown as HarnessResourceView;
  api({
    profiles: [revision('Existing')],
    resources: [pack(builtin.resourceHash, 'coding'), pack('hash_changed', 'my-coding')],
  });
  const container = await show();
  await openHarness(container, 'Existing');
  const descriptions = [...container.querySelectorAll('[role="checkbox"][aria-describedby]')].map(
    (checkbox) =>
      document.getElementById(checkbox.getAttribute('aria-describedby') ?? '')?.textContent,
  );
  expect(descriptions).toEqual([
    messages.BuiltinSkills['doc-writing'],
    'Keeps my notes.',
    builtin.description,
    'Keeps my notes.',
  ]);
  expect(Object.keys(messages.BuiltinSkills).sort()).toEqual(
    BUILTIN_SKILLS.map((skill) => skill.name).sort(),
  );
});
