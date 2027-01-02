import { z } from 'zod';
import { CodeFinding, CodeScan } from './code-intelligence.ts';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import { ExternalTurnView } from './model-requests.ts';
import { ProofAuthProfile } from './proof-auth.ts';
import { ReviewPrOrigin } from './pull-requests.ts';
import { NoVisibleChange, ScreenProposal } from './screens.ts';
import {
  CheckComparisonChange,
  CheckComparisonReason,
  VerificationReason,
} from './verification.ts';

export const TreeHash = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export type TreeHash = z.infer<typeof TreeHash>;
export const ProofCaptureRequest = z.strictObject({
  scenarioId: Identifier,
  operationId: Identifier.optional(),
  authState: z
    .strictObject({ profileId: Identifier, baseTree: TreeHash, headTree: TreeHash })
    .optional(),
});
export type ProofCaptureRequest = z.infer<typeof ProofCaptureRequest>;
const Source = {
  sourceKind: z.enum([
    'verification_report',
    'structural_scan',
    'checkpoint',
    'capture',
    'review_record',
    'pr_review',
    'artifact_version',
  ]),
  sourceId: Identifier,
  recordedAt: z.iso.datetime(),
};
export const ProofProvenance = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('observed'), tree: TreeHash, ...Source }),
  z.strictObject({
    kind: z.literal('stale'),
    recordedTree: TreeHash,
    currentTree: TreeHash,
    ...Source,
  }),
  z.strictObject({
    kind: z.literal('agent_summary'),
    authorExecutionId: Identifier.optional(),
    recordedAt: z.iso.datetime().optional(),
  }),
  z.strictObject({
    kind: z.literal('unavailable'),
    reason: z.enum([
      'scenario_not_configured',
      'browser_unavailable',
      'build_failed',
      'readiness_failed',
      'auth_unavailable',
      'auth_failed',
      'fixture_mismatch',
      'cleanup_unconfirmed',
      'source_drift',
      'not_run',
    ]),
    detail: z.string().max(512).optional(),
  }),
]);
export type ProofProvenance = z.infer<typeof ProofProvenance>;
const Viewport = z.strictObject({
  width: z.int().min(1).max(3840),
  height: z.int().min(1).max(2160),
  label: z.string().trim().min(1).max(80),
});
const Theme = z.enum(['light', 'dark']);
const ComponentState = z.enum(['default', 'hover', 'focus']);
const Component = z.strictObject({
  selector: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((s) => !/>>|[\p{Cc}\p{Cf}]/u.test(s)),
  state: ComponentState,
});
const ScenarioName = z.string().trim().min(1).max(120);
const CaptureSettings = z
  .strictObject({
    route: z
      .string()
      .max(2048)
      .regex(/^\/(?!\/)[^\\\s\p{Cc}]*$/u),
    viewports: z.array(Viewport).min(1).max(4),
    themes: z.array(Theme).min(1).max(2),
    readiness: z.strictObject({
      kind: z.enum(['selector', 'text']),
      value: z.string().trim().min(1).max(500),
      timeoutMs: z.int().min(100).max(60000),
    }),
  })
  .refine(
    (s) =>
      new Set(s.themes).size === s.themes.length &&
      new Set(s.viewports.map((v) => v.label)).size === s.viewports.length,
    'duplicate capture variant',
  );
