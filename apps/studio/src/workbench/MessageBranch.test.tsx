// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { MessageBranch } from './MessageBranch.tsx';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  navigate: vi.fn(async () => {}),
}));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../projects.ts', () => ({ projectsChanged: () => {} }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => fixture.navigate,
  useRouter: () => ({ invalidate: async () => {} }),
}));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const LONG = `${'Make the order list faster and keep every column. '.repeat(4)}\nIt takes two seconds.`;

async function mount(
  kind: 'checkpoint' | 'context_only' | 'refused',
  request = 'Make the order list faster.\nIt takes two seconds.',
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const branchPreview = vi.fn(async (point: { contextOnly?: boolean }) => {
    if (kind === 'refused') throw new Error('the model changed');
    return {
      hash: point.contextOnly ? 'hash_now' : 'hash_then',
      kind: point.contextOnly ? 'context_only' : kind,
    };
  });
  const branchMessage = vi.fn(async () => ({
    runId: 'run_again',
    sessionId: 'session_branch',
    receipt: {},
  }));
  fixture.services = { mode: 'server', workspaces: { branchPreview, branchMessage } };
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
        <MessageBranch runId="run_origin" request={request} disabled={false} />
      </IntlProvider>,
    ),
  );
  const open = async () => {
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          `button[aria-label="${messages.MessageBranch.requestOpen}"]`,
        )
        ?.click(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  };
  const row = (rows: HTMLElement[], name: string) =>
    rows.find((item) => item.textContent?.startsWith(name));
  return { open, row, branchPreview, branchMessage };
}

it('runs a request again with the files from then in a branch conversation named after it, and goes there', async () => {
  const view = await mount('checkpoint');
  const rows = await view.open();
  const then = view.row(rows, messages.MessageBranch.then.label);
  expect(then?.getAttribute('aria-disabled')).not.toBe('true');
  expect(then?.textContent).toContain(messages.MessageBranch.then.detail);
  await act(async () => then?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(view.branchMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      sourceRunId: 'run_origin',
      requestStart: true,
      contextOnly: false,
      expectedHash: 'hash_then',
      title: 'Again: Make the order list faster.',
    }),
  );
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/sessions/$sessionId',
    params: { sessionId: 'session_branch' },
    search: { panel: 'run', run: 'run_again', view: 'run' },
  });
});

