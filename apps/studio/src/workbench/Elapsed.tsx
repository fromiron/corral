import { formatClock, useNow } from '@corral/react/components';

export function Elapsed({ since }: { since: string | undefined }) {
  const now = useNow(500, since !== undefined);
  if (since === undefined) return null;
  return (
    <span
      aria-hidden
      className="shrink-0 font-mono text-caption text-muted-foreground tabular-nums"
    >
      {formatClock(Math.max(0, now - Date.parse(since)))}
    </span>
  );
}
