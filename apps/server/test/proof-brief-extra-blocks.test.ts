import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ProofBriefView,
  TERMINAL_RUN_STATUSES,
  type VerificationReport,
} from '@corral/contracts';
import { Coordinator, emptyProjection, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteCorralRepository, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, runSnapshot, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gitText } from '../src/files/git.ts';
import type { WorkspaceService } from '../src/files/service.ts';
import { ProofBriefService } from '../src/proof-brief/service.ts';

const clock = new FakeClock();
const summary = { kind: 'agent_summary' };
const fence = (tag: string, json: unknown) => ['```' + tag, JSON.stringify(json), '```'].join('\n');
const diagram = {
  kind: 'diagram_diff',
  title: 'Routing',
  provenance: summary,
  nodes: [{ nodeId: 'node', label: 'App', change: 'added' }],
  edges: [],
  fileBindings: [],
};
let db: ReturnType<typeof openDatabase>;
let store: SqliteRunStore;
let root: string;
let base: string;
let head: string;
let service: ProofBriefService;
let visualScenarios: { scenarioId: string; revision: number }[];
const view = () => service.view('session', 'project');

beforeEach(async () => {
  visualScenarios = [];
  root = await mkdtemp(join(tmpdir(), 'corral-extra-'));
  await gitText(root, ['init', '-q']);
  base = await gitText(root, ['write-tree']);
  await writeFile(join(root, 'app'), 'one\ntwo\n');
  await symlink('/etc/passwd', join(root, 'link'));
  await gitText(root, ['add', '.']);
  head = await gitText(root, ['write-tree']);
  db = openDatabase(':memory:');
  store = new SqliteRunStore(db);
  store.insertRun({
    runId: 'run',
    sessionId: 'session',
    projection: { ...emptyProjection('run'), status: 'succeeded' },
    snapshot: runSnapshot({ criteriaVersionId: 'criteria', startedAt: clock.nowIso() }),
  });
  const files = {
    treeAsItStands: async () => head,
    worktreeView: () => null,
    copyOf: () => ({ baseTree: base, worktree: root }),
    projectTools: { latest: () => ({ visualScenarios, checks: [{ id: 'check', name: 'Build' }] }) },
  } as unknown as WorkspaceService;
  service = new ProofBriefService({
    db,
    files,
    store,
    clock,
    timers: clock,
    directory: root,
    compareRun: async () => 'run',
  });
});
afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

function artifact(
  id: string,
  body: string,
  options: { submitted?: boolean; bodyAvailable?: boolean } = {},
) {
  const projection = store.getRun('run')?.projection;
  if (!projection) throw new Error('missing run');
  projection.artifacts[id] = {
    artifactVersionId: id,
    artifactId: id,
    version: 1,
    parentVersionId: null,
    name: id,
    contract: 'text',
    contentHash: 'a'.repeat(64),
    byteLength: Buffer.byteLength(body),
    authorExecutionId: 'writer',
    modelCallId: null,
    contextSnapshotId: null,
    submitted: true,
    ...options,
    configRevision: 1,
    criteriaVersionId: 'criteria',
    inputArtifactVersionIds: [],
  };
  store.putArtifactText('run', id, body);
  store.saveProjection('run', projection);
  return projection;
}

