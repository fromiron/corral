import { mkdtemp, mkdtempDisposable, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerificationReport, type VisualScenarioConfig } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';
import { gitText } from '../src/files/git.ts';
import { checksCompare, criteriaMatrix, resolveProvenance } from '../src/proof-brief/assemble.ts';
import { CaptureFailure, capturePair } from '../src/proof-brief/pair-capture.ts';
import { proofReports } from '../src/proof-brief/reports.ts';
import { proofBriefFact, testingFact } from '../src/pull-requests/block-inputs.ts';
import { proofSection, recordedRuns, recordedTesting } from '../src/pull-requests/evidence.ts';

const base = 'a'.repeat(40),
  head = 'b'.repeat(40);
const source = {
  sourceKind: 'verification_report' as const,
  sourceId: 'v1',
  tree: head,
  recordedAt: '2026-01-01T00:00:00.000Z',
};
it('only resolves observed provenance from the host record', () => {
  expect(resolveProvenance('v1', head, [source]).kind).toBe('observed');
  expect(resolveProvenance('v1', base, [source])).toMatchObject({
    kind: 'stale',
    recordedTree: head,
    currentTree: base,
  });
  expect(resolveProvenance('invented', head, [source])).toEqual({ kind: 'agent_summary' });
});
function report(commandId: string, tree: string, verdict: 'pass' | 'fail' | 'inconclusive') {
  const id = commandId + tree[0];
  return {
    name: commandId,
    report: VerificationReport.parse({
      verificationId: id,
      owner: { kind: 'manual', sessionId: 'session' },
      sessionId: 'session',
      commandId,
      configRevision: 1,
      fingerprint: tree[0]!.repeat(64),
      tree,
      state: 'completed',
      verdict,
      exitCode: verdict === 'pass' ? 0 : 1,
      signal: null,
      timedOut: false,
      cleanupConfirmed: true,
      durationMs: 1,
      startedAt: source.recordedAt,
      endedAt: source.recordedAt,
      output: { text: '', bytes: 0, hash: '0'.repeat(64), truncated: false },
    }),
  };
}
it('excludes a direct snapshot with identical Head and fingerprint from both Proof Brief queries', () => {
  const db = openDatabase(':memory:');
  try {
    const saved = report('unit', head, 'pass').report;
    const add = db.prepare(`INSERT INTO verifications
      (id,session_id,command_id,command_json,tree,timed_out,output_tail,state,started_at,ended_at,report_json)
      VALUES (?, 'session','unit','{"name":"Unit","argv":["true"]}',?,0,'','passed',?,?,?)`);
    add.run(saved.verificationId, head, saved.startedAt, saved.endedAt, JSON.stringify(saved));
    add.run(
      'direct',
      head,
      saved.startedAt,
      saved.endedAt,
      JSON.stringify({
        ...saved,
        verificationId: 'direct',
        owner: {
          kind: 'direct_snapshot',
          sessionId: 'session',
          bindingId: 'binding',
          identity: 'a'.repeat(64),
          operationId: 'op',
          capturedAt: saved.startedAt,
        },
      }),
    );
    for (const scope of ['brief', 'comparison'] as const)
      expect(
        proofReports(db, 'session', base, head, scope).map((entry) => entry.report.verificationId),
      ).toEqual([saved.verificationId]);
  } finally {
    db.close();
  }
});
it.each(['completed', 'error'] as const)(
  'keeps the latest %s inconclusive attempt and its source instead of reviving a Head failure',
  (state) => {
    const before = report('unit', base, 'pass');
    const failed = report('unit', head, 'fail');
    const latest = report('unit', head, 'inconclusive');
    const reason = state === 'error' ? 'timed_out' : 'target_changed';
    Object.assign(latest.report, {
      verificationId: 'retry',
      state,
      reason,
      startedAt: '2026-01-01T00:01:00.000Z',
      endedAt: '2026-01-01T00:01:01.000Z',
    });
    for (const reports of [[before, latest], [before, failed, latest], [latest]]) {
      expect(checksCompare(base, head, [], reports).rows).toMatchObject([
        {
          change: 'comparison_unavailable',
          head: { verdict: 'inconclusive', reason, provenance: { sourceId: 'retry' } },
        },
      ]);
    }
    const records = {
      registered: [],
      runsNewestFirst: recordedRuns(
        [latest, failed].map((view) => ({
          ...view,
          tree: head,
          commandId: 'unit',
        })),
      ),
    };
    const checks = [{ verdict: 'inconclusive', reason, verificationId: 'retry' }];
    expect(recordedTesting(records, head)).toMatchObject({ checks });
    expect(testingFact(records, head, [])).toMatchObject({ state: 'ready', value: { checks } });
    const brief = {
      sessionId: 'session',
      baseTree: base,
      headTree: head,
      criteriaMatrix: criteriaMatrix([], [], null, head, [latest]),
      checksCompare: checksCompare(base, head, [], [before, failed, latest]),
      visualCompare: {
        kind: 'visual_compare' as const,
        pairs: [],
        provenance: { kind: 'unavailable' as const, reason: 'not_run' as const },
      },
      extraBlocks: [],
      latestVerdict: null,
      overallProvenance: { kind: 'agent_summary' as const },
    };
    expect(proofBriefFact(brief)).toMatchObject({
      state: 'ready',
      value: {
        checks: [
          {
            head: 'inconclusive',
            change: 'comparison_unavailable',
            headReason: reason,
            headVerificationId: 'retry',
          },
        ],
      },
    });
    const text = proofSection(brief, { base: 'main', baseTree: base, headTree: head });
    expect(text).toContain('Comparison unavailable');
    const explanation =
      state === 'error' ? 'the check timed out' : 'files changed during the check';
    expect(text).toContain(`inconclusive (${explanation}, \`retry\`)`);
    expect(text).not.toContain('Newly failing');
  },
);
it('compares legacy reports and prepared checks across different input digests only when compatible', () => {
  const before = report('unit', base, 'pass');
  const after = report('unit', head, 'fail');
  const compare = () => checksCompare(base, head, [], [before, after]).rows[0];
  expect(compare()?.change).toBe('newly_failing');
  expect(checksCompare(base, head, [], [after]).rows[0]?.change).toBe('only_on_head');
  const fingerprint = 'c'.repeat(64);
  before.report.comparisonFingerprint = fingerprint;
  after.report.comparisonFingerprint = 'd'.repeat(64);
  expect(compare()).toMatchObject({
    change: 'comparison_unavailable',
    comparisonReason: 'configuration_changed',
  });
  after.report.comparisonFingerprint = fingerprint;
  before.report.preparation = { method: 'frozen', inputDigest: 'a'.repeat(64) };
  after.report.preparation = { method: 'frozen', inputDigest: 'b'.repeat(64) };
  expect(VerificationReport.parse(after.report)).toEqual(after.report);
  expect(compare()?.change).toBe('newly_failing');
  after.report.isolation = 'linux-bwrap';
  expect(compare()?.change).toBe('comparison_unavailable');
});
it('does not call an inconclusive Base a fix or a Head-only result', () => {
  const rows = checksCompare(
    base,
    head,
    [],
    [report('unit', base, 'inconclusive'), report('unit', head, 'pass')],
  ).rows;
  expect(rows[0]?.change).toBe('comparison_unavailable');
});
it('compares structural duplicates by occurrence and never infers fixes from partial or mismatched scans', () => {
  const side = (hashes: string[]) => ({
    verdict: 'warning' as const,
    files: 1,
    errors: 0,
    unsupported: 0,
    rules: [{ ruleId: 'todo-marker' as const, count: hashes.length, verdict: 'warning' as const }],
    findings: hashes.map((h, i) => ({
      file: 'a.ts',
      line: i + 1,
      column: 1,
      ruleId: 'todo-marker' as const,
      severity: 'warning' as const,
      fingerprint: h.repeat(64),
    })),
  });
  const pair = {
    baseTree: base,
    headTree: head,
    sourceId: 'scan_1',
    recordedAt: source.recordedAt,
    base: side(['a', 'b']),
    head: side(['c', 'a', 'a']),
  };
  expect(checksCompare(base, head, [], [], pair).structural?.changes).toMatchObject({
    added: [{ line: 1 }, { line: 3 }],
    existing: [{ line: 2 }],
    resolved: [{ line: 2 }],
  });
  expect(
    checksCompare(base, head, [], [], {
      ...pair,
      head: { ...pair.head, errors: 1, verdict: 'inconclusive' },
    }).structural?.changes,
  ).toBeNull();
  expect(checksCompare(base, base, [], [], pair).structural).toBeUndefined();
});
it('compares exact reports, separates unlinked checks and never assigns criterion pass', () => {
  const reports = [
    report('fixed', head, 'pass'),
    report('fixed', base, 'fail'),
    report('broken', head, 'fail'),
    report('broken', base, 'pass'),
    report('old', base, 'pass'),
  ];
  const checks = checksCompare(base, head, [], reports);
  expect(checks.rows.map((row) => row.change)).toEqual(['newly_failing', 'fixed', 'not_run']);
  expect(checks.rows[2]?.head.verdict).toBe('not_run');
  const matrix = criteriaMatrix(['works'], [], null, head, reports);
  expect(matrix.rows[0]).toEqual({
    index: 1,
    text: 'works',
    reviewFindings: [],
    counterFindings: [],
    linkedChecks: [],
  });
  expect(matrix.unlinkedChecks).toHaveLength(5);
  const brief = {
    baseTree: base,
    headTree: head,
    criteriaMatrix: matrix,
    checksCompare: checks,
    visualCompare: {
      kind: 'visual_compare' as const,
      pairs: [],
      provenance: { kind: 'unavailable' as const, reason: 'not_run' as const },
    },
  };
  expect(proofSection(brief, { base: 'main', baseTree: base, headTree: head })).toContain(
    'Newly failing',
  );
  for (const [b, h] of [
    [head, head],
    [base, base],
  ] as const) {
    const section = proofSection(brief, { base: 'main', baseTree: b, headTree: h });
    expect(section).toContain('Stale');
    expect(section).toContain(`this PR compares main ${b.slice(0, 8)} → ${h.slice(0, 8)}`);
    expect(section).not.toContain('Newly failing');
  }
});

