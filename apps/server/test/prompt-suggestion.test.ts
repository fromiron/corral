import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Http, HttpSseTransport, MeetingsApi, RestCorralRepository } from '@corral/client';
import type { ModelAttempt, TextAttachment } from '@corral/contracts';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { currentSuggestionSource } from '../src/prompt-suggestion.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '../src/testing.ts';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const attachmentBody = 'Private attachment contents';
const attachment: TextAttachment = {
  kind: 'text_attachment',
  name: 'private-notes.txt',
  mime: 'text/plain',
  text: attachmentBody,
  bytes: Buffer.byteLength(attachmentBody),
  sha256: createHash('sha256').update(attachmentBody).digest('hex'),
};
const prompt = '온도를 어떻게 조절해?';
const answer = '아래쪽의 다이얼로 조절할 수 있어요.';
const suggestion = '적정 온도도 알려줘';

async function setup(existingWorkspace?: string) {
  const root = mkdtempSync(join(tmpdir(), 'corral-suggestion-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakeOpenAI({
    configDir: join(root, 'config'),
    env: { OPENAI_API_KEY: 'fake-test-key' },
    finishHostResponseAfterAbort: true,
  });
  const token = 'test-suggestion-0123456789abcdef';
  const workspace = existingWorkspace ?? join(root, 'workspace');
  const server = await startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: token,
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
    agents: new ScriptedAgentAdapter({ turns: 1, collaborate: false, appendNotes: false }),
  });
  cleanup.push(() => server.close());
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert(login.ok);
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const repo = new RestCorralRepository(options);
  const meetings = new MeetingsApi(options);
  const http = new Http(options);
  const transport = new HttpSseTransport(options);
  const created = await repo.createSession({ projectId: 'default', title: 'Private title' });
  assert(created.ok);
  const id = created.session.sessionId;
  const turn = async (commandId: string, brief = prompt, mode: 'live' | 'mock' = 'live') => {
    if (mode === 'live') fake.answerWith(answer);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId,
      sessionId: id,
      mode,
      brief,
      choice: { modelProfile: 'model-b' },
      references: [attachment],
    });
    assert(runId);
    await waitForProjection(
      new InProcessTransport(server.coordinator),
      runId,
      (p) => p.status === 'succeeded',
    );
    return { kind: 'run' as const, id: runId };
  };
  const request = (body: unknown, sessionId = id) =>
    http.request(`/sessions/${sessionId}/prompt-suggestion`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  const attempts = async () => {
    const { items } = await http.json<{ items: ModelAttempt[] }>(`/model-attempts?sessionId=${id}`);
    return items.filter((item) => item.intent.owner.kind === 'draft');
  };
  return { fake, repo, server, meetings, id, turn, request, attempts, workspace, http };
}

it('suggests once from a completed live turn, with no attachments, conversation edits or stored suggestion', async () => {
  const s = await setup();
  const source = await s.turn('first', `${prompt} token=abcdefgh12345678`);
  const before = await s.repo.getSession(s.id);
  const stream = vi.spyOn(s.fake.live.models, 'streamSimple');
  s.fake.replyText(suggestion);
  const [response, duplicate] = await Promise.all([
    s.request(source),
    s.repo.promptSuggestion(s.id, source),
  ]);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.json()).toEqual({ text: suggestion });
  expect(duplicate).toEqual({ text: suggestion });
  expect(await s.repo.promptSuggestion(s.id, source)).toEqual({ text: suggestion });
  expect(s.fake.seen.hostRequests).toHaveLength(1);
  const [request] = s.fake.seen.hostRequests;
  expect(request?.model).toBe('gpt-test-b');
  expect(request?.maxTokens).toBeLessThanOrEqual(128);
  expect(request?.text).toContain(prompt);
  expect(request?.text).toContain(answer);
  for (const privateText of [attachment.name, attachmentBody, 'abcdefgh12345678', 'Private title'])
    expect(request?.text).not.toContain(privateText);
  expect(stream.mock.calls[0]?.[1].tools ?? []).toEqual([]);
  expect(await s.attempts()).toMatchObject([
    {
      status: 'completed',
      usage: { source: 'reported' },
      policy: { maxRetries: 0 },
    },
  ]);
  expect(await s.repo.getSession(s.id)).toEqual(before);
  expect(s.server.coordinator.listRuns()).toHaveLength(1);
  const db = openReadOnlyDatabase(join(s.workspace, '.corral-state', 'corral.db'));
  try {
    const rows = db.prepare('SELECT * FROM model_operations').all();
    expect(rows).toHaveLength(1);
    for (const text of [suggestion, prompt, answer])
      expect(JSON.stringify(rows)).not.toContain(text);
  } finally {
    db.close();
  }
  await s.server.close();
  const restarted = await setup(s.workspace);
  expect(await restarted.repo.promptSuggestion(s.id, source)).toEqual({ text: null });
  expect(restarted.fake.seen.hostRequests).toHaveLength(0);
});

