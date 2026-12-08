import type { OpenPreviewCandidate } from '@corral/contracts';

/** A live, session-owned rendering lease; its URL is a short-lived capability. */
export interface WorkspacePreview {
  leaseId: string;
  sessionId: string;
  runId?: string;
  owner?: { kind: 'run'; runId: string } | { kind: 'user' };
  provenance?: 'live_worktree' | 'run_snapshot';
  kind: 'static' | 'service';
  operationId?: string;
  port?: number;
  url: string;
  origin: string;
  path: string;
  state: 'ready' | 'stopped';
  createdAt: string;
}

export type StartPreviewInput =
  | { path: string; runId?: string }
  | { operationId: string; port: number; entryPath?: string }
  | OpenPreviewCandidate;
