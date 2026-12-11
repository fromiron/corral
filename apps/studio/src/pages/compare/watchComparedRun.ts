import { ApiError } from '@corral/client';
import { type RunResultBundle, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RuntimeSnapshot, RuntimeTransport } from '@corral/core';
import { CHECK_TURN_MS, checksOpen } from '../../workbench/backgroundChecks.ts';
import { watchRefresh } from '../../workbench/refresh.ts';
import { CHECKS_CHANGED, WORKSPACE_CHANGED } from '../../workbench/workspaceEvents.ts';

export type ComparedRead<T> = { run: T; stale?: true } | { missing: string } | { failed: true };

export const compareAccessDenied = (error: unknown) =>
  error instanceof ApiError && (error.status === 401 || error.status === 403);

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
  let lastRead: T | undefined;
  let terminal = false;
  let requestSnapshot = false;
  let stopStream: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let disconnects = 0;
  let accessRevision = 0;
  const wakeAfter = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.visibilityState !== 'hidden' && navigator.onLine !== false) watcher.refresh();
    }, ms);
  };
  const retry = () => {
    if (++failures <= 3) wakeAfter(CHECK_TURN_MS * 2 ** (failures - 1));
  };
  const discard = (read: { missing: string } | { failed: true }) => {
    accessRevision++;
    lastRead = undefined;
    terminal = false;
    stopStream?.();
    stopStream = undefined;
    show(read);
  };
  const deny = () => {
    discard({ failed: true });
    retry();
  };
  const watcher = watchRefresh(
    async (current) => {
      clearTimeout(timer);
      const revision = accessRevision;
      const readable = () => current() && revision === accessRevision;
      const readSnapshot = !terminal || requestSnapshot;
      requestSnapshot = false;
      let snapshot: RuntimeSnapshot | undefined;
      try {
        let run: T;
        if (!readSnapshot && lastRead) run = await refreshEvidence(lastRead);
        else {
          snapshot = await transport.getSnapshot(runId);
          if (!readable()) return;
          run = await load(snapshot);
        }
        if (!readable()) return;
        if (run.evidence?.readFailed && terminal && lastRead && !lastRead.evidence?.readFailed) {
          show({ run: lastRead, stale: true });
          return retry();
        }
        lastRead = run;
        show({ run });
        terminal = snapshot ? TERMINAL_RUN_STATUSES.has(snapshot.projection.status) : terminal;
        if (terminal) {
          stopStream?.();
          stopStream = undefined;
        } else if (snapshot && !stopStream) {
          stopStream = transport.subscribe(runId, snapshot.seq, {
            onEvent(event) {
              disconnects = 0;
              if (event.type === 'run.state_changed' || event.type === 'run.interrupted')
                watcher.refresh();
            },
            onError(error) {
              if (!readable() || terminal || !lastRead) return;
              stopStream = undefined;
              if (compareAccessDenied(error)) return deny();
              show({ run: lastRead, stale: true });
              if (++disconnects <= 3) wakeAfter(CHECK_TURN_MS * 2 ** (disconnects - 1));
            },
          });
        }
        if (run.evidence?.readFailed) return retry();
        failures = 0;
        if (checksOpen(run.bundle ?? null)) wakeAfter(CHECK_TURN_MS);
      } catch (error) {
        if (!readable()) return;
        if (compareAccessDenied(error)) return deny();
        if (readSnapshot && !snapshot) {
          if (error instanceof ApiError && error.status === 404) return discard({ missing: runId });
          const definition = await transport
            .getRunDefinition(runId)
            .catch((failure: unknown) => (compareAccessDenied(failure) ? 'denied' : undefined));
          if (!readable()) return;
          if (definition === 'denied') return deny();
          if (definition === null) return discard({ missing: runId });
        }
        show(lastRead ? { run: lastRead, stale: true } : { failed: true });
        retry();
      }
    },
    null,
    [WORKSPACE_CHANGED, CHECKS_CHANGED],
  );
  return {
    retry() {
      failures = 0;
      disconnects = 0;
      requestSnapshot = true;
      watcher.refresh();
    },
    dispose() {
      watcher.dispose();
      clearTimeout(timer);
      stopStream?.();
    },
  };
}
