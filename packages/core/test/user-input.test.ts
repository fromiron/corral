import { type AgentHost, type AgentStartInput, QuestionTextAttachment } from '@corral/contracts';
import { FakeClock, Gate, linearCorral, SequentialIdFactory } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import {
  Coordinator,
  createTextAttachment,
  exportRunArchive,
  InMemoryRunStore,
  openRunArchive,
} from '../src/index.ts';

const question = {
  key: 'delivery',
  timeoutMs: 1000,
  questions: [
    {
      id: 'format',
      kind: 'single',
      prompt: 'Private delivery question',
      options: [
        { id: 'short', label: 'Short', recommended: true },
        { id: 'long', label: 'Long' },
      ],
    },
    { id: 'note', kind: 'text', prompt: 'Private note' },
  ],
};

async function setup(
  options: Pick<ConstructorParameters<typeof Coordinator>[0], 'normalizeAnswerImage'> = {},
) {
  const started = new Gate(),
    done = new Gate(),
    clock = new FakeClock();
  const store = new InMemoryRunStore();
  let host!: AgentHost, input!: AgentStartInput;
  const coordinator = new Coordinator({
    ...options,
    clock,
    timers: clock,
    store,
    ids: new SequentialIdFactory(),
    agents: {
      start: async (i, h) => {
        input = i;
        host = h;
        started.open();
        return {
          cancel: async () => done.open(),
          waitForSettlement: async () => {
            await done.wait();
            return { outcome: 'cancelled' as const };
          },
        };
      },
    },
  });
  const definition = linearCorral(['writer']);
  definition.roles[0]!.allowedCollaborationTools.push('ask_user');
  const start = coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'start',
    definition,
    mode: 'mock',
  });
  expect(start.receipt.status).toBe('applied');
  await started.wait();
  const events = () => store.readEvents(input.runId, 0);
  const waiting = host.invokeTool({ name: 'ask_user', args: question });
  await vi.waitFor(() =>
    expect(events().some((e) => e.type === 'user_input.requested')).toBe(true),
  );
  const event = events().find((e) => e.type === 'user_input.requested');
  if (!event || event.type !== 'user_input.requested') throw new Error('missing request');
  const command = {
    schemaVersion: '0.1' as const,
    commandId: 'answer',
    runId: input.runId,
    type: 'answer_user' as const,
    expectedControlRevision: 0,
    payload: {
      requestId: event.payload.requestId,
      executionId: input.executionId,
      attemptNo: input.attemptNo,
      schemaHash: event.payload.schemaHash,
      answers: [
        { questionId: 'format', optionIds: ['short'] },
        { questionId: 'note', text: 'Private answer' },
      ],
    },
  };
  return { coordinator, store, clock, done, events, waiting, command, event, input };
}

it('user input is private and a matching answer resolves once, including after its reminder deadline', async () => {
  const s = await setup();
  try {
    expect(JSON.stringify(s.events())).not.toContain('Private delivery');
    s.clock.advance(1001);
    expect(s.coordinator.findSnapshot(s.input.runId)?.projection?.status).toBe('awaiting_user');
    expect(s.events().some((e) => e.type === 'user_input.answered')).toBe(false);
    expect(s.coordinator.getSnapshot(s.input.runId).projection.questionReplyCount).toBeUndefined();
    for (const payload of [
      { ...s.command.payload, schemaHash: '0'.repeat(64) },
      { ...s.command.payload, attemptNo: 999 },
      { ...s.command.payload, answers: [{ questionId: 'format', optionIds: ['unknown'] }] },
    ])
      expect(
        s.coordinator.submit({
          ...s.command,
          commandId: `invalid_${payload.attemptNo}_${payload.schemaHash}_${payload.answers.length}`,
          payload,
        }).status,
      ).toBe('rejected');
    const receipt = s.coordinator.submit(s.command);
    expect(receipt.status).toBe('applied');
    expect(await s.waiting).toMatchObject({
      ok: true,
      result: { status: 'answered', answers: s.command.payload.answers },
    });
    expect(s.coordinator.submit(s.command)).toEqual(receipt);
    expect(s.coordinator.submit({ ...s.command, commandId: 'second_tab' }).status).toBe('rejected');
    expect(s.events().filter((e) => e.type === 'user_input.answered')).toHaveLength(1);
    expect(JSON.stringify(s.events())).not.toContain('Private answer');
    const snapshot = s.coordinator.getSnapshot(s.input.runId);
    expect(snapshot.projection.questionReplyCount).toBe(1);
    expect(JSON.stringify(snapshot.projection)).not.toContain('Private answer');
    const archive = openRunArchive(
      exportRunArchive(s.store, s.input.runId, { privateTranscript: true }),
    );
    if (archive.visibility !== 'private') throw new Error('private history missing');
    expect(archive.projection.questionReplyCount).toBe(1);
  } finally {
    s.done.open();
  }
});

