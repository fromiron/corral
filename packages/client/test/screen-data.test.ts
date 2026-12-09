import type { WholeCopyApply } from '@corral/contracts';
import { expect, it } from 'vitest';
import { WorkspacesApi } from '../src/index.ts';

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