it('never substitutes another model when the answering profile is reassigned', async () => {
  const s = await setup();
  const source = await s.turn('first');
  const { revision } = await s.http.json<{ revision: string }>('/model-config');
  const changed = await s.http.request('/model-config', {
    method: 'PUT',
    body: JSON.stringify({
      revision,
      modelProfiles: [{ id: 'model-b', provider: 'openai', model: 'gpt-test-a' }],
      modelProviders: [],
    }),
  });
  expect(changed.status).toBe(200);
  expect(await s.repo.promptSuggestion(s.id, source)).toEqual({ text: null });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
});

it('refuses arbitrary input and skips foreign, superseded, mock and archived turns', async () => {
  const s = await setup();
  const first = await s.turn('first');
  expect((await s.request({ ...first, prompt, profileId: 'model-a' })).status).toBe(400);
  const other = await s.repo.createSession({ projectId: 'default', title: 'Other' });
  assert(other.ok);
  expect(await s.repo.promptSuggestion(other.session.sessionId, first)).toEqual({ text: null });
  expect(await s.repo.promptSuggestion(s.id, { ...first, kind: 'round' })).toEqual({ text: null });
  const second = await s.turn('second', 'Simulated question', 'mock');
  expect(await s.repo.promptSuggestion(s.id, first)).toEqual({ text: null });
  expect(await s.repo.promptSuggestion(s.id, second)).toEqual({ text: null });
  const last = await s.turn('last');
  const queued = await s.repo.addSessionEntry(s.id, {
    text: 'Next request',
    state: 'queued',
    intent: 'queue',
  });
  assert(queued.ok);
  expect(await s.repo.promptSuggestion(s.id, last)).toEqual({ text: null });
  const entry = queued.session.entries.at(-1);
  assert(entry);
  assert((await s.repo.updateSessionEntry(s.id, entry.entryId, { state: 'dismissed' })).ok);
  const session = await s.repo.getSession(s.id);
  assert(session);
  assert(
    (await s.repo.updateSession(s.id, { archived: true, expectedRevision: session.revision })).ok,
  );
  expect(await s.repo.promptSuggestion(s.id, last)).toEqual({ text: null });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
});

it('uses only the last answering meeting participant and the human message, after everyone settles', async () => {
  const s = await setup();
  const meeting = await s.repo.createSession({
    projectId: 'default',
    title: 'Meeting',
    meeting: {
      version: 1,
      participants: [
        {
          participantId: 'sol',
          name: 'Sol',
          prompt: 'Private instructions',
          modelProfile: 'model-a',
        },
        { participantId: 'luna', name: 'Luna', prompt: 'Private role', modelProfile: 'model-b' },
      ],
      secretary: { modelProfile: 'no-secretary' },
    },
  });
  assert(meeting.ok);
  const id = meeting.session.sessionId;
  const hold = new Gate();
  cleanup.push(() => hold.open());
  s.fake.holdNextWorkerText(() => hold.wait());
  s.fake.setResponses([fauxAssistantMessage('First reply'), fauxAssistantMessage('Second reply')]);
  const round = await s.meetings.send(id, {
    commandId: 'round',
    kind: 'message',
    mode: 'live',
    text: prompt,
    mentions: ['sol', 'luna'],
    attachments: [attachment],
  });
  assert(round.ok && round.roundId);
  const source = { kind: 'round' as const, id: round.roundId };
  const active = await s.request(source, id);
  expect(active.status).toBe(200);
  expect(await active.json()).toEqual({ text: null });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
  hold.open();
  const answers = await vi.waitFor(async () => {
    const latest = (await s.meetings.view(id))?.rounds.at(-1);
    assert(latest && !latest.active);
    expect(latest.answers.map((a) => a.status)).toEqual(['answered', 'answered']);
    return latest.answers;
  });
  assert(answers[0]?.text && answers[1]?.text && answers[1].runId);
  expect(answers.map((a) => a.participantId).sort()).toEqual(['luna', 'sol']);
  expect(await s.repo.promptSuggestion(id, { kind: 'run', id: answers[1].runId })).toEqual({
    text: null,
  });
  s.fake.replyText(suggestion);
  expect(await s.repo.promptSuggestion(id, source)).toEqual({ text: suggestion });
  expect(s.fake.seen.hostRequests).toHaveLength(1);
  const [call] = s.fake.seen.hostRequests;
  expect(call?.model).toBe(answers[1].participantId === 'sol' ? 'gpt-test-a' : 'gpt-test-b');
  expect(call?.text).toContain(prompt);
  expect(call?.text).toContain(answers[1].text);
  for (const privateText of [
    answers[0].text,
    attachmentBody,
    'Private instructions',
    'Private role',
  ])
    expect(call?.text).not.toContain(privateText);

  const saved = await s.repo.getSession(id);
  assert(saved?.meeting);
  const queued = { commandId: 'queued', mode: 'live' as const, text: '다음 메시지', mentions: [] };
  expect(
    currentSuggestionSource(
      s.server.coordinator,
      {
        ...saved,
        meeting: { ...saved.meeting, queued },
      },
      source,
    ),
  ).toBe(false);

  const delayed = new Gate();
  cleanup.push(() => delayed.open());
  s.fake.holdNextWorkerText(() => delayed.wait());
  s.fake.setResponses([fauxAssistantMessage('Delayed'), fauxAssistantMessage('Ready')]);
  const more = await s.meetings.send(id, {
    commandId: 'second',
    kind: 'message',
    mode: 'live',
    text: '한 번 더',
    mentions: ['sol', 'luna'],
  });
  assert(more.ok && more.roundId);
  await vi.waitFor(async () => {
    const latest = (await s.meetings.view(id))?.rounds.at(-1);
    expect(latest?.answers.map((a) => a.status).sort()).toEqual(['answered', 'running']);
  });
  const pendingRound = { kind: 'round' as const, id: more.roundId };
  expect(await s.repo.promptSuggestion(id, pendingRound)).toEqual({ text: null });
  expect(await s.repo.promptSuggestion(id, source)).toEqual({ text: null });
  const stopping = s.meetings.stop(id, more.roundId);
  await vi.waitFor(async () =>
    expect((await s.meetings.view(id))?.rounds.at(-1)?.stoppedAt).toBeTruthy(),
  );
  delayed.open();
  assert((await stopping).ok);
  await vi.waitFor(async () =>
    expect((await s.meetings.view(id))?.rounds.at(-1)?.active).toBe(false),
  );
  expect(await s.repo.promptSuggestion(id, pendingRound)).toEqual({ text: null });
  expect(s.fake.seen.hostRequests).toHaveLength(1);
});

