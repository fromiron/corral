import { parsePatchFiles } from '@pierre/diffs';
import { useMemo } from 'react';
import { DiffCode } from './PierreCode.tsx';

export default function GitHistoryPatch({ patch, wrap }: { patch: string; wrap: boolean }) {
  const diff = useMemo(() => {
    try {
      return parsePatchFiles(patch)[0]?.files[0];
    } catch {
      return undefined;
    }
  }, [patch]);
  if (diff) return <DiffCode diff={diff} layout="unified" comments={[]} wrap={wrap} />;
  return (
    <pre
      className={`overflow-auto fill-group p-3 font-mono text-caption ${wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}`}
    >
      {patch}
    </pre>
  );
}
