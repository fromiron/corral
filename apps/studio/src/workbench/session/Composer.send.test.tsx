// @vitest-environment jsdom
import { ApiError, RestCorralRepository } from '@corral/client';
import type {
  ContextUsageSnapshot,
  ConversationBranchDraft,
  ImageAttachment,
  PermissionMode,
  RunEvent,
  RunReference,
  TextAttachment,
} from '@corral/contracts';
import { ASSISTANT_PROJECT_ID } from '@corral/contracts';
import type {
  RunProjection,
  RunSummary,
  SessionEntry,
  SessionResult,
  WorkSession,
} from '@corral/core';
import { createTextAttachment, emptyProjection, queuedSessionCommandId } from '@corral/core';
import type { AnswerAsRequest } from '@corral/react/components';
import { Gate, runSnapshot } from '@corral/testkit';
import { act, createRef, type ReactNode, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import korean from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { runShortcut, setCommands } from '../../commandRegistry.ts';
import { appendComposerAttachment, beginAttachmentCapture } from '../context/bridge.ts';
import { permissionServer } from '../conversationPermission.testing.ts';
import { changePreferences } from '../preferences.ts';
import { memoryPromptStash } from '../promptStash.testing.ts';
import { editRequest } from '../RefusalHelp.tsx';
import { readComposerDraft, writeComposerDraft } from '../sessionDraft.ts';
import type { FolderState } from '../WorkFolderNotice.tsx';
import { ChatWidgetProvider } from '../widgets/useChatWidgets.tsx';
import { Composer } from './Composer.tsx';
import { submissionRecovery } from './composer/recovery.ts';
import { forgetSubmissions } from './composer/useSubmission.ts';

// features/composer-flow.md "전송", "합류 대상", "대기 요청과 넘겨받기": what the composer sends
// while a run goes, where it goes, and that the server, not the page, starts queued requests.

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  navigate: vi.fn(),
  invalidate: vi.fn(async () => {}),
  profiles: null as unknown[] | null,
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../router.tsx', () => ({ sessionRoute: {}, runRoute: {} }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    ref,
    search,
  }: {
    children: ReactNode;
    ref?: Ref<HTMLAnchorElement>;
    search?: Record<string, string>;
  }) => (
    <a
      ref={ref}
      href={search?.group ? '/compare?' + new URLSearchParams(search).toString() : '#session'}
    >
      {children}
    </a>
  ),
  useNavigate: () => fixture.navigate,
  useRouter: () => ({
    invalidate: fixture.invalidate,
    state: { location: { href: '/sessions/session' } },
  }),
}));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/' }) }),
  settingsInteractionBlocked: () => false,
}));
vi.mock('../useModels.ts', () => ({
  useModelProfiles: () => fixture.profiles,
}));
vi.mock('../useMentionSearch.ts', () => ({
  useMentionSearch: () => async () => ({ items: [], unread: [] }),
}));

// jsdom has no Web Animations; the kit's menus and scroll areas ask for them.
Element.prototype.getAnimations ??= () => [];

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
  setCommands('composer', null);
  fixture.profiles = null;
  forgetSubmissions(baseSession, 'host');
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const baseSession: WorkSession = {
  sessionId: 'session',
  projectId: 'project',
  choice: { modelProfile: 'model-a' },
  title: 'Session',
  objective: '',
  pinned: false,
  revision: 3,
  createdAt: '2026-11-13T00:00:00Z',
  updatedAt: '2026-11-13T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries: [],
};
const running: RunSummary = {
  runId: 'run_live',
  status: 'running',
  requestId: 'run_live',
  round: 1,
  projectId: 'project',
  sessionId: 'session',
  startedAt: '2026-11-13T00:00:00Z',
};
const ended: RunSummary = { ...running, status: 'succeeded' };

function execution(id: string, shortName: string, status: string) {
  return {
    executionId: id,
    name: shortName === 'writer' ? 'Writer' : shortName === 'review' ? 'Review' : shortName,
    purpose: shortName === 'writer' ? 'main' : shortName === 'adv' ? 'advisor' : 'inspect',
    taskId: `task_${id}`,
    attemptNo: 1,
    status,
    activity: null,
    waitingOn: null,
    modelCallIds: [],
    error: null,
  } as never;
}

function projection(
  executions: Record<string, string> = { exec_writer: 'active' },
  runId = 'run_live',
  status: RunProjection['status'] = 'running',
) {
  const value = emptyProjection(runId);
  value.status = status;
  value.executionOrder = Object.keys(executions);
  for (const [id, status] of Object.entries(executions))
    value.executions[id] = execution(id, id.replace('exec_', ''), status);
  return value;
}

type RunState = {
  runId: string;
  events: RunEvent[];
  projection: RunProjection | null;
  initialLoadSeq?: number | null | undefined;
  snapshot: ReturnType<typeof runSnapshot> | null;
  streamError: string | null;
  missingRunId: string | null;
  open: (runId: string) => Promise<void>;
  pendingCommandIds: string[];
  sendCommand: (command: Record<string, unknown>) => Promise<unknown>;
};

async function mount({
  active = running as RunSummary | null,
  executions = { exec_writer: 'active' } as Record<string, string>,
  session = baseSession,
  queued = [] as SessionEntry[],
  sendKey,
  locale = 'en',
  mode = 'server',
  runState = {},
  branchDraft,
  folder,
  workspaces = null,
  automation,
  models = null,
  harnesses = null,
  permission = null,
  onGoalShown,
}: {
  active?: RunSummary | null;
  executions?: Record<string, string>;
  session?: WorkSession;
  queued?: SessionEntry[];
  sendKey?: 'enter' | 'mod-enter';
  locale?: 'en' | 'ko';
  mode?: 'server' | 'browser';
  /** The run's record as the store holds it at first. */
  runState?: Partial<RunState>;
  branchDraft?: ConversationBranchDraft;
  folder?: FolderState;
  /** The server's files and images; none in a browser demo. */
  workspaces?: Record<string, unknown> | null;
  automation?: Record<string, unknown>;
  /** The server's model settings; none unless a test reads them. */
  models?: Record<string, unknown> | null;
  harnesses?: Record<string, unknown> | null;
  /** The mode the conversation remembers; none follows the default. */
  permission?: PermissionMode | null;
  onGoalShown?: () => void;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const permissions = permissionServer(permission);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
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
  changePreferences({ sendKey: sendKey ?? 'enter', followUp: 'join' });
  // The run's command path, as the run store keeps it: an id, the command pending until its
  // receipt, then the transport.
  let issued = 0;
  const storeSend = vi.fn(async (command: Record<string, unknown>) => {
    const commandId = `cmd_run_${++issued}`;
    store.setState({ pendingCommandIds: [...store.getState().pendingCommandIds, commandId] });
    try {
      return await sendCommand({
        ...command,
        schemaVersion: '0.1',
        commandId,
        runId: store.getState().runId,
      });
    } finally {
      store.setState({
        pendingCommandIds: store.getState().pendingCommandIds.filter((id) => id !== commandId),
      });
    }
  });
  const store: StoreApi<RunState> = createStore<RunState>(() => ({
    runId: 'run_live',
    projection: projection(executions),
    snapshot: runSnapshot(),
    streamError: null,
    missingRunId: null,
    events: [],
    artifactTexts: {},
    open: vi.fn(async () => {}),
    pendingCommandIds: [],
    sendCommand: storeSend,
    ...runState,
  }));
  const sendCommand = vi.fn(async (command: { commandId: string } & Record<string, unknown>) => ({
    commandId: command.commandId,
    runId: 'run_live',
    status: 'queued',
    acceptedSeq: 4,
    target: 'execution:exec_writer',
    requestedBoundary: 'next_request',
    relatedEventIds: [],
  }));
  let current = session;
  const repository = {
    getSession: vi.fn(async () => ({ ...current, entries: [...current.entries, ...queued] })),
    get: vi.fn(async () => null),
    addSessionEntry: vi.fn(async (_sessionId: string, _entry: unknown) => ({
      ok: true,
      session: current,
    })),
    updateSessionEntry: vi.fn(async (): Promise<SessionResult> => ({ ok: true, session: current })),
    updateSession: vi.fn(async (_sessionId: string, change: { autoStart?: boolean }) => {
      current = { ...current, ...change, revision: current.revision + 1 };
      return { ok: true, session: current };
    }),
  };
  const startRun = vi.fn(async (_request: unknown, _signal?: AbortSignal) => ({
    runId: 'run_new',
    receipt: { commandId: 'x', accepted: true },
  }));
  const getReceipt = vi.fn(async (_runId: string, _commandId: string) => null as unknown);
  fixture.services = {
    promptStash: memoryPromptStash().stash,
    repository,
    transport: {
      sendCommand,
      getReceipt,
      getSnapshot: vi.fn(async () => ({ projection: store.getState().projection, seq: 1 })),
      getRunSnapshot: vi.fn(async () => runSnapshot()),
      prepareRun: vi.fn(async () => ({ ready: true, problems: [] })),
      startRun,
    },
    runFor: () => store,
    retainRun: () => () => {},
    mode,
    live: true,
    workspaceId: 'host',
    workspaces,
    automation,
    models,
    harnesses,
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const answerRef = createRef<AnswerAsRequest>();
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = async (run: RunSummary | null, next: WorkSession = current) => {
    current = next;
    const withWidget = (composer: ReactNode) =>
      runState.events && run ? (
        <ChatWidgetProvider
          sessionId={next.sessionId}
          presentationRunId={run.runId}
          live={run.status === 'running'}
          runIds={[run.runId]}
        >
          {composer}
        </ChatWidgetProvider>
      ) : (
        composer
      );
    await act(async () =>
      root.render(
        <IntlProvider locale={locale} messages={locale === 'ko' ? korean : messages} timeZone="UTC">
          {withWidget(
            <Composer
              answerRef={answerRef}
              session={next}
              {...(branchDraft ? { branchDraft } : {})}
              runs={run ? [run] : []}
              active={run}
              queued={queued}
              onChange={() => {}}
              reference={null}
              onReferenceUsed={() => {}}
              {...(folder ? { folder } : {})}
              {...(onGoalShown ? { onGoalShown } : {})}
            />,
          )}
        </IntlProvider>,
      ),
    );
  };
  await render(active);
  const box = () => container.querySelector('textarea') as HTMLTextAreaElement;
  const type = async (value: string) => {
    await act(async () => {
      box().focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        box(),
        value,
      );
      box().setSelectionRange(value.length, value.length);
      box().dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const press = async (init: KeyboardEventInit = {}) => {
    await act(async () => {
      box().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
      );
    });
    await act(async () => {});
  };
  const keysLine = () => container.querySelector('[data-slot="composer-keys"]');
  const targetButton = () =>
    container.querySelector<HTMLButtonElement>('[data-slot="composer-target"]');
  return {
    permissions,
    answerRef,
    container,
    store,
    getReceipt,
    sendCommand,
    storeSend,
    repository,
    startRun,
    render,
    type,
    press,
    keysLine,
    targetButton,
    box,
  };
}

const steerPayload = (sendCommand: ReturnType<typeof vi.fn>) =>
  (sendCommand.mock.calls.at(-1)?.[0] as { payload: Record<string, unknown> } | undefined)?.payload;

const sendToTrigger = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.getAttribute('aria-label')?.startsWith(messages.Composer.sendTo.label),
  );
async function chooseSendTo(container: HTMLElement, label: string) {
  await act(async () => sendToTrigger(container)?.click());
  const option = await pickerOption(label);
  await act(async () => option.click());
}
const buttonSaying = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === label,
  );
async function openCompare() {
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        `button[aria-label="${messages.Composer.attachmentActions}"]`,
      )
      ?.click(),
  );
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
      node.textContent?.includes(messages.Attempts.launch),
    );
    expect(found).toBeDefined();
    return found;
  });
  await act(async () => item?.click());
}

async function pickerOption(label: string) {
  return vi.waitFor(
    () => {
      const option = [
        ...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'),
      ].find((row) => row.textContent?.includes(label));
      expect(option, label).toBeDefined();
      return option!;
    },
    { timeout: 10_000 },
  );
}

it('opens recent issues and PRs at # and pins only the filtered choice', async () => {
  const recent = vi
    .spyOn(RestCorralRepository.prototype, 'githubCandidates')
    .mockImplementation(async (_id, q) => ({
      items: q
        ? [{ number: 22, title: 'Fix parser', kind: 'pull_request' }]
        : [
            { number: 17, title: 'Build hangs', kind: 'issue' },
            { number: 22, title: 'Fix parser', kind: 'pull_request' },
          ],
    }));
  const attachment = createTextAttachment('parser.md', 'text/markdown', 'Pull request');
  const pinContext = vi.fn(async () => ({ attachment }));
  try {
    const f = await mount({ active: null, workspaces: { worktree: async () => null, pinContext } });
    await f.type('#');
    expect((await pickerOption('Build hangs')).textContent).toContain('Issue');
    expect((await pickerOption('Fix parser')).textContent).toContain('PR');
    expect(pinContext).not.toHaveBeenCalled();
    recent.mockResolvedValueOnce({ items: [] });
    await f.type('#unknown');
    await vi.waitFor(() =>
      expect(document.querySelector('[role="listbox"]')?.textContent).toBe(
        messages.Composer.noGitHub,
      ),
    );
    await f.type('#par');
    await vi.waitFor(() => expect(recent).toHaveBeenCalledWith('session', 'par'));
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain('Build hangs');
    await pickerOption('Fix parser');
    await f.press();
    expect(pinContext).toHaveBeenCalledWith('session', { kind: 'github_number', number: 22 });
    expect(f.box().value).toBe('#22 ');
  } finally {
    recent.mockRestore();
  }
});

it.each([true, false])(
  'picks one skill in the existing slash menu and sends its exact version (running=%s)',
  async (active) => {
    const skills = ['Draft', 'Verify'].map((name, i) => ({
      kind: 'skill',
      name,
      resourceHash: (i ? 'b' : 'a').repeat(64),
      entry: name + '/SKILL.md',
      resource: { trustedAt: '2026-01-01' },
    }));
    const harnesses = { entries: async () => skills, packages: async () => [] };
    const f = await mount({ active: active ? running : null, harnesses });
    for (const name of ['Draft', 'Verify']) {
      await f.type('/skill:' + name.toLowerCase());
      await pickerOption(name);
      await f.press();
      expect(f.box().value.trim()).toBe('');
      expect(f.container.querySelector(`button[aria-label="Remove ${name}"]`)).toBeTruthy();
    }
    expect(f.container.querySelector('button[aria-label="Remove Draft"]')).toBeNull();
    if (!active) {
      await act(async () =>
        f.container.querySelector<HTMLButtonElement>('button[aria-label="Remove Verify"]')!.click(),
      );
      expect(readComposerDraft('session').skill).toBeUndefined();
      await f.type('/skill:nosuchskill');
      await vi.waitFor(() =>
        expect(document.querySelector('[role="listbox"]')?.textContent).toBe(
          messages.Composer.noSkill,
        ),
      );
      await f.type('/skill:verify');
      await pickerOption('Verify');
      await f.press();
    }
    await f.type('Check the build');
    if (active)
      expect(
        f.container.querySelector('button[aria-label="Send"]')?.getAttribute('aria-description'),
      ).toBe(messages.Composer.destination.queue);
    if (!active) {
      f.startRun.mockRejectedValueOnce(new Error('lost response'));
      await f.press();
      expect(f.container.querySelector('button[aria-label="Remove Verify"]')).toBeTruthy();
      expect(f.box().value).toBe('Check the build');
    }
    await f.press();
    const invokedSkill = { resourceHash: skills[1]!.resourceHash, entry: skills[1]!.entry };
    if (active) {
      expect(f.repository.addSessionEntry).toHaveBeenCalledWith(
        'session',
        expect.objectContaining({
          intent: 'queue',
          start: expect.objectContaining({ invokedSkill }),
        }),
        expect.any(AbortSignal),
      );
      expect(f.sendCommand).not.toHaveBeenCalled();
    } else {
      expect(f.startRun).toHaveBeenCalledWith(
        expect.objectContaining({ brief: 'Check the build', invokedSkill }),
        expect.anything(),
      );
      expect(f.startRun.mock.calls[1]?.[0]).toEqual(f.startRun.mock.calls[0]?.[0]);
    }
    expect(f.container.querySelector('button[aria-label="Remove Verify"]')).toBeNull();
  },
);

it('keeps what was typed before the next frame after a skill is picked', async () => {
  const skills = ['Draft', 'Verify'].map((name, i) => ({
    kind: 'skill',
    name,
    resourceHash: (i ? 'b' : 'a').repeat(64),
    entry: name + '/SKILL.md',
    resource: { trustedAt: '2026-01-01' },
  }));
  const harnesses = { entries: async () => skills, packages: async () => [] };
  const f = await mount({ active: null, harnesses });
  await f.type('/skill:draft');
  await pickerOption('Draft');
  const frames: FrameRequestCallback[] = [];
  const nextFrame = globalThis.requestAnimationFrame;
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  await f.press();
  await f.type('/skill:verify');
  vi.stubGlobal('requestAnimationFrame', nextFrame);
  await act(async () => {
    for (const frame of frames.splice(0)) frame(0);
  });
  expect(f.box().selectionStart).toBe('/skill:verify'.length);
  await pickerOption('Verify');
});

describe('sending while a run goes', () => {
  it('sends a normal message to the main agent immediately without asking for a target', async () => {
    const f = await mount();
    expect(f.targetButton()).toBeFalsy();
    await f.type('Run the tests too');
    await f.press();
    expect(f.sendCommand).toHaveBeenCalledTimes(1);
    expect(f.sendCommand.mock.calls[0]?.[0]).toMatchObject({
      type: 'steer',
      runId: 'run_live',
      payload: {
        targetExecutionId: 'exec_writer',
        text: 'Run the tests too',
        delivery: 'interrupt',
      },
    });
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ intent: 'steer', state: 'sent', executionId: 'exec_writer' }),
    );
  });

  it('uses the follow-up setting for the next draft and keeps explicit routing', async () => {
    const f = await mount();
    await f.type('Keep the current target');
    await act(async () => changePreferences({ followUp: 'queue' }));
    await f.press();
    expect(f.sendCommand).toHaveBeenCalledOnce();
    const input = f.box().closest('[data-slot="composer-host"]');
    expect(input?.querySelector('[data-testid="composer-stop"]')).not.toBeNull();
    expect(sendToTrigger(f.container)).toBeUndefined();
    await f.type('Do this afterwards');
    expect(sendToTrigger(f.container)?.textContent).toContain(messages.Composer.sendTo.next);
    await act(async () => changePreferences({ followUp: 'join' }));
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text: 'Do this afterwards' });
    await act(async () => changePreferences({ followUp: 'queue' }));
    await f.type('Send this one immediately');
    await chooseSendTo(f.container, messages.Composer.sendTo.now);
    await f.press();
    expect(f.sendCommand).toHaveBeenCalledTimes(2);
    expect(steerPayload(f.sendCommand)).toMatchObject({ text: 'Send this one immediately' });
    await f.type('Back to my default');
    expect(sendWhy(f.container)).toBe(messages.Composer.destination.queue);
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text: 'Back to my default' });
  });

  it('starts immediately when idle with the queue default', async () => {
    const f = await mount({ active: null });
    await act(async () => changePreferences({ followUp: 'queue' }));
    await f.type('An independent request');
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'next' });
  });

  it('uses the normal send key to steer and Alt+Enter to queue', async () => {
    const f = await mount();
    await f.type('Look at session.ts');
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({ delivery: 'interrupt' });
    await f.type('Then write the summary');
    await f.press({ altKey: true });
    expect(f.sendCommand).toHaveBeenCalledTimes(1);
    expect(f.repository.addSessionEntry).toHaveBeenLastCalledWith(
      'session',
      expect.objectContaining({
        intent: 'queue',
        state: 'queued',
        text: 'Then write the summary',
        start: { choice: { modelProfile: 'model-a' }, mode: 'live' },
      }),
      expect.any(AbortSignal),
    );
  });

  it('respects Mod+Enter as the configured send key during work', async () => {
    const f = await mount({ sendKey: 'mod-enter' });
    await f.type('Shorter');
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    await f.press({ ctrlKey: true });
    expect(steerPayload(f.sendCommand)).toMatchObject({ delivery: 'interrupt' });
  });

  it('delivers once a pending decision allows another model request', async () => {
    const f = await mount({ executions: { exec_writer: 'waiting_approval' } });
    await f.type('Use the smaller fix');
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({
      targetExecutionId: 'exec_writer',
      delivery: 'next_request',
    });
  });

  it('keeps a normal message when only an investigation remains and queues only on request', async () => {
    const f = await mount({ executions: { exec_writer: 'succeeded', exec_research: 'active' } });
    await f.type('Look again');
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('Look again');
    await f.press({ altKey: true });
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text: 'Look again' });
  });

  it('carries a text attachment to the active agent', async () => {
    const attachment: TextAttachment = createTextAttachment('notes.md', 'text/markdown', 'notes');
    writeComposerDraft('session', {
      text: 'Use these notes',
      references: [],
      attachments: [attachment],
    });
    const f = await mount();
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({
      delivery: 'interrupt',
      attachments: [attachment],
    });
  });

  it('a draft started while idle goes to the main agent when a run starts', async () => {
    const f = await mount({ active: null });
    await f.type('Keep going');
    await f.render(running);
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({ targetExecutionId: 'exec_writer' });
  });

  it('binds a follow-up typed after acceptance but before the run list refreshes', async () => {
    const f = await mount({ active: null });
    const refresh = Promise.withResolvers<void>();
    await f.type('Start work');
    fixture.invalidate.mockReturnValueOnce(refresh.promise);
    try {
      await f.press();
      expect(f.box().value).toBe('');
      await f.type('Follow up immediately');
      expect(readComposerDraft('session').steering?.runId).toBe('run_new');
    } finally {
      await act(async () => refresh.resolve());
    }
    await f.render({ ...ended, runId: 'run_new' });
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    expect(f.box().value).toBe('Follow up immediately');
    expect(f.container.textContent).toContain(messages.Composer.sendJoinAsNew);
  });

  it('keeps the queue preference for a draft typed while the accepted run is loading', async () => {
    const f = await mount({ active: null });
    await act(async () => changePreferences({ followUp: 'queue' }));
    await f.type('Start work');
    await f.press();
    expect(f.box().value).toBe('');
    await f.type('An independent task');
    await act(async () => changePreferences({ followUp: 'join' }));
    await f.render({ ...running, runId: 'run_new' });
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text: 'An independent task' });
    expect(f.sendCommand).not.toHaveBeenCalled();
  });

  it('requires an explicit new request if the run ended before sending', async () => {
    const g = await mount({ active: running });
    await g.type('Next part');
    await g.render(ended);
    await g.press();
    expect(g.startRun).not.toHaveBeenCalled();
    expect(g.sendCommand).not.toHaveBeenCalled();
    expect(g.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(g.box().value).toBe('Next part');
    const sendAsNew = [...g.container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === messages.Composer.sendJoinAsNew,
    );
    expect(sendAsNew).toBeDefined();
    await act(async () => sendAsNew?.click());
    expect(g.startRun).toHaveBeenCalledTimes(1);
    expect(lastEntry(g.repository)).toMatchObject({ intent: 'next', text: 'Next part' });
  });
});