export const VisualCapturePreparation = z.enum(['pnpm_frozen', 'npm_ci']);
export type VisualCapturePreparation = z.infer<typeof VisualCapturePreparation>;
export const VisualScenarioConfig = CaptureSettings.safeExtend({
  scenarioId: Identifier,
  name: ScenarioName,
  revision: z.int().positive(),
  serviceCommandId: Identifier,
  component: Component.optional(),
  preparation: VisualCapturePreparation.optional(),
  fixtureNote: z.string().max(1000).optional(),
});
export type VisualScenarioConfig = z.infer<typeof VisualScenarioConfig>;
export const RouteDiscoverySourceSchema = z.enum([
  'direct_file',
  'agent_navigation',
  'agent_proposal',
  'agent_retry',
  'component_import',
  'recent_capture',
  'saved_route',
  'saved_method',
  'home_fallback',
  'configured',
]);
export type RouteDiscoverySource = z.infer<typeof RouteDiscoverySourceSchema>;
export const ProofCaptureCandidate = CaptureSettings.safeExtend({
  id: Identifier,
  source: z.enum(['registered', 'package', 'static']),
  routeSource: RouteDiscoverySourceSchema.optional(),
  command: z.string().min(1).max(32000),
  cwd: z.union([z.literal('.'), ResourcePath]).optional(),
  framework: z.string().min(1).max(80).optional(),
  port: z.int().min(1).max(65535).optional(),
  preparation: VisualCapturePreparation.optional(),
  relatedPath: ResourcePath.optional(),
});
export type ProofCaptureCandidate = z.infer<typeof ProofCaptureCandidate>;
export const ProofCaptureOptions = z.strictObject({
  baseTree: TreeHash,
  headTree: TreeHash,
  copyGeneration: z.int().positive(),
  fingerprint: ContentHash,
  canSave: z.boolean(),
  candidates: z.array(ProofCaptureCandidate).max(32),
});
export type ProofCaptureOptions = z.infer<typeof ProofCaptureOptions>;
export const ProofCaptureOnceRequest = CaptureSettings.safeExtend({
  operationId: Identifier,
  runId: Identifier.optional(),
  fingerprint: ContentHash,
  candidateId: Identifier,
  component: Component.optional(),
  saveAs: ScenarioName.optional(),
});
export type ProofCaptureOnceRequest = z.infer<typeof ProofCaptureOnceRequest>;

export const AutoCaptureStateSchema = z.enum(['ask', 'approved', 'declined', 'off']);
export type AutoCaptureState = z.infer<typeof AutoCaptureStateSchema>;
export const AutoCaptureChangeReasonSchema = z.enum([
  'command_changed',
  'cwd_changed',
  'install_changed',
  'dependencies_changed',
  'project_folder_changed',
]);
export type AutoCaptureChangeReason = z.infer<typeof AutoCaptureChangeReasonSchema>;
export const AutoCaptureRecipeSummarySchema = z.strictObject({
  source: z.union([ProofCaptureCandidate.shape.source, z.literal('suggested')]).optional(),
  command: ProofCaptureCandidate.shape.command,
  cwd: ProofCaptureCandidate.shape.cwd.unwrap(),
  installCommand: ProofCaptureCandidate.shape.command.nullish(),
  installCwd: ProofCaptureCandidate.shape.cwd,
  installMayRunCode: z.boolean().optional(),
  installMayUseNetwork: z.boolean().optional(),
  dependencyFiles: z.array(ResourcePath).max(256).optional(),
  preparation: ProofCaptureCandidate.shape.preparation.nullable(),
});
export type AutoCaptureRecipeSummary = z.infer<typeof AutoCaptureRecipeSummarySchema>;
export const AutoCaptureOfferSchema = z.strictObject({
  sessionId: Identifier.optional(),
  runId: Identifier.optional(),
  candidateId: Identifier,
  scenarioName: ScenarioName,
  route: CaptureSettings.shape.route,
  routeSource: RouteDiscoverySourceSchema.optional(),
  viewports: z.array(Viewport.shape.label).min(1).max(4),
  recipe: AutoCaptureRecipeSummarySchema,
  scopeHash: ContentHash,
  changedReasons: z.array(AutoCaptureChangeReasonSchema).min(1).optional(),
  previousRecipe: AutoCaptureRecipeSummarySchema.optional(),
  screens: z.array(ScreenProposal).min(1).max(3).optional(),
  mayRetryScreens: z.boolean().optional(),
  guidedScreens: z.boolean().optional(),
});
export type AutoCaptureOffer = z.infer<typeof AutoCaptureOfferSchema>;

