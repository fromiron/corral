import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentHost } from '@corral/contracts';
import { type CorralServer, startCorralServer } from '@corral/server';
import { runRequest, ScriptedAgentAdapter } from '@corral/testkit';
import { test as base, expect } from '@playwright/test';
import {
  openReadOnlyDatabase,
  SqliteRunStore,
} from '../../../../packages/storage-sqlite/src/index.ts';

// Synthetic historical attempts exercise replay at a size exceeding live delegation limits.
// Commit the drafts through the real validation, projection and SQLite transaction path.
function seedHistory(
  coordinator: CorralServer['coordinator'],
  runId: string,
  parentExecutionId: string,
) {
  const run = coordinator['live'].get(runId);
  if (!run) throw new Error('Missing active performance run');
  const drafts: Parameters<(typeof coordinator)['commit']>[1] = [];
  for (let task = 1; task <= 19; task++) {
    const taskId = `history_task_${task}`;
    const name = `Inspection ${task}`;
    drafts.push({
      type: 'task.created',
      taskId,
      payload: {
        taskId,
        purpose: 'inspect',
        name,
        contract: 'text',
        dependsOnTaskIds: [],
        label: `Check section ${task}`,
      },
    });
    const count = task <= 5 ? 6 : 5;
    for (let attemptNo = 1; attemptNo <= count; attemptNo++) {
      const executionId = `history_${task}_${attemptNo}`;
      const modelCallId = `model_${executionId}`;
      const profile = run.snapshot.main.modelProfile;
      drafts.push(
        {
          type: 'execution.created',
          taskId,
          executionId,
          payload: {
            taskId,
            executionId,
            purpose: 'inspect',
            name,
            parentExecutionId,
            attemptNo,
            depth: 1,
            modelProfile: profile,
            ...(attemptNo > 1 ? { previousExecutionId: `history_${task}_${attemptNo - 1}` } : {}),
          },
        },
        {
          type: 'task.attempt_assigned',
          taskId,
          executionId,
          payload: { taskId, executionId, attemptNo },
        },
        {
          type: 'execution.state_changed',
          executionId,
          payload: {
            executionId,
            from: 'queued',
            to: 'active',
            activity: 'model',
            waitingOn: null,
          },
        },
        {
          type: 'model.request_prepared',
          executionId,
          payload: {
            executionId,
            modelCallId,
            contextSnapshotId: `context_${executionId}`,
            profile,
            configRevision: 0,
            directiveIds: [],
            inputArtifactVersionIds: [],
          },
        },
        {
          type: 'model.finished',
          executionId,
          payload: {
            executionId,
            modelCallId,
            responseRef: null,
            rawUsage: null,
            certainty: 'reported',
            normalizedUsage: {
              inputTokens: 128,
              outputTokens: 64,
              cachedInputTokens: null,
              reasoningTokens: null,
            },
          },
        },
        {
          type: 'execution.settled',
          executionId,
          payload: { executionId, outcome: 'succeeded', terminationMode: 'normal' },
        },
      );
    }
    drafts.push({
      type: 'task.completed',
      taskId,
      payload: { taskId, completionEvidence: 'Fixture inspection completed' },
    });
  }
  coordinator['commit'](run, drafts);
}