describe('/goal with nothing after it', () => {
  it('says the conversation has no goal, and starts nothing', async () => {
    const onGoalShown = vi.fn();
    const f = await mount({ active: null, onGoalShown });
    await f.type('/goal');
    await f.press();
    await vi.waitFor(() => expect(f.container.textContent).toContain(messages.Goal.none));
    expect(onGoalShown).not.toHaveBeenCalled();
    expect(f.startRun).not.toHaveBeenCalled();
  });

  it('opens the goal the conversation has', async () => {
    const onGoalShown = vi.fn();
    const f = await mount({
      active: null,
      onGoalShown,
      session: {
        ...baseSession,
        goalRevision: 2,
        goal: {
          goalId: 'goal_1',
          criteria: ['Every test passes'],
          maxContinuations: 5,
          roundNo: 1,
          phase: 'stopped',
          judge: { modelProfile: 'model-a' },
          currentRunId: null,
          latestResultRunId: 'run_1',
          lastJudgement: null,
          stopReason: 'met',
        },
      },
    });
    await f.type('/goal');
    await f.press();
    await vi.waitFor(() => expect(onGoalShown).toHaveBeenCalledTimes(1));
    expect(f.container.textContent).not.toContain(messages.Goal.none);
    expect(f.startRun).not.toHaveBeenCalled();
  });

  it('while a run goes, keeps a goal to set in the box and says why, and still opens the goal', async () => {
    const onGoalShown = vi.fn();
    const f = await mount({
      onGoalShown,
      session: {
        ...baseSession,
        goalRevision: 2,
        goal: {
          goalId: 'goal_1',
          criteria: ['Every test passes'],
          maxContinuations: 5,
          roundNo: 1,
          phase: 'working',
          judge: { modelProfile: 'model-a' },
          currentRunId: 'run_live',
          latestResultRunId: null,
          lastJudgement: null,
          stopReason: null,
        },
      },
    });
    await f.type('/goal Ship another thing');
    await f.press();
    await vi.waitFor(() => expect(f.container.textContent).toContain(messages.Goal.newRequestOnly));
    expect(f.box().value).toBe('/goal Ship another thing');
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    await f.type('/goal');
    await f.press();
    await vi.waitFor(() => expect(onGoalShown).toHaveBeenCalledTimes(1));
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
  });
});

describe('the send button', () => {
  it('keeps Stop fixed in the input and describes Send only beside a draft', async () => {
    const f = await mount();
    expect(f.container.querySelector('button[aria-label="Send"]')).toBeNull();
    const stop = f.container.querySelector(
      '[data-slot="composer-host"] [data-testid="composer-stop"]',
    );
    expect(stop?.getAttribute('aria-label')).toBe(messages.Activity.stop);
    await f.type('Keep going');
    const send = f.container.querySelector('button[aria-label="Send"]');
    expect(send).not.toBeNull();
    expect(send?.getAttribute('aria-description')).toBe(messages.Composer.activeMessage);
    expect(f.container.querySelector('[data-testid="composer-stop"]')).toBe(stop);
  });
});

describe('queued requests', () => {
  const queuedEntry: SessionEntry = {
    entryId: 'entry_1',
    intent: 'queue',
    text: 'Run the tests too',
    createdAt: '2026-11-13T00:00:00Z',
    state: 'queued',
    runId: null,
    executionId: null,
    detail: null,
    start: { choice: { modelProfile: 'model-a' }, mode: 'live' },
  };

  it('stand on their own line that opens above itself, with Stop only in the input', async () => {
    const f = await mount({
      queued: [queuedEntry, { ...queuedEntry, entryId: 'entry_2', text: 'Check documentation' }],
    });
    const line = f.container.querySelector('[data-testid="composer-queue"]');
    const toggle = line?.querySelector<HTMLButtonElement>('[data-slot="queue-summary"]');
    const list = () => document.getElementById(toggle?.getAttribute('aria-controls') ?? '');
    expect(line?.textContent).toContain('2 messages queued');
    expect(line?.querySelector('[data-slot="queue-preview"]')?.textContent).toBe(
      'Next: Run the tests too',
    );
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(f.container.querySelector('[data-activity-bar]')?.textContent).not.toContain(
      'Run the tests too',
    );
    await act(async () => toggle?.click());
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(list()?.textContent).toContain('Check documentation');
    expect(list()?.querySelector('[role="switch"]')).not.toBeNull();
    expect(f.container.querySelectorAll('[data-testid="composer-stop"]')).toHaveLength(1);
    expect(
      f.container.querySelectorAll('[data-slot="composer-host"] [data-testid="composer-stop"]'),
    ).toHaveLength(1);
  });

  it('are not started by the page when the run ends: the server starts them', async () => {
    const f = await mount({ queued: [queuedEntry] });
    await f.render(ended);
    await f.render(null);
    await act(async () => {});
    expect(f.startRun).not.toHaveBeenCalled();
  });

  it('auto start is the session setting, saved with the session and read back', async () => {
    const f = await mount({ queued: [queuedEntry] });
    await act(async () =>
      f.container.querySelector<HTMLButtonElement>('[data-slot="queue-summary"]')?.click(),
    );
    const toggle = f.container.querySelector<HTMLElement>('[role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    await act(async () => toggle?.click());
    expect(f.repository.updateSession).toHaveBeenCalledWith('session', {
      autoStart: false,
      expectedRevision: 3,
    });
    await f.render(running, { ...baseSession, autoStart: false, revision: 4 });
    expect(f.container.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(
      Object.keys(window.localStorage).some((key) => key.startsWith('corral:auto-queue')),
    ).toBe(false);
  });

  it('a new request records the start the server would use', async () => {
    const f = await mount({ active: null });
    await f.type('First request');
    await f.press();
    expect(f.repository.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({
        intent: 'next',
        start: { choice: { modelProfile: 'model-a' }, mode: 'live' },
      }),
    );
  });
});

const saved: SessionEntry = {
  entryId: 'entry_saved',
  intent: 'queue',
  text: 'Write the summary after',
  createdAt: '2026-11-13T00:00:00Z',
  state: 'queued',
  runId: null,
  executionId: null,
  detail: null,
  permissionMode: 'accept_edits',
  start: {
    permissionMode: 'accept_edits',
    choice: { modelProfile: 'model-a' },
    mode: 'live',
  },
};

describe('AI next message suggestions', () => {
  const entry = {
    ...saved,
    intent: 'next',
    text: '/plan Move the settings',
    state: 'started',
    runId: ended.runId,
  } as const;
  const session = { ...baseSession, entries: [entry] };
  const next = '설정 화면의 키보드 탐색부터 점검해 줘.';
  const listen = (gate?: Gate) => {
    const previous = fetch;
    const requests: RequestInit[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url !== '/api/v1/sessions/session/prompt-suggestion') return previous(url, init);
      requests.push(init);
      await gate?.wait();
      return Response.json({ text: next });
    });
    return requests;
  };
  afterEach(() => changePreferences({ promptSuggestions: false }));

  it('asks once after completion and inserts an editable prediction without sending', async () => {
    changePreferences({ promptSuggestions: true });
    const f = await mount({ active: running, session });
    const requests = listen();
    await act(async () => f.box().focus());
    await f.press({ key: 'Tab' });
    expect(f.box().value).toBe('');
    expect(requests).toHaveLength(0);
    await f.render(ended);
    await f.render({ ...ended });
    expect(requests).toHaveLength(1);
    expect(JSON.parse(String(requests[0]?.body))).toEqual({ kind: 'run', id: ended.runId });
    expect(f.container.textContent).toContain(next);
    await f.press({ key: 'Tab', isComposing: true });
    await f.press({ key: 'Tab', keyCode: 229 });
    await f.press({ key: 'Tab', shiftKey: true });
    await f.press({ key: 'ArrowRight', ctrlKey: true });
    expect(f.box().value).toBe('');
    await f.press({ key: 'Tab' });
    expect(f.box().value).toBe(next);
    expect(f.box().selectionStart).toBe(next.length);
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.sendCommand).not.toHaveBeenCalled();
  });

  it('makes no prediction by default or when enabling suggestions on a past answer', async () => {
    const f = await mount({ active: running, session });
    const requests = listen();
    await act(async () => f.box().focus());
    await f.render(ended);
    await act(async () => changePreferences({ promptSuggestions: true }));
    await f.press({ key: 'Tab' });
    expect(f.box().value).toBe('');
    expect(requests).toEqual([]);
  });

  it('waits for the conversation to be visible and drops the prediction when another run starts', async () => {
    changePreferences({ promptSuggestions: true });
    const f = await mount({ active: running, session });
    const gate = new Gate();
    const requests = listen(gate);
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      await act(async () => void window.dispatchEvent(new Event('blur')));
      await f.render(ended);
      expect(requests).toHaveLength(0);
      focused.mockReturnValue(true);
      await act(async () => void window.dispatchEvent(new Event('focus')));
      expect(requests).toHaveLength(1);
      await f.render({ ...running, runId: 'another', requestId: 'another' });
      expect(requests[0]?.signal?.aborted).toBe(true);
    } finally {
      focused.mockRestore();
      await act(async () => gate.open());
    }
    expect(f.container.textContent).not.toContain(next);
    expect(f.box().value).toBe('');
  });

  it('ignores a click during IME composition and leaves a dismissed prediction out of the draft', async () => {
    changePreferences({ promptSuggestions: true });
    const f = await mount({ active: running, session });
    const requests = listen();
    await act(async () => f.box().focus());
    await f.render(ended);
    const insert = f.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${messages.Composer.prompts.insert}"]`,
    );
    if (!insert) throw new Error('Missing suggestion button');
    await act(async () => {
      f.box().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      insert.click();
    });
    expect(f.box().value).toBe('');
    await act(async () => {
      f.box().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    expect(f.container.textContent).toContain(next);
    await f.press({ key: 'Escape' });
    await f.render({ ...ended });
    expect(f.container.textContent).not.toContain(next);
    await f.press({ key: 'Tab' });
    expect(f.box().value).toBe('');
    expect(requests).toHaveLength(1);
  });

  it('cancels the pending prediction on typing and discards a late response after clearing', async () => {
    changePreferences({ promptSuggestions: true });
    const f = await mount({ active: running, session });
    const gate = new Gate();
    const requests = listen(gate);
    await act(async () => f.box().focus());
    await f.render(ended);
    try {
      expect(gate.waiting).toBe(1);
      await f.type('My own question');
      expect(requests[0]?.signal?.aborted).toBe(true);
      await f.type('');
    } finally {
      await act(async () => gate.open());
    }
    await f.press({ key: 'Tab' });
    expect(f.box().value).toBe('');
    expect(requests).toHaveLength(1);
  });
});

it('completes only plain previous requests at the end of the draft', async () => {
  const entry = { ...saved, intent: 'next', state: 'started', runId: ended.runId } as const;
  const f = await mount({
    active: ended,
    session: {
      ...baseSession,
      entries: [
        { ...entry, entryId: 'one', text: 'Check the mobile layout' },
        { ...entry, entryId: 'two', text: 'Check @private.txt' },
        {
          ...entry,
          entryId: 'three',
          text: 'Check the diagram',
          attachments: [createTextAttachment('notes.txt', 'text/plain', 'Notes')],
        },
        { ...entry, text: 'Review the result' },
      ],
    },
  });
  await f.type('Check');
  expect(f.box().getAttribute('aria-autocomplete')).toBe('inline');
  f.box().setSelectionRange(1, 3);
  await f.press({ key: 'ArrowRight' });
  expect(f.box().value).toBe('Check');
  await act(async () => {
    f.box().setSelectionRange(5, 5);
    f.box().dispatchEvent(new KeyboardEvent('keyup', { key: 'End', bubbles: true }));
  });
  expect(f.box().getAttribute('aria-autocomplete')).toBe('inline');
  await f.press({ key: 'ArrowRight' });
  expect(f.box().value).toBe('Check the mobile layout');
  expect(f.startRun).not.toHaveBeenCalled();
});

/** What Send says it does now, read with its name. */
function sendWhy(container: HTMLElement) {
  return (
    container.querySelector('button[aria-label="Send"]')?.getAttribute('aria-description') ?? ''
  );
}

const lastEntry = (repository: { addSessionEntry: ReturnType<typeof vi.fn> }) =>
  repository.addSessionEntry.mock.calls.at(-1)?.[1] as Record<string, unknown> | undefined;

async function reloadComposer(session = baseSession) {
  const unmount = disposals.pop();
  if (!unmount) throw new Error('Missing composer');
  await unmount();
  const tab = Object.entries(sessionStorage);
  forgetSubmissions(session, 'host');
  for (const [key, value] of tab) sessionStorage.setItem(key, value);
  return mount({ session });
}

describe('a queued request taken back to edit', () => {
  it('during a run, goes again as a next request with the mode the conversation remembers, never as a join', async () => {
    const f = await mount({
      queued: [{ ...saved, permissionMode: 'ask' }],
      permission: 'accept_edits',
    });
    const edit = f.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${messages.Sessions.moveQueuedMessage.replace('{text}', saved.text)}"]`,
    );
    expect(edit).not.toBeNull();
    await act(async () => edit?.click());
    expect(f.box().value).toBe(saved.text);
    // The selected destination and Send agree.
    expect(sendToTrigger(f.container)?.textContent).toContain(messages.Composer.sendTo.next);
    expect(
      f.container.querySelector('button[aria-label="Send"]')?.getAttribute('aria-description'),
    ).toContain(messages.Composer.destination.queue);
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      state: 'queued',
      text: saved.text,
      permissionMode: 'accept_edits',
      start: { permissionMode: 'accept_edits', choice: { modelProfile: 'model-a' } },
    });
  });
});

describe('sending with another tab open', () => {
  const revision = 'corral:session-draft-revision:session';
  const body = 'corral:session-draft:session';

  it.each(['accepted', 'refused'])('keeps the other tab’s newer draft when %s', async (result) => {
    const f = await mount({ active: null, executions: {} });
    await f.type('First draft');
    localStorage.setItem(revision, 'other');
    localStorage.setItem(body, 'Second draft');
    if (result === 'refused') f.startRun.mockRejectedValueOnce(new Error('offline'));
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    expect(readComposerDraft('session').text).toBe('Second draft');
    expect(localStorage.getItem(revision)).toBe('other');
    expect(f.box().value).toBe(result === 'accepted' ? '' : 'First draft');
  });

  it('keeps a new revision with identical text while waiting for the receipt', async () => {
    const f = await mount({ active: null, executions: {} });
    const receipt = Promise.withResolvers<Awaited<ReturnType<typeof f.startRun>>>();
    f.startRun.mockReturnValueOnce(receipt.promise);
    await f.type('Same draft');
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    const original = localStorage.getItem(body)!;
    localStorage.setItem(revision, 'edited');
    localStorage.setItem(body, 'Temporary edit');
    localStorage.setItem(revision, 'restored');
    localStorage.setItem(body, original);
    await act(async () =>
      receipt.resolve({
        runId: 'run_new',
        receipt: { commandId: 'x', accepted: true },
      }),
    );
    expect(f.box().value).toBe('');
    expect(readComposerDraft('session').text).toBe('Same draft');
    expect(localStorage.getItem(revision)).toBe('restored');
    await f.type('Intentional edit');
    expect(readComposerDraft('session').text).toBe('Intentional edit');
  });
});

// features/permission-surface.md "권한 칩": the mode belongs to the conversation. A request that
// starts now names none and the server resolves it; a request that waits keeps the choice made.
describe('the conversation’s permission mode', () => {
  it('is not named by a request that starts now: the server resolves it', async () => {
    const f = await mount({ active: null, executions: {}, permission: 'ask' });
    await f.type('Fix the login bug');
    await f.press();
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce());
    expect(f.startRun.mock.calls[0]?.[0]).not.toHaveProperty('permissionMode');
  });

  const words = messages.Composer.permissionMode;
  it('starts nothing on an unread default, and starts at once on a model of its own', async () => {
    const profile = (profileId: string) => ({ profileId, label: profileId, available: true });
    let answer: () => Promise<unknown> = () => Promise.reject(new TypeError('fetch failed'));
    fixture.profiles = [profile('alpha'), profile('beta')];
    const models = { newConversationModel: () => answer() };
    const f = await mount({ active: null, models, session: { ...baseSession, choice: null } });
    await f.type('Which model runs this?');
    await f.press();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.container.querySelector('[data-testid="model-read-failed"]')?.textContent).toContain(
      messages.Composer.models.defaultFailed,
    );
    await f.render(null, { ...baseSession, revision: 2, choice: { modelProfile: 'alpha' } });
    expect(f.container.querySelector('[data-testid="model-read-failed"]')).toBeNull();
    await f.render(null, { ...baseSession, revision: 3, choice: null });
    answer = async () => ({ choice: { modelProfile: 'beta' }, revision: '1' });
    await act(async () => buttonSaying(f.container, messages.Sessions.retry)?.click());
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    expect(f.startRun.mock.calls[0]?.[0]).toMatchObject({ choice: { modelProfile: 'beta' } });
  });

  it('requires a successful read before starting with unknown permissions', async () => {
    const f = await mount({ active: null });
    f.permissions.unread = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await f.type('Only with known permissions');
    await f.press();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.container.textContent).toContain(words.unread);
    f.permissions.unread = false;
    const reload = [...f.container.querySelectorAll('button')].find(
      (b) => b.textContent === words.reload,
    );
    await act(async () => reload?.click());
    expect(f.startRun).not.toHaveBeenCalled();
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
  });

  async function pendingPermission(active: RunSummary | null = null) {
    const gate = new Gate();
    if (active)
      writeComposerDraft('session', { text: 'Use this setting', queue: true, references: [] });
    const f = await mount({ active, executions: {}, permission: 'ask' });
    f.permissions.hold = gate;
    const chip = f.container.querySelector<HTMLElement>(`[aria-label="${words.chipLabel}"]`)!;
    await act(async () => {
      chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      chip.click();
    });
    await act(async () => (await pickerOption(words.accept_edits)).click());
    await f.type('Use this setting');
    const finish = async (outcome: 'ok' | 'refused' | 'mismatch') => {
      f.permissions.refuse = outcome === 'refused';
      f.permissions.mismatch = outcome === 'mismatch';
      await act(async () => gate.open());
    };
    const click = async (label: string) =>
      act(async () => {
        const button = [...f.container.querySelectorAll('button')].find(
          (b) => b.textContent === label,
        );
        expect(button, label).toBeDefined();
        button?.click();
      });
    return { ...f, finish, click, chip };
  }

  it('holds one next request for the confirmed permissions and announces the wait', async () => {
    const f = await pendingPermission(running);
    expect(f.container.textContent).toContain('Applying permissions');
    await f.press({ altKey: true });
    await f.press({ altKey: true });
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.container.textContent).toContain('Waiting for permissions');
    await f.finish('ok');
    expect(f.repository.addSessionEntry).toHaveBeenCalledOnce();
    expect(lastEntry(f.repository)).toMatchObject({
      text: 'Use this setting',
      permissionMode: 'accept_edits',
    });
  });

  it.each(['refused', 'mismatch'] as const)(
    'holds the draft after a %s response and retries only the permission change',
    async (result) => {
      const f = await pendingPermission();
      await f.press();
      expect(f.startRun).not.toHaveBeenCalled();
      await f.finish(result);
      expect(f.startRun).not.toHaveBeenCalled();
      expect(f.box().value).toBe('Use this setting');
      expect(f.container.textContent).toContain(words.saveFailed);
      await f.finish('ok');
      await f.click(messages.Sessions.retry);
      expect(f.chip.textContent).toContain(words.accept_edits);
      expect(f.startRun).not.toHaveBeenCalled();
      await f.press();
      expect(f.startRun).toHaveBeenCalledOnce();
    },
  );

  it.each(['edit', 'cancel'])(
    'does not send after %s while permissions are pending',
    async (action) => {
      const f = await pendingPermission();
      await f.press();
      if (action === 'cancel') await f.click('Cancel send');
      else await f.type('Later edit');
      await f.finish('ok');
      expect(f.startRun).not.toHaveBeenCalled();
      expect(f.box().value).toBe(action === 'cancel' ? 'Use this setting' : 'Later edit');
    },
  );

  it('preserves the draft until the refused choice is explicitly cancelled', async () => {
    const f = await mount({ active: null, executions: {}, permission: 'ask' });
    const read = fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json(
            { error: { code: 'STORAGE_UNAVAILABLE', message: 'storage' } },
            { status: 503 },
          )
        : read(path, init),
    );
    const failure = messages.Composer.permissionMode.saveFailed;
    const chip = await vi.waitFor(() => {
      const found = f.container.querySelector<HTMLElement>(
        `[aria-label="${messages.Composer.permissionMode.chipLabel}"]`,
      );
      expect(found?.textContent).toContain(messages.Composer.permissionMode.ask);
      return found!;
    });
    await act(async () => {
      chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      chip.click();
    });
    await act(async () => (await pickerOption(messages.Composer.permissionMode.auto)).click());
    await vi.waitFor(() => expect(f.container.textContent).toContain(failure), {
      timeout: 10_000,
    });
    await f.type('Fix the login bug');
    await f.press();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.box().value).toBe('Fix the login bug');
    const cancel = [...f.container.querySelectorAll('button')].find(
      (b) => b.textContent === messages.Sessions.cancel,
    );
    await act(async () => cancel?.click());
    await f.press();
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce());
    expect(f.container.textContent).not.toContain(failure);
  });

  it('is not pinned on a queued request while the conversation follows the default', async () => {
    const f = await mount({ executions: { exec_writer: 'succeeded' } });
    await f.type('Write the summary after');
    await f.press({ altKey: true });
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', state: 'queued' });
    expect(lastEntry(f.repository)?.permissionMode).toBeUndefined();
  });
});

