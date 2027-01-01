// @vitest-environment jsdom
import { ApiError, ConversationBranchesApi } from '@corral/client';
import type {
  BranchMessageAnchor,
  ConversationBranchDraft,
  RunResultBundle,
  WorkRequest,
} from '@corral/contracts';
import {
  createTextAttachment,
  emptyProjection,
  type RunSummary,
  type SessionEntry,
  type StoredConversationTurn,
} from '@corral/core';
import type { RunSessionStore } from '@corral/react';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStore } from 'zustand';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { sessionStore } from '../../../../../packages/react/src/stories/fixtures.tsx';
import { BranchConversation, useBranchDraft } from '../branchData.ts';
import { passageOf, ReplySelection, revealReplyQuote } from '../ReplySelection.tsx';
import { bundleCheck, resultBundle, wholeCopyPlan } from '../runResult.fixture.ts';
import { conversationFinder } from './conversationFind.ts';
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
    getWorkRequest: vi.fn<() => Promise<WorkRequest | null>>(),
  },
  resultCountsFiles: false,
  result: null as RunResultBundle | null,
}));
vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    workspaces: fixture.result
      ? {
          runResultBundle: async () => fixture.result,
          changes: async () => fixture.result?.changes,
          worktree: async () => fixture.result?.target,
        }
      : null,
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
vi.mock('../../pages/GettingStarted.tsx', () => ({ markRunReviewed() {} }));
vi.mock('../RunResult.tsx', async (original) => {
  const actual = await original<typeof import('../RunResult.tsx')>();
  return {
    useRunResult: () => ({ bundle: fixture.result, failed: false, retry() {} }),
    countsChangedFiles: () => fixture.resultCountsFiles,
    RunResult: (props: Parameters<typeof actual.RunResult>[0]) => {
      if (fixture.result) return <actual.RunResult {...props} />;
      const { sessionId, runId, held, runNumber, onOpenBrief } = props;
      return (
        <button
          type="button"
          data-testid="run-result"
          data-session={sessionId}
          data-run={runId}
          data-held={String(held)}
          data-number={runNumber?.(runId)}
          onClick={() => onOpenBrief()}
        >
          Open Brief
        </button>
      );
    },
  };
});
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
  vi.stubGlobal('scrollTo', vi.fn());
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
  fixture.result = null;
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
  window.localStorage.clear();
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
  container.dataset.chatItem = value.entryId;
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
            {fixture.result ? (
              <ReplySelection
                target={{ projectId: 'project', sessionId: 'session_turn', hostId: 'host' }}
                rowOf={() => value.entryId}
              />
            ) : null}
            <EntryCard
              projectId="project"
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

it('keeps a plain reply in the conversation without a history link', async () => {
  const f = await show(entry());
  const run = f.button(messages.Sessions.runNumber.replace('{number}', '2'));
  expect(run).toBeUndefined();
  expect(f.button(messages.Sessions.openRun)).toBeUndefined();
  const answer = f.container.querySelector('[data-testid="chat-result"]');
  expect(answer?.textContent).toContain('The answer body');
});

it('copies the answer without reopening the same text in another panel', async () => {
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
  expect(open).toBeNull();
  await act(async () => copy?.click());
  expect(writeText).toHaveBeenCalledWith('The answer body');
});

const editRequestText = 'Fix the clipped checkout button on mobile.';
const opening = 'Fixed the clipped checkout button on mobile.';
const detail = 'Tap targets now wrap below the total.';
const report = `${opening}\n\n## Changes\n\n${detail} The checkout test covers narrow screens.`;

function savedEdit(answer = report, more: Partial<RunResultBundle> = {}) {
  const state = (fixture.store as RunSessionStore).getState();
  const artifact = state.projection?.artifacts.answer;
  if (!artifact) throw new Error('missing answer');
  artifact.modelCallId = 'call_edit';
  fixture.turn = {
    runId: 'run_turn',
    artifactVersionId: 'answer',
    request: editRequestText,
    status: 'succeeded',
    answer,
  };
  fixture.result = resultBundle({
    runId: 'run_turn',
    sessionId: 'session_turn',
    target: { ...wholeCopyPlan([]).target, sessionId: 'session_turn' },
    verdict: {
      runStatus: 'succeeded',
      retriedBeforeSuccess: false,
      unresolvedToolFailures: 0,
      changedFilesCount: 2,
      checks: { kind: 'unconfigured' },
      usageCompleteness: 'complete',
      evidenceAuthority: 'host_verified',
      nextAction: 'review_changes',
    },
    ...more,
  });
  return fixture.result;
}

