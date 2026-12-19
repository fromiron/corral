import { HttpSseTransport } from '@corral/client';
import type { TransportHandlers } from '@corral/core';
import { createRunSession } from '@corral/react';
import {
  Button,
  ExecutionTranscript,
  RunCanvas,
  RunView,
  Timeline,
} from '@corral/react/components';
import { useLayoutEffect, useState } from 'react';
import { useStore } from 'zustand';
import { useSkillLabel } from '../../workbench/useSkillLabel.ts';

// Only bundled in MODE=performance. All replay, commands and frames use the local server.
const params = new URLSearchParams(location.search);
const runId = params.get('run');
if (!runId) throw new Error('The performance harness must provide a persisted run');
const pending = new Map<number, string>();
const visible: { eventId: string; at: number }[] = [];
let measuring = false;
let frames = 0;
class MeasuredTransport extends HttpSseTransport {
  override subscribe(id: string, afterSeq: number, handlers: TransportHandlers) {
    return super.subscribe(id, afterSeq, {
      ...handlers,
      onEvent(event) {
        if (measuring) pending.set(event.runSeq, event.eventId);
        handlers.onEvent(event);
      },
      onFrame(frame) {
        if (measuring) frames++;
        handlers.onFrame?.(frame);
      },
    });
  }
}
const source = new MeasuredTransport({ baseUrl: '' });
const session = createRunSession(source);
await session.getState().open(runId);
const snapshot = await source.getSnapshot(runId);
const executionId = Object.values(snapshot.projection.executions).find(
  (execution) => execution.status === 'active',
)?.executionId;
if (!executionId) throw new Error('Performance fixture has no active execution');
const activeExecutionId = executionId;
const initialEvents = snapshot.seq;
const tasks = Object.keys(snapshot.projection.tasks).length;
const historicalExecutions = Object.values(snapshot.projection.executions).filter(
  (execution) => execution.status === 'succeeded',
).length;

function PaintObserver() {
  const projection = useStore(session, (state) => state.projection);
  const seq = projection?.lastSeq ?? 0;
  useLayoutEffect(() => {
    const batch = [...pending].filter(([eventSeq]) => eventSeq <= seq);
    for (const [eventSeq] of batch) pending.delete(eventSeq);
    requestAnimationFrame(() => {
      for (const [, eventId] of batch) visible.push({ eventId, at: Date.now() });
    });
  }, [seq]);
  return (
    <span data-testid="performance-seq" data-executions={projection?.executionOrder.length ?? 0}>
      {seq}
    </span>
  );
}

export default function PerformancePage() {
  const skillLabel = useSkillLabel();
  const [selected, setSelected] = useState<string | null>(null);
  const [task, setTask] = useState<string | null>(null);
  const [result, setResult] = useState('ready');
  const [running, setRunning] = useState(false);
  async function measure() {
    setRunning(true);
    pending.clear();
    visible.length = 0;
    frames = 0;
    const receiptMs: number[] = [];
    const begin = performance.now();
    measuring = true;
    try {
      const samples = params.get('samples') === '5' ? 5 : 100;
      for (let index = 0; index < samples; index++) {
        const at = performance.now();
        const receipt = await session
          .getState()
          .steer(activeExecutionId, `Fixed fixture directive ${index}`);
        if (receipt.status !== 'queued')
          throw new Error(`Rejected measurement command: ${receipt.status}`);
        receiptMs.push(performance.now() - at);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      setResult(
        JSON.stringify({
          transport: 'http-sse-sqlite',
          tasks,
          historicalExecutions,
          initialEvents,
          frames,
          durationMs: performance.now() - begin,
          receiptMs,
          visible: [...visible],
        }),
      );
    } catch (error) {
      setResult(JSON.stringify({ error: String(error) }));
    } finally {
      measuring = false;
      setRunning(false);
    }
  }
  return (
    <main className="p-4">
      <h2>Local server performance fixture</h2>
      <p>
        20 tasks · 100 past executions · 10,000 persisted events · 50 incoming frames per second
      </p>
      <button type="button" disabled={running} onClick={() => void measure()}>
        Run fixed benchmark
      </button>
      <output data-testid="performance-result" className="sr-only">
        {result}
      </output>
      <PaintObserver />
      <div data-testid="performance-canvas" className="h-96">
        <RunCanvas session={session} selectedNodeId={task} onSelectNode={setTask} />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Timeline session={session} onOpenExecution={setSelected} />
        <div className="h-96 overflow-auto" data-testid="performance-tree">
          <RunView session={session} onInspect={setSelected} skillLabel={skillLabel} />
        </div>
      </div>
      {selected ? (
        <section data-testid="performance-details">
          <Button variant="secondary" onClick={() => setSelected(null)}>
            Close details
          </Button>
          <ExecutionTranscript session={session} executionId={selected} />
        </section>
      ) : null}
    </main>
  );
}
