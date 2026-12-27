import { expect, it, vi } from 'vitest';
import { WorkspacesApi } from '../src/index.ts';

const evidence = {
  runId: 'run_a',
  levels: {
    modelRequests: { level: 'observed' },
    context: { level: 'observed' },
    reasoning: { level: 'unobserved' },
    tools: { level: 'observed' },
    toolArgs: { level: 'observed' },
    commands: { level: 'observed' },
    fileWrites: { level: 'observed' },
    fileReads: { level: 'partial' },
  },
  counts: { readsAtLeast: 2, commands: 1, failed: 1 },
  reads: [{ path: 'src/a.ts', contentHash: 'h', toolCallId: 'tool_1', level: 'observed' }],
  commands: [
    {
      operationId: 'op_1',
      program: 'pnpm',
      exitCode: 1,
      durationMs: 1200,
      changedFiles: 0,
      executionId: 'exec_a',
      effectId: null,
    },
  ],
  retention: { tierB: 'kept', releasedAt: null },
};

it('reads a run’s evidence at its run address', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(evidence));
  const api = new WorkspacesApi({ baseUrl: 'http://fixture.invalid', fetch: fetcher });
  expect(await api.runEvidence('run_a')).toEqual(evidence);
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(
    'http://fixture.invalid/api/v1/runs/run_a/evidence',
  );
});

it('reads the messages a runtime checkpoint kept, and treats a released or missing one as absent', async () => {
  const messages = [
    { role: 'user', content: 'Write the summary.' },
    { role: 'assistant', content: [{ type: 'text', text: 'Reading the notes.' }] },
  ];
  const head = {
    checkpointId: 'checkpoint_1',
    executionId: 'exec_a',
    attemptNo: 1,
    contextBytes: 64,
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        ...head,
        bodyAvailable: true,
        eventSeq: 12,
        createdAt: '2026-12-10T00:00:00.000Z',
        context: { messages, role: { id: 'writer' }, criteria: '' },
      }),
    )
    .mockResolvedValueOnce(Response.json({ ...head, bodyAvailable: false }))
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'TARGET_NOT_FOUND', message: 'gone' } }, { status: 404 }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'SESSION_REQUIRED', message: 'sign in' } }, { status: 401 }),
    );
  const api = new WorkspacesApi({ baseUrl: 'http://fixture.invalid', fetch: fetcher });
  expect(await api.runtimeCheckpointContext('run_a', 'checkpoint_1')).toEqual(messages);
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(
    'http://fixture.invalid/api/v1/runs/run_a/runtime-checkpoints/checkpoint_1/context',
  );
  expect(await api.runtimeCheckpointContext('run_a', 'checkpoint_1')).toBeNull();
  expect(await api.runtimeCheckpointContext('run_a', 'checkpoint_x')).toBeNull();
  await expect(api.runtimeCheckpointContext('run_a', 'checkpoint_1')).rejects.toThrow();
});

it('asks for a call, another run, a commit and a branch by their own parameters, and groups only a whole-conversation read', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ from: null, to: null, unavailable: null, files: [] }),
  );
  const api = new WorkspacesApi({ baseUrl: 'http://fixture.invalid', fetch: fetcher });
  await api.changes('session_a', { kind: 'session' }, 'run');
  await api.changes('session_a', { kind: 'run', runId: 'run_a' }, 'run');
  await api.changes('session_a', { kind: 'call', runId: 'run_a', toolCallId: 'call_1' });
  await api.changes('session_a', { kind: 'runs', runId: 'run_a', otherRunId: 'run_b' });
  await api.changes('session_a', { kind: 'commit', commit: 'abc123' });
  await api.changes('session_a', { kind: 'branch', baseRef: 'refs/heads/main' });
  await api.attemptGroups?.('session_a');
  expect(
    fetcher.mock.calls.map(([url]) => String(url).replace('http://fixture.invalid/api/v1', '')),
  ).toEqual([
    '/sessions/session_a/changes?scope=session&group=run',
    '/sessions/session_a/changes?scope=run&runId=run_a',
    '/sessions/session_a/changes?scope=call&runId=run_a&toolCallId=call_1',
    '/sessions/session_a/changes?scope=runs&runId=run_a&otherRunId=run_b',
    '/sessions/session_a/changes?scope=commit&commit=abc123',
    '/sessions/session_a/changes?scope=branch&baseRef=refs%2Fheads%2Fmain',
    '/sessions/session_a/attempt-groups',
  ]);
});

it('keeps an unknown file count distinct from zero and reads observed history on the private bundle route', async () => {
  const observedCommands = [
    {
      display: 'pnpm test',
      changedDuring: false,
      differsFromEnd: null,
      earlier: [{ exitCode: 1 }],
    },
  ];
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ...evidence, commands: [{ ...evidence.commands[0], changedFiles: null }] }),
    )
    .mockResolvedValueOnce(Response.json({ observedCommands, observedCommandsTruncated: true }));
  const api = new WorkspacesApi({ baseUrl: '', fetch: fetcher });
  expect((await api.runEvidence('run_a')).commands[0]?.changedFiles).toBeNull();
  expect(await api.runResultBundle?.('session_a', 'run_a')).toEqual({
    observedCommands,
    observedCommandsTruncated: true,
  });
  expect(fetcher.mock.calls[1]?.[0]).toBe('/api/v1/sessions/session_a/runs/run_a/result-bundle');
});