export const AutoCaptureRunStatusSchema = z.enum([
  'idle',
  'queued',
  'capturing',
  'completed',
  'skipped',
  'failed',
]);
export type AutoCaptureRunStatus = z.infer<typeof AutoCaptureRunStatusSchema>;
const CaptureFailureStage = z.enum([
  'install',
  'start',
  'browser',
  'readiness',
  'cleanup',
  'other',
]);
const ScreenFailure = z.enum([
  'missing',
  'ambiguous',
  'unsafe',
  'action',
  'ready',
  'navigation',
  'identical',
  'incompatible',
  'unstable',
  'limit',
  'timeout',
  'stopped',
  'unavailable',
  'replay',
]);
const ScreenState = ScreenProposal.pick({
  route: true,
  actions: true,
  ready: true,
  focusTarget: true,
  focus: true,
});
export const ProofBriefAutoCaptureSchema = z
  .strictObject({
    state: AutoCaptureStateSchema,
    revision: z.int().nonnegative(),
    status: AutoCaptureRunStatusSchema,
    offer: AutoCaptureOfferSchema.optional(),
    reason: z.string().min(1).max(512).optional(),
    skipCode: z
      .enum([
        'unsupported_manager_yarn',
        'unsupported_manager_bun',
        'unsupported_manager_npm',
        'unsupported_manager_pnpm',
        'no_preview_candidate',
        'unsupported_launch',
        'template_source',
        'external_review',
        'independent_review',
        'direct_mode',
        'superseded',
        'disabled',
        'app_closed',
        'not_approved',
        'dismissed',
        'no_visual_changes',
        'capacity_exceeded',
        'other',
      ])
      .optional(),
    failureStage: CaptureFailureStage.optional(),
    canRetry: z.boolean().optional(),
    runId: Identifier.optional(),
    candidateId: Identifier.optional(),
    route: CaptureSettings.shape.route.optional(),
    routeSource: RouteDiscoverySourceSchema.optional(),
    storybook: z.boolean().optional(),
    needsRoutePrompt: z.boolean().optional(),
    screenReport: z
      .enum(['present', 'no_visible_change', 'missing', 'unavailable', 'not_offered'])
      .optional(),
    noVisibleChange: NoVisibleChange.optional(),
    uncapturedProposals: z
      .strictObject({
        runId: Identifier,
        screens: z.array(ScreenState).min(1).max(3),
      })
      .optional(),
    screenRetried: z.boolean().optional(),
    guidedScreens: z.boolean().optional(),
    guidanceNotice: z.boolean().optional(),
    scopeHash: ContentHash.optional(),
    screenCalls: z.int().min(0).max(6).optional(),
    lastScreen: z
      .strictObject({
        captureId: Identifier,
        route: CaptureSettings.shape.route,
        width: Viewport.shape.width,
        height: Viewport.shape.height,
      })
      .optional(),
    screenFailure: ScreenFailure.optional(),
    missedScreens: z
      .array(
        ScreenState.extend({
          reason: ScreenFailure.optional(),
          files: ScreenProposal.shape.files.max(8),
          viewports: z.array(Viewport.shape.label).min(1).max(8).optional(),
          previousOnly: z.literal(true).optional(),
          reached: z.literal(true).optional(),
        }),
      )
      .max(3)
      .optional(),
    unselectedDetails: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(2048),
          reason: z.enum(['not_captured', 'not_verified', 'failed']),
          claimed: z.boolean().optional(),
        }),
      )
      .max(256)
      .optional(),
    unselectedScreens: z.array(z.string().min(1).max(2048)).max(32).optional(),
    omitted: z
      .strictObject({
        sessionBase: z.enum(['scope_changed', 'unavailable']).optional(),
        runStart: z.enum(['scope_changed', 'unavailable']).optional(),
      })
      .optional(),
  })
  .refine(
    ({ state, offer }) =>
      !offer || state === 'ask' || (state === 'approved' && !!offer.changedReasons?.length),
    'capture offers require a pending decision or a changed approval scope',
  )
  .meta({
    dependentSchemas: {
      offer: {
        anyOf: [
          { properties: { state: { const: 'ask' } } },
          {
            properties: {
              state: { const: 'approved' },
              offer: { type: 'object', required: ['changedReasons'] },
            },
          },
        ],
      },
    },
  });
