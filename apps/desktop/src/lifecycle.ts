import { mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';

/** A desktop projection of Coordinator activity; it never decides run state. */
export interface DesktopRun {
  runId: string;
  sessionId: string | null;
  status: string;
  controlRevision?: number;
  title?: string;
}

export const terminalRunStatuses = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

/** The words of docs/specs/features/presence.md for a Run that has not ended; anything else is "Preparing". */
export function trayRunState(status: string, ko: boolean): string {
  const words: Record<string, [string, string]> = {
    created: ['Starting', '시작하는 중'],
    validating: ['Starting', '시작하는 중'],
    running: ['Working', '작업 중'],
    pausing: ['Pausing', '일시정지하는 중'],
    paused: ['Paused', '일시정지됨'],
    awaiting_user: ['Waiting for you', '응답 대기'],
    cancelling: ['Stopping', '중지하는 중'],
  };
  const word = words[status];
  return word ? word[ko ? 1 : 0] : ko ? '준비 중' : 'Preparing';
}

export function runRoute(run: DesktopRun): string {
  return run.sessionId
    ? `/sessions/${encodeURIComponent(run.sessionId)}?panel=run&view=run&run=${encodeURIComponent(run.runId)}`
    : `/runs/${encodeURIComponent(run.runId)}`;
}

/** One blocker for the host, even when several sessions are working. */
export class RunSleepBlocker {
  private id: number | null = null;
  private readonly power: {
    start(type: 'prevent-app-suspension'): number;
    stop(id: number): void;
  };
  constructor(power: {
    start(type: 'prevent-app-suspension'): number;
    stop(id: number): void;
  }) {
    this.power = power;
  }

  update(runs: readonly DesktopRun[], enabled: boolean, includeWaiting: boolean) {
    const busy =
      enabled &&
      runs.some(
        (run) =>
          !terminalRunStatuses.has(run.status) &&
          (includeWaiting || !['paused', 'awaiting_user'].includes(run.status)),
      );
    if (busy && this.id === null) this.id = this.power.start('prevent-app-suspension');
    else if (!busy) this.dispose();
  }

  dispose() {
    if (this.id !== null) this.power.stop(this.id);
    this.id = null;
  }
}

export function createRendererReloadGuard() {
  let lastExit = -Infinity;
  return (now: number) => {
    const allowed = now - lastExit >= 60_000;
    lastExit = now;
    return allowed;
  };
}

export const SERVER_START_LIMIT_MS = 4 * 60_000;
const SLOW_START_MS = 15_000;

export function slowStartSeconds(startedAtMs: number | null, nowMs: number): number | null {
  if (startedAtMs === null || nowMs - startedAtMs < SLOW_START_MS) return null;
  return Math.floor((nowMs - startedAtMs) / 1000);
}

export function openServerLog(dir: string): { path: string; fd: number } {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'server.log');
  return { path, fd: openSync(path, 'w') };
}

export const QUIT_HOLD_DURATION_MS = 1200;
export const QUIT_DOUBLE_PRESS_MS = 500;
const QUIT_HOLD_RELEASE_GRACE_MS = 600;
const QUIT_HOLD_REPEAT_CADENCE_MULTIPLIER = 2;

export type QuitMode = 'hold' | 'direct';

export interface QuitHoldKeyInput {
  readonly type: string;
  readonly key: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly isAutoRepeat: boolean;
}

export interface QuitShortcutOptions {
  readonly platform: NodeJS.Platform;
  readonly getMode: () => Promise<QuitMode>;
  readonly notify: (hint: { state: 'down' | 'up' }) => void;
  readonly concealWindow: () => void;
  readonly quit: () => void;
}

export function makeQuitShortcutHandler(
  options: QuitShortcutOptions,
): (event: { preventDefault: () => void }, input: QuitHoldKeyInput) => void {
  const modifierKey = options.platform === 'darwin' ? 'meta' : 'control';
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let holding = false;
  let notified = false;
  let armed = false;
  let quitOnRelease = false;
  let heldSince = 0;
  let lastPressAt = 0;
  let lastRepeatAt = 0;
  let repeatCadenceMs = 0;
  let generation = 0;

  const clearWatchdog = () => {
    if (watchdog !== undefined) {
      clearTimeout(watchdog);
      watchdog = undefined;
    }
  };

  const release = (cancelPendingMode = true) => {
    if (cancelPendingMode) generation += 1;
    if (!holding && !notified) return;
    holding = false;
    armed = false;
    quitOnRelease = false;
    lastRepeatAt = 0;
    repeatCadenceMs = 0;
    clearWatchdog();
    if (notified) {
      notified = false;
      options.notify({ state: 'up' });
    }
  };

  const quitNow = () => {
    release();
    lastPressAt = 0;
    options.quit();
  };

  const quitAfterQuietPeriod = () => {
    clearWatchdog();
    const quietPeriodMs = Math.max(
      QUIT_HOLD_RELEASE_GRACE_MS,
      repeatCadenceMs * QUIT_HOLD_REPEAT_CADENCE_MULTIPLIER,
    );
    watchdog = setTimeout(quitNow, quietPeriodMs);
  };

  return (event, input) => {
    const key = input.key.toLowerCase();
    if (input.type === 'keyUp') {
      if (key === 'q') {
        const shouldQuit = quitOnRelease;
        release(false);
        if (shouldQuit) options.quit();
      } else if (key === modifierKey) {
        if (!quitOnRelease) release(false);
        else quitAfterQuietPeriod();
      }
      return;
    }
    if (input.type !== 'keyDown') return;

    const modifierDown = options.platform === 'darwin' ? input.meta : input.control;
    if (input.isAutoRepeat && modifierDown && key === 'q') {
      const now = Date.now();
      repeatCadenceMs = now - (lastRepeatAt === 0 ? heldSince : lastRepeatAt);
      lastRepeatAt = now;
    }
    if (quitOnRelease) {
      event.preventDefault();
      if (key === 'q') quitAfterQuietPeriod();
      return;
    }

    if (!modifierDown || input.alt || input.shift || key !== 'q') {
      if (key === modifierKey && !input.alt && !input.shift) return;
      if (!input.isAutoRepeat) {
        lastPressAt = 0;
        release();
      }
      return;
    }

    event.preventDefault();

    if (input.isAutoRepeat) {
      if (armed && Date.now() - heldSince >= QUIT_HOLD_DURATION_MS) {
        armed = false;
        quitOnRelease = true;
        options.concealWindow();
        quitAfterQuietPeriod();
      }
      return;
    }

    const now = Date.now();
    const previousPressAt = lastPressAt;
    lastPressAt = now;
    if (holding || notified) release();

    generation += 1;
    if (previousPressAt !== 0 && now - previousPressAt <= QUIT_DOUBLE_PRESS_MS) {
      quitNow();
      return;
    }

    const pressGeneration = generation;
    holding = true;
    heldSince = now;
    void options.getMode().then(
      (mode) => {
        if (generation !== pressGeneration) return;
        if (mode === 'direct') {
          quitNow();
          return;
        }
        if (!holding) return;
        notified = true;
        options.notify({ state: 'down' });
        armed = true;
        watchdog = setTimeout(() => {
          watchdog = undefined;
          release();
        }, QUIT_HOLD_DURATION_MS + QUIT_HOLD_RELEASE_GRACE_MS);
      },
      () => {
        if (generation !== pressGeneration) return;
        quitNow();
      },
    );
  };
}
