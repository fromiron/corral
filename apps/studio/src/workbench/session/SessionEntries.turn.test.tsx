// @vitest-environment jsdom
import { ApiError, ConversationBranchesApi } from '@corral/client';
import type { BranchMessageAnchor, ConversationBranchDraft } from '@corral/contracts';
import {
  createTextAttachment,
  emptyProjection,
  type RunSummary,
  type SessionEntry,
  type StoredConversationTurn,
} from '@corral/core';
import type { RunSessionStore } from '@corral/react';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStore } from 'zustand';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { sessionStore } from '../../../../../packages/react/src/stories/fixtures.tsx';
import { BranchConversation, useBranchDraft } from '../branchData.ts';
import { EntryCard, RunCard } from './SessionEntries.tsx';

// One turn of the conversation: a plain bubble with a quiet icon row, then the run's one
// process line, whose run part opens the run record.

const fixture = vi.hoisted(() => ({
  store: null as unknown,
  turn: null as StoredConversationTurn | null,
  editRequest: vi.fn(),
  navigate: vi.fn(async () => {}),
  locale: 'en',
  sourceTitle: 'Order list',
  transport: {
    getSnapshot: async () => ({
      projection: { executions: {}, executionOrder: [], directives: {} },
    }),
    getRunSnapshot: async () => null,
  },
  resultCountsFiles: false,
}));
vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    workspaces: null,
    mode: 'server',
    transport: fixture.transport,
  }),
}));
vi.mock('../useCorralChat.ts', () => ({
  useCorralRun: () => ({
    store: fixture.store,
    state: useStore(fixture.store as RunSessionStore),
    conversationTurn: fixture.turn,
    bodyMetadataCurrent: true,
  }),
}));
vi.mock('../../pages/Workbench.tsx', () => ({
  useRemembered: (_key: string, initial: boolean) => useState(initial),
}));
vi.mock('../../pages/GettingStarted.tsx', () => ({ markRunReviewed() {} }));
vi.mock('../RunResult.tsx', () => ({
  useRunResult: () => null,
  countsChangedFiles: () => fixture.resultCountsFiles,
  RunResult: ({
    sessionId,
    runId,
    held,
    runNumber,
    onOpenBrief,
  }: {
    sessionId: string;
    runId: string;
    held: boolean;
    runNumber: (runId: string) => number | undefined;
    onOpenBrief: () => void;
  }) => (
    <button
      type="button"
      data-testid="run-result"
      data-session={sessionId}
      data-run={runId}
      data-held={String(held)}
      data-number={runNumber(runId)}
      onClick={onOpenBrief}
    >
      Open Brief
    </button>
  ),
}));
vi.mock('../ImageAttachments.tsx', () => ({ ImageAttachmentList: () => null }));
vi.mock('../TextAttachments.tsx', async (original) => ({
  ...(await original<typeof import('../TextAttachments.tsx')>()),
  TextAttachmentList: ({ attachments }: { attachments: { name: string }[] }) => (
    <ul data-testid="text-attachments">
      {attachments.map((item) => (
        <li key={item.name}>{item.name}</li>
      ))}
    </ul>
  ),
}));
vi.mock('../RefusalHelp.tsx', async (original) => ({
  ...(await original<typeof import('../RefusalHelp.tsx')>()),
  editRequest: fixture.editRequest,
}));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/settings' }) }),
}));
vi.mock('../MessageBranch.tsx', async (original) => {
  const { MessageBranch } = await original<typeof import('../MessageBranch.tsx')>();
  return {
    MessageBranch: (props: Parameters<typeof MessageBranch>[0]) =>
      'request' in props ? (
        <button type="button" aria-label="Run this request again" data-request={props.request} />
      ) : (
        <MessageBranch {...props} />
      ),
  };
});
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fixture.navigate,
  useRouter: () => ({ invalidate: async () => {} }),
  Link: ({ children, ...props }: { children?: ReactNode; 'aria-label'?: string }) => (
    <a href="#link" aria-label={props['aria-label']}>
      {children}
    </a>
  ),
}));

