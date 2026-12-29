// @vitest-environment jsdom
import { ApiError, type SessionDeletionSummary } from '@corral/client';
import { createTextAttachment } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, assert, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { fileSourceKey, treeState, updateTreeState } from './fileTreeState.ts';
import { dockMemoryKey } from './panel/dock.ts';
import { panelMemoryKey } from './panel/memory.ts';
import { memoryPromptStash } from './promptStash.testing.ts';
import { SessionDeletionDialog } from './SessionDeletionDialog.tsx';
import { readComposerDraft, writeComposerDraft } from './sessionDraft.ts';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  documents: {} as Record<string, unknown>,
  recoveries: [] as unknown[],
  forgotten: [] as string[],
}));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('./documents/store.ts', () => ({
  documentStore: () => ({
    getState: () => ({ documents: fixture.documents }),
    sessionRecoveries: async () => fixture.recoveries,
    forgetSession: async (sessionId: string) => {
      fixture.forgotten.push(sessionId);
    },
  }),
}));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  fixture.forgotten = [];
});

const target = (sessionId: string) => ({
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId,
  copyGeneration: 3,
});
const summary = (patch: Partial<SessionDeletionSummary> = {}): SessionDeletionSummary => ({
  sessionId: 'session',
  revision: 4,
  title: 'Alpha',
  meeting: false,
  archived: false,
  runs: 2,
  messages: 3,
  unfinishedRunIds: [],
  generatedMedia: 1,
  inputImages: 0,
  handoffs: [
    {
      commandId: 'handoff_1',
      direction: 'outgoing',
      otherSessionId: 'other',
      otherTitle: 'Beta',
      otherDeleted: false,
    },
  ],
  checkpoints: 0,
  sourceCheckpoints: 0,
  revertibleIntegrations: 0,
  reviewDecisions: 0,
  reviewComments: 0,
  verifications: 0,
  copyGeneration: 3,
  workingCopy: {
    lossConfirmation: 'a'.repeat(64),
    sessionId: 'session',
    bindingId: 'binding',
    copyGeneration: 3,
    missing: false,
    git: { staged: 1, unstaged: 0, untracked: 2, unmerged: 0 },
    owners: [],
    draftComments: 0,
    uncertainWrites: 1,
    openRuns: [],
  },
  ...patch,
});

function copy() {
  const workingCopy = summary().workingCopy;
  if (!workingCopy) throw new Error('the fixture has a working copy');
  return workingCopy;
}

async function mount(preview: SessionDeletionSummary, remove = vi.fn(async () => undefined)) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const sendCommand = vi.fn(async () => ({ commandId: 'cmd_1' }));
  let current = preview;
  fixture.services = {
    promptStash: memoryPromptStash().stash,
    mode: 'server',
    workspaceId: 'host',
    workspaces: {},
    transport: { sendCommand },
    sessionDeletion: {
      preview: vi.fn(async () => current),
      delete: remove,
    },
  };
  const onDeleted = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SessionDeletionDialog
          open
          sessionId="session"
          projectId="project"
          onClose={() => {}}
          onDeleted={onDeleted}
        />
      </IntlProvider>,
    ),
  );
  const dialog = () => document.querySelector('[role="dialog"]');
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent === label,
    );
  return {
    dialog,
    button,
    sendCommand,
    onDeleted,
    remove,
    refresh: (next: SessionDeletionSummary) => {
      current = next;
    },
  };
}

const memories = [panelMemoryKey, dockMemoryKey, fileSourceKey];

it('identifies the deletion target and counts only its unsent attachments before cancellation', async () => {
  fixture.documents = {};
  fixture.recoveries = [];
  const attachment = createTextAttachment('pasted-text.txt', 'text/plain', 'Private paste');
  writeComposerDraft('session', { text: '', references: [], attachments: [attachment] });
  writeComposerDraft('other', { text: 'Another conversation', references: [] });
  const view = await mount(summary({ title: 'Release notes' }));
  const dialog = view.dialog()!;
  expect.soft(dialog.textContent).toContain('Release notes');
  expect.soft(dialog.textContent).toContain(messages.Sessions.deleteDraft);
  expect.soft(dialog.textContent).toContain('1 attachment');
  expect(dialog.textContent).not.toContain('Private paste');
  await act(async () => view.button(messages.Sessions.deleteKeep)?.click());
  expect(view.remove).not.toHaveBeenCalled();
  expect(readComposerDraft('session').attachments).toEqual([attachment]);
  expect(readComposerDraft('other').text).toBe('Another conversation');
});

