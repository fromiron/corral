import { z } from 'zod';
import { AgentPreset } from './acp-registry.ts';
import type { AttemptGroupOrigin } from './attempt-groups.ts';
import { ClaimKind, type ClaimStatus } from './claims.ts';
import {
  OBSERVATION_KEYS,
  type ObservationLevel,
  type ObservationReason,
  type RunObservationLevels,
} from './evidence.ts';
import { ContentHash, PermissionMode, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import { RunStatus } from './states.ts';
import {
  CheckComparisonChange,
  CheckComparisonReason,
  VerificationReason,
} from './verification.ts';

export const PR_BLOCK_VERSION = 1;
export const PR_BLOCK_START =
  '<!-- corral:evidence:start v1 · Corral may rewrite this block on a new head. Delete both markers to stop. -->';
export const PR_BLOCK_END = '<!-- corral:evidence:end -->';
export const PR_BODY_LIMIT_BYTES = 65_536;
export const PR_BLOCK_LABEL_MAX = 120;
export const PR_BODY_EDITS_PER_HEAD = 2;

export const PrBodySettings = z.strictObject({
  testing: z.boolean(),
  proofBrief: z.boolean(),
  evidence: z.boolean(),
  attempts: z.boolean(),
  files: z.boolean(),
  claims: z.boolean(),
  howItRan: z.boolean(),
  summaryOrigin: z.boolean(),
  rewriteOnNewHead: z.boolean(),
  decisionOnOneClick: z.boolean(),
  reportCommit: z.boolean(),
});
export type PrBodySettings = z.infer<typeof PrBodySettings>;
export const DEFAULT_PR_BODY_SETTINGS: PrBodySettings = Object.freeze({
  testing: true,
  proofBrief: true,
  evidence: true,
  attempts: true,
  files: true,
  claims: true,
  howItRan: true,
  summaryOrigin: true,
  rewriteOnNewHead: true,
  decisionOnOneClick: false,
  reportCommit: false,
});
export const PrBodySettingsView = z.strictObject({ settings: PrBodySettings });
export type PrBodySettingsView = z.infer<typeof PrBodySettingsView>;

export const PrBlockFold = z.enum(['full', 'files_counted', 'attempts_folded', 'omitted']);
export type PrBlockFold = z.infer<typeof PrBlockFold>;

export const PrBodyWriteState = z.enum([
  'pending',
  'written',
  'no_markers',
  'section_removed',
  'body_write_denied',
  'edited_listener',
]);
export type PrBodyWriteState = z.infer<typeof PrBodyWriteState>;

export const PrOpenVia = z.enum(['dialog', 'one_click']);
export type PrOpenVia = z.infer<typeof PrOpenVia>;

export const FactMissingReason = z.enum([
  'not_recorded',
  'no_group',
  'not_reported',
  'unavailable',
]);
export type FactMissingReason = z.infer<typeof FactMissingReason>;
export type Fact<T> =
  | { state: 'ready'; value: T }
  | { state: 'pending' }
  | { state: 'missing'; reason: FactMissingReason };
const fact = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('ready'), value }),
    z.strictObject({ state: z.literal('pending') }),
    z.strictObject({ state: z.literal('missing'), reason: FactMissingReason }),
  ]);

const Tree = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const Count = z.int().min(0);
const Label = z.string().min(1).max(500);
const Settled = z.enum(['passed', 'failed', 'inconclusive']);

export const PrTestingVerdict = z.enum([
  ...Settled.options,
  'running',
  'queued',
  'skipped',
  'not_run',
]);
export type PrTestingVerdict = z.infer<typeof PrTestingVerdict>;
export const PrTesting = z.strictObject({
  tree: Tree,
  checks: z.array(
    z.strictObject({
      label: Label,
      verdict: PrTestingVerdict,
      elsewhere: Settled.nullable(),
      verificationId: Identifier.optional(),
      reason: VerificationReason.optional(),
    }),
  ),
});
export type PrTesting = z.infer<typeof PrTesting>;

