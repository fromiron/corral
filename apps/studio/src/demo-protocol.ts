import type { ApiError } from '@corral/client';
import type { CreateRunRequest, RunEvent, StartRunRequest, StreamFrame } from '@corral/contracts';
import type { RuntimeTransport, WorkStartContext } from '@corral/core';

export type DemoMethod = Exclude<
  keyof RuntimeTransport,
  'subscribe' | 'sendSecretResponse' | 'returnCompaction'
>;
type PublicCall<M extends DemoMethod> = Parameters<NonNullable<RuntimeTransport[M]>>;
export type DemoArgs<M extends DemoMethod> = M extends 'startRun'
  ? [CreateRunRequest | StartRunRequest, WorkStartContext?]
  : M extends 'prepareRun'
    ? [CreateRunRequest, WorkStartContext?]
    : PublicCall<M>;
export type DemoRequest = {
  [M in DemoMethod]: {
    type: 'request';
    id: number;
    method: M;
    args: DemoArgs<M>;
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
] as const;
export type DemoWorkspaceMethod = (typeof DEMO_WORKSPACE_METHODS)[number];

export type DemoMessage =
  | DemoRequest
  | { type: 'history'; id: number; runId: string }
  | { type: 'workspace'; id: number; method: DemoWorkspaceMethod; args: unknown[] }
  | { type: 'subscribe'; id: number; runId: string; afterSeq: number }
  | { type: 'unsubscribe'; id: number }
  | { type: 'configure'; delayMs: number; korean: boolean };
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