describe('auto start', () => {
  it('has no switch in the browser demo, which has no server to start a saved request', async () => {
    const f = await mount({ queued: [saved], mode: 'browser' });
    await act(async () =>
      f.container.querySelector<HTMLButtonElement>('[data-slot="queue-summary"]')?.click(),
    );
    expect(
      f.container.querySelector(`section[aria-label="${messages.Sessions.queueHeading}"]`)
        ?.textContent,
    ).toContain(saved.text);
    expect(f.container.querySelector('[role="switch"]')).toBeNull();
  });

  it('shows the saved value at once and saves the next change on the revision it got', async () => {
    const f = await mount({ queued: [saved] });
    await act(async () =>
      f.container.querySelector<HTMLButtonElement>('[data-slot="queue-summary"]')?.click(),
    );
    const toggle = () => f.container.querySelector<HTMLElement>('[role="switch"]');
    await act(async () => toggle()?.click());
    // The session the page holds still says revision 3 and on; the save said 4 and off.
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle()?.click());
    expect(f.repository.updateSession).toHaveBeenLastCalledWith('session', {
      autoStart: true,
      expectedRevision: 4,
    });
  });
});

describe('while the run’s record is read', () => {
  // The store still holds another run's record: where an instruction goes is not known yet.
  const another = {
    runId: 'run_other',
    projection: projection({ exec_other: 'active' }, 'run_other'),
  };

  it('keeps the draft without a delivery warning or a send to a partially loaded run', async () => {
    const f = await mount({ runState: { projection: projection({}), initialLoadSeq: null } });
    expect(f.container.textContent).not.toContain(messages.Composer.targetNone);
    await f.type('Keep this draft');
    await f.press();
    await act(async () =>
      f.store.setState({ projection: projection({ exec_earlier: 'active' }), initialLoadSeq: 42 }),
    );
    expect(f.container.textContent).not.toContain(messages.Composer.targetNone);
    await f.press();
    await act(async () =>
      f.store.setState({ projection: projection(), initialLoadSeq: undefined }),
    );
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('Keep this draft');
    await f.press();
    expect(f.sendCommand).toHaveBeenCalledTimes(1);
    expect(steerPayload(f.sendCommand)).toMatchObject({ targetExecutionId: 'exec_writer' });
  });

  it('shows no request settings: what a send is is not known yet', async () => {
    const f = await mount({ runState: another });
    const settings = () => [
      f.container.querySelector(`[aria-label="${messages.Composer.permissionMode.chipLabel}"]`),
    ];
    expect(settings()).toEqual([null]);
    // Send appears beside Stop as soon as there is a message.
    expect(f.container.querySelector('[data-testid="composer-stop"]')).not.toBeNull();
    await f.type('Keep going');
    expect(f.container.querySelector('button[aria-label="Send"]')).not.toBeNull();
    expect(settings()).toEqual([null]);
    await chooseSendTo(f.container, messages.Composer.sendTo.next);
    expect(settings().every(Boolean)).toBe(true);
    await act(async () =>
      f.store.setState({ runId: 'run_live', projection: projection({ exec_writer: 'succeeded' }) }),
    );
  });

  it('the send key sends nothing, and nothing is sent once it is read', async () => {
    const f = await mount({ runState: another });
    await f.type('Keep going');
    await f.press();
    await f.press({ ctrlKey: true });
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    await act(async () => f.store.setState({ runId: 'run_live', projection: projection() }));
    expect(
      f.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled,
    ).toBe(false);
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('Keep going');
  });

  it('Alt+Enter still saves a next request', async () => {
    const f = await mount({ runState: another });
    await f.type('After this run');
    await f.press({ altKey: true });
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text: 'After this run' });
  });

  it('keeps a normal message if the active run could not be read', async () => {
    const f = await mount({ runState: { projection: null, streamError: 'lost' } });
    await f.type('After this run');
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('After this run');
  });
});

describe('a run its record says ended, before the run list does', () => {
  it('sends a recovered answer as its own request, leaving the held steering draft alone', async () => {
    const f = await mount();
    await f.type('This belongs to the original run');
    await f.render({ ...ended, status: 'interrupted' });
    const text = 'Which layout?\nCompact';
    await act(async () => {
      const result = await f.answerRef.current?.('q_layout', text, [[13, 7]]);
      expect(result).toBeNull();
    });
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.startRun.mock.calls[0]?.[0]).toMatchObject({ brief: text });
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.box().value).toBe('This belongs to the original run');
    expect(readComposerDraft('session').steering?.runId).toBe('run_live');
  });

  it('offers compaction after a long rest, off until pressed, for that one request', async () => {
    const f = await mount({ active: null });
    const chip = () => f.container.querySelector<HTMLElement>('[data-testid="return-compaction"]');
    const offer = (availableAt: string) => {
      fixture.services.transport = {
        ...(fixture.services.transport as object),
        returnCompaction: async () => ({ offer: { throughRunId: 'run_live', availableAt } }),
      };
    };
    offer(new Date(Date.now() + 60_000).toISOString());
    await f.render(ended);
    expect(chip()).toBeNull();
    await disposals.pop()?.();

    const rested = await mount({ active: null });
    offer('2026-11-13T01:00:00Z');
    await rested.render(ended);
    expect(advice(rested.container)?.textContent).toContain('Long history after a break');
    expect(
      advice(rested.container)?.querySelector('[data-testid="return-compaction"]'),
    ).toBeTruthy();
    const pressed = () =>
      rested.container
        .querySelector('[data-testid="return-compaction"]')
        ?.getAttribute('aria-pressed');
    expect(pressed()).toBe('false');
    await act(async () =>
      rested.container.querySelector<HTMLElement>('[data-testid="return-compaction"]')?.click(),
    );
    expect(pressed()).toBe('true');
    await rested.type('Continue');
    await rested.press();
    expect(rested.startRun.mock.calls[0]?.[0]).toMatchObject({
      conversation: { throughRunId: 'run_live', compact: true },
    });
    await rested.render({ ...ended, runId: 'run_next' });
    expect(pressed()).toBeUndefined();
  });

  it('keeps a steering draft until its author explicitly sends it through the ended run as a new request', async () => {
    const f = await mount();
    await f.type('Next part');
    await act(async () =>
      f.store.setState({
        projection: projection({ exec_writer: 'succeeded' }, 'run_live', 'succeeded'),
      }),
    );
    expect(f.container.textContent).not.toContain(messages.Composer.targetNone);
    expect(f.targetButton()).toBeNull();
    expect(f.keysLine()).toBeNull();
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('Next part');
    const confirm = [...f.container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Send as new request',
    );
    expect(confirm).toBeDefined();
    await act(async () => confirm?.click());
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.startRun.mock.calls[0]?.[0]).toMatchObject({
      brief: 'Next part',
      conversation: { throughRunId: 'run_live' },
    });
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'next', state: 'started' });
  });

  it('remembers a steering draft across reopening when a different run is working', async () => {
    const before = await mount();
    await before.type('Continue the original run');
    await disposals.pop()?.();
    const replacement = { ...running, runId: 'run_replacement' };
    const after = await mount({
      active: replacement,
      runState: { runId: replacement.runId, projection: projection(undefined, replacement.runId) },
    });

    expect(after.box().value).toBe('Continue the original run');
    await after.press();
    expect(after.sendCommand).not.toHaveBeenCalled();
    expect(after.startRun).not.toHaveBeenCalled();
    expect(after.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(after.container.textContent).toContain('Send as new request');
  });

  it('still joins by Enter if the draft was begun before a run started', async () => {
    const f = await mount({ active: null });
    await f.type('Continue now');
    await f.render(running);
    await f.press();
    expect(f.sendCommand.mock.calls.at(-1)?.[0]).toMatchObject({
      runId: running.runId,
      payload: { targetExecutionId: 'exec_writer', delivery: 'interrupt' },
    });
  });
});

describe('one request at a time', () => {
  it('lets a person toggle the queue while keeping the same input, then returns to steering', async () => {
    const f = await mount({ executions: { exec_writer: 'active', exec_review: 'active' } });
    const box = f.box();
    await f.type('Test the mobile layout');
    await chooseSendTo(f.container, messages.Composer.sendTo.next);
    expect(f.box()).toBe(box);
    await vi.waitFor(() => expect(document.activeElement).toBe(box));
    expect(readComposerDraft('session').queue).toBe(true);
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      state: 'queued',
      text: 'Test the mobile layout',
    });
    expect(f.sendCommand).not.toHaveBeenCalled();
    await f.type('Keep the dialog open');
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({
      targetExecutionId: 'exec_writer',
      text: 'Keep the dialog open',
    });
  });
  it('uses /next for a separate request and excludes the command from the text', async () => {
    const f = await mount();
    await f.type('/next Check the edge cases');
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      text: 'Check the edge cases',
    });
    expect(f.sendCommand).not.toHaveBeenCalled();
  });
  it.each(['plan', 'persistent'])(
    'runs /%s for this message without a style picker or separate setup',
    async (mode) => {
      const f = await mount({ active: null });
      const brief = '/' + mode + ' Review the login flow\nInclude recovery.';
      await f.type(brief);
      await f.press();
      expect(f.startRun).toHaveBeenCalledTimes(1);
      expect(f.startRun.mock.calls[0]?.[0]).toMatchObject({ brief });
      expect(lastEntry(f.repository)).toMatchObject({ text: brief, intent: 'next' });
      expect(f.box().value).toBe('');
    },
  );
  it.each(['plan', 'persistent'])(
    'keeps /%s on its own queued request during work',
    async (mode) => {
      const f = await mount();
      const brief = '/' + mode + ' Review the login flow';
      await f.type(brief);
      await f.press();
      expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text: brief });
      expect(f.sendCommand).not.toHaveBeenCalled();
    },
  );
  it('allows a long draft to go to the queue without silently truncating it', async () => {
    const f = await mount();
    const text = 'x'.repeat(12001);
    await f.type(text);
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.box().value).toBe(text);
    await f.press({ altKey: true });
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', text });
  });
});

describe('the composer', () => {
  async function retryLostSend(container: HTMLElement) {
    const retry = [...container.querySelectorAll('button')].find(
      (node) => node.textContent === messages.Sessions.checkRequest,
    );
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
  }

  it.each(['/goal', '/goal clear'])('retries %s when the first read failed', async (command) => {
    const f = await mount({ active: null });
    f.repository.getSession.mockRejectedValueOnce(new Error('Offline'));
    await f.type(command);
    await f.press();
    expect(f.box().value).toBe(command);
    expect(f.container.textContent).not.toContain(messages.Goal.none);
    await retryLostSend(f.container);
    expect(f.box().value).toBe('');
    if (command === '/goal') expect(f.container.textContent).toContain(messages.Goal.none);
    expect(f.startRun).not.toHaveBeenCalled();
  });

  it('releases the loading state when refreshing the accepted run fails', async () => {
    const f = await mount({ active: null });
    await f.type('Review the issue');
    fixture.invalidate.mockRejectedValueOnce(new Error('Offline'));
    await f.press();
    expect(f.container.textContent).toContain(messages.Sessions.refreshFailed);
    await f.type('Read the response');
    expect(readComposerDraft('session').steering).toBeUndefined();
    expect(f.box().value).toBe('Read the response');
    await f.press();
    expect(f.startRun).toHaveBeenCalledTimes(2);
  });

  it('finds a queued send even after its run has finished', async () => {
    const f = await mount();
    f.repository.addSessionEntry.mockRejectedValueOnce(new Error('connection reset'));
    await f.type('Review the diff');
    await f.press({ altKey: true });
    const queued = lastEntry(f.repository);
    expect(queued).toMatchObject({ intent: 'queue', commandId: expect.any(String) });
    await f.render(ended, {
      ...baseSession,
      entries: [{ ...saved, ...queued, state: 'started', runId: ended.runId }],
    });
    await retryLostSend(f.container);
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).toHaveBeenCalledTimes(1);
    expect(f.box().value).toBe('');
  });

  it.each(['retry', 'enter'])('recovers a lost start during execution by %s', async (action) => {
    const f = await mount({ active: null });
    f.startRun.mockRejectedValueOnce(new Error('connection reset'));
    await f.type('Review the diff');
    await f.press();
    await f.render(running);
    if (action === 'retry') await retryLostSend(f.container);
    else await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.startRun).toHaveBeenCalledTimes(2);
    expect(f.startRun.mock.calls[1]?.[0]).toEqual(f.startRun.mock.calls[0]?.[0]);
    expect(f.box().value).toBe('');
  });

  it('does not send the edited draft from a previous network warning', async () => {
    const f = await mount({ active: null });
    f.startRun.mockRejectedValueOnce(new Error('connection reset'));
    await f.type('Review the diff');
    await f.press();
    await f.type('Keep this draft');
    await retryLostSend(f.container);
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.box().value).toBe('Keep this draft');
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({ text: 'Keep this draft' });
  });

  it('checks the original receipt on Enter after editing, keeping the new message separate', async () => {
    const f = await mount({ active: null });
    f.startRun.mockRejectedValueOnce(new Error('connection reset'));
    await f.type('Review the diff');
    await f.press();
    const original = f.startRun.mock.calls[0]?.[0] as { commandId: string };
    expect(original).toMatchObject({ commandId: expect.any(String) });
    const getStartReceipt = vi.fn(async (commandId: string) => ({
      runId: running.runId,
      sessionId: baseSession.sessionId,
      receipt: { commandId, status: 'accepted' },
    }));
    Object.assign(fixture.services.transport as object, { getStartReceipt });
    await f.render(running);
    await f.type('More context');
    await f.press();
    expect(getStartReceipt.mock.calls[0]?.[0]).toBe(original.commandId);
    expect(lastEntry(f.repository)).toMatchObject({
      commandId: original.commandId,
      state: 'started',
      text: 'Review the diff',
      runId: running.runId,
    });
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.box().value).toBe('More context');
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({ text: 'More context' });
  });

  it('restores an unknown start only for the original workspace, project, conversation and mode', async () => {
    const f = await mount({ active: null });
    f.startRun.mockRejectedValueOnce(new Error('offline'));
    await f.type('Restore this request');
    await f.press();
    const server = { mode: 'server', live: true, workspaceId: 'host' } as const;
    const recovery = submissionRecovery(baseSession, server);
    expect(recovery.read()?.request).toEqual(f.startRun.mock.calls[0]?.[0]);
    expect(submissionRecovery(baseSession, { ...server, workspaceId: 'peer' }).read()).toBeNull();
    expect(submissionRecovery(baseSession, { ...server, live: false }).read()).toBeNull();
    expect(submissionRecovery({ ...baseSession, projectId: 'other' }, server).read()).toBeNull();
    expect(submissionRecovery({ ...baseSession, sessionId: 'other' }, server).read()).toBeNull();
    await retryLostSend(f.container);
    expect(f.box().value).toBe('');
    expect(recovery.read()).toBeNull();
  });

  it('offers Start now for a queued item only after the previous send is resolved', async () => {
    const f = await mount({ active: null, queued: [saved] });
    const start = () => buttonSaying(f.container, messages.Sessions.startNow);
    expect(start()).toBeDefined();
    f.startRun.mockRejectedValueOnce(new Error('offline'));
    await f.type('Check the release');
    await f.press();
    expect(start()).toBeUndefined();
    await f.type('Changed draft');
    await retryLostSend(f.container);
    expect(start()?.disabled).toBe(false);
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.box().value).toBe('Changed draft');
  });

  it('does not resend when the draft changes during a missing receipt lookup', async () => {
    const f = await mount({ active: null });
    f.startRun.mockRejectedValueOnce(new Error('offline'));
    await f.type('Original request');
    await f.press();
    const lookup = Promise.withResolvers<null>();
    const getStartReceipt = vi.fn(() => lookup.promise);
    Object.assign(fixture.services.transport as object, { getStartReceipt });
    await retryLostSend(f.container);
    expect(getStartReceipt).toHaveBeenCalledOnce();
    await f.type('My new draft');
    await act(async () => lookup.resolve(null));
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('My new draft');
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({ text: 'My new draft' });
  });

  it.each([false, true])(
    'checks only the original withdrawal after losing the cancel response (storage full: %s)',
    async (full) => {
      const f = await mount();
      const saved =
        Promise.withResolvers<Awaited<ReturnType<typeof f.repository.addSessionEntry>>>();
      f.repository.addSessionEntry.mockReturnValueOnce(saved.promise);
      const confirmed = Promise.withResolvers<void>();
      const cancelStart = vi
        .fn(async (_command: unknown) => {
          await confirmed.promise;
          return { queue: 'withdrawn', start: null, cancellation: null };
        })
        .mockRejectedValueOnce(new Error('connection reset'));
      Object.assign(fixture.services.transport as object, { cancelStart });
      await f.type('Review the diff');
      await f.press({ altKey: true });
      const cancel = f.container.querySelector<HTMLButtonElement>(
        '[data-slot="composer-run-header"]',
      );
      expect(cancel?.disabled).toBe(false);
      const recovery = submissionRecovery(baseSession, {
        mode: 'server',
        live: true,
        workspaceId: 'host',
      });
      expect(recovery.read()?.retry?.input.intent).toBe('queue');
      const save = vi.spyOn(Storage.prototype, 'setItem');
      if (full)
        save.mockImplementationOnce(() => {
          throw new DOMException('Storage full', 'QuotaExceededError');
        });
      try {
        await act(async () => cancel?.click());
      } finally {
        save.mockRestore();
      }
      await act(async () => saved.resolve({ ok: true, session: baseSession }));
      const check = [...f.container.querySelectorAll('button')].find(
        (node) => node.textContent === 'Check cancellation',
      );
      expect(check).toBeDefined();
      if (full) {
        expect(f.container.textContent).toContain(messages.Sessions.recoveryUnavailable);
        expect(recovery.read()).toBeNull();
      } else {
        expect(recovery.read()?.retry?.withdrawal).toEqual(cancelStart.mock.calls[0]?.[0]);
      }
      await act(async () => check?.click());
      expect(f.container.textContent).toContain(messages.Sessions.checkingCancellation);
      await f.press();
      await act(async () => confirmed.resolve());
      expect(f.container.textContent).not.toContain(messages.Sessions.checkingCancellation);
      expect(cancelStart).toHaveBeenCalledTimes(2);
      expect(cancelStart.mock.calls[1]).toEqual(cancelStart.mock.calls[0]);
      expect(f.repository.addSessionEntry).toHaveBeenCalledTimes(1);
      expect(f.startRun).not.toHaveBeenCalled();
      expect(f.box().value).toBe('Review the diff');
      expect(f.container.textContent).toContain('Queued request cancelled');
      expect(recovery.read()).toBeNull();
    },
  );

  it('says when an interrupt was read at the next request instead', async () => {
    const f = await mount();
    await f.type('Stop');
    await f.press();
    expect(f.container.textContent).toContain(messages.Composer.lowered);
  });

  it('sends a lost interrupt again as an interrupt', async () => {
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('connection reset'));
    await f.type('Stop');
    await f.press();
    await retryLostSend(f.container);
    expect(f.sendCommand).toHaveBeenCalledTimes(2);
    expect(steerPayload(f.sendCommand)).toMatchObject({ delivery: 'interrupt' });
  });

  it('distinguishes a pending message from the running job and keeps later edits', async () => {
    const f = await mount();
    const receipt = Promise.withResolvers<Awaited<ReturnType<typeof f.sendCommand>>>();
    f.sendCommand.mockReturnValueOnce(receipt.promise);
    await f.type('Check the dialog');
    await f.press();
    const pending = () =>
      [...f.container.querySelectorAll('[role="status"]')].some(
        (node) => node.textContent === 'Confirming message receipt…',
      );
    expect(pending()).toBe(true);
    expect(f.container.querySelector('button[aria-label="Send"]')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(
      f.container.querySelector<HTMLButtonElement>('[data-testid="composer-stop"]')?.disabled,
    ).toBe(false);
    await f.type('Another idea');
    await f.press();
    expect(f.sendCommand).toHaveBeenCalledTimes(1);
    await act(async () =>
      receipt.resolve({
        commandId: f.sendCommand.mock.calls[0]![0].commandId,
        runId: running.runId,
        status: 'queued',
        acceptedSeq: 4,
        target: 'execution:exec_writer',
        requestedBoundary: 'next_request',
        relatedEventIds: [],
      }),
    );
    expect(pending()).toBe(false);
    expect(f.box().value).toBe('Another idea');
  });

  it('sends nothing but spaces with no key', async () => {
    const f = await mount();
    await f.type('   ');
    for (const init of [{}, { ctrlKey: true }, { altKey: true }]) await f.press(init);
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
  });

  it('sends nothing with any key while a command is being chosen', async () => {
    const f = await mount();
    await f.type('/zzz');
    const menu = document.getElementById(f.box().getAttribute('aria-controls') ?? '');
    expect(menu?.getAttribute('role')).toBe('listbox');
    for (const init of [{}, { ctrlKey: true }, { altKey: true }]) await f.press(init);
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
  });

  it.each([
    ['joins', running, { exec_writer: 'active' }, true],
    ['starts a new request', null, {}, false],
  ] as const)(
    'says references apply to a new request only while the send key %s',
    async (_, active, executions, shown) => {
      writeComposerDraft('session', {
        text: 'Read @README.md first',
        references: [
          {
            id: 'file:readme',
            kind: 'file',
            label: 'README.md',
            reference: { kind: 'file', path: 'README.md' },
          },
        ],
      } as never);
      const held = messages.Composer.heldForNew.replace(
        '{items}',
        messages.Composer.held.references,
      );
      const f = await mount({ active, executions });
      expect(f.container.textContent?.includes(held)).toBe(shown);
    },
  );
});