const requestAnchor = { kind: 'request', runId: 'run_turn' } as const;
const answerAnchor = { kind: 'answer', runId: 'run_turn', artifactVersionId: 'answer' } as const;
const branch = (anchor: BranchMessageAnchor): ConversationBranchDraft => ({
  sessionId: 'child',
  projectId: 'project',
  title: 'Child',
  sourceSessionId: 'session_turn',
  anchor,
  inclusive: anchor.kind === 'answer',
  turns: [],
  composer:
    anchor.kind === 'request' ? { text: 'Please tidy the conversation', references: [] } : null,
  files: { kind: 'current', source: 'none', tree: null, head: null },
});
const cleanup: (() => void)[] = [];
Element.prototype.getAnimations ??= () => [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  fixture.locale = 'en';
  fixture.sourceTitle = 'Order list';
  fixture.turn = null;
  fixture.editRequest.mockClear();
  fixture.navigate.mockClear();
  vi.spyOn(ConversationBranchesApi.prototype, 'points').mockResolvedValue({
    request: { anchor: requestAnchor, checkpoint: null },
    answer: { anchor: answerAnchor, checkpoint: null },
  });
  vi.spyOn(ConversationBranchesApi.prototype, 'open').mockImplementation(async (_source, body) =>
    branch(body.anchor),
  );
  fixture.resultCountsFiles = false;
  const projection = emptyProjection('run_turn');
  projection.status = 'succeeded';
  projection.artifacts.answer = {
    artifactVersionId: 'answer',
    artifactId: 'answer',
    version: 1,
    parentVersionId: null,
    name: 'Answer',
    contract: 'text',
    contentHash: 'a'.repeat(64),
    byteLength: 10,
    authorExecutionId: 'exec',
    modelCallId: null,
    contextSnapshotId: null,
    submitted: true,
    configRevision: 0,
    criteriaVersionId: null,
    inputArtifactVersionIds: [],
  };
  projection.output = { artifactVersionIds: ['answer'] };
  fixture.store = sessionStore({
    runId: 'run_turn',
    projection,
    artifactTexts: { answer: 'The answer body' },
  });
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const entry = (patch: Partial<SessionEntry> = {}): SessionEntry => ({
  entryId: 'entry_1',
  intent: 'next',
  text: 'Please tidy the conversation',
  state: 'started',
  createdAt: '2026-11-09T09:30:00Z',
  runId: 'run_turn',
  executionId: null,
  detail: null,
  ...patch,
});
const runs: RunSummary[] = [
  {
    runId: 'run_first',
    status: 'succeeded',
    requestId: 'run_first',
    round: 1,
    projectId: 'project',
    sessionId: 'session_turn',
    startedAt: '2026-11-09T09:00:00Z',
  },
  {
    runId: 'run_turn',
    status: 'succeeded',
    requestId: 'run_turn',
    round: 1,
    projectId: 'project',
    sessionId: 'session_turn',
    startedAt: '2026-11-09T09:30:00Z',
  },
];

async function show(value: SessionEntry, props: Partial<Parameters<typeof EntryCard>[0]> = {}) {
  const onPanel = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  function Destination() {
    const draft = useBranchDraft('child').value;
    return <textarea aria-label="Request" value={draft?.composer?.text ?? ''} readOnly />;
  }
  const showChild = () => root.render(<Destination />);
  const api = new ConversationBranchesApi({ baseUrl: '' });
  const render = () =>
    act(async () =>
      root.render(
        <IntlProvider
          locale={fixture.locale}
          messages={fixture.locale === 'ko' ? ko : messages}
          timeZone="UTC"
          now={new Date('2026-11-09T12:00:00Z')}
        >
          <BranchConversation.Provider value={{ api, title: fixture.sourceTitle }}>
            <EntryCard
              sessionId="session_turn"
              entry={value}
              runs={runs}
              artifactMetadataVersion="run_turn"
              onPanel={onPanel}
              {...props}
            />
          </BranchConversation.Provider>
        </IntlProvider>,
      ),
    );
  await render();
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.getAttribute('aria-label') === name || node.textContent === name,
    );
  return { container, onPanel, button, render, showChild };
}

