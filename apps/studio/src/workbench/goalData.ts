import type { GoalControl } from '@corral/contracts';
import { useCallback } from 'react';
import { useServices } from '../services.tsx';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useGoalHistory(sessionId: string, goalId: string | null, goalRevision: number) {
  const { goalHistory } = useServices();
  return useWorkspaceReading(
    ['goal-history', sessionId, goalId ?? ''],
    goalRevision,
    () => (goalId ? serverResult(goalHistory?.(sessionId, goalId)) : Promise.resolve(null)),
    (record) => record !== null && record.head.phase !== 'stopped',
  );
}

export function useGoalControl(sessionId: string) {
  const { controlGoal } = useServices();
  return useCallback(
    (command: GoalControl) => serverResult(controlGoal?.(sessionId, command)),
    [controlGoal, sessionId],
  );
}