describe('Stop in the composer', () => {
  const stop = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>('[data-testid="composer-stop"]');
  const cancels = (sendCommand: ReturnType<typeof vi.fn>) =>
    sendCommand.mock.calls.filter(([command]) => (command as { type?: string }).type === 'cancel');
  // The line's words now, not those fading out after a change.
  const line = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-activity-bar] > div [data-activity-text]')].at(-1);
  const confirmButton = () =>
    [...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === messages.RunCommands.confirmCancelRun,
    );
  const keepButton = () =>
    [...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === messages.RunCommands.keepRunning,
    );
  /**
   * What the dialog asks, by its title: the confirm button carries the same words, so the
   * dialog's text alone would not tell which dialog it is.
   */
  const asked = () => {
    const dialog = document.querySelector('[role="dialog"]');
    const title = dialog?.getAttribute('aria-labelledby');
    return title ? document.getElementById(title)?.textContent : undefined;
  };
  /** The control the next Tab reaches from `from`, in the dialog's own order. */
  const nextTab = (from: Element) => {
    const order = [
      ...(document
        .querySelector('[role="dialog"]')
        ?.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]') ??
        []),
    ].filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled);
    return order[order.indexOf(from as HTMLElement) + 1];
  };
  /** Waits, a little at a time, until `check` holds (the dialog's focus and exit take a moment). */
  const until = async (check: () => boolean) => {
    for (let waited = 0; !check() && waited < 2000; waited += 10)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  };
  /** Enter as a browser takes it on a focused button: unless something prevents it, a click. */
  const enter = async (target: Element) => {
    await act(async () => {
      const down = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      if (target.dispatchEvent(down)) (target as HTMLElement).click();
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    });
  };

  it('stops a conversation turn at once', async () => {
    const f = await mount();
    expect(stop(f.container)?.getAttribute('aria-label')).toBe(messages.Activity.stop);
    // What a send would do is not read out on Stop.
    expect(stop(f.container)?.hasAttribute('aria-description')).toBe(false);
    expect(f.container.querySelector('[data-slot="composer-send-menu"]')).toBeNull();
    await act(async () => stop(f.container)?.click());
    expect(cancels(f.sendCommand)).toHaveLength(1);
    expect(cancels(f.sendCommand)[0]?.[0]).toMatchObject({ runId: 'run_live', type: 'cancel' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each(['stop', 'shortcut', 'slash'] as const)(
    'asks once before stopping concurrent work by %s, and stops the whole request on confirmation',
    async (way) => {
      const f = await mount({
        executions: { exec_writer: 'active', exec_review: 'active', exec_adv: 'active' },
      });
      if (way === 'stop') await act(async () => stop(f.container)?.click());
      else if (way === 'shortcut') await act(async () => void runShortcut('run.stop'));
      else {
        await f.type('/stop');
        const option = [...document.querySelectorAll('[role="option"]')].find((node) =>
          node.textContent?.includes('/stop'),
        );
        expect(option).toBeDefined();
        await act(async () => {
          option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
      }
      expect(cancels(f.sendCommand)).toHaveLength(0);
      expect(asked()).toBe(messages.RunCommands.cancelRunQuestion);
      await act(async () => confirmButton()?.click());
      expect(cancels(f.sendCommand)).toHaveLength(1);
      expect(cancels(f.sendCommand)[0]?.[0]).toMatchObject({
        runId: 'run_live',
        type: 'cancel',
        payload: { scope: { kind: 'run' } },
      });
      await until(() => !document.querySelector('[role="dialog"]'));
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it('stops at once when only the main execution remains', async () => {
    const f = await mount({ executions: { exec_writer: 'active', exec_review: 'succeeded' } });
    await act(async () => stop(f.container)?.click());
    expect(cancels(f.sendCommand)).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each(['stop', 'shortcut', 'slash'] as const)(
    'asked by %s, a request without a loaded snapshot sends nothing until confirmed',
    async (way) => {
      const f = await mount({ runState: { snapshot: null } });
      if (way === 'stop') await act(async () => stop(f.container)?.click());
      else if (way === 'shortcut') await act(async () => void runShortcut('run.stop'));
      else {
        await f.type('/stop');
        const option = [...document.querySelectorAll('[role="option"]')].find((node) =>
          node.textContent?.includes('/stop'),
        );
        await act(async () => {
          option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
      }
      expect(cancels(f.sendCommand)).toHaveLength(0);
      expect(asked()).toBe(messages.RunCommands.cancelRunQuestion);
      await act(async () => confirmButton()?.click());
      expect(cancels(f.sendCommand)).toHaveLength(1);
    },
  );

  // execution-monitor.md: wherever the confirmation asks, the first focus is on Keep running.
  it.each(['stop', 'shortcut', 'slash'] as const)(
    'asked by %s, it puts the first focus on Keep running, keeps the run on Enter there and sends nothing, with Stop the run one Tab away',
    async (way) => {
      const f = await mount({
        executions: { exec_writer: 'active', exec_review: 'active' },
        runState: { snapshot: null },
      });
      const ask = async () => {
        if (way === 'stop') await act(async () => stop(f.container)?.click());
        else if (way === 'shortcut') await act(async () => void runShortcut('run.stop'));
        else {
          await f.type('/stop');
          const option = [...document.querySelectorAll('[role="option"]')].find((node) =>
            node.textContent?.includes('/stop'),
          );
          await act(async () => {
            option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          });
        }
        await act(async () => {});
      };
      await ask();
      expect(asked()).toBe(messages.RunCommands.cancelRunQuestion);
      await until(() => document.activeElement === keepButton());
      expect(document.activeElement).toBe(keepButton());
      expect(nextTab(keepButton() as HTMLElement)).toBe(confirmButton());

      await enter(document.activeElement as Element);
      await until(() => !document.querySelector('[role="dialog"]'));
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(f.sendCommand).not.toHaveBeenCalled();
      expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
      expect(f.startRun).not.toHaveBeenCalled();
    },
  );

  it('a confirmation that comes back after a reload asks again with the focus on Keep running', async () => {
    window.sessionStorage.setItem('corral:cancel-confirmation:run_live', 'pending');
    try {
      const f = await mount({
        executions: { exec_writer: 'active', exec_review: 'active' },
        runState: { snapshot: null },
      });
      await act(async () => {});
      expect(asked()).toBe(messages.RunCommands.cancelRunQuestion);
      await until(() => document.activeElement === keepButton());
      expect(document.activeElement).toBe(keepButton());
      expect(f.sendCommand).not.toHaveBeenCalled();
    } finally {
      window.sessionStorage.removeItem('corral:cancel-confirmation:run_live');
    }
  });

  it('hands the focus to the box when pressed by the keyboard, and leaves it alone for a pointer', async () => {
    const f = await mount();
    const press = (detail: number) =>
      act(async () => {
        const button = stop(f.container);
        button?.focus();
        button?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
      });
    await press(1);
    expect(document.activeElement).not.toBe(f.box());
    await press(0);
    expect(document.activeElement).toBe(f.box());
  });

  it('is not there while nothing runs', async () => {
    const f = await mount({ active: null });
    expect(stop(f.container)).toBeNull();
    expect(f.container.querySelector('button[aria-label="Send"]')).not.toBeNull();
  });

  it('shows just Stop while only spaces are written', async () => {
    const f = await mount();
    await f.type('   ');
    expect(stop(f.container)).not.toBeNull();
    expect(f.container.querySelector('button[aria-label="Send"]')).toBeNull();
  });

  it('asks first while the run’s snapshot is not read yet', async () => {
    const f = await mount({
      runState: {
        runId: 'run_other',
        projection: projection({ exec_other: 'active' }, 'run_other'),
      },
    });
    await act(async () => stop(f.container)?.click());
    expect(cancels(f.sendCommand)).toHaveLength(0);
    expect(asked()).toBe(messages.RunCommands.cancelRunQuestion);
  });

  it('opens the run’s record before it sends to it', async () => {
    const f = await mount({
      runState: {
        runId: 'run_other',
        projection: projection({ exec_other: 'active' }, 'run_other'),
      },
    });
    const open = vi.fn(async (runId: string) => {
      f.store.setState({ runId, projection: projection({ exec_writer: 'active' }) });
    });
    f.store.setState({ open } as never);
    await act(async () => stop(f.container)?.click());
    await act(async () => confirmButton()?.click());
    expect(open).toHaveBeenCalledWith('run_live');
    expect(cancels(f.sendCommand)).toHaveLength(1);
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(
      f.storeSend.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('says on the bar a run command the run refused, where a refusal is said, and can be pressed again', async () => {
    const f = await mount();
    f.sendCommand.mockResolvedValueOnce({ error: { message: 'The run changed' } } as never);
    await act(async () => stop(f.container)?.click());
    const refused = messages.Approvals.refused.replace('{message}', 'The run changed');
    expect(line(f.container)?.textContent).toContain(refused);
    // Said once, on the line, not again under the input.
    expect(f.container.textContent?.split(refused).length).toBe(2);
    expect(stop(f.container)?.disabled).toBe(false);
    // Pressed again, it is sent again and the line lets the refusal go as it is pressed, before
    // the answer comes.
    let answer = () => {};
    f.sendCommand.mockImplementationOnce(
      (command: { commandId: string }) =>
        new Promise((done) => {
          answer = () =>
            done({ commandId: command.commandId, runId: 'run_live', status: 'accepted' } as never);
        }),
    );
    await act(async () => stop(f.container)?.click());
    expect(cancels(f.sendCommand)).toHaveLength(2);
    expect(line(f.container)?.textContent ?? '').not.toContain(refused);
    await act(async () => answer());
    expect(line(f.container)?.textContent ?? '').not.toContain(refused);
  });

  it('says on the bar a run command whose answer was lost, in its own words', async () => {
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('Failed to fetch'));
    await act(async () => stop(f.container)?.click());
    expect(line(f.container)?.textContent).toContain(messages.Activity.commandUnconfirmed);
    expect(f.container.textContent).not.toContain('Failed to fetch');
    expect(stop(f.container)?.disabled).toBe(false);
  });

  it('lets a lost answer go once the run’s state says the command reached it', async () => {
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('Failed to fetch'));
    await act(async () => stop(f.container)?.click());
    expect(line(f.container)?.textContent).toContain(messages.Activity.commandUnconfirmed);
    // The run is being cancelled after all: Stop cannot be pressed, and nothing asks for it.
    await f.render({ ...running, status: 'cancelling' });
    expect(stop(f.container)?.disabled).toBe(true);
    expect(line(f.container)?.textContent ?? '').not.toContain(
      messages.Activity.commandUnconfirmed,
    );
  });

  it('lets a lost answer go with its run: nothing says it under the input', async () => {
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('Failed to fetch'));
    await act(async () => stop(f.container)?.click());
    expect(line(f.container)?.textContent).toContain(messages.Activity.commandUnconfirmed);
    await f.render(null);
    expect(f.container.textContent).not.toContain(messages.Activity.commandUnconfirmed);
    expect(
      [...f.container.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent),
    ).toEqual(expect.not.arrayContaining([expect.stringMatching(/./)]));
  });

  it('lets a lost answer go when its run ended before the answer was lost', async () => {
    const f = await mount();
    let lose = () => {};
    f.sendCommand.mockImplementationOnce(
      () =>
        new Promise((_done, fail) => {
          lose = () => fail(new Error('Failed to fetch'));
        }),
    );
    await act(async () => stop(f.container)?.click());
    await f.render(null);
    await act(async () => lose());
    expect(f.container.textContent).not.toContain(messages.Activity.commandUnconfirmed);
    expect(
      [...f.container.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent),
    ).toEqual(expect.not.arrayContaining([expect.stringMatching(/./)]));
  });

  it('says nothing under the input of a lost answer for a run its record says ended', async () => {
    const f = await mount();
    // Its record says it ended before the run list does: /pause still goes to it.
    await act(async () =>
      f.store.setState({
        projection: projection({ exec_writer: 'succeeded' }, 'run_live', 'succeeded'),
      }),
    );
    f.sendCommand.mockRejectedValueOnce(new Error('Failed to fetch'));
    await f.type('/pause');
    const option = [...document.querySelectorAll('[role="option"]')].find((node) =>
      node.textContent?.includes('/pause'),
    );
    expect(option, document.body.textContent ?? '').toBeDefined();
    await act(async () => {
      option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(f.sendCommand.mock.calls.map(([command]) => command.type)).toEqual(['pause']);
    expect(f.container.textContent).not.toContain(messages.Activity.commandUnconfirmed);
    expect(
      [...f.container.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent),
    ).toEqual(expect.not.arrayContaining([expect.stringMatching(/./)]));
  });

  it('says a refusal under the input once its run is no longer going', async () => {
    const f = await mount();
    f.sendCommand.mockResolvedValueOnce({ error: { message: 'The run changed' } } as never);
    await act(async () => stop(f.container)?.click());
    const refused = messages.Approvals.refused.replace('{message}', 'The run changed');
    expect(line(f.container)?.textContent).toContain(refused);
    await f.render(null);
    // Said once, by the composer, not lost with the run's line.
    expect(f.container.textContent?.split(refused).length).toBe(2);
    expect(line(f.container)?.textContent ?? '').not.toContain(refused);
  });

  it('cannot be pressed while the run is being cancelled', async () => {
    const f = await mount({ active: { ...running, status: 'cancelling' } });
    expect(stop(f.container)?.disabled).toBe(true);
  });

  it('holds Stop again for each replacement run even while a draft is open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = await mount();
      await f.type('Keep this draft');
      const switchRun = async (runId: string) => {
        await act(async () =>
          f.store.setState({ runId, projection: projection(undefined, runId) }),
        );
        await f.render({ ...running, runId, requestId: runId });
      };
      await switchRun('run_second');
      expect(stop(f.container)?.disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(400));
      await switchRun('run_third');
      await act(async () => vi.advanceTimersByTime(599));
      expect(stop(f.container)?.disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(1));
      expect(stop(f.container)?.disabled).toBe(false);
      await act(async () => stop(f.container)?.click());
      expect(cancels(f.sendCommand)).toHaveLength(1);
      expect(cancels(f.sendCommand)[0]?.[0]).toMatchObject({ runId: 'run_third' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes by the run’s command path and sends one cancel however often it is pressed', async () => {
    const f = await mount();
    let release = () => {};
    f.sendCommand.mockImplementationOnce(
      (command: { commandId: string }) =>
        new Promise((done) => {
          release = () =>
            done({ commandId: command.commandId, runId: 'run_live', status: 'accepted' } as never);
        }),
    );
    // Two presses before the page draws again, and one after.
    await act(async () => {
      stop(f.container)?.click();
      stop(f.container)?.click();
    });
    expect(stop(f.container)?.disabled).toBe(true);
    await act(async () => stop(f.container)?.click());
    expect(f.storeSend).toHaveBeenCalledTimes(1);
    expect(cancels(f.sendCommand)).toHaveLength(1);
    await act(async () => release());
    expect(stop(f.container)?.disabled).toBe(false);
  });

  it.each([
    ['a click', 'click'],
    ['the send key', 'key'],
  ] as const)(
    'is not pressed by the press that sent with %s: it waits a moment',
    async (_name, how) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const f = await mount();
        await f.type('Keep it short');
        if (how === 'key') await f.press();
        else
          await act(async () =>
            f.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click(),
          );
        expect(steerPayload(f.sendCommand)).toMatchObject({ delivery: 'interrupt' });
        // The input keeps Stop disabled for the same grace period after a send.
        expect(stop(f.container)?.disabled).toBe(true);
        await act(async () => stop(f.container)?.click());
        expect(cancels(f.sendCommand)).toHaveLength(0);
        await act(async () => vi.advanceTimersByTime(599));
        expect(stop(f.container)?.disabled).toBe(true);
        await act(async () => vi.advanceTimersByTime(1));
        expect(stop(f.container)?.disabled).toBe(false);
        await act(async () => stop(f.container)?.click());
        expect(cancels(f.sendCommand)).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe('the activity bar', () => {
  const openBar = async (container: HTMLElement) =>
    act(async () => container.querySelector<HTMLButtonElement>('[data-activity-toggle]')?.click());
  const barButton = (container: HTMLElement, words: string, within = '[data-activity-bar]') =>
    [...container.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
      (button) => button.textContent === words,
    );
  const commands = (sendCommand: ReturnType<typeof vi.fn>, type: string) =>
    sendCommand.mock.calls.filter(([command]) => (command as { type?: string }).type === type);

  it('resumes a paused request through the run command path', async () => {
    const f = await mount();
    await openBar(f.container);
    expect(commands(f.sendCommand, 'resume')).toHaveLength(0);
    await act(async () =>
      f.store.setState({ projection: projection({ exec_writer: 'active' }, 'run_live', 'paused') }),
    );
    await act(async () => barButton(f.container, messages.Activity.resume)?.click());
    expect(commands(f.sendCommand, 'resume')).toHaveLength(1);
    expect(commands(f.sendCommand, 'pause')).toHaveLength(0);
    expect(f.storeSend).toHaveBeenCalledOnce();
  });
});

describe('one Stop', () => {
  const openBar = async (container: HTMLElement) =>
    act(async () => container.querySelector<HTMLButtonElement>('[data-activity-toggle]')?.click());
  const barButton = (container: HTMLElement, words: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[data-activity-bar] button')].filter(
      (button) => button.textContent === words,
    );
  const stops = (container: HTMLElement) => ({
    slot: container.querySelectorAll('[data-slot="composer-host"] [data-testid="composer-stop"]')
      .length,
    duplicate:
      barButton(container, messages.Activity.stop).length +
      container.querySelectorAll('[data-activity-bar] [data-testid="composer-stop"]').length,
  });

  it('has Stop only in the input while nothing is written', async () => {
    const f = await mount();
    await openBar(f.container);
    expect(barButton(f.container, messages.Activity.pause)).toHaveLength(0);
    expect(stops(f.container)).toEqual({ slot: 1, duplicate: 0 });
  });

  it('keeps Stop in the same place while editing and clearing a draft', async () => {
    const f = await mount();
    await openBar(f.container);
    await f.type('Keep going');
    expect(stops(f.container)).toEqual({ slot: 1, duplicate: 0 });
    expect(f.container.querySelector('button[aria-label="Send"]')).not.toBeNull();
    await f.type('');
    expect(stops(f.container)).toEqual({ slot: 1, duplicate: 0 });
    const stop = f.container.querySelector<HTMLButtonElement>('[data-testid="composer-stop"]');
    expect(stop?.disabled).toBe(false);
    await act(async () => stop!.click());
    expect(f.sendCommand.mock.calls.map(([command]) => command.type)).toEqual(['cancel']);
  });

  it('stops once from the input beside Send while writing', async () => {
    const f = await mount();
    await openBar(f.container);
    await f.type('Keep going');
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>(
          '[data-slot="composer-host"] [data-testid="composer-stop"]',
        )
        ?.click(),
    );
    const cancels = f.sendCommand.mock.calls.filter(
      ([command]) => (command as { type?: string }).type === 'cancel',
    );
    expect(cancels).toHaveLength(1);
  });

  it('Stop stays in the input while the run’s record loads', async () => {
    const f = await mount({
      runState: {
        runId: 'run_other',
        projection: projection({ exec_other: 'active' }, 'run_other'),
      },
    });
    await openBar(f.container);
    expect(stops(f.container)).toEqual({ slot: 1, duplicate: 0 });
  });

  it('keeps Stop in the input for a draft of attachments alone', async () => {
    writeComposerDraft('session', {
      text: '',
      references: [],
      attachments: [NOTE],
    } as never);
    const f = await mount();
    await openBar(f.container);
    expect(f.container.textContent).toContain(NOTE.name);
    expect(stops(f.container)).toEqual({ slot: 1, duplicate: 0 });
  });
});

// features/composer-flow.md "합류 대상": images and references ride a new request and a next
// request; a join or an interrupt leaves them in the box with one line.
const IMAGE: ImageAttachment = {
  kind: 'image_attachment',
  imageId: 'img_0123456789abcdef',
  name: 'screen.png',
  mime: 'image/png',
  bytes: 120,
  sha256: 'a'.repeat(64),
  width: 10,
  height: 10,
};
const threeImages = [1, 2, 3].map((i) => ({
  ...IMAGE,
  imageId: `img_${i}`,
  name: `${i}.png`,
  sha256: String(i).repeat(64),
}));
const moveToDraft = (container: HTMLElement) => {
  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Move queued request to draft"]',
  );
  if (!button) throw new Error('Missing move to draft action');
  return button;
};
const NOTE = createTextAttachment('notes.txt', 'text/plain', 'Keep it short.');
const advice = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="send-advice"]');

describe('send advice from the context widget', () => {
  const profile = {
    profileId: 'model-a',
    provider: 'test',
    modelId: 'test-model',
    label: 'Test',
    available: true,
  };
  function runWithTools(tokens: number, runId = 'run_live') {
    const p = projection({ exec_writer: 'succeeded' }, runId, 'succeeded');
    p.mode = 'live';
    p.modelProfiles['model-a'] = {
      profile: profile.profileId,
      provider: profile.provider,
      modelId: profile.modelId,
      auth: 'api_key',
    };
    p.executions.exec_writer?.modelCallIds.push('call');
    p.modelCalls.call = {
      modelCallId: 'call',
      executionId: 'exec_writer',
      profile: 'model-a',
      contextSnapshotId: 'ctx',
      configRevision: 0,
      directiveIds: [],
      inputArtifactVersionIds: [],
      finished: true,
      usage: null,
      rawUsage: null,
      certainty: null,
    };
    const contextUsage: ContextUsageSnapshot = {
      version: 1,
      coverage: 'request',
      completeness: 'partial',
      method: 'pi-1.3.0-chars4',
      usedTokens: tokens + 12_000,
      parts: [
        { category: 'messages', tokens: 12_000, omission: 'unmeasured_image' },
        { category: 'system_tools', tokens: 15_000 },
        { category: 'mcp_tools', tokens: tokens - 15_000 },
      ],
    };
    const events = [
      {
        type: 'model.request_recorded',
        payload: { modelCallId: 'call', purpose: 'turn', sections: [], contextUsage },
      },
      { type: 'model.payload_recorded', payload: { modelCallId: 'call', contextUsage } },
    ] as RunEvent[];
    return { runId, projection: p, events };
  }

  it('shows all three items in order, with no extra read or change to Enter, permissions or compact', async () => {
    fixture.profiles = [profile];
    const attachment = createTextAttachment('draft.txt', 'text/plain', '가'.repeat(14_000));
    writeComposerDraft('session', { text: '', attachments: [attachment], references: [] });
    const f = await mount({ active: null, runState: runWithTools(20_000), permission: 'ask' });
    const offer = vi.fn(async () => ({
      offer: { throughRunId: 'run_live', availableAt: '2026-11-13T01:00:00Z' },
    }));
    const transport = fixture.services.transport as Record<string, ReturnType<typeof vi.fn>>;
    transport.returnCompaction = offer;
    await f.render(ended);
    expect(advice(f.container)?.textContent).toMatch(/^Attachments: about 21K tokens.*Compact$/);
    await f.type('Continue');
    const row = advice(f.container);
    expect(row?.getAttribute('role')).toBe('status');
    expect(row?.getAttribute('aria-relevant')).toBe('additions');
    expect(row?.textContent).toMatch(
      /Attachments: about 21K tokens.*Long history after a break.*Compact.*Tool definitions: about 20K tokens in the last request.*Request tools/,
    );
    expect(offer).toHaveBeenCalledOnce();
    expect(f.store.getState().open).not.toHaveBeenCalled();
    expect(transport.getSnapshot).not.toHaveBeenCalled();
    expect(transport.getRunSnapshot).not.toHaveBeenCalled();
    expect(transport.prepareRun).not.toHaveBeenCalled();
    expect(
      f.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled,
    ).toBe(false);
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    const request = f.startRun.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      brief: 'Continue',
      references: [attachment],
      conversation: { throughRunId: 'run_live' },
      choice: baseSession.choice,
    });
    expect(request).not.toHaveProperty('conversation.compact');
    expect(request).not.toHaveProperty('permissionMode');
  });

  it('opens the existing tools dialog, hides on refusal and suppresses a repeat only after acceptance', async () => {
    fixture.profiles = [profile];
    const profiles = vi.fn(async () => []);
    const f = await mount({
      active: ended,
      runState: runWithTools(20_000),
      harnesses: { profiles, entries: async () => [], packages: async () => [] },
    });
    const row = () => advice(f.container);
    await f.type('   ');
    expect(row()).toBeNull();
    await f.type('Continue');
    expect(row()?.textContent).toContain('Tool definitions: about 20K tokens in the last request');
    expect(profiles).not.toHaveBeenCalled();
    await act(async () => row()?.querySelector('button')?.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain(messages.RequestTools.editing);
    await act(async () => buttonSaying(document.body, messages.RequestTools.cancel)?.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(f.box().value).toBe('Continue');
    const transport = fixture.services.transport as { prepareRun: ReturnType<typeof vi.fn> };
    transport.prepareRun.mockResolvedValueOnce({
      ready: false,
      problems: [{ code: 'SCHEMA_INVALID', message: 'Refused', field: 'input' }],
    });
    await f.press();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(row()).toBeNull();
    await f.type('Edited');
    expect(f.container.textContent).toContain('Refused');
    expect(row()).toBeNull();
    await act(async () => editRequest('Edited'));
    expect(row()?.textContent).toContain('20K tokens');
    await f.press();
    expect(f.startRun).toHaveBeenCalledOnce();
    await act(async () => {
      f.store.setState(runWithTools(29_999, 'run_new'));
      await f.render({ ...ended, runId: 'run_new' });
    });
    await f.type('After acceptance');
    expect(row()).toBeNull();
    await act(async () => f.store.setState(runWithTools(30_000, 'run_new')));
    expect(row()?.textContent).toContain('30K tokens');
  });

  it('uses the last measured turn only for the current model, without filling a payload gap', async () => {
    fixture.profiles = [profile];
    const state = runWithTools(20_000);
    const f = await mount({ active: ended, runState: state });
    await f.type('Continue');
    const row = () => advice(f.container);
    expect(row()?.textContent).toContain('20K tokens');
    await act(async () => f.store.setState({ events: state.events.slice(0, 1) }));
    expect(row()).toBeNull();
    await act(async () => f.store.setState(runWithTools(19_999)));
    expect(row()).toBeNull();
    await act(async () => f.store.setState({ ...state, streamError: 'offline' }));
    expect(row()).toBeNull();
    await act(async () => f.store.setState({ streamError: null }));
    expect(row()?.textContent).toContain('20K tokens');
    await act(async () => f.store.setState({ initialLoadSeq: 50 }));
    expect(row()).toBeNull();
    await act(async () => f.store.setState({ initialLoadSeq: undefined }));
    expect(row()?.textContent).toContain('20K tokens');
    fixture.profiles = [{ ...profile, modelId: 'replacement' }];
    await f.render(ended);
    expect(row()).toBeNull();
  });

  it.each(['external', 'assistant', 'overridden tools'] as const)(
    'keeps only the localized attachment estimate for %s',
    async (kind) => {
      fixture.profiles = [profile];
      const attachment = createTextAttachment('memo.txt', 'text/plain', '가'.repeat(14_200));
      writeComposerDraft('session', {
        text: '첨부를 확인하세요',
        references: [],
        attachments: [attachment],
        ...(kind === 'overridden tools' ? { editingMode: 'hashline' } : {}),
      });
      const f = await mount({
        active: null,
        locale: 'ko',
        runState: runWithTools(22_000),
        session: {
          ...baseSession,
          ...(kind === 'assistant' ? { projectId: ASSISTANT_PROJECT_ID } : {}),
          ...(kind === 'external'
            ? { choice: { modelProfile: 'model-a', externalAgent: { agentId: 'agent_test' } } }
            : {}),
        },
      });
      const offer = vi.fn(async () => ({ offer: null }));
      Object.assign(fixture.services.transport as object, { returnCompaction: offer });
      await f.render(ended);
      expect(advice(f.container)?.textContent).toBe('첨부 약 2.1만토큰');
      if (kind !== 'overridden tools') expect(offer).not.toHaveBeenCalled();
    },
  );
});

it('counts text and collected page notes in send advice, leaves screenshots out and still steers', async () => {
  const note = createTextAttachment(
    'annotation-1.json',
    'application/json',
    JSON.stringify({ note: '가'.repeat(10_000) }),
    {
      kind: 'page',
      origin: 'https://shop.example',
      path: '/cart',
      pickedAt: '2026-11-18T12:00:00.000Z',
      generation: 2,
      screenshotHash: IMAGE.sha256,
    },
  );
  const file = createTextAttachment('notes.txt', 'text/plain', 'a'.repeat(20_000));
  writeComposerDraft('session', {
    text: 'Look at this page',
    references: [],
    attachments: [note, file],
    images: [IMAGE],
  });
  const f = await mount({ workspaces: { imageUrl: () => '/screen.png' } });
  const liveRegion = advice(f.container);
  expect(liveRegion?.textContent).toBe('Attachments: about 20K tokens');
  await f.type('x'.repeat(12_001));
  expect(advice(f.container)).toBeNull();
  expect(liveRegion?.textContent).toBe('');
  await f.type('Keep going');
  expect(advice(f.container)).toBe(liveRegion);
  expect(advice(f.container)?.textContent).toBe('Attachments: about 20K tokens');
  await f.press();
  expect(steerPayload(f.sendCommand)).toMatchObject({
    text: 'Keep going',
    attachments: [note, file],
  });
  expect(readComposerDraft('session').images).toEqual([IMAGE]);
  expect(advice(f.container)).toBeNull();
});

const HELD = messages.Composer.heldForNew.split('{items}')[0] ?? '';
const FILE_REF: RunReference = { kind: 'file', path: 'src/a.ts', lines: { start: 2, end: 4 } };
const withReferences = () =>
  writeComposerDraft('session', {
    text: 'Look at @src/a.ts:L2-L4 here',
    references: [
      {
        id: 'file:src/a.ts:2-4',
        kind: 'file',
        label: 'src/a.ts',
        lines: { start: 2, end: 4 },
        reference: FILE_REF,
      },
    ],
    attachments: [NOTE],
    images: [IMAGE],
  });

describe('what a next request carries', () => {
  it('retries the original steering command on reload when the draft has not changed', async () => {
    withReferences();
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('offline'));
    await f.press();
    const original = f.sendCommand.mock.calls[0]?.[0];
    expect(original).toBeDefined();
    const back = await reloadComposer();
    await back.press();
    expect(back.getReceipt).toHaveBeenCalledWith(running.runId, original?.commandId);
    expect(back.sendCommand).toHaveBeenCalledWith(original);
    const draft = readComposerDraft('session');
    expect(draft.text).toBe('');
    expect(draft.attachments ?? []).toEqual([]);
    expect(draft.references.map((item) => item.reference)).toEqual([FILE_REF]);
    expect(draft.images).toEqual([IMAGE]);
  });

  it('reconciles only the original steering files after adding another attachment and reloading', async () => {
    withReferences();
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('offline'));
    await f.press();
    const commandId = f.sendCommand.mock.calls[0]?.[0].commandId;
    expect(commandId).toBeDefined();
    const extra = createTextAttachment('later.txt', 'text/plain', 'Later');
    await act(async () => {
      appendComposerAttachment(
        beginAttachmentCapture({ hostId: 'host', projectId: 'project', sessionId: 'session' }),
        extra,
      );
    });
    await f.type('My follow-up');
    const back = await reloadComposer();
    back.getReceipt.mockResolvedValueOnce({ commandId, runId: running.runId, status: 'accepted' });
    await back.press();
    expect(back.getReceipt).toHaveBeenCalledWith(running.runId, commandId);
    expect(back.sendCommand).not.toHaveBeenCalled();
    expect(readComposerDraft('session')).toMatchObject({
      text: 'My follow-up',
      attachments: [extra],
      references: [{ reference: FILE_REF }],
      images: [IMAGE],
    });
  });

  it('keeps the unsent range and removes delivered files when typing ahead of a steering receipt', async () => {
    withReferences();
    const f = await mount();
    const receipt = Promise.withResolvers<void>();
    const send = f.sendCommand.getMockImplementation();
    if (!send) throw new Error('Missing send handler');
    f.sendCommand.mockImplementationOnce(async (command) => {
      await receipt.promise;
      return send(command);
    });
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({ attachments: [NOTE] });
    await f.type('Use this later');
    await act(async () => receipt.resolve());
    expect(readComposerDraft('session')).toMatchObject({
      text: 'Use this later',
      references: [{ reference: FILE_REF, inline: false }],
      images: [IMAGE],
    });
    expect(readComposerDraft('session').attachments ?? []).toEqual([]);
    await f.press({ altKey: true });
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      text: 'Use this later',
      references: [FILE_REF],
      images: [IMAGE],
    });
    expect(lastEntry(f.repository)).not.toHaveProperty('attachments');
  });

  it('keeps an identical file removed and reattached before a steering receipt', async () => {
    withReferences();
    const f = await mount();
    f.sendCommand.mockRejectedValueOnce(new Error('offline'));
    await f.press();
    const commandId = f.sendCommand.mock.calls[0]?.[0].commandId;
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>('button[aria-label="Remove notes.txt"]')
        ?.click(),
    );
    expect(readComposerDraft('session').attachments ?? []).toEqual([]);
    await act(async () => {
      appendComposerAttachment(
        beginAttachmentCapture({ hostId: 'host', projectId: 'project', sessionId: 'session' }),
        { ...NOTE },
      );
    });
    const back = await reloadComposer();
    back.getReceipt.mockResolvedValueOnce({ commandId, runId: running.runId, status: 'accepted' });
    await back.press();
    expect(back.getReceipt).toHaveBeenCalledWith(running.runId, commandId);
    expect(readComposerDraft('session').attachments).toEqual([NOTE]);
  });

  it('records its images and references with the request and clears them from the box', async () => {
    withReferences();
    const f = await mount({ executions: { exec_writer: 'succeeded' } });
    await chooseSendTo(f.container, messages.Composer.sendTo.next);
    expect(f.container.textContent).not.toContain(HELD);
    await f.press();
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      state: 'queued',
      text: 'Look at @src/a.ts:L2-L4 here',
      references: [FILE_REF],
      attachments: [NOTE],
      images: [IMAGE],
    });
    const left = readComposerDraft('session');
    expect(left.images ?? []).toEqual([]);
    expect(left.references).toEqual([]);
    expect(left.attachments ?? []).toEqual([]);
  });

  it('a new request starts with them in the order a saved request starts with', async () => {
    withReferences();
    const f = await mount({ active: null });
    await f.press();
    expect(
      (f.startRun.mock.calls[0]?.[0] as { references?: unknown } | undefined)?.references,
    ).toEqual([FILE_REF, NOTE, IMAGE]);
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'next',
      references: [FILE_REF],
      images: [IMAGE],
    });
  });

  it('Start now starts a saved request with the body the server would send', async () => {
    const entry: SessionEntry = {
      ...saved,
      text: 'Look at @src/a.ts:L2-L4 here',
      references: [FILE_REF],
      attachments: [NOTE],
      images: [IMAGE],
    };
    const f = await mount({ active: null, queued: [entry] });
    const start = buttonSaying(f.container, messages.Sessions.startNow);
    await act(async () => start?.click());
    await act(async () => {});
    expect(f.startRun).toHaveBeenCalledTimes(1);
    expect(f.startRun.mock.calls[0]?.[0]).toEqual({
      ...saved.start,
      schemaVersion: '0.1',
      commandId: queuedSessionCommandId('session', entry),
      sessionId: 'session',
      brief: entry.text,
      references: [FILE_REF, NOTE, IMAGE],
    });
  });

  it('a join leaves images and references for the next request and sends only the text attachment', async () => {
    withReferences();
    const f = await mount();
    expect(f.container.textContent).toContain(
      messages.Composer.heldForNew.replace(
        '{items}',
        `${messages.Composer.held.references} and ${messages.Composer.held.images}`,
      ),
    );
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({ attachments: [NOTE] });
    expect(steerPayload(f.sendCommand)).not.toHaveProperty('images');
    expect(steerPayload(f.sendCommand)).not.toHaveProperty('references');
    const recorded = lastEntry(f.repository);
    expect(recorded).toMatchObject({ intent: 'steer' });
    expect(recorded).not.toHaveProperty('images');
    expect(recorded).not.toHaveProperty('references');
    const draft = readComposerDraft('session');
    expect(draft.images).toEqual([IMAGE]);
    expect(draft.attachments ?? []).toEqual([]);
    expect(draft.text).toBe('');
    expect(draft.references.map((item) => item.reference)).toEqual([FILE_REF]);
    await f.type('Now use the file');
    await f.press({ altKey: true });
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      text: 'Now use the file',
      references: [FILE_REF],
      images: [IMAGE],
    });
    expect(readComposerDraft('session').references).toEqual([]);
  });

  it('a join with collected page notes sends the notes as text and leaves their screenshots in the box as plain images (browser-annotate.md 모아 두기)', async () => {
    const note = createTextAttachment(
      'annotation-1.json',
      'application/json',
      JSON.stringify({ element: { tag: 'button', label: 'button.pay 120×32' } }),
      {
        kind: 'page',
        origin: 'https://shop.example',
        path: '/cart',
        pickedAt: '2026-11-18T12:00:00.000Z',
        generation: 2,
        screenshotHash: IMAGE.sha256,
      },
    );
    writeComposerDraft('session', {
      text: 'Fix these',
      references: [],
      attachments: [note],
      images: [IMAGE],
    });
    const f = await mount({ workspaces: { imageUrl: () => '' } });
    // Held as the note's own: the plain image row does not list it.
    const removeImage = messages.Composer.removeImage.replace('{name}', IMAGE.name);
    const named = (name: string) =>
      [...f.container.querySelectorAll('button')].some(
        (button) => button.getAttribute('aria-label') === name,
      );
    expect(named(removeImage)).toBe(false);
    await f.press();
    expect(steerPayload(f.sendCommand)).toMatchObject({ attachments: [note] });
    expect(steerPayload(f.sendCommand)).not.toHaveProperty('images');
    const left = readComposerDraft('session');
    expect(left.attachments ?? []).toEqual([]);
    expect(left.images).toEqual([IMAGE]);
    // From then on it is an ordinary image in the box.
    await act(async () => {});
    expect(named(removeImage)).toBe(true);
  });

  it.each([
    ['a file range', 'Compare @src/a.ts:L2-L4 now', [FILE_REF]],
    ['a folder', 'Read @docs/ first', [{ kind: 'folder', path: 'docs' }]],
    [
      'a result and a run',
      'Use @result:1 from @"Run #1" please',
      [
        { kind: 'result', runId: 'run_old', artifactVersionId: 'art_1' },
        { kind: 'run', runId: 'run_live' },
      ],
    ],
  ] as [string, string, RunReference[]][])(
    'taken back to edit, comes back with its images and %s, and goes again the same',
    async (_, text, references) => {
      const entry: SessionEntry = {
        ...saved,
        text,
        references,
        attachments: [NOTE],
        images: [IMAGE],
      };
      const f = await mount({ queued: [entry], permission: 'accept_edits' });
      const edit = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) =>
          button.getAttribute('aria-label') ===
          messages.Sessions.moveQueuedMessage.replace('{text}', text),
      );
      expect(edit).toBeDefined();
      await act(async () => edit?.click());
      expect(f.box().value).toBe(text);
      const draft = readComposerDraft('session');
      expect(draft.images).toEqual([IMAGE]);
      expect(draft.references.map((item) => item.reference)).toEqual(references);
      // Taken back as a next request, nothing is held for a new one.
      expect(f.container.textContent).not.toContain(HELD);
      await f.press();
      expect(lastEntry(f.repository)).toMatchObject({
        intent: 'queue',
        text,
        permissionMode: 'accept_edits',
        references,
        attachments: [NOTE],
        images: [IMAGE],
      });
    },
  );
});

