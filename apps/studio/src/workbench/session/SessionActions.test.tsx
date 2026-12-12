// @vitest-environment jsdom
import { ApiError, RestCorralRepository } from '@corral/client';
import type { CorralSummary, WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { registeredCommands } from '../../commandRegistry.ts';
import { SessionMenu } from '../Breadcrumbs.tsx';
import { TopbarSlotContext } from '../TopbarSlot.tsx';
import { SessionActions } from './SessionActions.tsx';

const services = vi.hoisted(() => ({
  repository: {
    updateSession: (() => {}) as (...args: unknown[]) => unknown,
    getSession: (() => {}) as (...args: unknown[]) => unknown,
  },
  mode: 'server',
  live: true,
  models: { profiles: vi.fn() },
  navigate: vi.fn(),
  terminals: {},
}));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => services.navigate,
  useRouter: () => ({ invalidate: vi.fn(async () => {}) }),
}));
vi.mock('../ChatView.tsx', () => ({ useChatDensityRow: () => () => null }));

Element.prototype.getAnimations ??= () => [];
const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  services.models.profiles.mockResolvedValue([
    { profileId: 'writer', available: true, method: 'key' },
  ]);
  services.navigate.mockClear();
  services.repository.updateSession = vi.fn();
  // Unless a test says otherwise, the session cannot be read again.
  services.repository.getSession = vi.fn(async () => null);
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const team: CorralSummary = {
  corralId: 'team_brief',
  projectId: 'project',
  name: 'Research brief',
  definitionRevision: 3,
  nodeCount: 2,
  updatedAt: '2026-11-10T00:00:00.000Z',
};
const session = {
  sessionId: 'session',
  projectId: 'project',
  title: 'Brief',
  corralId: 'team_brief',
  revision: 1,
  pinned: false,
  archivedAt: null,
  entries: [],
} as unknown as WorkSession;

it("leaves the team's name and revision to the session menu, not the top bar", async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const bar = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(bar, container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    bar.remove();
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarSlotContext.Provider value={{ actions: bar, crumbs: null }}>
          <SessionActions
            session={session}
            corrals={[team]}
            team={team}
            changes={null}
            panel={undefined}
            onPanel={vi.fn()}
            panelToggle={{ pressed: false, onToggle: vi.fn() }}
            onEditTeam={() => true}
          />
        </TopbarSlotContext.Provider>
      </IntlProvider>,
    ),
  );
  expect(bar.textContent).not.toContain('Research brief');
  expect(bar.textContent).not.toContain('r3');
  const menu = bar.querySelector<HTMLElement>(
    `[aria-label="${messages.Desktop.sessionActions.replace('{title}', 'Brief')}"]`,
  );
  expect(menu).not.toBeNull();
  await act(async () => menu?.click());
  const line = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
    row.textContent?.startsWith(messages.Sessions.chooseTeam),
  );
  expect(line?.textContent).toContain('Research brief · r3');
});

it('shows the remembered automatic Crew in the header when there is no saved Crew', async () => {
  localStorage.setItem('corral:team-mode:session', JSON.stringify('auto'));
  try {
    const { actionsMenu } = await mountCriteria({ corralId: null });
    await act(async () => actionsMenu?.click());
    const choice = menuItems().find((row) =>
      row.textContent?.startsWith(messages.Sessions.chooseTeam),
    );
    expect(choice?.textContent).toContain(messages.Composer.teamAuto);
  } finally {
    localStorage.removeItem('corral:team-mode:session');
  }
});

it('offers /plan to open the Crew plan tab by name, and marks each pane’s `/` command with an icon', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const bar = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(bar, container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    bar.remove();
    container.remove();
  });
  const onPanel = vi.fn();
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarSlotContext.Provider value={{ actions: bar, crumbs: null }}>
          <SessionActions
            session={{ ...session, criteria: [] }}
            corrals={[team]}
            team={team}
            changes={null}
            panel={undefined}
            onPanel={onPanel}
            panelToggle={null}
            onEditTeam={() => true}
          />
        </TopbarSlotContext.Provider>
      </IntlProvider>,
    ),
  );
  const commands = registeredCommands();
  const plan = commands.find((command) => command.slash === 'plan');
  expect(plan?.title).toBe(
    messages.Commands.openPanel.replace('{panel}', messages.PlanPanel.heading),
  );
  expect(plan?.keywords).toEqual(expect.arrayContaining(['크루 계획']));
  await act(async () => plan?.run());
  expect(onPanel).toHaveBeenLastCalledWith('plan');
  const panes = commands.filter((command) => command.id.startsWith('panel:') && command.slash);
  expect(panes.length).toBeGreaterThan(1);
  expect(panes.filter((command) => !command.icon)).toEqual([]);
});

