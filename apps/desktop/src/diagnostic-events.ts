import type { ChildProcess } from 'node:child_process';
import type { WebContents } from 'electron';
import { watchPeer } from './diagnostic-watch.ts';
import type { RecordDiagnostic } from './diagnostics.ts';

export function observeRenderer(
  contents: WebContents,
  active: () => boolean,
  record: RecordDiagnostic,
) {
  let blocked = false;
  contents.on('unresponsive', () => {
    if (blocked || !active()) return;
    blocked = true;
    record('renderer', 'unresponsive');
  });
  contents.on('responsive', () => {
    blocked = false;
  });
  contents.on('render-process-gone', (_event, { reason }) => {
    blocked = false;
    if (!active() || reason === 'clean-exit') return;
    switch (reason) {
      case 'crashed':
      case 'killed':
      case 'oom':
      case 'launch-failed':
        record('renderer', reason);
        break;
      default:
        record('renderer', 'unexpected-exit');
    }
  });
}

export function observeServer(
  child: ChildProcess,
  current: () => boolean,
  record: RecordDiagnostic,
) {
  let watch: ReturnType<typeof watchPeer> | undefined;
  let stopping = false;
  let finished = false;
  const active = () => !finished && !stopping && current();
  const finish = () => {
    finished = true;
    watch?.dispose();
    child.off('message', receive);
  };
  const receive = (value: unknown) => {
    if (!current() || !value || typeof value !== 'object' || !('type' in value)) return;
    if (value.type === 'failed') return finish();
    if (value.type === 'stop-refused' || value.type === 'stop-failed') stopping = false;
    if (value.type === 'ready' && !watch) {
      watch = watchPeer(
        (message) => {
          if (current() && child.connected) child.send(message, () => {});
        },
        () => {
          if (active()) record('server', 'unresponsive');
        },
      );
    }
    if (
      value.type === 'main-unresponsive' &&
      watch &&
      active() &&
      'at' in value &&
      typeof value.at === 'number' &&
      Number.isSafeInteger(value.at)
    )
      record('main', 'unresponsive', value.at);
    watch?.receive(value);
  };
  child.on('message', receive);
  child.once('error', () => {
    if (child.pid) return;
    if (active()) record('server', 'launch-failed');
    finish();
  });
  child.once('exit', (_code, signal) => {
    const crashed = signal === 'SIGSEGV' || signal === 'SIGABRT';
    if (!finished && current() && (!stopping || crashed)) {
      if (crashed) record('server', 'crashed');
      else if (signal === 'SIGKILL' || signal === 'SIGTERM') record('server', 'killed');
      else record('server', 'unexpected-exit');
    }
    finish();
  });
  return {
    child,
    expectStop() {
      stopping = true;
    },
  };
}
