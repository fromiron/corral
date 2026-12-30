// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import type { ProjectSummary, WorkSession } from '@corral/core';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createTranslator, IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { Palette, ShortcutTable } from './CommandPalette.tsx';
import { setCommands } from './commandRegistry.ts';
import { readShortcutBindings, writeShortcutBindings } from './shortcutBindings.ts';
import { composerCommands } from './workbench/session/composer/commands.ts';

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(async (_to: unknown) => {}),
  mode: 'server' as 'server' | 'browser',
  location: { pathname: '/', search: {} as Record<string, unknown>, href: '/' },
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fixture.navigate,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: fixture.location }),
}));
vi.mock('./desktop.tsx', () => ({ desktop: null }));
// One services object per mode, as the app keeps one for its whole life.
const services = vi.hoisted(() => {
  const make = (mode: 'server' | 'browser') => ({
    mode,
    repository: {
      list: async () => [],
      listProjects: async () => [],
      listSessions: async () => [],
      save: vi.fn(async () => ({ ok: false, message: 'Must not save on entry' })),
    },
    transport: { listRuns: async () => [], getRunSnapshot: async () => null },
    automation: {
      prImages: vi.fn(async (_projectId: string) => ({
        config: { mode: 'off' },
        originRepository: null as string | null,
      })),
      createPrReviewSession: vi.fn(
        async (_projectId: string, _input: { commandId: string; number: number }) =>
          ({
            session: {
              sessionId: 'review',
              reviewPrOrigin: { repository: 'acme/widgets', number: 128 },
            },
            created: false,
          }) as unknown,
      ),
    },
  });
  return { server: make('server'), browser: make('browser') };
});
vi.mock('./services.tsx', () => ({ useServices: () => services[fixture.mode] }));

const createdAt = '2026-11-01T00:00:00.000Z';
const project = (projectId: string, name: string): ProjectSummary => ({
  projectId,
  name,
  description: '',
  revision: 1,
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
});
const session = (sessionId: string, projectId: string, title: string, objective = '') =>
  ({
    sessionId,
    projectId,
    choice: null,
    title,
    objective,
    pinned: false,
    revision: 1,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    autoStart: true,
    entries: [],
  }) as WorkSession;
const projects = [project('alpha', 'Alpha'), project('beta', 'Beta')];
const sessions = [
  session('here', 'alpha', 'Release checklist'),
  session('there', 'beta', 'Survey notes', 'moonstone survey of the north wing'),
];

