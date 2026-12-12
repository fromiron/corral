// @vitest-environment jsdom
import { ConversationBranchesApi } from '@corral/client';
import type { ConversationBranchDraft } from '@corral/contracts';
import type { RunSummary, SessionEntry, WorkSession } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectsChanged } from '../../projects.ts';
import { sessionRunViews } from '../panelRun.ts';
import type { PendingTray } from './PendingTray.tsx';
import { SessionChat } from './SessionChat.tsx';
import type { SessionConnection } from './SessionConnection.tsx';

type ComposerProps = {
  home?: boolean;
  onWorkFolder?: () => void;
  onFolderAction?: () => void;
  folder?: { access: string };
  conversationInoperable?: boolean;
  revealRun?: (runId: string | null) => boolean;
};
const fixture = vi.hoisted(() => ({
  composer: [] as ComposerProps[],
  mode: 'browser',
  parent: null as WorkSession | null,
  sourceRuns: [] as RunSummary[],
  connection: [] as (SessionConnection | null)[],
  workspaces: null as object | null,
  access: 'unknown' as 'unknown' | 'unlinked' | 'copy',
  search: {} as Record<string, unknown>,
  retained: [] as string[],
  opened: [] as string[],
}));
vi.mock('../../services.tsx', async () => {
  const { sessionStore } = await import('../../../../../packages/react/src/stories/fixtures.tsx');
  const store = sessionStore();
  const open = store.getState().open;
  store.setState({
    open: (runId: string) => {
      fixture.opened.push(runId);
      return open(runId);
    },
  });
  const retainRun = (runId: string) => {
    fixture.retained.push(runId);
    return () => {};
  };
  return {
    useServices: () => ({
      mode: fixture.mode,
      repository: { getSession: async () => fixture.parent },
      transport: { listRuns: async () => fixture.sourceRuns },
      runFor: () => store,
      sessionFor: () => store,
      retainRun,
      workspaces: fixture.workspaces,
    }),
  };
});
vi.mock('../../pages/FilesViews.tsx', () => ({ useBinding: () => ({ binding: null }) }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: async () => {} }),
  useNavigate: () => async () => {},
  Link: ({
    children,
    params,
    ...props
  }: {
    children?: ReactNode;
    params?: { sessionId: string };
    className?: string;
  }) => (
    <a {...props} href={params ? `/sessions/${params.sessionId}` : '#'}>
      {children}
    </a>
  ),
}));
vi.mock('../../router.tsx', () => ({ sessionRoute: { useSearch: () => fixture.search } }));
vi.mock('../MeetingHandoff.tsx', () => ({ MeetingHandoffLinks: () => null }));
vi.mock('../WorkFolderNotice.tsx', () => ({
  useFolderAccess: () => ({ access: fixture.access, git: true, setup: null }),
}));
// Keep the empty tray's composer slot without subscribing to runs beyond the one presented.
vi.mock('./PendingTray.tsx', () => ({
  PendingTray: ({ render }: Parameters<typeof PendingTray>[0]) => (render ? render(null) : null),
}));
vi.mock('./SessionEntries.tsx', () => ({
  EntryCard: ({ entry }: { entry: SessionEntry }) => <p>{entry.text}</p>,
  RunCard: () => null,
}));
vi.mock('./Composer.tsx', async () => {
  const { useSessionConnection } = await import('./SessionConnection.tsx');
  return {
    Composer: (props: ComposerProps) => {
      fixture.composer.push(props);
      // The link to the server, as the composer's activity bar reads it.
      fixture.connection.push(useSessionConnection());
      return <textarea data-testid="composer" aria-label="Request" />;
    },
  };
});

const cleanup: (() => void)[] = [];
beforeEach(() => {
  fixture.mode = 'browser';
  fixture.parent = null;
  fixture.sourceRuns = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.composer = [];
  fixture.connection = [];
  fixture.workspaces = null;
  fixture.access = 'unknown';
  fixture.search = {};
  fixture.retained = [];
  fixture.opened = [];
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const session = (entries: SessionEntry[] = []): WorkSession => ({
  sessionId: 'session_home',
  projectId: 'project',
  corralId: null,
  auto: null,
  title: 'New conversation',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-11-09T00:00:00Z',
  updatedAt: '2026-11-09T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries,
});

async function show(
  value: WorkSession,
  {
    runs = [],
    active = null,
    liveRunId = null,
    conversationInoperable = false,
    onPlace,
  }: {
    runs?: RunSummary[];
    active?: RunSummary | null;
    liveRunId?: string | null;
    conversationInoperable?: boolean;
    onPlace?: (message: string | undefined) => void;
  } = {},
) {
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
        <SessionChat
          connection={{ lost: false, retry: () => {} }}
          session={value}
          team={null}
          corrals={[]}
          runs={runs}
          active={active}
          liveRunId={liveRunId}
          conversationInoperable={conversationInoperable}
          onChange={() => {}}
          reference={null}
          onReferenceUsed={() => {}}
          onPanel={() => {}}
          {...(onPlace ? { onPlace } : {})}
        />
      </IntlProvider>,
    ),
  );
  return container;
}