it('a sent message is a plain bubble; copy, edit and branch are named icon buttons under it', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const value = entry();
  const f = await show(value);
  const text = [...f.container.querySelectorAll('p')].find(
    (node) => node.textContent === value.text,
  );
  expect(text).toBeDefined();
  for (const name of [messages.MessageBody.copyMessage, 'Edit in a branch']) {
    const action = f.button(name);
    expect(action, name).toBeDefined();
    // An icon, never a text button, and outside the bubble that holds the text.
    expect(action?.textContent).toBe('');
    expect(action?.querySelector('svg')).not.toBeNull();
    expect(action?.tabIndex).toBe(0);
    expect(text?.parentElement?.closest('div')?.contains(action ?? null)).toBe(false);
    expect(
      text && action ? text.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
    ).toBeTruthy();
  }
  expect(f.button('Run this request again')?.dataset.request).toBe(value.text);
  await act(async () => f.button(messages.MessageBody.copyMessage)?.click());
  expect(writeText).toHaveBeenCalledWith(value.text);
  await act(async () => f.button('Edit in a branch')?.click());
  expect(ConversationBranchesApi.prototype.open).toHaveBeenCalledWith(
    'session_turn',
    expect.objectContaining({ anchor: requestAnchor, title: 'Order list · branch' }),
  );
  expect(fixture.navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { sessionId: 'child' } }),
  );
  expect(fixture.editRequest).not.toHaveBeenCalled();
});

it('branches only at the submitted answer and offers the recorded checkpoint on that row', async () => {
  const checkpoint = { checkpointId: 'cp', manifestHash: 'b'.repeat(64), tree: 'a'.repeat(40) };
  vi.mocked(ConversationBranchesApi.prototype.points).mockResolvedValue({
    request: { anchor: requestAnchor, checkpoint: null },
    answer: { anchor: answerAnchor, checkpoint },
  });
  const f = await show(entry());
  const open = f.button('Branch here');
  expect(open).toBeDefined();
  await act(async () => open?.click());
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(choices.map((item) => item.getAttribute('aria-label'))).toEqual([
    messages.MessageBranch.now.label,
    messages.MessageBranch.then.label,
  ]);
  await act(async () => choices[1]?.click());
  expect(ConversationBranchesApi.prototype.open).toHaveBeenCalledWith(
    'session_turn',
    expect.objectContaining({
      anchor: answerAnchor,
      files: { kind: 'checkpoint', checkpointId: 'cp', manifestHash: checkpoint.manifestHash },
    }),
  );
  vi.mocked(ConversationBranchesApi.prototype.points).mockResolvedValue({
    request: { anchor: requestAnchor, checkpoint: null },
    answer: { anchor: { ...answerAnchor, artifactVersionId: 'different' }, checkpoint: null },
  });
  const other = await show(entry());
  expect(other.button('Branch here')).toBeUndefined();
});

it('opens the checkpoint choices from the keyboard and returns to the answer on Escape without opening a child', async () => {
  vi.mocked(ConversationBranchesApi.prototype.points).mockResolvedValue({
    request: null,
    answer: {
      anchor: answerAnchor,
      checkpoint: { checkpointId: 'cp', manifestHash: 'b'.repeat(64), tree: 'a'.repeat(40) },
    },
  });
  const f = await show(entry());
  const trigger = f.button('Branch here')!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
  });
  const menu = document.querySelector('[role="menu"]');
  expect(menu).not.toBeNull();
  await act(async () =>
    menu?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ),
  );
  await vi.waitFor(
    () => {
      expect(trigger.getAttribute('aria-expanded')).not.toBe('true');
      expect(document.activeElement).toBe(trigger);
    },
    { timeout: 10_000 },
  );
  expect(ConversationBranchesApi.prototype.open).not.toHaveBeenCalled();
});

it('keeps the original command on lost branch response and leaves the source in place', async () => {
  const opening = vi
    .mocked(ConversationBranchesApi.prototype.open)
    .mockRejectedValueOnce(new TypeError('lost response'));
  const f = await show(entry());
  const action = f.button('Edit in a branch');
  expect(action).toBeDefined();
  await act(async () => action?.click());
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe(
    'Couldn’t open the branch.',
  );
  expect(fixture.navigate).not.toHaveBeenCalled();
  await act(async () => f.button('Edit in a branch')?.click());
  expect(opening.mock.calls[1]).toEqual(opening.mock.calls[0]);
  expect(fixture.navigate).toHaveBeenCalledOnce();
});

