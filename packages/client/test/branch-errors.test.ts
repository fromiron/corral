import { expect, it } from 'vitest';
import { WorkspacesApi } from '../src/index.ts';

it('keeps a branch refusal reason from its command receipt instead of HTTP Conflict', async () => {
  const api = new WorkspacesApi({
    baseUrl: 'http://fixture.invalid',
    fetch: async (url) =>
      String(url).endsWith('/session')
        ? Response.json({ csrfToken: 'test' })
        : Response.json(
            {
              runId: null,
              receipt: { error: { code: 'RUN_ALREADY_ACTIVE', message: 'another run is active' } },
            },
            { status: 409, statusText: 'Conflict' },
          ),
  });
  await expect(
    api.branchMessage({
      sourceRunId: 'source',
      requestStart: true,
      expectedHash: 'a'.repeat(64),
      commandId: 'branch',
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: 'RUN_ALREADY_ACTIVE',
    message: 'another run is active',
  });
});

it('keeps the structured reason of a refused pull request on the error', async () => {
  const api = new WorkspacesApi({
    baseUrl: 'http://fixture.invalid',
    fetch: async (url) =>
      String(url).endsWith('/session')
        ? Response.json({ csrfToken: 'test' })
        : Response.json(
            {
              error: {
                code: 'REVISION_CONFLICT',
                message: 'The capture selection or destination changed. Review the draft again.',
                reason: 'consent_changed',
              },
            },
            { status: 409, statusText: 'Conflict' },
          ),
  });
  await expect(
    api.openPullRequest('s1', {
      operationId: 'pr_1',
      title: 'Fix',
      body: '',
      head: { branch: 'feature', commit: 'a'.repeat(40) },
      base: 'main',
      repository: 'acme/widgets',
      mergeBase: null,
    }),
  ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT', reason: 'consent_changed' });
});