it('accepts owned attachments only on the current question, stores bodies privately and supplies them to the waiting tool', async () => {
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZxkAAAAASUVORK5CYII=';
  const fileBody = 'Private diagnostic /home/private/log.txt';
  const file = QuestionTextAttachment.parse(
    createTextAttachment('log.txt', 'text/plain', fileBody),
  );
  const image = { kind: 'image_attachment' as const, name: 'capture.png', data };
  const normalized = vi.fn(() => ({
    data,
    bytes: 68,
    width: 1,
    height: 1,
    sha256: 'cbcd8e1d517ee2a94209c6174f5b66190e33f2dbf03a90897d9efd993fb0b580',
  }));
  const s = await setup({ normalizeAnswerImage: normalized });
  try {
    const [selection, note] = s.command.payload.answers;
    if (!selection || !note) throw new Error('missing fixture answers');
    const command = {
      ...s.command,
      payload: {
        ...s.command.payload,
        answers: [selection, { questionId: 'note', attachments: [file, image] }],
      },
    };
    for (const bad of [
      { ...command, commandId: 'wrong_run', runId: 'different_run' },
      { ...command, commandId: 'wrong_revision', expectedControlRevision: 999 },
      { ...command, commandId: 'wrong_attempt', payload: { ...command.payload, attemptNo: 999 } },
      {
        ...command,
        commandId: 'wrong_execution',
        payload: { ...command.payload, executionId: 'exec_other' },
      },
      {
        ...command,
        commandId: 'wrong_schema',
        payload: { ...command.payload, schemaHash: '0'.repeat(64) },
      },
      {
        ...command,
        commandId: 'wrong_question',
        payload: {
          ...command.payload,
          answers: [{ questionId: 'format', attachments: [file] }, note],
        },
      },
      {
        ...command,
        commandId: 'wrong_text_hash',
        payload: {
          ...command.payload,
          answers: [
            selection,
            { questionId: 'note', attachments: [{ ...file, sha256: '0'.repeat(64) }] },
          ],
        },
      },
    ])
      expect(s.coordinator.submit(bad).status).toBe('rejected');
    expect(normalized).not.toHaveBeenCalled();
    expect(s.coordinator.submit(command).status).toBe('applied');
    expect(await s.waiting).toMatchObject({
      ok: true,
      result: {
        status: 'answered',
        images: [{ data }],
        textAttachments: [{ questionId: 'note', text: fileBody }],
      },
    });
    expect(s.coordinator.getSnapshot(s.input.runId).projection.questionReplyCount).toBe(1);
    const answered = s.events().find((e) => e.type === 'user_input.answered');
    if (!answered) throw new Error('missing answer');
    const body = JSON.parse(
      s.store.getArtifactText(s.input.runId, answered.payload.answerRef) ?? 'null',
    );
    const [textRef, imageRef] = body.answers[1].attachments.map(
      (item: { ref: string }) => item.ref,
    );
    expect(s.store.getArtifactText(s.input.runId, textRef)).toContain(fileBody);
    expect(s.store.getArtifactText(s.input.runId, imageRef)).toContain(data);
    expect(JSON.stringify(body)).not.toContain(fileBody);
    for (const records of [
      s.events(),
      exportRunArchive(s.store, s.input.runId),
      openRunArchive(exportRunArchive(s.store, s.input.runId)),
    ]) {
      const json = JSON.stringify(records);
      expect(json).not.toContain(data);
      expect(json).not.toContain('log.txt');
      expect(json).not.toContain('/home/private');
    }
  } finally {
    s.done.open();
  }
});

it('answering does not undo a user pause, and cancellation closes the owned question', async () => {
  const s = await setup();
  s.coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'pause',
    runId: s.input.runId,
    type: 'pause',
    payload: { scope: 'run' },
  });
  const revision = s.coordinator.findSnapshot(s.input.runId)?.projection.controlRevision;
  if (revision === undefined) throw new Error('missing revision');
  expect(s.coordinator.submit({ ...s.command, expectedControlRevision: revision }).status).toBe(
    'applied',
  );
  expect(await s.waiting).toMatchObject({ ok: true });
  expect(s.coordinator.findSnapshot(s.input.runId)?.projection?.status).toBe('paused');
  s.done.open();
  const c = await setup();
  c.coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'cancel',
    runId: c.input.runId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'cancel fixture' },
  });
  const cancelled = await c.waiting;
  expect(cancelled).toMatchObject({ ok: true, result: { status: 'cancelled' } });
  expect(
    c
      .events()
      .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === cancelled.toolCallId),
  ).toMatchObject([{ payload: { error: 'tool_cancelled', errorCode: 'TARGET_TERMINAL' } }]);
  expect(c.coordinator.submit(c.command).status).toBe('rejected');
  expect(c.events().filter((e) => e.type === 'user_input.closed')).toHaveLength(1);
  expect(c.coordinator.getSnapshot(c.input.runId).projection.questionReplyCount).toBeUndefined();
});
