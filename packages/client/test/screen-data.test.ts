import type { WholeCopyApply } from '@corral/contracts';
import { expect, it } from 'vitest';
import {
  PermissionSettingsApi,
  RunRecoveryApi,
  SchedulesApi,
  WorkspacesApi,
  WorktreeCleanupApi,
} from '../src/index.ts';

type Call = { path: string; method: string; body: unknown };
function endpoint(reply: (call: Call) => Response = () => Response.json({})) {
  const calls: Call[] = [];
  const options = {
    baseUrl: '',
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
      const call = {
        path,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      };
      calls.push(call);
      return reply(call);
    },
  };
  return { calls, options };
}

it('replays the displayed whole-copy approval and retrieves the original and revert receipts separately', async () => {
  const { calls, options } = endpoint();
  const api = new WorkspacesApi(options);
  const input: WholeCopyApply = {
    operationId: 'op',
    scope: { kind: 'whole_copy', runId: 'run' },
    target: { projectId: 'p', hostId: 'h', sessionId: 's', bindingId: 'b', copyGeneration: 2 },
    copyTree: 'c'.repeat(40),
    originalsHash: '1'.repeat(64),
    planDigest: '2'.repeat(64),
  };
  await api.applyWholeCopy!('s', input);
  await api.applyWholeCopy!('s', input);
  await api.runIntegration!('s', input.operationId);
  await api.runIntegrationRevert!('s', input.operationId);
  expect(calls[0]).toEqual({
    method: 'POST',
    path: '/api/v1/sessions/s/integrations',
    body: input,
  });
  expect(calls[1]).toEqual(calls[0]);
  expect(calls.slice(2).map((c) => [c.method, c.path])).toEqual([
    ['GET', '/api/v1/sessions/s/integrations/op'],
    ['GET', '/api/v1/sessions/s/integrations/op/revert'],
  ]);
});

it('sends the shown schedule revision, preserves run-now identity and reads a paginated history', async () => {
  const { calls, options } = endpoint((c) =>
    c.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({}),
  );
  const api = new SchedulesApi(options);
  const run = { commandId: 'run-now', expectedRevision: 3 };
  await api.setEnabled('s/1', 3, false);
  await api.runNow('s/1', run);
  await api.runNow('s/1', run);
  await api.occurrences('s/1', { before: 'old/1', limit: 20 });
  await api.remove('s/1', 3);
  expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
    ['POST', '/api/v1/schedules/s%2F1/pause', { expectedRevision: 3 }],
    ['POST', '/api/v1/schedules/s%2F1/run', run],
    ['POST', '/api/v1/schedules/s%2F1/run', run],
    ['GET', '/api/v1/schedules/s%2F1/occurrences?limit=20&before=old%2F1', null],
    ['DELETE', '/api/v1/schedules/s%2F1', { expectedRevision: 3 }],
  ]);
});

it('resumes the same interrupted attempt and reports a conflicting settings revision', async () => {
  const { calls, options } = endpoint((c) =>
    c.method === 'PUT'
      ? Response.json({ error: { code: 'REVISION_CONFLICT' } }, { status: 409 })
      : Response.json({ runId: 'successor' }),
  );
  const api = new RunRecoveryApi(options);
  const command = { commandId: 'recover', expectedSourceSeq: 13 };
  await api.resume('r/1', command);
  await api.resume('r/1', command);
  await api.resume('r/1', { ...command, checkpointId: 'point', manifestHash: 'a'.repeat(64) });
  await expect(api.save(5, false)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(calls[0]).toEqual({
    method: 'POST',
    path: '/api/v1/runs/r%2F1/resume-runtime',
    body: command,
  });
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2]?.body).toEqual({
    ...command,
    checkpointId: 'point',
    manifestHash: 'a'.repeat(64),
  });
  expect(calls[3]?.body).toEqual({ expectedRevision: 5, autoResumeInterruptedRuns: false });
});

it('recovers the same cleanup receipt without changing the selected copy generation', async () => {
  const { calls, options } = endpoint(() =>
    Response.json({ outcome: 'kept', reasons: [{ kind: 'active_run' }] }),
  );
  const api = new WorktreeCleanupApi(options);
  const command = { commandId: 'clean-1', copyGeneration: 3 };
  for (let n = 0; n < 2; n++)
    expect(await api.remove('p/1', 's/1', command)).toMatchObject({ outcome: 'kept' });
  expect(calls[0]).toEqual({
    method: 'POST',
    path: '/api/v1/projects/p%2F1/worktree-candidates/s%2F1/remove',
    body: command,
  });
  expect(calls[1]).toEqual(calls[0]);
});

it('reads each permission scope and sends the displayed revision when saving a conversation override', async () => {
  const { calls, options } = endpoint((c) =>
    c.method === 'POST'
      ? Response.json({ error: { code: 'REVISION_CONFLICT' } }, { status: 409 })
      : Response.json(
          c.path.includes('/sessions/')
            ? {
                permissionMode: null,
                revision: 5,
                effective: { mode: 'auto', source: 'project' },
                default: { mode: 'auto', source: 'project' },
              }
            : c.path.includes('/projects/')
              ? {
                  permissionMode: null,
                  revision: 3,
                  inherited: { mode: 'auto', source: 'personal' },
                }
              : {
                  permissionMode: null,
                  revision: 2,
                  inherited: { mode: 'auto', source: 'builtin' },
                },
        ),
  );
  const api = new PermissionSettingsApi(options);
  expect((await api.forScope({ kind: 'personal' }).read()).inherited).toEqual({
    mode: 'auto',
    source: 'builtin',
  });
  expect(await api.forScope({ kind: 'project', projectId: 'project/1' }).read()).toMatchObject({
    inherited: { source: 'personal' },
  });
  const conversation = api.forScope({ kind: 'conversation', sessionId: 's/a', target: 'worktree' });
  expect(await conversation.read()).toMatchObject({
    effective: { source: 'project' },
    default: { mode: 'auto', source: 'project' },
  });
  await expect(
    conversation.save({ expectedRevision: 5, permissionMode: null }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(calls.map((c) => c.path)).toEqual([
    '/api/v1/settings/permission-mode',
    '/api/v1/projects/project%2F1/permission-mode',
    '/api/v1/sessions/s%2Fa/permission-mode?target=worktree',
    '/api/v1/sessions/s%2Fa/permission-mode?target=worktree',
  ]);
  expect(calls.at(-1)?.body).toEqual({ expectedRevision: 5, permissionMode: null });
});
