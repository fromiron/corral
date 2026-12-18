import type {
  Clock,
  CommandError,
  ConversationGoalHead,
  ConversationGoalInput,
  GoalAssessment,
  GoalControl,
  GoalJudge,
  GoalStopReason,
  Receipt,
} from '@corral/contracts';
import type { SessionEntryStart } from './repository/index.ts';
import type { UsageTotals } from './usage.ts';

interface ContinuationOptions {
  maxContinuations?: number;
}

export function effectiveContinuationLimit(
  goal?: ContinuationOptions,
  playbook?: ContinuationOptions,
): number {
  const byGoal = goal?.maxContinuations;
  const byPlaybook = playbook?.maxContinuations;
  if (byGoal !== undefined && byPlaybook !== undefined) return Math.min(byGoal, byPlaybook);
  return byGoal ?? byPlaybook ?? (goal ? 5 : 0);
}

export type GoalWork =
  | { kind: 'set'; input: ConversationGoalInput; start: SessionEntryStart }
  | { kind: 'continue'; goalId: string };
export interface JudgeUsage {
  modelCallId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}
export interface GoalRoundUsage {
  work: UsageTotals;
  judge: JudgeUsage;
}
type GoalEvent =
  | {
      type: 'goal.set' | 'goal.round_started';
      recordedAt: string;
      payload: { roundNo: number; runId: string };
    }
  | {
      type: 'goal.judgement_requested';
      recordedAt: string;
      payload: { roundNo: number; runId: string; modelCallId: string; deadlineAt: string };
    }
  | {
      type: 'goal.round_finished';
      recordedAt: string;
      payload: {
        roundNo: number;
        runId: string;
        verdict: GoalAssessment['verdict'] | null;
        summary: string | null;
        judgedBy: GoalJudge | null;
        usage: GoalRoundUsage;
        stopReason: GoalStopReason | null;
        cause: string | null;
      };
    }
  | {
      type: 'goal.stopped' | 'goal.cleared';
      recordedAt: string;
      payload: {
        stopReason: GoalStopReason;
        cause: string | null;
        command?: GoalControl;
        runId: string | null;
      };
    };