it('an empty session centers its title above the composer, which offers start suggestions', async () => {
  const container = await show(session());
  expect(container.querySelector('[data-empty-centered]')).not.toBeNull();
  const heading = container.querySelector('h2');
  expect(heading?.textContent).toBe(messages.Desktop.homeTitle);
  const composer = container.querySelector('[data-testid="composer"]');
  // The composer comes directly after the title, and knows it is the home composition.
  expect(
    heading && composer
      ? heading.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING
      : 0,
  ).toBeTruthy();
  expect(fixture.composer.at(-1)?.home).toBe(true);
  // No explanatory caption under the title.
  expect(container.querySelectorAll('section p')).toHaveLength(0);
});

it('returns to the conversation layout once a request exists', async () => {
  const container = await show(
    session([
      {
        entryId: 'first',
        intent: 'next',
        text: 'First request',
        state: 'started',
        createdAt: '2026-11-09T00:00:00Z',
        runId: null,
        executionId: null,
        detail: null,
      },
    ]),
  );
  expect(container.querySelector('[data-empty-centered]')).toBeNull();
  expect(container.querySelector('h2')).toBeNull();
  expect(container.textContent).toContain('First request');
  expect(fixture.composer.at(-1)?.home).toBe(false);
});

it('offers the folder step in the composer row, and does not repeat it above the conversation', async () => {
  fixture.workspaces = {};
  await show(session());
  expect(fixture.composer.at(-1)?.onWorkFolder).toBeTypeOf('function');
  expect(fixture.composer.at(-1)?.onFolderAction).toBeUndefined();
  fixture.access = 'unlinked';
  const container = await show(session());
  expect(fixture.composer.at(-1)?.onFolderAction).toBeTypeOf('function');
  expect(fixture.composer.at(-1)?.folder?.access).toBe('unlinked');
  expect(fixture.composer.at(-1)?.onWorkFolder).toBeUndefined();
  // The notice lives in the composer. The conversation above does not repeat it.
  expect(container.textContent).not.toContain(messages.Sessions.agentNoFiles);
});

it('the session chat leaves a lost connection to the composer’s activity bar, with nothing above or in the conversation', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const retry = vi.fn();
  const entry: SessionEntry = {
    entryId: 'first',
    intent: 'next',
    text: 'First request',
    state: 'started',
    createdAt: '2026-11-09T00:00:00Z',
    runId: null,
    executionId: null,
    detail: null,
  };
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SessionChat
          connection={{ lost: true, retry }}
          session={session([entry])}
          team={null}
          corrals={[]}
          runs={[]}
          active={null}
          liveRunId={null}
          conversationInoperable={false}
          onChange={() => {}}
          reference={null}
          onReferenceUsed={() => {}}
          onPanel={() => {}}
        />
      </IntlProvider>,
    ),
  );
  const view = container.querySelector('[data-chat-view]');
  const timeline = container.querySelector('[data-testid="chat-timeline"]');
  const composer = container.querySelector('[data-testid="chat-composer"]');
  if (!view || !timeline || !composer) throw new Error('Session chat missing');
  // The conversation itself says nothing of it: no alert, no notice in or above the timeline.
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
  expect(container.textContent).not.toContain(messages.Activity.connectionLost);
  expect(container.textContent).not.toContain(messages.Sessions.connectionLost);
  expect(view.parentElement?.firstElementChild).toBe(view);
  // The composer, in the composer's place, reads the lost link and its retry.
  expect(composer.querySelector('[data-testid="composer"]')).not.toBeNull();
  const seen = fixture.connection.at(-1);
  expect(seen?.lost).toBe(true);
  seen?.retry();
  expect(retry).toHaveBeenCalledOnce();
});

const run = (runId: string): RunSummary => ({
  runId,
  status: 'running',
  corralId: 'team',
  projectId: 'project',
  sessionId: 'session_home',
  startedAt: '2026-11-09T00:00:00Z',
});
const asked = (runId: string): SessionEntry => ({
  entryId: `entry_${runId}`,
  intent: 'next',
  text: `Request of ${runId}`,
  state: 'started',
  createdAt: '2026-11-09T00:00:00Z',
  runId,
  executionId: null,
  detail: null,
});

it.each([
  ['the conversation can be operated', false],
  ['a maximized panel or a drawer covers the conversation', true],
] as const)(
  'hands the composer whether the conversation is covered: %s',
  async (_name, covered) => {
    await show(session([asked('run_live')]), {
      runs: [run('run_live')],
      active: run('run_live'),
      liveRunId: 'run_live',
      conversationInoperable: covered,
    });
    expect(fixture.composer.at(-1)?.conversationInoperable).toBe(covered);
  },
);

it('follows and keeps open the active run while a run tab shows a past one', async () => {
  const runs = [{ ...run('run_old'), status: 'succeeded' as const }, run('run_live')];
  const views = sessionRunViews(runs, []);
  // The address selects the past run; the conversation does not follow it.
  fixture.search = { panel: 'run', run: 'run_old' };
  await show(session([asked('run_live')]), {
    runs,
    active: run('run_live'),
    liveRunId: views.liveRunId,
  });
  expect(fixture.retained).toEqual(['run_live']);
  expect(fixture.opened).toEqual(['run_live']);
});

