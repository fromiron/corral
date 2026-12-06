import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CorralDefinition, ProofBriefView, ProofProvenance } from '@corral/contracts';
import {
  Coordinator,
  draftFromPlan,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  type RunProjection,
  waitForProjection,
} from '@corral/core';
import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';

const TEAM = 'sample_retry_budget';
const SESSION = 'session_sample';
const BASE = '4b1d8e0c2a6f9b3e5d7c1a0f8e6d4c2b9a7f5e3d';
const HEAD = '9c2e4a6b8d0f1e3c5a7b9d1f3e5c7a9b2d4f6e8a';
const RECORDED = '2026-12-01T09:30:00.000Z';
const finished = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

const { definition } = draftFromPlan(
  {
    name: 'Retry budget',
    pattern: 'write_review',
    brief: 'Give the HTTP client a retry budget so a failing upstream cannot stall a request.',
    criteria: [
      'Retries stop once the budget for the request is spent.',
      'A 429 response waits for its Retry-After before the next attempt.',
    ],
    roles: [
      { slot: 'planner', name: 'Planner', duty: 'Turn the meeting decision into steps.' },
      { slot: 'writer', name: 'Builder', duty: 'Make the change the steps describe.' },
      { slot: 'reviewer', name: 'Breaker', duty: 'Try to break the change against the criteria.' },
    ],
    reviewRounds: 2,
    finalApproval: false,
  },
  TEAM,
);
const saved = new Map<string, CorralDefinition>([[`${TEAM}@1`, definition]]);
const store = new InMemoryRunStore();
const clock = new FakeClock();
const coordinator = new Coordinator({
  store,
  clock,
  timers: clock,
  ids: new SequentialIdFactory(),
  corrals: { getDefinition: (id, revision) => saved.get(`${id}@${revision}`) ?? null },
  agents: new ScriptedAgentAdapter({ turns: 1, appendNotes: false }),
});
const transport = new InProcessTransport(coordinator);
const start = {
  schemaVersion: '0.1' as const,
  mode: 'mock' as const,
  corralId: TEAM,
  definitionRevision: 1,
  sessionId: SESSION,
};

const first = coordinator.startRun(
  { ...start, commandId: 'sample_meeting_handoff' },
  undefined,
  undefined,
  {
    meetingHandoff: {
      sourceSessionId: 'meeting_sample',
      commandId: 'sample_handoff',
      decisionVersionId: 'decision_retry_budget_v2',
      criteriaItemMap: [
        { position: 1, itemId: 'item_budget' },
        { position: 2, itemId: 'item_retry_after' },
      ],
      leftOutCriteria: [{ itemId: 'item_jitter', text: 'Add jitter to every backoff.' }],
    },
  },
);
if (!first.runId) throw new Error(JSON.stringify(first.receipt.error));
await waitForProjection(transport, first.runId, finished);
const loop = definition.nodes.find((node) => node.type === 'loop');
const builder = definition.nodes.find(
  (node) =>
    node.type === 'agent' &&
    definition.roles.find((role) => role.id === node.roleId)?.name === 'Builder',
);
if (!loop || !builder) throw new Error('no review loop');
const fork = await transport.startRun({
  ...start,
  commandId: 'sample_fork',
  forkFrom: { runId: first.runId, nodeId: loop.id },
} as Parameters<InProcessTransport['startRun']>[0]);
if (!fork.runId) throw new Error(JSON.stringify(fork.receipt.error));
const forked = await waitForProjection(transport, fork.runId, finished);

const observed = (
  sourceKind: 'verification_report' | 'review_record',
  sourceId: string,
  tree = HEAD,
): ProofProvenance => ({
  kind: 'observed',
  tree,
  sourceKind,
  sourceId,
  recordedAt: RECORDED,
});
const writer =
  forked.executionOrder.find((id) => forked.executions[id]?.nodeId === builder.id) ?? 'execution';
const proof: ProofBriefView = {
  sessionId: SESSION,
  baseTree: BASE,
  headTree: HEAD,
  latestVerdict: 'pass',
  overallProvenance: observed('review_record', 'review_round_2'),
  criteriaMatrix: {
    kind: 'criteria_matrix',
    rows: [
      {
        index: 1,
        text: 'Retries stop once the budget for the request is spent.',
        meetingItemId: 'item_budget',
        reviewFindings: [
          {
            runId: fork.runId,
            executionId: writer,
            round: 1,
            text: 'The budget resets on every redirect, so a redirect loop retries forever.',
            severity: 'required',
          },
        ],
        counterFindings: [],
        linkedChecks: [
          {
            commandId: 'check_unit',
            name: 'Unit tests',
            verificationId: 'verification_head_unit',
            verdict: 'pass',
            provenance: observed('verification_report', 'verification_head_unit'),
          },
        ],
      },
      {
        index: 2,
        text: 'A 429 response waits for its Retry-After before the next attempt.',
        meetingItemId: 'item_retry_after',
        reviewFindings: [],
        counterFindings: [],
        linkedChecks: [],
      },
    ],
    unlinkedChecks: [
      {
        commandId: 'check_lint',
        name: 'Lint',
        verificationId: 'verification_head_lint',
        verdict: 'pass',
        provenance: observed('verification_report', 'verification_head_lint'),
      },
    ],
    latestVerdict: 'pass',
    provenance: observed('review_record', 'review_round_2'),
  },
  checksCompare: {
    kind: 'checks_compare',
    rows: [
      {
        commandId: 'check_unit',
        name: 'Unit tests',
        base: {
          verdict: 'fail',
          provenance: observed('verification_report', 'verification_base_unit', BASE),
        },
        head: {
          verdict: 'pass',
          provenance: observed('verification_report', 'verification_head_unit'),
        },
        change: 'fixed',
      },
      {
        commandId: 'check_lint',
        name: 'Lint',
        base: {
          verdict: 'pass',
          provenance: observed('verification_report', 'verification_base_lint', BASE),
        },
        head: {
          verdict: 'pass',
          provenance: observed('verification_report', 'verification_head_lint'),
        },
        change: 'unchanged',
      },
    ],
    provenance: observed('verification_report', 'verification_head_unit'),
  },
  visualCompare: {
    kind: 'visual_compare',
    pairs: [],
    provenance: { kind: 'unavailable', reason: 'scenario_not_configured' },
  },
  extraBlocks: [
    {
      kind: 'metric_compare',
      title: 'Attempts against a failing upstream',
      provenance: { kind: 'agent_summary' },
      metrics: [
        { name: 'Attempts per request', unit: 'count', base: 11, head: 3 },
        { name: 'Time to give up', unit: 's', base: 64, head: 7 },
      ],
    },
    {
      kind: 'diagram_diff',
      title: 'Modules the change touched',
      provenance: { kind: 'agent_summary' },
      nodes: [
        { nodeId: 'client', label: 'http client', change: 'changed' },
        { nodeId: 'budget', label: 'retry budget', change: 'added' },
        { nodeId: 'backoff', label: 'backoff', change: 'unchanged' },
      ],
      edges: [
        { from: 'client', to: 'budget' },
        { from: 'budget', to: 'backoff' },
      ],
      fileBindings: [],
    },
  ],
};

const exported = exportRunArchive(store, fork.runId);
if (exported.visibility !== 'public') throw new Error('expected a public archive');
const archive = openRunArchive({ ...exported, proofBrief: proof });
const out = join(import.meta.dirname, '..', 'src', 'demo', 'sample-replay.json');
writeFileSync(out, `${JSON.stringify(archive, null, 2)}\n`);
console.log(`wrote ${out}: ${archive.events.length} events`);