it('offers each local app a terminal or run serves as a palette command that opens it, and none already open', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const bar = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(bar, container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    bar.remove();
    container.remove();
  });
  const candidate = (
    id: string,
    port: number,
    ownerKind: 'terminal' | 'command',
    ownerLabel: string,
  ) =>
    ({
      id,
      ownerKind,
      ownerId: `owner_${id}`,
      ownerLabel,
      port,
      copyGeneration: 1,
      observedAt: '2026-12-08T00:00:00.000Z',
    }) as const;
  const web = candidate('c1', 3000, 'terminal', 'Terminal 1');
  const api = candidate('c2', 8080, 'command', 'Run #3');
  const served = candidate('c3', 5173, 'terminal', 'Terminal 2');
  const openCandidate = vi.fn();
  const draw = (previews: Parameters<typeof SessionActions>[0]['previews']) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <TopbarSlotContext.Provider value={{ actions: bar, crumbs: null }}>
            <SessionActions
              session={{ ...session, criteria: [] }}
              corrals={[team]}
              team={team}
              changes={null}
              panel={undefined}
              onPanel={() => {}}
              panelToggle={null}
              onEditTeam={() => true}
              previews={previews}
            />
          </TopbarSlotContext.Provider>
        </IntlProvider>,
      ),
    );
  const local = () =>
    registeredCommands().filter((command) => command.id.startsWith('preview:candidate:'));
  await draw({
    candidates: [web, api, served],
    leases: [{ state: 'ready', operationId: served.ownerId, port: served.port }] as never,
    openCandidate,
  });
  expect(local().map((command) => [command.title, command.detail])).toEqual([
    ['Open localhost:3000', 'Terminal 1'],
    ['Open localhost:8080', 'Run #3'],
  ]);
  expect(local()[1]?.keywords).toEqual(
    expect.arrayContaining(['로컬 앱', 'localhost', '미리보기', '8080']),
  );
  await act(async () => local()[1]?.run());
  expect(openCandidate).toHaveBeenCalledWith(api);
  await draw({ candidates: [web], leases: [] });
  expect(local()).toEqual([]);
});

// The narrowest tier folds nothing (workbench.md 화면 틀, decision 24): the session's tools stay
// in the bar at every width.
it('the changes, the panel and the dock toggles sit in the bar, never in the session menu', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const bar = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(bar, container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    bar.remove();
    container.remove();
  });
  const onPanel = vi.fn();
  const onToggle = vi.fn();
  const onDock = vi.fn();
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarSlotContext.Provider value={{ actions: bar, crumbs: null }}>
          <SessionActions
            session={session}
            corrals={[team]}
            team={team}
            changes={[{ path: 'README.md' } as never]}
            panel={undefined}
            onPanel={onPanel}
            panelToggle={{ pressed: false, onToggle }}
            dockToggle={{ pressed: false, dot: null, onToggle: onDock }}
            onEditTeam={() => true}
          />
        </TopbarSlotContext.Provider>
      </IntlProvider>,
    ),
  );
  const changes = 'Conversation changes · 1 file';
  const inBar = (name: string) =>
    [...bar.querySelectorAll('button')].some(
      (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
    );
  // The panel's and the dock's toggles never fold (features/session-panel.md 화면 틀); the
  // terminal opens from the dock or "+", not from a top-bar button of its own.
  expect(inBar(messages.SessionPanel.toggle)).toBe(true);
  expect(inBar(messages.SessionPanel.dock)).toBe(true);
  expect(inBar(messages.Docking.terminal)).toBe(false);
  expect(inBar(changes)).toBe(true);
  const menu = bar.querySelector<HTMLElement>(
    `[aria-label="${messages.Desktop.sessionActions.replace('{title}', 'Brief')}"]`,
  );
  await act(async () => menu?.click());
  const item = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
      row.textContent?.startsWith(name),
    );
  expect(item(messages.Desktop.rename)).toBeDefined();
  expect(item(messages.SessionPanel.toggle)).toBeUndefined();
  expect(item(messages.SessionPanel.dock)).toBeUndefined();
  expect(item(messages.Docking.terminal)).toBeUndefined();
  expect(item(changes)).toBeUndefined();
  // Each one does its work from the bar.
  const button = (name: string) =>
    [...bar.querySelectorAll<HTMLElement>('button')].find(
      (candidate) => candidate.getAttribute('aria-label') === name,
    );
  await act(async () => button(messages.SessionPanel.toggle)?.click());
  expect(onToggle).toHaveBeenCalledTimes(1);
  await act(async () => button(messages.SessionPanel.dock)?.click());
  expect(onDock).toHaveBeenCalledTimes(1);
});