export type ProofBriefAutoCapture = z.infer<typeof ProofBriefAutoCaptureSchema>;

export const ProjectAutoCaptureStatusSchema = z.strictObject({
  projectId: Identifier,
  state: AutoCaptureStateSchema,
  revision: z.int().nonnegative(),
  scopeHash: ContentHash.nullish(),
  approvedRecipe: AutoCaptureRecipeSummarySchema.nullish(),
  guidedScreens: z.boolean().optional(),
  changedReasons: z.array(AutoCaptureChangeReasonSchema).optional(),
  currentOffer: AutoCaptureOfferSchema.nullish(),
  updatedAt: z.iso.datetime().nullish(),
});
export type ProjectAutoCaptureStatus = z.infer<typeof ProjectAutoCaptureStatusSchema>;
const AutoCaptureDecision = z.strictObject({
  operationId: Identifier,
  expectedRevision: z.int().nonnegative(),
  expectedHash: ContentHash,
  sessionId: Identifier,
  runId: Identifier.optional(),
  candidateId: Identifier,
});
export const ProjectAutoCaptureDecisionRequestSchema = z.discriminatedUnion('action', [
  AutoCaptureDecision.extend({
    action: z.literal('approve'),
    guidedScreens: z.boolean().optional(),
  }),
  AutoCaptureDecision.extend({
    action: z.literal('allow_once'),
    runId: Identifier,
    guidedScreens: z.boolean().optional(),
  }),
  AutoCaptureDecision.pick({ operationId: true, expectedRevision: true, sessionId: true }).extend({
    action: z.literal('dismiss'),
    runId: Identifier,
    expectedHash: ContentHash.optional(),
  }),
  AutoCaptureDecision.pick({
    operationId: true,
    expectedRevision: true,
    expectedHash: true,
  }).extend({
    action: z.literal('guidance'),
    guidedScreens: z.boolean(),
  }),
  AutoCaptureDecision.partial({ expectedHash: true, sessionId: true, candidateId: true }).extend({
    action: z.enum(['decline', 'off']),
  }),
]);
export type ProjectAutoCaptureDecisionRequest = z.infer<
  typeof ProjectAutoCaptureDecisionRequestSchema
>;
export const ProofAutoCaptureRetryRequestSchema = z.strictObject({
  operationId: Identifier,
  runId: Identifier.optional(),
  route: CaptureSettings.shape.route.optional(),
});
export type ProofAutoCaptureRetryRequest = z.infer<typeof ProofAutoCaptureRetryRequestSchema>;

export function isStorybookCaptureRoute(route: string) {
  return /^\/iframe\.html\?(?:id=[\w-]+(?:&viewMode=story)?|viewMode=story&id=[\w-]+)$/.test(route);
}

