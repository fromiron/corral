import {
  type ChangeOrigin,
  OBSERVATION_KEYS,
  type RunIntegrationReceipt,
  type RunIntegrationRevert,
  type RunResultBundle,
  type WholeCopyPlan,
  type WholeCopyPlanFile,
} from '@corral/contracts';

const tree = (letter: string) => letter.repeat(40);
const hash = (letter: string) => letter.repeat(64);

export const SELECTED: ChangeOrigin = {
  kind: 'run',
  sessionId: 'session',
  runId: 'run_2',
  relation: 'selected',
};
export const EARLIER: ChangeOrigin = {
  kind: 'run',
  sessionId: 'session',
  runId: 'run_1',
  relation: 'earlier',
};

export function bundleCheck(
  name: string,
  verdict: RunResultBundle['checks'][number]['verdict'],
  more: Partial<RunResultBundle['checks'][number]> = {},
): RunResultBundle['checks'][number] {
  return {
    verificationId: `verification_${name}`,
    commandId: `command_${name}`,
    configRevision: 1,
    fingerprint: hash('f'),
    tree: tree('b'),
    state: 'completed',
    verdict,
    name,
    match: 'run',
    matchesFinalTree: true,
    qualifiesForRunEnd: true,
    ...more,
  } as RunResultBundle['checks'][number];
}

export function resultBundle(more: Partial<RunResultBundle> = {}): RunResultBundle {
  return {
    sessionId: 'session',
    runId: 'run_2',
    status: 'succeeded',
    source: 'worktree',
    target: null,
    lineage: [],
    reviewComparison: null,
    ownerUnconfirmed: false,
    changes: {
      kind: 'snapshot',
      from: tree('a'),
      to: tree('b'),
      files: [
        {
          path: 'src/notes/summary.md',
          status: 'added',
          additions: 12,
          deletions: 0,
          binary: false,
          beforeBlob: null,
          afterBlob: tree('1'),
          provenance: 'managed_agent',
        },
        {
          path: 'src/app.ts',
          status: 'modified',
          additions: 30,
          deletions: 7,
          binary: false,
          beforeBlob: tree('2'),
          afterBlob: tree('3'),
          provenance: 'managed_agent',
        },
      ],
    },
    checks: [],
    criteria: { rows: [], latestVerdict: null, versionId: null, candidateVersionId: null },
    captures: [],
    restorePoint: null,
    requestRestorePoints: [],
    integrations: [],
    proposals: [],
    recipeStopReason: null,
    sessionReview: null,
    advice: [],
    observation: Object.fromEntries(
      OBSERVATION_KEYS.map((key) => [key, { level: 'observed' }]),
    ) as RunResultBundle['observation'],
    retention: { tierB: 'kept', releasedAt: null },
    checkQueue: [],
    claimReport: 'not_offered',
    claims: [],
    group: null,
    usage: { requests: 1, outputTokens: 100, unknown: 0 },
    ...more,
  };
}

export function planFile(
  path: string,
  outcome: WholeCopyPlanFile['outcome'] = 'apply',
  origins: ChangeOrigin[] = [SELECTED],
  more: Partial<WholeCopyPlanFile> = {},
): WholeCopyPlanFile {
  return {
    path,
    action: 'write',
    baseline: null,
    before: { kind: 'absent', hash: null, mode: null },
    after: { kind: 'file', hash: hash('c'), mode: '100644' },
    outcome,
    reason: outcome === 'conflict' ? 'original_changed' : null,
    origins,
    ...more,
  };
}

export function wholeCopyPlan(files: WholeCopyPlanFile[], digest = 'd'): WholeCopyPlan {
  return {
    scope: { kind: 'whole_copy', runId: 'run_2' },
    target: {
      hostId: 'host',
      projectId: 'project',
      bindingId: 'binding',
      sessionId: 'session',
      copyGeneration: 1,
    },
    copyTree: tree('b'),
    originalsHash: hash('e'),
    planDigest: hash(digest),
    sourceIdentity: 'copy',
    original: { hostId: 'host', projectId: 'project', bindingId: 'binding', identity: 'original' },
    baseline: tree('a'),
    files,
  };
}

export function applyReceipt(
  state: RunIntegrationReceipt['state'],
  files: RunIntegrationReceipt['files'],
  operationId = 'cmd_1',
): RunIntegrationReceipt {
  return {
    operationId,
    integrationId: operationId,
    approval: {
      ...wholeCopyPlan([]),
      decisionId: 'decision_1',
      approvedAt: '2026-12-09T00:00:00.000Z',
    },
    beforeCheckpointId: 'checkpoint_1',
    state,
    files,
  };
}

export function applyRevert(
  state: RunIntegrationRevert['state'],
  files: RunIntegrationRevert['files'],
  integrationId = 'cmd_1',
): RunIntegrationRevert {
  return { integrationId, state, files };
}
