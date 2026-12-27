import './csp.ts';
import { ApiError } from '@corral/client';
import type { AgentStartInput, CreateRunRequest, StartRunRequest } from '@corral/contracts';
import {
  Coordinator,
  createWorkStarter,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  type WorkStartContext,
} from '@corral/core';
import { ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { createDemoReply, DEMO_TURNS, demoPlansFor, publishDemoPlan } from './demo/script.ts';
import { DemoWorkspace, loginFix } from './demo/workspace.ts';
import {
  DEMO_WORKSPACE_METHODS,
  type DemoMessage,
  type DemoRequest,
  type DemoResponse,
} from './demo-protocol.ts';

let delayMs = 1500;
const store = new InMemoryRunStore();
// The demo's work folder and the file tools on it.
const files = new DemoWorkspace(store);
const loginExample = (input: AgentStartInput) =>
  input.purpose === 'main' &&
  !!store.getRun(input.runId)?.snapshot.checks?.checkIds.includes('demo-login');
const coordinator = new Coordinator({
  store,
  files,
  harnesses: {
    resolve: () => null,
    projectChecks: (sessionId, ids) => files.projectChecks(sessionId, ids),
  },
  workChecks: (projection, tree) => files.workChecks(projection.runId, tree),
  clock: { nowIso: () => new Date().toISOString(), monotonicMs: () => performance.now() },
  // A namespace per page load: demo runs vanish on reload, and a session saved in this
  // browser must not mistake a new run for an old one with the same number.
  ids: new SequentialIdFactory(crypto.randomUUID().slice(0, 4)),
  timers: {
    after(ms, fn) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  },
  agents: new ScriptedAgentAdapter({
    turns: DEMO_TURNS,
    simulated: true,
    reply: createDemoReply({
      korean: () => files.korean,
      example: (input) => {
        if (!loginExample(input)) return;
        if (input.round === 1)
          return files.korean
            ? '로그아웃 직후 로그인하면 이전 세션을 다시 사용합니다. 예제에서 이 동작을 재현했습니다.'
            : 'Signing in after logout reused the previous session. I reproduced this in the example.';
        return files.korean
          ? '로그아웃할 때 이전 세션을 지우도록 `src/logout.ts`를 수정했습니다.'
          : 'Cleared the previous session on logout in `src/logout.ts`.';
      },
    }),
    writeReply: (input) => !loginExample(input),
    // The demo writes answers and versions read into its replies (demo/script.ts).
    appendNotes: false,
    beforeReply: () => {
      return new Promise((resolve) => setTimeout(resolve, delayMs));
    },
    // A multi-step request publishes a real checklist; a short reply returns null and stays plan-free.
    script: async (input, host) => {
      if (input.round === 2 && loginExample(input)) {
        await host.invokeTool({ name: 'read_file', args: { path: loginFix.path } });
        await host.invokeTool({ name: 'write_file', args: loginFix });
      }
      if (demoPlansFor(input)) {
        await publishDemoPlan(input, host, undefined, delayMs);
      }
      return null;
    },
  }),
});
const transport = new InProcessTransport(coordinator);
const starter = createWorkStarter({
  fileTools: ({ sessionId }) =>
    sessionId && files.worktree(sessionId)
      ? { mode: 'copy' }
      : { mode: 'none', reason: 'unlinked' },
  startRun: (request, _signal, models, options) => coordinator.startRun(request, models, options),
  previousStart: (commandId, requestHash, sessionId) =>
    coordinator.startResult(commandId, requestHash, sessionId),
});
const subscriptions = new Map<number, () => void>();
const send = (message: DemoResponse) => self.postMessage(message);

async function startRun(input: CreateRunRequest | StartRunRequest, context?: WorkStartContext) {
  return 'main' in input ? transport.startRun(input) : starter.start(input, context);
}

function request(message: DemoRequest): Promise<unknown> {
  switch (message.method) {
    case 'startRun':
      return startRun(...message.args);
    case 'getStartReceipt':
      return Promise.resolve(coordinator.startResult(message.args[0]));
    case 'prepareRun':
      return starter.prepare(...message.args);
    case 'cancelStart':
      return transport.cancelStart(...message.args);
    case 'controlWork':
      return transport.controlWork(...message.args);
    case 'getWorkRequest':
      return transport.getWorkRequest(...message.args);
    case 'sendCommand':
      return transport.sendCommand(...message.args);
    case 'getReceipt':
      return transport.getReceipt(...message.args);
    case 'getSnapshot':
      return transport.getSnapshot(...message.args);
    case 'getArtifactText':
      return transport.getArtifactText(...message.args);
    case 'getConversationTurn':
      return transport.getConversationTurn(...message.args);
    case 'getMeetingAnswer':
      return transport.getMeetingAnswer(...message.args);
    case 'listRuns':
      return transport.listRuns(...message.args);
    case 'getRunSnapshot':
      return transport.getRunSnapshot(...message.args);
  }
}

self.addEventListener('message', (event: MessageEvent<DemoMessage>) => {
  const message = event.data;
  if (message.type === 'configure') {
    files.korean = message.korean;
    if (Number.isFinite(message.delayMs) && message.delayMs >= 0 && message.delayMs <= 60_000) {
      delayMs = message.delayMs;
    }
  } else if (message.type === 'unsubscribe') {
    subscriptions.get(message.id)?.();
    subscriptions.delete(message.id);
  } else if (message.type === 'subscribe') {
    subscriptions.set(
      message.id,
      transport.subscribe(message.runId, message.afterSeq, {
        onEvent: (event) => send({ type: 'event', id: message.id, event }),
        onFrame: (frame) => send({ type: 'frame', id: message.id, frame }),
        onError: () =>
          send({
            type: 'subscription_error',
            id: message.id,
            message: 'Demo subscription stopped.',
          }),
      }),
    );
  } else if (message.type === 'history') {
    try {
      send({
        type: 'result',
        id: message.id,
        value: exportRunArchive(store, message.runId, { privateTranscript: true }),
      });
    } catch {
      send({ type: 'error', id: message.id, message: 'The run history is unavailable.' });
    }
  } else if (message.type === 'workspace') {
    // Only the listed methods; errors carry their message (no paths exist in the demo).
    try {
      if (!(DEMO_WORKSPACE_METHODS as readonly string[]).includes(message.method))
        throw new Error('unknown demo workspace call');
      const method = files[message.method] as (...args: unknown[]) => unknown;
      void Promise.resolve()
        .then(() => method.apply(files, message.args))
        .then(
          (value) => send({ type: 'result', id: message.id, value }),
          (error: unknown) =>
            send({
              type: 'error',
              id: message.id,
              message: error instanceof Error ? error.message : 'Demo request failed.',
              ...(error instanceof ApiError
                ? {
                    refusal: {
                      status: error.status,
                      code: error.code,
                      reason: error.reason ?? null,
                    },
                  }
                : {}),
            }),
        );
    } catch (error) {
      send({
        type: 'error',
        id: message.id,
        message: error instanceof Error ? error.message : 'Demo request failed.',
      });
    }
  } else {
    void request(message).then(
      (value) => send({ type: 'result', id: message.id, value }),
      () => send({ type: 'error', id: message.id, message: 'Demo request failed.' }),
    );
  }
});