const ProofStatus = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['observed', 'stale', 'agent_summary']) }),
  z.strictObject({
    kind: z.literal('unavailable'),
    reason: z.enum([
      'scenario_not_configured',
      'browser_unavailable',
      'build_failed',
      'readiness_failed',
      'fixture_mismatch',
      'cleanup_unconfirmed',
      'source_drift',
      'not_run',
    ]),
  }),
]);
const ProofSide = z.enum(['pass', 'fail', 'inconclusive', 'not_run', 'stale']);
const CaptureLink = z
  .string()
  .max(600)
  .regex(
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/blob\/[0-9a-f]{40}\/proof\/[0-9a-f]{8}-[0-9a-f]{8}\/[0-9a-f]{16}-(?:base|head)\.png$/,
  );
export const PrProofBrief = z.strictObject({
  brief: z.strictObject({ baseTree: Tree, headTree: Tree }),
  comparison: z.strictObject({ baseTree: Tree.nullable(), headTree: Tree }),
  criteria: z.strictObject({
    count: Count,
    reviewFindings: Count,
    counterFindings: Count,
    status: ProofStatus,
  }),
  checks: z.array(
    z.strictObject({
      label: Label,
      base: ProofSide,
      head: ProofSide,
      change: CheckComparisonChange,
      comparisonReason: CheckComparisonReason.optional(),
      baseReason: VerificationReason.optional(),
      headReason: VerificationReason.optional(),
      baseVerificationId: Identifier.optional(),
      headVerificationId: Identifier.optional(),
    }),
  ),
  visual: z.strictObject({
    status: ProofStatus,
    scenarios: z.array(z.strictObject({ scenarioId: Identifier, status: ProofStatus })),
    pairs: z.array(
      z.strictObject({
        scenarioId: Identifier,
        scenarioRevision: z.int().positive(),
        width: z.int().positive(),
        height: z.int().positive(),
        theme: z.enum(['light', 'dark']),
        observed: z.boolean(),
      }),
    ),
  }),
  captures: z
    .strictObject({
      headSha: Tree,
      pairs: z.array(
        z.strictObject({
          scenarioId: Identifier,
          base: CaptureLink,
          head: CaptureLink,
          pixelDiffRatio: z.number().min(0).max(1).nullable(),
        }),
      ),
    })
    .nullable(),
});
export type PrProofBrief = z.infer<typeof PrProofBrief>;

export const PrDriver = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('corral') }),
  z.strictObject({ kind: z.literal('acp'), preset: AgentPreset.nullable() }),
]);
export type PrDriver = z.infer<typeof PrDriver>;

const AttemptLabel = z.string().regex(/^[A-Z]{1,2}$/);
export const PrAttemptGroupOrigin = z.enum([
  'multi_model',
  'rerun',
  'fork',
  'goal_round',
  'request_round',
  'restart_continuation',
] as const satisfies readonly AttemptGroupOrigin[]);
export const PrClaimStatus = z.enum([
  'backed',
  'contradicted',
  'unbacked',
  'not_checkable',
] as const satisfies readonly ClaimStatus[]);
export const PrAttemptRow = z.strictObject({
  label: AttemptLabel,
  model: Label.nullable(),
  driver: PrDriver,
  runId: Identifier.nullable(),
  status: z.union([RunStatus, z.literal('not_started')]),
  checks: z
    .strictObject({
      passed: Count,
      failed: Count,
      inconclusive: Count,
      running: Count,
      notRun: Count,
    })
    .nullable(),
  files: Count.nullable(),
  claims: z.strictObject({ contradicted: Count, unbacked: Count }).nullable(),
});
export type PrAttemptRow = z.infer<typeof PrAttemptRow>;
export const PrAttempt = z.strictObject({
  this: PrAttemptRow,
  others: z.array(PrAttemptRow).max(25),
  group: z.strictObject({
    total: z.int().min(1),
    origin: PrAttemptGroupOrigin,
    sameRequest: z.boolean(),
    sameStartTree: z.boolean(),
    startTree: Tree.nullable(),
  }),
  endTree: Tree.nullable(),
  headVsEnd: z.discriminatedUnion('same', [
    z.strictObject({ same: z.literal(true) }),
    z.strictObject({
      same: z.literal(false),
      reasons: z.array(z.enum(['person', 'other_run', 'outside_run', 'unknown'])).min(1),
      paths: z.array(ResourcePath).max(3),
    }),
  ]),
});
export type PrAttempt = z.infer<typeof PrAttempt>;

