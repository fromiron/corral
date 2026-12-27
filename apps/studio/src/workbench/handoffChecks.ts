import type { VerificationResultView, WorkspacesApi, WorktreeView } from '@corral/client';
import type { RunResultBundle } from '@corral/contracts';
import { summarizeChecks, type UnconfirmedCheck } from '@corral/core';
import { useRef } from 'react';
import { useServices } from '../services.tsx';
import { windowFocused } from './notifications.ts';
import { type AdvisedCheck, checksWaiting } from './runResult.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

type BundleCheck = RunResultBundle['checks'][number];

export type HandoffChecks = { unconfirmed: UnconfirmedCheck[]; advised: AdvisedCheck[] } & (
  | { kind: 'waiting' | 'running' | 'none' }
  | {
      kind: 'evaluated';
      passed: number;
      total: number;
      files: 'same' | 'changed' | 'unknown';
      rows: Pick<BundleCheck, 'verificationId' | 'name' | 'verdict'>[];
    }
);

function filesSince(
  checks: readonly BundleCheck[],
  now: readonly Pick<VerificationResultView, 'verificationId' | 'stale'>[],
  worktree: Pick<WorktreeView, 'missing' | 'removedAt'> | null,
) {
  if (!worktree || worktree.missing || worktree.removedAt) return 'unknown';
  const seen = now.filter((item) =>
    checks.some((check) => check.verificationId === item.verificationId),
  );
  if (!seen.length) return 'unknown';
  return seen.every((item) => item.stale) ? 'changed' : 'same';
}

export async function readHandoffChecks(
  workspaces: Pick<WorkspacesApi, 'runResultBundle' | 'verifications' | 'worktree'>,
  sessionId: string,
  runId: string,
): Promise<HandoffChecks | null> {
  const bundle = await workspaces.runResultBundle?.(sessionId, runId);
  const rollup = bundle?.verdict?.checks;
  if (!bundle || !rollup) return null;
  const { advised, unconfirmed, passed, failed } = summarizeChecks(
    bundle.checks,
    bundle.checkQueue,
  );
  if (rollup.kind === 'running')
    return { kind: checksWaiting(bundle) ? 'waiting' : 'running', advised, unconfirmed };
  if (rollup.kind !== 'evaluated') return { kind: 'none', unconfirmed, advised };
  const [now, worktree] = await Promise.all([
    workspaces.verifications(sessionId).catch(() => []),
    workspaces.worktree(sessionId).catch(() => null),
  ]);
  const checks = [...passed, ...failed];
  return {
    kind: 'evaluated',
    unconfirmed,
    advised,
    passed: rollup.passed,
    total: rollup.evaluatedTotal,
    files: filesSince(checks, now, worktree),
    rows: checks,
  };
}

export function useHandoffChecks(sessionId: string, runId: string | null, phase: string) {
  const { workspaces } = useServices();
  const idleTicks = useRef(0);
  return useWorkspaceReading(
    ['handoff-checks', sessionId, runId ?? ''],
    phase,
    async () => (workspaces && runId ? readHandoffChecks(workspaces, sessionId, runId) : null),
    (checks) => {
      if (!windowFocused()) return false;
      if (checks?.kind === 'evaluated' || checks?.advised.length || checks?.unconfirmed.length)
        return ++idleTicks.current % 3 === 0;
      return checks?.kind === 'running' || checks?.kind === 'waiting';
    },
  );
}
