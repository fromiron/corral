// @vitest-environment jsdom
import {
  ApiError,
  ConversationBranchesApi,
  HarnessApi,
  HttpSseTransport,
  PermissionSettingsApi,
  ProjectAutomationApi,
  ProjectClonesApi,
  WorkspacesApi,
} from '@corral/client';
import { emptyProjection } from '@corral/core';
import { createRunSession } from '@corral/react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useBranchDraft, useBranchPoints } from './branchData.ts';
import { useWorktreeCleanupReceipts } from './cleanupData.ts';
import { useCommitMessageProposal } from './commitMessageData.ts';
import { useConversationContentReview, useConversationGrants } from './conversationPermissions.ts';
import { useGoalControl, useGoalHistory } from './goalData.ts';
import { useMcpAddReceipts, useProjectMcpAdd } from './mcpAddData.ts';
import { useProjectClones } from './projectCloneData.ts';
import {
  pullRequestReadFailure,
  useProjectPullRequests,
  useSessionPullRequest,
} from './pullRequestData.ts';
import { usePullRequestWatch, useSetPullRequestWatch } from './pullRequestWatchData.ts';
import { useQueueSteering } from './queueSteeringData.ts';
import { useRunRecovery } from './recoveryData.ts';
import { useRunIntegrationRevert } from './runResultData.ts';
import { useScheduleOccurrences } from './scheduleData.ts';
import { useSessionSearch } from './searchData.ts';
import { useServerApi } from './useServerApi.ts';
import { useWorkflowDefaults } from './workflowDefaults.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';

const fetch = vi.fn<typeof globalThis.fetch>();
const http = { baseUrl: '', fetch };
const transport = new HttpSseTransport(http);
const services = {
  mode: 'server',
  transport,
  workspaces: new WorkspacesApi(http),
  harnesses: new HarnessApi(http),
  automation: new ProjectAutomationApi(http),
  goalHistory: transport.goalHistory.bind(transport),
  controlGoal: transport.controlGoal.bind(transport),
};
vi.mock('../services.tsx', () => ({ useServices: () => services }));

const roots: ReturnType<typeof createRoot>[] = [];
async function observe<T>(hook: () => T) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  let value: T;
  function Probe() {
    value = hook();
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return () => value;
}
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  fetch.mockReset();
  vi.unstubAllGlobals();
});

it('reads the distinct revert receipt, retains its bounded refusal and refreshes after a workspace change', async () => {
  fetch.mockResolvedValueOnce(
    Response.json({ error: { code: 'REVISION_CONFLICT', message: 'private' } }, { status: 409 }),
  );
  const result = await observe(() => useRunIntegrationRevert('session/one', 'op/1', true));
  expect(result()).toMatchObject({ state: 'failed', error: { code: 'REVISION_CONFLICT' } });
  expect(fetch.mock.calls[0]?.[0]).toBe(
    '/api/v1/sessions/session%2Fone/integrations/op%2F1/revert',
  );
  const receipt = { integrationId: 'i', state: 'partial', files: [] };
  fetch.mockResolvedValueOnce(Response.json(receipt));
  await act(async () => readWorkspaceAgain());
  expect(result()).toEqual({ state: 'ready', value: receipt });
});

it('asks for no revert receipt of an apply known to have none', async () => {
  const result = await observe(() => useRunIntegrationRevert('session/one', 'op/1', false));
  expect(result()).toEqual({ state: 'ready', value: null });
  expect(fetch).not.toHaveBeenCalled();
});