export const PrFileOrigin = z.enum([
  'write_tool',
  'command',
  'agent_reported',
  'person',
  'outside_run',
  'unknown',
]);
export type PrFileOrigin = z.infer<typeof PrFileOrigin>;
export const PrFile = z.strictObject({
  path: ResourcePath,
  status: z.enum(['added', 'modified', 'deleted', 'type_changed']),
  origin: PrFileOrigin,
  attempt: AttemptLabel.nullable(),
  afterAttempt: z.boolean(),
});
export type PrFile = z.infer<typeof PrFile>;

export const PrClaim = z.strictObject({
  kind: ClaimKind,
  status: PrClaimStatus,
  backedBy: z.array(Label).max(3),
});
export type PrClaim = z.infer<typeof PrClaim>;

const ObservationLevels = z.strictObject(
  Object.fromEntries(
    OBSERVATION_KEYS.map((key) => [
      key,
      z.strictObject({
        level: z.enum([
          'observed',
          'partial',
          'driver_reported',
          'unobserved',
          'unavailable',
        ] as const satisfies readonly ObservationLevel[]),
        reason: z
          .enum([
            'queue_full',
            'disk_floor',
            'budget',
            'writer_failed',
            'finalizer_failed',
            'server_restart',
            'not_recorded',
            'checkpoint_skipped',
            'checkpoint_only',
            'shell_commands',
          ] as const satisfies readonly ObservationReason[])
          .optional(),
      }),
    ]),
  ),
) as unknown as z.ZodType<RunObservationLevels>;
export const PrGrantBasis = z.enum([
  'mode',
  'rule',
  'trust',
  'approval',
  'run_grant',
  'conversation_grant',
]);
export type PrGrantBasis = z.infer<typeof PrGrantBasis>;
export const PrPermissionBasis = z.enum(['rule', 'mode', 'person']);
export type PrPermissionBasis = z.infer<typeof PrPermissionBasis>;
export const PrHowItRan = z.strictObject({
  driver: PrDriver,
  levels: ObservationLevels,
  toolCalls: z.array(
    z.strictObject({ basis: PrGrantBasis, mode: PermissionMode.nullable(), count: Count }),
  ),
  permissionAnswers: z.array(
    z.strictObject({ basis: PrPermissionBasis, mode: PermissionMode.nullable(), count: Count }),
  ),
  waitedOnPerson: Count,
});
export type PrHowItRan = z.infer<typeof PrHowItRan>;

export const PrSummaryOrigin = z.strictObject({
  source: z.enum(['model', 'commits']),
  model: Label.nullable(),
  inputCut: z.boolean(),
});
export type PrSummaryOrigin = z.infer<typeof PrSummaryOrigin>;

export const PrBlockInput = z.strictObject({
  v: z.literal(PR_BLOCK_VERSION),
  asOf: z.iso.datetime(),
  testing: fact(PrTesting),
  proofBrief: fact(PrProofBrief),
  attempt: fact(PrAttempt),
  files: fact(z.array(PrFile)),
  claims: fact(z.array(PrClaim).max(8)),
  howItRan: fact(PrHowItRan),
  summaryOrigin: PrSummaryOrigin.extend({ editedBeforeOpen: z.boolean().nullable() }).nullable(),
});
export type PrBlockInput = z.infer<typeof PrBlockInput>;

export const PrBlockDigest = ContentHash;
