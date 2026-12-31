import type { ProofBriefAutoCapture, Scheduler, ScreenProposal } from '@corral/contracts';
import { validatedReplayScreens } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { ScreenObservation } from './browser.ts';
import { CaptureFailure } from './pair-capture.ts';
import type { ScreenGuide } from './screen-guide.ts';
import type { ScreenRetry } from './screen-retry.ts';

export type MissedScreen = {
  screen: ScreenProposal;
  variant: number;
  reason: NonNullable<ProofBriefAutoCapture['screenFailure']>;
  previousOnly?: boolean;
  bytes?: Buffer;
};

export type Exploration = {
  guide: ScreenGuide;
  variant: number;
  signal: AbortSignal;
};

export async function findScreens(input: {
  db: Db;
  sessionId: string;
  runId: string;
  now: () => string;
  timers: Scheduler;
  controller: AbortController;
  signal: AbortSignal;
  authorize: () => void;
  choose: NonNullable<ScreenRetry['guide']>;
  visit: (page: ScreenProposal, exploration: Exploration) => Promise<ScreenObservation | undefined>;
  previous: ScreenProposal[];
  targets: MissedScreen[];
}) {
  const { db, runId, controller, authorize, sessionId, previous, now } = input;
  const found = new Map<ScreenProposal, MissedScreen>();
  const missed: MissedScreen[] = [];
  const startedAt = now();
  authorize();
  const claimed = db
    .prepare(`UPDATE proof_auto_runs SET guide_started_at=?
    WHERE run_id=? AND state='running' AND guide_started_at IS NULL`)
    .run(startedAt, runId);
  if (!claimed.changes) return { found, missed: input.targets };
  const calls = db.prepare<[string], { call_count: number }>(
    'SELECT call_count FROM proof_screen_retries WHERE run_id=?',
  );
  const signal = AbortSignal.any([controller.signal, input.signal]);
  const cancel = input.timers.after(90_000, () => controller.abort('timeout'));
  const deadline = Date.parse(startedAt) + 90_000;
  const limit = () => {
    if (controller.signal.reason === 'timeout' || Date.parse(now()) >= deadline) return 'timeout';
    if (signal.aborted) return 'stopped';
    if ((calls.get(runId)?.call_count ?? 0) >= 6) return 'limit';
  };
  try {
    for (const target of input.targets) {
      const { screen, variant } = target;
      const { route, focus, reason, files } = screen;
      const exceeded = limit();
      if (exceeded || target.reason === 'unstable' || target.previousOnly) {
        missed.push({ ...target, reason: exceeded ?? target.reason });
        continue;
      }
      let bytes = target.bytes;
      let stopped: MissedScreen['reason'] | undefined;
      const guide: ScreenGuide = async (view) => {
        authorize();
        bytes = Buffer.from(view.pngBase64, 'base64');
        stopped = limit();
        if (stopped) return { kind: 'stop' };
        const choice = await input.choose({
          sessionId,
          runId,
          route,
          previous,
          targets: [screen],
          reason: target.reason,
          signal,
          authorize,
          startedAt,
          view,
        });
        authorize();
        if (!choice || choice.kind === 'stop')
          stopped = choice ? 'stopped' : (limit() ?? 'unavailable');
        return choice ?? { kind: 'stop' };
      };
      const result = await input
        .visit({ route, focus, reason, files }, { guide, variant, signal })
        .catch((error: unknown) => {
          if (
            input.signal.aborted ||
            !signal.aborted ||
            (error instanceof CaptureFailure && error.reason === 'cleanup_unconfirmed')
          )
            throw error;
          return undefined;
        });
      authorize();
      const selected =
        result?.guided && validatedReplayScreens({ screens: [result.guided] })?.screens[0];
      if (!signal.aborted && !stopped && !result?.failure && selected?.route === route)
        found.set(selected, { ...target, bytes, reason: 'replay' });
      else
        missed.push({
          ...target,
          bytes,
          reason: stopped ?? result?.failure ?? limit() ?? 'unavailable',
        });
    }
  } finally {
    cancel();
  }
  return { found, missed };
}