const Image = z.strictObject({
  captureId: Identifier,
  width: z.int().positive(),
  height: z.int().positive(),
  provenance: ProofProvenance,
});
const ChangedRegion = z.strictObject({
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  width: z.int().positive(),
  height: z.int().positive(),
});
export type ChangedRegion = z.infer<typeof ChangedRegion>;
export const VisualCapturePair = z.strictObject({
  private: z.literal(true).optional(),
  baseTree: TreeHash,
  headTree: TreeHash,
  scenarioId: Identifier,
  scenarioRevision: z.int().positive(),
  viewport: Viewport,
  theme: Theme,
  componentState: ComponentState.optional(),
  base: Image,
  head: Image,
  pixelDiffRatio: z.number().min(0).max(1).optional(),
  focusRegion: ChangedRegion.optional(),
  changedRegions: z.array(ChangedRegion).min(1).max(3).optional(),
  stability: z.enum(['stable', 'unstable']).optional(),
  relatedScreen: z.literal(true).optional(),
  screen: ScreenProposal.optional(),
  route: CaptureSettings.shape.route.optional(),
  capturedRunNumber: z.int().positive().optional(),
  readyOnlyAfter: z.literal(true).optional(),
  previousStateUnavailable: z.literal(true).optional(),
  blockedWriteRequests: z.int().nonnegative().optional(),
  reusedFrom: z
    .strictObject({
      runId: Identifier,
      runNumber: z.int().positive(),
      forTree: TreeHash,
      changes: z
        .discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('documentation') }),
          z.strictObject({
            kind: z.literal('changed'),
            path: ResourcePath,
            count: z.int().positive(),
          }),
          z.strictObject({ kind: z.literal('unknown') }),
        ])
        .optional(),
    })
    .optional(),
  routeSource: RouteDiscoverySourceSchema.optional(),
  blockedExternalRequests: z.int().nonnegative().optional(),
  provenance: ProofProvenance,
});
export type VisualCapturePair = z.infer<typeof VisualCapturePair>;
export const VisualCompareBlock = z.strictObject({
  private: z.literal(true).optional(),
  kind: z.literal('visual_compare'),
  pairs: z.array(VisualCapturePair),
  failureStage: CaptureFailureStage.optional(),
  scenarioStatuses: z
    .array(
      z.strictObject({
        private: z.literal(true).optional(),
        scenarioId: Identifier,
        scenarioRevision: z.int().positive(),
        provenance: ProofProvenance,
      }),
    )
    .optional(),
  provenance: ProofProvenance,
});
export type VisualCompareBlock = z.infer<typeof VisualCompareBlock>;
const Finding = {
  runId: Identifier,
  round: z.int().nonnegative().nullable(),
  text: z.string(),
};
const Verdict = z.enum(['pass', 'revise', 'inconclusive']).nullable();
const Check = z.strictObject({
  commandId: Identifier,
  name: z.string(),
  verificationId: Identifier,
  verdict: z.enum(['pass', 'fail', 'inconclusive']),
  reason: VerificationReason.optional(),
  provenance: ProofProvenance,
});
export const CriteriaMatrixBlock = z.strictObject({
  kind: z.literal('criteria_matrix'),
  rows: z.array(
    z.strictObject({
      index: z.int().positive(),
      text: z.string(),
      isDefault: z.literal(true).optional(),
      meetingItemId: Identifier.optional(),
      meetingDissentCardIds: z.array(Identifier).optional(),
      reviewFindings: z.array(
        z.strictObject({
          ...Finding,
          attemptId: Identifier,
          artifactVersionId: Identifier,
          severity: z.enum(['required', 'advisory']),
        }),
      ),
      counterFindings: z.array(z.strictObject({ ...Finding, executionId: Identifier })),
      linkedChecks: z.array(Check),
    }),
  ),
  unlinkedChecks: z.array(Check),
  latestVerdict: Verdict,
  provenance: ProofProvenance,
});
export type CriteriaMatrixBlock = z.infer<typeof CriteriaMatrixBlock>;

export const shownCriteria = <Row extends CriteriaMatrixBlock['rows'][number]>(
  rows: readonly Row[],
): Row[] =>
  rows.filter(
    (row) =>
      !row.isDefault ||
      row.reviewFindings.length ||
      row.counterFindings.length ||
      row.linkedChecks.length,
  );

