import type { AgentStartInput } from '@corral/contracts';
import { Coordinator, InMemoryRunStore, InProcessTransport } from '@corral/core';
import { ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import { guideSteps } from './guide.ts';
import { guidePause } from './guide-pause.ts';
import { createDemoReply, DEMO_TURNS } from './script.ts';
import { demoTemplate } from './templates.ts';

// features/canvas.md (저장과 이동): the guide's "pause when the round 2 Writer starts" holds the
// run before that Writer's next request, however late the page notices the Writer.

const REPLY_MS = 50;
// Longer than two replies: the page noticed the round 2 Writer only after its next request began.
const PAGE_LATE_MS = 4 * REPLY_MS;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function steerState(pausedBy: 'page' | 'worker') {
  let transport: InProcessTransport | null = null;
  const guide = guidePause((command) => (transport as InProcessTransport).sendCommand(command));
  transport = new InProcessTransport(
    new Coordinator({
      store: new InMemoryRunStore(),
      clock: { nowIso: () => new Date().toISOString(), monotonicMs: () => performance.now() },
      ids: new SequentialIdFactory('guide'),
      timers: {
        after(ms, fn) {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
      },
      agents: new ScriptedAgentAdapter({
        turns: DEMO_TURNS,
        reply: createDemoReply(),
        appendNotes: false,
        beforeReply: (_turn: number, input: AgentStartInput) => {
          guide.beforeReply(input);
          return wait(REPLY_MS);
        },
      }),
    }),
  );
  if (pausedBy === 'worker') guide.arm(true);
  const started = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'start',
    definition: demoTemplate('research-team').definition,
    mode: 'mock',
  });
  const runId = started.runId as string;
  let next = 0;
  const command = (type: 'pause' | 'resume' | 'steer', payload: Record<string, unknown>) =>
    (transport as InProcessTransport).sendCommand({
      schemaVersion: '0.1',
      commandId: `page_${++next}`,
      runId,
      type,
      payload,
    } as Parameters<InProcessTransport['sendCommand']>[0]);
  let target: string | null = null;
  let steered = false;
  for (;;) {
    await wait(5);
    const { projection } = await transport.getSnapshot(runId);
    const steer = guideSteps(projection).find((step) => step.id === 'steer');
    if (!target && steer?.steerTarget) {
      target = steer.steerTarget;
      await wait(PAGE_LATE_MS);
      if (pausedBy === 'page') await command('pause', { scope: 'run' });
    }
    if (target && !steered && projection.status === 'paused') {
      steered = true;
      await command('steer', {
        targetExecutionId: target,
        text: 'Lead with cost.',
        delivery: 'next_request',
      });
      await command('resume', { scope: 'run' });
    }
    if (['succeeded', 'failed', 'cancelled'].includes(projection.status))
      return guideSteps(projection).find((step) => step.id === 'steer')?.state;
  }
}

it('a pause the page sends late misses the round 2 Writer: the race the worker hook removes', async () => {
  expect(await steerState('page')).toBe('missed');
}, 30_000);

it('the worker pauses at the round 2 Writer’s first request, so a late page still steers it', async () => {
  expect(await steerState('worker')).toBe('done');
}, 30_000);
