// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import { textAttachmentKey } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { createTextAttachment, emptyProjection } from '@corral/core';
import { Gate, linearCorral } from '@corral/testkit';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { setCommands } from '../../commandRegistry.ts';
import { beginAttachmentCapture, COMPOSER_ATTACH } from '../context/bridge.ts';
import { memoryPromptStash } from '../promptStash.testing.ts';
import { editRequest } from '../RefusalHelp.tsx';
import { Composer } from './Composer.tsx';

Element.prototype.getAnimations ??= () => [];

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  navigate: vi.fn(),
  mentionPins: [] as {
    id: string;
    kind: 'thread' | 'github_number';
    label: string;
    token: string;
    request: { kind: 'thread'; sessionId: string } | { kind: 'github_number'; number: number };
  }[],
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../router.tsx', () => ({ sessionRoute: {}, runRoute: {} }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#session">{children}</a>,
  useNavigate: () => fixture.navigate,
  useRouter: () => ({
    invalidate: vi.fn(async () => {}),
    state: { location: { href: '/sessions/session' } },
  }),
}));
vi.mock('../../pages/Workbench.tsx', () => ({
  useRemembered: (_key: string, initial: unknown) => useState(initial),
}));
vi.mock('../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/' }) }),
}));
vi.mock('../useModels.ts', () => ({
  useModelProfiles: () => null,
  useTeamRoles: () => [],
}));
const { stash: promptStash, control: stashControl } = memoryPromptStash();
vi.mock('../useMentionSearch.ts', () => ({
  useMentionSearch: () => async () => ({ items: [], unread: [], pins: fixture.mentionPins }),
}));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
  setCommands('composer', null);
  fixture.mentionPins = [];
  stashControl.refuse = false;
  await promptStash.removeSession('session');
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const session: WorkSession = {
  sessionId: 'session',
  projectId: 'project',
  corralId: 'team',
  auto: null,
  title: 'Session',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-10-21T00:00:00Z',
  updatedAt: '2026-10-21T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries: [],
};
const team = {
  corralId: 'team',
  projectId: 'project',
  name: 'Team',
  definitionRevision: 1,
  nodeCount: 1,
  updatedAt: '2026-10-21T00:00:00Z',
};
const active: RunSummary = {
  runId: 'run_live',
  status: 'running',
  corralId: 'team',
  projectId: 'project',
  sessionId: 'session',
  startedAt: '2026-10-21T00:00:00Z',
};

function projection() {
  const value = emptyProjection('run_live');
  value.mode = 'live';
  value.status = 'running';
  value.controlRevision = 7;
  value.executionOrder = ['exec_writer'];
  value.executions.exec_writer = {
    executionId: 'exec_writer',
    nodeId: 'writer',
    taskId: 'task_writer',
    attemptNo: 3,
    status: 'active',
  } as never;
  return value;
}

async function mount(
  running: RunSummary | null,
  snapshot = projection(),
  workspaces: Record<string, unknown> | null = null,
  readTeam = async () => ({ ...team, definition: linearCorral(['writer']) }),
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  const sendCommand = vi.fn(
    async (): Promise<{
      error: { code: string; reason: string; message: string } | null;
      status: string;
    }> => ({ error: null, status: 'accepted' }),
  );
  const runStore = createStore(() => ({
    runId: 'run_live',
    projection: snapshot,
    definition: linearCorral(['writer']),
    streamError: null,
    missingRunId: null,
    events: [],
    open: async () => {},
  }));
  fixture.services = {
    promptStash,
    repository: {
      getSession: vi.fn(async () => session),
      get: vi.fn(readTeam),
      updateSession: vi.fn(async () => ({ ok: true, session })),
    },
    transport: {
      sendCommand,
      getSnapshot: vi.fn(async () => ({ projection: snapshot, seq: 1 })),
      getRunDefinition: vi.fn(async () => linearCorral(['writer'])),
      listRuns: vi.fn(async () => []),
      startRun: vi.fn(async () => ({ runId: 'started', receipt: { error: null } })),
    },
    // The live run the composer reads its instruction targets from.
    runFor: () => runStore,
    retainRun: () => () => {},
    mode: 'server',
    live: true,
    workspaceId: 'host',
    workspaces,
    startAuto: vi.fn(),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <Composer
          session={session}
          team={team}
          corrals={[team]}
          runs={running ? [running] : []}
          active={running}
          queued={[]}
          onChange={() => {}}
          reference={null}
          onReferenceUsed={() => {}}
        />
      </IntlProvider>,
    ),
  );
  return { container, sendCommand };
}

