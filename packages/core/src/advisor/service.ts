import { DEFAULT_ADVISOR_REVIEW } from '@corral/contracts';

export type AdvisorPhase = 'idle' | 'reviewing' | 'failed' | 'finished';
export interface AdvisorSchedule {
  readonly interval: number;
  readonly phase: AdvisorPhase;
  readonly current: string | null;
  readonly queue: readonly string[];
  readonly counts: Readonly<Record<string, number>>;
  readonly flowEnded: boolean;
}
export type AdvisorAction = { kind: 'review'; executionId: string } | { kind: 'finish' };
export interface AdvisorStep {
  state: AdvisorSchedule;
  actions: AdvisorAction[];
}

export function advisorSchedule(
  enabled: boolean,
  interval = DEFAULT_ADVISOR_REVIEW.interval,
): AdvisorSchedule {
  return {
    interval,
    phase: enabled ? 'idle' : 'finished',
    current: null,
    queue: [],
    counts: {},
    flowEnded: false,
  };
}

export function advisorsSettled(state: AdvisorSchedule) {
  return state.phase === 'failed' || state.phase === 'finished';
}

function unchanged(state: AdvisorSchedule): AdvisorStep {
  return { state, actions: [] };
}

function pump(state: AdvisorSchedule): AdvisorStep {
  if (state.phase !== 'idle') return unchanged(state);
  const [next, ...queue] = state.queue;
  if (next !== undefined)
    return {
      state: { ...state, phase: 'reviewing', current: next, queue },
      actions: [{ kind: 'review', executionId: next }],
    };
  if (!state.flowEnded) return unchanged(state);
  return { state: { ...state, phase: 'finished' }, actions: [{ kind: 'finish' }] };
}

function enqueue(
  state: AdvisorSchedule,
  executionId: string,
  counts: AdvisorSchedule['counts'],
): AdvisorStep {
  const queue = state.queue.includes(executionId) ? state.queue : [...state.queue, executionId];
  return pump({ ...state, queue, counts });
}

export function onModelFinished(
  state: AdvisorSchedule,
  call: { executionId: string; counts: boolean },
): AdvisorStep {
  if (!call.counts || advisorsSettled(state) || state.flowEnded) return unchanged(state);
  const count = (state.counts[call.executionId] ?? 0) + 1;
  if (count < state.interval)
    return unchanged({ ...state, counts: { ...state.counts, [call.executionId]: count } });
  return enqueue(state, call.executionId, { ...state.counts, [call.executionId]: 0 });
}

export function onExecutionEnded(
  state: AdvisorSchedule,
  ended: { executionId: string },
): AdvisorStep {
  if (advisorsSettled(state) || state.flowEnded) return unchanged(state);
  const { [ended.executionId]: _ended, ...counts } = state.counts;
  return enqueue(state, ended.executionId, counts);
}

export function onReviewEnded(state: AdvisorSchedule): AdvisorStep {
  if (state.phase !== 'reviewing') return unchanged(state);
  return pump({ ...state, phase: 'idle', current: null });
}

export function onAdvisorStopped(state: AdvisorSchedule): AdvisorStep {
  if (advisorsSettled(state)) return unchanged(state);
  return unchanged({ ...state, phase: 'failed', current: null, queue: [], counts: {} });
}

export function onFlowEnded(state: AdvisorSchedule): AdvisorStep {
  return state.flowEnded ? unchanged(state) : pump({ ...state, flowEnded: true });
}