const Side = z.strictObject({
  verdict: z.enum(['pass', 'fail', 'inconclusive', 'not_run']),
  reason: VerificationReason.optional(),
  provenance: ProofProvenance,
});
export const StructuralPair = z.strictObject({
  baseTree: TreeHash,
  headTree: TreeHash,
  sourceId: Identifier,
  recordedAt: z.iso.datetime(),
  base: CodeScan,
  head: CodeScan,
});
export type StructuralPair = z.infer<typeof StructuralPair>;
const findings = z.array(CodeFinding).max(512);
export const ChecksCompareBlock = z.strictObject({
  kind: z.literal('checks_compare'),
  structural: StructuralPair.extend({
    changes: z.strictObject({ added: findings, existing: findings, resolved: findings }).nullable(),
  }).optional(),
  rows: z.array(
    z.strictObject({
      commandId: Identifier,
      name: z.string(),
      base: Side,
      head: Side,
      change: CheckComparisonChange,
      comparisonReason: CheckComparisonReason.optional(),
    }),
  ),
  provenance: ProofProvenance,
});
export type ChecksCompareBlock = z.infer<typeof ChecksCompareBlock>;
const Extra = { title: z.string().min(1), provenance: ProofProvenance };
export const DataChartBlock = z.strictObject({
  ...Extra,
  kind: z.literal('data_chart'),
  series: z.array(
    z.strictObject({
      name: z.string(),
      points: z.array(z.strictObject({ label: z.string(), value: z.number() })),
    }),
  ),
});
export type DataChartBlock = z.infer<typeof DataChartBlock>;
export const MetricCompareBlock = z.strictObject({
  ...Extra,
  kind: z.literal('metric_compare'),
  metrics: z.array(
    z.strictObject({
      name: z.string(),
      unit: z.string(),
      base: z.number().nullable(),
      head: z.number().nullable(),
    }),
  ),
});
export type MetricCompareBlock = z.infer<typeof MetricCompareBlock>;
const DiagramChange = z.enum(['added', 'removed', 'changed', 'unchanged']);
const DiagramLabel = z.string().trim().min(1).max(120);
const DiagramSide = z.enum(['base', 'head']);
export const DiagramDiffBlock = z.strictObject({
  ...Extra,
  kind: z.literal('diagram_diff'),
  view: z.enum(['flow', 'architecture']).optional(),
  explanation: z.string().trim().min(1).max(800).optional(),
  impact: z.string().trim().min(1).max(400).optional(),
  nodes: z.array(
    z.strictObject({
      nodeId: Identifier,
      label: z.string(),
      beforeLabel: DiagramLabel.optional(),
      change: DiagramChange,
    }),
  ),
  edges: z.array(
    z.strictObject({
      from: Identifier,
      to: Identifier,
      change: DiagramChange.optional(),
      label: DiagramLabel.optional(),
      beforeLabel: DiagramLabel.optional(),
    }),
  ),
  fileBindings: z.array(
    z.strictObject({
      nodeId: Identifier,
      path: ResourcePath,
      line: z.int().positive().optional(),
      side: DiagramSide.optional(),
    }),
  ),
});
export type DiagramDiffBlock = z.infer<typeof DiagramDiffBlock>;
export const ReviewGuideScope = z.enum(['session', 'since_read']);
export type ReviewGuideScope = z.infer<typeof ReviewGuideScope>;
export const ReviewGuideLocale = z.enum(['en', 'ko']);
export type ReviewGuideLocale = z.infer<typeof ReviewGuideLocale>;
const BriefComparison = z.strictObject({
  baseTree: TreeHash,
  headTree: TreeHash,
  copyGeneration: z.int().positive(),
});
export const MarkBriefRead = BriefComparison.extend({ readTree: TreeHash.nullable() });
export type MarkBriefRead = z.infer<typeof MarkBriefRead>;
export const ReviewGuideRequest = z.strictObject({
  scope: ReviewGuideScope.optional(),
  locale: ReviewGuideLocale.optional(),
  expected: BriefComparison.optional(),
});
export type ReviewGuideRequest = z.infer<typeof ReviewGuideRequest>;
export const ReviewGuideComparisonKey = z.strictObject({
  bindingId: Identifier,
  sessionId: Identifier,
  copyGeneration: z.int().positive(),
  baseRef: z.string().min(1),
  baseTree: TreeHash,
  headRef: z.string().min(1),
  headSha: TreeHash,
  headTree: TreeHash,
  mergeBase: TreeHash.nullable(),
  criteriaHash: ContentHash,
});
export type ReviewGuideComparisonKey = z.infer<typeof ReviewGuideComparisonKey>;
export const ReviewGuideStop = z
  .strictObject({
    title: z.string().trim().min(1).max(120),
    rationale: z.string().trim().min(1).max(800),
    filePath: ResourcePath,
    startLine: z.int().positive(),
    endLine: z.int().positive(),
    linkedCriteriaIds: z.array(Identifier).max(20).optional(),
  })
  .refine((stop) => stop.startLine <= stop.endLine, 'invalid line range');