it('shows a changed checkpoint as a refusal while preserving the original conversation', async () => {
  vi.mocked(ConversationBranchesApi.prototype.open).mockRejectedValue(
    new ApiError(409, 'REVISION_CONFLICT', 'private diagnostic'),
  );
  vi.mocked(ConversationBranchesApi.prototype.points).mockResolvedValue({
    request: {
      anchor: requestAnchor,
      checkpoint: { checkpointId: 'cp', manifestHash: 'b'.repeat(64), tree: 'a'.repeat(40) },
    },
    answer: null,
  });
  const f = await show(entry());
  await act(async () => f.button('Edit in a branch')?.click());
  const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (row) => row.getAttribute('aria-label') === messages.MessageBranch.then.label,
  );
  expect(choice).toBeDefined();
  await act(async () => choice?.click());
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe(
    'The checkpoint changed. Choose the files again.',
  );
  expect(fixture.navigate).not.toHaveBeenCalled();
});

it('keeps Branch here on the retained primary answer after the artifact body is released', async () => {
  const store = fixture.store as RunSessionStore;
  const projection = store.getState().projection!;
  projection.artifacts.answer!.bodyAvailable = false;
  fixture.turn = {
    runId: 'run_turn',
    request: 'Original request',
    answer: 'Retained final answer',
    artifactVersionId: 'answer',
    status: 'succeeded',
  };
  store.setState({ projection, artifactTexts: {} });
  const f = await show(entry());
  expect(f.container.textContent).toContain('Retained final answer');
  await act(async () => f.button('Branch here')?.click());
  expect(ConversationBranchesApi.prototype.open).toHaveBeenCalledWith(
    'session_turn',
    expect.objectContaining({ anchor: answerAnchor }),
  );
});

it('announces a pending open once, disables the pencil, and keeps the original request', async () => {
  const held = Promise.withResolvers<ConversationBranchDraft>();
  vi.mocked(ConversationBranchesApi.prototype.open).mockReturnValue(held.promise);
  const f = await show(entry());
  await act(async () => f.button('Edit in a branch')?.click());
  const action = f.button('Edit in a branch');
  expect(action?.disabled).toBe(true);
  expect(
    [...f.container.querySelectorAll('[role="status"].sr-only')].filter(
      (node) => node.textContent === 'Opening branch…',
    ),
  ).toHaveLength(1);
  await act(async () => action?.click());
  expect(ConversationBranchesApi.prototype.open).toHaveBeenCalledOnce();
  expect(f.container.textContent).toContain(entry().text);
  await act(async () => held.resolve(branch(requestAnchor)));
  expect(fixture.navigate).toHaveBeenCalledOnce();
});

it('freezes the localized branch title on an exact retry and keeps its suffix within the title limit', async () => {
  fixture.locale = 'ko';
  fixture.sourceTitle = '가'.repeat(120);
  const opening = vi
    .mocked(ConversationBranchesApi.prototype.open)
    .mockRejectedValueOnce(new TypeError('lost'));
  const f = await show(entry());
  await act(async () => f.button('가지 대화에서 수정')?.click());
  const title = opening.mock.calls[0]?.[1].title;
  expect(title).toBeDefined();
  expect(title).toMatch(/ · 가지 대화$/);
  expect(title!.length).toBeLessThanOrEqual(120);
  fixture.sourceTitle = '바뀐 제목';
  await f.render();
  await act(async () => f.button('가지 대화에서 수정')?.click());
  expect(opening.mock.calls[1]).toEqual(opening.mock.calls[0]);
});

it('arrives with the request from the successful open even if a second read cannot complete', async () => {
  vi.spyOn(ConversationBranchesApi.prototype, 'read').mockRejectedValue(
    new TypeError('connection lost'),
  );
  const f = await show(entry());
  fixture.navigate.mockImplementationOnce(async () => f.showChild());
  await act(async () => f.button('Edit in a branch')?.click());
  expect(f.container.querySelector('textarea')?.value).toBe(entry().text);
});