function check(
  id: string,
  tree: string,
  text: string,
  overrides: Partial<VerificationReport> = {},
) {
  const report: VerificationReport = {
    verificationId: id,
    sessionId: 'session',
    owner: { kind: 'manual', sessionId: 'session' },
    tree,
    commandId: 'check',
    configRevision: 1,
    fingerprint: '0'.repeat(64),
    state: 'completed',
    verdict: 'pass',
    exitCode: 0,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    targetUnchanged: true,
    durationMs: 999,
    startedAt: clock.nowIso(),
    endedAt: clock.nowIso(),
    output: { text, bytes: text.length, hash: '0'.repeat(64), truncated: false },
    ...overrides,
  };
  db.prepare(`INSERT INTO verifications
    (id,session_id,command_id,command_json,tree,timed_out,output_tail,state,started_at,report_json)
    VALUES (?,'session','check','{"name":"Build"}',?,0,'','passed',?,?)`).run(
    id,
    tree,
    clock.nowIso(),
    JSON.stringify(report),
  );
}
it('reports stale captures ahead of unavailable scenarios in either order', async () => {
  const saved = await new SqliteCorralRepository(db, { clock }).createSession({
    projectId: 'default',
    title: 'Scenarios',
  });
  if (!saved.ok) throw new Error(saved.message);
  const { sessionId } = saved.session;
  visualScenarios = ['missing', 'changed'].map((scenarioId) => ({ scenarioId, revision: 1 }));
  const observed = (tree: string) => ({
    kind: 'observed',
    tree,
    sourceKind: 'capture',
    sourceId: 'capture',
    recordedAt: clock.nowIso(),
  });
  const image = (captureId: string) => ({
    captureId,
    width: 64,
    height: 64,
    provenance: observed(base),
  });
  const pair = {
    scenarioId: 'changed',
    scenarioRevision: 1,
    theme: 'light',
    viewport: { label: 'test', width: 64, height: 64 },
    baseTree: base,
    headTree: base,
    base: image('before'),
    head: image('after'),
    provenance: observed(base),
  };
  db.prepare(
    "INSERT INTO proof_captures(session_id, scenario_id, scenario_revision, block_json) VALUES (?,'changed',1,?)",
  ).run(
    sessionId,
    JSON.stringify({ kind: 'visual_compare', pairs: [pair], provenance: observed(base) }),
  );
  for (const order of [
    ['unavailable', 'stale'],
    ['stale', 'unavailable'],
  ]) {
    const brief = await service.view(sessionId, 'default');
    expect(brief.visualCompare.scenarioStatuses?.map((s) => s.provenance.kind)).toEqual(order);
    expect(brief.visualCompare.provenance.kind).toBe('stale');
    expect(brief.overallProvenance.kind).toBe('stale');
    visualScenarios.reverse();
  }
});

it('reads the final workspace answer even when retained investigations fill the visual limit', async () => {
  const saved = await new SqliteCorralRepository(db, { clock }).createSession({
    projectId: 'default',
    title: 'Multi-agent change',
  });
  if (!saved.ok) throw new Error(saved.message);
  const { sessionId } = saved.session;
  const final = {
    ...diagram,
    view: 'flow',
    title: 'Final route',
    fileBindings: [{ nodeId: 'node', path: 'app', line: 2, side: 'head' }],
  };
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory('team'),
    store,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: true,
      appendNotes: false,
      reply: (_turn, { purpose }) =>
        purpose === 'main'
          ? `Changed dispatch.\n${fence('corral-visual', final)}`
          : fence('corral-visual', Array(12).fill(diagram)),
    }),
  });
  const transport = new InProcessTransport(coordinator, { workspace: { mode: 'copy' } });
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'start',
    sessionId,
    brief: 'Update dispatch',
    mode: 'mock',
    choice: { modelProfile: 'model-a' },
  });
  if (!runId) throw new Error(JSON.stringify(receipt));
  const run = await waitForProjection(transport, runId, (p) => TERMINAL_RUN_STATUSES.has(p.status));
  expect(run.status).toBe('succeeded');
  expect(Object.values(run.artifacts).filter((a) => a.submitted)).toHaveLength(3);
  expect((await service.view(sessionId, 'default')).extraBlocks).toEqual([final]);
});

it('only uses the completed main task for a successful legacy run without output references', async () => {
  artifact('early', fence('corral-visual', { ...diagram, title: 'Earlier attempt' }));
  const projection = artifact('final', fence('corral-visual', diagram));
  projection.tasks.main = {
    taskId: 'main',
    name: 'Assistant',
    purpose: 'main',
    contract: 'text',
    status: 'completed',
    attemptCount: 2,
    activeExecutionId: null,
    submittedArtifactVersionIds: ['final'],
  };
  store.saveProjection('run', projection);
  expect((await view()).extraBlocks).toEqual([diagram]);
  store.saveProjection('run', { ...projection, status: 'interrupted' });
  expect((await view()).extraBlocks).toEqual([]);
});

it('never substitutes an earlier submission for a missing or released final answer', async () => {
  check('real', head, JSON.stringify({ corralMetrics: [{ label: 'Count', value: 5 }] }));
  artifact('earlier', fence('corral-visual', diagram));
  const projection = artifact('released', fence('corral-visual', diagram), {
    bodyAvailable: false,
  });
  projection.output = { artifactVersionIds: ['missing', 'released'] };
  store.saveProjection('run', projection);
  expect((await view()).extraBlocks).toMatchObject([
    { kind: 'metric_compare', provenance: { kind: 'observed', tree: head } },
  ]);
});

