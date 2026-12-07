import { AnswerUserCommand, IMAGE_MAX_BYTES } from '@corral/contracts';
import { createTextAttachment } from '@corral/core';
import { expect, it } from 'vitest';
import { HttpSseTransport } from '../src/index.ts';
import { type CommandRecovery, createStartRecovery } from '../src/recovery.ts';

it.each(['original_answer', 'fresh_answer'])(
  'recovers an attachment answer receipt for retry ID %s without storing or reposting the answer',
  async (retryId) => {
    type Record = ReturnType<CommandRecovery['commands']>[number];
    let raw = '[]';
    const commands: CommandRecovery = {
      commands: () => JSON.parse(raw) as Record[],
      pending: (entry) => {
        raw = JSON.stringify([entry]);
        if (raw.length > 2 * 1024 * 1024) throw new Error('journal quota');
      },
      confirmed: () => {
        raw = '[]';
      },
    };
    const text = 'private recovery fixture text';
    const data = `iVBORw0KGgoA${'AAAA'.repeat(Math.floor((IMAGE_MAX_BYTES - 16) / 3))}`;
    const command = AnswerUserCommand.parse({
      schemaVersion: '0.1',
      type: 'answer_user',
      runId: 'run_question',
      commandId: 'original_answer',
      expectedControlRevision: 2,
      payload: {
        requestId: 'question_one',
        executionId: 'exec_one',
        attemptNo: 1,
        schemaHash: 'a'.repeat(64),
        answers: [
          {
            questionId: 'source',
            attachments: [
              createTextAttachment('notes.txt', 'text/plain', text),
              ...['first.png', 'second.png'].map((name) => ({
                kind: 'image_attachment',
                name,
                data,
              })),
            ],
          },
        ],
      },
    });
    expect(JSON.stringify(command).length).toBeGreaterThan(2 * 1024 * 1024);
    let posted = 0;
    const lookedUp: string[] = [];
    const receipt = { status: 'applied', commandId: command.commandId, runId: command.runId };
    const client = () =>
      new HttpSseTransport(
        {
          baseUrl: 'http://fixture.invalid',
          fetch: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/session')) return Response.json({ csrfToken: 'fixture' });
            if (init?.method === 'POST') {
              expect(JSON.parse(String(init.body))).toEqual(command);
              posted++;
              throw new TypeError('answer response lost');
            }
            lookedUp.push(path);
            return posted ? Response.json(receipt) : new Response(null, { status: 404 });
          },
        },
        { commands, starts: createStartRecovery({ getItem: () => null, setItem: () => {} }, 'h') },
      );
    await expect(client().sendCommand(command)).rejects.toThrow('answer response lost');
    expect(lookedUp).toEqual([]);
    expect(JSON.parse(raw)).toEqual([
      {
        runId: 'run_question',
        commandId: 'original_answer',
        digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    expect(raw).not.toContain(text);
    expect(raw).not.toContain('iVBORw0');
    await expect(client().sendCommand({ ...command, commandId: retryId })).resolves.toEqual(
      receipt,
    );
    expect(posted).toBe(1);
    expect(lookedUp).toEqual(['/api/v1/runs/run_question/commands/original_answer']);
    expect(raw).toBe('[]');
  },
);

it.each(['auto', 'explain'] as const)(
  '%s recovers a lost start response when a retry supplies a fresh ID',
  async (kind) => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    let posts = 0;
    const receipts = new Map<string, { runId: string; receipt: { commandId: string } }>();
    const http: typeof fetch = async (url, init = {}) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/session')) return Response.json({ csrfToken: 'fixture' });
      if (path.includes('/start-commands/')) {
        const receipt = receipts.get(path.split('/').at(-1) ?? '');
        return receipt ? Response.json(receipt) : new Response(null, { status: 404 });
      }
      expect(init.method).toBe('POST');
      const { commandId } = JSON.parse(String(init.body));
      const result = { runId: `run_${++posts}`, receipt: { commandId } };
      receipts.set(commandId, result);
      if (posts === 1) throw new TypeError('response lost after commit');
      return Response.json(result);
    };
    const transport = () =>
      new HttpSseTransport(
        { baseUrl: 'http://fixture.invalid', fetch: http },
        {
          commands: { commands: () => [], pending: () => {}, confirmed: () => {} },
          starts: createStartRecovery(storage, 'host_one'),
        },
      );
    const start = (client: HttpSseTransport, commandId: string) =>
      kind === 'auto'
        ? client.startAuto({
            commandId,
            sessionId: 'session_one',
            brief: 'Fixture request',
            choice: { modelProfile: 'primary' },
            mode: 'mock',
          })
        : client.startExplain({
            commandId,
            sessionId: 'session_one',
            question: 'Fixture question',
            modelProfile: 'primary',
            mode: 'mock',
          });
    await expect(start(transport(), 'cmd_original')).rejects.toThrow('response lost');
    expect((await start(transport(), 'cmd_new')).runId).toBe('run_1');
    expect(posts).toBe(1);
    expect(storage.getItem('corral:start-recovery:v1:host_one')).toBe('{}');
  },
);

