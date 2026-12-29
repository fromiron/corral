import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ImageAttachment, MeetingView } from '@corral/contracts';
import { createLocalIntelligence } from '@corral/local-intelligence';
import { ScriptedAgentAdapter, simulatedMeetingNotes } from '@corral/testkit';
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
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: { code: 'SCHEMA_INVALID', message: 'request does not match the schema' },
    });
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
      reply: (_turn, input) => `${input.agent.name}: noted`,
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
        '/runs',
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
    ] as const) {
      expect((await call('POST', `/api/v1${endpoint}`, body)).status).toBe(403);
    }
    // A meeting cannot bypass turn-taking through the ordinary execution endpoints.
    for (const [endpoint, body] of [
      [
        '/runs',
        {
          schemaVersion: '0.1',
          commandId: 'bypass_work',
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
        expect(view.liveNotes).toEqual({
          available: false,
          paused: false,
          readingRoundId: null,
          readings: [],
        });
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
    const missing = await call('POST', `${path}/rounds/missing/stop`, {});
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: { code: 'TARGET_NOT_FOUND', message: 'The round does not exist.' },
    });
    const stale = await call('PATCH', `${path}/queued`, {
      commandId: 'already_sent',
      mode: 'mock',
      text: 'Changed after sending.',
      mentions: [],
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'The waiting message has already changed or started.',
      },
    });
    for (const [method, suffix] of [
      ['POST', 'queued/send'],
      ['DELETE', 'queued'],
    ] as const) {
      const unchanged = await call(method, `${path}/${suffix}`, {});
      expect(unchanged.status).toBe(200);
      expect(await unchanged.json()).toMatchObject({
        ok: true,
        outcome: 'updated',
        view: { sessionId: session.sessionId, queued: null },
      });
    }
    expect((await call('GET', '/api/v1/sessions/session_missing/meeting')).status).toBe(404);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('the simulated secretary keeps the whiteboard after a round, and the person rules on it over HTTP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-notes-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  const server = await startCorralServer({
    workspace: root,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    simulatedMeetingNotes,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      reply: (_turn, input) => `${input.agent.name}: noted`,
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
      fetch(`${server.url}/api/v1${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const created = await call('POST', '/sessions', {
      projectId: 'default',
      title: 'Review',
      meeting: {
        version: 1,
        participants: [
          { participantId: 'architect', name: 'Architect', prompt: '', modelProfile: 'model-a' },
          { participantId: 'builder', name: 'Builder', prompt: '', modelProfile: 'model-b' },
        ],
        secretary: { modelProfile: 'model-a' },
      },
    });
    const { session } = (await created.json()) as { session: { sessionId: string } };
    const path = `/sessions/${session.sessionId}/meeting`;
    const read = async () => (await (await call('GET', path)).json()) as MeetingView;
    const send = (commandId: string) =>
      call('POST', `${path}/rounds`, {
        kind: 'message',
        commandId,
        mode: 'mock',
        text: 'Ship it?',
      });
    expect((await send('c1')).status).toBe(200);
    const noted = await vi.waitFor(
      async () => {
        const view = await read();
        expect(view.liveNotes?.readings).toHaveLength(1);
        return view;
      },
      { timeout: 10_000 },
    );
    const roundId = noted.rounds[0]!.roundId;
    expect(noted.liveNotes).toMatchObject({
      available: true,
      paused: false,
      readingRoundId: null,
      readings: [{ roundId, error: null }],
    });
    const [group] = noted.board!.alternativeGroups;
    expect(group).toMatchObject({ proposedBy: 'secretary' });
    expect(noted.liveNotes!.readings[0]!.cardIds).toEqual(noted.board!.cards.map((c) => c.cardId));
    expect(noted.board!.cardDispositions).toEqual([]);
    expect(noted.decisions ?? []).toEqual([]);
    expect(server.coordinator.listRuns()).toHaveLength(2);

    const board = async (commandId: string, action: unknown, expectedRevision?: number) =>
      call('POST', `${path}/board`, {
        commandId,
        expectedRevision: expectedRevision ?? (await read()).revision,
        action,
      });
    const [chosen, other] = group!.cardIds;
    const choose = {
      kind: 'choose_alternative',
      groupId: group!.groupId,
      cardId: chosen,
      field: 'scope',
    };
    const before = noted.revision;
    expect((await board('pick', choose, before)).status).toBe(200);
    expect((await board('pick', choose, before)).status).toBe(200);
    expect((await read()).board!.cardDispositions).toEqual([
      expect.objectContaining({ cardId: chosen, disposition: 'adopted', field: 'scope' }),
      expect.objectContaining({ cardId: other, disposition: 'rejected' }),
    ]);
    expect(
      (await board('stale', { kind: 'clear_card_disposition', cardIds: [chosen] }, before)).ok,
    ).toBe(false);
    expect(
      (await board('reopen', { kind: 'clear_card_disposition', cardIds: [chosen, other] })).status,
    ).toBe(200);
    expect(
      (await board('ungroup', { kind: 'ungroup_alternatives', groupId: group!.groupId })).status,
    ).toBe(200);
    const open = await read();
    expect(open.board).toMatchObject({ alternativeGroups: [], cardDispositions: [] });
    expect(open.board!.cards).toHaveLength(noted.board!.cards.length);

    expect((await board('pause', { kind: 'set_live_notes', paused: true })).status).toBe(200);
    expect((await send('c2')).status).toBe(200);
    await vi.waitFor(
      async () =>
        expect((await read()).rounds[1]?.answers.every((a) => a.status === 'answered')).toBe(true),
      { timeout: 10_000 },
    );
    const paused = await read();
    expect(paused.liveNotes).toMatchObject({ paused: true, readings: [{ roundId }] });
    expect(paused.board!.cards).toHaveLength(noted.board!.cards.length);

    const adopted = await call('POST', `${path}/decisions`, {
      commandId: 'adopt',
      content: {
        goal: 'Ship the proposed change.',
        scope: [],
        excludedScope: [],
        acceptanceCriteria: ['Keep the existing API.'],
        remainingDissent: [],
        evidence: [],
        risks: [],
        actions: [],
        rejectedAlternatives: [],
      },
    });
    expect(adopted.status).toBe(200);
    const { decision, view } = await adopted.json();
    expect(view.decisions).toEqual([decision]);
    const withdrawn = await call('POST', `${path}/decisions/withdraw`, {
      commandId: 'withdraw',
      versionId: decision.versionId,
      reason: 'Revisit the timing.',
    });
    expect(withdrawn.status).toBe(200);
    const { withdrawal, view: current } = await withdrawn.json();
    expect(withdrawal.versionId).toBe(decision.versionId);
    expect(current.decisionWithdrawals).toEqual([withdrawal]);
    expect((await read()).decisionWithdrawals).toEqual([withdrawal]);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('a mention chain at its limit stops without asking over HTTP, and the next message carries it on', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-chain-'));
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
        ++replies <= 10 ? `@${input.agent.name === 'First' ? 'Second' : 'First'} go on.` : 'Done.',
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
    const created = (await (
      await call('POST', '/sessions', {
        projectId: 'default',
        title: 'Chain',
        meeting: {
          version: 1,
          participants: [
            { participantId: 'first', name: 'First', prompt: '', modelProfile: 'model-a' },
            { participantId: 'second', name: 'Second', prompt: '', modelProfile: 'model-b' },
          ],
          secretary: { modelProfile: 'model-a' },
        },
      })
    ).json()) as { session: { sessionId: string } };
    const path = `/sessions/${created.session.sessionId}/meeting`;
    const settled = (count: number) =>
      vi.waitFor(
        async () => {
          const view = (await (await call('GET', path)).json()) as MeetingView;
          expect(view.rounds).toHaveLength(count);
          expect(view.rounds.some((round) => round.active)).toBe(false);
          return view;
        },
        { timeout: 10_000 },
      );
    const message = (commandId: string, text: string, mentions: string[]) =>
      call('POST', `${path}/rounds`, { kind: 'message', commandId, mode: 'mock', text, mentions });
    expect((await message('c1', 'Go', ['first'])).status).toBe(200);
    const held = await settled(9);
    expect(held).not.toHaveProperty('hold');
    expect(held.rounds[8]?.chainLimit).toEqual({ participantId: 'first' });
    expect(server.coordinator.listRuns()).toHaveLength(9);
    expect((await call('POST', `${path}/continue`, { commandId: 'k1' })).status).toBe(404);

    const sent = await message('c2', 'Again', ['second']);
    expect(sent.status).toBe(200);
    const body = (await sent.json()) as { roundId: string; view: MeetingView };
    expect(body.view.rounds[9]?.roundId).toBe(body.roundId);
    expect(body.view.rounds[10]).toMatchObject({
      participantIds: ['second'],
      replyTo: { roundId: held.rounds[8]?.roundId, participantId: 'first' },
    });
    const after = await settled(12);
    expect(after.rounds[8]?.chainLimit).toEqual({ participantId: 'first' });
    expect(server.coordinator.listRuns()).toHaveLength(12);
    const replay = await message('c2', 'Again', ['second']);
    expect(((await replay.json()) as { roundId: string }).roundId).toBe(body.roundId);
    expect(server.coordinator.listRuns()).toHaveLength(12);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('calls a participant by the model names the server shows for its profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-model-'));
  await mkdir(join(root, '.corral-state'), { recursive: true });
  writeFileSync(
    join(root, '.corral-state', 'config.json'),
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

it('gives an image uploaded to the meeting to the answers of its message, and refuses another session’s', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-images-'));
  await mkdir(join(root, '.corral-state'), { recursive: true });
  writeFileSync(
    join(root, '.corral-state', 'config.json'),
    JSON.stringify({ schemaVersion: '0.1', modelProfiles: FAKE_PROFILES }),
  );
  const token = 'test-bootstrap-token-0123456789abcdef';
  const configDir = mkdtempSync(join(tmpdir(), 'corral-meeting-images-config-'));
  const fake = fakeOpenAI({ configDir, codexLogin: {}, imageInput: true });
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
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`${server.url}/api/v1${path}`, {
        ...init,
        headers: { ...headers, 'content-type': 'application/json', ...init.headers },
      });
    const created = async (body: unknown) =>
      (await (await call('/sessions', { method: 'POST', body: JSON.stringify(body) })).json())
        .session.sessionId as string;
    const meetingId = await created({
      projectId: 'default',
      title: 'Screens',
      meeting: {
        version: 1,
        participants: [
          { participantId: 'sol', name: 'Sol', prompt: '', modelProfile: 'model-a' },
          { participantId: 'luna', name: 'Luna', prompt: '', modelProfile: 'model-b' },
        ],
        secretary: { modelProfile: 'model-a' },
      },
    });
    const otherId = await created({ projectId: 'default', title: 'Elsewhere' });
    const upload = async (sessionId: string, png: string) =>
      (await (
        await call(`/sessions/${sessionId}/images?name=screen.png`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: Buffer.from(png, 'base64'),
        })
      ).json()) as ImageAttachment;
    const image = await upload(
      meetingId,
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
    );
    const foreign = await upload(
      otherId,
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWNgYPj/HwADAgH/FAeIXAAAAABJRU5ErkJggg==',
    );
    const send = async (commandId: string, images: ImageAttachment[]) => {
      const response = await call(`/sessions/${meetingId}/meeting/rounds`, {
        method: 'POST',
        body: JSON.stringify({
          commandId,
          kind: 'message',
          mode: 'live',
          text: 'What is this?',
          mentions: ['sol'],
          images,
        }),
      });
      expect(response.ok).toBe(true);
      const until = Date.now() + 10_000;
      for (;;) {
        const view: MeetingView = await (await call(`/sessions/${meetingId}/meeting`)).json();
        const round = view.rounds.find((item) => item.commandId === commandId);
        if ((round && !round.active) || Date.now() > until) return round;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    fake.answerWith('A single pixel.');
    const shown = await send('with_image', [image]);
    expect(shown?.images).toEqual([image]);
    const [answer] = shown?.answers ?? [];
    expect(answer).toMatchObject({
      participantId: 'sol',
      status: 'answered',
      text: 'A single pixel.',
    });
    expect(server.coordinator.getRunSnapshot(answer?.runId ?? '')?.input.images).toEqual([image]);
    const refused = await send('foreign_image', [foreign]);
    expect(refused?.answers).toEqual([
      expect.objectContaining({
        status: 'refused',
        runId: null,
        detail: 'image input is unavailable or its identity changed',
      }),
    ]);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
  }
});

it.each(['plain', 'large Git'])('publishes a cited answer from a %s folder', async (kind) => {
  const root = mkdtempSync(join(tmpdir(), 'meeting-read-'));
  const folder = mkdtempSync(join(tmpdir(), 'meeting-repo-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  writeFileSync(join(folder, 'source.txt'), 'Repository evidence 72');
  if (kind === 'large Git') {
    execFileSync('git', ['init', '-q', folder]);
    await mkdir(join(folder, 'output'));
    await mkdir(join(folder, 'src'));
    for (let i = 0; i < 501; i++) writeFileSync(join(folder, 'output', String(i)), 'generated');
    writeFileSync(join(folder, 'src', 'main.ts'), 'export const version = 1;');
    execFileSync('git', ['-C', folder, 'add', 'source.txt', 'src/main.ts']);
  }
  const server = await startCorralServer({
    workspace: root,
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    port: 0,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      script: async (input, host) => {
        const tools = input.agent.allowedWorkTools;
        expect(tools).not.toContain('search');
        const allowed = tools.includes('read_file');
        if (!allowed) {
          const denied = await host.invokeTool({ name: 'read_file', args: { path: 'source.txt' } });
          expect(denied.ok).toBe(false);
          return null;
        }
        if (kind === 'large Git') {
          const root = await host.invokeTool({ name: 'list_files', args: {} });
          if (!root.ok) throw Error(root.error.message);
          expect(root.result.truncated).toBe(true);
          expect(root.result.files).toHaveLength(500);
          expect(root.result.files).toContainEqual(expect.objectContaining({ path: 'source.txt' }));
          expect(root.result.files).toContainEqual(
            expect.objectContaining({ path: 'src/main.ts' }),
          );
        }
        const listed = await host.invokeTool({ name: 'list_files', args: { query: 'evidence' } });
        expect(listed).toMatchObject({ ok: true, result: { files: [{ path: 'source.txt' }] } });
        const missing = await host.invokeTool({ name: 'read_file', args: { path: 'missing.txt' } });
        expect(missing).toMatchObject({ ok: false, error: { code: 'TARGET_NOT_FOUND' } });
        const read = await host.invokeTool({ name: 'read_file', args: { path: 'source.txt' } });
        if (!read.ok) throw Error(read.error.message);
        const { modelCallId } = await host.prepareModelRequest();
        await host.observe({
          kind: 'model_completed',
          modelCallId,
          text: `source.txt: ${read.result.text}`,
          usage: { inputTokens: null, outputTokens: null },
        });
        return { outcome: 'succeeded', finalTextModelCallId: modelCallId };
      },
    }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const headers = {
      origin: server.url,
      cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '',
      'x-corral-csrf': login.headers.get('x-corral-csrf')!,
      'content-type': 'application/json',
    };
    const api = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${server.url}/api/v1${path}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await r.json();
      expect(r.ok, JSON.stringify(data)).toBe(true);
      return data;
    };
    const { session } = await api('POST', '/sessions', {
      projectId: 'default',
      title: 'Code review',
      meeting: {
        version: 1,
        participants: ['a', 'b'].map((id) => ({
          participantId: id,
          name: id,
          prompt: '',
          modelProfile: 'model-a',
        })),
        secretary: { modelProfile: 'model-a' },
      },
    });
    const path = `/sessions/${session.sessionId}/meeting`;
    await api('PUT', '/projects/default/workspace', { path: folder });
    await api('POST', `${path}/rounds`, {
      kind: 'message',
      mode: 'mock',
      commandId: 'linked',
      text: 'Read the source.',
      mentions: ['a'],
    });
    await vi.waitFor(async () => {
      const answer = (await api('GET', path)).rounds.at(-1).answers[0];
      expect(answer.status, JSON.stringify(answer)).toBe('answered');
      expect(answer).toMatchObject({
        text: 'source.txt: Repository evidence 72',
        readFiles: ['source.txt'],
      });
    }, 10_000);
  } finally {
    await server.close();
    rmSync(folder, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
