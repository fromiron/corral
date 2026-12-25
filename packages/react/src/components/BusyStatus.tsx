export function BusyStatus({ busy, children }: { busy: boolean; children: string }) {
  return (
    <span role="status" className="sr-only">
      {busy ? children : null}
    </span>
  );
}