it('says why the files from then are closed when the run kept no file record, and still runs without them', async () => {
  const view = await mount('context_only');
  const rows = await view.open();
  const then = view.row(rows, messages.MessageBranch.then.label);
  expect(then?.getAttribute('aria-disabled')).toBe('true');
  expect(then?.textContent).toContain(messages.MessageBranch.then.none);
  await act(async () => then?.click());
  expect(view.branchMessage).not.toHaveBeenCalled();
  await act(async () => view.row(rows, messages.MessageBranch.now.label)?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(view.branchMessage).toHaveBeenCalledWith(
    expect.objectContaining({ contextOnly: true, expectedHash: 'hash_now' }),
  );
});

it('closes both ways with their own reason when the request can no longer be run as it was', async () => {
  const view = await mount('refused');
  const rows = await view.open();
  for (const name of [messages.MessageBranch.then.label, messages.MessageBranch.now.label]) {
    const item = view.row(rows, name);
    expect(item?.getAttribute('aria-disabled')).toBe('true');
    expect(item?.textContent).toContain(messages.MessageBranch.unavailable);
    expect(item?.textContent).not.toContain(messages.MessageBranch.then.none);
  }
});

it('shortens a long first line in the title', async () => {
  const view = await mount('checkpoint', LONG);
  const rows = await view.open();
  await act(async () => view.row(rows, messages.MessageBranch.then.label)?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const [sent] = view.branchMessage.mock.calls[0] as unknown as [{ title: string }];
  expect(sent.title).toBe('Again: Make the order list faster and keep every column…');
});

it('sends the same command again after a lost answer, and a new one after a refusal', async () => {
  const view = await mount('checkpoint');
  const then = () =>
    view.row(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')],
      messages.MessageBranch.then.label,
    );
  const click = async () => {
    const before = view.branchMessage.mock.calls.length;
    await vi.waitFor(
      () => {
        expect(then()).toBeDefined();
        expect(then()?.getAttribute('aria-disabled')).not.toBe('true');
      },
      { timeout: 10_000 },
    );
    await act(async () => then()?.click());
    await vi.waitFor(() => expect(view.branchMessage.mock.calls).toHaveLength(before + 1), {
      timeout: 10_000,
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  const alerted = (text: string) =>
    vi.waitFor(
      () => expect(document.querySelector('[role="alert"]')?.textContent).toContain(text),
      { timeout: 10_000 },
    );
  const sent = () =>
    (view.branchMessage.mock.calls as unknown as [{ commandId: string }][]).map(
      ([request]) => request.commandId,
    );
  view.branchMessage.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await view.open();
  await click();
  await alerted(messages.Compare.launchUnconfirmed);
  view.branchMessage.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'the files changed'),
  );
  await click();
  await alerted(messages.MessageBranch.refused.REVISION_CONFLICT);
  await click();
  const [lost, retried, fresh] = sent();
  expect(retried).toBe(lost);
  expect(fresh).not.toBe(retried);
  view.branchMessage.mockRejectedValueOnce(
    new ApiError(503, 'STORAGE_UNAVAILABLE', 'the branch started but its entry could not be saved'),
  );
  await click();
  await alerted(messages.Compare.launchUnconfirmed);
  await click();
  const [started, resent] = sent().slice(3);
  expect(started).toBeDefined();
  expect(resent).toBe(started);
}, 60_000);

it('does not pull the person back when they moved to another place while the run was starting', async () => {
  const view = await mount('checkpoint');
  let answer: (value: { runId: string; sessionId: string; receipt: object }) => void = () => {};
  view.branchMessage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const rows = await view.open();
  await act(async () => view.row(rows, messages.MessageBranch.then.label)?.click());
  const before = globalThis.location.pathname;
  globalThis.history.pushState({}, '', '/sessions/elsewhere');
  await act(async () => {
    answer({ runId: 'run_again', sessionId: 'session_branch', receipt: {} });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  globalThis.history.pushState({}, '', before);
  expect(view.branchMessage).toHaveBeenCalledTimes(1);
  expect(fixture.navigate).not.toHaveBeenCalled();
});

it('waits for the branch setup owner and resends the same request when setup finishes', async () => {
  const view = await mount('checkpoint');
  view.branchMessage.mockRejectedValueOnce(
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'held', {
      owner: {
        kind: 'operation',
        operationKind: 'setup',
        state: 'active',
        id: 'setup',
        sessionId: 'child',
      },
    }),
  );
  const rows = await view.open();
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await act(async () => view.row(rows, messages.MessageBranch.then.label)?.click());
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      messages.MessageBranch.setup,
    );
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.branchMessage.mock.calls).toHaveLength(2);
    expect(view.branchMessage.mock.calls[1]).toEqual(view.branchMessage.mock.calls[0]);
    expect(fixture.navigate).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'private diagnostic', {
      owner: { kind: 'run', state: 'active', id: 'writer', sessionId: 'source' },
    }),
    messages.MessageBranch.activeRun,
  ],
  [
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'private diagnostic', {
      owner: { kind: 'run', state: 'uncertain', id: 'writer', sessionId: 'source' },
    }),
    messages.Refusal.runUncertain,
  ],
  [
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'private diagnostic', {
      owner: {
        kind: 'operation',
        operationKind: 'git.merge',
        state: 'active',
        id: 'merge',
        sessionId: 'source',
      },
    }),
    messages.Refusal.heldGit,
  ],
  [
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'private diagnostic', {
      owner: {
        kind: 'operation',
        operationKind: 'setup',
        state: 'uncertain',
        id: 'setup',
        sessionId: 'child',
      },
    }),
    messages.Refusal.operationUncertain,
  ],
  [
    new ApiError(409, 'RUN_ALREADY_ACTIVE', 'private diagnostic'),
    messages.MessageBranch.refused.RUN_ALREADY_ACTIVE,
  ],
  [
    new ApiError(409, 'REVISION_CONFLICT', 'private diagnostic'),
    messages.MessageBranch.refused.REVISION_CONFLICT,
  ],
  [new ApiError(400, 'POLICY_ERROR', 'private diagnostic'), messages.Refusal.other],
  [
    new ApiError(404, 'TARGET_NOT_FOUND', 'private diagnostic'),
    messages.Failure.code.TARGET_NOT_FOUND,
  ],
] as const)(
  'shows the translated refusal where the person acted and lets them try again (%s, %s)',
  async (failure, message) => {
    const view = await mount('checkpoint');
    view.branchMessage.mockRejectedValueOnce(failure);
    const rows = await view.open();
    await act(async () => view.row(rows, messages.MessageBranch.then.label)?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(document.body.textContent).not.toContain('private diagnostic');
    expect(fixture.navigate).not.toHaveBeenCalled();
    const again = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    await act(async () => view.row(again, messages.MessageBranch.then.label)?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(fixture.navigate).toHaveBeenCalled();
  },
);

it('closes both ways once the Crew cannot start again, with one sentence as their reason', async () => {
  const view = await mount('checkpoint');
  view.branchMessage.mockRejectedValueOnce(
    new ApiError(400, 'GRAPH_INVALID', 'private diagnostic'),
  );
  const rows = await view.open();
  await act(async () => view.row(rows, messages.MessageBranch.now.label)?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const sentence = messages.MessageBranch.refused.GRAPH_INVALID;
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe(sentence);
  expect(document.body.textContent?.split(sentence)).toHaveLength(2);
  expect(document.body.textContent).not.toContain('private diagnostic');
  const after = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  for (const label of [messages.MessageBranch.then.label, messages.MessageBranch.now.label]) {
    const way = view.row(after, label);
    expect(way?.getAttribute('aria-disabled'), label).toBe('true');
    expect(way?.getAttribute('aria-describedby'), label).toBe(alert?.id);
    await act(async () => way?.click());
  }
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(view.branchMessage).toHaveBeenCalledTimes(1);
  expect(fixture.navigate).not.toHaveBeenCalled();
});