it('shows a short edit result, keeps the original for copy, quote and branch, and opens only this run', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  savedEdit();
  const earlier = runs[0];
  if (!earlier) throw new Error('missing run');
  const f = await show(entry({ text: editRequestText }), {
    runs: [...runs, { ...earlier, runId: 'run_later', requestId: 'another' }],
  });
  const body = () => f.container.querySelector<HTMLElement>('[data-reply-body]');
  expect(body()?.textContent).toBe(opening);
  const expand = f.button('Full answer');
  expect(expand?.getAttribute('aria-expanded')).toBe('false');
  expect(f.button('Branch here')).toBeDefined();
  const copy = f.container.querySelector<HTMLButtonElement>(
    `[data-chat-part="tail"] button[aria-label="${messages.MessageBody.copyMessage}"]`,
  );
  const actions = copy?.closest('[data-chat-part="tail"]');
  expect(actions?.contains(f.button('View Brief') ?? null)).toBe(true);
  expect(actions?.contains(f.button('Branch here') ?? null)).toBe(true);
  expect(actions?.textContent).not.toContain('check passed');
  await act(async () => copy?.click());
  expect(writeText).toHaveBeenCalledWith(report);
  expect(fixture.turn?.answer).toBe(report);
  await act(async () => f.button('View Brief')?.click());
  expect(f.onPanel).toHaveBeenLastCalledWith(
    'changes',
    expect.objectContaining({ review: true, scope: 'run', runId: 'run_turn' }),
    expect.objectContaining({
      evidence: true,
      sessionId: 'session_turn',
      runId: 'run_turn',
      from: 'a'.repeat(40),
      to: 'b'.repeat(40),
    }),
  );
  await act(async () => f.button('2 changed files')?.click());
  expect(f.onPanel).toHaveBeenLastCalledWith(
    'changes',
    { review: true, scope: 'run', runId: 'run_turn', file: 'src/notes/summary.md' },
    undefined,
  );
  await act(async () => f.button('Run history')?.click());
  expect(f.onPanel).toHaveBeenLastCalledWith('run', { run: 'run_turn', trace: true });
  expect(body()?.textContent).toBe(opening);
  await act(async () => expand?.click());
  expect(expand?.getAttribute('aria-expanded')).toBe('true');
  expect(body()?.textContent).toContain(detail);
  const passage = [...(body()?.querySelectorAll('p') ?? [])].find((p) =>
    p.textContent?.startsWith(detail),
  )?.firstChild;
  if (!passage) throw new Error('missing original');
  const range = document.createRange();
  range.setStart(passage, 0);
  range.setEnd(passage, detail.length);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const quoted = passageOf(selection);
  expect(quoted?.text).toBe(detail);
  expect(quoted?.source).toMatchObject({ runId: 'run_turn', modelCallId: 'call_edit' });
  if (!quoted) throw new Error('missing quote');
  selection?.removeAllRanges();
  await act(async () => expand?.click());
  expect(body()?.textContent).not.toContain(detail);
  const attachment = createTextAttachment('quote.txt', 'text/plain', quoted.text, quoted.source);
  await act(async () => {
    expect(await revealReplyQuote(attachment)).toBe('found');
  });
  expect(document.activeElement).toBe(body());
  expect(selection?.toString()).toBe(detail);
  expect(expand?.getAttribute('aria-expanded')).toBe('true');
  selection?.removeAllRanges();
  expect(f.container.querySelector('[data-testid="run-result-files"]')).toBeNull();
  await act(async () =>
    f.container.querySelector<HTMLButtonElement>('[data-testid="run-result-line"]')?.click(),
  );
  expect(f.container.querySelector('[data-testid="run-result-files"]')?.textContent).toContain(
    'src/app.ts',
  );
});