export interface GoalRecord {
  sessionId: string;
  revision: number;
  head: ConversationGoalHead;
  start: SessionEntryStart;
  nextCommandId: string | null;
  judgeCallId: string | null;
  cleared: boolean;
  events: GoalEvent[];
}
export interface GoalStore {
  get(sessionId: string, goalId?: string): GoalRecord | null;
  active(): GoalRecord[];
  put(goal: GoalRecord): void;
  transaction<T>(work: () => T): T;
  enqueue(goal: GoalRecord, commandId: string, text: string): void;
  dismiss(sessionId: string, commandId: string): void;
}
export function goalError(code: CommandError['code']): CommandError {
  return { code, message: code };
}
export class ConversationGoals {
  private readonly store: GoalStore;
  private readonly clock: Clock;
  constructor(store: GoalStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }
  history(sessionId: string, goalId?: string) {
    return this.store.get(sessionId, goalId);
  }
  active() {
    return this.store.active();
  }
  followRecovery(sessionId: string, sourceRunId: string, successorRunId: string) {
    const goal = this.store.get(sessionId);
    if (goal?.head.phase !== 'working' || goal.head.currentRunId !== sourceRunId) return;
    goal.head.currentRunId = successorRunId;
    goal.revision++;
    this.store.put(goal);
  }
  view(sessionId: string) {
    const value = this.store.get(sessionId);
    return {
      goalRevision: value?.revision ?? 0,
      goal: value && !value.cleared ? value.head : null,
    };
  }
  check(sessionId: string, commandId: string, work: GoalWork): CommandError | null {
    const goal = this.store.get(sessionId);
    if (work.kind === 'continue')
      return goal?.head.phase === 'queued' &&
        goal.head.goalId === work.goalId &&
        goal.nextCommandId === commandId
        ? null
        : goalError('TARGET_TERMINAL');
    if (goal && goal.head.phase !== 'stopped') return goalError('RUN_ALREADY_ACTIVE');
    return work.input.expectedGoalRevision === (goal?.revision ?? 0)
      ? null
      : goalError('REVISION_CONFLICT');
  }
  started(
    sessionId: string,
    runId: string,
    work: GoalWork,
    judge: GoalJudge,
    playbook?: ContinuationOptions,
  ) {
    const now = this.clock.nowIso();
    const goal: GoalRecord =
      work.kind === 'set'
        ? {
            sessionId,
            revision: work.input.expectedGoalRevision + 1,
            start: work.start,
            cleared: false,
            judgeCallId: null,
            nextCommandId: null,
            head: {
              goalId: runId,
              criteria: work.input.criteria,
              maxContinuations: effectiveContinuationLimit(work.input, playbook),
              roundNo: 0,
              phase: 'working',
              judge,
              currentRunId: null,
              latestResultRunId: null,
              lastJudgement: null,
              stopReason: null,
            },
            events: [{ type: 'goal.set', recordedAt: now, payload: { roundNo: 1, runId } }],
          }
        : this.store.get(sessionId, work.goalId)!;
    if (work.kind === 'continue') goal.revision++;
    goal.head.roundNo++;
    goal.head.judge = judge;
    goal.head.currentRunId = runId;
    goal.head.phase = 'working';
    goal.nextCommandId = null;
    goal.judgeCallId = null;
    goal.events.push({
      type: 'goal.round_started',
      recordedAt: now,
      payload: { roundNo: goal.head.roundNo, runId },
    });
    this.store.put(goal);
  }
  pending(sessionId: string, commandId: string) {
    const goal = this.store.get(sessionId);
    return goal?.head.phase === 'queued' && goal.nextCommandId === commandId ? goal : null;
  }
  judging(goal: GoalRecord, runId: string, modelCallId: string, deadlineAt: string) {
    goal.revision++;
    goal.head.latestResultRunId = runId;
    goal.head.currentRunId = null;
    goal.head.phase = 'judging';
    goal.judgeCallId = modelCallId;
    goal.events.push({
      type: 'goal.judgement_requested',
      recordedAt: this.clock.nowIso(),
      payload: { roundNo: goal.head.roundNo, runId, modelCallId, deadlineAt },
    });
    this.store.put(goal);
  }
  finish(
    sessionId: string,
    runId: string,
    usage: GoalRoundUsage,
    assessment: GoalAssessment | null,
    failure: 'work_failed' | 'judgement_unavailable' | 'stopped' | null,
    cause: string | null,
  ) {
    return this.store.transaction(() => {
      const goal = this.store.get(sessionId);
      if (
        !goal ||
        !(
          (goal.head.phase === 'working' && goal.head.currentRunId === runId) ||
          (goal.head.phase === 'judging' &&
            goal.head.latestResultRunId === runId &&
            goal.judgeCallId === usage.judge.modelCallId)
        )
      )
        return;
      const h = goal.head;
      const reason =
        failure ??
        (assessment?.verdict === 'met'
          ? 'met'
          : h.roundNo > h.maxContinuations
            ? 'continuation_limit'
            : null);
      this.round(goal, runId, usage, assessment, reason, cause);
      if (reason) this.stop(goal, reason, cause);
      else {
        goal.revision++;
        h.phase = 'queued';
        goal.nextCommandId = `goal_${h.goalId}_${h.roundNo + 1}`;
        this.store.enqueue(
          goal,
          goal.nextCommandId,
          [h.criteria.join('\n'), assessment!.summary].join('\n\n'),
        );
      }
      this.store.put(goal);
      return goal;
    });
  }
  queueEnded(
    sessionId: string,
    commandId: string,
    reason: 'work_failed' | 'stopped',
    cause: string,
  ) {
    this.store.transaction(() => {
      const goal = this.pending(sessionId, commandId);
      if (!goal) return;
      this.stop(goal, reason, cause);
      this.store.put(goal);
    });
  }
  control(
    sessionId: string,
    command: GoalControl,
    usage: (runId: string, callId: string | null) => GoalRoundUsage,
  ): { runId: string | null; receipt: Receipt } {
    const reply = (
      runId: string | null,
      error?: CommandError,
    ): { runId: string | null; receipt: Receipt } => ({
      runId,
      receipt: {
        commandId: command.commandId,
        runId: runId ?? 'none',
        status: error ? 'rejected' : 'applied',
        acceptedSeq: null,
        target: 'goal:' + command.goalId,
        requestedBoundary: 'immediate',
        relatedEventIds: [],
        ...(error ? { error } : {}),
      },
    });
    return this.store.transaction(() => {
      const goal = this.store.get(sessionId, command.goalId);
      if (!goal) return reply(null, goalError('TARGET_NOT_FOUND'));
      for (const e of goal.events) {
        if (
          (e.type === 'goal.stopped' || e.type === 'goal.cleared') &&
          e.payload.command?.commandId === command.commandId
        )
          return e.payload.command.type === command.type &&
            e.payload.command.expectedGoalRevision === command.expectedGoalRevision
            ? reply(e.payload.runId)
            : reply(null, goalError('IDEMPOTENCY_CONFLICT'));
      }
      if (
        this.store.get(sessionId)?.head.goalId !== command.goalId ||
        goal.revision !== command.expectedGoalRevision
      )
        return reply(null, goalError('REVISION_CONFLICT'));
      if (goal.cleared || (goal.head.phase === 'stopped' && command.type === 'stop_goal'))
        return reply(null, goalError('TARGET_TERMINAL'));
      const reason = command.type === 'clear_goal' ? 'cleared' : 'stopped';
      const runId = goal.head.currentRunId;
      const roundRun =
        runId ?? (goal.head.phase === 'judging' ? goal.head.latestResultRunId : null);
      if (roundRun)
        this.round(goal, roundRun, usage(roundRun, goal.judgeCallId), null, reason, null);
      if (goal.nextCommandId) this.store.dismiss(sessionId, goal.nextCommandId);
      if (goal.head.phase !== 'stopped') this.stop(goal, reason, null, command, runId);
      else goal.revision++;
      if (command.type === 'clear_goal') {
        goal.cleared = true;
        goal.events.push({
          type: 'goal.cleared',
          recordedAt: this.clock.nowIso(),
          payload: { command, runId, stopReason: reason, cause: null },
        });
      }
      this.store.put(goal);
      return reply(runId);
    });
  }
  private round(
    goal: GoalRecord,
    runId: string,
    usage: GoalRoundUsage,
    assessment: GoalAssessment | null,
    stopReason: GoalStopReason | null,
    cause: string | null,
  ) {
    const h = goal.head;
    h.latestResultRunId = runId;
    h.currentRunId = null;
    if (assessment)
      h.lastJudgement = { ...assessment, runId, roundNo: h.roundNo, judgedBy: h.judge };
    goal.events.push({
      type: 'goal.round_finished',
      recordedAt: this.clock.nowIso(),
      payload: {
        runId,
        roundNo: h.roundNo,
        verdict: assessment?.verdict ?? null,
        summary: assessment?.summary ?? null,
        judgedBy: assessment ? h.judge : null,
        usage,
        stopReason,
        cause,
      },
    });
  }
  private stop(
    goal: GoalRecord,
    reason: GoalStopReason,
    cause: string | null,
    command?: GoalControl,
    runId: string | null = null,
  ) {
    goal.revision++;
    goal.head.phase = 'stopped';
    goal.head.stopReason = reason;
    goal.head.currentRunId = null;
    goal.nextCommandId = null;
    goal.events.push({
      type: 'goal.stopped',
      recordedAt: this.clock.nowIso(),
      payload: { stopReason: reason, cause, command, runId },
    });
  }
}
