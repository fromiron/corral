import type {
  AgentAdapter,
  AgentHost,
  AgentSettlement,
  RunCommand,
  RunEvent,
  StartRunRequest,
} from '@corral/contracts';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import {
  type AdmissionConfig,
  Coordinator,
  canonicalJson,
  InProcessTransport,
  type RunProjection,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';
import { NO_PROGRESS_APPROVAL } from './no-progress-gate.ts';
import { investigationRequest } from './request-fixtures.ts';

// Compare the complete event history with a reviewed admission trace.
// Re-recording is deliberate:
//   CORRAL_UPDATE_GOLDEN=1 pnpm exec vitest run --project core admission-golden -u
// Without CORRAL_UPDATE_GOLDEN a missing file fails instead of being written. Core stays
// runtime-neutral, so files are read through Vite and written by Vitest snapshots.

declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>;
  }
}

const RECORDED = import.meta.glob('./golden/cr052/*.events.jsonl', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const terminal = (p: RunProjection) =>
  ['succeeded', 'failed', 'cancelled'].includes(p.status) && p.lastSeq > 0;
const pendingApproval = (p: RunProjection) =>
  p.status === 'awaiting_user'
    ? (Object.values(p.approvals).find((a) => a.status === 'pending') ?? null)
    : null;

async function drain() {
  for (let i = 0; i < 300; i++) await Promise.resolve();
}

function runtime(agents: AgentAdapter, clock = new FakeClock(), admission?: AdmissionConfig) {
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    agents,
    policy: SPEC_HARD_CAPS,
    ...(admission ? { admission } : {}),
  });
  return { coordinator, transport: new InProcessTransport(coordinator), clock };
}

function scripted(options: Partial<ScriptedAgentOptions> = {}) {
  return new ScriptedAgentAdapter({ turns: 1, ...options });
}

async function start(transport: InProcessTransport, body: StartRunRequest) {
  const { runId, receipt } = await transport.startRun(body);
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) });
  let n = 0;
  const send = (type: RunCommand['type'], payload: unknown, expectedControlRevision?: number) =>
    transport.sendCommand({
      schemaVersion: '0.1',
      commandId: `cmd_${type}_${++n}`,
      runId,
      type,
      payload,
      ...(expectedControlRevision === undefined ? {} : { expectedControlRevision }),
    } as RunCommand);
  return { runId, events, send };
}

/** Approves the next pending approval; returns false once the run ends without one. */
async function approveNext(transport: InProcessTransport, runId: string, send: Sender) {
  const p = await waitForProjection(
    transport,
    runId,
    (x) => pendingApproval(x) !== null || terminal(x),
  );
  const approval = pendingApproval(p);
  if (!approval) return false;
  const receipt = await send(
    'resolve_approval',
    {
      approvalId: approval.approvalId,
      decision: 'approve',
      subjectVersionId: approval.subjectVersionIds[0],
    },
    p.controlRevision,
  );
  // A refused approval would come back as pending again; fail instead of looping.
  if (receipt.status === 'rejected') throw new Error(JSON.stringify(receipt.error));
  await waitForProjection(
    transport,
    runId,
    (x) => x.approvals[approval.approvalId]?.status !== 'pending',
  );
  return true;
}

type Sender = Awaited<ReturnType<typeof start>>['send'];

/** A hand-driven agent for paths a script cannot reach (no progress). */
function manualAgents() {
  const hosts: AgentHost[] = [];
  const agents: AgentAdapter = {
    async start(_input, host) {
      hosts.push(host);
      let settle!: (result: AgentSettlement) => void;
      const done = new Promise<AgentSettlement>((resolve) => {
        settle = resolve;
      });
      return {
        cancel: async () => settle({ outcome: 'cancelled' }),
        waitForSettlement: () => done,
      };
    },
  };
  return { agents, hosts };
}

