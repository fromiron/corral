import type { RunProjection } from '@corral/core';
import type { RunSessionStore } from '@corral/react';
import { useStore } from 'zustand';

const empty: NonNullable<RunProjection['workflowDefaults']> = {};
export function useWorkflowDefaults(session: RunSessionStore) {
  return useStore(session, (state) => state.projection?.workflowDefaults ?? empty);
}