it('requires a new confirmation whenever the target draft changes after preview', async () => {
  fixture.documents = {};
  fixture.recoveries = [];
  const view = await mount(summary());
  const confirm = () => {
    const button = view.button(messages.Sessions.deleteConfirm);
    assert(button && !button.disabled);
    return act(async () => button.click());
  };
  expect(view.dialog()?.textContent).not.toContain(messages.Sessions.deleteDraft);
  for (const text of ['First paste', 'Replacement']) {
    const attachment = createTextAttachment('notes.txt', 'text/plain', text);
    writeComposerDraft('session', { text: '', references: [], attachments: [attachment] });
    await confirm();
    expect(view.remove).not.toHaveBeenCalled();
    expect(view.dialog()?.querySelector('[role="alert"]')?.textContent).toContain('another tab');
    expect(view.dialog()?.textContent).toContain('1 attachment');
    expect(view.dialog()?.textContent).not.toContain(text);
    expect(readComposerDraft('session').attachments).toEqual([attachment]);
  }
  writeComposerDraft('session', { text: 'Unsent edit', references: [] });
  await confirm();
  expect(view.remove).not.toHaveBeenCalled();
  expect(view.dialog()?.textContent).toContain(messages.Sessions.deleteDraft);
  expect(view.dialog()?.textContent).not.toContain('1 attachment');
  writeComposerDraft('other', { text: 'Keep me', references: [] });
  const button = view.button(messages.Sessions.deleteConfirm);
  assert(button && !button.disabled);
  const repeated = new KeyboardEvent('keydown', {
    key: 'Enter',
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => button.dispatchEvent(repeated));
  expect(repeated.defaultPrevented).toBe(true);
  expect(view.remove).not.toHaveBeenCalled();
  await confirm();
  expect(view.remove).toHaveBeenCalledOnce();
  expect(view.onDeleted).toHaveBeenCalledOnce();
  expect(readComposerDraft('session').text).toBe('');
  expect(readComposerDraft('other').text).toBe('Keep me');
});

it('lists what this session would lose and waits while a run is unfinished', async () => {
  fixture.documents = {
    a: {
      target: target('session'),
      path: 'src/a.ts',
      dirty: true,
      saving: false,
      pendingSave: null,
    },
    b: { target: target('other'), path: 'src/b.ts', dirty: true, saving: false, pendingSave: null },
  };
  fixture.recoveries = [{ path: 'src/old.ts' }];
  localStorage.setItem('corral:session-draft:session', 'keep this');
  const view = await mount(
    summary({
      unfinishedRunIds: ['run_open'],
      workingCopy: { ...copy(), openRuns: ['run_open'] },
    }),
  );
  const text = view.dialog()?.textContent ?? '';
  expect(text).toContain('src/a.ts');
  expect(text).not.toContain('src/b.ts');
  expect(text).toContain('src/old.ts');
  expect(view.button(messages.Sessions.deleteConfirm)?.disabled).toBe(true);
  await act(async () => view.button(messages.Sessions.deleteStop)?.click());
  expect(view.sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      runId: 'run_open',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'User cancelled the run' },
    }),
  );
  view.refresh(summary());
  await act(async () => view.button(messages.Sessions.deleteStop)?.click());
  expect(view.button(messages.Sessions.deleteConfirm)?.disabled).toBe(false);
  for (const key of memories) {
    localStorage.setItem(key('session'), 'remove');
    localStorage.setItem(key('other'), 'keep');
  }
  updateTreeState('session', { query: 'filter' });
  await act(async () => view.button(messages.Sessions.deleteConfirm)?.click());
  for (const key of memories) {
    expect(localStorage.getItem(key('session'))).toBeNull();
    expect(localStorage.getItem(key('other'))).toBe('keep');
  }
  expect(treeState('session').query).toBe('');
  expect(view.remove).toHaveBeenCalledWith('session', {
    expectedRevision: 4,
    copyGeneration: 3,
    lossConfirmation: 'a'.repeat(64),
  });
  expect(view.onDeleted).toHaveBeenCalled();
  expect(localStorage.getItem('corral:session-draft:session')).toBeNull();
});