it('reads the requested goal history and sends the same revision and command on a repeated stop', async () => {
  const mutate = {
    type: 'stop_goal',
    commandId: 'stop-1',
    goalId: 'g/1',
    expectedGoalRevision: 4,
  } as const;
  fetch.mockImplementation(async (url, init) => {
    if (String(url) === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (init?.method === 'POST')
      return Response.json(
        { receipt: { error: { code: 'REVISION_CONFLICT', message: 'older goal' } } },
        { status: 409 },
      );
    return Response.json({ head: { goalId: 'g/1', phase: 'working' }, events: [] });
  });
  const read = await observe(() => useGoalHistory('s/1', 'g/1', 4));
  expect(read()).toMatchObject({ state: 'ready', value: { head: { phase: 'working' } } });
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/v1/sessions/s%2F1/goals/g%2F1');
  const control = await observe(() => useGoalControl('s/1'));
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(control()(mutate)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const sent = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(sent.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
    ['/api/v1/sessions/s%2F1/goal/commands', mutate],
    ['/api/v1/sessions/s%2F1/goal/commands', mutate],
  ]);
});

it('keeps a missing schedule history separate from an empty page', async () => {
  vi.stubGlobal('fetch', fetch);
  fetch.mockResolvedValueOnce(
    Response.json({ error: { code: 'TARGET_NOT_FOUND' } }, { status: 404 }),
  );
  const read = await observe(() =>
    useScheduleOccurrences('deleted', { before: 'previous', limit: 10 }),
  );
  expect(read()).toMatchObject({ state: 'failed', error: { code: 'TARGET_NOT_FOUND' } });
  fetch.mockResolvedValueOnce(Response.json({ occurrences: [], nextCursor: null }));
  await act(async () => readWorkspaceAgain());
  expect(read()).toEqual({ state: 'ready', value: { occurrences: [], nextCursor: null } });
});

it('reads the bounded recovery reason and distinguishes an uninterrupted Run', async () => {
  vi.stubGlobal('fetch', fetch);
  fetch.mockResolvedValueOnce(
    Response.json({
      recovery: {
        sourceRunId: 'interrupted',
        trigger: 'server_restart',
        status: 'refused',
        reason: 'target_gone',
      },
    }),
  );
  const read = await observe(() => useRunRecovery('interrupted'));
  expect(read()).toMatchObject({ state: 'ready', value: { recovery: { reason: 'target_gone' } } });
  fetch.mockResolvedValueOnce(Response.json({ recovery: null }));
  await act(async () => readWorkspaceAgain());
  expect(read()).toEqual({ state: 'ready', value: { recovery: null } });
});

it('reads cleanup receipts from the project even when their conversation has gone', async () => {
  vi.stubGlobal('fetch', fetch);
  fetch.mockResolvedValueOnce(Response.json([{ sessionId: 'deleted', outcome: 'removed' }]));
  const read = await observe(() => useWorktreeCleanupReceipts('p/1'));
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/v1/projects/p%2F1/worktree-cleanup/receipts');
  expect(read()).toMatchObject({
    state: 'ready',
    value: [{ sessionId: 'deleted', outcome: 'removed' }],
  });
});

it('previews MCP without registering it and repeats only the supplied add intent', async () => {
  const command = {
    commandId: 'mcp-1',
    sessionId: 's',
    draft: {
      name: 'files',
      enabled: true,
      exposure: 'direct',
      timeoutMs: 1000,
      transport: 'http',
      url: 'https://example.test/mcp',
      auth: { kind: 'none' },
    },
    roles: [{ target: { kind: 'conversation_lead' }, allowTrustedNative: true }],
  } as const;
  fetch.mockResolvedValueOnce(Response.json({ receipts: [] }));
  const receipts = await observe(() => useMcpAddReceipts('p', 'files'));
  expect(fetch.mock.calls[0]?.[0]).toBe(
    '/api/v1/harness/projects/p/mcp-servers/files/add-receipts',
  );
  fetch.mockClear();
  fetch.mockImplementation(async (url, init) => {
    if (String(url) === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (String(url).endsWith('/preview')) return Response.json({ stateHash: 'a'.repeat(64) });
    if (init?.method === 'POST')
      return Response.json({ error: { code: 'REPOSITORY_TRUST_REQUIRED' } }, { status: 403 });
    return Response.json({ receipts: [] });
  });
  const actions = await observe(() => useProjectMcpAdd('p'));
  expect(fetch).not.toHaveBeenCalled();
  const request = { ...command, roles: [...command.roles] };
  const preview = await actions().preview(request);
  const body = { ...request, expectedState: preview.stateHash };
  for (let n = 0; n < 2; n++)
    await expect(actions().add(body)).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
  const writes = fetch.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([url, init]) => [url, JSON.parse(String(init?.body))]);
  expect(writes).toEqual([
    ['/api/v1/harness/projects/p/mcp-add/preview', request],
    ['/api/v1/harness/projects/p/mcp-add', body],
    ['/api/v1/harness/projects/p/mcp-add', body],
  ]);
  await act(async () => readWorkspaceAgain());
  expect(receipts()).toMatchObject({ state: 'ready', value: { receipts: [] } });
});

it('opens the returned answer anchor with the same branch intent after a lost response and can read its draft', async () => {
  vi.stubGlobal('fetch', fetch);
  const anchor = { kind: 'answer', runId: 'r', artifactVersionId: 'answer' } as const;
  const point = { anchor, checkpoint: null };
  let replies = 0;
  fetch.mockImplementation(async (url, init) => {
    if (String(url) === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (String(url).endsWith('/branch-points/r'))
      return Response.json({ request: null, answer: point });
    if (init?.method === 'POST')
      return ++replies === 1
        ? Response.json({ error: { code: 'STORAGE_UNAVAILABLE' } }, { status: 503 })
        : Response.json({ sessionId: 'child' });
    return Response.json({ sessionId: 'child', anchor });
  });
  const points = await observe(() => useBranchPoints('p/s', 'r'));
  expect(points()).toMatchObject({ state: 'ready', value: { answer: point } });
  const api = await observe(() => useServerApi(ConversationBranchesApi));
  const command = { commandId: 'branch-1', anchor, files: { kind: 'current' } } as const;
  await expect(api()!.open('p/s', command)).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  expect(await api()!.open('p/s', command)).toMatchObject({ sessionId: 'child' });
  const posted = fetch.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([url, init]) => [url, JSON.parse(String(init?.body))]);
  expect(posted).toEqual([
    ['/api/v1/sessions/p%2Fs/branch-drafts', command],
    ['/api/v1/sessions/p%2Fs/branch-drafts', command],
  ]);
  const read = await observe(() => useBranchDraft('child'));
  expect(read()).toMatchObject({ state: 'ready', value: { anchor } });
});

it('refreshes pending recovery without a user click and stops polling a finished decision', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.stubGlobal('fetch', fetch);
  try {
    const source = { sourceRunId: 'r', trigger: 'server_restart' };
    fetch
      .mockResolvedValueOnce(Response.json({ recovery: { ...source, status: 'pending' } }))
      .mockResolvedValueOnce(
        Response.json({
          recovery: { ...source, status: 'continued', successorRunId: 'next', mode: 'fresh' },
        }),
      );
    const read = await observe(() => useRunRecovery('r'));
    expect(read()).toMatchObject({ value: { recovery: { status: 'pending' } } });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(read()).toMatchObject({ value: { recovery: { successorRunId: 'next' } } });
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('steers a queued entry with the observed revision and attempt and reads its receipt without sending text', async () => {
  const payload = {
    entryId: 'entry',
    expectedEntryRevision: 'a'.repeat(64),
    targetExecutionId: 'exec',
    attemptNo: 4,
  };
  const ack = {
    status: 'rejected',
    runId: 'r/1',
    commandId: 'same',
    error: { code: 'REVISION_CONFLICT', reason: 'entry_changed' },
  };
  fetch.mockImplementation(async (url) =>
    String(url) === '/api/v1/session'
      ? Response.json({ csrfToken: 'fixture' })
      : Response.json(ack),
  );
  const data = await observe(() => useQueueSteering('r/1'));
  for (let n = 0; n < 2; n++) expect(await data().send('same', payload)).toEqual(ack);
  expect(await data().receipt('same')).toEqual(ack);
  const writes = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
  const command = {
    schemaVersion: '0.1',
    commandId: 'same',
    runId: 'r/1',
    type: 'steer_queued_entry',
    payload,
  };
  expect(writes.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
    ['/api/v1/runs/r%2F1/commands', command],
    ['/api/v1/runs/r%2F1/commands', command],
  ]);
  expect(fetch.mock.calls.at(-1)?.[0]).toBe('/api/v1/runs/r%2F1/commands/same');
});

it('follows recorded workflow choices on the existing Run stream and clears the previous Run on a switch', async () => {
  const store = createRunSession(transport);
  const read = await observe(() => useWorkflowDefaults(store));
  const choice = {
    activationId: 'activation',
    nodeId: 'join',
    iterationId: null,
    splitActivationId: 'split',
    armIndex: null,
    attemptNo: null,
    controlRevision: 2,
    evidenceRefs: [],
    site: 'isolated_join',
    reasonCode: 'join_applied',
    action: 'apply_and_continue',
    operationId: 'merge',
    mergeStatus: 'clean',
    applyState: 'applied',
    beforeCheckpointId: 'before',
    mergedTreeHash: 'a'.repeat(40),
    recoverableArms: [],
    winningArmIndex: 1,
  } as const;
  act(() =>
    store.setState({
      runId: 'r',
      projection: {
        ...emptyProjection('r'),
        workflowDefaults: { decision: { ...choice, evidenceRefs: [], recoverableArms: [] } },
      },
    }),
  );
  expect(read()).toEqual({ decision: choice });
  act(() => store.setState({ runId: 'next', projection: emptyProjection('next') }));
  expect(read()).toEqual({});
  expect(fetch).not.toHaveBeenCalled();
});

it('reads the PR watch without enabling it and preserves the PR number and bounded failure on change', async () => {
  const watch = { enabled: false, number: 12, stopReason: null, events: [] };
  fetch.mockImplementation(async (url, init) => {
    if (String(url) === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (init?.method === 'PUT')
      return Response.json(
        { error: { code: 'PULL_REQUEST_READ_FAILED', reason: 'gh_signed_out' } },
        { status: 409 },
      );
    return Response.json(watch);
  });
  const read = await observe(() => usePullRequestWatch('s/pr'));
  expect(read()).toEqual({ state: 'ready', value: watch });
  const set = await observe(() => useSetPullRequestWatch('s/pr'));
  const choice = { enabled: true, number: 12 };
  await expect(set()(choice)).rejects.toMatchObject({
    code: 'PULL_REQUEST_READ_FAILED',
    reason: 'gh_signed_out',
  });
  const [url, init] = fetch.mock.calls.at(-1)!;
  expect([url, init?.method, JSON.parse(String(init?.body))]).toEqual([
    '/api/v1/sessions/s%2Fpr/pull-request/watch',
    'PUT',
    choice,
  ]);
});

it('proposes a commit message only on request and keeps its operation, staged index and abort signal', async () => {
  fetch.mockImplementation(async (url) =>
    String(url) === '/api/v1/session'
      ? Response.json({ csrfToken: 'fixture' })
      : Response.json({ error: { code: 'REVISION_CONFLICT' } }, { status: 409 }),
  );
  const propose = await observe(() => useCommitMessageProposal('s/git'));
  expect(fetch).not.toHaveBeenCalled();
  const controller = new AbortController();
  const request = {
    operationId: 'proposal',
    target: { projectId: 'p', sessionId: 's/git', bindingId: 'b', copyGeneration: 2, hostId: 'h' },
    expect: { head: 'a'.repeat(40), indexHash: 'c'.repeat(64) },
  };
  for (let i = 0; i < 2; i++)
    await expect(propose()(request, controller.signal)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
  const posted = fetch.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([url, init]) => [url, JSON.parse(String(init?.body)), init?.signal]);
  expect(posted).toEqual(
    Array.from({ length: 2 }, () => [
      '/api/v1/sessions/s%2Fgit/worktree/git/commit-message-proposal',
      request,
      controller.signal,
    ]),
  );
});

it('only searches when asked and preserves private transcript scope and the selected results page', async () => {
  const empty = await observe(() => useSessionSearch(null));
  expect(empty()).toEqual({ state: 'ready', value: null });
  expect(fetch).not.toHaveBeenCalled();
  const request = {
    query: 'answer',
    projectId: 'p/1',
    includeTranscript: true,
    includeArchived: false,
    offset: 40,
  };
  fetch.mockImplementation(async (url) =>
    String(url) === '/api/v1/session'
      ? Response.json({ csrfToken: 'fixture' })
      : Response.json({ indexVersion: 1, scope: 'private_transcript', total: 0, hits: [] }),
  );
  const result = await observe(() => useSessionSearch(request));
  expect(result()).toMatchObject({
    state: 'ready',
    value: { scope: 'private_transcript', hits: [] },
  });
  const [url, init] = fetch.mock.calls.at(-1)!;
  expect([url, init?.method, JSON.parse(String(init?.body))]).toEqual([
    '/api/v1/sessions/search',
    'POST',
    request,
  ]);
});

it('exposes both a completed clone failure and the code for a refused clone start', async () => {
  vi.stubGlobal('fetch', fetch);
  fetch.mockImplementation(async (url, init) => {
    if (String(url) === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (init?.method === 'POST')
      return Response.json({ error: { code: 'GIT_CLONE_DESTINATION_EXISTS' } }, { status: 409 });
    return Response.json({
      operations: [{ id: 'clone', state: 'failed', error: { code: 'GIT_CLONE_AUTH_REQUIRED' } }],
    });
  });
  const operations = await observe(() => useProjectClones());
  expect(operations()).toMatchObject({
    state: 'ready',
    value: { operations: [{ error: { code: 'GIT_CLONE_AUTH_REQUIRED' } }] },
  });
  const client = await observe(() => useServerApi(ProjectClonesApi));
  const input = {
    commandId: 'clone-1',
    source: 'https://example.test/repo',
    destination: '/fixture',
  };
  await expect(client()!.start(input)).rejects.toMatchObject({
    code: 'GIT_CLONE_DESTINATION_EXISTS',
  });
  expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual(input);
});

it('retains the same GitHub sign-in state on a passive session, a filtered list and a refused remote read', async () => {
  fetch.mockImplementation(async () => Response.json({ kind: 'gh_signed_out' }));
  const session = await observe(() => useSessionPullRequest('s', 'passive'));
  const project = await observe(() => useProjectPullRequests('p', 'review_requested'));
  expect(session()).toMatchObject({ state: 'ready', value: { kind: 'gh_signed_out' } });
  expect(project()).toMatchObject({ state: 'ready', value: { kind: 'gh_signed_out' } });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/sessions/s/pull-request?passive=1',
    '/api/v1/projects/p/pull-requests?filter=review_requested',
  ]);
  expect(
    pullRequestReadFailure(
      new ApiError(503, 'PULL_REQUEST_READ_FAILED', 'opaque', { reason: 'gh_signed_out' }),
    ),
  ).toBe('gh_signed_out');
});

it('reads conversation grants and revokes only the identified originating approval, without a body', async () => {
  vi.stubGlobal('fetch', fetch);
  fetch.mockImplementation(async (url, init) => {
    if (String(url) === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (init?.method === 'DELETE')
      return Response.json({ error: { code: 'TARGET_NOT_FOUND' } }, { status: 404 });
    if (String(url).includes('shared-config'))
      return Response.json({ state: 'untrusted', pendingLaunches: [] });
    return Response.json({ grants: [] });
  });
  const read = await observe(() => useConversationGrants('s/1'));
  expect(read()).toEqual({ state: 'ready', value: { grants: [] } });
  const review = await observe(() => useConversationContentReview('s/1', 'arm/1'));
  expect(review()).toMatchObject({ state: 'ready', value: { state: 'untrusted' } });
  const client = await observe(() => useServerApi(PermissionSettingsApi));
  await expect(client()!.revokeGrant('s/1', 'r/1', 'a/1')).rejects.toMatchObject({
    code: 'TARGET_NOT_FOUND',
  });
  const [url, init] = fetch.mock.calls.at(-1)!;
  expect([url, init?.method, init?.body]).toEqual([
    '/api/v1/sessions/s%2F1/permission-grants/r%2F1/a%2F1',
    'DELETE',
    undefined,
  ]);
});

it('refreshes a signed-out project filter after login in another conversation and stops polling once ready', async () => {
  vi.useFakeTimers();
  try {
    fetch.mockResolvedValueOnce(Response.json({ kind: 'gh_signed_out', lastObserved: null }));
    const project = await observe(() => useProjectPullRequests('project', 'review_requested'));
    expect(project().value?.kind).toBe('gh_signed_out');
    fetch.mockResolvedValueOnce(Response.json({ kind: 'ready', items: [] }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(project().value?.kind).toBe('ready');
    const requests = fetch.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(fetch).toHaveBeenCalledTimes(requests);
  } finally {
    vi.useRealTimers();
  }
});