export type ReviewGuideStop = z.infer<typeof ReviewGuideStop>;
export const ReviewGuideCoverage = z
  .strictObject({
    totalFiles: z.int().nonnegative(),
    coveredFiles: z.int().nonnegative(),
    uncoveredFiles: z.array(z.string().min(1)),
  })
  .refine(
    (coverage) => coverage.coveredFiles + coverage.uncoveredFiles.length === coverage.totalFiles,
  );
export type ReviewGuideCoverage = z.infer<typeof ReviewGuideCoverage>;
const ReviewGuideProvenance = z.strictObject({
  kind: z.literal('agent_summary'),
  recordedAt: z.iso.datetime(),
});
export const ReviewGuideDiagram = DiagramDiffBlock.extend({
  provenance: ReviewGuideProvenance,
  title: z.string().trim().min(1).max(120),
  nodes: DiagramDiffBlock.shape.nodes.element
    .extend({ label: DiagramLabel })
    .array()
    .min(1)
    .max(20),
  edges: DiagramDiffBlock.shape.edges.max(40),
  fileBindings: DiagramDiffBlock.shape.fileBindings.max(32),
});
export const ReviewGuideSummary = z.object({
  summary: z.string().trim().min(1).max(800).optional(),
  highlights: z.array(z.string().trim().min(1).max(300)).max(6).optional(),
  reviewPoints: z.array(z.string().trim().min(1).max(300)).max(6).optional(),
});
const ReviewGuide = {
  ...ReviewGuideSummary.shape,
  anchorPolicy: z.literal('changed_lines').optional(),
  scope: ReviewGuideScope.optional(),
  locale: ReviewGuideLocale.optional(),
  guideId: Identifier,
  comparison: ReviewGuideComparisonKey,
  provenance: ReviewGuideProvenance,
  stops: z.array(ReviewGuideStop).max(16),
  diagram: ReviewGuideDiagram.optional(),
  coverage: ReviewGuideCoverage,
};
export const ReviewGuideView = z.discriminatedUnion('status', [
  z.strictObject({ ...ReviewGuide, status: z.literal('current') }),
  z.strictObject({
    ...ReviewGuide,
    status: z.literal('stale'),
    staleReason: z.enum([
      'base_changed',
      'head_changed',
      'files_changed',
      'merge_base_changed',
      'criteria_changed',
      'paddock_changed',
      'comparison_unavailable',
    ]),
  }),
]);
export type ReviewGuideView = z.infer<typeof ReviewGuideView>;
export const ReviewGuideFileRequest = z
  .strictObject({
    guideId: Identifier,
    headTree: TreeHash,
    path: ResourcePath,
    side: DiagramSide.optional(),
    line: z.int().positive().optional(),
    endLine: z.int().positive().optional(),
  })
  .refine(({ line, endLine }) =>
    line === undefined ? endLine === undefined : endLine !== undefined && line <= endLine,
  );