it('a copy still held cannot be deleted, and a stale revision is not success', async () => {
  fixture.documents = {};
  fixture.recoveries = [];
  const held = await mount(
    summary({
      workingCopy: {
        ...copy(),
        owners: [{ kind: 'user', id: 'op', state: 'active', writer: true, operation: 'task' }],
      },
    }),
  );
  expect(held.button(messages.Sessions.deleteConfirm)?.disabled).toBe(true);
  await cleanups.splice(0)[0]?.();
  const late = await mount(
    summary({ copyGeneration: null, workingCopy: null }),
    vi.fn(async () => {
      throw new ApiError(409, 'REVISION_CONFLICT', 'the session changed');
    }),
  );
  localStorage.setItem(panelMemoryKey('session'), 'open');
  await act(async () => late.button(messages.Sessions.deleteConfirm)?.click());
  expect(localStorage.getItem(panelMemoryKey('session'))).toBe('open');
  expect(late.onDeleted).not.toHaveBeenCalled();
  expect(late.remove).toHaveBeenCalledTimes(1);
  expect(late.dialog()?.querySelector('[role="alert"]')?.textContent).toContain('changed');
});

it('a repeated delete that is no longer found is done and clears this browser', async () => {
  fixture.documents = {};
  fixture.recoveries = [];
  localStorage.setItem('corral:session-draft:session', 'gone');
  const uncertain = (workspace: string, mode: string) =>
    `corral:submission:v1:${JSON.stringify(['server', workspace, 'project', 'session', mode])}`;
  sessionStorage.setItem(uncertain('host', 'live'), 'unconfirmed');
  sessionStorage.setItem(uncertain('host', 'mock'), 'unconfirmed');
  sessionStorage.setItem(uncertain('other', 'live'), 'stay');
  localStorage.setItem(dockMemoryKey('session'), 'open');
  localStorage.setItem('corral:meeting-handoff:session:decision_1', '{}');
  localStorage.setItem('corral:meeting-records:v1:session', '1');
  localStorage.setItem('corral:meeting-deferred:v1:session', '["g1"]');
  localStorage.setItem('corral:meeting-deferred:v1:other', '["g1"]');
  localStorage.setItem('corral:session-draft:other', 'stay');
  const view = await mount(
    summary({ copyGeneration: null, workingCopy: null }),
    vi.fn(async () => {
      throw new ApiError(404, 'TARGET_NOT_FOUND', 'no such session');
    }),
  );
  await act(async () => view.button(messages.Sessions.deleteConfirm)?.click());
  expect(view.onDeleted).toHaveBeenCalled();
  expect(localStorage.getItem(dockMemoryKey('session'))).toBeNull();
  expect(fixture.forgotten).toEqual(['session']);
  expect(localStorage.getItem('corral:session-draft:session')).toBeNull();
  expect(localStorage.getItem('corral:meeting-handoff:session:decision_1')).toBeNull();
  expect(localStorage.getItem('corral:meeting-records:v1:session')).toBeNull();
  expect(localStorage.getItem('corral:meeting-deferred:v1:session')).toBeNull();
  expect(localStorage.getItem('corral:meeting-deferred:v1:other')).toBe('["g1"]');
  expect(localStorage.getItem('corral:session-draft:other')).toBe('stay');
  expect(sessionStorage.getItem(uncertain('host', 'live'))).toBeNull();
  expect(sessionStorage.getItem(uncertain('host', 'mock'))).toBeNull();
  expect(sessionStorage.getItem(uncertain('other', 'live'))).toBe('stay');
});

it('warns that applied source folder changes and their restore points go with the session', async () => {
  fixture.documents = {};
  fixture.recoveries = [];
  const plain = await mount(summary());
  const quiet = plain.dialog()?.textContent ?? '';
  expect(quiet).not.toContain('source folder');
  expect(quiet).not.toContain('checkpoint');
  await cleanups.splice(0)[0]?.();
  const applied = await mount(
    summary({
      checkpoints: 4,
      sourceCheckpoints: 1,
      revertibleIntegrations: 2,
      reviewDecisions: 1,
      reviewComments: 2,
      verifications: 3,
    }),
  );
  const items = [
    ...(applied.dialog()?.querySelectorAll('[data-testid="session-deletion"] li') ?? []),
  ];
  const line = (text: string) => items.find((item) => item.textContent === text);
  expect(line('4 file checkpoints')).toBeTruthy();
  expect(line('3 review decisions and comments')).toBeTruthy();
  expect(line('3 check results')).toBeTruthy();
  const restore = items.find((item) => item.textContent?.includes('1 source folder checkpoint'));
  expect(restore?.className).toContain('text-warning');
  const revert = items.find((item) => item.textContent?.includes('applied to the source folder'));
  expect(revert?.textContent).toContain('2 times');
  expect(revert?.className).toContain('text-warning');
  expect(applied.dialog()?.textContent).toContain(messages.Sessions.deleteExplain);
});