// The picker turns a picked file into a PNG and saves it; jsdom has no canvas, so both are faked.
const fakePngEncoding = () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage() {},
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(new Blob(['png'], { type: 'image/png' }));
  });
};

// features/composer-flow.md "합류 대상": images and references can be added while a run goes.
describe('adding images while a run goes', () => {
  const imageInput = (f: { container: HTMLElement }) =>
    f.container.querySelector<HTMLInputElement>(
      `input[type="file"][aria-label="${messages.Composer.attachImages}"]`,
    );
  const uploads = () => {
    fakePngEncoding();
    return { uploadImage: vi.fn(async () => IMAGE), imageUrl: () => '' };
  };
  const attach = async (f: { container: HTMLElement }) => {
    const input = imageInput(f);
    if (!input) throw new Error('no image input');
    const file = new File(['x'], 'screen.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => {});
  };
  afterEach(() => vi.restoreAllMocks());
  it('waits for an in-flight upload before moving queued images into the draft', async () => {
    const api = uploads();
    const upload = Promise.withResolvers<ImageAttachment>();
    api.uploadImage.mockReturnValueOnce(upload.promise);
    const f = await mount({ workspaces: api, queued: [{ ...saved, images: threeImages }] });
    const edit = moveToDraft(f.container);
    await attach(f);
    try {
      expect(edit.disabled).toBe(true);
    } finally {
      await act(async () => upload.resolve(IMAGE));
    }
    expect(edit.disabled).toBe(false);
    await act(async () => edit.click());
    expect(f.repository.updateSessionEntry).not.toHaveBeenCalled();
    expect(readComposerDraft('session').images).toEqual([IMAGE]);
  });
  // The "+" menu's image item, which opens the picker.
  const imageItemEnabled = async (f: { container: HTMLElement }) => {
    const trigger = f.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${messages.Composer.attachmentActions}"]`,
    );
    await act(async () => trigger?.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
      node.textContent?.includes(messages.Composer.attachImages),
    );
    expect(item).toBeDefined();
    const enabled =
      item?.getAttribute('aria-disabled') !== 'true' && !item?.hasAttribute('data-disabled');
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    return enabled;
  };

  it.each([
    ['with a target to join', { exec_writer: 'active' }],
    ['with nothing to join', { exec_writer: 'succeeded' }],
  ] as const)('can be added %s', async (_, executions) => {
    const f = await mount({ executions, workspaces: uploads() });
    expect(imageInput(f)?.disabled).toBe(false);
    expect(await imageItemEnabled(f)).toBe(true);
    await attach(f);
    expect(readComposerDraft('session').images).toEqual([IMAGE]);
  });

  it('can be added to a queued request taken back to edit', async () => {
    const f = await mount({ queued: [saved], workspaces: uploads() });
    const edit = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) =>
        button.getAttribute('aria-label') ===
        messages.Sessions.moveQueuedMessage.replace('{text}', saved.text),
    );
    await act(async () => edit?.click());
    expect(imageInput(f)?.disabled).toBe(false);
    expect(await imageItemEnabled(f)).toBe(true);
  });

  it('a next request takes the added image and clears it from the box', async () => {
    const f = await mount({ workspaces: uploads() });
    await f.type('Look at this');
    await attach(f);
    await f.press({ altKey: true });
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', images: [IMAGE] });
    expect(readComposerDraft('session').images ?? []).toEqual([]);
  });

  it('a join leaves the added image in the box and says it waits for a new request', async () => {
    const f = await mount({ workspaces: uploads() });
    await f.type('Look at this');
    await attach(f);
    expect(f.container.textContent).toContain(
      messages.Composer.heldForNew.replace('{items}', messages.Composer.held.images),
    );
    await f.press();
    expect(steerPayload(f.sendCommand)).not.toHaveProperty('images');
    expect(readComposerDraft('session').images).toEqual([IMAGE]);
  });
});