// A work session's completion criteria, read and edited from its menus
// (docs/specs/workbench.md#세션-완료-기준).
async function mountCriteria(change: Partial<WorkSession> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const bar = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(bar, container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    bar.remove();
    container.remove();
  });
  const current = { ...session, revision: 4, criteria: ['The build passes'], ...change };
  const render = (liveRunId: string | null) =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarSlotContext.Provider value={{ actions: bar, crumbs: null }}>
          <SessionMenu
            sessions={[current]}
            runs={[]}
            projectId="project"
            sessionId="session"
            title="Brief"
            onOpen={vi.fn()}
          />
          <SessionActions
            session={current}
            liveRunId={liveRunId}
            corrals={[team]}
            team={current.corralId ? team : null}
            changes={null}
            panel={undefined}
            onPanel={vi.fn()}
            panelToggle={{ pressed: false, onToggle: vi.fn() }}
            onEditTeam={() => true}
          />
        </TopbarSlotContext.Provider>
      </IntlProvider>,
    );
  await act(async () => render(null));
  const actionsMenu = bar.querySelector<HTMLElement>(
    `[aria-label="${messages.Desktop.sessionActions.replace('{title}', 'Brief')}"]`,
  );
  const pathMenu = container.querySelector<HTMLElement>('h2 button');
  return { actionsMenu, pathMenu, render, update: services.repository.updateSession as Mock };
}

type Mock = ReturnType<typeof vi.fn>;
const criteria = messages.Sessions.criteria;
/** Text a person reads: the kit draws each label twice, once hidden to reserve its bold width. */
function visibleText(element: Element) {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim();
}
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const menuItem = (name: string) => menuItems().find((row) => visibleText(row) === name);

it('regenerates from the header menu and copies the canonical link and ID without route state', async () => {
  const regenerate = vi
    .spyOn(RestCorralRepository.prototype, 'regenerateTitle')
    .mockResolvedValue({ title: 'New title', revision: 5 });
  const write = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
  const { actionsMenu } = await mountCriteria();
  const open = () => act(async () => actionsMenu!.click());
  await open();
  const names = menuItems().map(visibleText);
  const rename = names.indexOf(messages.Desktop.rename);
  expect(names.slice(rename + 1, rename + 4)).toEqual(['Regenerate title', 'Copy link', 'Copy ID']);
  expect(menuItem('Model settings')).toBeUndefined();
  await act(async () => menuItem('Regenerate title')!.click());
  expect(regenerate).toHaveBeenCalledWith('session', {
    operationId: expect.any(String),
    expectedRevision: 4,
  });
  await open();
  await act(async () => menuItem('Copy link')!.click());
  expect(write).toHaveBeenLastCalledWith(new URL('/sessions/session', window.location.origin).href);
  expect(document.querySelector('[role="status"]')?.textContent).toBe(messages.MessageBody.copied);
  await open();
  await act(async () => menuItem('Copy ID')!.click());
  expect(write).toHaveBeenLastCalledWith('session');
});

it('only offers model settings below disabled regeneration when no usable model is available', async () => {
  services.models.profiles.mockResolvedValue([]);
  const { actionsMenu } = await mountCriteria();
  await act(async () => actionsMenu!.click());
  const regenerate = menuItem('Regenerate title');
  expect(regenerate?.getAttribute('aria-disabled')).toBe('true');
  expect(visibleText(regenerate!.nextElementSibling!)).toBe('Model settings');
  await act(async () => menuItem('Model settings')!.click());
  expect(services.navigate).toHaveBeenCalled();
});