it('a refused request is edited with everything it was sent with, as the pencil edits it', async () => {
  const value = entry({
    state: 'refused',
    runId: null,
    detail: 'No such model',
    references: [{ kind: 'file', path: 'src/a.ts' }],
    images: [
      {
        kind: 'image_attachment',
        imageId: 'img_0123456789abcdef',
        name: 'screen.png',
        mime: 'image/png',
        bytes: 1,
        sha256: 'a'.repeat(64),
        width: 1,
        height: 1,
      },
    ],
    permissionMode: 'ask',
  });
  const f = await show(value);
  // The edit is the pencil on the message's meta line, with the reason.
  const edit = f.button(messages.MessageBody.editAsNew);
  expect(edit?.closest('[data-chat-part="meta"]')).not.toBeNull();
  await act(async () => edit?.click());
  expect(fixture.editRequest).toHaveBeenCalledWith(value.text, value);
});

it('an instruction keeps copy but cannot be edited as a new request', async () => {
  const f = await show(entry({ intent: 'steer', state: 'sent' }));
  expect(f.button(messages.MessageBody.copyMessage)).toBeDefined();
  expect(f.button(messages.MessageBody.editAsNew)).toBeUndefined();
});

it('the visible meta is the time and what became of the message; the rest stays for assistive tech', async () => {
  const normal = await show(entry());
  expect(normal.container.querySelector('[data-testid="entry-flag"]')).toBeNull();
  const time = normal.container.querySelector('time');
  expect(time?.getAttribute('datetime')).toBe('2026-11-09T09:30:00Z');
  // The same day shows the time alone; the full date stays in the tooltip.
  expect(time?.textContent).toBe('9:30 AM');
  expect(time?.getAttribute('title')).toContain('11/9/26');
  // A new request is no kind of message, so the line for assistive tech names none.
  const said = normal.container.querySelector('.sr-only')?.textContent ?? '';
  expect(said).toContain(`${messages.Sessions.you} · ${messages.Sessions.state.started}`);
  expect(said).not.toContain(messages.Sessions.intent.next);
  const refused = await show(
    entry({ intent: 'queue', state: 'refused', runId: null, detail: 'The request did not start' }),
  );
  expect(refused.container.querySelector('[data-testid="entry-flag"]')).toBeNull();
  // On the meta line: the reason (a queued request is no kind of message to name first).
  const status = refused.container.querySelector(
    '[data-chat-part="meta"] [data-testid="entry-status"]',
  );
  expect(status?.textContent?.startsWith(messages.Refusal.other)).toBe(true);
  expect(status?.textContent).toContain(messages.Refusal.other);
  expect(status?.closest('.sr-only')).toBeNull();
});

it("the process line's run part opens the run record; no separate link floats beside the turn", async () => {
  const f = await show(entry());
  const run = f.button(messages.Sessions.runNumber.replace('{number}', '2'));
  expect(run).toBeDefined();
  await act(async () => run?.click());
  expect(f.onPanel).toHaveBeenCalledWith('run', { run: 'run_turn', view: 'run' });
  expect(f.button(messages.Sessions.openRun)).toBeUndefined();
  // The line sits above the answer.
  const answer = f.container.querySelector('[data-testid="chat-result"]');
  expect(answer?.textContent).toContain('The answer body');
  expect(
    run && answer ? run.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
  ).toBeTruthy();
});

it('the answer’s icons sit on its run row’s tail: copy and open in results, by accessible name', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const f = await show(entry());
  const row = f.container.querySelector<HTMLElement>(
    '[data-chat-part="tail"] [data-testid="turn-actions"]',
  );
  expect(row).not.toBeNull();
  // The answer takes no icon line of its own under it.
  expect(f.container.querySelectorAll('[data-testid="turn-actions"]')).toHaveLength(1);
  expect(
    f.container.querySelector('[data-testid="chat-result"] [data-testid="turn-actions"]'),
  ).toBeNull();
  const copy = row?.querySelector<HTMLButtonElement>(
    `button[aria-label="${messages.MessageBody.copyMessage}"]`,
  );
  const open = row?.querySelector<HTMLAnchorElement>(
    `a[aria-label="${messages.Results.openResults}"]`,
  );
  expect(copy?.textContent).toBe('');
  expect(open?.textContent).toBe('');
  expect(open?.querySelector('svg')).not.toBeNull();
  await act(async () => copy?.click());
  expect(writeText).toHaveBeenCalledWith('The answer body');
});