export const test = base.extend<{
  performanceServer: {
    open(samples?: number): Promise<void>;
    startFrames(): () => void;
    injectDelay(milliseconds: number): void;
    committed: Map<string, number>;
    persisted(): { events: number; commands: number; executions: number };
  };
}>({
  performanceServer: async ({ page }, use) => {
    const workspace = mkdtempSync(join(tmpdir(), 'corral-performance-'));
    let resolveReady!: (value: { host: AgentHost; runId: string; executionId: string }) => void;
    const ready = new Promise<{ host: AgentHost; runId: string; executionId: string }>(
      (resolve) => {
        resolveReady = resolve;
      },
    );
    const agents = new ScriptedAgentAdapter({
      turns: 0,
      async script(input, host) {
        resolveReady({ host, runId: input.runId, executionId: input.executionId });
        return new Promise(() => {});
      },
    });
    const server = await startCorralServer({
      workspace,
      port: 0,
      staticDir: join(import.meta.dirname, '../..', 'dist-performance'),
      agents,
    });
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let stopFrames = () => {};
    let detach = () => {};
    try {
      const started = server.coordinator.startRun(runRequest({ commandId: 'cmd_perf_start' }));
      if (!started.runId) throw new Error(JSON.stringify(started.receipt));
      const fixtureRunId = started.runId;
      const { host, runId, executionId } = await Promise.race([
        ready,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error(JSON.stringify(server.coordinator.getSnapshot(fixtureRunId)))),
            30_000,
          );
          timers.add(timer);
        }),
      ]);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      seedHistory(server.coordinator, runId, executionId);
      const old = await host.prepareModelRequest();
      const observation = {
        kind: 'model_completed' as const,
        modelCallId: old.modelCallId,
        text: 'Synthetic completed request',
        usage: { inputTokens: 1, outputTokens: 1 },
      };
      await host.observe(observation);
      const active = await host.prepareModelRequest();
      // Duplicate late observations are genuine Coordinator decisions, written with FULL sync.
      while (server.coordinator.getSnapshot(runId).seq < 10_000) await host.observe(observation);
      expect(server.coordinator.getSnapshot(runId).seq).toBe(10_000);
      const committed = new Map<string, number>();
      detach = server.coordinator.subscribe(runId, 10_000, (event) =>
        committed.set(event.eventId, Date.now()),
      );
      let delayMs = 0;
      const submit = server.coordinator.submit.bind(server.coordinator);
      server.coordinator.submit = (command) => {
        // Test-only stall before the real SQLite commit; the normal server is unchanged.
        if (delayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
        return submit(command);
      };
      const subscribe = server.coordinator.subscribe.bind(server.coordinator);
      server.coordinator.subscribe = (id, cursor, onEvent, ...rest) =>
        subscribe(
          id,
          cursor,
          (event) => {
            if (!delayMs || event.runSeq <= 10_000) return onEvent(event);
            const timer = setTimeout(() => {
              timers.delete(timer);
              onEvent(event);
            }, delayMs);
            timers.add(timer);
          },
          ...rest,
        );
      const external: string[] = [];
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === server.url) return route.continue();
        external.push(route.request().url());
        return route.abort();
      });
      await use({
        committed,
        async open(samples = 100) {
          await page.goto(
            `${server.url}/performance?run=${runId}&samples=${samples}#${server.bootstrapUrl.split('#')[1]}`,
          );
        },
        startFrames() {
          const begin = performance.now();
          let frames = 0;
          const timer = setInterval(() => {
            const due = Math.floor((performance.now() - begin) / 20);
            while (frames < due)
              host.streamText({ modelCallId: active.modelCallId, chunkIndex: frames++, text: 'x' });
          }, 20);
          stopFrames = () => clearInterval(timer);
          return stopFrames;
        },
        injectDelay(milliseconds) {
          delayMs = milliseconds;
        },
        persisted() {
          const db = openReadOnlyDatabase(join(workspace, '.corral-state/corral.db'));
          try {
            const store = new SqliteRunStore(db);
            const stored = store.getRun(runId);
            return {
              events: store.readEvents(runId, 0).length,
              commands: (
                db.prepare('SELECT count(*) AS n FROM commands WHERE run_id = ?').get(runId) as {
                  n: number;
                }
              ).n,
              executions: Object.keys(stored?.projection.executions ?? {}).length,
            };
          } finally {
            db.close();
          }
        },
      });
      expect(external).toEqual([]);
    } finally {
      stopFrames();
      detach();
      for (const timer of timers) clearTimeout(timer);
      await server.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  },
});

export { expect };