it('reports a stale regenerated title in the rename alert while the saved name remains visible', async () => {
  vi.spyOn(RestCorralRepository.prototype, 'regenerateTitle').mockRejectedValue(
    new ApiError(409, 'REVISION_CONFLICT', 'provider details'),
  );
  const { actionsMenu } = await mountCriteria();
  await act(async () => actionsMenu!.click());
  expect(menuItem('Regenerate title')).toBeDefined();
  await act(async () => menuItem('Regenerate title')!.click());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'The title changed. Try again.',
  );
  expect(actionsMenu!.getAttribute('aria-label')).toContain('Brief');
});

it('keeps the title command while waiting and reuses it after a lost response', async () => {
  const pending = Promise.withResolvers<{ title: string; revision: number }>();
  const regenerate = vi
    .spyOn(RestCorralRepository.prototype, 'regenerateTitle')
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ title: 'Recovered title', revision: 5 });
  const { actionsMenu } = await mountCriteria();
  await act(async () => actionsMenu!.click());
  await act(async () => menuItem('Regenerate title')!.click());
  await act(async () => actionsMenu!.click());
  expect(menuItem('Regenerating…')?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => pending.reject(new TypeError('connection lost')));
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Could not generate a title.');
  await act(async () => menuItem('Regenerate title')!.click());
  expect(regenerate.mock.calls).toHaveLength(2);
  expect(regenerate.mock.calls[1]).toEqual(regenerate.mock.calls[0]);
});

it('retires the same archive refusal in the header and command palette when work ends', async () => {
  const f = await mountCriteria();
  await act(async () => f.render('run_1'));
  services.repository.getSession = vi.fn(async () => session);
  f.update.mockResolvedValue({ ok: false, error: 'run_active' });
  const archive = registeredCommands().find((command) => command.id === 'session:archive');
  if (!archive) throw new Error('Archive command missing');
  await act(async () => archive.run());
  expect(document.body.textContent).toContain(messages.Sessions.archiveActive);
  await act(async () => f.render(null));
  expect(document.body.textContent).not.toContain(messages.Sessions.archiveActive);
});

it('keeps copy available on an archived conversation and reports a clipboard refusal', async () => {
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) },
  });
  const { actionsMenu } = await mountCriteria({ archivedAt: '2026-11-01T00:00:00Z' });
  await act(async () => actionsMenu!.click());
  expect(menuItem('Regenerate title')?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => menuItem('Copy ID')!.click());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Could not copy.');
});
const criteriaBox = () =>
  document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${criteria.label}"]`);
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (node) => node.textContent === name,
  );
async function settle(ms = 0) {
  await act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
}
async function openCriteria(trigger: HTMLElement | null) {
  expect(trigger).toBeTruthy();
  await act(async () => trigger?.click());
  await act(async () => menuItem(criteria.label)?.click());
  await settle(10);
  expect(criteriaBox()).toBeTruthy();
}
async function type(field: HTMLTextAreaElement | null, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      value,
    );
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const describedError = (field: HTMLElement | null) => {
  const id = field?.getAttribute('aria-describedby');
  return id ? document.getElementById(id)?.textContent : undefined;
};

it('puts Completion criteria after the title and copy actions, and none of the actions in the path’s session menu', async () => {
  const f = await mountCriteria();
  await act(async () => f.actionsMenu?.click());
  const names = menuItems().map(visibleText);
  expect(names.indexOf(criteria.label)).toBe(
    names.indexOf(messages.Sessions.titleActions.copyId) + 1,
  );
  // The more menu keeps its actions in this order.
  const actions = [
    messages.Desktop.rename,
    messages.Sessions.titleActions.regenerate,
    messages.Sessions.titleActions.copyLink,
    messages.Sessions.titleActions.copyId,
    criteria.label,
    messages.Sessions.pin,
    messages.Sessions.archive,
  ];
  expect(names.filter((name) => actions.includes(name ?? ''))).toEqual(actions);
  await act(async () => f.actionsMenu?.click());
  for (let i = 0; i < 1000 && menuItems().length > 0; i++) await settle(10);
  await act(async () => f.pathMenu?.click());
  // The path's menu only chooses a conversation.
  expect(menuItems().map(visibleText)).toEqual([]);
  expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1);
});

