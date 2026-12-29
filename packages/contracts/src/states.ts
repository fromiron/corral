import { z } from 'zod';

// Frozen state sets (docs/specs/constitution.md §3). Changing any list means changing that spec first.

export const RunStatus = z.enum([
  'created',
  'validating',
  'running',
  'pausing',
  'paused',
  'awaiting_user',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const WorkPhase = z.enum([
  'working',
  'checking',
  'reviewing',
  'judging',
  'awaiting_approval',
  'revising',
  'stopping',
  'completed',
  'needs_revision',
  'unverified',
  'cancelled',
  'rejected',
  'failed',
]);
export type WorkPhase = z.infer<typeof WorkPhase>;

export const ExecutionStatus = z.enum([
  'queued',
  'ready',
  'active',
  'waiting_children',
  'waiting_message',
  'waiting_approval',
  'pausing',
  'paused',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
]);
export type ExecutionStatus = z.infer<typeof ExecutionStatus>;

export const ExecutionActivity = z.enum(['model', 'tool', 'finalizing']);
export type ExecutionActivity = z.infer<typeof ExecutionActivity>;

export const TaskStatus = z.enum([
  'queued',
  'in_progress',
  'submitted',
  'completed',
  'failed',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const DirectiveStatus = z.enum([
  'accepted',
  'queued',
  'attached_to_request',
  'delivered',
  'not_delivered',
  'expired',
  'rejected',
  'delivery_unknown',
]);
export type DirectiveStatus = z.infer<typeof DirectiveStatus>;

export const ReceiptStatus = z.enum([
  'accepted',
  'queued',
  'applied',
  'rejected',
  'superseded',
  'expired',
  'cancelled',
]);
export type ReceiptStatus = z.infer<typeof ReceiptStatus>;

export const TERMINAL_RUN_STATUSES = new Set<RunStatus>([
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
]);
export const TERMINAL_EXECUTION_STATUSES = new Set<ExecutionStatus>([
  'succeeded',
  'failed',
  'cancelled',
]);

export const CheckQueueReason = z.enum([
  'run_live',
  'slots_held',
  'untrusted_content',
  'command_not_found',
  'fingerprint_unavailable',
  'direct_mode',
  'copy_unavailable',
  'start_failed',
]);
export type CheckQueueReason = z.infer<typeof CheckQueueReason>;