it('honors the finalized order once per version and rejects ambiguous legacy submissions', async () => {
  const second = { ...diagram, title: 'Second diagram' };
  artifact('second', fence('corral-visual', second));
  const projection = artifact('first', fence('corral-visual', diagram));
  expect((await view()).extraBlocks).toEqual([]);
  projection.output = { artifactVersionIds: ['first', 'first', 'second'] };
  store.saveProjection('run', projection);
  expect((await view()).extraBlocks).toEqual([diagram, second]);
});

it('ignores a stale diagram even when its claimed source and line exist on the current tree', async () => {
  check('real', head, JSON.stringify({ corralMetrics: [{ label: 'Count', value: 5 }] }));
  const stale = {
    ...diagram,
    view: 'flow',
    fileBindings: [{ nodeId: 'node', path: 'app', line: 2 }],
    provenance: {
      kind: 'stale',
      sourceKind: 'verification_report',
      sourceId: 'real',
      recordedAt: clock.nowIso(),
      recordedTree: base,
      currentTree: head,
    },
  };
  artifact('result', fence('corral-visual', [stale, diagram]));
  const brief = await view();
  expect(brief.extraBlocks).toMatchObject([
    { kind: 'metric_compare', provenance: { kind: 'observed' } },
    diagram,
  ]);
  expect(brief.overallProvenance.kind).toBe('observed');
});

it('downgrades a model metric claiming a fake observed source', async () => {
  artifact(
    'fake',
    fence('corral-visual', {
      kind: 'metric_compare',
      title: 'Claim',
      metrics: [],
      provenance: {
        kind: 'observed',
        sourceId: 'fake',
        sourceKind: 'verification_report',
        tree: head,
        recordedAt: clock.nowIso(),
      },
    }),
  );
  expect((await view()).extraBlocks).toMatchObject([
    { kind: 'metric_compare', provenance: summary },
  ]);
});
it('retains only a real diagram node and line from the immutable head', async () => {
  await writeFile(join(root, 'app'), 'dirty');
  artifact(
    'graph',
    fence('corral-visual', {
      ...diagram,
      fileBindings: [
        ['node', 'app', 2],
        ['node', 'missing', 1],
        ['node', 'app', 3],
        ['node', '../etc/passwd', 1],
        ['absent', 'app', 1],
        ['node', 'link', 1],
        ['node', '/etc/passwd', 1],
        ['node', 'a\0b', 1],
      ].map(([nodeId, path, line]) => ({ nodeId, path, line })),
    }),
  );
  expect((await view()).extraBlocks).toMatchObject([
    { fileBindings: [{ nodeId: 'node', path: 'app', line: 2 }] },
  ]);
  const saved = db.prepare('SELECT proof_json FROM run_public_proofs').pluck().get() as string;
  const exported = JSON.parse(saved) as ProofBriefView;
  expect(exported.extraBlocks).toMatchObject([
    { kind: 'diagram_diff', fileBindings: [{ line: 2 }] },
  ]);
  expect(saved).not.toMatch(/Routing|"app"|passwd/);
});
it('drops legacy links to unchanged rows, unchanged files and unspecified lines', async () => {
  await writeFile(join(root, 'untouched'), 'unchanged\n');
  await gitText(root, ['add', '.']);
  base = await gitText(root, ['write-tree']);
  await writeFile(join(root, 'app'), 'one\nnew\n');
  await gitText(root, ['add', '.']);
  head = await gitText(root, ['write-tree']);
  const current = { nodeId: 'node', path: 'app', line: 2 };
  const legacy = {
    ...diagram,
    title: 'Existing routing diagram '.repeat(6).trim(),
    nodes: [
      { nodeId: 'node', label: 'Original module detail '.repeat(6).trim(), change: 'changed' },
    ],
  };
  artifact(
    'legacy',
    fence('corral-visual', {
      ...legacy,
      fileBindings: [
        { ...current, path: 'untouched', line: 1 },
        { ...current, line: 1 },
        { ...current, line: undefined },
        current,
      ],
    }),
  );
  expect((await view()).extraBlocks).toEqual([{ ...legacy, fileBindings: [current] }]);
});

it('does not attach a changed source line to an ambiguous stage ID', async () => {
  artifact(
    'ambiguous',
    fence('corral-visual', {
      ...diagram,
      view: 'flow',
      nodes: [
        { nodeId: 'step', label: 'Old stage', change: 'removed' },
        { nodeId: 'step', label: 'New stage', change: 'added' },
      ],
      fileBindings: [{ nodeId: 'step', path: 'app', side: 'head', line: 1 }],
    }),
  );
  expect((await view()).extraBlocks).toMatchObject([{ fileBindings: [] }]);
});

