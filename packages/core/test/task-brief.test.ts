import type { AgentHost, AgentStartInput } from '@corral/contracts';
import { FakeClock, Gate, runRequest, SequentialIdFactory } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { Coordinator } from '../src/index.ts';

it('a review-only brief narrows real file permissions without changing the original request', async () => {
  const ready = new Gate(),
    done = new Gate();
  let host!: AgentHost, input!: AgentStartInput;
  const execute = vi.fn(async () => ({ text: 'existing file' }));
  const definition = runRequest();
  definition.main.allowedWorkTools = ['read_file', 'write_file'];
  definition.input.taskScope = 'review_only';
  definition.input.verificationScope = 'release';
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    files: { available: () => true, execute },
    agents: {
      start: async (i, h) => {
        input = i;
        host = h;
        ready.open();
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
  const started = coordinator.startRun({ ...definition, commandId: 'review' });
  expect(started.runId).not.toBeNull();
  await ready.wait();
  try {
    expect(input.taskBrief).toMatchObject({
      version: 1,
      taskScope: 'review_only',
      verificationScope: 'release',
      canModifyFiles: false,
      criteriaVersionId: input.criteriaVersionId,
    });
    expect(
      await host.invokeTool({ name: 'write_file', args: { path: 'file.txt', text: 'overwrite' } }),
    ).toMatchObject({ ok: false });
    expect(await host.invokeTool({ name: 'read_file', args: { path: 'file.txt' } })).toMatchObject({
      ok: true,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(definition.main.allowedWorkTools).toContain('write_file');
  } finally {
    done.open();
  }
});