it('reads the saved criteria and saves the edited lines, trimmed and without blank lines', async () => {
  const f = await mountCriteria();
  f.update.mockResolvedValue({ ok: true, session });
  await openCriteria(f.actionsMenu);
  const box = criteriaBox();
  expect(box?.value).toBe('The build passes');
  // A plain list editor: no state, progress or explanation beside the criteria.
  const dialog = box?.closest('[role="dialog"]');
  expect(
    dialog?.querySelector('[role="checkbox"], [role="progressbar"], svg[role="img"]'),
  ).toBeNull();
  expect(dialog?.textContent).not.toMatch(/\brun\b|met|passed|verified/i);
  await type(box, '  The build passes \n\n  Docs mention the flag  \n');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle();
  expect(f.update).toHaveBeenCalledExactlyOnceWith('session', {
    criteria: ['The build passes', 'Docs mention the flag'],
    expectedRevision: 4,
  });
  await settle(600);
  expect(criteriaBox()).toBeNull();
});

it('clears the criteria by saving an empty list', async () => {
  const f = await mountCriteria();
  f.update.mockResolvedValue({ ok: true, session });
  await openCriteria(f.actionsMenu);
  await type(criteriaBox(), '\n  \n');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle();
  expect(f.update).toHaveBeenCalledExactlyOnceWith('session', {
    criteria: [],
    expectedRevision: 4,
  });
});

it.each([
  ['revision_conflict', 'This session was changed elsewhere (revision 5). Reload first.'],
  ['invalid', 'A meeting has no completion criteria.'],
])('keeps what was typed when the save is refused (%s) and says why', async (error, message) => {
  const f = await mountCriteria();
  f.update.mockResolvedValue({ ok: false, error, message });
  await openCriteria(f.actionsMenu);
  await type(criteriaBox(), 'Docs mention the flag');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle(600);
  expect(criteriaBox()?.value).toBe('Docs mention the flag');
  const alert = criteriaBox()?.closest('[role="dialog"]')?.querySelector('[role="alert"]');
  // The words rename uses for the same refusal.
  expect(alert?.textContent).toBe(messages.Sessions.failed.replace('{message}', message));
});

it('says on the field when the criteria pass the limits, and saves nothing then', async () => {
  const f = await mountCriteria();
  await openCriteria(f.actionsMenu);
  const box = criteriaBox();
  expect(box?.getAttribute('aria-invalid')).toBeNull();
  expect(box?.closest('[role="dialog"]')?.textContent).not.toMatch(/\b20\b|\b200\b/);
  await type(box, Array.from({ length: 21 }, (_, index) => `Line ${index}`).join('\n'));
  expect(box?.getAttribute('aria-invalid')).toBe('true');
  expect(describedError(box)).toBe(criteria.tooMany.replace('{max}', '20'));
  await act(async () => button(messages.Sessions.save)?.click());
  await type(box, 'x'.repeat(201));
  expect(describedError(box)).toBe(criteria.tooLong.replace('{line}', '1').replace('{max}', '200'));
  await act(async () => button(messages.Sessions.save)?.click());
  await settle();
  expect(f.update).not.toHaveBeenCalled();
});

it('adds a line on Enter, also while composing, and does not save', async () => {
  const f = await mountCriteria();
  await openCriteria(f.actionsMenu);
  for (const isComposing of [false, true]) {
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      isComposing,
    });
    await act(async () => criteriaBox()?.dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(false);
  }
  await settle();
  expect(f.update).not.toHaveBeenCalled();
  expect(criteriaBox()).toBeTruthy();
});

it('returns focus to the menu it was opened from when it closes', async () => {
  const f = await mountCriteria();
  await openCriteria(f.actionsMenu);
  await act(async () => button(messages.Sessions.cancel)?.click());
  await settle(600);
  expect(criteriaBox()).toBeNull();
  expect(document.activeElement).toBe(f.actionsMenu);
});