describe('files dropped on or pasted into the request box', () => {
  const card = (f: { container: HTMLElement }) =>
    f.container.querySelector<HTMLElement>('[data-focus-region="composer"]') as HTMLElement;
  const picture = (name: string) => new File(['x'], name, { type: 'image/png' });
  const saved = (name: string): ImageAttachment => ({
    ...IMAGE,
    name,
    imageId: `img_${name.replace(/\W/g, '').padEnd(16, '0').slice(0, 16)}`,
  });
  const uploads = () => {
    fakePngEncoding();
    return {
      uploadImage: vi.fn(async (_sessionId: string, name: string) => saved(name)),
      imageUrl: (_sessionId: string, imageId: string) => `/images/${imageId}`,
    };
  };
  const drag = async (
    type: 'dragover' | 'dragleave' | 'drop',
    target: HTMLElement,
    files: File[],
    related: Node | null = null,
  ) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { types: ['Files'], files, dropEffect: 'none' },
    });
    Object.defineProperty(event, 'relatedTarget', { value: related });
    await act(async () => {
      target.dispatchEvent(event);
    });
    for (let turn = 0; turn < 3; turn++) await act(async () => {});
    return event;
  };
  const paste = async (target: HTMLElement, files: File[]) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files, getData: () => '' } });
    await act(async () => {
      target.dispatchEvent(event);
    });
    for (let turn = 0; turn < 3; turn++) await act(async () => {});
    return event;
  };
  const strip = (f: { container: HTMLElement }) =>
    f.container.querySelector<HTMLElement>(`ul[aria-label="${messages.Composer.attachmentStrip}"]`);
  const chipNames = (f: { container: HTMLElement }) =>
    [...(strip(f)?.querySelectorAll<HTMLElement>('[data-attachment]') ?? [])].map((chip) =>
      chip.getAttribute('data-attachment'),
    );
  const refusal = (f: { container: HTMLElement }) =>
    f.container.querySelector<HTMLElement>('[data-attachments-refused]')?.textContent ?? '';
  afterEach(() => vi.restoreAllMocks());

  it('shows where a dragged file will land while it is over the box, text written or not, and stops when it leaves', async () => {
    const f = await mount({ workspaces: uploads() });
    await f.type('Half a thought');
    const over = await drag('dragover', card(f), [picture('screen.png')]);
    expect(over.defaultPrevented).toBe(true);
    expect(card(f).textContent).toContain(messages.Composer.dropToAttach);
    await drag('dragleave', card(f), []);
    expect(card(f).textContent).not.toContain(messages.Composer.dropToAttach);
    expect(f.box().value).toBe('Half a thought');
  });

  it('does not take a drag that carries no file', async () => {
    const f = await mount({ workspaces: uploads() });
    const event = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['text/plain'], files: [] } });
    await act(async () => {
      card(f).dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(card(f).textContent).not.toContain(messages.Composer.dropToAttach);
  });

  it('attaches a dropped picture as a chip with its picture and name, and keeps the text', async () => {
    const api = uploads();
    const f = await mount({ workspaces: api });
    await f.type('Look at this');
    const dropped = await drag('drop', card(f), [picture('screen.png')]);
    expect(dropped.defaultPrevented).toBe(true);
    expect(api.uploadImage).toHaveBeenCalledTimes(1);
    expect(readComposerDraft('session').images).toEqual([saved('screen.png')]);
    expect(chipNames(f)).toEqual(['screen.png']);
    expect(strip(f)?.querySelector('img')?.getAttribute('src')).toBe(
      `/images/${saved('screen.png').imageId}`,
    );
    expect(card(f).textContent).not.toContain(messages.Composer.dropToAttach);
    expect(f.box().value).toBe('Look at this');
  });

  it('attaches what fits of a mixed drop and says which file it left and why', async () => {
    const f = await mount({ workspaces: uploads() });
    await drag('drop', card(f), [
      new File(['가'.repeat(14_000)], 'notes.txt', { type: 'text/plain' }),
      new File(['8BPS'], 'mock.psd', { type: 'image/vnd.adobe.photoshop' }),
    ]);
    expect(readComposerDraft('session').attachments?.map((item) => item.name)).toEqual([
      'notes.txt',
    ]);
    expect(chipNames(f)).toEqual(['notes.txt']);
    expect(refusal(f)).toContain('mock.psd');
    expect(refusal(f)).toContain(messages.Composer.refused.unsupported);
    expect(advice(f.container)).toBeNull();
    await drag('drop', card(f), [new File(['more'], 'more.txt', { type: 'text/plain' })]);
    expect(advice(f.container)?.textContent).toBe('Attachments: about 21K tokens');
  });

  it('with two pictures attached, takes one more of two dropped and names the other', async () => {
    const api = uploads();
    writeComposerDraft('session', {
      text: '',
      references: [],
      attachments: [],
      images: [saved('one.png'), saved('two.png')],
    });
    const f = await mount({ workspaces: api });
    await drag('drop', card(f), [picture('three.png'), picture('four.png')]);
    expect(api.uploadImage).toHaveBeenCalledTimes(1);
    expect(chipNames(f)).toEqual(['one.png', 'two.png', 'three.png']);
    expect(refusal(f)).toContain('four.png');
    expect(refusal(f)).toContain(messages.Composer.refused.imageLimit.replace('{max}', '3'));
  });

  it('names a picture pasted from the clipboard and attaches it', async () => {
    const api = uploads();
    const f = await mount({ workspaces: api });
    const pasted = await paste(f.box(), [picture('image.png')]);
    expect(pasted.defaultPrevented).toBe(true);
    expect(api.uploadImage.mock.calls[0]?.[1]).toBe('pasted-image.png');
    expect(chipNames(f)).toEqual(['pasted-image.png']);
  });

  it('names a picture pasted while another is still uploading apart from it, says a shared reason once, and never names an attached picture as refused', async () => {
    const api = uploads();
    let finish: (image: ImageAttachment) => void = () => undefined;
    api.uploadImage.mockImplementationOnce(
      () => new Promise<ImageAttachment>((resolve) => (finish = resolve)),
    );
    const f = await mount({ workspaces: api });
    await paste(f.box(), [picture('image.png')]);
    expect(strip(f)?.querySelector('[aria-busy="true"]')).not.toBeNull();
    const late = await paste(f.box(), [picture('image.png')]);
    expect(late.defaultPrevented).toBe(true);
    const dropped = await drag('drop', card(f), [picture('late.png')]);
    expect(dropped.defaultPrevented).toBe(true);
    const again = await paste(f.box(), [picture('image.png')]);
    expect(again.defaultPrevented).toBe(true);
    const reason = messages.Composer.refused.attachBusy;
    const attachedNamed = /(?<![\w-])pasted-image\.png/;
    expect(refusal(f)).toContain(messages.Composer.notAttached.replace('{items}', ''));
    expect(refusal(f)).toContain('pasted-image-2.png');
    expect(refusal(f)).toContain('late.png');
    expect(refusal(f)).toContain('pasted-image-3.png');
    expect(refusal(f).split(reason)).toHaveLength(2);
    expect(refusal(f)).not.toMatch(attachedNamed);
    await act(async () => finish(saved('pasted-image.png')));
    for (let turn = 0; turn < 3; turn++) await act(async () => {});
    expect(api.uploadImage).toHaveBeenCalledTimes(1);
    expect(chipNames(f)).toEqual(['pasted-image.png']);
    expect(refusal(f)).toContain('late.png');
    expect(refusal(f)).not.toMatch(attachedNamed);
    await paste(f.box(), [picture('image.png')]);
    expect(api.uploadImage.mock.calls[1]?.[1]).toBe('pasted-image-2.png');
    expect(chipNames(f)).toEqual(['pasted-image.png', 'pasted-image-2.png']);
    expect(refusal(f)).toBe('');
  });

  it('opens a chip as a preview of that attachment', async () => {
    const f = await mount({ workspaces: uploads() });
    await drag('drop', card(f), [picture('screen.png')]);
    const open = strip(f)?.querySelector<HTMLButtonElement>('[data-attachment] button');
    await act(async () => open?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('screen.png');
    expect(dialog?.querySelector('img')?.getAttribute('alt')).toBe('screen.png');
  });

  it('where pictures are not taken, says so for the picture and still takes the file', async () => {
    const f = await mount({ mode: 'browser' });
    await drag('drop', card(f), [
      picture('screen.png'),
      new File(['Keep it short.'], 'notes.txt', { type: 'text/plain' }),
    ]);
    expect(chipNames(f)).toEqual(['notes.txt']);
    expect(refusal(f)).toContain('screen.png');
    expect(refusal(f)).toContain(messages.Composer.refused.imagesUnavailable);
  });
});

// features/composer-flow.md "대기 요청과 넘겨받기": every way back into the box brings the same.
describe('a request taken back into the box', () => {
  const RUN_REF: RunReference = { kind: 'run', runId: 'run_live' };
  const text = 'Compare @src/a.ts:L2-L4 with @"Run #1" please';
  const sent: SessionEntry = {
    entryId: 'entry_sent',
    intent: 'next',
    text,
    createdAt: '2026-11-13T00:00:00Z',
    state: 'refused',
    runId: null,
    executionId: null,
    detail: 'No',
    references: [FILE_REF, RUN_REF],
    attachments: [NOTE],
    images: [IMAGE],
  };
  const comesBack = () => {
    const draft = readComposerDraft('session');
    expect(draft.text).toBe(text);
    expect(draft.references.map((item) => item.reference)).toEqual([FILE_REF, RUN_REF]);
    expect(draft.attachments).toEqual([NOTE]);
    expect(draft.images).toEqual([IMAGE]);
  };

  it('to be edited, its chips, images and text attachments come back and go again the same', async () => {
    const f = await mount({ active: ended });
    await act(async () => editRequest(sent.text, sent));
    comesBack();
    await f.press();
    expect(
      (f.startRun.mock.calls[0]?.[0] as { references?: unknown } | undefined)?.references,
    ).toEqual([FILE_REF, RUN_REF, NOTE, IMAGE]);
  });

  const DRAFT_NOTE = createTextAttachment('draft.txt', 'text/plain', 'Half written.');
  const halfDraft = () =>
    writeComposerDraft('session', {
      text: 'Half typed',
      references: [],
      attachments: [DRAFT_NOTE],
    });

  const files = (prefix: string) =>
    [1, 2, 3].map((n) => createTextAttachment(`${prefix}${n}.txt`, 'text/plain', `${prefix}${n}`));

  it('updates send advice without inspecting a retained source again when merging a queued draft', async () => {
    const report = createTextAttachment('check.txt', 'text/plain', '가'.repeat(12_000), {
      kind: 'check',
      hostId: 'host',
      projectId: 'project',
      sessionId: 'session',
      verificationId: 'verification',
      commandId: 'test',
      tree: 'b'.repeat(40),
    });
    const verifications = vi.fn(async () => []);
    const extra = createTextAttachment('queued.txt', 'text/plain', 'q'.repeat(8_000));
    writeComposerDraft('session', { text: 'Half typed', references: [], attachments: [report] });
    const f = await mount({
      queued: [{ ...saved, attachments: [extra] }],
      workspaces: { verifications },
    });
    expect(advice(f.container)).toBeNull();
    expect(verifications).toHaveBeenCalledOnce();
    await act(async () => moveToDraft(f.container).click());
    expect(advice(f.container)?.textContent).toBe('Attachments: about 20K tokens');
    expect(verifications).toHaveBeenCalledOnce();
  });

  it('checks the combined text attachment limit before moving, and lets the person fix the draft', async () => {
    const kept = files('draft');
    const incoming = files('queue');
    writeComposerDraft('session', { text: 'Half typed', references: [], attachments: kept });
    const f = await mount({ queued: [{ ...saved, attachments: incoming }] });
    const edit = moveToDraft(f.container);
    await act(async () => {
      edit.focus();
      edit.click();
    });
    expect(f.repository.updateSessionEntry).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(edit);
    expect(edit.disabled).toBe(false);
    expect(
      [...f.container.querySelectorAll('[role="alert"]')].map((node) => node.textContent),
    ).toContain(
      'Not moved. A request holds up to 5 text attachments. Remove 1 from the draft, then try again.',
    );
    expect(readComposerDraft('session')).toMatchObject({ text: 'Half typed', attachments: kept });
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>('button[aria-label="Remove draft3.txt"]')
        ?.click(),
    );
    expect(f.container.textContent).not.toContain('Not moved.');
    await act(async () => edit.click());
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(readComposerDraft('session')).toMatchObject({
      text: `Half typed\n\n${saved.text}`,
      attachments: [...kept.slice(0, 2), ...incoming],
    });
  });

  it('counts a shared attachment once before moving a queued request at the limit', async () => {
    const kept = files('draft');
    const incoming = [...kept.slice(1, 2), ...files('queue').slice(0, 2)];
    writeComposerDraft('session', { text: '', references: [], attachments: kept });
    const f = await mount({ queued: [{ ...saved, attachments: incoming }] });
    await act(async () => moveToDraft(f.container).click());
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(readComposerDraft('session').attachments).toEqual([...kept, ...incoming.slice(1)]);
  });

  it('keeps both requests intact if taking the queued images would exceed the image limit', async () => {
    writeComposerDraft('session', { text: 'Keep this', references: [], images: threeImages });
    const f = await mount({ queued: [{ ...saved, images: [IMAGE] }] });
    await act(async () => moveToDraft(f.container).click());
    expect(f.repository.updateSessionEntry).not.toHaveBeenCalled();
    expect(f.container.textContent).toContain('up to 3 images. Remove 1 from the draft');
    expect(readComposerDraft('session')).toMatchObject({ text: 'Keep this', images: threeImages });
  });

  it('waits for an edit receipt and merges the saved message once with what was typed meanwhile', async () => {
    halfDraft();
    const f = await mount({ queued: [saved] });
    const receipt = Promise.withResolvers<SessionResult>();
    f.repository.updateSessionEntry.mockReturnValueOnce(receipt.promise);
    const edit = f.container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Move queued request to draft"]',
    );
    await act(async () => {
      edit?.click();
      edit?.click();
    });
    expect(edit?.disabled).toBe(true);
    expect(f.box().value).toBe('Half typed');
    await f.type('Keep the later edit');
    await act(async () => receipt.resolve({ ok: true, session: baseSession }));
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(f.box().value).toBe(`Keep the later edit\n\n${saved.text}`);
    expect(readComposerDraft('session')).toMatchObject({ queue: true, attachments: [DRAFT_NOTE] });
  });

  it('does not dismiss a queued request against a draft replaced in another window', async () => {
    halfDraft();
    const f = await mount({ queued: [{ ...saved, attachments: files('queue') }] });
    localStorage.setItem('corral:session-draft-revision:session', 'newer');
    localStorage.setItem(
      'corral:session-draft:session',
      JSON.stringify({
        v: 2,
        text: 'Other draft',
        references: [],
        attachments: files('other'),
      }),
    );
    await act(async () => moveToDraft(f.container).click());
    expect(f.repository.updateSessionEntry).not.toHaveBeenCalled();
    expect(f.container.textContent).toContain(messages.Sessions.queueDraftChanged);
    expect(f.box().value).toBe('Half typed');
    expect(readComposerDraft('session')).toMatchObject({
      text: 'Other draft',
      attachments: files('other'),
    });
  });

  it('recovers a dismissed edit after another tab fills the draft during the move', async () => {
    const queued = { ...saved, commandId: 'cmd_edit', attachments: files('queue') };
    const other = { text: 'Other draft', references: [], attachments: files('other') };
    const dismissed: SessionEntry = {
      ...queued,
      state: 'dismissed',
      dismissal: { by: 'person', reason: 'edited' },
    };
    const session = { ...baseSession, entries: [dismissed] };
    halfDraft();
    const f = await mount({ queued: [queued] });
    const receipt = Promise.withResolvers<SessionResult>();
    f.repository.updateSessionEntry.mockReturnValueOnce(receipt.promise);
    await act(async () => moveToDraft(f.container).click());
    localStorage.setItem('corral:session-draft-revision:session', 'other');
    localStorage.setItem('corral:session-draft:session', JSON.stringify({ v: 2, ...other }));
    await act(async () => receipt.resolve({ ok: true, session }));
    expect(readComposerDraft('session')).toEqual(other);
    expect(f.container.textContent).toContain(messages.Sessions.queueHeldDraftChanged);
    const retry = buttonSaying(f.container, messages.Sessions.queueRestoreToDraft);
    if (!retry) throw new Error('Missing restore action');
    await act(async () => {
      retry.focus();
      retry.click();
    });
    expect(document.activeElement).toBe(retry);
    expect(f.box().value).toBe('Half typed');
    expect(readComposerDraft('session')).toEqual(other);
    const back = await reloadComposer(session);
    expect(readComposerDraft('session')).toEqual(other);
    expect(back.container.textContent).toContain('Remove 1 from the draft');
    await act(async () =>
      back.container
        .querySelector<HTMLButtonElement>('button[aria-label="Remove other3.txt"]')
        ?.click(),
    );
    await act(async () =>
      buttonSaying(back.container, messages.Sessions.queueRestoreToDraft)?.click(),
    );
    expect(document.activeElement).toBe(back.box());
    expect(back.repository.updateSessionEntry).not.toHaveBeenCalled();
    expect(readComposerDraft('session')).toMatchObject({
      text: `Other draft\n\n${queued.text}`,
      attachments: [...other.attachments.slice(0, 2), ...queued.attachments],
    });
    const again = await reloadComposer(session);
    expect(again.box().value).toBe(`Other draft\n\n${queued.text}`);
    expect(buttonSaying(again.container, messages.Sessions.queueRestoreToDraft)).toBeUndefined();
  });

  it('merges the latest draft on explicit restore when this tab is still empty', async () => {
    const f = await mount({ queued: [{ ...saved, attachments: [DRAFT_NOTE] }] });
    const receipt = Promise.withResolvers<SessionResult>();
    f.repository.updateSessionEntry.mockReturnValueOnce(receipt.promise);
    await act(async () => moveToDraft(f.container).click());
    const other = {
      text: 'See @src/a.ts:L2-L4',
      references: [
        {
          kind: 'file',
          id: 'file:a',
          label: 'src/a.ts',
          lines: FILE_REF.lines,
          reference: FILE_REF,
        },
      ],
      images: [IMAGE],
      attachments: [NOTE],
      editingMode: 'hashline',
    };
    localStorage.setItem('corral:session-draft-revision:session', 'other');
    localStorage.setItem('corral:session-draft:session', JSON.stringify({ v: 2, ...other }));
    await act(async () => receipt.resolve({ ok: true, session: baseSession }));
    expect(f.box().value).toBe('');
    expect(readComposerDraft('session')).toEqual(other);
    const retry = buttonSaying(f.container, messages.Sessions.queueRestoreToDraft);
    if (!retry) throw new Error('Missing restore action');
    await act(async () => {
      retry.focus();
      retry.click();
    });
    expect(document.activeElement).toBe(f.box());
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(readComposerDraft('session')).toEqual({
      ...other,
      text: `${other.text}\n\n${saved.text}`,
      attachments: [NOTE, DRAFT_NOTE],
      queue: true,
    });
    expect(buttonSaying(f.container, messages.Sessions.queueRestoreToDraft)).toBeUndefined();
  });

  it('protects the other tab’s draft while clearing local input to restore a held request', async () => {
    const f = await mount({ queued: [saved] });
    await f.type('Local text');
    const receipt = Promise.withResolvers<SessionResult>();
    f.repository.updateSessionEntry.mockReturnValueOnce(receipt.promise);
    await act(async () => moveToDraft(f.container).click());
    localStorage.setItem('corral:session-draft-revision:session', 'newer');
    localStorage.setItem('corral:session-draft:session', 'Keep this too');
    await act(async () => receipt.resolve({ ok: true, session: baseSession }));
    expect(f.container.textContent).toContain(messages.Sessions.queueHeldDraftChanged);
    await f.type('');
    expect(readComposerDraft('session').text).toBe('Keep this too');
    await act(async () =>
      buttonSaying(f.container, messages.Sessions.queueRestoreToDraft)?.click(),
    );
    expect(f.box().value).toBe(`Keep this too\n\n${saved.text}`);
    expect(readComposerDraft('session').text).toBe(f.box().value);
  });

  it('keeps a confirmed edit available when storing the merged draft fails', async () => {
    halfDraft();
    const f = await mount({ queued: [{ ...saved, attachments: [NOTE] }] });
    const write = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (this === localStorage && key === 'corral:session-draft:session')
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      write.call(this, key, value);
    });
    try {
      await act(async () => moveToDraft(f.container).click());
      expect(f.box().value).toBe('Half typed');
      expect(readComposerDraft('session').attachments).toEqual([DRAFT_NOTE]);
      expect(f.container.textContent).toContain(messages.Sessions.queueHeldStorage);
    } finally {
      full.mockRestore();
    }
    await act(async () =>
      buttonSaying(f.container, messages.Sessions.queueRestoreToDraft)?.click(),
    );
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(readComposerDraft('session')).toMatchObject({
      text: `Half typed\n\n${saved.text}`,
      attachments: [DRAFT_NOTE, NOTE],
    });
  });

  it('leaves the request queued when this tab cannot save recovery details', async () => {
    halfDraft();
    const f = await mount({ queued: [saved] });
    const write = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (this === sessionStorage) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      write.call(this, key, value);
    });
    try {
      await act(async () => moveToDraft(f.container).click());
      expect(f.repository.updateSessionEntry).not.toHaveBeenCalled();
      expect(f.container.textContent).toContain(messages.Sessions.queueEditStorage);
      expect(readComposerDraft('session')).toMatchObject({
        text: 'Half typed',
        attachments: [DRAFT_NOTE],
      });
    } finally {
      full.mockRestore();
    }
  });

  it('leaves the draft alone when the saved message has already started in another tab', async () => {
    halfDraft();
    const f = await mount({ queued: [saved] });
    f.repository.updateSessionEntry.mockResolvedValueOnce({
      ok: false,
      error: 'revision_conflict',
      message: 'Already started',
    });
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>('button[aria-label^="Move queued request to draft"]')
        ?.click(),
    );
    expect(f.box().value).toBe('Half typed');
    expect(readComposerDraft('session').attachments).toEqual([DRAFT_NOTE]);
    expect(f.container.textContent).toContain('The queued request changed');
    expect(f.startRun).not.toHaveBeenCalled();
  });

  it('reports an unconfirmed removal without changing the draft or retrying the write', async () => {
    halfDraft();
    const f = await mount({ queued: [saved] });
    f.repository.updateSessionEntry.mockResolvedValueOnce({
      ok: false,
      error: 'storage_unavailable',
      message: 'Connection lost',
    });
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>('button[aria-label^="Remove queued request"]')
        ?.click(),
    );
    expect(f.container.textContent).toContain('Could not confirm the queue change');
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(f.box().value).toBe('Half typed');
  });

  it('recovers a saved edit from its record when the response is lost', async () => {
    const f = await mount({ queued: [saved] });
    f.repository.updateSessionEntry.mockResolvedValueOnce({
      ok: false,
      error: 'storage_unavailable',
      message: 'Connection lost',
    });
    f.repository.getSession.mockResolvedValueOnce({
      ...baseSession,
      entries: [{ ...saved, state: 'dismissed', dismissal: { by: 'person', reason: 'edited' } }],
    });
    await act(async () =>
      f.container
        .querySelector<HTMLButtonElement>('button[aria-label^="Move queued request to draft"]')
        ?.click(),
    );
    expect(f.repository.getSession).toHaveBeenCalledWith('session');
    expect(f.box().value).toBe(saved.text);
    expect(readComposerDraft('session').queue).toBe(true);
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
  });

  it('recovers only a matching edit when a later session refresh confirms a lost response', async () => {
    const queued = { ...saved, commandId: 'cmd_late', attachments: [NOTE] };
    const f = await mount({ queued: [queued] });
    f.repository.updateSessionEntry.mockRejectedValueOnce(new Error('offline'));
    f.repository.getSession.mockRejectedValueOnce(new Error('offline'));
    await act(async () => moveToDraft(f.container).click());
    expect(f.container.textContent).toContain(messages.Sessions.queueChangeUnknown);
    const dismissed: SessionEntry = {
      ...queued,
      state: 'dismissed',
      dismissal: { by: 'person', reason: 'edited' },
    };
    await f.render(running, {
      ...baseSession,
      entries: [{ ...dismissed, commandId: 'cmd_other' }],
    });
    expect(f.box().value).toBe('');
    await f.render(running, { ...baseSession, entries: [dismissed] });
    expect(f.box().value).toBe(saved.text);
    expect(readComposerDraft('session').attachments).toEqual([NOTE]);
    expect(f.container.textContent).not.toContain(messages.Sessions.queueChangeUnknown);
    expect(f.repository.updateSessionEntry).toHaveBeenCalledOnce();
  });

  it('taken back from the queue into a box that holds a draft, keeps the draft and its attachment', async () => {
    halfDraft();
    const queued: SessionEntry = { ...saved, attachments: [NOTE], images: [IMAGE] };
    const f = await mount({ queued: [queued] });
    const edit = f.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${messages.Sessions.moveQueuedMessage.replace('{text}', saved.text)}"]`,
    );
    await act(async () => edit?.click());
    expect(f.box().value).toBe(`Half typed\n\n${saved.text}`);
    const draft = readComposerDraft('session');
    expect(draft.attachments).toEqual([DRAFT_NOTE, NOTE]);
    expect(draft.images).toEqual([IMAGE]);
  });

  it('taken back into a draft with images and references, each one stays once and goes out once', async () => {
    withReferences();
    const folder: RunReference = { kind: 'folder', path: 'docs' };
    const queued: SessionEntry = {
      ...saved,
      text: 'Read @docs/ and @src/a.ts:L2-L4 again',
      references: [folder, FILE_REF],
      attachments: [NOTE],
      images: [IMAGE],
    };
    const f = await mount({ queued: [queued] });
    const edit = f.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${messages.Sessions.moveQueuedMessage.replace('{text}', queued.text)}"]`,
    );
    await act(async () => edit?.click());
    const joined = `Look at @src/a.ts:L2-L4 here\n\n${queued.text}`;
    expect(f.box().value).toBe(joined);
    const draft = readComposerDraft('session');
    expect(draft.references.map((item) => item.reference)).toEqual([FILE_REF, folder]);
    expect(draft.attachments).toEqual([NOTE]);
    expect(draft.images).toEqual([IMAGE]);
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      text: joined,
      references: [FILE_REF, folder],
      attachments: [NOTE],
      images: [IMAGE],
    });
  });

  it('taken back to edit into a box that holds a draft, keeps the draft beside what comes back', async () => {
    halfDraft();
    await mount({ active: ended });
    await act(async () => editRequest(sent.text, sent));
    const draft = readComposerDraft('session');
    expect(draft.text).toBe(`Half typed\n\n${text}`);
    expect(draft.references.map((item) => item.reference)).toEqual([FILE_REF, RUN_REF]);
    expect(draft.attachments).toEqual([DRAFT_NOTE, NOTE]);
    expect(draft.images).toEqual([IMAGE]);
  });

  const arrow = (f: { box(): HTMLTextAreaElement }, key: 'ArrowUp' | 'ArrowDown') =>
    act(async () => {
      f.box().focus();
      f.box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });

  it('the up arrow in a box that holds only an attachment changes nothing', async () => {
    writeComposerDraft('session', {
      text: '',
      references: [],
      attachments: [DRAFT_NOTE],
    });
    const f = await mount({ active: ended, session: { ...baseSession, entries: [sent] } });
    await arrow(f, 'ArrowUp');
    expect(f.box().value).toBe('');
    expect(readComposerDraft('session').attachments).toEqual([DRAFT_NOTE]);
  });

  it('keeps a reference-only draft through history and combines it with a queued reference without a token', async () => {
    writeComposerDraft('session', {
      text: '',
      references: [
        { id: 'run:run_live', kind: 'run', label: 'Run #1', reference: RUN_REF, inline: false },
      ],
    });
    const f = await mount({
      session: { ...baseSession, entries: [sent] },
      queued: [{ ...saved, references: [FILE_REF] }],
    });
    await arrow(f, 'ArrowUp');
    expect(f.box().value).toBe('');
    await act(async () => moveToDraft(f.container).click());
    expect(f.box().value).toBe(saved.text);
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({
      intent: 'queue',
      references: [RUN_REF, FILE_REF],
    });
  });

  it('keeps a held result when removing a later result token from a queued draft', async () => {
    const held = { kind: 'result' as const, runId: 'run_one', artifactVersionId: 'av_1' };
    const inline = { ...held, artifactVersionId: 'av_2' };
    const f = await mount({
      queued: [{ ...saved, text: 'Read @result:2', references: [held, inline] }],
    });
    await act(async () => moveToDraft(f.container).click());
    expect(readComposerDraft('session').references.map((item) => item.reference)).toEqual([
      held,
      inline,
    ]);
    await f.type('Read');
    await f.press();
    expect(lastEntry(f.repository)).toMatchObject({ intent: 'queue', references: [held] });
  });

  it('a file attached to a recalled request leaves the recall, so the next arrow keeps it', async () => {
    const f = await mount({
      active: ended,
      session: { ...baseSession, entries: [{ ...sent, attachments: [], images: [] }] },
    });
    await arrow(f, 'ArrowUp');
    expect(f.box().value).toBe(text);
    await act(async () => {
      appendComposerAttachment(
        beginAttachmentCapture({ hostId: 'host', projectId: 'project', sessionId: 'session' }),
        DRAFT_NOTE,
      );
    });
    expect(readComposerDraft('session').attachments).toEqual([DRAFT_NOTE]);
    await arrow(f, 'ArrowDown');
    expect(f.box().value).toBe(text);
    expect(readComposerDraft('session').attachments).toEqual([DRAFT_NOTE]);
  });

  it('recalled with the up arrow, its chips, images and text attachments come back', async () => {
    const f = await mount({
      active: ended,
      session: { ...baseSession, entries: [sent] },
    });
    await act(async () => {
      f.box().focus();
      f.box().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
      );
    });
    expect(f.box().value).toBe(text);
    comesBack();
  });
});