async function chooseCompact(container: HTMLElement) {
  const input = container.querySelector('textarea');
  expect(input).not.toBeNull();
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, '/');
    input?.setSelectionRange(1, 1);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const option = [...document.querySelectorAll('[role="option"]')].find((node) =>
    node.textContent?.includes('/compact'),
  );
  expect(option, document.body.textContent ?? '').toBeDefined();
  await act(async () => {
    option?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
}

it('/compact sends compact_context for the live execution', async () => {
  const { container, sendCommand } = await mount(active);
  await chooseCompact(container);
  expect(sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'compact_context',
      runId: 'run_live',
      expectedControlRevision: 7,
      payload: { executionId: 'exec_writer', attemptNo: 3 },
    }),
  );
});

it('/compact says why and sends nothing when no execution is running', async () => {
  const { container, sendCommand } = await mount(null);
  await chooseCompact(container);
  expect(sendCommand).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Send a request, then compact while it’s running.');
});

it.each([
  ['TARGET_TERMINAL', 'compact_idle', 'Send a request, then compact while it’s running.'],
  ['TARGET_TERMINAL', 'stale_attempt', 'The run changed. Try again.'],
  ['STALE_CONTROL_REVISION', 'stale_revision', 'The run changed. Try again.'],
  ['CAPABILITY_DENIED', 'compact_unavailable', 'This run does not support compaction.'],
  ['CAPABILITY_DENIED', 'compact_pending', 'Compaction is already pending.'],
])('shows the compact refusal %s / %s in the existing alert', async (code, reason, line) => {
  const { container, sendCommand } = await mount(active);
  sendCommand.mockResolvedValueOnce({ error: { code, reason, message: code }, status: 'refused' });
  await chooseCompact(container);
  expect(
    [...container.querySelectorAll('[role="alert"]')]
      .map((alert) => alert.textContent)
      .filter(Boolean),
  ).toEqual([line]);
});

async function enter(container: HTMLElement, text: string) {
  const input = container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text);
    input?.setSelectionRange(text.length, text.length);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  return input;
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

const stashed = () => promptStash.entries('session');

it('/stash keeps several lines as one prompt and never sends them', async () => {
  const { container } = await mount(null);
  const input = await enter(container, '/stash first line\nsecond line');
  expect(stashed().map((entry) => entry.text)).toEqual(['first line\nsecond line']);
  expect(input?.value).toBe('');
  const services = fixture.services as { transport: { startRun: ReturnType<typeof vi.fn> } };
  expect(services.transport.startRun).not.toHaveBeenCalled();
});

it('a bare /stash keeps nothing and leaves the text in place', async () => {
  const { container } = await mount(null);
  const input = await enter(container, '/stash');
  expect(stashed()).toEqual([]);
  expect(input?.value).toBe('/stash');
  expect(document.body.textContent).toContain('There is no text to stash.');
});

it('/aside over several lines is never sent as a request, even when it cannot run', async () => {
  const { container } = await mount(null);
  const input = await enter(container, '/aside why\nand how?');
  const services = fixture.services as { transport: { startRun: ReturnType<typeof vi.fn> } };
  expect(services.transport.startRun).not.toHaveBeenCalled();
  expect(input?.value).toBe('/aside why\nand how?');
  expect(document.body.textContent).toContain('An aside needs a server connection.');
});

it('a pull request that cannot be pinned takes back only the token it placed, and nothing sends while it pins', async () => {
  let refuse: (error: Error) => void = () => {};
  const pinContext = vi.fn(
    () =>
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
  );
  const { container } = await mount(null, projection(), { pinContext });
  const input = container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'notes #12 see #12',
    );
    input?.setSelectionRange(17, 17);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(pinContext).toHaveBeenCalledTimes(1);
  expect(input?.value).toBe('notes #12 see #12 ');
  const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
  expect(send?.disabled).toBe(true);
  await act(async () => refuse(new Error('offline')));
  expect(input?.value).toBe('notes #12 see ');
  expect(document.body.textContent).toContain(messages.Composer.pin.failed);
});

