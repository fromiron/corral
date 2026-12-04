import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MeetingView } from '@corral/contracts';
import { createLocalIntelligence } from '@corral/local-intelligence';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

it('uses the shared local selector through HTTP and preserves its choice on replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-selection-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  const local = createLocalIntelligence({ root: join(root, 'ai'), env: {} });
  const select = vi.fn(async () => ({
    scores: [
      { participantId: 'first', score: 0.1 },
      { participantId: 'second', score: 0.4 },
    ],
  }));
  local.meeting.select = select;
  const server = await startCorralServer({
    workspace: root,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    localIntelligence: local,
    agents: new ScriptedAgentAdapter({ turns: 1, collaborate: false, appendNotes: false }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      origin: server.url,
      'content-type': 'application/json',
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${server.url}/api/v1${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    const { session } = await post('/sessions', {
      projectId: 'default',
      title: 'Ideas',
      meeting: {
        version: 1,
        participants: [
          { participantId: 'first', name: 'First', prompt: '', modelProfile: 'model-a' },
          { participantId: 'second', name: 'Second', prompt: '', modelProfile: 'model-b' },
        ],
        secretary: { modelProfile: 'model-a' },
      },
    });
    const path = `/sessions/${session.sessionId}/meeting/rounds`;
    const request = {
      commandId: 'choose_speaker',
      kind: 'message',
      mode: 'mock',
      text: 'Explain that idea.',
    };
    const first = await post(path, request);
    expect(first.view.rounds[0].participantIds).toEqual(['second']);
    expect((await post(path, request)).roundId).toBe(first.roundId);
    expect(first.view.rounds[0].selection).toEqual({
      strategy: 'selector',
      scores: [
        { participantId: 'first', score: 0.1 },
        { participantId: 'second', score: 0.4 },
      ],
      reason: 'top_score',
    });
    expect(select).toHaveBeenCalledOnce();
    expect(server.coordinator.listRuns()).toHaveLength(1);
    // A person cannot post a message for no one: the request is refused and nothing is kept.
    const refused = await fetch(`${server.url}/api/v1${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...request, commandId: 'no_recipients', recipients: 'none' }),
    });
    expect(refused.ok).toBe(false);
    const after = await fetch(`${server.url}/api/v1/sessions/${session.sessionId}/meeting`, {
      headers,
    });
    expect((await after.json()).rounds).toHaveLength(1);
    expect(select).toHaveBeenCalledOnce();
    expect(server.coordinator.listRuns()).toHaveLength(1);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('a meeting is created, answers a round over HTTP, and its state only changes through rounds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-routes-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  const server = await startCorralServer({
    workspace: root,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      reply: (_turn, input) => `${input.role.name}: noted`,
    }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      'content-type': 'application/json',
      origin: server.url,
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${server.url}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const config = {
      version: 1,
      participants: [
        {
          participantId: 'architect',
          name: 'Architect',
          prompt: 'Structure.',
          modelProfile: 'model-a',
        },
        { participantId: 'builder', name: 'Builder', prompt: 'Delivery.', modelProfile: 'model-b' },
      ],
      secretary: { modelProfile: 'model-a' },
    };
    expect((await fetch(`${server.url}/api/v1/sessions/x/meeting`)).status).toBe(401);
    const created = await call('POST', '/api/v1/sessions', {
      projectId: 'default',
      title: 'Review',
      meeting: config,
    });
    expect(created.status).toBe(201);
    const { session } = (await created.json()) as {
      session: { sessionId: string; revision: number };
    };
    const path = `/api/v1/sessions/${session.sessionId}/meeting`;
    const workResponse = await call('POST', '/api/v1/sessions', {
      projectId: 'default',
      title: 'Work',
    });
    const work = (await workResponse.json()) as { session: { sessionId: string } };
    for (const [endpoint, body] of [
      [
        '/runs/auto',
        {
          schemaVersion: '0.1',
          commandId: 'meeting_start_reserved',
          sessionId: work.session.sessionId,
          brief: 'A different request',
          choice: { modelProfile: 'model-a' },
          mode: 'mock',
        },
      ],
      [
        '/runs/explain',
        {
          commandId: 'meeting_start_reserved',
          sessionId: work.session.sessionId,
          question: 'A different request',
          modelProfile: 'model-a',
          mode: 'mock',
        },
      ],
      [
        '/runs',
        {
          schemaVersion: '0.1',
          commandId: 'meeting_start_reserved',
          sessionId: work.session.sessionId,
          corralId: 'missing',
          definitionRevision: 1,
          mode: 'mock',
        },
      ],
    ] as const) {
      expect((await call('POST', `/api/v1${endpoint}`, body)).status).toBe(403);
    }
    // A meeting cannot bypass turn-taking through the ordinary execution endpoints.
    for (const [endpoint, body] of [
      [
        '/runs/auto',
        {
          schemaVersion: '0.1',
          commandId: 'bypass_auto',
          sessionId: session.sessionId,
          brief: 'Change files',
          choice: { modelProfile: 'model-a' },
          mode: 'mock',
        },
      ],
      [
        '/runs/explain',
        {
          commandId: 'bypass_explain',
          sessionId: session.sessionId,
          question: 'Skip the round',
          modelProfile: 'model-a',
          mode: 'mock',
        },
      ],
      [
        '/runs',
        {
          schemaVersion: '0.1',
          commandId: 'bypass_corral',
          sessionId: session.sessionId,
          corralId: 'missing',
          definitionRevision: 1,
          mode: 'mock',
        },
      ],
    ] as const) {
      const refused = await call('POST', `/api/v1${endpoint}`, body);
      expect(refused.status).toBe(403);
    }
    expect(server.coordinator.listRuns()).toHaveLength(0);
    const sent = await call('POST', `${path}/rounds`, {
      kind: 'message',
      commandId: 'c1',
      mode: 'mock',
      text: 'Ship it this week?',
    });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ ok: true, outcome: 'started' });
    await vi.waitFor(
      async () => {
        const view = (await (await call('GET', path)).json()) as MeetingView;
        expect(
          view.rounds[0]?.answers.map((a) => [a.participantId, a.status, a.text]).sort(),
        ).toEqual([
          ['architect', 'answered', 'Architect: noted'],
          ['builder', 'answered', 'Builder: noted'],
        ]);
      },
      { timeout: 10_000 },
    );
    // The meeting record cannot be edited around the rules.
    expect(
      (
        await call('PATCH', `/api/v1/sessions/${session.sessionId}`, {
          expectedRevision: session.revision,
          meeting: { config, rounds: [], queued: null },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', `${path}/rounds`, {
          kind: 'message',
          commandId: 'c2',
          mode: 'mock',
          text: '@비서 @Builder both?',
        })
      ).status,
    ).toBe(400);
    expect((await call('GET', '/api/v1/sessions/session_missing/meeting')).status).toBe(404);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('continues a held mention chain over HTTP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-continue-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  let replies = 0;
  const server = await startCorralServer({
    workspace: root,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      reply: (_turn, input) =>
        ++replies <= 10 ? `@${input.role.name === 'First' ? 'Second' : 'First'} go on.` : 'Done.',
    }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      origin: server.url,
      'content-type': 'application/json',
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${server.url}/api/v1${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const create = async (meeting?: unknown) =>
      (
        (await (
          await call('POST', '/sessions', {
            projectId: 'default',
            title: 'Chain',
            ...(meeting ? { meeting } : {}),
          })
        ).json()) as { session: { sessionId: string } }
      ).session.sessionId;
    const sessionId = await create({
      version: 1,
      participants: [
        { participantId: 'first', name: 'First', prompt: '', modelProfile: 'model-a' },
        { participantId: 'second', name: 'Second', prompt: '', modelProfile: 'model-b' },
      ],
      secretary: { modelProfile: 'model-a' },
    });
    const path = `/sessions/${sessionId}/meeting`;
    const idle = await call('POST', `${path}/continue`, { commandId: 'k0' });
    expect(idle.status).toBe(200);
    expect(await idle.json()).toMatchObject({ ok: true, outcome: 'updated' });
    const sent = await call('POST', `${path}/rounds`, {
      kind: 'message',
      commandId: 'c1',
      mode: 'mock',
      text: 'Go',
      mentions: ['first'],
    });
    expect(sent.status).toBe(200);
    const held = await vi.waitFor(
      async () => {
        const view = (await (await call('GET', path)).json()) as MeetingView;
        expect(view.hold).toBeDefined();
        expect(view.rounds.some((round) => round.active)).toBe(false);
        return view;
      },
      { timeout: 10_000 },
    );
    expect(held.rounds).toHaveLength(9);
    expect(held.hold).toEqual({ kind: 'chain', after: held.rounds[8]?.roundId });
    expect(server.coordinator.listRuns()).toHaveLength(9);
    const resumed = await call('POST', `${path}/continue`, { commandId: 'k1' });
    expect(resumed.status).toBe(200);
    const body = (await resumed.json()) as { ok: boolean; roundId: string; view: MeetingView };
    expect(body).toMatchObject({ ok: true, outcome: 'started' });
    expect(body.view.hold).toBeUndefined();
    await vi.waitFor(
      async () => {
        const view = (await (await call('GET', path)).json()) as MeetingView;
        expect(view.rounds).toHaveLength(11);
        expect(view.rounds.some((round) => round.active)).toBe(false);
      },
      { timeout: 10_000 },
    );
    expect(server.coordinator.listRuns()).toHaveLength(11);
    const replay = await call('POST', `${path}/continue`, { commandId: 'k1' });
    expect(((await replay.json()) as { roundId: string }).roundId).toBe(body.roundId);
    expect(server.coordinator.listRuns()).toHaveLength(11);
    expect((await call('POST', `${path}/continue`, {})).status).toBe(400);
    expect(
      (await call('POST', '/sessions/session_missing/meeting/continue', { commandId: 'k2' }))
        .status,
    ).toBe(404);
    const work = await create();
    expect(
      (await call('POST', `/sessions/${work}/meeting/continue`, { commandId: 'k3' })).status,
    ).toBe(404);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('calls a participant by the model names the server shows for its profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-model-'));
  await mkdir(join(root, '.corral'), { recursive: true });
  writeFileSync(
    join(root, '.corral', 'config.json'),
    JSON.stringify({ schemaVersion: '0.1', modelProfiles: FAKE_PROFILES }),
  );
  const token = 'test-bootstrap-token-0123456789abcdef';
  const configDir = mkdtempSync(join(tmpdir(), 'corral-meeting-model-config-'));
  const fake = fakeOpenAI({ configDir });
  const server = await startCorralServer({
    workspace: root,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    live: fake.live,
    agents: new ScriptedAgentAdapter({ turns: 1, collaborate: false, appendNotes: false }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      origin: server.url,
      'content-type': 'application/json',
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const post = (path: string, body: unknown) =>
      fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const { session } = await (
      await post('/sessions', {
        projectId: 'default',
        title: 'Dinner',
        meeting: {
          version: 1,
          participants: [
            { participantId: 'sol', name: '솔', prompt: '', modelProfile: 'model-a' },
            { participantId: 'luna', name: '루나', prompt: '', modelProfile: 'model-b' },
          ],
          secretary: { modelProfile: 'model-a' },
        },
      })
    ).json();
    const path = `/sessions/${session.sessionId}/meeting/rounds`;
    const send = (commandId: string, text: string) =>
      post(path, { commandId, kind: 'message', mode: 'mock', text });
    const byId = await send('by_id', '@gpt-test-b 어떻게 생각해?');
    expect(byId.ok).toBe(true);
    const byName = await send('by_name', 'Test A, 어떻게 생각해?');
    expect(byName.ok).toBe(true);
    const view: MeetingView = (await byName.json()).view;
    expect(view.rounds.map(({ kind, participantIds }) => ({ kind, participantIds }))).toEqual([
      { kind: 'mention', participantIds: ['luna'] },
      { kind: 'all', participantIds: ['sol'] },
    ]);
    expect(view.rounds[1]!.selection).toEqual({ strategy: 'address', reason: 'addressed' });
    expect((await send('by_part', '@Test 어떻게 생각해?')).status).toBe(400);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
  }
});