// A save refused for its revision reads the session again (docs/specs/workbench.md#세션-완료-기준).
const stale = {
  ok: false,
  error: 'revision_conflict',
  message: 'This session was changed elsewhere (revision 5). Reload first.',
};
const stored = (change: Partial<WorkSession>) => ({
  ...session,
  revision: 5,
  criteria: ['The build passes'],
  ...change,
});
/** What the dialog says beside the field: failures and notices alike. */
const dialogNotes = () =>
  [
    ...(criteriaBox()
      ?.closest('[role="dialog"]')
      ?.querySelectorAll('[role="alert"], [role="status"]') ?? []),
  ].map((node) => node.textContent);

it('saves once more with the new revision when only something else changed, and says nothing', async () => {
  const f = await mountCriteria();
  const read = services.repository.getSession as Mock;
  // Renamed elsewhere while the dialog was open; its criteria are as it opened with.
  read.mockResolvedValue(stored({ title: 'Renamed elsewhere' }));
  f.update.mockResolvedValueOnce(stale).mockResolvedValueOnce({ ok: true, session });
  await openCriteria(f.actionsMenu);
  await type(criteriaBox(), 'The build passes\nDocs mention the flag');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle();
  expect(read).toHaveBeenCalledExactlyOnceWith('session');
  expect(f.update.mock.calls).toEqual([
    ['session', { criteria: ['The build passes', 'Docs mention the flag'], expectedRevision: 4 }],
    ['session', { criteria: ['The build passes', 'Docs mention the flag'], expectedRevision: 5 }],
  ]);
  expect(dialogNotes()).toEqual([]);
  await settle(600);
  expect(criteriaBox()).toBeNull();
});

it('says the criteria changed elsewhere and saves nothing more until Save is pressed again', async () => {
  const f = await mountCriteria();
  const read = services.repository.getSession as Mock;
  read.mockResolvedValue(stored({ revision: 6, criteria: ['Someone else wrote this'] }));
  f.update.mockResolvedValueOnce(stale).mockResolvedValueOnce({ ok: true, session });
  await openCriteria(f.actionsMenu);
  await type(criteriaBox(), 'Docs mention the flag');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle(600);
  expect(f.update).toHaveBeenCalledOnce();
  // Not a failure: what happened, with the typed text still there.
  expect(dialogNotes()).toEqual([criteria.changedElsewhere]);
  expect(criteriaBox()?.value).toBe('Docs mention the flag');
  await settle(300);
  expect(f.update).toHaveBeenCalledOnce();
  // Pressing Save again replaces them, against the revision just read.
  await act(async () => button(messages.Sessions.save)?.click());
  await settle();
  expect(f.update).toHaveBeenLastCalledWith('session', {
    criteria: ['Docs mention the flag'],
    expectedRevision: 6,
  });
  expect(read).toHaveBeenCalledOnce();
  await settle(600);
  expect(criteriaBox()).toBeNull();
});

it('retries a refused save at most once and then says it failed', async () => {
  const f = await mountCriteria();
  const read = services.repository.getSession as Mock;
  read.mockResolvedValue(stored({ title: 'Renamed elsewhere' }));
  const again = {
    ...stale,
    message: 'This session was changed elsewhere (revision 6). Reload first.',
  };
  f.update.mockResolvedValueOnce(stale).mockResolvedValue(again);
  await openCriteria(f.actionsMenu);
  await type(criteriaBox(), 'Docs mention the flag');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle(600);
  expect(f.update).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledOnce();
  expect(dialogNotes()).toEqual([messages.Sessions.failed.replace('{message}', again.message)]);
  expect(criteriaBox()?.value).toBe('Docs mention the flag');
});

it('says the save failed and keeps the text when the session cannot be read again', async () => {
  const f = await mountCriteria();
  const read = services.repository.getSession as Mock;
  read.mockRejectedValue(new Error('The server cannot be reached.'));
  f.update.mockResolvedValue(stale);
  await openCriteria(f.actionsMenu);
  await type(criteriaBox(), 'Docs mention the flag');
  await act(async () => button(messages.Sessions.save)?.click());
  await settle(600);
  expect(f.update).toHaveBeenCalledOnce();
  expect(dialogNotes()).toEqual([
    messages.Sessions.failed.replace('{message}', 'The server cannot be reached.'),
  ]);
  expect(criteriaBox()?.value).toBe('Docs mention the flag');
});