export type ReviewGuideFileRequest = z.infer<typeof ReviewGuideFileRequest>;
export const ReviewGuideFileView = ReviewGuideFileRequest.safeExtend({
  baseTree: TreeHash,
  text: z.string(),
});
export type ReviewGuideFileView = z.infer<typeof ReviewGuideFileView>;
export const ReviewDecisionRequest = z.strictObject({
  runId: Identifier.optional(),
  from: TreeHash,
  to: TreeHash,
  decision: z.enum(['approved', 'changes_requested']),
  note: z.string().max(2000),
  expectedCopyGeneration: z.int().positive().optional(),
  expectedComparison: ReviewPrOrigin.pick({
    headSha: true,
    baseRefName: true,
    baseSha: true,
    mergeBase: true,
  }).optional(),
});
export type ReviewDecisionRequest = z.infer<typeof ReviewDecisionRequest>;
export const MeetingCriteriaSource = z.strictObject({
  sessionId: Identifier,
  title: z.string().max(200),
  deleted: z.boolean(),
  items: z
    .array(z.strictObject({ itemId: Identifier, original: z.string().max(4000).optional() }))
    .min(1)
    .max(100),
});
export type MeetingCriteriaSource = z.infer<typeof MeetingCriteriaSource>;
export const ProofReferenceImageSchema = z.strictObject({
  kind: z.enum(['reference', 'live_preview', 'head_only']).optional(),
  focus: z.string().min(1).max(120).optional(),
  tree: TreeHash.optional(),
  width: Viewport.shape.width.optional(),
  height: Viewport.shape.height.optional(),
  focusRegion: ChangedRegion.optional(),
  evidenceId: z.union([ContentHash, Identifier]),
  url: z.string().min(1).max(512),
  route: CaptureSettings.shape.route.optional(),
  runId: Identifier,
  recordedAt: z.iso.datetime(),
});
export type ProofReferenceImage = z.infer<typeof ProofReferenceImageSchema>;
export const ProofBriefView = z.strictObject({
  authProfiles: z.array(ProofAuthProfile).max(16).optional(),
  criteriaRef: z.strictObject({ runId: Identifier, versionId: Identifier }).optional(),
  criteriaSource: MeetingCriteriaSource.optional(),
  reviewComparison: z
    .strictObject({
      origin: ReviewPrOrigin,
      copyGeneration: z.int().positive().optional(),
      workingTree: TreeHash,
      remote: ReviewPrOrigin.pick({
        headSha: true,
        baseRefName: true,
        baseSha: true,
        observedAt: true,
      }).nullable(),
    })
    .optional(),
  externalTurns: z.array(ExternalTurnView).optional(),
  sessionId: Identifier,
  baseTree: TreeHash,
  headTree: TreeHash,
  latestVerdict: Verdict,
  overallProvenance: ProofProvenance,
  criteriaMatrix: CriteriaMatrixBlock,
  checksCompare: ChecksCompareBlock,
  visualCompare: VisualCompareBlock,
  autoCapture: ProofBriefAutoCaptureSchema.optional(),
  referenceImages: z.array(ProofReferenceImageSchema).max(8).optional(),
  extraBlocks: z.array(
    z.discriminatedUnion('kind', [DataChartBlock, MetricCompareBlock, DiagramDiffBlock]),
  ),
  reviewGuide: ReviewGuideView.nullable().optional(),
  guideContext: z
    .strictObject({
      copyGeneration: z.int().positive(),
      totalFiles: z.int().nonnegative().nullable(),
      readTree: TreeHash.nullable(),
      sinceRead: z
        .strictObject({
          baseTree: TreeHash,
          totalFiles: z.int().positive(),
          reviewGuide: ReviewGuideView.nullable(),
        })
        .optional(),
    })
    .optional(),
});
export type ProofBriefView = z.infer<typeof ProofBriefView>;
export const PublicProofBriefView = ProofBriefView.omit({
  authProfiles: true,
  autoCapture: true,
  referenceImages: true,
  criteriaRef: true,
  criteriaSource: true,
  reviewGuide: true,
  guideContext: true,
  reviewComparison: true,
}).refine(
  ({ visualCompare }) =>
    !visualCompare.private &&
    !visualCompare.pairs.some(
      (pair) => pair.private || pair.screen || pair.route || pair.reusedFrom?.changes,
    ) &&
    !visualCompare.scenarioStatuses?.some((status) => status.private),
);