it.each(['abort', 'supersede', 'shutdown'] as const)(
  'discards a late response after %s and never resends it',
  async (action) => {
    const s = await setup();
    const source = await s.turn('first');
    const stream = vi.spyOn(s.fake.live.models, 'streamSimple');
    const release = new Gate();
    cleanup.push(() => release.open());
    s.fake.setResponses([
      async () => {
        await release.wait();
        return fauxAssistantMessage(suggestion);
      },
    ]);
    const controller = new AbortController();
    const pending = s.repo
      .promptSuggestion(s.id, source, controller.signal)
      .catch((error) => error);
    await vi.waitFor(() => expect(s.fake.seen.hostRequests).toHaveLength(1));
    if (action === 'abort') {
      controller.abort();
      expect(await pending).toMatchObject({ name: 'AbortError' });
      await vi.waitFor(async () =>
        expect(await s.attempts()).toMatchObject([{ status: 'cancelled' }]),
      );
    } else if (action === 'shutdown') {
      const closing = s.server.close();
      try {
        await vi.waitFor(() => expect(stream.mock.calls[0]?.[2]?.signal?.aborted).toBe(true));
      } finally {
        release.open();
        await closing;
      }
      expect(await pending).not.toEqual({ text: suggestion });
      expect(s.fake.seen.hostRequests).toHaveLength(1);
      return;
    } else {
      await s.turn('superseding', 'A newer request', 'mock');
    }
    release.open();
    if (action === 'supersede') expect(await pending).toEqual({ text: null });
    expect(await s.repo.promptSuggestion(s.id, source)).toEqual({ text: null });
    expect(s.fake.seen.hostRequests).toHaveLength(1);
  },
);

it('returns no text for unsuitable completions or a retryable provider error', async () => {
  const s = await setup();
  const rejected = [
    'NONE',
    '다음 질문: 더 알려줘',
    '/clear',
    'one\ntwo',
    '온도를 어떻게 조절해!',
    'word '.repeat(21),
    'Suggested prompt: ask for more',
    'Here is a suggestion: 더 자세히 설명해줘',
    'git status',
    '사용자 입력: 더 알려줘',
    'token=abcdefgh12345678',
  ];
  for (const [index, text] of rejected.entries()) {
    const source = await s.turn(`invalid_${index}`);
    s.fake.replyText(text);
    expect(await s.repo.promptSuggestion(s.id, source), text).toEqual({ text: null });
  }
  const source = await s.turn('rate_limited');
  s.fake.setResponses([
    {
      ...fauxAssistantMessage(''),
      stopReason: 'error',
      errorMessage: JSON.stringify({
        code: 'RATE_LIMIT',
        status: 429,
        retryAfterMs: 0,
      }),
    },
    fauxAssistantMessage(suggestion),
  ]);
  expect(await s.repo.promptSuggestion(s.id, source)).toEqual({ text: null });
  expect(s.fake.seen.hostRequests).toHaveLength(rejected.length + 1);
});