it('keeps only changed lines on the correct side of a submitted architecture diagram', async () => {
  base = head;
  await writeFile(join(root, 'app'), 'one\nnew\nextra\n');
  await gitText(root, ['add', '.']);
  head = await gitText(root, ['write-tree']);
  await writeFile(join(root, 'app'), 'working copy drift');
  const before = { nodeId: 'node', path: 'app', side: 'base', line: 2 };
  const after = { ...before, side: 'head', line: 3 };
  const input = {
    ...diagram,
    view: 'architecture',
    explanation: 'Move dispatch out of /home/private/local.',
    impact: 'Dispatch now has a separate retry path.',
    nodes: [
      { nodeId: 'node', label: 'Dispatcher', beforeLabel: 'Router', change: 'changed' },
      { nodeId: 'retry', label: 'Retry', change: 'added' },
    ],
    edges: [{ from: 'node', to: 'retry', change: 'added', label: 'When pending' }],
    fileBindings: [
      before,
      after,
      after,
      { ...after, side: 'base' },
      { ...before, line: 1 },
      { ...before, nodeId: 'retry' },
      { ...after, nodeId: 'missing' },
      { ...after, side: 'disk' },
    ],
  };
  artifact('plan', fence('corral-visual', input));
  expect((await view()).extraBlocks).toEqual([
    {
      ...input,
      explanation: expect.stringContaining('[path]'),
      fileBindings: [before, after],
    },
  ]);
  const saved = db.prepare('SELECT proof_json FROM run_public_proofs').pluck().get() as string;
  expect(saved).not.toMatch(/Dispatcher|Router|When pending|retry path|Move dispatch|private/);
});

it('pairs observed tree metrics, ignores self-reported baselines and marks retained values stale on drift', async () => {
  check('old', base, JSON.stringify({ corralMetrics: [{ label: 'Count', value: 3 }] }));
  check(
    'new',
    head,
    JSON.stringify({
      corralMetrics: [
        { label: 'Count', value: 5 },
        { label: 'Bytes', before: 20, after: 12, unit: 'B', higherIsBetter: false },
      ],
    }),
  );
  const observed = await view();
  expect(observed.extraBlocks).toMatchObject([
    {
      kind: 'metric_compare',
      provenance: { kind: 'observed', tree: head },
      metrics: [
        { name: 'Count', base: 3, head: 5 },
        { name: 'Bytes', base: null, head: 12, unit: 'B' },
      ],
    },
  ]);
  expect(JSON.stringify(observed)).not.toMatch(/private|stdout|999/);
  const saved = db.prepare('SELECT proof_json FROM run_public_proofs').pluck().get() as string;
  expect(JSON.parse(saved).extraBlocks).toMatchObject([
    {
      kind: 'metric_compare',
      metrics: [
        { base: 3, head: 5 },
        { base: null, head: 12 },
      ],
    },
  ]);
  expect(saved).not.toMatch(/private|stdout|Count|Bytes/);
  const previous = head;
  head = 'c'.repeat(40);
  check('plain', head, 'duration only');
  const stale = await view();
  expect(stale.extraBlocks).toMatchObject([
    {
      metrics:
        observed.extraBlocks[0]?.kind === 'metric_compare' ? observed.extraBlocks[0].metrics : [],
      provenance: { kind: 'stale', recordedTree: previous, currentTree: head },
    },
  ]);
  expect(stale.overallProvenance.kind).toBe('stale');
});
it('ignores malformed, unknown, oversized and nested fences and caps valid submitted blocks', async () => {
  artifact('draft', fence('corral-visual', diagram), { submitted: false });
  const chart = { kind: 'data_chart', title: 'Trend', provenance: summary, series: [] };
  artifact(
    'charts',
    [
      '```corral-visual\n{\n```',
      fence('corral-visual', { kind: 'unknown' }),
      fence('corral-visual', { ...diagram, title: 'x'.repeat(33000) }),
      '````md\n' + fence('corral-visual', diagram) + '\n````',
      fence('corral-visual', Array(15).fill(chart)),
    ].join('\n'),
  );
  expect((await view()).extraBlocks).toEqual(Array(12).fill(chart));
});
it('keeps the host check and criteria evidence observed alongside a model diagram', async () => {
  check('plain', head, 'no numeric measurements');
  artifact('graph', fence('corral-visual', diagram));
  const brief = await view();
  expect(brief.criteriaMatrix.provenance.kind).toBe('observed');
  expect(brief.checksCompare.provenance.kind).toBe('observed');
  expect(brief.overallProvenance.kind).toBe('observed');
  expect(brief.extraBlocks).toEqual([diagram]);
});