// features/composer-flow.md "합류 대상": a request carries 20 references and attachments in all.
describe('a request with too many references', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      id: `file:f${n}`,
      kind: 'file' as const,
      label: `f${n}.ts`,
      reference: { kind: 'file' as const, path: `f${n}.ts` },
    }));
  const draftOf = (count: number) =>
    writeComposerDraft('session', {
      text: many(count)
        .map((item) => `@${item.label}`)
        .join(' '),
      references: many(count),
      attachments: [NOTE],
    });
  const notice = messages.Composer.tooManyItems.replace('{max}', '20').replace('{over}', '1');

  it.each([
    ['a new request', null, {}],
    ['a next request', running, { exec_writer: 'succeeded' }],
  ] as const)('says so before %s is sent, and sends nothing', async (_, active, executions) => {
    draftOf(20);
    if (active) writeComposerDraft('session', { ...readComposerDraft('session'), queue: true });
    const f = await mount({ active, executions });
    expect(f.container.textContent).toContain(notice);
    await f.press();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(readComposerDraft('session').references).toHaveLength(20);
  });

  it('sends at the limit', async () => {
    draftOf(19);
    const f = await mount({ active: null });
    expect(f.container.textContent).not.toContain(messages.Composer.tooManyItems.split('{')[0]);
    await f.press();
    expect(f.startRun).toHaveBeenCalledTimes(1);
  });
});

// workbench.md: a `/` command that takes a value runs from the send key or Send, and its text is
// never sent as a request.
describe('a command that takes a value', () => {
  const luna = {
    profileId: 'openai:gpt-6-luna',
    source: 'connection',
    provider: 'openai',
    providerName: 'OpenAI',
    modelId: 'gpt-6-luna',
    modelName: 'GPT-6 Luna',
    available: true,
    reasoning: false,
    contextWindow: 500_000,
    maxOutputTokens: 4096,
    method: 'oauth',
    keyConfigured: true,
    subscriptionSupported: null,
  };
  const modelSettings = () => ({
    profiles: vi
      .fn()
      .mockResolvedValueOnce([luna])
      .mockResolvedValue([{ ...luna, contextWindow: 200_000 }]),
    config: vi.fn(async () => ({
      revision: 'r1',
      usingDefaults: false,
      modelProfiles: [],
      modelProviders: [],
      modelContextWindows: [],
    })),
    setModelContextWindow: vi.fn(async () => ({ modelContextWindows: [], revision: 'r2' })),
  });
  const session = { ...baseSession, choice: { modelProfile: 'openai:gpt-6-luna' } };
  const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  // The composer keeps an empty live region for alerts; what it says is what counts.
  const alerts = (container: HTMLElement) =>
    [...container.querySelectorAll('[role="alert"]')]
      .map((node) => node.textContent ?? '')
      .filter(Boolean);

  it('/autocompaction 200k sets the chosen model’s window, sends no request and says so outside the error line', async () => {
    const models = modelSettings();
    const f = await mount({ active: null, session, models });
    await f.type('/autocompaction 200k');
    await f.press();
    await settle();
    expect(models.setModelContextWindow).toHaveBeenCalledWith({
      revision: 'r1',
      provider: 'openai',
      model: 'gpt-6-luna',
      contextWindow: 200_000,
    });
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe('');
    const said = 'GPT-6 Luna: context window 200,000 from the next run';
    const status = [...f.container.querySelectorAll('[role="status"]')].find(
      (node) => node.textContent === said,
    );
    expect(status?.className).not.toMatch(/danger|destructive|warning/);
    expect(alerts(f.container)).toEqual([]);
  });

  it('Send stays open for the command while a request could not go now', async () => {
    const models = modelSettings();
    fixture.profiles = [];
    const f = await mount({ active: null, session, models });
    const sendButton = () =>
      f.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
    await f.type('Write the summary');
    expect(sendButton()?.disabled).toBe(true);
    await f.type('/autocompaction 200k');
    expect(sendButton()?.disabled).toBe(false);
    await act(async () => sendButton()?.click());
    await settle();
    expect(models.setModelContextWindow).toHaveBeenCalledWith(
      expect.objectContaining({ contextWindow: 200_000 }),
    );
    expect(f.startRun).not.toHaveBeenCalled();
  });

  it('a later error replaces the confirmation instead of standing under it', async () => {
    const models = modelSettings();
    const f = await mount({ active: null, session, models });
    await f.type('/autocompaction 200k');
    await f.press();
    await settle();
    expect(f.container.textContent).toContain('from the next run');
    // `/compact` with no run going says why; that line is the only one left.
    await f.type('/compact');
    await f.press();
    await settle();
    expect(alerts(f.container)).toEqual([messages.RunStatus.compactNoExecution]);
    expect(f.container.textContent).not.toContain('from the next run');
  });

  it('Send runs it too; a value it cannot read is refused as an error and nothing is sent', async () => {
    const models = modelSettings();
    const f = await mount({ active: null, session, models });
    await f.type('/autocompaction lots');
    await act(async () =>
      f.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click(),
    );
    await settle();
    expect(models.setModelContextWindow).not.toHaveBeenCalled();
    expect(f.startRun).not.toHaveBeenCalled();
    expect(alerts(f.container)).toEqual([
      'Write a size like 200000, 200k or 1m, or off to clear it.',
    ]);
  });
});

it('keeps the text and takes the focus to Connect a model when a send has no connected model', async () => {
  fixture.profiles = [
    {
      profileId: 'model-a',
      label: 'OpenAI · GPT-6 Luna',
      available: false,
      reasoningCapabilities: null,
    },
  ];
  const { container, type, press, startRun } = await mount({ active: null, executions: {} });
  await type('Fix the login bug');
  await press();
  expect(startRun).not.toHaveBeenCalled();
  expect(container.querySelector('textarea')?.value).toBe('Fix the login bug');
  expect(document.activeElement?.textContent).toBe(messages.Composer.models.connect);
});

it('retains the comparison draft and exposes both Runs while an entry still needs a retry', async () => {
  fixture.profiles = ['model-a', 'model-b'].map((profileId) => ({
    profileId,
    label: profileId,
    available: true,
    reasoningCapabilities: null,
    provider: 'openai',
  }));
  const compareLaunch = vi
    .fn()
    .mockResolvedValueOnce({
      groupId: 'multi_model:fixture',
      sides: [
        { sessionId: 'child_a', runId: 'run_a', modelProfile: 'model-a' },
        {
          sessionId: 'child_b',
          runId: null,
          modelProfile: 'model-b',
          error: { code: 'MODEL_UNAVAILABLE', message: 'Model is offline' },
        },
      ],
    })
    .mockResolvedValueOnce({
      groupId: 'multi_model:fixture',
      sides: [
        { sessionId: 'child_a', runId: 'run_a', modelProfile: 'model-a' },
        {
          sessionId: 'child_b',
          runId: 'run_b',
          modelProfile: 'model-b',
          entryError: { code: 'STORAGE_UNAVAILABLE', message: 'Entry write failed' },
        },
      ],
    })
    .mockResolvedValueOnce({
      groupId: 'multi_model:fixture',
      sides: [
        { sessionId: 'child_a', runId: 'run_a', modelProfile: 'model-a' },
        { sessionId: 'child_b', runId: 'run_b', modelProfile: 'model-b' },
      ],
    });
  const { container, type } = await mount({
    active: null,
    executions: {},
    workspaces: { compareLaunch, worktree: async () => null },
  });
  await type('Compare this outgoing prompt');
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent === label || item.ariaLabel === label,
    );
  await openCompare();
  await act(async () => button('Start 2 runs')?.click());
  expect(document.body.textContent).toContain('Model is offline');
  expect(
    document.querySelector('a[href="/compare?session=session&group=multi_model%3Afixture"]')
      ?.textContent,
  ).toBe('Open comparison');
  expect(container.querySelector('textarea')?.value).toBe('Compare this outgoing prompt');
  expect(button('Start 2 runs')).toBeUndefined();
  await act(async () => button('Retry 1 unstarted run')?.click());
  expect(compareLaunch.mock.calls[1]).toEqual(compareLaunch.mock.calls[0]);
  expect(
    [...document.querySelectorAll('a')].find((link) => link.textContent === 'Open comparison'),
  ).toBeDefined();
  expect(document.body.textContent).toContain('The session entry could not be saved.');
  await act(async () => button('Retry saving entries')?.click());
  expect(compareLaunch.mock.calls[2]).toEqual(compareLaunch.mock.calls[0]);
  expect(button('Retry saving entries')).toBeUndefined();
});

it('starts a comparison on three model rows, one model twice, and sends the draft’s attachment along', async () => {
  fixture.profiles = ['model-a', 'model-b'].map((profileId) => ({
    profileId,
    label: profileId,
    available: true,
    reasoningCapabilities: null,
    provider: 'openai',
  }));
  const attachment: TextAttachment = createTextAttachment('notes.md', 'text/markdown', 'notes');
  writeComposerDraft('session', {
    text: 'Compare with these notes',
    references: [],
    attachments: [attachment],
  });
  const compareLaunch = vi.fn().mockResolvedValue({
    groupId: 'multi_model:fixture',
    sides: [
      { sessionId: 'child_a', runId: 'run_a', modelProfile: 'model-a' },
      { sessionId: 'child_b', runId: 'run_b', modelProfile: 'model-b' },
      { sessionId: 'child_c', runId: 'run_c', modelProfile: 'model-a' },
    ],
  });
  await mount({
    active: null,
    executions: {},
    workspaces: { compareLaunch, worktree: async () => null },
  });
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent === label || item.ariaLabel === label,
    );
  await openCompare();
  expect(document.querySelector('[role="dialog"] [data-slot="banner"]')).toBeNull();
  expect(document.querySelectorAll('[data-compare-model]')).toHaveLength(2);
  await act(async () => button('Add a model')?.click());
  expect(document.querySelectorAll('[data-compare-model]')).toHaveLength(3);
  await act(async () => button('Start 3 runs')?.click());
  expect(compareLaunch).toHaveBeenCalledWith(
    'session',
    expect.objectContaining({
      prompt: 'Compare with these notes',
      choices: ['model-a', 'model-b', 'model-a'].map((modelProfile) => ({ modelProfile })),
      references: [attachment],
    }),
  );
  expect(
    [...document.querySelectorAll('a')].find((link) => link.textContent === 'Open comparison'),
  ).toBeDefined();
});

