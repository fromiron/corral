import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProofBriefView, ProofProvenance } from '@corral/contracts';
import {
  builtinPlaybooks,
  Coordinator,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  type RunProjection,
  waitForProjection,
} from '@corral/core';
import { FakeClock, runRequest, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';

const SESSION = 'session_sample';
const BASE = '4b1d8e0c2a6f9b3e5d7c1a0f8e6d4c2b9a7f5e3d';
const HEAD = '9c2e4a6b8d0f1e3c5a7b9d1f3e5c7a9b2d4f6e8a';
const RECORDED = '2026-12-01T09:30:00.000Z';
const finished = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

const request = runRequest({
  commandId: 'sample_meeting_handoff',
  sessionId: SESSION,
  input: {
    brief: 'Give the HTTP client a retry budget so a failing upstream cannot stall a request.',
    criteria: [
      'Retries stop once the budget for the request is spent.',
      'A 429 response waits for its Retry-After before the next attempt.',
    ],
  },
  playbook: builtinPlaybooks().find((book) => book.id === 'fix-bug')!,
});
const store = new InMemoryRunStore();
const clock = new FakeClock();
const coordinator = new Coordinator({
  store,
  clock,
  timers: clock,
  ids: new SequentialIdFactory(),
  agents: new ScriptedAgentAdapter({ turns: 1, appendNotes: false }),
});
const transport = new InProcessTransport(coordinator);
const first = coordinator.startRun(request, undefined, {
  meetingHandoff: {
    sourceSessionId: 'meeting_sample',
    targetSessionId: SESSION,
    commandId: 'sample_handoff',
    decisionVersionId: 'decision_retry_budget_v2',
    criteriaItemMap: [
      { position: 1, itemId: 'item_budget' },
      { position: 2, itemId: 'item_retry_after' },
    ],
    leftOutCriteria: [{ itemId: 'item_jitter', text: 'Add jitter to every backoff.' }],
  },
});
if (!first.runId) throw new Error(JSON.stringify(first.receipt.error));
const run = await waitForProjection(transport, first.runId, finished);
if (run.status !== 'succeeded') throw new Error(run.statusReason ?? run.status);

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
const writer = run.executionOrder.find((id) => run.executions[id]?.purpose === 'main');
if (!writer) throw new Error('Missing execution');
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
            runId: first.runId,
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

const exported = exportRunArchive(store, first.runId);
if (exported.visibility !== 'public') throw new Error('expected a public archive');
const archive = openRunArchive({ ...exported, proofBrief: proof });
const out = join(import.meta.dirname, '..', 'src', 'demo', 'sample-replay.json');
writeFileSync(out, `${JSON.stringify(archive, null, 2)}\n`);
console.log(`wrote ${out}: ${archive.events.length} events`);