it.each([
  ['Can you fix the review page?', 'Fixed the review page spacing.'],
  ['Update review page spacing.', 'Updated the review page spacing.'],
  ['Could you please fix the checkout button?', opening],
  ['리뷰 페이지의 불필요한 여백을 제거해 줘', '불필요한 여백을 제거했습니다.'],
  ['리뷰 화면의 버튼을 고쳐 줄래요？', '버튼의 위치를 고쳤습니다.'],
  ['대기 시간을 1.5초로 늘려줘.', '재시도 대기 시간을 1.5초로 늘렸습니다.'],
  ['Increase the retry delay to 1.5 seconds.', 'Increased the retry delay to 1.5 seconds.'],
])('shows the original change sentence for a direct edit request: %s', async (text, sentence) => {
  savedEdit(`${sentence}\n\n${detail}`);
  const f = await show(entry({ text }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toBe(sentence);
  const expand = f.button('Full answer');
  expect(expand?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => expand?.click());
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
});

it('keeps the effect and details in the full answer when the first sentence describes the edit', async () => {
  savedEdit(`${opening} ${detail}\n\nCheckout tests passed.`);
  const f = await show(entry({ text: editRequestText }));
  const body = () => f.container.querySelector('[data-reply-body]')?.textContent;
  expect(body()).toBe(opening);
  await act(async () => f.button('Full answer')?.click());
  expect(body()).toContain(detail);
});

it('discloses additional sentences even when a change does not name its category', async () => {
  savedEdit('Updated the order list.\n\nAdded lodash. Updated rendering.');
  const f = await show(entry({ text: editRequestText }));
  expect(f.container.textContent).toContain('2 more sentences');
  await act(async () => f.button('Full answer')?.click());
  expect(f.container.textContent).not.toContain('2 more sentences');
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain('Added lodash.');
});

it('keeps the complete short edit and its copy, branch and Brief controls together', async () => {
  const reply = 'Updated the checkout total. A 54,000 won order now ships free.';
  savedEdit(reply);
  const f = await show(entry({ text: editRequestText }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toBe(reply);
  const actions = f.button('View Brief')?.closest('[data-chat-part="tail"]');
  expect(actions?.contains(f.button('Branch here') ?? null)).toBe(true);
  expect(
    actions?.querySelector(`button[aria-label="${messages.MessageBody.copyMessage}"]`),
  ).toBeTruthy();
});

it.each([
  '관리자 권한을 모든 사용자로 변경했습니다.',
  '로그인 없이 모든 사용자가 볼 수 있게 변경했습니다.',
  'orders 테이블에 새 컬럼을 추가했습니다.',
  '응답 필드 이름을 변경했습니다.',
  '요청 본문 구조를 변경했습니다.',
  '새 패키지를 추가했습니다.',
  '환경 변수 이름을 변경했습니다.',
  'Changed admin access to all users.',
  'Enabled anonymous reads for unauthenticated users.',
  'Changed the project visibility to public.',
  'Added a new database column.',
  'Renamed the response field.',
  'Changed the status code for the orders route.',
  'Updated the API contract.',
  'Added a required query parameter.',
  'Added a new dependency.',
])('keeps material changes in the answer even when reported as complete: %s', async (change) => {
  savedEdit(`목록 화면을 개선했습니다.\n\n${change}`);
  const f = await show(entry({ text: '목록 화면을 개선해 줘.' }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(change);
  expect(f.button('Full answer')).toBeUndefined();
});

it('keeps a routine layout change compact when it mentions table columns', async () => {
  savedEdit('Updated the pricing table layout.\n\nAdjusted the widths of the columns.');
  const f = await show(entry({ text: editRequestText }));
  expect(f.button('Full answer')?.getAttribute('aria-expanded')).toBe('false');
});

it('keeps a deployment command and the assumed default visible after a successful edit', async () => {
  savedEdit(
    '주문 조회 쿼리를 개선했습니다.\n\n배포 전에 `npm run db:migrate`를 실행하세요. `channel` 컬럼의 기본값은 0으로 가정했습니다.',
  );
  const f = await show(entry({ text: '주문 조회 쿼리를 개선해 줘.' }));
  const body = f.container.querySelector('[data-reply-body]')?.textContent;
  expect(body).toContain('npm run db:migrate');
  expect(body).toContain('기본값은 0으로 가정했습니다');
  expect(f.button('Full answer')).toBeUndefined();
});

it('puts a final change diagram in Brief but never folds a follow-up instruction below it', async () => {
  const diagram = [
    '~~~corral-visual',
    JSON.stringify({
      kind: 'diagram_diff',
      title: 'Checkout',
      provenance: { kind: 'agent_summary' },
      view: 'flow',
      nodes: [{ nodeId: 'pay', label: 'Pay', change: 'added' }],
      edges: [],
      fileBindings: [{ nodeId: 'pay', path: 'src/app.ts', line: 1, side: 'head' }],
    }),
    '~~~',
  ].join('\n');
  const reply = `${opening}\n\n${diagram}`;
  savedEdit(reply);
  const f = await show(entry({ text: editRequestText }));
  expect(f.button('Full answer')?.getAttribute('aria-expanded')).toBe('false');
  expect(f.container.textContent).not.toContain('more sentence');
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toBe(opening);
  savedEdit(reply + '\n\nRun the migration before deployment.');
  await f.render();
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(
    'Run the migration',
  );
  expect(f.button('Full answer')).toBeUndefined();
});

it('opens a saved guide only while this answer is the current comparison', async () => {
  savedEdit(report, {
    sessionReview: { check: null, integration: null, pullRequest: null, guide: true },
  });
  const props = { runs };
  const f = await show(entry({ text: editRequestText }), props);
  await act(async () => f.button('View Brief')?.click());
  expect(f.onPanel).toHaveBeenCalledExactlyOnceWith('changes', { brief: true }, 'guide');
  const current = runs[1];
  if (!current) throw new Error('missing run');
  props.runs = [...runs, { ...current, runId: 'run_later', requestId: 'other' }];
  await f.render();
  await act(async () => f.button('View Brief')?.click());
  expect(f.onPanel).toHaveBeenLastCalledWith(
    'changes',
    expect.objectContaining({ scope: 'run', runId: current.runId }),
    expect.objectContaining({ evidence: true, runId: current.runId }),
  );
});

it('keeps a selected passage visible and quotable when the stream becomes the final edit', async () => {
  savedEdit();
  const store = fixture.store as RunSessionStore;
  const projection = store.getState().projection;
  if (!projection) throw new Error('missing run');
  store.setState({
    projection: { ...projection, status: 'running', output: null },
    streams: { call_edit: { text: report, next: 1, broken: false, completed: false } },
  });
  const props = {
    runs: runs.map<RunSummary>((run) =>
      run.runId === 'run_turn' ? { ...run, status: 'running' } : run,
    ),
  };
  const f = await show(entry({ text: editRequestText }), props);
  const passage = f.container.querySelector('[data-testid="live-text"] p:last-child')?.firstChild;
  if (!passage) throw new Error('missing live answer');
  expect(passage.textContent).toContain(detail);
  const range = document.createRange();
  range.setStart(passage, 0);
  range.setEnd(passage, detail.length);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  await act(async () => document.dispatchEvent(new Event('selectionchange')));
  props.runs = runs;
  await act(async () => store.setState({ projection, streams: {} }));
  await f.render();
  expect(f.container.querySelector('[data-testid="live-text"]')).toBeNull();
  expect(f.container.querySelector('[data-testid="chat-result"]')?.textContent).toContain(detail);
  expect(passageOf(selection)?.text).toBe(detail);
  selection?.removeAllRanges();
});

it('finds and reveals a passage in the folded answer, including when the file report has no model call', async () => {
  const text = `${opening} ${detail} The checkout test covers narrow screens.`;
  savedEdit(text);
  const artifact = (fixture.store as RunSessionStore).getState().projection?.artifacts.answer;
  if (artifact) artifact.modelCallId = null;
  const f = await show(entry({ text: editRequestText }));
  const full = f.button('Full answer');
  expect(full?.getAttribute('aria-expanded')).toBe('false');
  const changed = vi.fn();
  const finder = conversationFinder(
    document.body,
    'session_turn',
    () => [{ id: 'entry_1', replies: [text] }],
    changed,
  );
  try {
    await act(async () => finder.find('covers narrow screens'));
    expect(changed).toHaveBeenLastCalledWith(1, 1);
    expect(full?.getAttribute('aria-expanded')).toBe('true');
    expect(f.container.querySelector('[data-testid="chat-result"]')?.textContent).toContain(
      'covers narrow screens',
    );
  } finally {
    finder.dispose();
  }
  for (const dispose of cleanup.splice(0)) act(dispose);
  const remounted = await show(entry({ text: editRequestText }));
  expect(remounted.button('Full answer')?.getAttribute('aria-expanded')).toBe('true');
  expect(remounted.container.querySelector('[data-testid="chat-result"]')?.textContent).toContain(
    'covers narrow screens',
  );
});

it('keeps a single-line typo inline with a link to that file and no extra Brief prompt', async () => {
  fixture.locale = 'ko';
  const answer = '결제 버튼의 오타를 수정했습니다.';
  const bundle = savedEdit(answer);
  if (bundle.changes.kind !== 'snapshot' || !bundle.verdict) throw new Error('missing snapshot');
  const file = bundle.changes.files[1];
  if (!file) throw new Error('missing file');
  bundle.changes.files = [{ ...file, additions: 1, deletions: 1 }];
  bundle.verdict.changedFilesCount = 1;
  const f = await show(entry({ text: '결제 버튼의 오타를 고쳐 줘.' }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toBe(answer);
  expect(f.button('브리프 보기')).toBeUndefined();
  expect(f.button('답변 원문')).toBeUndefined();
  await act(async () => f.button('src/app.ts')?.click());
  expect(f.onPanel).toHaveBeenCalledExactlyOnceWith(
    'changes',
    { review: true, scope: 'run', runId: 'run_turn', file: 'src/app.ts' },
    undefined,
  );
});

it('offers a screen comparison hint only when captures match the answer’s trees', async () => {
  fixture.locale = 'ko';
  const answer = '모바일에서 결제 버튼이 잘리는 문제를 수정했습니다.';
  const bundle = savedEdit(
    `${answer}\n\n좁은 화면에서는 버튼을 아래로 옮겼습니다. 회귀 검사도 추가했습니다.`,
  );
  const capture = (tree: string) => ({
    captureId: tree,
    width: 360,
    height: 720,
    provenance: {
      kind: 'observed' as const,
      sourceKind: 'capture' as const,
      sourceId: tree,
      tree,
      recordedAt: new Date(0).toISOString(),
    },
  });
  const base = capture('a'.repeat(40));
  const head = capture('b'.repeat(40));
  bundle.captures = [
    {
      scenarioId: 'checkout',
      scenarioRevision: 1,
      viewport: { label: 'phone', width: 360, height: 720 },
      theme: 'dark',
      baseTree: base.provenance.tree,
      headTree: head.provenance.tree,
      provenance: head.provenance,
      base,
      head,
    },
  ];
  const f = await show(entry({ text: '모바일에서 결제 버튼이 잘리는 문제를 수정해 줘.' }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toBe(answer);
  expect(f.button('브리프 보기 · 화면 비교')).toBeDefined();
  expect(f.button('변경 파일 2')).toBeDefined();
  expect(f.button('실행 기록')).toBeDefined();
  const earlier = capture('c'.repeat(40));
  const reusedFrom = { runId: 'run_1', runNumber: 1, forTree: head.provenance.tree };
  fixture.result = {
    ...bundle,
    captures: bundle.captures.map((pair) => ({
      ...pair,
      head: earlier,
      headTree: earlier.provenance.tree,
      provenance: earlier.provenance,
      reusedFrom,
    })),
  };
  await f.render();
  expect(f.button('브리프 보기 · 화면 비교')).toBeDefined();
  fixture.result = {
    ...bundle,
    captures: bundle.captures.map((pair) => ({
      ...pair,
      reusedFrom: { ...reusedFrom, forTree: earlier.provenance.tree },
    })),
  };
  await f.render();
  expect(f.button('브리프 보기 · 화면 비교')).toBeUndefined();
  fixture.result = {
    ...bundle,
    captures: bundle.captures.map((pair) => ({
      ...pair,
      provenance: { kind: 'unavailable', reason: 'source_drift' },
    })),
  };
  await f.render();
  expect(f.button('브리프 보기 · 화면 비교')).toBeUndefined();
  expect(f.button('브리프 보기')).toBeDefined();
  fixture.result = {
    ...bundle,
    captures: bundle.captures.map((pair) => ({ ...pair, headTree: 'c'.repeat(40) })),
  };
  await f.render();
  expect(f.button('브리프 보기 · 화면 비교')).toBeUndefined();
  expect(f.button('브리프 보기')).toBeDefined();
});

const checkedRequest = (...checkIds: string[]) =>
  entry({
    text: editRequestText,
    start: { mode: 'mock', choice: { modelProfile: 'model-a' }, checkIds },
  });

function checkedEdit(checks: RunResultBundle['checks'], count = checks.length, answer = report) {
  const bundle = savedEdit(answer, { checks });
  if (!bundle.verdict) throw new Error('missing verdict');
  bundle.verdict.checks = {
    kind: 'evaluated',
    passed: count,
    evaluatedTotal: count,
    unconfiguredSiblings: 0,
  };
  return bundle;
}

it('reports the number of confirmed checks next to the compact edit actions in Korean', async () => {
  fixture.locale = 'ko';
  const checks = [bundleCheck('checkout', 'pass'), bundleCheck('layout', 'pass')];
  checkedEdit(checks);
  const f = await show(checkedRequest(...checks.map((check) => check.commandId)));
  const row = f.button('브리프 보기')?.closest('[data-chat-part="tail"]');
  expect(row?.textContent).toContain('검사 2개 통과');
  expect(row?.querySelector('[aria-expanded="false"]')).toBeTruthy();
});

const checkStatus = (container: HTMLElement) =>
  container.querySelector('[data-testid="run-result-check-status"]');

const loginReply = [
  '로그인 재시도 흐름을 수정했습니다.',
  '',
  '- 재시도 횟수를 세 번으로 늘렸습니다.',
  '- 재시도 사이의 간격을 1초로 변경했습니다.',
  '- 로그인 요청 함수를 정리했습니다.',
].join('\n');

function checkingEdit(answer = report) {
  const bundle = savedEdit(answer, {
    checks: [bundleCheck('login', 'not_evaluated', { state: 'running' })],
  });
  if (!bundle.verdict) throw new Error('missing verdict');
  bundle.verdict.checks = { kind: 'running', completed: 0, total: 1 };
  return bundle;
}

it('updates the check result without shrinking an answer already shown in full', async () => {
  fixture.locale = 'ko';
  const check = bundleCheck('login', 'pass');
  const request = { ...checkedRequest(check.commandId), text: '로그인 재시도 흐름을 수정해 줘.' };
  checkingEdit(loginReply);
  const f = await show(request);
  const last = () => f.container.querySelector('[data-reply-body] li:last-child')?.textContent;
  expect(last()).toBe('로그인 요청 함수를 정리했습니다.');
  expect(f.container.textContent).toContain('검사 진행 중');
  checkedEdit([check], 1, loginReply);
  await f.render();
  expect(checkStatus(f.container)?.textContent).toBe('검사 1개 통과');
  expect(last()).toBe('로그인 요청 함수를 정리했습니다.');
  for (const dispose of cleanup.splice(0)) act(dispose);
  const returned = await show(request);
  expect(returned.container.querySelector('[data-reply-body]')?.textContent).toContain(
    '로그인 요청 함수를 정리했습니다.',
  );
});

it('keeps a compact answer or its explicit expansion during a recheck and reveals failure', async () => {
  const check = bundleCheck('login', 'pass');
  checkedEdit([check]);
  const f = await show(checkedRequest(check.commandId));
  const body = () => f.container.querySelector('[data-reply-body]')?.textContent;
  expect(body()).toBe(opening);
  checkingEdit();
  await f.render();
  expect(f.container.textContent).toContain('Checks in progress');
  expect(body()).toBe(opening);
  await act(async () => f.button('Full answer')?.click());
  expect(body()).toContain(detail);
  checkedEdit([check]);
  await f.render();
  expect(checkStatus(f.container)?.textContent).toBe('1 check passed');
  expect(body()).toContain(detail);
  await act(async () => f.button('Full answer')?.click());
  expect(body()).toBe(opening);
  const failed = checkedEdit([bundleCheck('login', 'fail')]);
  if (failed.verdict?.checks.kind !== 'evaluated') throw new Error('missing verdict');
  failed.verdict.checks.passed = 0;
  await f.render();
  expect(body()).toContain(detail);
  expect(f.button('Full answer')).toBeUndefined();
  expect(f.container.querySelector('[data-testid="run-result-line"]')?.textContent).toContain(
    '1 check failed',
  );
});

it('keeps the question receipt outside the result actions while retaining copy and branch', async () => {
  savedEdit();
  const { projection } = (fixture.store as RunSessionStore).getState();
  if (!projection) throw new Error('missing run');
  projection.questionReplyCount = 1;
  const f = await show(entry({ text: editRequestText }));
  const receipt = f.container.querySelector('[data-testid="question-receipt"]');
  const row = f.container.querySelector('[data-testid="run-result"]');
  expect(receipt).not.toBeNull();
  expect(row?.contains(receipt)).toBe(false);
  expect(row?.contains(f.button('Branch here') ?? null)).toBe(true);
});

it('keeps copy and branch once at the end of the result actions for compact and full answers', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  savedEdit();
  const f = await show(entry({ text: editRequestText }));
  const actions = () => {
    const card = f.container.querySelector('[data-testid="run-card-run_turn"]');
    const row = card?.querySelector('[data-testid="run-result"]');
    const buttons = [...(row?.querySelectorAll('button') ?? [])];
    expect(card?.querySelectorAll('[data-testid="turn-actions"]')).toHaveLength(1);
    expect(card?.querySelectorAll('[data-chat-part="tail"]')).toHaveLength(1);
    expect(buttons.slice(-2).map((button) => button.getAttribute('aria-label'))).toEqual([
      messages.MessageBody.copyMessage,
      'Branch here',
    ]);
    return buttons.at(-2);
  };
  const copy = actions();
  await act(async () => copy?.focus());
  const warning = `${report}\n\nWarning: confirm the checkout totals.`;
  savedEdit(warning);
  await f.render();
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain('Warning:');
  expect(document.activeElement).toBe(actions());
  await act(async () => copy?.click());
  expect(writeText).toHaveBeenCalledWith(warning);
  checkingEdit(warning);
  await f.render();
  expect(document.activeElement).toBe(actions());
  await act(async () => f.button('Branch here')?.click());
  expect(ConversationBranchesApi.prototype.open).toHaveBeenCalledWith(
    'session_turn',
    expect.objectContaining({ anchor: answerAnchor }),
  );
});

it('distinguishes unconfigured checks from reports on the final files of this run', async () => {
  fixture.locale = 'ko';
  savedEdit();
  const f = await show(checkedRequest());
  expect(checkStatus(f.container)?.textContent).toBe('검사 미설정');
  const automatic = { match: 'end_tree', qualifiesForRunEnd: false } as const;
  checkedEdit([bundleCheck('lint', 'pass', automatic), bundleCheck('types', 'pass', automatic)]);
  await f.render();
  const status = checkStatus(f.container);
  expect(status?.textContent).toBe('검사 2개 통과');
  expect(status?.getAttribute('aria-label')).toBe('이 실행에서 변경한 내용 · 검사 2개 통과');
  expect(status?.getAttribute('title')).toBe(status?.getAttribute('aria-label'));
});

it('counts each confirmed check once and leaves the full answer visible for a missing report', async () => {
  fixture.locale = 'ko';
  const check = bundleCheck('checkout', 'pass');
  checkedEdit([check, { ...check, verificationId: 'retry' }], 1);
  const f = await show(checkedRequest(check.commandId, 'command_layout'));
  expect(checkStatus(f.container)?.textContent).toBe('검사 1/2개 통과');
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
  await act(async () => f.button('실행 상세')?.click());
  expect(f.container.querySelector('[data-testid="run-result-files"]')).toBeTruthy();
  expect(f.container.textContent).not.toContain('검사 통과');
});

it('resolves a skipped check only with a later matching report for the final files', async () => {
  const check = bundleCheck('layout', 'pass', { match: 'end_tree', qualifiesForRunEnd: false });
  const bundle = checkedEdit([{ ...check, matchesQueue: false }]);
  if (!bundle.verdict) throw new Error('missing verdict');
  bundle.verdict.checks = { kind: 'not_run', unconfirmed: 1 };
  bundle.checkQueue = [
    {
      commandId: check.commandId,
      name: check.name,
      state: 'skipped',
      reason: 'start_failed',
      attempts: 1,
    },
  ];
  const f = await show(checkedRequest());
  const line = f.container.querySelector('[data-testid="run-result-line"]');
  expect(line?.textContent).toContain('1 check not confirmed');
  expect(line?.textContent).toContain('could not start');
  expect(f.button('Full answer')).toBeUndefined();
  const retried = checkedEdit([check]);
  retried.checkQueue = bundle.checkQueue;
  await f.render();
  expect(f.container.querySelector('[data-testid="run-result"]')?.textContent).toContain(
    '1 check passed',
  );
  expect(f.container.textContent).not.toContain('could not start');
});

it('keeps missing reports in the count even when the rollup has no check results', async () => {
  const bundle = savedEdit();
  if (!bundle.verdict) throw new Error('missing verdict');
  bundle.verdict.checks = { kind: 'not_run' };
  const f = await show(checkedRequest('command_checkout', 'command_layout'));
  expect(f.container.querySelector('[data-testid="run-result"]')?.textContent).toContain(
    '2 checks not confirmed',
  );
  expect(f.button('Full answer')).toBeUndefined();
});

it('does not lose an unconfirmed check when its individual report is absent', async () => {
  const check = bundleCheck('layout', 'pass');
  const bundle = checkedEdit([check]);
  if (bundle.verdict?.checks.kind !== 'evaluated') throw new Error('missing verdict');
  bundle.verdict.checks.unconfirmed = 1;
  const f = await show(checkedRequest(check.commandId));
  const result = f.container.querySelector('[data-testid="run-result"]');
  expect(result?.textContent).not.toContain('Checks passed');
  expect(result?.textContent).toContain('1/2 checks passed');
  expect(f.button('Full answer')).toBeUndefined();
});

it('counts an automatic check alongside a different requested check only when both are confirmed', async () => {
  const check = bundleCheck('checkout', 'pass');
  const automatic = bundleCheck('layout', 'pass', { match: 'end_tree', qualifiesForRunEnd: false });
  checkedEdit([check, automatic]);
  const f = await show(checkedRequest(check.commandId));
  expect(f.container.querySelector('[data-testid="run-result"]')?.textContent).toContain(
    '2 checks passed',
  );
  checkedEdit([automatic]);
  await f.render();
  expect(checkStatus(f.container)?.textContent).toBe('1/2 checks passed');
  expect(f.button('Full answer')).toBeUndefined();
});

it('uses the saved selection even when the answer has a warning and no compact reply actions', async () => {
  const { runSnapshot } = await import('@corral/testkit');
  const check = bundleCheck('layout', 'pass', { match: 'end_tree', qualifiesForRunEnd: false });
  (fixture.store as RunSessionStore).setState({
    snapshot: {
      ...runSnapshot(),
      checks: {
        projectId: 'project',
        checkIds: [check.commandId],
        revision: 1,
        hash: 'a'.repeat(64),
        lspServerIds: [],
      },
    },
  });
  checkedEdit([check], 1, `${report}\n\nWarning: check the order totals.`);
  const f = await show(checkedRequest());
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain('Warning:');
  expect(checkStatus(f.container)?.textContent).toBe('1 check not confirmed');
  checkedEdit([bundleCheck('layout', 'pass', { configRevision: 2 })]);
  await f.render();
  expect(checkStatus(f.container)?.textContent).toBe('1 check not confirmed');
  expect(f.button('Full answer')).toBeUndefined();
});

it.each<[string, RunResultBundle['checks'], string[], string?]>([
  [
    'a missing required check',
    [bundleCheck('checkout', 'pass')],
    ['command_checkout', 'command_layout'],
    '1/2 checks passed',
  ],
  ['a missing report', [], ['command_checkout']],
  [
    'an earlier tree',
    [bundleCheck('checkout', 'pass', { tree: 'a'.repeat(40) })],
    ['command_checkout'],
  ],
  [
    'another run on the same tree',
    [bundleCheck('checkout', 'pass', { match: 'end_tree' })],
    ['command_checkout'],
  ],
  [
    'unconfirmed cleanup',
    [bundleCheck('checkout', 'pass', { qualifiesForRunEnd: false })],
    ['command_checkout'],
  ],
  [
    'an obsolete queue entry',
    [bundleCheck('checkout', 'pass', { matchesQueue: false })],
    ['command_checkout'],
  ],
])(
  'does not give a compact pass hint for %s even when the count looks successful',
  async (_case, checks, required, status = '1 check not confirmed') => {
    checkedEdit(checks, 1);
    const f = await show(checkedRequest(...required));
    expect(checkStatus(f.container)?.textContent).toBe(status);
    expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
    expect(f.container.querySelector('[data-chat-part="tail"]')?.textContent).not.toContain(
      'check passed',
    );
  },
);

it('does not give a compact pass hint when some checks lack a verdict or the answer warns of incomplete work', async () => {
  const check = bundleCheck('checkout', 'pass');
  const bundle = checkedEdit([check]);
  if (bundle.verdict?.checks.kind !== 'evaluated') throw new Error('missing verdict');
  bundle.verdict.checks.unconfiguredSiblings = 1;
  const f = await show(checkedRequest(check.commandId));
  expect(checkStatus(f.container)?.textContent).toBe('1/2 checks passed');
  expect(f.container.querySelector('[data-chat-part="tail"]')?.textContent).not.toContain(
    'check passed',
  );
  checkedEdit([check], 1, `${report}\n\nWarning: the checkout fix is incomplete.`);
  await f.render();
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain('Warning:');
  expect(checkStatus(f.container)?.textContent).toBe('1 check passed');
  expect(f.container.querySelector('[data-chat-part="tail"]')?.textContent).not.toContain(
    'check passed',
  );
});

it.each([
  ['question', 'How can I fix the layout?', report],
  ['a request to review', 'Can you review the fix for the page?', report],
  ['a request to verify', 'Can you make sure the review page fix works?', report],
  ['an edit with no recorded verification', messages.Demo.request, report],
  [
    'an edit with no recorded verification in Korean',
    '버튼을 수정하고 로그인 검사로 확인해 줘.',
    report,
  ],
  ['a request for an explanation', 'Can you write an explanation of the review page fix?', report],
  ['review and edit', 'Review page changes and fix broken links.', report],
  ['a follow-up question', 'Can you fix the review page? Is mobile affected?', report],
  ['an alternative', 'Can you fix the review page or is a rollback safer?', report],
  ['edit and explain', 'Can you fix the review page and explain why it broke?', report],
  ['a question in Korean', '리뷰 페이지의 여백을 제거해도 될까요?', report],
  ['edit and review in Korean', '리뷰 페이지를 수정하고 리뷰해 줘.', report],
  ['edit and analyze in Korean', '리뷰 페이지를 고치고 원인도 분석해 줄래요?', report],
  ['analysis', 'Analyze the layout and explain the fix.', report],
  ['advice on whether to edit', 'Tell me whether I should fix checkout.', report],
  ['an approval request', 'Approve the checkout change.', report],
  ['plan', '/plan Fix the checkout page.', report],
  ['decision', editRequestText, `${report}\n\nShould I keep the old flow?`],
  ['warning', editRequestText, `${report}\n\n**Warning** The migration changes stored data.`],
  ['partial result', editRequestText, `${report}\n\nThe tablet change remains incomplete.`],
  ['untested work', editRequestText, `${report}\n\nI could not run the mobile suite.`],
  ['no test run', editRequestText, `${report}\n\nNo tests run.`],
  ['a nonzero test exit', editRequestText, `${report}\n\npnpm test exited with code 1.`],
  ['approval', '결제 버튼을 수정해 주세요.', `${report}\n\n배포하려면 승인이 필요합니다.`],
  [
    'a required follow-up after removing redundant space',
    '리뷰 페이지의 불필요한 여백을 제거해 줘',
    `불필요한 여백을 제거했습니다.\n\n${detail} 모바일은 추가 확인이 필요합니다.`,
  ],
  ['failed checks', '결제 버튼을 수정해 주세요.', `${report}\n\n모바일 검사가 실패했습니다.`],
  [
    'an unresolved behavior',
    '결제 버튼을 수정해 주세요.',
    `${report}\n\n모바일에서는 동작하지 않습니다.`,
  ],
  [
    'incomplete work',
    '결제 버튼을 수정해 주세요.',
    `${report}\n\n태블릿은 아직 확인하지 못했습니다.`,
  ],
  ['generic completion', editRequestText, `Fixed it.\n\n${detail}`],
  ['a vague update', editRequestText, `Updated it as requested.\n\n${detail}`],
  ['generic completion in Korean', '결제 버튼을 고쳐 줘.', `수정했습니다.\n\n${detail}`],
  ['a vague update in Korean', '결제 버튼을 고쳐 줘.', `요청대로 수정했습니다.\n\n${detail}`],
  ['an uncertain change', editRequestText, `I may have fixed the button.\n\n${detail}`],
  ['uncertainty in Korean', '결제 버튼을 고쳐 줘.', `버튼을 고쳤을 것 같습니다.\n\n${detail}`],
  ['analysis in the answer', editRequestText, `Here is how checkout works now.\n\n${detail}`],
  ['data loss', editRequestText, `${report}\n\nApplying this change deletes existing data.`],
  [
    'a decision before rollout',
    editRequestText,
    `${report}\n\nPick a rollout window before deploying.`,
  ],
  ['a check still to run', '결제 버튼을 고쳐 줘.', `${report}\n\n모바일 검사는 실행 전입니다.`],
  ['an omitted check', '결제 버튼을 고쳐 줘.', `${report}\n\n모바일 검사는 생략했습니다.`],
  [
    'a migration',
    editRequestText,
    `${report}\n\nRun \`npm run db:migrate\` to apply the added column.`,
  ],
  [
    'an assumption in a completed change',
    editRequestText,
    `${report}\n\n세율은 0으로 가정하고 계산을 추가했습니다.`,
  ],
  ['an environment change', editRequestText, `${report}\n\n환경 변수 이름을 변경했습니다.`],
  ['a change to configuration', editRequestText, `${report}\n\nRenamed the configuration file.`],
  ['an unclassified statement', editRequestText, `${report}\n\nThe tax rate is 0.`],
  ['a past deletion', editRequestText, `${report}\n\n오래된 결제 이력을 삭제했습니다.`],
  ['a past removal', editRequestText, `${report}\n\nRemoved the legacy auth fallback.`],
  ['a settings change', editRequestText, `${report}\n\n인증 설정을 변경했습니다.`],
  ['a table', editRequestText, `${report}\n\n| Screen | Width |\n| --- | --- |\n| Phone | 360 |`],
  [
    'an unsupported diagram',
    editRequestText,
    `${report}\n\n~~~corral-visual\n{"kind":"flow","nodes":[]}\n~~~`,
  ],
])(
  'preserves every word of the answer for %s despite a file snapshot',
  async (_case, text, answer) => {
    savedEdit(answer);
    const f = await show(entry({ text }));
    expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
    expect(f.button('Full answer')).toBeUndefined();
  },
);

it('never folds an interrupted answer that arrives after a success notification', async () => {
  savedEdit();
  if (!fixture.turn) throw new Error('missing turn');
  fixture.turn = { ...fixture.turn, status: 'interrupted' };
  const f = await show(entry({ text: editRequestText }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
  expect(f.button('Full answer')).toBeUndefined();
});

it('keeps a separate failed manual check in sight next to a successful run verdict', async () => {
  savedEdit(report, {
    sessionReview: {
      check: {
        verificationId: 'manual',
        name: 'Mobile checkout',
        tree: 'b'.repeat(40),
        state: 'failed',
      },
      integration: null,
      pullRequest: null,
    },
  });
  const f = await show(entry({ text: editRequestText }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
  expect(f.container.querySelector('[data-testid="run-result-line"]')?.textContent).toContain(
    'Manual check failed: Mobile checkout',
  );
  await act(async () => f.button(messages.RunVerdict.openChecks)?.click());
  expect(f.onPanel).toHaveBeenCalledExactlyOnceWith('checks');
});

it.each<[string, Partial<RunResultBundle>]>([
  ['failed check', { checks: [bundleCheck('checkout', 'fail')] }],
  ['pending check', { checks: [bundleCheck('checkout', 'not_evaluated', { state: 'running' })] }],
  ['unconfirmed write', { ownerUnconfirmed: true }],
  ['earlier run', { runId: 'run_first' }],
  ['wrong conversation', { sessionId: 'elsewhere' }],
  ['cancelled bundle', { status: 'cancelled' }],
  ['interrupted bundle', { status: 'interrupted' }],
  ['failed bundle', { status: 'failed' }],
])('does not fold over a %s', async (_case, more) => {
  savedEdit(report, more);
  const f = await show(entry({ text: editRequestText }));
  expect(f.container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
  expect(f.button('Full answer')).toBeUndefined();
  expect(f.button('View Brief')).toBeUndefined();
});

async function showRun(run: RunSummary) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onPanel = vi.fn();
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
        <RunCard run={run} runs={[run]} artifactMetadataVersion="run_turn" onPanel={onPanel} />
      </IntlProvider>,
    ),
  );
  return { container, onPanel };
}

function completedRound(
  check: RunResultBundle['checks'][number],
  changes: Partial<WorkRequest> = {},
) {
  const final = runs[1];
  if (!final) throw new Error('missing run');
  fixture.transport.getWorkRequest.mockResolvedValueOnce({
    input: { brief: messages.Demo.request, criteria: ['Sign in after logout'] },
    requestId: final.requestId,
    sessionId: 'session_turn',
    commandId: 'cmd_login',
    currentRunId: final.runId,
    runIds: ['run_first', final.runId],
    options: { mode: 'mock', choice: { modelProfile: 'model-a' }, checkIds: [check.commandId] },
    round: 2,
    revision: 3,
    paused: false,
    phase: 'completed',
    remainingContinuations: 0,
    maxContinuations: 1,
    checks: [
      { commandId: check.commandId, runId: 'run_first', verdict: 'fail' },
      {
        commandId: check.commandId,
        runId: final.runId,
        verdict: 'pass',
        verificationId: check.verificationId,
      },
    ],
    ...changes,
  });
  return showRun({
    ...final,
    round: 2,
    work: { phase: 'completed', paused: false, revision: 3 },
  });
}

it.each<[string, Partial<WorkRequest>]>([
  ['missing completion evidence', { checks: [] }],
  [
    'another report',
    {
      checks: [
        { runId: 'run_turn', commandId: 'command_login', verdict: 'pass', verificationId: 'prior' },
      ],
    },
  ],
  [
    'a different work target',
    {
      target: { runId: 'run_turn', artifactVersionId: 'answer', tree: 'c'.repeat(40) },
    },
  ],
])('keeps the full answer and disputes a pass with %s', async (_case, changes) => {
  const check = bundleCheck('login', 'pass');
  checkedEdit([check]);
  const { container } = await completedRound(check, changes);
  expect(container.querySelector('[data-testid="run-result"]')?.textContent).toContain(
    '1 check not confirmed',
  );
  expect(container.querySelector('[data-reply-body]')?.textContent).toContain(detail);
  expect(container.querySelector('[data-testid="run-result"]')?.textContent).not.toContain(
    'passed',
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-result-line"]')?.click(),
  );
  expect(container.querySelector('[data-testid="run-result-files"]')).toBeTruthy();
  expect(container.textContent).not.toContain('login passed');
});

it('uses the completed round’s own checks and opens the current Brief when both trees still match', async () => {
  const check = bundleCheck('login', 'pass');
  const bundle = checkedEdit(
    [check],
    1,
    'Cleared the previous session on logout in `src/logout.ts`.',
  );
  if (!bundle.verdict || bundle.changes.kind !== 'snapshot') throw new Error('missing snapshot');
  const file = bundle.changes.files[1];
  if (!file) throw new Error('missing file');
  bundle.changes.files = [{ ...file, path: 'src/logout.ts', additions: 1, deletions: 1 }];
  bundle.verdict.changedFilesCount = 1;
  bundle.verdict.usageCompleteness = 'simulated';
  bundle.verdict.evidenceAuthority = 'simulated';
  const { container, onPanel } = await completedRound(check);
  const brief = container.querySelector<HTMLButtonElement>('[data-testid="run-result-brief"]');
  expect(brief?.textContent).toBe('View Brief');
  expect(brief?.closest('[data-chat-part="tail"]')?.textContent).toContain('1 check passed');
  expect(container.textContent).toContain('1 changed file');
  await act(async () => brief?.click());
  expect(onPanel).toHaveBeenCalledExactlyOnceWith('changes', { brief: true });
  expect(container.textContent).toContain('Cleared the previous session');
});

it('a run no request names reads like any turn: its status is said once, by the line above the composer', async () => {
  const { container } = await showRun(runs[1] as RunSummary);
  // The row's head line says the run's state in words (its presence label), and assistive tech
  // hears it there: no hidden badge says it a second time.
  const said = [...container.querySelectorAll('[data-presence="succeeded"]')];
  expect(said).toHaveLength(1);
  expect(said[0]?.getAttribute('data-presence-label')).toBe('run:run_turn');
  expect(container.querySelector('.sr-only')?.textContent ?? '').not.toContain('Completed');
  expect((container.textContent ?? '').split('Completed')).toHaveLength(2);
  // The run has a name here, so assistive tech is never read its internal id.
  const card = container.querySelector('section');
  expect(card?.getAttribute('aria-label')).toBe(messages.Sessions.replyLabel);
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
        <RunCard run={runs[1] as RunSummary} artifactMetadataVersion="run_turn" onPanel={vi.fn()} />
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
            projectId="project"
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

it('names the run settings popover and the model in it by the name the model menu shows', async () => {
  fixture.locale = 'ko';
  const f = await show(entry({ start: { choice: { modelProfile: 'model-a' } } } as never));
  await act(async () => f.button(ko.Sessions.runSettings)?.click());
  const popover = document.querySelector('[role="dialog"]');
  expect(popover?.getAttribute('aria-label')).toBe(ko.Sessions.runSettings);
  expect(popover?.querySelector('[data-testid="entry-model"]')?.textContent).toBe('시뮬레이션 A');
});
