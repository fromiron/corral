// @vitest-environment jsdom
import type { HarnessApi } from '@corral/client';
import type { HarnessProfileRevision, HarnessResourceView } from '@corral/contracts';
import { BUILTIN_SKILLS } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { HarnessSettingsPage } from './HarnessSettingsPage.tsx';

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
vi.mock('../settings/SettingsPage.tsx', () => ({
  SettingsLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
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

async function show() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SettingsNavigationContext.Provider
          value={{
            projects: [],
            projectId: 'a',
            returnTo: '/projects',
            search: {},
            overlay: true,
            link: (section) => ({ to: `/settings/${section}`, search: {}, resetScroll: false }),
            selectProject: vi.fn(),
          }}
        >
          <HarnessSettingsPage />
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
async function openHarness(container: HTMLElement, name: string) {
  await click(button(container, `${name} · r1`));
}

it('arrives on the list alone', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  expect(field(container, H.name)).toBeNull();
  expect(button(container, H.save)).toBeUndefined();
  expect(field(container, R.profileSearch)).toBeTruthy();
  expect(button(container, 'Existing · r1')).toBeTruthy();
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
  expect(button(container, 'Fresh writer · r1')?.getAttribute('aria-pressed')).toBe('true');
});

it('asks before leaving a new draft whose name was typed', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  await click(button(container, H.newProfile));
  await type(field(container, H.name), 'Half typed');
  lifecycle.leave = false;
  await click(button(container, 'Existing · r1'));
  expect(lifecycle.asked).toBe(1);
  expect(field(container, H.name)?.value).toBe('Half typed');
  lifecycle.leave = true;
  await click(button(container, 'Existing · r1'));
  expect(lifecycle.asked).toBe(2);
  expect(field(container, H.name)?.value).toBe('Existing');
});

it('opens a chosen Harness in the editor, and Duplicate keeps its unsaved copy there', async () => {
  api({ profiles: [revision('Existing')] });
  const container = await show();
  await openHarness(container, 'Existing');
  expect(field(container, H.name)?.value).toBe('Existing');
  await click(button(container, R.copy));
  expect(field(container, H.name)?.value).toBe('Copy of Existing');
  expect(button(container, H.save)?.disabled).toBe(false);
});

it('switches between Skills, Hooks & extensions and MCP servers with tabs', async () => {
  api({ profiles: [revision('Existing')], resources: [writingPack] });
  const container = await show();
  await openHarness(container, 'Existing');
  const tablist = container.querySelector('[role="tablist"]');
  expect(tablist).toBeTruthy();
  const tabs = [...(tablist?.querySelectorAll('[role="tab"]') ?? [])];
  expect(
    tabs.map((tab) => tab.querySelector(':scope > span > span:last-child')?.textContent),
  ).toEqual([R.skills, R.hooks, R.mcp]);
  expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
  expect(container.querySelectorAll('[role="tabpanel"]:not([hidden])')).toHaveLength(1);
  for (const name of [R.skills, R.hooks, R.mcp])
    expect([...container.querySelectorAll('a')].some((link) => link.textContent === name)).toBe(
      false,
    );
  const panel = () => container.querySelector('[role="tabpanel"]:not([hidden])');
  expect(panel()?.querySelector('[role="checkbox"][aria-label="writing"]')).toBeTruthy();

  await click(tabs[1]);
  expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
  expect(panel()?.querySelector('[role="checkbox"][aria-label="writing"]')).toBeNull();
  expect(
    panel()?.querySelector(
      `[role="checkbox"][aria-label="${H.useExtension.replace('{name}', 'extensions/lint.ts')}"]`,
    ),
  ).toBeTruthy();

  await click(tabs[2]);
  expect(panel()?.textContent).toContain(H.selectMcp);
  expect(panel()?.textContent).not.toContain(H.selectChecks);
  expect(container.textContent).toContain(H.selectChecks);
});

it('keeps the chosen tab through a save, and opens the next Harness on Skills', async () => {
  const { publish } = api({ profiles: [revision('Existing'), revision('Other')] });
  const container = await show();
  await openHarness(container, 'Existing');
  const selectedTab = () =>
    container.querySelector('[role="tab"][aria-selected="true"] > span > span:last-child')
      ?.textContent;
  await click(
    [...container.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent?.includes(R.mcp)),
  );
  await type(field(container, H.name), 'Existing, renamed');
  await click(button(container, H.save));
  expect(publish).toHaveBeenCalledTimes(1);
  for (const hostTool of ['write_artifact', 'submit_result']) {
    expect(publish.mock.calls[0]?.[0]).not.toMatchObject({
      profile: { allowedTools: expect.arrayContaining([hostTool]) },
    });
  }
  expect(container.querySelector('[data-testid="harness-status"]')?.textContent).toBe(
    'Saved revision 2',
  );
  expect(selectedTab()).toBe(R.mcp);

  await openHarness(container, 'Other');
  expect(selectedTab()).toBe(R.skills);
});

it('keeps the MCP tools part mounted while another tab is shown', async () => {
  api({
    profiles: [revision('Native', { policy: 'trusted-native' })],
    projectTools: { revision: 1, checks: [], lspServers: [], mcpServers: [] },
  });
  const container = await show();
  await openHarness(container, 'Native');
  const tabs = [...container.querySelectorAll('[role="tab"]')];
  await click(tabs[2]);
  expect(container.querySelector('[data-testid="mcp-tools"]')).toBeTruthy();
  expect(mcpTools.mounts).toBe(1);
  await click(tabs[0]);
  await click(tabs[2]);
  expect(container.querySelector('[data-testid="mcp-tools"]')).toBeTruthy();
  expect(mcpTools.mounts).toBe(1);
});

it('names each skill once, under one legend, with its description as the checkbox description', async () => {
  api({ profiles: [revision('Existing')], resources: [writingPack] });
  const container = await show();
  await openHarness(container, 'Existing');
  const checkbox = container.querySelector('[role="checkbox"][aria-label="writing"]');
  expect(checkbox).toBeTruthy();
  expect(container.textContent).not.toContain('Use skill');
  const legend = checkbox?.closest('fieldset')?.querySelector(':scope > legend');
  expect(legend?.textContent).toBe(H.skillChoices);
  expect(legend?.classList.contains('sr-only')).toBe(false);
  expect(container.textContent?.split(H.skillChoices)).toHaveLength(2);
  const described = document.getElementById(checkbox?.getAttribute('aria-describedby') ?? '');
  expect(described?.textContent).toBe(writingPack.skills[0]?.description);
  expect(described?.classList.contains('line-clamp-2')).toBe(true);
  expect(described?.classList.contains('text-muted-foreground')).toBe(true);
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