it('a run no request names reads like any turn: its status is said once, by the line above the composer', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider
        locale="en"
        messages={messages}
        timeZone="UTC"
        now={new Date('2026-11-09T12:00:00Z')}
      >
        <RunCard
          run={runs[1] as RunSummary}
          number={2}
          artifactMetadataVersion="run_turn"
          onPanel={vi.fn()}
        />
      </IntlProvider>,
    ),
  );
  // The row's head line says the run's state in words (its presence label), and assistive tech
  // hears it there: no hidden badge says it a second time.
  const said = [...container.querySelectorAll('[data-presence="succeeded"]')];
  expect(said).toHaveLength(1);
  expect(said[0]?.getAttribute('data-presence-label')).toBe('run:run_turn');
  expect(container.querySelector('.sr-only')?.textContent ?? '').not.toContain('Completed');
  expect((container.textContent ?? '').split('Completed')).toHaveLength(2);
  // The turn still opens its run record from its process line.
  expect(container.querySelector('[data-testid="turn-run"]')?.textContent).toContain('Run #2');
  // The run has a name here, so assistive tech is never read its internal id.
  const card = container.querySelector('section');
  expect(card?.getAttribute('aria-label')).toBe('Run #2');
  expect(card?.textContent).not.toContain((runs[1] as RunSummary).runId);
});

it('a finished run’s changes are counted once: by its result line when that counts files, by the tail otherwise', async () => {
  const projection = emptyProjection('run_turn');
  projection.status = 'succeeded';
  projection.toolCalls.edit = {
    toolCallId: 'edit',
    executionId: 'lead',
    name: 'edit',
    status: 'requested',
    phase: 'finished',
    reason: null,
  };
  fixture.store = sessionStore({ runId: 'run_turn', projection });
  const tail = async () => {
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
          <RunCard
            run={runs[1] as RunSummary}
            number={2}
            artifactMetadataVersion="run_turn"
            onPanel={vi.fn()}
          />
        </IntlProvider>,
      ),
    );
    return container.querySelector('[data-chat-part="tail"]')?.textContent ?? '';
  };
  expect(await tail()).toContain('1 change');
  fixture.resultCountsFiles = true;
  expect(await tail()).not.toContain('1 change');
});

it('a run whose record is not read yet is still said with its listed state, once', async () => {
  fixture.store = sessionStore({ runId: 'run_turn' });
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
        <RunCard
          run={runs[1] as RunSummary}
          number={2}
          artifactMetadataVersion="run_turn"
          onPanel={vi.fn()}
        />
      </IntlProvider>,
    ),
  );
  // The row's place holds the state's words for assistive tech until the head line writes them.
  const place = container.querySelector('[data-presence-label="run:run_turn"]');
  expect(place?.textContent).toBe('Completed');
  expect(place?.querySelector('.sr-only')).not.toBeNull();
  expect((container.textContent ?? '').split('Completed')).toHaveLength(2);
});

it('a sent message shows its reply quotes as chips alone, and what each chip found is its own', async () => {
  const quote = createTextAttachment('quote.txt', 'text/plain', 'quick brown', {
    kind: 'reply',
    runId: 'run_gone',
    modelCallId: 'call_gone',
    start: 4,
    end: 15,
    prefix: 'The ',
    suffix: ' fox',
  });
  const notes = createTextAttachment('notes.txt', 'text/plain', 'Some notes');
  const first = await show(entry({ entryId: 'entry_a', attachments: [quote, notes] }));
  const second = await show(entry({ entryId: 'entry_b', attachments: [quote] }));
  const chip = (view: typeof first) =>
    [...view.container.querySelectorAll('button')].find((node) =>
      node.getAttribute('aria-label')?.startsWith('Go to the quoted passage'),
    );
  // The quote once, as its chip; the other attachment in the list.
  expect(
    [...first.container.querySelectorAll('[data-testid="text-attachments"] li')].map(
      (node) => node.textContent,
    ),
  ).toEqual(['notes.txt']);
  expect(chip(first)).toBeDefined();
  expect(second.container.querySelector('[data-testid="text-attachments"]')).toBeNull();
  // Pressed in one message, its passage not found there: the other message's chip says nothing.
  await act(async () => chip(first)?.click());
  expect(chip(first)?.getAttribute('aria-describedby')).toBeTruthy();
  expect(chip(second)?.getAttribute('aria-describedby')).toBeNull();
});