const disposals: (() => Promise<void>)[] = [];
beforeEach(() => {
  fixture.navigate.mockClear();
  fixture.mode = 'server';
  fixture.location = { pathname: '/', search: {}, href: '/' };
  services.server.repository.save.mockClear();
  services.server.automation.prImages.mockClear();
  services.server.automation.prImages.mockImplementation(async () => ({
    config: { mode: 'off' },
    originRepository: null,
  }));
  services.server.automation.createPrReviewSession.mockReset();
  services.server.automation.createPrReviewSession.mockImplementation(async () => ({
    session: { sessionId: 'review', reviewPrOrigin: { repository: 'acme/widgets', number: 128 } },
    created: false,
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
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
});
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

async function mount(
  props: Partial<ComponentProps<typeof Palette>> = {},
  { locale, catalogue }: { locale: 'en' | 'ko'; catalogue: typeof messages } = {
    locale: 'en',
    catalogue: messages,
  },
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const redraw = async (next: Partial<ComponentProps<typeof Palette>>) =>
    act(async () => {
      root.render(
        <IntlProvider locale={locale} messages={catalogue} timeZone="UTC">
          <Palette
            onClose={() => {}}
            onHelp={() => {}}
            sessions={sessions}
            projects={projects}
            projectId="alpha"
            {...props}
            {...next}
          />
        </IntlProvider>,
      );
    });
  await redraw({});
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
  if (!dialog) throw new Error('Missing palette dialog');
  return Object.assign(dialog, { redraw });
}

const options = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[role="option"]')].map((option) =>
    option.textContent?.trim(),
  );
const scopeButton = (container: HTMLElement, name: string) => {
  const group = container.querySelector('[role="group"][aria-label="Find conversations in"]');
  const button = [...(group?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (item) => item.textContent === name,
  );
  if (!button) throw new Error(`Missing scope ${name}`);
  return button;
};

it('searches the current project first and finds another project’s session by purpose in all projects', async () => {
  const container = await mount({ initialQuery: 'moonstone' });
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
  expect(input?.value).toBe('moonstone');
  expect(scopeButton(container, 'Alpha').getAttribute('aria-pressed')).toBe('true');
  expect(options(container).some((text) => text?.includes('Survey notes'))).toBe(false);
  await act(async () => scopeButton(container, 'All projects').click());
  expect(scopeButton(container, 'All projects').getAttribute('aria-pressed')).toBe('true');
  const found = options(container).find((text) => text?.includes('Survey notes'));
  expect(found).toContain('Beta');
});

it('opens a conversation it finds with neither panel nor compose, so the conversation restores its panel', async () => {
  const container = await mount({ initialQuery: 'Release checklist' });
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (!input) throw new Error('Missing palette input');
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/sessions/$sessionId',
    params: { sessionId: 'here' },
  });
});

it('starts on all projects outside a project', async () => {
  const container = await mount({ initialQuery: 'survey', projectId: undefined });
  expect(scopeButton(container, 'All projects').getAttribute('aria-pressed')).toBe('true');
  expect(options(container).some((text) => text?.includes('Survey notes'))).toBe(true);
});

it('names the global search scope before a long query', async () => {
  const query = 'moonstone'.repeat(20);
  const en = await mount({ initialQuery: query });
  expect(scopeButton(en, 'Alpha').getAttribute('aria-pressed')).toBe('true');
  expect(options(en).at(-1)).toBe(`Search all projects for “${query}”`);
  const kr = await mount({ initialQuery: query }, { locale: 'ko', catalogue: ko });
  expect(options(kr).at(-1)).toBe(`모든 프로젝트에서 “${query}” 검색`);
  const empty = await mount();
  expect(options(empty).at(-1)).toBe('Search all projects');
});

it('continues the same query into message and result search in server mode only', async () => {
  const container = await mount({ initialQuery: 'north wing' });
  const searched: unknown[] = [];
  const listen = (event: Event) => searched.push((event as CustomEvent).detail);
  window.addEventListener('corral:search-sessions', listen);
  try {
    const action = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === 'Search all projects for “north wing”',
    );
    if (!action) throw new Error('Missing message search');
    await act(async () => {
      action.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(searched).toEqual(['north wing']);
  } finally {
    window.removeEventListener('corral:search-sessions', listen);
  }
  fixture.mode = 'browser';
  const browser = await mount({ initialQuery: 'north wing' });
  expect(options(browser).some((text) => text === 'Search all projects for “north wing”')).toBe(
    false,
  );
});

it('goes to Needs you and Library, and starts a meeting here', async () => {
  const container = await mount();
  const titles = options(container);
  for (const title of ['Needs you', 'Library']) expect(titles).toContain(title);
  expect(titles).toContain('New meeting in Alpha');
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (!input) throw new Error('Missing palette input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'needs you',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(fixture.navigate).toHaveBeenCalledWith({ to: '/inbox' });
  const meetings: unknown[] = [];
  const listen = (event: Event) => meetings.push((event as CustomEvent).detail);
  window.addEventListener('corral:new-meeting', listen);
  try {
    const again = await mount();
    const row = [...again.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent?.trim() === 'New meeting in Alpha',
    );
    if (!row) throw new Error('Missing New meeting');
    await act(async () => {
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(meetings).toEqual([{ projectId: 'alpha' }]);
  } finally {
    window.removeEventListener('corral:new-meeting', listen);
  }
});

it('has no offline file commands outside a project', async () => {
  const container = await mount({ projectId: undefined, initialQuery: 'replay' });
  expect(container.textContent).not.toContain('Open a replay file');
});

it.each([
  ['en', messages],
  ['ko', ko],
] as const)(
  'finds the run’s stop by “stop”, “중지” and “취소” in %s',
  async (locale, catalogue) => {
    const say = (namespace: string) => {
      const t = createTranslator({ locale, messages: catalogue, namespace: namespace as never });
      return (key: string, values?: Record<string, string | number>) =>
        (t as unknown as (key: string, values?: Record<string, string | number>) => string)(
          key,
          values,
        );
    };
    // The commands the composer registers while a conversation is open.
    setCommands(
      'composer',
      composerCommands({
        tc: say('Composer'),
        tr: say('RunCommands'),
        tStatus: say('RunStatus'),
        ownActive: null,
        focus: () => {},
        run: () => {},
        compact: () => {},
        autocompaction: () => {},
        requestStop: () => {},
        openModels: () => {},
      }),
    );
    try {
      const stop = catalogue.RunCommands.cancelRun;
      for (const query of ['stop', '중지', '취소']) {
        const container = await mount({}, { locale, catalogue });
        const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
        if (!input) throw new Error('Missing palette input');
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
            input,
            query,
          );
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        // Each row's title, without the hint or slash beside it.
        const titles = [
          ...container.querySelectorAll('[role="option"] > span > span:first-child'),
        ].map((title) => title.textContent?.trim());
        expect(titles, query).toContain(stop);
      }
    } finally {
      setCommands('composer', null);
    }
  },
);

// workbench.md 대화 찾기: with nothing typed, the conversations this device used last come first,
// by when each was last entered here or last changed, whichever is later.
const waiting = (n: number): NeedsYouItem => ({
  kind: 'decision',
  projectId: 'alpha',
  sessionId: 's' + n,
  sessionTitle: 'Decision ' + n,
  runId: 'r' + n,
  since: `2026-11-0${n}T00:00:00.000Z`,
  waits: ['approval'],
  detail: null,
});

it('leads with three oldest pending decisions, the inbox, Brief, recent conversations and navigation', async () => {
  const openBrief = vi.fn();
  setCommands('session', [
    { id: 'go:settings', title: 'Go to settings', group: 'Go to', run() {} },
    {
      id: 'session:blocked',
      title: 'Cannot start',
      group: 'Session',
      disabled: true,
      hint: 'No folder',
      run() {},
    },
    { id: 'session:brief', title: 'Open Brief', group: 'Session', run: openBrief },
  ]);
  try {
    const dialog = await mount({
      inboxItems: [
        waiting(4),
        { ...waiting(1), projectId: 'beta', sessionTitle: 'Other project' },
        waiting(3),
        waiting(1),
        waiting(2),
      ],
    });
    const labels = options(dialog);
    expect(labels.slice(0, 7)).toEqual([
      expect.stringContaining('Decision 1'),
      expect.stringContaining('Decision 2'),
      expect.stringContaining('Decision 3'),
      'Needs you',
      'Open Brief',
      expect.stringContaining('Release checklist'),
      'Go to settings',
    ]);
    expect(labels.filter((label) => label?.includes('Decision'))).toHaveLength(3);
    expect(labels.at(-1)).toContain('No folder');
    await act(async () =>
      dialog
        .querySelector('input')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(fixture.navigate).toHaveBeenCalledExactlyOnceWith({
      to: '/sessions/$sessionId',
      params: { sessionId: 's1' },
      search: { panel: 'run', view: 'run', run: 'r1', respond: true },
    });
    expect(openBrief).not.toHaveBeenCalled();
  } finally {
    setCommands('session', null);
  }
});

it('holds the selected pending request through a live update and never activates a different run', async () => {
  const dialog = await mount({ inboxItems: [waiting(3), waiting(2)] });
  const input = dialog.querySelector<HTMLInputElement>('input[role=combobox]');
  if (!input) throw new Error('Missing palette search');
  const key = async (key: string) =>
    act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  await key('ArrowDown');
  const selected = () =>
    document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent;
  expect(selected()).toContain('Decision 3');
  await dialog.redraw({ inboxItems: [waiting(1), waiting(2), waiting(3)] });
  expect(selected()).toContain('Decision 3');
  expect(options(dialog)[0]).toContain('Decision 2');
  await dialog.redraw({ inboxItems: [waiting(1), waiting(2), { ...waiting(3), runId: 'other' }] });
  await key('Enter');
  expect(fixture.navigate).not.toHaveBeenCalled();
  const type = async (query: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('Release');
  expect(options(dialog)[0]).toContain('Release checklist');
  await type('');
  expect(options(dialog)[0]).toContain('Decision 1');
});

it('lists recently visited or changed conversations first while nothing is typed', async () => {
  const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T00:00:00.000Z`;
  const used = [
    { ...session('a', 'alpha', 'Changed lately'), updatedAt: at(20) },
    {
      ...session('b', 'alpha', 'Opened lately'),
      updatedAt: at(2),
      pinned: true,
      readState: { openedAt: at(24), seenRunId: null, latestRunId: null, unread: false },
    },
    { ...session('c', 'alpha', 'Quiet and pinned'), updatedAt: at(1), pinned: true },
  ];
  window.localStorage.clear();
  const container = await mount({ sessions: used });
  const titles = options(container)
    .map((text) => text?.split(' ')[0])
    .filter((word) => word === 'Opened' || word === 'Changed' || word === 'Quiet');
  expect(titles).toEqual(['Opened', 'Changed', 'Quiet']);
  window.localStorage.clear();
});

it('closes on Escape from any control inside it, not only from the search field', async () => {
  const onClose = vi.fn();
  await mount({ onClose });
  const scope = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (button) => button.textContent === 'All projects',
  );
  if (!scope) throw new Error('Missing scope button');
  scope.focus();
  await act(async () => {
    scope.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  expect(onClose).toHaveBeenCalled();
});

// workbench.md 명령 팔레트: a shortcut is drawn one keycap per key, and the row still reads as before.
it('draws a command’s shortcut one keycap per key, with the plus signs still in the row’s words', async () => {
  setCommands('keycaps', [
    {
      id: 'keycaps.one',
      title: 'Fold everything',
      group: 'View',
      shortcut: 'Ctrl+Shift+F',
      run() {},
    },
  ]);
  try {
    const container = await mount();
    const row = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('Fold everything'),
    );
    if (!row) throw new Error('Missing the command row');
    expect([...row.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual([
      'Ctrl',
      'Shift',
      'F',
    ]);
    expect(row.textContent).toContain('Ctrl+Shift+F');
  } finally {
    setCommands('keycaps', null);
  }
});

it('draws a Mac shortcut without plus signs, even when its key is the plus key', async () => {
  setCommands('keycaps', [
    { id: 'keycaps.mac', title: 'Zoom in', group: 'View', shortcut: '⌘⇧+', run() {} },
  ]);
  try {
    const container = await mount();
    const row = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('Zoom in'),
    );
    if (!row) throw new Error('Missing the command row');
    const keys = row.querySelector('kbd')?.parentElement;
    expect([...(keys?.querySelectorAll('kbd') ?? [])].map((key) => key.textContent)).toEqual([
      '⌘',
      '⇧',
      '+',
    ]);
    expect(keys?.textContent).toBe('⌘⇧+');
  } finally {
    setCommands('keycaps', null);
  }
});

it('lists shortcuts with a keycap per key, and names a key button by the keys it shows', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ShortcutTable editable />
      </IntlProvider>,
    );
  });
  const cells = [...container.querySelectorAll<HTMLElement>('dd button[aria-pressed], dd > span')];
  expect(cells.length).toBeGreaterThan(10);
  for (const cell of cells) {
    const caps = [...cell.querySelectorAll('kbd')].map((key) => key.textContent);
    expect(caps.length, cell.textContent ?? '').toBeGreaterThan(0);
    for (const cap of caps) expect(cap === '+' || !cap?.includes('+'), cap ?? '').toBe(true);
    expect(caps.join(cell.textContent?.includes('+') && caps.length > 1 ? '+' : '')).toBe(
      cell.textContent,
    );
  }
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('dd button[aria-pressed]')];
  expect(buttons.length).toBeGreaterThan(5);
  for (const button of buttons)
    expect(button.getAttribute('aria-label')?.startsWith(`${button.textContent}, `)).toBe(true);
  const stash = [...container.querySelectorAll('dt')].find(
    (term) => term.textContent === 'Stash or restore the draft',
  );
  // On the settings page the groups come straight under the page's h1.
  expect(stash?.closest('section')?.querySelector('h2')?.textContent).toBe('Request input');
  expect(stash?.nextElementSibling?.textContent).toBe('Ctrl+S');
  expect(stash?.nextElementSibling?.querySelector('button')).toBeNull();
});

it('asks before clearing changed shortcuts, keeps them on "Keep them", and offers no reset when none changed', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    writeShortcutBindings({});
  });
  const table = (
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ShortcutTable editable />
    </IntlProvider>
  );
  const named = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === name,
    );
  await act(async () => root.render(table));
  expect(named('Reset shortcuts')).toBeUndefined();
  const custom = { palette: { key: 'j', mod: true, alt: false, shift: false } };
  await act(async () => writeShortcutBindings(custom));
  await act(async () => named('Reset shortcuts')?.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'Reset 1 changed shortcut to the default?',
  );
  expect(readShortcutBindings()).toEqual(custom);
  await act(async () => named('Keep them')?.click());
  expect(readShortcutBindings()).toEqual(custom);
  await act(async () => named('Reset shortcuts')?.click());
  await act(async () => named('Reset')?.click());
  expect(readShortcutBindings()).toEqual({});
});

const optionNamed = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent?.trim() === name,
  );
const press = async (option: HTMLElement | undefined) => {
  if (!option) throw new Error('Missing the option');
  await act(async () => {
    option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

it('offers one PR review row for #N in a project, reading nothing until it runs, then opens its Brief', async () => {
  const onClose = vi.fn();
  const container = await mount({ initialQuery: '#128', onClose });
  const create = services.server.automation.createPrReviewSession;
  expect(options(container).filter((text) => text?.startsWith('Open PR'))).toEqual([
    'Open PR #128 for review',
  ]);
  expect(create).not.toHaveBeenCalled();
  await press(optionNamed(container, 'Open PR #128 for review'));
  await act(async () => {});
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]?.[0]).toBe('alpha');
  expect(create.mock.calls[0]?.[1]).toEqual({ commandId: expect.any(String), number: 128 });
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/sessions/$sessionId',
    params: { sessionId: 'review' },
    search: { panel: 'pr', repository: 'acme/widgets', pr: 128, prView: 'brief' },
  });
  expect(onClose).toHaveBeenCalled();
});

it.each([
  ['#0', 'alpha'],
  ['#0128', 'alpha'],
  ['#12a', 'alpha'],
  ['#1234567890', 'alpha'],
  ['#128', undefined],
])('offers no PR review row for %s in project %s', async (query, projectId) => {
  const container = await mount({ initialQuery: query, projectId });
  expect(options(container).some((text) => text?.startsWith('Open PR #'))).toBe(false);
});

it('keeps the palette open and says why a fork PR cannot be reviewed, without a second call while pending', async () => {
  let refuse: (failure: unknown) => void = () => {};
  services.server.automation.createPrReviewSession.mockImplementation(
    () => new Promise((_, reject) => (refuse = reject)),
  );
  const onClose = vi.fn();
  const container = await mount({ initialQuery: '#128', onClose });
  await press(optionNamed(container, 'Open PR #128 for review'));
  await press(optionNamed(container, 'Open PR #128 for review'));
  expect(services.server.automation.createPrReviewSession).toHaveBeenCalledTimes(1);
  await act(async () =>
    refuse(
      new ApiError(
        403,
        'CAPABILITY_DENIED',
        'Only pull requests from the same repository can be reviewed',
      ),
    ),
  );
  const alerts = container.querySelectorAll('[role="alert"]');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent).toBe(messages.CommandPalette.prReviewFork);
  expect(onClose).not.toHaveBeenCalled();
  expect(fixture.navigate).not.toHaveBeenCalled();
});

it('goes to the project’s pull requests only when the project has a GitHub origin', async () => {
  const plain = await mount();
  await act(async () => {});
  expect(services.server.automation.prImages).toHaveBeenCalledWith('alpha');
  expect(optionNamed(plain, 'Pull requests')).toBeUndefined();
  for (const dispose of disposals.splice(0)) await dispose();
  services.server.automation.prImages.mockImplementation(async () => ({
    config: { mode: 'off' },
    originRepository: 'acme/widgets',
  }));
  const github = await mount();
  await act(async () => {});
  const row = optionNamed(github, 'Pull requests');
  const group = row?.closest('[role="group"]');
  const heading = group?.getAttribute('aria-labelledby');
  expect(
    heading ? document.getElementById(heading)?.textContent : group?.textContent?.slice(0, 5),
  ).toBe('Go to');
  await press(row);
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/projects/$projectId',
    params: { projectId: 'alpha' },
    hash: 'pull-requests',
  });
});

it('shows a registered command’s detail on its row, such as who serves a local app', async () => {
  setCommands('session', [
    {
      id: 'preview:candidate:c1',
      title: 'Open localhost:3000',
      group: 'Panel',
      detail: 'Terminal 1',
      keywords: ['localhost'],
      run: () => {},
    },
  ]);
  try {
    const container = await mount({ initialQuery: 'localhost' });
    const row = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('Open localhost:3000'),
    );
    expect(row?.textContent).toContain('Terminal 1');
  } finally {
    setCommands('session', null);
  }
});