const SCENARIOS: Record<string, () => Promise<RunEvent[]>> = {
  async 'main-two-turns'() {
    const { transport } = runtime(scripted({ turns: 2 }));
    const { runId, events } = await start(transport, runRequest());
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  async collaboration() {
    const { transport } = runtime(scripted({ collaborate: true }));
    const { runId, events } = await start(transport, investigationRequest());
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  async 'tool-outside-agent-allowlist'() {
    const { transport } = runtime(
      scripted({
        script: async (_input, host) => {
          await host.invokeTool({ name: 'search', args: { query: 'primary sources' } });
          return null;
        },
      }),
    );
    const { runId, events } = await start(transport, runRequest());
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  async 'spawn-limit'() {
    const definition = investigationRequest();
    definition.limits = { ...definition.limits, maxSpawns: 1 };
    const { transport } = runtime(scripted({ collaborate: true }));
    const { runId, events } = await start(transport, definition);
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  // A configured no-progress gate; it is no default (docs/specs/llm-runtime.md).
  async 'no-progress-approval'() {
    const { agents, hosts } = manualAgents();
    const { transport } = runtime(agents, new FakeClock(), NO_PROGRESS_APPROVAL);
    const { runId, events, send } = await start(transport, runRequest());
    await drain();
    const host = hosts[0];
    if (!host) throw new Error('agent not started');
    for (let turn = 0; turn < 6; turn++) {
      const permit = await host.prepareModelRequest();
      await host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text: 'response',
        usage: { inputTokens: null, outputTokens: 1 },
      });
    }
    const seventh = host.prepareModelRequest().catch(() => null);
    if (!(await approveNext(transport, runId, send))) throw new Error('no approval');
    await seventh;
    await send('cancel', { scope: { kind: 'run' }, reason: 'end of scenario' });
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  async 'late-reply-after-timeout'() {
    const { agents, hosts } = manualAgents();
    const { transport, clock } = runtime(agents);
    const body = investigationRequest();
    const { runId, events, send } = await start(transport, body);
    await drain();
    const parent = hosts[0]!;
    const spawned = await parent.invokeTool({
      name: 'spawn_subagents',
      args: { tasks: [{ brief: 'Check the sources.' }] },
    });
    if (!spawned.ok) throw new Error(spawned.error.message);
    await drain();
    const waiting = hosts[1]!.invokeTool({ name: 'ask', args: { body: 'Which source?' } });
    const state = await waitForProjection(transport, runId, (p) =>
      Object.values(p.questions).some((q) => q.status === 'open'),
    );
    const [questionId] = Object.keys(state.questions);
    clock.advance(body.limits.questionTimeoutMs);
    expect(await waiting).toMatchObject({ ok: true, result: { outcome: 'timed_out' } });
    expect(
      await parent.invokeTool({
        name: 'reply',
        args: { questionId, body: 'Too late.', evidenceRefs: [] },
      }),
    ).toMatchObject({ ok: false, error: { code: 'TARGET_TERMINAL' } });
    await send('cancel', { scope: { kind: 'run' }, reason: 'End scenario' });
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  async 'steer-next-request'() {
    const gate = new Gate();
    const { transport } = runtime(scripted({ turns: 2, beforeReply: () => gate.wait() }));
    const { runId, events, send } = await start(transport, runRequest());
    const p = await waitForProjection(transport, runId, (x) => x.executionOrder.length > 0);
    while (gate.waiting === 0) await drain();
    await send('steer', {
      targetExecutionId: p.executionOrder[0],
      text: 'Use primary sources only.',
      delivery: 'next_request',
    });
    gate.open();
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },

  async 'cancel-during-request'() {
    const gate = new Gate();
    const { transport } = runtime(scripted({ turns: 2, beforeReply: () => gate.wait() }));
    const { runId, events, send } = await start(transport, runRequest());
    while (gate.waiting === 0) await drain();
    await send('cancel', { scope: { kind: 'run' }, reason: 'user stop' });
    gate.open();
    await waitForProjection(transport, runId, terminal);
    await drain();
    return events;
  },
};

/** The test runner's environment, without typing core against Node. */
const env = (name: string) =>
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env[name];

const lines = (events: RunEvent[]) => events.map((e) => canonicalJson(e));

describe('admission golden event streams', () => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    it(`${name} keeps its recorded event stream`, async () => {
      const first = lines(await scenario());
      // The scenario must be deterministic before it can pin anything.
      expect(lines(await scenario())).toEqual(first);
      const file = `./golden/cr052/${name}.events.jsonl`;
      const recording = env('CORRAL_UPDATE_GOLDEN') === '1';
      if (!recording && !(file in RECORDED)) {
        throw new Error(
          `no golden for ${name}: record it deliberately with CORRAL_UPDATE_GOLDEN=1`,
        );
      }
      if (!recording) {
        // Line by line, so a failure shows which events changed.
        expect(first).toEqual((RECORDED[file] ?? '').trimEnd().split('\n'));
      }
      await expect(`${first.join('\n')}\n`).toMatchFileSnapshot(file);
    });
  }
});
