import type { SkillRef } from '@corral/contracts';
import { useCallback, useEffect, useState } from 'react';
import { useServices } from '../services.tsx';

const keyOf = ({ resourceHash, entry }: SkillRef) => `${resourceHash}:${entry}`;
function useHarnessRevision() {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    window.addEventListener('corral:harness-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('corral:harness-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  return { revision, refresh };
}

export function useSkillLabel() {
  const { harnesses } = useServices();
  const { revision } = useHarnessRevision();
  const [labels, setLabels] = useState<Map<string, string>>();
  useEffect(() => {
    void revision;
    let active = true;
    if (harnesses)
      void harnesses.entries().then(
        (entries) =>
          active &&
          setLabels(
            new Map(entries.filter((e) => e.kind === 'skill').map((e) => [keyOf(e), e.name])),
          ),
        () => active && setLabels(undefined),
      );
    return () => {
      active = false;
    };
  }, [harnesses, revision]);
  return useCallback(
    (ref: SkillRef) => (harnesses && labels?.get(keyOf(ref))) ?? null,
    [harnesses, labels],
  );
}
