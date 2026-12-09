import type { ApiError } from '@corral/client';
import type { CorralDefinition, RunEvent, StreamFrame } from '@corral/contracts';
import type { RuntimeTransport } from '@corral/core';

export type DemoMethod = Exclude<keyof RuntimeTransport, 'subscribe' | 'sendSecretResponse'>;
export type DemoRequest = {
  [M in DemoMethod]: {
    type: 'request';
    id: number;
    method: M;
    args: Parameters<NonNullable<RuntimeTransport[M]>>;
    revisions?: DemoTeamRevision[];
  };
}[DemoMethod];
/** The demo work folder's calls the page may make (demo/workspace.ts). */
export const DEMO_WORKSPACE_METHODS = [
  'listFiles',
  'searchFiles',
  'readFile',
  'binding',
  'bind',
  'configure',
  'unbind',
  'worktree',
  'createWorktree',
  'removeWorktree',
  'removalPlan',
  'changes',
  'fileVersions',
  'folderChanges',
  'folderFileVersions',
  'markReviewed',
  'verifications',
  'verify',
  'fileOperations',
  'runSnapshots',
  'exportRunArchive',
  'listComments',
  'addComment',
  'setCommentState',
  'feedbackText',
  'recordFeedback',
  'decisions',
  'decide',
  'integrationPlan',
  'integrate',
  'integrations',
  'revert',
  'runResultBundle',
  'wholeCopyPlan',
  'applyWholeCopy',
  'runIntegration',
  'runIntegrationRevert',
  'revertRunIntegration',
  'inboxFacts',
] as const;
export type DemoWorkspaceMethod = (typeof DEMO_WORKSPACE_METHODS)[number];

export type DemoTeamRevision = { corralId: string; revision: number; definition: CorralDefinition };

export type DemoMessage =
  | DemoRequest
  | { type: 'history'; id: number; runId: string }
  | { type: 'workspace'; id: number; method: DemoWorkspaceMethod; args: unknown[] }
  | { type: 'subscribe'; id: number; runId: string; afterSeq: number }
  | { type: 'unsubscribe'; id: number }
  | { type: 'configure'; delayMs: number }
  | { type: 'guidePause'; armed: boolean };
export type DemoResponse =
  | { type: 'result'; id: number; value: unknown }
  | {
      type: 'error';
      id: number;
      message: string;
      refusal?: { status: number; code: ApiError['code']; reason: string | null };
    }
  | { type: 'event'; id: number; event: RunEvent }
  | { type: 'frame'; id: number; frame: StreamFrame }
  | { type: 'subscription_error'; id: number; message: string };