it('cancelling a fresh-ID retry targets the original pending Auto start', async () => {
  const values = new Map<string, string>();
  const starts = createStartRecovery(
    {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
    },
    'host_one',
  );
  const original = {
    commandId: 'cmd_original',
    sessionId: 'session_one',
    brief: 'Fixture',
    choice: { modelProfile: 'primary' },
    mode: 'mock' as const,
  };
  starts.pending('/runs/auto', original);
  let resolveLookup: (response: Response) => void = () => {};
  const lookup = new Promise<Response>((resolve) => {
    resolveLookup = resolve;
  });
  const paths: string[] = [];
  const client = new HttpSseTransport(
    {
      baseUrl: 'http://fixture.invalid',
      fetch: async (url) => {
        const path = new URL(String(url)).pathname;
        paths.push(path);
        if (path.endsWith('/session')) return Response.json({ csrfToken: 'fixture' });
        if (path.includes('/start-commands/')) return lookup;
        return Response.json({ start: null, cancellation: null });
      },
    },
    { commands: { commands: () => [], pending: () => {}, confirmed: () => {} }, starts },
  );
  const start = client.startAuto({ ...original, commandId: 'cmd_fresh' });
  try {
    await client.cancelAuto({
      commandId: 'cmd_fresh',
      sessionId: 'session_one',
      cancelCommandId: 'cmd_cancel',
    });
    expect(paths).toContain('/api/v1/runs/auto/cmd_original/cancel');
    expect(paths).not.toContain('/api/v1/runs/auto/cmd_fresh/cancel');
  } finally {
    resolveLookup(Response.json({ runId: 'run_one', receipt: { commandId: 'cmd_original' } }));
    await start;
  }
});

it('an explicit retry recovers only the exact unresolved saved request in this host', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const original = {
    commandId: 'cmd_original',
    schemaVersion: '0.1',
    corralId: 'corral_one',
    definitionRevision: 3,
    mode: 'mock',
    startFrom: { runId: 'run_previous', artifactVersionId: 'artifact_one' },
    harnessOverrides: { profileId: 'profile_one' },
  };
  createStartRecovery(storage, 'host_one').pending('/runs', original);
  const fresh = { ...original, commandId: 'cmd_new' };
  const journal = createStartRecovery(storage, 'host_one');
  expect(journal.prepare('/runs', fresh)).toEqual(original);
  expect(createStartRecovery(storage, 'host_other').prepare('/runs', fresh)).toEqual(fresh);
  for (const changed of [
    { ...fresh, definitionRevision: 4 },
    { ...fresh, mode: 'live' },
    { ...fresh, corralId: 'corral_two' },
    { ...fresh, startFrom: { ...fresh.startFrom, artifactVersionId: 'artifact_two' } },
    { ...fresh, harnessOverrides: { profileId: 'profile_two' } },
  ])
    expect(journal.prepare('/runs', changed)).toEqual(changed);
  expect(journal.prepare('/runs/auto', fresh)).toEqual(fresh);
  journal.confirmed(original.commandId);
  expect(journal.prepare('/runs', fresh)).toEqual(fresh);
});
