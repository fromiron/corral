/** Read-only refreshes share one in-flight request and wake after focus/reconnection. */
export function watchRefresh(
  read: (current: () => boolean, force: boolean) => Promise<void>,
  intervalMs: number | null,
  events: string[] = [],
) {
  let active = true;
  let loading = false;
  // An explicit ask (focus, reconnection, a caller's refresh) made while a read is out is read
  // once more after it: the read out was asked before, so it may not answer what the asker needs.
  // Several such asks make one more read. A tick that lands during a read is dropped.
  type Request = 'refresh' | 'list' | 'tick';
  let again: Request | undefined;
  const refresh = async (request: Request = 'refresh'): Promise<void> => {
    if (!active) return;
    if (loading) {
      if (request !== 'tick' && again !== 'refresh') again = request;
      return;
    }
    loading = true;
    try {
      await read(() => active, request === 'refresh');
    } finally {
      loading = false;
      // Served whether that read answered or failed; never left for a later ask to double.
      if (again) {
        const next = again;
        again = undefined;
        if (active) void refresh(next).catch(() => {});
      }
    }
  };
  // Callers render their read errors. A failed read must not stop future refreshes.
  const wake = () => void refresh().catch(() => {});
  const visible = () => {
    if (document.visibilityState === 'visible') wake();
  };
  const names = ['focus', 'online', ...events];
  for (const event of names) window.addEventListener(event, wake);
  document.addEventListener('visibilitychange', visible);
  const timer =
    intervalMs === null
      ? undefined
      : window.setInterval(() => void refresh('tick').catch(() => {}), intervalMs);
  wake();
  return {
    refresh: wake,
    list: () => void refresh('list').catch(() => {}),
    dispose() {
      active = false;
      window.clearInterval(timer);
      for (const event of names) window.removeEventListener(event, wake);
      document.removeEventListener('visibilitychange', visible);
    },
  };
}
