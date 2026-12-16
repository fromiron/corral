import type { MeetingRound, MeetingRunOrigin, MeetingView } from '@corral/contracts';
import type { MeetingNotesRequest } from './meeting-live-notes.ts';

export interface MeetingBudgetPolicy {
  maxCalls?: number;
  maxConcurrent: number;
}

type Limit = NonNullable<MeetingView['rounds'][number]['budgetLimit']>;

export interface MeetingBudgetStop {
  roundId: string;
  limit: Limit;
}

export interface MeetingBudgetState extends MeetingBudgetPolicy {
  used: number;
  active: number;
  stop?: MeetingBudgetStop;
}

export interface MeetingBudgetStore {
  reserve(
    sessionId: string,
    messageId: string,
    update: (state: MeetingBudgetState | null) => MeetingBudgetState,
  ): MeetingBudgetState;
  release(sessionId: string, messageId: string): void;
  stops(sessionId: string): Map<string, MeetingBudgetStop>;
}

export function messageRoundId(rounds: MeetingRound[], round: MeetingRound) {
  if (round.collaboration && round.basedOnRoundId) return round.basedOnRoundId;
  let index = rounds.indexOf(round);
  while (index > 0 && rounds[index]?.replyTo) index--;
  return rounds[index]?.roundId ?? round.roundId;
}

export class MeetingBudgets {
  private readonly store: MeetingBudgetStore;
  private readonly policy: MeetingBudgetPolicy;
  private readonly pending = new Map<string, () => void>();

  constructor(store: MeetingBudgetStore, policy: MeetingBudgetPolicy = { maxConcurrent: 6 }) {
    const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
    if (
      !positive(policy.maxConcurrent) ||
      (policy.maxCalls !== undefined && !positive(policy.maxCalls))
    )
      throw new RangeError('Meeting call limits must be positive integers.');
    this.policy = { ...policy };
    this.store = store;
  }

  stops(sessionId: string) {
    return this.store.stops(sessionId);
  }

  private reserve(sessionId: string, messageId: string, roundId: string) {
    const state = this.store.reserve(sessionId, messageId, (saved) => {
      const current: MeetingBudgetState = saved ?? { ...this.policy, used: 0, active: 0 };
      const total = current.maxCalls;
      const full = total !== undefined && current.used >= total;
      if (!current.stop && !full && current.active < current.maxConcurrent)
        return { ...current, used: current.used + 1, active: current.active + 1 };
      const stop: MeetingBudgetStop = current.stop ?? {
        roundId,
        limit: full
          ? { kind: 'total', limit: total }
          : { kind: 'concurrent', limit: current.maxConcurrent },
      };
      return { ...current, stop };
    });
    if (state.stop) return null;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.store.release(sessionId, messageId);
    };
  }

  prepare(origin: MeetingRunOrigin | undefined, callId: string) {
    if (!origin) return true;
    const finish = this.reserve(
      origin.sessionId,
      origin.messageRoundId ?? origin.roundId,
      origin.roundId,
    );
    if (!finish) return false;
    this.pending.set(callId, finish);
    return true;
  }

  finish(callId: string, confirmed = true) {
    const release = this.pending.get(callId);
    this.pending.delete(callId);
    if (confirmed) release?.();
  }

  note(sessionId: string, messageId: string, roundId: string) {
    return this.reserve(sessionId, messageId, roundId);
  }
}

export type ReserveNote = () => (() => void) | null;

export function simulatedNote(
  reserve: ReserveNote,
  request: MeetingNotesRequest,
  reply?: (request: MeetingNotesRequest) => string,
) {
  if (!reply) return null;
  const release = reserve();
  if (!release) return null;
  try {
    return reply(request);
  } finally {
    release();
  }
}
