import type { VerificationResultView, WorkspacesApi, WorktreeView } from '@corral/client';
import type { RunResultBundle } from '@corral/contracts';
import { useRef } from 'react';
import { useServices } from '../services.tsx';
import { windowFocused } from './notifications.ts';
import {
  type AdvisedCheck,
  advisedChecks,
  checksWaiting,
  missingCheckCommands,
} from './runResult.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

type BundleCheck = RunResultBundle['checks'][number];

export type HandoffChecks =
  | { kind: 'waiting' | 'running'; missing?: undefined; advised?: undefined }
  | { kind: 'none'; missing: string[]; advised: AdvisedCheck[] }
  | {
      kind: 'evaluated';
      missing: string[];
      advised: AdvisedCheck[];
      passed: number;
      total: number;
      files: 'same' | 'changed' | 'unknown';
      rows: Pick<BundleCheck, 'verificationId' | 'name' | 'verdict'>[];
    };

const isEvaluated = (check: BundleCheck) =>
  check.matchesFinalTree && check.state === 'completed' && check.verdict !== 'not_evaluated';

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
  if (rollup.kind === 'running') return { kind: checksWaiting(bundle) ? 'waiting' : 'running' };
  const missing = [...new Set(missingCheckCommands(bundle).map(({ command }) => command))];
  const advised = advisedChecks(bundle);
  if (rollup.kind !== 'evaluated') return { kind: 'none', missing, advised };
  const [now, worktree] = await Promise.all([
    workspaces.verifications(sessionId).catch(() => []),
    workspaces.worktree(sessionId).catch(() => null),
  ]);
  const checks = bundle.checks.filter(isEvaluated);
  const latest = new Map(checks.map((check) => [check.commandId, check]));
  const excused = advised.filter(({ commandId }) => latest.delete(commandId)).length;
  return {
    kind: 'evaluated',
    missing,
    advised,
    passed: rollup.passed,
    total: rollup.evaluatedTotal - excused,
    files: filesSince(checks, now, worktree),
    rows: [...latest.values()],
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
      if (checks?.kind === 'evaluated') return ++idleTicks.current % 3 === 0;
      return checks?.kind === 'running' || checks?.kind === 'waiting';
    },
  );
}