const scenario: VisualScenarioConfig = {
  scenarioId: 'app',
  name: 'App',
  revision: 1,
  serviceCommandId: 'serve',
  route: '/',
  viewports: [{ label: 'test', width: 64, height: 64 }],
  themes: ['light'],
  readiness: { kind: 'text', value: 'Ready', timeoutMs: 1000 },
};
it('captures each pinned tree in its own writable copy with distinct ports and confirmed cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brief-test-'));
  try {
    await gitText(root, ['init', '-q']);
    const trees: string[] = [];
    for (const value of ['base', 'head']) {
      await writeFile(join(root, 'value'), value);
      await gitText(root, ['add', 'value']);
      trees.push(await gitText(root, ['write-tree']));
    }
    const [baseTree, headTree] = trees;
    if (!baseTree || !headTree) throw new Error('missing fixture trees');
    const ports = new Set<number>(),
      dirs: string[] = [];
    const input = {
      scenario,
      baseTree,
      headTree,
      sourceDirectory: root,
      copyRoot: join(root, 'copies'),
      now: () => source.recordedAt,
      preflight: async () => true,
      current: async () => true,
      capture: async ({ directory, port }: { directory: string; port: number }) => {
        expect(await readFile(join(directory, 'value'), 'utf8')).toBe(
          dirs.length ? 'head' : 'base',
        );
        dirs.push(directory);
        ports.add(port);
        await writeFile(join(directory, 'value'), 'modified');
        return [PNG.sync.write(new PNG({ width: 64, height: 64 }))];
      },
    };
    const output = await capturePair(input);
    expect(output.block.pairs[0]?.pixelDiffRatio).toBe(0);
    expect(ports.size).toBe(2);
    expect(new Set(dirs).size).toBe(2);
    for (const dir of dirs) await expect(readFile(join(dir, 'value'))).rejects.toThrow();
    expect(await readFile(join(root, 'value'), 'utf8')).toBe('head');
    for (const reason of ['readiness_failed', 'cleanup_unconfirmed'] as const) {
      const failure = await capturePair({
        ...input,
        capture: async () => {
          throw new CaptureFailure(reason);
        },
      });
      expect(failure.block).toMatchObject({
        pairs: [],
        provenance: { kind: 'unavailable', reason },
      });
    }
    expect((await capturePair({ ...input, scenario: undefined })).block.provenance).toMatchObject({
      reason: 'scenario_not_configured',
    });
    expect(
      (await capturePair({ ...input, preflight: async () => false })).block.provenance,
    ).toMatchObject({ reason: 'browser_unavailable' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps the two component sizes and calculates a difference only on matching pixel grids', async () => {
  await using temp = await mkdtempDisposable(join(tmpdir(), 'brief-component-'));
  await gitText(temp.path, ['init', '-q']);
  const tree = await gitText(temp.path, ['write-tree']);
  const capture = (width: number, component: boolean) =>
    capturePair({
      scenario: {
        ...scenario,
        ...(component ? { component: { selector: '#pay', state: 'focus' as const } } : {}),
      },
      baseTree: tree,
      headTree: tree,
      sourceDirectory: temp.path,
      copyRoot: join(temp.path, 'copies'),
      now: () => source.recordedAt,
      preflight: async () => true,
      current: async () => true,
      capture: async ({ side }) => {
        const image = new PNG({ width: side === 'base' ? 30 : width, height: 20 });
        if (side === 'head') image.data[0] = 255;
        return [PNG.sync.write(image)];
      },
    });
  const resized = await capture(20, true);
  expect(resized.block.pairs).toMatchObject([
    {
      componentState: 'focus',
      base: { width: 30, height: 20 },
      head: { width: 20, height: 20 },
      viewport: { width: 64, height: 64 },
    },
  ]);
  expect(resized.block.pairs[0]?.pixelDiffRatio).toBeUndefined();
  expect(JSON.stringify(resized.block)).not.toContain('#pay');
  expect((await capture(30, true)).block.pairs[0]?.pixelDiffRatio).toBeCloseTo(1 / 600, 8);
  expect((await capture(30, false)).block.provenance).toMatchObject({ reason: 'fixture_mismatch' });
});

it('does not certify model chart values or invent diagram locations from a real artifact ID', async () => {
  const { resolveExtraBlock } = await import('../src/proof-brief/extra-block.ts');
  const provenance = {
    ...source,
    kind: 'observed' as const,
    sourceKind: 'artifact_version' as const,
  };
  const block = {
    kind: 'diagram_diff' as const,
    title: 'Routes',
    nodes: [{ nodeId: 'route', label: 'Route', change: 'added' as const }],
    edges: [],
    fileBindings: [{ nodeId: 'route', path: 'src/routes.ts', line: 2 }],
    provenance,
  };
  const host = {
    load: async () => ({ block, source: provenance }),
    diff: async () => ({ base: new Map(), head: new Map([[2, 'line two']]) }),
  };
  expect((await resolveExtraBlock(block, head, host)).provenance.kind).toBe('observed');
  expect(
    await resolveExtraBlock(
      { ...block, fileBindings: [{ nodeId: 'route', path: 'src/routes.ts', line: 3 }] },
      head,
      host,
    ),
  ).toMatchObject({ fileBindings: [], provenance: { kind: 'agent_summary' } });
  expect(
    (await resolveExtraBlock(block, head, { ...host, load: async () => null })).provenance.kind,
  ).toBe('agent_summary');
});

it('links only the checks named by a criterion finding and keeps the review verdict separate', () => {
  const r = report('one', head, 'pass');
  const f = {
    runId: 'run1',
    attemptId: 'review',
    artifactVersionId: 'answer',
    round: 1,
    text: 'Needs review',
    severity: 'required' as const,
    criterionId: 'c2',
    refs: [r.report.verificationId, 'invented'],
    counter: false as const,
  };
  const matrix = criteriaMatrix(
    ['A', 'B'],
    [f, { ...f, counter: true, executionId: 'exec2', text: 'Counterexample' }],
    'revise',
    head,
    [r, report('two', head, 'pass')],
  );
  expect(matrix.rows[0]?.linkedChecks).toEqual([]);
  expect(matrix.rows[1]?.linkedChecks.map((c) => c.commandId)).toEqual(['one']);
  expect(matrix.rows[1]?.counterFindings[0]?.executionId).toBe('exec2');
  expect(matrix.unlinkedChecks.map((c) => c.commandId)).toEqual(['two']);
  expect(matrix.latestVerdict).toBe('revise');
});

it('connects a criterion to its meeting item and dissent cards', () => {
  expect(
    criteriaMatrix(
      ['works'],
      [],
      null,
      head,
      [],
      [{ position: 1, itemId: 'item_1', dissentCardIds: ['d1'] }],
    ).rows[0],
  ).toMatchObject({ meetingItemId: 'item_1', meetingDissentCardIds: ['d1'] });
});

it('keeps historical preparation readable and permits no diagnostics in setup evidence', () => {
  const row = report('unit', head, 'inconclusive');
  const preparation = { method: 'pnpm_frozen', inputDigest: 'd'.repeat(64) };
  expect(VerificationReport.parse({ ...row.report, preparation }).preparation).toEqual(preparation);
  const current = {
    ...row.report,
    state: 'error',
    reason: 'setup_changed_tree',
    preparation: { ...preparation, state: 'failed', durationMs: 55 },
  };
  row.report = VerificationReport.parse(current);
  for (const extra of [
    { durationMs: -1 },
    { durationMs: 0.5 },
    { argv: ['pnpm'] },
    { env: {} },
    { output: 'private' },
    { path: 'private' },
  ])
    expect(
      VerificationReport.safeParse({
        ...current,
        preparation: { ...current.preparation, ...extra },
      }).success,
    ).toBe(false);
  expect(checksCompare(base, head, [], [row]).rows[0]).toMatchObject({
    change: 'comparison_unavailable',
    head: { reason: 'setup_changed_tree' },
  });
});

it('requires ignore-scripts on each automatic install, including nested scripts and hooks', async () => {
  const { captureContent } = await import('../src/repo-config/auto-capture.ts');
  const { ContentReviewRequired } = await import('../src/repo-config/decisions.ts');
  const root = await mkdtempDisposable(join(tmpdir(), 'brief-install-'));
  try {
    const scripts = {
      dev: 'pnpm run web',
      web: 'npm ci && node app.cjs',
      prestart: 'pnpm install',
      start: 'node app.cjs',
      i: 'echo alias',
      up: 'echo alias',
      add: 'echo alias',
      update: 'echo alias',
    };
    await writeFile(join(root.path, 'package.json'), JSON.stringify({ scripts }));
    await writeFile(join(root.path, 'app.cjs'), '');
    const inspect = (command: string) =>
      captureContent(root.path, {
        scenario,
        service: { id: 'serve', command },
        source: 'registered',
      });
    for (const command of [
      'pnpm install && node app.cjs',
      'npm ci; echo --ignore-scripts',
      'npm ci -- --ignore-scripts',
      'npm ci # --ignore-scripts',
      'npm install --ignore-scripts false',
      'npm install --ignore-scripts=false',
      'npm i',
      'pnpm up',
      'yarn add example',
      'bun install',
      'pnpm update',
      'pnpm run dev',
      'npm start',
    ])
      expect(() => inspect(command), command).toThrow(ContentReviewRequired);
    expect(inspect('pnpm install --ignore-scripts && node app.cjs').recipe.preparation).toBeNull();
  } finally {
    await root.remove();
  }
});

it('binds only selected nested scripts and hooks to approval, and checks the sealed entry separately', async () => {
  const { captureContent, captureScope, changedReasons } = await import(
    '../src/repo-config/auto-capture.ts'
  );
  const root = await mkdtempDisposable(join(tmpdir(), 'brief-approval-'));
  try {
    await gitText(root.path, ['init', '-q']);
    const scripts = {
      dev: 'pnpm run web',
      predev: 'echo before',
      postdev: 'echo after',
      web: 'node entry.cjs',
      test: 'echo unrelated',
    };
    const write = () => writeFile(join(root.path, 'package.json'), JSON.stringify({ scripts }));
    await write();
    await writeFile(join(root.path, 'entry.cjs'), 'original');
    await gitText(root.path, ['add', '.']);
    const tree = await gitText(root.path, ['write-tree']);
    const definition = {
      scenario,
      service: { id: 'serve', command: 'node entry.cjs' },
      scriptName: 'dev',
      source: 'package' as const,
    };
    const binding = { projectId: 'app', bindingId: 'binding', originalId: 'folder' };
    const planned = captureContent(root.path, definition, tree);
    expect(planned.recipe.selectedScriptHashes.map(([path, name]) => [path, name])).toEqual(
      ['dev', 'postdev', 'predev', 'web'].map((name) => ['package.json', name]),
    );
    scripts.test = 'echo revised';
    await write();
    await writeFile(join(root.path, 'entry.cjs'), 'updated');
    const current = captureContent(root.path, definition);
    expect(captureScope(binding, current.recipe)).toBe(captureScope(binding, planned.recipe));
    expect(current.digest).not.toBe(planned.digest);
    scripts.web = 'node ./entry.cjs';
    await write();
    const changed = captureContent(root.path, definition);
    expect(changedReasons(planned.recipe, changed.recipe, false)).toEqual(['command_changed']);
    expect(captureContent(root.path, definition, tree)).toEqual(planned);
  } finally {
    await root.remove();
  }
});

it('rolls back cancelled snapshots, pins the baseline, and unlinks the oldest group under retention', async () => {
  const { VisualSnapshots, captureRecipes } = await import(
    '../src/proof-brief/visual-snapshots.ts'
  );
  const { stat, readdir } = await import('node:fs/promises');
  const folder = await mkdtempDisposable(join(tmpdir(), 'brief-snapshots-'));
  const db = openDatabase(':memory:');
  try {
    db.exec(`INSERT INTO projects(id,name,description,revision,created_at,updated_at) VALUES ('project','Example','',1,'now','now');
 INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES ('session','project','Demo','',0,1,'now','now','[]');
 INSERT INTO runs(id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES ('run','request','hash','{}','succeeded',1,'{}','now','session');
 INSERT INTO result_run_targets(run_id,session_id,source,lineage_json,project_id,observation_id) VALUES ('run','session','worktree','[]','project','obs')`);
    const snapshots = new VisualSnapshots(
      db,
      () => folder.path,
      () => source.recordedAt,
    );
    const scope = {
      sessionId: 'session',
      bindingId: 'binding',
      copyGeneration: 1,
      browser: { kind: 'chromium' as const, version: '1' },
      recipes: captureRecipes(scenario, 'scope', snapshots.clock('session')),
    };
    const frame = (width: number) => [
      { bytes: PNG.sync.write(new PNG({ width, height: 1 })), stability: 'stable' as const },
    ];
    const first = new Map([
      [base, frame(1)],
      [head, frame(2)],
    ]);
    await expect(
      snapshots.publish(
        scope,
        'run',
        scenario,
        base,
        base,
        head,
        first,
        () => {
          throw new CaptureFailure('not_run');
        },
        () => {},
      ),
    ).rejects.toThrow('not_run');
    expect(await readdir(folder.path)).toEqual([]);
    expect(db.prepare('SELECT count(*) FROM proof_visual_conditions').pluck().get()).toBe(0);
    await snapshots.publish(
      scope,
      'run',
      scenario,
      base,
      base,
      head,
      first,
      () => {},
      () => {},
    );
    const [pair] = await snapshots.automaticComparisons({
      ...scope,
      baseTree: base,
      headTree: head,
    });
    expect(pair).toMatchObject({ base: { width: 1 }, head: { width: 2 } });
    expect(pair).not.toHaveProperty('pixelDiffRatio');
    expect(db.prepare('SELECT dimension_mismatch FROM proof_visual_diffs').pluck().get()).toBe(1);
    const path = (id: string) => join(folder.path, id + '.png');
    if (process.platform !== 'win32')
      expect((await stat(path(pair!.base.captureId))).mode & 0o777).toBe(0o600);
    const more = new Map(
      Array.from({ length: 95 }, (_, i) => [i.toString(16).padStart(40, '0'), frame(2)] as const),
    );
    await snapshots.publish(
      scope,
      'run',
      scenario,
      base,
      head,
      '0'.repeat(40),
      more,
      () => {},
      () => {},
    );
    expect(db.prepare('SELECT count(*) FROM proof_visual_snapshots').pluck().get()).toBe(96);
    expect(await readdir(folder.path)).toHaveLength(96);
    await expect(stat(path(pair!.head.captureId))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(path(pair!.base.captureId))).resolves.toEqual(first.get(base)![0]!.bytes);
  } finally {
    db.close();
    await folder.remove();
  }
});