it('retries the same mixed comparison after reload even if the ACP catalog is no longer listed', async () => {
  fixture.profiles = ['model-a', 'model-b'].map((profileId) => ({
    profileId,
    label: profileId,
    available: true,
    reasoningCapabilities: null,
  }));
  const externalAgent = {
    agentId: 'agent_codex',
    config: { model: { configId: 'model-choice', value: 'codex-model' } },
  };
  const compareLaunch = vi.fn().mockRejectedValueOnce(new Error('The connection was lost.'));
  compareLaunch.mockResolvedValueOnce({
    groupId: 'multi_model:fixture',
    sides: [
      { sessionId: 'child_a', runId: 'run_a', modelProfile: 'model-a' },
      { sessionId: 'child_b', runId: 'run_b', modelProfile: 'model-b' },
      { sessionId: 'child_c', runId: 'run_c', modelProfile: 'model-a' },
    ],
  });
  const layout = {
    active: null,
    executions: {},
    workspaces: { compareLaunch, worktree: async () => null },
  };
  const { type } = await mount({
    ...layout,
    automation: {
      externalAgents: async () => ({
        presets: [],
        agents: [
          {
            agentId: externalAgent.agentId,
            name: 'Codex ACP fixture',
            detectedProtocolVersion: 1,
            observed: {
              binary: 'found',
              runnable: 'ready',
              auth: 'accepted',
              catalog: {
                state: 'reported',
                modelConfigId: 'model-choice',
                models: [{ modelId: 'codex-model', name: 'Codex Fixture Model' }],
              },
            },
          },
        ],
      }),
    },
  });
  const prompt = 'Compare a request with Codex ACP';
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent === label || item.ariaLabel === label,
    );
  await type(prompt);
  await openCompare();
  await act(async () => button('Add a model')?.click());
  const thirdModel = document.querySelector<HTMLButtonElement>('button[aria-label^="Model 3:"]');
  expect(thirdModel).toBeDefined();
  await act(async () => thirdModel?.click());
  expect(thirdModel?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => (await pickerOption('Codex Fixture Model')).click());
  expect(thirdModel?.getAttribute('aria-description')).toMatch(
    /no Corral sandbox.*outside the worktree/is,
  );
  await act(async () => button('Start 3 runs')?.click());
  expect(compareLaunch.mock.calls[0]).toEqual([
    'session',
    {
      commandId: expect.any(String),
      prompt,
      mode: 'live',
      choices: [
        { modelProfile: 'model-a' },
        { modelProfile: 'model-b' },
        { modelProfile: 'model-a', externalAgent },
      ],
    },
  ]);
  expect(document.body.textContent).toContain('The connection was lost.');

  await disposals.pop()?.();
  const reopened = await mount(layout);
  expect(reopened.box().value).toBe(prompt);
  await openCompare();
  await act(async () => button('Start 3 runs')?.click());
  expect(compareLaunch.mock.calls[1]).toEqual(compareLaunch.mock.calls[0]);
  expect(
    [...document.querySelectorAll('a')].some((link) => link.textContent === 'Open comparison'),
  ).toBe(true);
});

describe('where the run works', () => {
  const repo: FolderState = { access: 'direct', git: true, setup: null };
  const placeChip = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>(
      `[aria-label="${messages.Composer.workPlace.label}"]`,
    );
  const copy = (setup: Record<string, unknown> | null = null) => ({
    sessionId: 'session',
    bindingId: 'binding',
    copyGeneration: 4,
    baseCommit: 'a'.repeat(40),
    createdAt: '2026-11-13T00:00:00Z',
    removedAt: null,
    reviewed: false,
    missing: false,
    setup,
  });
  const setupOf = (state: string, extra: Record<string, unknown> = {}) => ({
    operationId: 'setup_first',
    state,
    reason: null,
    exitCode: null,
    startedAt: '2026-11-13T00:00:00Z',
    endedAt: state === 'running' ? null : '2026-11-13T00:01:00Z',
    ...extra,
  });
  const failedSetup = setupOf('failed', { reason: 'command_failed', exitCode: 2 });
  const banner = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('[role="alert"]')].find((node) =>
      node.querySelector('button'),
    );
  const action = (container: HTMLElement, label: string) =>
    [...(banner(container)?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (node) => node.textContent === label,
    );
  const openChoice = async (container: HTMLElement) => {
    await act(async () => placeChip(container)?.click());
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  };
  const DRAFT = {
    text: 'Fix the login bug',
    references: [],
    attachments: [createTextAttachment('notes.md', 'text/markdown', 'notes')],
  };

  it('a trusted Git repository works in a worktree by default: it is made before the run starts', async () => {
    const order: string[] = [];
    const workspaces = {
      worktree: vi.fn(async () => null),
      createWorktree: vi.fn(async () => {
        order.push('worktree');
        return copy();
      }),
    };
    const f = await mount({ active: null, executions: {}, folder: repo, workspaces });
    f.startRun.mockImplementation(async () => {
      order.push('run');
      return { runId: 'run_new', receipt: { commandId: 'x', accepted: true } };
    });
    expect(placeChip(f.container)?.textContent).toContain(messages.Composer.workPlace.worktree);
    expect(f.container.querySelector('[data-testid="folder-access"]')).toBeNull();
    await f.type('Fix the login bug');
    await f.press();
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce());
    expect(workspaces.createWorktree).toHaveBeenCalledExactlyOnceWith('session');
    expect(order).toEqual(['worktree', 'run']);
  });

  it('creates the composer Worktree from the chosen tracking branch on send', async () => {
    const ref = 'refs/remotes/origin/release';
    const workspaces = {
      worktree: vi.fn(async () => null),
      gitRefs: vi.fn(async () => ({
        refs: [{ ref, commit: 'a'.repeat(40) }],
        nextOffset: null,
        truncated: false,
      })),
      createWorktree: vi.fn(async () => copy()),
    };
    const f = await mount({ active: null, executions: {}, folder: repo, workspaces });
    const picker = f.container.querySelector<HTMLButtonElement>('[aria-label="Base branch"]');
    expect(picker?.textContent).toContain('Source HEAD');
    await act(async () => picker?.click());
    const choice = () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (row) => row.textContent === 'origin/release',
      );
    await vi.waitFor(() => expect(choice()).toBeDefined());
    await act(async () => choice()?.click());
    await f.type('Use the release branch');
    await f.press();
    await vi.waitFor(() =>
      expect(workspaces.createWorktree).toHaveBeenCalledWith('session', { baseRef: ref }),
    );
  });

  it('a folder that is not a Git repository works in the source folder, which says what commands can do there, its worktree choice off with why', async () => {
    const workspaces = { worktree: vi.fn(async () => null), createWorktree: vi.fn() };
    const f = await mount({
      active: null,
      executions: {},
      folder: { access: 'direct', git: false, setup: null },
      workspaces,
    });
    expect(placeChip(f.container)?.textContent).toContain(messages.Composer.workPlace.direct);
    const options = await openChoice(f.container);
    const worktree = options.find((node) =>
      node.textContent?.startsWith(messages.Composer.workPlace.worktree),
    );
    expect(worktree?.textContent).toContain(messages.Composer.workPlace.needsRepo);
    expect(worktree?.getAttribute('aria-disabled')).toBe('true');
    const source = options.find((node) =>
      node.textContent?.startsWith(messages.Composer.workPlace.direct),
    );
    expect(source?.textContent).toContain(messages.Composer.workPlace.directHint);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await f.type('Read the README');
    await f.press();
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce());
    expect(workspaces.createWorktree).not.toHaveBeenCalled();
  });

  it('a worktree that cannot be made sends nothing and keeps the draft; only Send to the source folder goes there', async () => {
    writeComposerDraft('session', DRAFT);
    const workspaces = {
      worktree: vi.fn(async () => null),
      createWorktree: vi.fn(async () => {
        throw new Error('the repository does not contain the requested commit');
      }),
    };
    const f = await mount({ active: null, executions: {}, folder: repo, workspaces });
    await f.press();
    await vi.waitFor(() => expect(banner(f.container)).toBeDefined());
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.repository.addSessionEntry).not.toHaveBeenCalled();
    expect(f.box().value).toBe(DRAFT.text);
    expect(readComposerDraft('session')).toMatchObject({
      text: DRAFT.text,
      attachments: DRAFT.attachments,
    });
    expect(banner(f.container)?.textContent).toContain(
      'the repository does not contain the requested commit',
    );
    expect(action(f.container, messages.Composer.workPlace.openOutput)).toBeUndefined();
    expect(action(f.container, messages.Composer.workPlace.tryAgain)).toBeDefined();
    expect(placeChip(f.container)?.textContent).toContain(messages.Composer.workPlace.worktree);

    await act(async () => action(f.container, messages.Composer.workPlace.sendDirect)?.click());
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce());
    expect(f.startRun.mock.calls[0]?.[0]).toMatchObject({
      brief: DRAFT.text,
      references: DRAFT.attachments,
    });
    expect(workspaces.createWorktree).toHaveBeenCalledOnce();
    expect(banner(f.container)).toBeUndefined();
    expect(placeChip(f.container)?.textContent).toContain(messages.Composer.workPlace.direct);
  });

  it('says the setup on the activity line, and a failed setup keeps the request with its output and a retry', async () => {
    writeComposerDraft('session', DRAFT);
    let made = false;
    const reads: unknown[] = [copy(failedSetup)];
    const workspaces = {
      worktree: vi.fn(async () =>
        !made ? null : reads.length ? reads.shift() : copy(failedSetup),
      ),
      createWorktree: vi.fn(async () => {
        made = true;
        return copy(setupOf('running'));
      }),
      setup: vi.fn(async () => ({
        ...failedSetup,
        target: { sessionId: 'session', copyGeneration: 4 },
        output: { text: 'ERR_PNPM_FETCH_404', truncated: false },
      })),
      startSetup: vi.fn(async () => setupOf('running', { operationId: 'setup_again' })),
    };
    const f = await mount({ active: null, executions: {}, folder: repo, workspaces });
    await f.press();
    await vi.waitFor(() =>
      expect(f.container.querySelector('[data-testid="activity-bar"]')?.textContent).toContain(
        messages.Files.setupRunning,
      ),
    );
    await vi.waitFor(() => expect(banner(f.container)).toBeDefined(), { timeout: 4000 });
    expect(f.startRun).not.toHaveBeenCalled();
    expect(f.box().value).toBe(DRAFT.text);
    expect(banner(f.container)?.textContent).toContain('exit 2');

    await act(async () => action(f.container, messages.Composer.workPlace.openOutput)?.click());
    await vi.waitFor(() => expect(f.container.textContent).toContain('ERR_PNPM_FETCH_404'));

    reads.push(copy(failedSetup), copy(setupOf('succeeded', { operationId: 'setup_again' })));
    await act(async () => action(f.container, messages.Composer.workPlace.tryAgain)?.click());
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce(), { timeout: 4000 });
    expect(workspaces.startSetup).toHaveBeenCalledExactlyOnceWith(
      'session',
      expect.objectContaining({ target: { sessionId: 'session', copyGeneration: 4 } }),
    );
    expect(workspaces.createWorktree).toHaveBeenCalledOnce();
  });

  it('after a failed setup, Send to the source folder takes away the worktree it made, then sends', async () => {
    const order: string[] = [];
    let made = false;
    const workspaces = {
      worktree: vi.fn(async () => (made ? copy(failedSetup) : null)),
      createWorktree: vi.fn(async () => {
        made = true;
        return copy(failedSetup);
      }),
      removeWorktree: vi.fn(async (_sessionId: string, _generation?: number) => {
        order.push('remove');
        return null;
      }),
    };
    const f = await mount({ active: null, executions: {}, folder: repo, workspaces });
    f.startRun.mockImplementation(async () => {
      order.push('run');
      return { runId: 'run_new', receipt: { commandId: 'x', accepted: true } };
    });
    await f.type('Fix the login bug');
    await f.press();
    await vi.waitFor(() => expect(banner(f.container)).toBeDefined());
    expect(f.startRun).not.toHaveBeenCalled();
    await act(async () => action(f.container, messages.Composer.workPlace.sendDirect)?.click());
    await vi.waitFor(() => expect(f.startRun).toHaveBeenCalledOnce());
    expect(workspaces.removeWorktree).toHaveBeenCalledExactlyOnceWith('session', 4);
    expect(order).toEqual(['remove', 'run']);
  });

  it('while a run works in the source folder the choice is off and names the source folder; a next request makes no worktree', async () => {
    const workspaces = { worktree: vi.fn(async () => null), createWorktree: vi.fn() };
    const f = await mount({ folder: repo, workspaces });
    const chip = placeChip(f.container);
    expect(chip?.textContent).toContain(messages.Composer.workPlace.direct);
    expect(chip?.disabled || chip?.getAttribute('aria-disabled') === 'true').toBe(true);
    await f.type('Then write the summary');
    expect(f.container.textContent).toContain(
      messages.Composer.heldForNew.replace('{items}', messages.Composer.held.worktree),
    );
    await f.press({ altKey: true });
    await vi.waitFor(() =>
      expect(f.repository.addSessionEntry).toHaveBeenCalledWith(
        'session',
        expect.objectContaining({ intent: 'queue', state: 'queued' }),
        expect.any(AbortSignal),
      ),
    );
    expect(workspaces.createWorktree).not.toHaveBeenCalled();
  });

  it('a conversation with a worktree keeps its pen folder mark and no choice', async () => {
    const f = await mount({ active: null, executions: {}, folder: { ...repo, access: 'copy' } });
    expect(placeChip(f.container)).toBeNull();
    expect(
      f.container.querySelector('[data-testid="folder-access"]')?.getAttribute('data-access'),
    ).toBe('copy');
  });

  it.each([
    [
      84_000,
      `${messages.Composer.workPlace.setup} · ${messages.Composer.workPlace.lastTime.replace('{duration}', '1:24')}`,
    ],
    [null, messages.Composer.workPlace.setup],
  ])(
    'says the setup command runs first, with its last time only when one is recorded (%s)',
    async (lastMs, said) => {
      const f = await mount({
        active: null,
        executions: {},
        folder: { ...repo, setup: { lastMs } },
      });
      const worktree = (await openChoice(f.container)).find((node) =>
        node.textContent?.startsWith(messages.Composer.workPlace.worktree),
      );
      expect(worktree?.textContent).toContain(messages.Composer.workPlace.worktreeHint);
      expect(worktree?.textContent).toContain(said);
      if (lastMs === null) expect(worktree?.textContent).not.toContain('1:24');
    },
  );
});

it('seeds the request branch composer once with the child inputs and preserves an intentional clear on reopening', async () => {
  const branchDraft: ConversationBranchDraft = {
    sessionId: 'session',
    projectId: 'project',
    title: 'Child',
    sourceSessionId: 'parent',
    anchor: { kind: 'request', runId: 'source' },
    inclusive: false,
    turns: [],
    composer: {
      text: 'Look at @src/main.ts',
      references: [NOTE, { kind: 'file', path: 'src/main.ts' }],
      unavailableReferences: [{ kind: 'run', runId: 'gone' }],
    },
    files: { kind: 'current', source: 'none', head: null, tree: null },
  };
  const f = await mount({ active: null, branchDraft });
  expect(f.box().value).toBe('Look at @src/main.ts');
  expect(f.container.textContent).toContain(NOTE.name);
  expect(f.container.textContent).toContain('Some inputs are unavailable.');
  expect(readComposerDraft('session').references.map((x) => x.reference)).toContainEqual({
    kind: 'file',
    path: 'src/main.ts',
  });
  await f.type('');
  await disposals.pop()?.();
  const opened = await mount({ active: null, branchDraft });
  expect(opened.box().value).toBe('');
  expect(opened.startRun).not.toHaveBeenCalled();
});

function currentQueueTarget() {
  const current = projection();
  current.tasks.task_exec_writer = {
    taskId: 'task_exec_writer',
    purpose: 'main',
    name: 'Writer',
    contract: 'text',
    status: 'in_progress',
    activeExecutionId: 'exec_writer',
    attemptCount: 1,
    submittedArtifactVersionIds: [],
  };
  return current;
}

it('sends only an offered queued request to the displayed attempt, reads its lost receipt and starts no Run', async () => {
  const entries = [
    saved,
    { ...saved, entryId: 'images', text: 'Wait for a new Run', images: [IMAGE] },
  ];
  const session = {
    ...baseSession,
    queueSteeringOffers: {
      [saved.entryId]: { entryRevision: 'rev1', reason: null },
      images: { entryRevision: 'rev2', reason: 'images_not_supported' as const },
    },
  };
  const f = await mount({
    session,
    queued: entries,
    runState: { projection: currentQueueTarget() },
  });
  await act(async () =>
    f.container.querySelector<HTMLButtonElement>('[data-slot="queue-summary"]')?.click(),
  );
  const send = [...f.container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (el) => el.textContent === messages.Sessions.queueSendNow,
  );
  expect(send).toHaveLength(1);
  expect(send[0]?.getAttribute('aria-description')).toBe(messages.Composer.activeMessage);
  f.sendCommand.mockRejectedValueOnce(new TypeError('lost response'));
  f.getReceipt.mockImplementation(async (_run, commandId) => ({
    commandId,
    runId: 'run_live',
    status: 'accepted',
    relatedEventIds: [],
  }));
  await act(async () => send[0]?.click());
  expect(f.sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      runId: 'run_live',
      type: 'steer_queued_entry',
      payload: {
        entryId: saved.entryId,
        expectedEntryRevision: 'rev1',
        targetExecutionId: 'exec_writer',
        attemptNo: 1,
      },
    }),
  );
  const id = f.sendCommand.mock.calls[0]?.[0].commandId;
  expect(f.getReceipt).toHaveBeenCalledWith('run_live', id);
  expect(f.sendCommand).toHaveBeenCalledTimes(1);
  expect(f.startRun).not.toHaveBeenCalled();
  expect(f.repository.updateSessionEntry).not.toHaveBeenCalled();
});

it('refreshes a stale offer without sending to a different attempt and leaves the saved request editable', async () => {
  const f = await mount({
    session: {
      ...baseSession,
      queueSteeringOffers: { [saved.entryId]: { entryRevision: 'rev', reason: null } },
    },
    queued: [saved],
    runState: { projection: currentQueueTarget() },
  });
  const send = () => buttonSaying(f.container, messages.Sessions.queueSendNow);
  f.sendCommand.mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'private diagnostic'));
  await act(async () => send()?.click());
  expect(f.container.textContent).toContain('The queue or run changed. Try again.');
  expect(f.container.textContent).not.toContain('private diagnostic');
  expect(fixture.invalidate).toHaveBeenCalled();
  const next = currentQueueTarget();
  next.tasks.task_exec_writer!.activeExecutionId = 'other';
  await act(async () => f.store.setState({ projection: next }));
  expect(send()).toBeUndefined();
  expect(f.container.querySelector('[aria-label^="Move queued request to draft"]')).not.toBeNull();
  expect(f.getReceipt).not.toHaveBeenCalled();
  expect(f.sendCommand).toHaveBeenCalledOnce();
  expect(f.startRun).not.toHaveBeenCalled();
});

it('a lost response with no receipt only retries the identical command when the person clicks again', async () => {
  const f = await mount({
    session: {
      ...baseSession,
      queueSteeringOffers: { [saved.entryId]: { entryRevision: 'rev', reason: null } },
    },
    queued: [saved],
    runState: { projection: currentQueueTarget() },
  });
  f.sendCommand.mockRejectedValue(new TypeError('network detail'));
  const send = () => buttonSaying(f.container, messages.Sessions.queueSendNow);
  await act(async () => send()?.click());
  expect(f.container.textContent).toContain('Couldn’t send this request now.');
  expect(f.getReceipt).toHaveBeenCalledOnce();
  expect(f.sendCommand).toHaveBeenCalledOnce();
  await act(async () => send()?.click());
  expect(f.sendCommand.mock.calls[1]).toEqual(f.sendCommand.mock.calls[0]);
});

it('leaves images, references and run-only requests in the queue without a send-now control or reason', async () => {
  const reasons = [
    'images_not_supported',
    'references_not_supported',
    'run_only_request',
    'run_only_request',
  ] as const;
  const queued = ['Image', 'Reference', 'Goal', 'Skill'].map((text, i) => ({
    ...saved,
    entryId: `q${i}`,
    text,
  }));
  const offers = Object.fromEntries(
    queued.map((entry, i) => [
      entry.entryId,
      { entryRevision: entry.entryId, reason: reasons[i]! },
    ]),
  );
  const f = await mount({
    session: { ...baseSession, queueSteeringOffers: offers },
    queued,
    runState: { projection: currentQueueTarget() },
  });
  await act(async () =>
    f.container.querySelector<HTMLButtonElement>('[data-slot="queue-summary"]')?.click(),
  );
  expect(
    [...f.container.querySelectorAll('button')].some(
      (b) => b.textContent === messages.Sessions.queueSendNow,
    ),
  ).toBe(false);
  for (const entry of queued) {
    expect(
      f.container.querySelector(`[aria-label="Move queued request to draft: ${entry.text}"]`),
    ).not.toBeNull();
    expect(
      f.container.querySelector(`[aria-label="Remove queued request: ${entry.text}"]`),
    ).not.toBeNull();
  }
  for (const reason of reasons) expect(f.container.textContent).not.toContain(reason);
});

it('keeps a cleared text-only branch empty and keeps separately attached child references with the first request', async () => {
  const branchDraft: ConversationBranchDraft = {
    sessionId: 'session',
    projectId: 'project',
    sourceSessionId: 'removed',
    title: 'Child',
    anchor: { kind: 'request', runId: 'source' },
    inclusive: false,
    turns: [],
    files: { kind: 'current', source: 'none', head: null, tree: null },
    composer: { text: 'Continue here', references: [] },
  };
  const f = await mount({ active: null, branchDraft });
  expect(f.box().value).toBe('Continue here');
  await f.type('');
  await disposals.pop()?.();
  expect((await mount({ active: null, branchDraft })).box().value).toBe('');
  await disposals.pop()?.();
  const child = { ...baseSession, sessionId: 'child_with_refs' };
  const ref = {
    kind: 'result' as const,
    runId: 'removed_source',
    artifactVersionId: 'kept_version',
  };
  const input = await mount({
    active: null,
    session: child,
    branchDraft: {
      ...branchDraft,
      sessionId: child.sessionId,
      composer: { text: 'Use the previous result', references: [ref] },
    },
  });
  expect(input.box().value).toBe('Use the previous result');
  await input.press();
  expect(input.startRun).toHaveBeenCalledWith(
    expect.objectContaining({ brief: 'Use the previous result', references: [ref] }),
    expect.anything(),
  );
});
