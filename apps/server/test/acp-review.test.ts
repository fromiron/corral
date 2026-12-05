import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelsApi, WorkspacesApi } from '@corral/client';
import {
  externalTurnViews,
  InProcessTransport,
  openRunArchive,
  publicRunAt,
  waitForProjection,
} from '@corral/core';
import { linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { expect, it } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

it('routes a Pi writer and an opt-in ACP reviewer, preserving external turn usage in HTTP history and offline replay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'corral-acp-routing-'));
  const fake = fakeOpenAI({
    env: { OPENAI_API_KEY: 'fixture-token' },
    configDir: join(root, 'accounts'),
  });
  fake.answerWith('Draft from the Pi writer.');
  const token = 'fixture-token-for-local-corral-acp';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    port: 0,
    bootstrapToken: token,
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    acpReviewer: {
      roleId: 'reviewer_role',
      snapshotPaths: [],
      command: process.execPath,
      args: [
        '--input-type=module',
        '-e',
        await readFile(
          new URL('../../../packages/adapter-acp/test/worker.mjs', import.meta.url),
          'utf8',
        ),
      ],
    },
  });
  try {
    const team = linearCorral(['writer', 'reviewer']);
    team.roles[1]!.outputContract = 'review';
    const transport = new InProcessTransport(server.coordinator);
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'acp_review',
      mode: 'live',
      definition: team,
    });
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    const p = await waitForProjection(transport, runId, (p) =>
      ['failed', 'cancelled', 'succeeded'].includes(p.status),
    );
    expect(p.status).toBe('succeeded');
    const login = await fetch(server.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const options = {
      baseUrl: server.url,
      fetch: (url: RequestInfo | URL, init?: RequestInit) =>
        fetch(url, { ...init, headers: { cookie } }),
    };
    const requests = await new ModelsApi(options).requests({ runId });
    expect(requests.externalTurns).toMatchObject([
      {
        label: 'External agent unobserved area',
        attemptNo: 1,
        inputTokens: 11,
        outputTokens: 3,
        totalTokens: 14,
      },
    ]);
    const reviewer = requests.externalTurns?.[0]?.executionId;
    expect(Object.values(p.modelCalls).some((call) => call.executionId === reviewer)).toBe(false);
    expect(Object.values(p.modelCalls).length).toBeGreaterThan(0);
    const archive = openRunArchive(await new WorkspacesApi(options).exportRunArchive(runId));
    if (archive.visibility !== 'public') throw new Error('public archive required');
    expect(externalTurnViews(publicRunAt(archive, archive.events.length).usage)).toMatchObject([
      { totalTokens: 14 },
    ]);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