// The request's session entry can come before the run list lists its run: the row's place is
// drawn from the entry while the run is on its way, so the activity bar does not say the state of
// a row about to come in view (features/presence.md).
it('a request whose run is on its way to the run list keeps the run row’s place', async () => {
  const value = entry({ entryId: 'entry_new', runId: 'run_new' });
  const coming = await show(value, { arriving: true });
  const place = coming.container.querySelector('[data-presence-label="run:run_new"]');
  expect(place).not.toBeNull();
  expect(place?.closest('[data-chat-part="head"]')).not.toBeNull();
  // A run not on its way (the reads after it came still leave it out) has no row.
  const gone = await show(value, { arriving: false });
  expect(gone.container.querySelector('[data-presence-label="run:run_new"]')).toBeNull();
  // An instruction names the run it went to: it is no run row of its own.
  const steer = await show(entry({ entryId: 'entry_steer', runId: 'run_new', intent: 'steer' }), {
    arriving: true,
  });
  expect(steer.container.querySelector('[data-presence-label="run:run_new"]')).toBeNull();
});

it('a sent request shows its page notes as what they carried, apart from its other attachments', async () => {
  const note = createTextAttachment(
    'annotation.json',
    'application/json',
    JSON.stringify({
      page: { kind: 'page', origin: 'https://shop.example', path: '/cart' },
      element: { tag: 'button', label: 'button.pay 120×32', selector: 'body > button' },
      styles: [],
    }),
    {
      kind: 'page',
      origin: 'https://shop.example',
      path: '/cart',
      pickedAt: '2026-11-18T12:00:00.000Z',
      generation: 2,
    },
  );
  const notes = createTextAttachment('notes.md', 'text/markdown', 'plain notes');
  const { container } = await show(entry({ attachments: [note, notes] }));
  const listed = [...container.querySelectorAll('[data-testid="text-attachments"] li')].map(
    (item) => item.textContent,
  );
  expect(listed).toEqual(['notes.md']);
  expect(container.textContent).toContain('button.pay 120×32');
});

it('every finished run of a conversation has its result under it, and the result opens the Brief', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const onPanel = vi.fn();
  await act(async () =>
    root.render(
      <IntlProvider
        locale="en"
        messages={messages}
        timeZone="UTC"
        now={new Date('2026-11-09T12:00:00Z')}
      >
        {runs.map((run) => (
          <EntryCard
            key={run.runId}
            sessionId="session_turn"
            entry={entry({ entryId: `entry_${run.runId}`, runId: run.runId })}
            runs={runs}
            artifactMetadataVersion="run_turn"
            onPanel={onPanel}
          />
        ))}
      </IntlProvider>,
    ),
  );
  const results = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="run-result"]')];
  expect(results.map((result) => [result.dataset.run, result.dataset.number])).toEqual([
    ['run_first', '1'],
    ['run_turn', '2'],
  ]);
  expect(results[1]?.closest('[data-testid="run-card-run_turn"]')).not.toBeNull();
  expect(results.map((result) => result.dataset.held)).toEqual(['false', 'false']);
  await act(async () => results[1]?.click());
  expect(onPanel).toHaveBeenCalledExactlyOnceWith('changes', { brief: true });
});

it('a run that is still going has no result under it, and holds the apply of the ended ones', async () => {
  const going = [runs[0], { ...runs[1], status: 'running' }] as RunSummary[];
  const f = await show(entry({ runId: 'run_first' }), { runs: going });
  const results = [...f.container.querySelectorAll<HTMLElement>('[data-testid="run-result"]')];
  expect(results.map((result) => [result.dataset.run, result.dataset.held])).toEqual([
    ['run_first', 'true'],
  ]);
});
