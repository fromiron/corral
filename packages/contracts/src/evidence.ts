import { z } from 'zod';
import type { EvidenceAuthority } from './acp-outcomes.ts';
import { ExternalToolKind } from './events.ts';
import type { RuntimeCheckpointState } from './runtime-checkpoints.ts';

export const EXTERNAL_AGENT_LIMIT = 32;
export const EXTERNAL_TOOL_LIMIT = 32;
export const EXTERNAL_TEXT_LIMIT = 4096;
export const EXTERNAL_DETAIL_PREFIX = 'acp_child_';

const reportedText = z.strictObject({
  text: z.string().max(EXTERNAL_TEXT_LIMIT),
  truncated: z.boolean(),
});
export const ExternalAgentDetail = z.strictObject({
  authority: z.literal('driver_reported'),
  task: reportedText.nullable(),
  reply: reportedText.nullable(),
  tools: z.strictObject({
    items: z
      .array(
        z.strictObject({
          kind: ExternalToolKind,
          status: z.enum(['pending', 'in_progress', 'completed', 'failed', 'cancelled', 'unknown']),
        }),
      )
      .max(EXTERNAL_TOOL_LIMIT),
    truncated: z.boolean(),
  }),
});
export type ExternalAgentDetail = z.infer<typeof ExternalAgentDetail>;

export const OBSERVATION_KEYS = [
  'modelRequests',
  'context',
  'reasoning',
  'tools',
  'toolArgs',
  'commands',
  'fileWrites',
  'fileReads',
] as const;
export type ObservationKey = (typeof OBSERVATION_KEYS)[number];

export const TIER_B_BODY_PREFIXES = [
  EXTERNAL_DETAIL_PREFIX,
  'advice_',
  'result_',
  'progress_',
  'runtime_',
  'manifest_',
  'ctx_',
  'branch_',
  'resumed_',
  'step_',
] as const;

export type ObservationLevel =
  'observed' | 'partial' | 'driver_reported' | 'unobserved' | 'unavailable';

export type ObservationReason =
  | 'queue_full'
  | 'disk_floor'
  | 'budget'
  | 'writer_failed'
  | 'finalizer_failed'
  | 'server_restart'
  | 'not_recorded'
  | 'checkpoint_skipped'
  | 'checkpoint_only'
  | 'shell_commands';

export interface Observation {
  level: ObservationLevel;
  reason?: ObservationReason;
}

export type RunObservationLevels = Record<ObservationKey, Observation>;

export type EvidenceRef =
  | {
      kind: 'tool_args';
      runId: string;
      sessionId: string | null;
      toolCallId: string;
      args: unknown;
    }
  | {
      kind: 'file_read';
      runId: string;
      sessionId: string | null;
      toolCallId: string | null;
      path: string;
      contentHash: string;
    }
  | {
      kind: 'runtime_context';
      runId: string;
      sessionId: string | null;
      contextRef: string;
      bytes: number;
      state: RuntimeCheckpointState;
    }
  | { kind: 'run_ended'; runId: string; sessionId: string | null };

export interface EvidenceSink {
  push(ref: EvidenceRef): void;
  flushRuntimeContexts?(runId: string): void;
  admitTierB(sessionId: string, runId: string, bytes: number): boolean;
  recoverTierB?(runId: string, at: string, retainedBytes?: () => number): void;
}

export interface EvidenceCommand {
  operationId: string;
  program: string;
  action?: string;
  exitCode: number | null;
  noMatch?: true;
  durationMs: number | null;
  changedFiles: number | null;
  executionId: string | null;
  effectId: string | null;
}

export interface EvidenceToolAction {
  toolCallId: string;
  action: string;
  target?: string;
  failed?: true;
}

export interface EvidenceRead {
  path: string;
  contentHash: string;
  toolCallId: string | null;
  level: 'observed' | 'partial';
}

export interface RunEvidence {
  runId: string;
  levels: RunObservationLevels;
  counts: {
    authority?: Extract<EvidenceAuthority, 'host_verified'>;
    readsAtLeast: number | null;
    commands: number | null;
    failed: number | null;
  };
  reported?: {
    authority: Extract<EvidenceAuthority, 'driver_reported'>;
    reads: number | null;
    writes: number | null;
    commands: number | null;
  };
  reads: EvidenceRead[];
  toolPaths?: { toolCallId: string; path: string }[];
  toolActions?: EvidenceToolAction[];
  commands: EvidenceCommand[];
  retention: { tierB: 'kept' | 'released'; releasedAt: string | null };
}