it('stashing keeps the token of a pinned pull request beside its attachment', async () => {
  const attachment = createTextAttachment('PR-12.md', 'text/markdown', '# Pull request #12', {
    kind: 'pull_request',
    repository: 'owner/repo',
    number: 12,
    headSha: 'a'.repeat(40),
    baseRefName: 'main',
    observedAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  const pinContext = vi.fn(async () => ({ attachment }));
  const { container } = await mount(null, projection(), { pinContext });
  const input = container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see #12',
    );
    input?.setSelectionRange(7, 7);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(pinContext).toHaveBeenCalledTimes(1);
  await enter(container, '/stash see #12 now');
  expect(stashed().map((entry) => entry.text)).toEqual(['see now']);
  expect(input?.value).toBe('#12 ');
});

it('deleting the pending duplicate token ignores late success and leaves the remaining literal intact on late failure', async () => {
  const prAttachment = createTextAttachment('PR-12.md', 'text/markdown', '# Pull request #12', {
    kind: 'pull_request',
    repository: 'owner/repo',
    number: 12,
    headSha: 'a'.repeat(40),
    baseRefName: 'main',
    observedAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  for (const outcome of ['resolve', 'reject'] as const) {
    let settle: () => void = () => {};
    const pinContext = vi.fn(
      () =>
        new Promise<{ attachment: typeof prAttachment }>((resolve, reject) => {
          settle = () =>
            outcome === 'resolve'
              ? resolve({ attachment: prAttachment })
              : reject(new Error('offline'));
        }),
    );
    const { container } = await mount(null, projection(), { pinContext });
    const input = container.querySelector('textarea');
    await act(async () => {
      input?.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        input,
        '#12 #12',
      );
      input?.setSelectionRange(3, 3);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    await act(async () => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(input?.value).toBe('#12  #12');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        input,
        '#12',
      );
      input?.setSelectionRange(0, 0);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => settle());
    expect(input?.value).toBe('#12');
    expect(container.textContent).not.toContain('PR-12.md');
  }
});

it('rolls back a pending pin token if all attachment slots fill during its lookup', async () => {
  const prAttachment = createTextAttachment('PR-12.md', 'text/markdown', '# Pull request #12', {
    kind: 'pull_request',
    repository: 'owner/repo',
    number: 12,
    headSha: 'a'.repeat(40),
    baseRefName: 'main',
    observedAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  let resolvePin: (value: { attachment: typeof prAttachment }) => void = () => {};
  const pinContext = vi.fn(
    () =>
      new Promise<{ attachment: typeof prAttachment }>((resolve) => {
        resolvePin = resolve;
      }),
  );
  const { container } = await mount(null, projection(), { pinContext });
  const input = container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see #12',
    );
    input?.setSelectionRange(7, 7);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(input?.value).toBe('see #12 ');
  await act(async () => {
    const hostId = (fixture.services as { workspaceId: string }).workspaceId;
    for (let i = 0; i < 5; i += 1) {
      window.dispatchEvent(
        new CustomEvent(COMPOSER_ATTACH, {
          detail: {
            capture: beginAttachmentCapture({ hostId, projectId: 'project', sessionId: 'session' }),
            attachment: createTextAttachment(`file-${i}.txt`, 'text/plain', `content-${i}`),
            quiet: true,
          },
        }),
      );
    }
  });
  await act(async () => resolvePin({ attachment: prAttachment }));
  expect(input?.value).toBe('see ');
  expect(container.textContent).not.toContain('PR-12.md');
  expect(document.body.textContent).toContain(messages.Composer.pin.full);
});

it('keeps the PR token after attachment replacement and preserves an extra literal #12 when stashing', async () => {
  const first = createTextAttachment('PR-12.md', 'text/markdown', '# Pull request #12 v1', {
    kind: 'pull_request',
    repository: 'owner/repo',
    number: 12,
    headSha: 'a'.repeat(40),
    baseRefName: 'main',
    observedAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  const second = createTextAttachment('PR-12.md', 'text/markdown', '# Pull request #12 v2', {
    kind: 'pull_request',
    repository: 'owner/repo',
    number: 12,
    headSha: 'b'.repeat(40),
    baseRefName: 'main',
    observedAt: '2026-12-07T01:00:00.000Z',
    truncated: false,
  });
  const pinContext = vi
    .fn()
    .mockResolvedValueOnce({ attachment: first })
    .mockResolvedValueOnce({ attachment: second });
  const { container } = await mount(null, projection(), { pinContext });
  const input = container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see #12',
    );
    input?.setSelectionRange(7, 7);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  const replace = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === messages.Context.replaceCapture,
  );
  await act(async () => {
    replace?.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  const confirm = [
    ...(document.body.querySelector('[role=dialog]')?.querySelectorAll('button') ?? []),
  ].find((button) => button.textContent?.trim() === messages.Context.confirmReplacement);
  expect(confirm).toBeDefined();
  await act(async () => {
    confirm?.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(pinContext).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('# Pull request #12 v2');
  await enter(container, '/stash see #12 now and #12');
  expect(stashed().map((entry) => entry.text)).toEqual(['see now and #12']);
  expect(input?.value).toBe('#12 ');
});

it('rolls back a pending pin token when the fifth capture and pin resolve in the same tick before re-render', async () => {
  const prAttachment = createTextAttachment('PR-12.md', 'text/markdown', '# Pull request #12', {
    kind: 'pull_request',
    repository: 'owner/repo',
    number: 12,
    headSha: 'a'.repeat(40),
    baseRefName: 'main',
    observedAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  let resolvePin: (value: { attachment: typeof prAttachment }) => void = () => {};
  const pinContext = vi.fn(
    () =>
      new Promise<{ attachment: typeof prAttachment }>((resolve) => {
        resolvePin = resolve;
      }),
  );
  const { container } = await mount(null, projection(), { pinContext });
  const hostId = (fixture.services as { workspaceId: string }).workspaceId;
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      window.dispatchEvent(
        new CustomEvent(COMPOSER_ATTACH, {
          detail: {
            capture: beginAttachmentCapture({ hostId, projectId: 'project', sessionId: 'session' }),
            attachment: createTextAttachment(`file-${i}.txt`, 'text/plain', `content-${i}`),
            quiet: true,
          },
        }),
      );
    }
  });
  const input = container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see #12',
    );
    input?.setSelectionRange(7, 7);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(input?.value).toBe('see #12 ');
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent(COMPOSER_ATTACH, {
        detail: {
          capture: beginAttachmentCapture({ hostId, projectId: 'project', sessionId: 'session' }),
          attachment: createTextAttachment('file-4.txt', 'text/plain', 'content-4'),
          quiet: true,
        },
      }),
    );
    resolvePin({ attachment: prAttachment });
  });
  expect(input?.value).toBe('see ');
  expect(container.textContent).not.toContain('PR-12.md');
  expect(document.body.textContent).toContain(messages.Composer.pin.full);
});

it('keeps the original thread pin token on /stash after renaming, replacing, and reopening the draft', async () => {
  const first = createTextAttachment('Roadmap.md', 'text/markdown', '# Roadmap', {
    kind: 'thread',
    projectId: 'project',
    sessionId: 'sess_roadmap',
    revision: 1,
    throughEntryId: null,
    throughRunId: null,
    turns: 0,
    snapshotAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  const renamed = createTextAttachment('Plan.md', 'text/markdown', '# Plan', {
    kind: 'thread',
    projectId: 'project',
    sessionId: 'sess_roadmap',
    revision: 2,
    throughEntryId: null,
    throughRunId: null,
    turns: 0,
    snapshotAt: '2026-12-07T01:00:00.000Z',
    truncated: false,
  });
  fixture.mentionPins = [
    {
      id: 'thread:sess_roadmap',
      kind: 'thread',
      label: 'Roadmap',
      token: '@Roadmap',
      request: { kind: 'thread', sessionId: 'sess_roadmap' },
    },
  ];
  const pinContext = vi
    .fn()
    .mockResolvedValueOnce({ attachment: first })
    .mockResolvedValueOnce({ attachment: renamed });
  const firstMount = await mount(null, projection(), { pinContext });
  const input = firstMount.container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see @Road',
    );
    input?.setSelectionRange(9, 9);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(input?.value).toBe('see @Roadmap ');
  const replace = [...firstMount.container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === messages.Context.replaceCapture,
  );
  await act(async () => {
    replace?.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  const confirm = [
    ...(document.body.querySelector('[role=dialog]')?.querySelectorAll('button') ?? []),
  ].find((button) => button.textContent?.trim() === messages.Context.confirmReplacement);
  await act(async () => {
    confirm?.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(firstMount.container.textContent).toContain('Plan.md');
  await disposals.pop()?.();
  const reopened = await mount(null, projection(), { pinContext });
  const reopenedInput = await enter(reopened.container, '/stash see @Roadmap now');
  expect(stashed().map((entry) => entry.text)).toEqual(['see now']);
  expect(reopenedInput?.value).toBe('@Roadmap ');
});

const option = (label: string) =>
  vi.waitFor(
    () => {
      const rows = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
      if (!rows.some((row) => row.textContent?.includes(label))) throw new Error(`no ${label} row`);
    },
    { timeout: 10_000 },
  );

it('keeps both pin tokens on /stash when the same thread was pinned before and after a rename', async () => {
  const first = createTextAttachment('Roadmap.md', 'text/markdown', '# Roadmap', {
    kind: 'thread',
    projectId: 'project',
    sessionId: 'sess_roadmap',
    revision: 1,
    throughEntryId: null,
    throughRunId: null,
    turns: 0,
    snapshotAt: '2026-12-07T00:00:00.000Z',
    truncated: false,
  });
  const second = createTextAttachment('Plan.md', 'text/markdown', '# Plan', {
    kind: 'thread',
    projectId: 'project',
    sessionId: 'sess_roadmap',
    revision: 2,
    throughEntryId: null,
    throughRunId: null,
    turns: 0,
    snapshotAt: '2026-12-07T01:00:00.000Z',
    truncated: false,
  });
  fixture.mentionPins = [
    {
      id: 'thread:sess_roadmap',
      kind: 'thread',
      label: 'Roadmap',
      token: '@Roadmap',
      request: { kind: 'thread', sessionId: 'sess_roadmap' },
    },
  ];
  const pinContext = vi
    .fn()
    .mockResolvedValueOnce({ attachment: first })
    .mockResolvedValueOnce({ attachment: second });
  const firstMount = await mount(null, projection(), { pinContext });
  const input = firstMount.container.querySelector('textarea');
  await act(async () => {
    input?.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see @Road',
    );
    input?.setSelectionRange(9, 9);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await option('Roadmap');
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  fixture.mentionPins = [
    {
      id: 'thread:sess_roadmap',
      kind: 'thread',
      label: 'Plan',
      token: '@Plan',
      request: { kind: 'thread', sessionId: 'sess_roadmap' },
    },
  ];
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      'see @Roadmap @Pl',
    );
    input?.setSelectionRange(16, 16);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await option('Plan');
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(input?.value).toBe('see @Roadmap @Plan ');
  await disposals.pop()?.();
  const reopened = await mount(null, projection(), { pinContext });
  const reopenedInput = await enter(reopened.container, '/stash see @Roadmap @Plan now');
  expect(stashed().map((entry) => entry.text)).toEqual(['see now']);
  expect(reopenedInput?.value).toBe('@Roadmap @Plan ');
});

it('migrates legacy session-id keyed pinTokens when reopening a saved draft before /stash', async () => {
  const renamed = createTextAttachment('Plan.md', 'text/markdown', '# Plan', {
    kind: 'thread',
    projectId: 'project',
    sessionId: 'sess_roadmap',
    revision: 2,
    throughEntryId: null,
    throughRunId: null,
    turns: 0,
    snapshotAt: '2026-12-07T01:00:00.000Z',
    truncated: false,
  });
  window.localStorage.setItem(
    'corral:session-draft:session',
    JSON.stringify({
      v: 2,
      text: 'see @Roadmap now',
      intent: null,
      target: null,
      targetLabel: null,
      references: [],
      attachments: [renamed],
      pinTokens: { sess_roadmap: '@Roadmap' },
    }),
  );
  const reopened = await mount(null, projection(), { pinContext: vi.fn() });
  const reopenedInput = await enter(reopened.container, '/stash see @Roadmap now');
  expect(stashed().map((entry) => entry.text)).toEqual(['see now']);
  expect(reopenedInput?.value).toBe('@Roadmap ');
});

describe('a GitHub number that cannot be pinned says why in one line (transparent-context.md)', () => {
  const refusals = [
    [new ApiError(404, 'TARGET_NOT_FOUND', 'missing'), 'missing'],
    [new ApiError(403, 'CAPABILITY_DENIED', 'denied', { reason: 'rate_limited' }), 'rate_limited'],
    [new ApiError(403, 'CAPABILITY_DENIED', 'denied', { reason: 'timeout' }), 'timeout'],
    [
      new ApiError(403, 'CAPABILITY_DENIED', 'denied', { reason: 'gh_signed_out' }),
      'gh_signed_out',
    ],
  ] as const;
  for (const [failure, reason] of refusals)
    it(`${reason}: its own sentence, never the not-found one unless it is`, async () => {
      const pinContext = vi.fn(async () => {
        throw failure;
      });
      const { container } = await mount(null, projection(), { pinContext });
      const input = container.querySelector('textarea');
      await act(async () => {
        input?.focus();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
          input,
          'see #42',
        );
        input?.setSelectionRange(7, 7);
        input?.dispatchEvent(new Event('input', { bubbles: true }));
        await option('#42');
      });
      expect(pinContext).not.toHaveBeenCalled();
      await act(async () => {
        input?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        );
      });
      expect(pinContext).toHaveBeenCalledWith('session', { kind: 'github_number', number: 42 });
      expect(input?.value).toBe('see ');
      const said = messages.Composer.pin.github[reason]
        .replace('{number}', '42')
        .replace('{command}', 'gh auth login');
      expect(document.body.textContent).toContain(said);
      if (reason !== 'missing')
        expect(document.body.textContent).not.toContain(
          messages.Composer.pin.github.missing.replace('{number}', '42'),
        );
    });
});

describe('the stash keeps whole drafts (transparent-context.md "프롬프트 보관함")', () => {
  const thread = createTextAttachment('Other.md', 'text/markdown', 'the other turns', {
    kind: 'thread',
    projectId: 'project',
    sessionId: 'other',
    revision: 3,
    throughEntryId: null,
    throughRunId: 'run_other',
    turns: 2,
    snapshotAt: '2026-12-01T00:00:00.000Z',
    truncated: false,
  });
  const note = (index: number) =>
    createTextAttachment(`note-${index}.txt`, 'text/plain', `note ${index}`);
  const seedDraft = (draft: Record<string, unknown>) =>
    window.localStorage.setItem(
      'corral:session-draft:session',
      JSON.stringify({
        v: 2,
        intent: null,
        target: null,
        targetLabel: null,
        references: [],
        ...draft,
      }),
    );
  const seedEntry = (draft: Partial<Parameters<typeof promptStash.stash>[1]>) =>
    promptStash.stash('session', {
      text: '',
      textAttachments: [],
      pinTokens: {},
      images: [],
      ...draft,
    });
  async function openStash(container: HTMLElement) {
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-slot="prompt-stash"]')?.click();
    });
    await settle();
  }
  async function press(label: string) {
    const button = [...document.body.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === label,
    );
    expect(button, document.body.textContent ?? '').toBeDefined();
    await act(async () => button?.click());
    await settle();
  }

  it('keeps the draft when the store refuses, and clears it only after the stash is written', async () => {
    seedDraft({
      text: 'look at @Other ',
      attachments: [thread],
      pinTokens: { [textAttachmentKey(thread)]: '@Other' },
    });
    await seedEntry({ text: 'older' });
    const { container } = await mount(null);
    const input = container.querySelector('textarea');
    stashControl.refuse = true;
    await openStash(container);
    await press(messages.Composer.stash.save);
    expect(input?.value).toBe('look at @Other ');
    expect(container.textContent).toContain('Other.md');
    expect(document.body.textContent).toContain(messages.Composer.stash.unavailable);
    expect(stashed()).toHaveLength(1);
    stashControl.refuse = false;
    await openStash(container);
    await press(messages.Composer.stash.save);
    expect(input?.value).toBe('');
    expect(container.textContent).not.toContain('Other.md');
    const [entry] = stashed();
    expect(entry?.text).toBe('look at @Other');
    expect(entry?.textAttachments).toEqual([thread]);
    expect(entry?.pinTokens).toEqual({ [textAttachmentKey(thread)]: '@Other' });
  });

  it('takes nothing out when another window changed the draft since, and says so', async () => {
    seedDraft({ text: 'mine' });
    await seedEntry({ text: 'kept' });
    const { container } = await mount(null);
    const theirs = JSON.stringify({
      v: 2,
      text: 'theirs',
      intent: null,
      target: null,
      targetLabel: null,
      references: [],
    });
    window.localStorage.setItem('corral:session-draft-revision:session', 'another-window');
    window.localStorage.setItem('corral:session-draft:session', theirs);
    await openStash(container);
    await press(messages.Composer.stash.restore);
    expect(window.localStorage.getItem('corral:session-draft:session')).toBe(theirs);
    expect(container.querySelector('textarea')?.value).toBe('mine');
    expect(stashed()).toHaveLength(1);
    expect(document.body.textContent).toContain(messages.Composer.stash.restoreChanged);
  });

  it('a restored conversation reference is checked against its source', async () => {
    await seedEntry({
      text: 'later @Other',
      textAttachments: [thread],
      pinTokens: { [textAttachmentKey(thread)]: '@Other' },
    });
    const { container } = await mount(null);
    await openStash(container);
    await press(messages.Composer.stash.restore);
    expect(container.querySelector('textarea')?.value).toBe('later @Other');
    expect(stashed()).toEqual([]);
    await vi.waitFor(() => expect(container.textContent).toContain(messages.Context.stale), {
      timeout: 10_000,
    });
  });

  it('refuses a restore that would pass five text attachments and changes nothing', async () => {
    seedDraft({ text: 'now', attachments: [1, 2, 3, 4].map(note) });
    await seedEntry({ text: 'later', textAttachments: [note(5), note(6)] });
    const { container } = await mount(null);
    await openStash(container);
    await press(messages.Composer.stash.restore);
    expect(document.body.textContent).toContain(
      'Restoring would pass 5 text attachments. Remove some from the input, then restore.',
    );
    expect(container.querySelector('textarea')?.value).toBe('now');
    expect(container.textContent).not.toContain('note-5.txt');
    expect(stashed()).toHaveLength(1);
  });

  it('/stash keeps only the text and leaves the attachments in the input', async () => {
    seedDraft({ text: '', attachments: [note(1)] });
    const { container } = await mount(null);
    const input = await enter(container, '/stash just the words');
    expect(stashed().map((entry) => [entry.text, entry.textAttachments.length])).toEqual([
      ['just the words', 0],
    ]);
    expect(input?.value).toBe('');
    expect(container.textContent).toContain('note-1.txt');
    expect(document.body.textContent).toContain(messages.Composer.stash.keptAttachments);
  });
});

async function typeOnly(container: HTMLElement, text: string) {
  const input = container.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text);
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

async function pressStash(input: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 's',
    code: 'KeyS',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => {
    input.dispatchEvent(event);
  });
  await settle();
  return event;
}

const keep = async (text: string) => {
  await promptStash.stash('session', { text, textAttachments: [], pinTokens: {}, images: [] });
  await new Promise((resolve) => setTimeout(resolve, 5));
};

describe('Mod+S in the composer', () => {
  it('stashes the draft and keeps the browser from saving the page', async () => {
    const { container } = await mount(null);
    const input = await typeOnly(container, 'keep this for later');
    const event = await pressStash(input);
    expect(event.defaultPrevented).toBe(true);
    expect(stashed().map((entry) => entry.text)).toEqual(['keep this for later']);
    expect(input.value).toBe('');
  });

  it('does nothing while a word is being composed, and nothing on a held key or another chord', async () => {
    const { container } = await mount(null);
    const input = await typeOnly(container, '한글');
    const composing = await pressStash(input, { isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    const held = await pressStash(input, { repeat: true });
    expect(held.defaultPrevented).toBe(true);
    const shifted = await pressStash(input, { shiftKey: true });
    expect(shifted.defaultPrevented).toBe(false);
    expect(stashed()).toEqual([]);
    expect(input.value).toBe('한글');
  });

  const otherWindowWrites = (text: string) => {
    const theirs = JSON.stringify({
      v: 2,
      text,
      intent: null,
      target: null,
      targetLabel: null,
      references: [],
    });
    window.localStorage.setItem('corral:session-draft-revision:session', 'another-window');
    window.localStorage.setItem('corral:session-draft:session', theirs);
    return theirs;
  };

  it('stashes nothing when another window wrote the draft since, and keeps both drafts', async () => {
    const { container } = await mount(null);
    const input = await typeOnly(container, 'older here');
    const theirs = otherWindowWrites('newer there');
    await pressStash(input);
    expect(stashed()).toEqual([]);
    expect(window.localStorage.getItem('corral:session-draft:session')).toBe(theirs);
    expect(input.value).toBe('older here');
    expect(document.body.textContent).toContain(messages.Composer.stash.changed);
  });

  it('keeps the input and the other window’s draft when it changes while stashing', async () => {
    const { container } = await mount(null);
    const input = await typeOnly(container, 'older here');
    const store = promptStash.stash.bind(promptStash);
    let theirs = '';
    vi.spyOn(promptStash, 'stash').mockImplementationOnce(async (...args) => {
      theirs = otherWindowWrites('newer there');
      return store(...args);
    });
    await pressStash(input);
    expect(stashed().map((entry) => entry.text)).toEqual(['older here']);
    expect(window.localStorage.getItem('corral:session-draft:session')).toBe(theirs);
    expect(input.value).toBe('older here');
    expect(document.body.textContent).toContain(messages.Composer.stash.changedWhileStashing);
  });

  it('preserves a concurrent post-stash draft through a late role lookup until the person edits', async () => {
    const roleLookup = new Gate();
    const { container } = await mount(null, projection(), null, async () => {
      await roleLookup.wait();
      return { ...team, definition: linearCorral(['writer']) };
    });
    const input = container.querySelector('textarea') as HTMLTextAreaElement;
    const text = '@"writer" revise this';
    await act(async () => {
      editRequest(text, { references: [{ kind: 'role', roleId: 'writer_role' }] });
    });
    expect(input.value).toBe(text);
    const focus = HTMLTextAreaElement.prototype.focus;
    let theirs: string | undefined;
    const hook = vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementation(function (
      this: HTMLTextAreaElement,
    ) {
      theirs ??= otherWindowWrites('typed after the check');
      focus.call(this);
    });
    try {
      await pressStash(input);
    } finally {
      hook.mockRestore();
    }
    expect(stashed().map((entry) => entry.text)).toEqual([text]);
    expect(input.value).toBe('');
    expect(theirs).toBeDefined();
    const storedDraft = () => window.localStorage.getItem('corral:session-draft:session');
    expect(storedDraft()).toBe(theirs);
    await act(async () => roleLookup.open());
    expect(storedDraft()).toBe(theirs);
    expect(container.textContent).toContain(messages.Composer.stash.changedAfterStashing);
    await typeOnly(container, 'my next edit');
    expect(JSON.parse(storedDraft()!).text).toBe('my next edit');
  });

  it('brings the one stashed draft back into an empty box', async () => {
    await keep('only one');
    const { container } = await mount(null);
    const input = container.querySelector('textarea') as HTMLTextAreaElement;
    input.focus();
    await pressStash(input);
    expect(input.value).toBe('only one');
    expect(stashed()).toEqual([]);
  });

  it('reads current IndexedDB entries on Mod+S before deciding whether to restore directly or open the picker', async () => {
    await keep('cached entry');
    const { container } = await mount(null);
    const refresh = vi.spyOn(promptStash, 'refresh').mockImplementationOnce(async () => [
      {
        sessionId: 'session',
        id: 'other-window',
        text: 'from second window',
        textAttachments: [],
        pinTokens: {},
        images: [],
        createdAt: '2026-12-08T09:00:00.000Z',
      },
      ...stashed(),
    ]);
    const input = container.querySelector('textarea') as HTMLTextAreaElement;
    input.focus();
    await pressStash(input);
    expect(refresh).toHaveBeenCalledWith('session');
    expect(input.value).toBe('');
    expect(stashed()).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('opens the stash on the newest draft when several are kept', async () => {
    await keep('older draft');
    await keep('newer draft');
    const { container } = await mount(null);
    const input = container.querySelector('textarea') as HTMLTextAreaElement;
    input.focus();
    await pressStash(input);
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Restore “newer draft”');
    expect(input.value).toBe('');
    expect(stashed()).toHaveLength(2);
  });

  it('names its key beside the + menu’s stash item', async () => {
    const { container } = await mount(null);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Attachments"]')?.click(),
    );
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((node) =>
      node.textContent?.includes('Stash this draft'),
    );
    expect(item?.querySelector('[data-slot="menu-shortcut"]')?.textContent).toBe('Ctrl+S');
  });
});