it('authenticates the contents of a model claim against the host report', async () => {
  check('real', head, JSON.stringify({ corralMetrics: [{ label: 'Count', after: 4 }] }));
  const [record] = (await view()).extraBlocks;
  if (record?.kind !== 'metric_compare') throw new Error('missing host record');
  artifact(
    'result',
    fence('corral-visual', [
      { ...record, provenance: { ...record.provenance, tree: base } },
      { ...record, metrics: [{ name: 'Count', base: null, head: 400, unit: '' }] },
      { ...record, metrics: [{ name: 'Count', base: null, head: 4, unit: '%' }] },
      { ...record, provenance: { ...record.provenance, sourceId: 'missing-report' } },
    ]),
  );
  const blocks = (await view()).extraBlocks;
  expect(blocks[1]).toEqual(record);
  expect(blocks[2]?.provenance).toEqual(summary);
  expect(blocks[3]?.provenance).toEqual(summary);
  expect(blocks[4]?.provenance).toEqual(summary);
});

it('excludes changed targets, incomplete output, ambiguous values and private metric labels', async () => {
  const payload = { corralMetrics: [{ label: 'Count', value: 3 }] };
  check('changed', head, JSON.stringify(payload), { targetUnchanged: false });
  check('partial', head, '', {
    output: { text: JSON.stringify(payload), truncated: true, bytes: 88888, hash: '0'.repeat(64) },
  });
  check('mixed', head, JSON.stringify({ corralMetrics: [{ label: 'Count', value: 3, after: 4 }] }));
  check(
    'private',
    head,
    JSON.stringify({ corralMetrics: [{ label: '/home/private/user', value: 3 }] }),
  );
  const brief = await view();
  expect(brief.extraBlocks).toEqual([]);
  expect(JSON.stringify(brief)).not.toContain('/home/private');
});

it('ignores a metrics fence printed between other check output', async () => {
  check(
    'fence',
    head,
    [
      'starting',
      fence('corral-metrics', { corralMetrics: [{ label: 'latency', value: 123 }] }),
      'done',
    ].join('\n'),
  );
  expect((await view()).extraBlocks).toEqual([]);
});

it('only pairs latency with a measurement from the base tree', async () => {
  check(
    'head',
    head,
    JSON.stringify({ corralMetrics: [{ label: 'latency', before: 999, after: 10 }] }),
  );
  const block = { kind: 'metric_compare', provenance: { kind: 'observed', tree: head } };
  expect((await view()).extraBlocks).toMatchObject([
    { ...block, metrics: [{ name: 'latency', base: null, head: 10 }] },
  ]);
  check('base', base, JSON.stringify({ corralMetrics: [{ label: 'latency', value: 27 }] }));
  expect((await view()).extraBlocks).toMatchObject([
    { ...block, metrics: [{ name: 'latency', base: 27, head: 10 }] },
  ]);
});

it('keeps non-metric verification logs out of the reports parsed by the brief', async () => {
  const log = 'verbose check message '.repeat(1024);
  check('plain', head, log);
  const parse = vi.spyOn(JSON, 'parse');
  try {
    expect((await view()).checksCompare.rows).toHaveLength(1);
    expect(parse.mock.calls.some(([input]) => input.includes(log))).toBe(false);
  } finally {
    parse.mockRestore();
  }
});

it('keeps a newer error over a superseded Head failure and its measurements', async () => {
  check('baseline', base, '');
  check('earlier', head, JSON.stringify({ corralMetrics: [{ label: 'latency', value: 10 }] }), {
    verdict: 'fail',
    exitCode: 1,
  });
  check('retry', head, '', {
    state: 'error',
    verdict: 'inconclusive',
    timedOut: true,
    exitCode: null,
  });
  const brief = await view();
  expect(brief.checksCompare.rows).toMatchObject([
    {
      head: { verdict: 'inconclusive', reason: 'timed_out', provenance: { sourceId: 'retry' } },
      change: 'comparison_unavailable',
    },
  ]);
  expect(brief.extraBlocks).toEqual([]);
});

it('reads the effective argv before comparing legacy reports with the same command ID', async () => {
  check('before', base, '');
  check('after', head, '', { verdict: 'fail', exitCode: 1 });
  db.prepare(
    "UPDATE verifications SET command_json=json_set(command_json,'$.argv',json_array('test',id))",
  ).run();
  expect((await view()).checksCompare.rows).toMatchObject([
    {
      change: 'comparison_unavailable',
      comparisonReason: 'configuration_changed',
    },
  ]);
});