it("brings a run's item into the conversation's window: its request, or the run itself", async () => {
  const onPlace = vi.fn();
  await show(session([asked('run_asked')]), {
    runs: [run('run_asked'), run('run_loose')],
    active: run('run_asked'),
    onPlace,
  });
  const reveal = fixture.composer.at(-1)?.revealRun;
  // The request that started it.
  expect(reveal?.('run_asked')).toBe(true);
  expect(onPlace).toHaveBeenLastCalledWith('entry_run_asked');
  // A run no request names is its own item.
  expect(reveal?.('run_loose')).toBe(true);
  expect(onPlace).toHaveBeenLastCalledWith('run_loose');
  // The conversation has no item for a run of another session.
  onPlace.mockClear();
  expect(reveal?.('run_elsewhere')).toBe(false);
  expect(onPlace).not.toHaveBeenCalled();
  // Done: the place is let go, so the next View goes there again.
  reveal?.(null);
  expect(onPlace).toHaveBeenLastCalledWith(undefined);
});

it('reopens a branch after parent deletion with its fixed history and a single origin without identifiers', async () => {
  fixture.mode = 'server';
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  const child = session();
  const anchor = {
    kind: 'answer',
    runId: 'opaque_parent_run',
    artifactVersionId: 'opaque_answer',
  } as const;
  vi.spyOn(ConversationBranchesApi.prototype, 'points').mockResolvedValue({
    request: null,
    answer: { anchor, checkpoint: null },
  });
  const draft: ConversationBranchDraft = {
    sessionId: child.sessionId,
    projectId: child.projectId,
    title: child.title,
    sourceSessionId: 'deleted_parent_id',
    anchor,
    inclusive: true,
    turns: [
      {
        runId: 'opaque_parent_run',
        request: 'Fix the list',
        answer: 'The list is fixed.',
        artifactVersionId: 'opaque_answer',
        status: 'succeeded',
        references: [],
      },
    ],
    composer: null,
    files: { kind: 'current', source: 'none', head: null, tree: null },
  };
  vi.spyOn(ConversationBranchesApi.prototype, 'read').mockResolvedValue(draft);
  const open = vi
    .spyOn(ConversationBranchesApi.prototype, 'open')
    .mockResolvedValue({ ...draft, sessionId: 'grandchild', sourceSessionId: child.sessionId });
  const screen = await show(child);
  expect(screen.textContent).toContain('Fix the list');
  expect(screen.textContent).toContain('The list is fixed.');
  expect(screen.textContent?.match(/Through this answer/g)).toHaveLength(1);
  expect(screen.textContent).toContain('No files');
  expect(screen.textContent).not.toContain('deleted_parent_id');
  expect(screen.textContent).not.toContain('opaque_parent_run');
  expect(screen.querySelector('h2')).toBeNull();
  const fork = screen.querySelector<HTMLButtonElement>('button[aria-label="Branch here"]');
  expect(fork).not.toBeNull();
  await act(async () => fork?.click());
  expect(open).toHaveBeenCalledWith(
    child.sessionId,
    expect.objectContaining({ anchor, files: { kind: 'current' } }),
  );
});

it('links the living source once and names its own numbered request and selected files', async () => {
  fixture.mode = 'server';
  fixture.parent = { ...session(), sessionId: 'parent', title: 'Order list' };
  fixture.sourceRuns = ['first_run', 'second_run'].map((runId, i) => ({
    runId,
    projectId: 'project',
    sessionId: 'parent',
    corralId: 'crew',
    startedAt: `2026-11-09T00:0${i}:00Z`,
    status: 'succeeded',
  }));
  const child = session();
  vi.spyOn(ConversationBranchesApi.prototype, 'read').mockResolvedValue({
    sessionId: child.sessionId,
    projectId: 'project',
    title: child.title,
    sourceSessionId: 'parent',
    anchor: { kind: 'request', runId: 'second_run' },
    inclusive: false,
    turns: [],
    composer: { text: 'Edit this request', references: [] },
    files: {
      kind: 'checkpoint',
      source: 'copy',
      head: 'a'.repeat(40),
      tree: 'b'.repeat(40),
      checkpointId: 'private_checkpoint',
      manifestHash: 'a'.repeat(64),
    },
  });
  const screen = await show(child);
  const source = screen.querySelector('a[href="/sessions/parent"]');
  expect(source?.textContent).toBe('Order list');
  expect(source?.parentElement?.textContent).toContain('Before request #2');
  expect(source?.parentElement?.textContent).toContain(messages.MessageBranch.then.label);
  expect(screen.textContent).not.toContain('private_checkpoint');
  fixture.parent = null;
  await act(async () => projectsChanged());
  expect(screen.querySelector('a[href="/sessions/parent"]')).toBeNull();
  expect(screen.textContent).toContain('Before this request');
});
