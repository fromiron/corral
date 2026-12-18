import type { RunProjection } from '@corral/core';
import { describe, expect, it, vi } from 'vitest';
import { watchFirstDelegation } from './firstDelegation.ts';

type Seen = {
  runId: string | null;
  projection: RunProjection | null;
  initialLoadSeq: number | null | undefined;
};

const projection = (status: string, delegated: boolean): RunProjection =>
  ({
    status,
    questions: {},
    tasks: { task_child: { taskId: 'task_child', label: 'Find sources' } },
    executionOrder: delegated ? ['exec_root', 'exec_child'] : ['exec_root'],
    executions: {
      exec_root: {
        executionId: 'exec_root',
        taskId: 'task_root',
        purpose: 'main',
        name: 'lead',
        attempt: 1,
      },
      exec_child: {
        executionId: 'exec_child',
        taskId: 'task_child',
        purpose: 'inspect',
        name: 'helper',
        attempt: 1,
        parentExecutionId: 'exec_root',
      },
    },
  }) as unknown as RunProjection;

function harness(first: Seen = { runId: null, projection: null, initialLoadSeq: null }) {
  let state = first;
  const listeners = new Set<() => void>();
  const open = vi.fn(async (_runId: string) => {});
  const release = vi.fn();
  const retain = vi.fn((_runId: string) => release);
  const onDelegated = vi.fn();
  const store = {
    getState: () => ({ ...state, open }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const stop = watchFirstDelegation({ runId: 'run_new', store, retain, onDelegated });
  return {
    open,
    retain,
    release,
    onDelegated,
    stop,
    listeners,
    set(next: Seen) {
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

const caughtUp = (status: string, delegated: boolean): Seen => ({
  runId: 'run_new',
  projection: projection(status, delegated),
  initialLoadSeq: undefined,
});

describe('watching a sent run for its first delegation (features/delegation-view.md)', () => {
  it('follows the run and tells once, at the first delegation, then lets the run go', () => {
    const h = harness();
    expect(h.retain).toHaveBeenCalledWith('run_new');
    expect(h.open).toHaveBeenCalledWith('run_new');
    h.set(caughtUp('running', false));
    expect(h.onDelegated).not.toHaveBeenCalled();
    h.set(caughtUp('running', true));
    h.set(caughtUp('running', true));
    expect(h.onDelegated).toHaveBeenCalledTimes(1);
    expect(h.release).toHaveBeenCalledTimes(1);
    expect(h.listeners.size).toBe(0);
  });

  it('tells at once when the run it starts on has delegated already', () => {
    const h = harness(caughtUp('running', true));
    expect(h.onDelegated).toHaveBeenCalledTimes(1);
  });

  it('waits for the record to be read whole, and for the run it asked for (late)', () => {
    const h = harness();
    h.set({ runId: 'run_new', projection: projection('running', true), initialLoadSeq: 40 });
    h.set({ ...caughtUp('running', true), runId: 'run_other' });
    expect(h.onDelegated).not.toHaveBeenCalled();
    h.set(caughtUp('running', true));
    expect(h.onDelegated).toHaveBeenCalledTimes(1);
  });

  it.each(['succeeded', 'failed', 'cancelled'])('says nothing of a run that has %s', (status) => {
    const h = harness();
    h.set(caughtUp(status, true));
    expect(h.onDelegated).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledTimes(1);
    h.set(caughtUp('running', true));
    expect(h.onDelegated).not.toHaveBeenCalled();
  });

  it('says nothing once stopped, and releases the run once (cancellation, duplicate)', () => {
    const h = harness();
    h.stop();
    h.stop();
    h.set(caughtUp('running', true));
    expect(h.onDelegated).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledTimes(1);
  });
});
