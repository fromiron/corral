import type { CommandError } from './errors.ts';
import type { ComparisonExternalAgent } from './session-continuity.ts';
import type { WorkPhase } from './work-request.ts';

export type AttemptGroupOrigin =
  | 'multi_model'
  | 'rerun'
  | 'fork'
  | 'goal_round'
  | 'request_round'
  | 'restart_continuation';

export type AttemptGroupRelation = 'alternatives' | 'repeats' | 'sequence';

export interface AttemptGroupMember {
  index: number;
  sessionId: string | null;
  runId: string | null;
  requestId?: string;
  roundIds?: string[];
  phase?: WorkPhase;
  modelProfile: string | null;
  externalAgent?: ComparisonExternalAgent;
  status: 'started' | 'not_started';
  error: CommandError | null;
}

export interface AttemptGroup {
  groupId: string;
  origin: AttemptGroupOrigin;
  relation: AttemptGroupRelation;
  createdAt: string;
  requestHash: string | null;
  startTree: string | null;
  members: AttemptGroupMember[];
}

export interface AttemptGroupRef {
  groupId: string;
  origin: AttemptGroupOrigin;
  index: number;
}
