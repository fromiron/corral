import { type RunResultBundle, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RuntimeSnapshot, RuntimeTransport } from '@corral/core';
import { CHECK_TURN_MS, checksOpen } from '../../workbench/backgroundChecks.ts';
import { watchRefresh } from '../../workbench/refresh.ts';
import { CHECKS_CHANGED, WORKSPACE_CHANGED } from '../../workbench/workspaceEvents.ts';

export type ComparedRead<T> = { run: T } | { missing: string } | { failed: true };

/** Subscribe after the snapshot cursor so a run ending during the initial read isn't missed. */
export function watchComparedRun<
  T extends {
    bundle?: RunResultBundle | null | undefined;
    evidence?: { readFailed?: boolean } | undefined;
  },
>(
  transport: RuntimeTransport,
  runId: string,
  load: (snapshot: RuntimeSnapshot) => Promise<T>,
  refreshEvidence: (run: T) => Promise<T>,
  show: (read: ComparedRead<T>) => void,
) {
  let settled: T | undefined;
  let stopStream: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let disconnects = 0;
  const wakeAfter = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.visibilityState !== 'hidden' && navigator.onLine !== false) watcher.refresh();
    }, ms);
  };
  // A disconnected host gets a bounded retry, not an endless stream of requests. Focus,
  // reconnection and explicit retry still work after the automatic attempts are exhausted.
  const retry = () => {
    if (++failures <= 3) wakeAfter(CHECK_TURN_MS * 2 ** (failures - 1));
  };
  const watcher = watchRefresh(
    async (current) => {
      clearTimeout(timer);
      let snapshot: RuntimeSnapshot | undefined;
      try {
        let run: T;
        if (settled) run = await refreshEvidence(settled);
        else {
          snapshot = await transport.getSnapshot(runId);
          if (!current()) return;
          run = await load(snapshot);
        }
        if (!current()) return;
        if (settled || (snapshot && TERMINAL_RUN_STATUSES.has(snapshot.projection.status))) {
          settled = run;
          stopStream?.();
          stopStream = undefined;
        } else if (snapshot && !stopStream) {
          stopStream = transport.subscribe(runId, snapshot.seq, {
            onEvent(event) {
              disconnects = 0;
              if (event.type === 'run.state_changed' || event.type === 'run.interrupted')
                watcher.refresh();
            },
            onError() {
              if (!current()) return;
              stopStream = undefined;
              show({ failed: true });
              if (++disconnects <= 3) wakeAfter(CHECK_TURN_MS * 2 ** (disconnects - 1));
            },
          });
        }
        show({ run });
        if (run.evidence?.readFailed) return retry();
        failures = 0;
        // Verification results aren't run events. Re-read only this bundle, and only while its
        // queue has work; the server waits for automatic checks to be enqueued before responding.
        if (checksOpen(run.bundle ?? null)) wakeAfter(CHECK_TURN_MS);
      } catch {
        if (!current()) return;
        const missing =
          !snapshot &&
          !settled &&
          (await transport.getRunDefinition(runId).catch(() => undefined)) === null;
        if (!current()) return;
        show(missing ? { missing: runId } : { failed: true });
        if (!missing) retry();
      }
    },
    null,
    [WORKSPACE_CHANGED, CHECKS_CHANGED],
  );
  return () => {
    watcher.dispose();
    clearTimeout(timer);
    stopStream?.();
  };
}
