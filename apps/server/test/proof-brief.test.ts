import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  mkdtempDisposable,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type CaptureLaunch,
  ProofOrigin,
  type ScreenProposal,
  VerificationReport,
  type VisualScenarioConfig,
} from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { PNG } from 'pngjs';
import { expect, it, vi } from 'vitest';
import { gitText } from '../src/files/git.ts';
import { checksCompare, criteriaMatrix, resolveProvenance } from '../src/proof-brief/assemble.ts';
import {
  type AutomaticBrowser,
  browserCapture,
  type ScreenObservation,
  type Stability,
  selectProofBrowser,
} from '../src/proof-brief/browser.ts';
import { comparePixels } from '../src/proof-brief/changed-regions.ts';
import { createDesktopProofCaptureChannel } from '../src/proof-brief/desktop-channel.ts';
import { CaptureFailure, capturePair, captureTree } from '../src/proof-brief/pair-capture.ts';
import { proofReports } from '../src/proof-brief/reports.ts';
import type { GuideDecision, GuideView, ScreenGuide } from '../src/proof-brief/screen-guide.ts';
import { observedFrames } from '../src/proof-brief/screen-plan.ts';
import { proofBriefFact, testingFact } from '../src/pull-requests/block-inputs.ts';
import { proofSection, recordedRuns, recordedTesting } from '../src/pull-requests/evidence.ts';
import { systemTimers } from '../src/runtime.ts';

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

it('locates up to three separate changed areas and leaves a spread-out change unmarked', () => {
  const image = (...points: [number, number][]) => {
    const png = new PNG({ width: 400, height: 200 });
    for (const [x, y] of points) png.data[(y * 400 + x) * 4] = 255;
    return png;
  };
  const areas = (...points: [number, number][]) =>
    comparePixels(image(), image(...points))?.regions;
  expect(areas()).toBeUndefined();
  expect(areas([10, 10], [30, 12], [399, 199])).toEqual([
    { x: 8, y: 8, width: 24, height: 8 },
    { x: 392, y: 192, width: 8, height: 8 },
  ]);
  expect(areas([0, 0], [100, 0], [200, 0], [300, 0])).toBeUndefined();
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

function suggested(launch: CaptureLaunch) {
  const { command, cwd } = launch;
  const service = { id: 'serve', command, ...(cwd ? { cwd } : {}) };
  return { scenario, service, source: 'suggested' as const, launch };
}

it('binds suggested installs to their dependency inputs while allowing new app code on approved trees', async () => {
  const { captureContent, captureScope, changedReasons, recipeSummary } = await import(
    '../src/repo-config/auto-capture.ts'
  );
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-suggested-'));
  const write = (path: string, body: string) => writeFile(join(root.path, 'shop', path), body);
  const tree = async () => {
    await gitText(root.path, ['add', '.']);
    return gitText(root.path, ['write-tree']);
  };
  await gitText(root.path, ['init', '-q']);
  await mkdir(join(root.path, 'shop/deps'), { recursive: true });
  await write('app.py', 'print("before")');
  await write('requirements.txt', '-r deps/base.txt');
  await write('deps/base.txt', 'flask==3.0.0');
  await write('extra.in', 'v1');
  const definition = suggested({
    command: 'python3 app.py',
    cwd: 'shop',
    installCommand: 'pip install -r requirements.txt',
    dependencyFiles: ['shop/extra.in'],
  });
  const binding = { projectId: 'app', bindingId: 'binding', originalId: 'folder' };
  const before = await tree();
  const initial = captureContent(root.path, definition, before);
  expect(recipeSummary(initial.recipe)).toEqual({
    source: 'suggested',
    command: 'python3 app.py',
    cwd: 'shop',
    installCommand: 'pip install -r requirements.txt',
    preparation: null,
    installCwd: 'shop',
    installMayUseNetwork: true,
    installMayRunCode: true,
    dependencyFiles: ['shop/deps/base.txt', 'shop/extra.in', 'shop/requirements.txt'],
  });
  expect(captureContent(root.path, definition)).toEqual(initial);
  const scope = captureScope(binding, initial.recipe);
  await write('app.py', 'print("after")');
  const updated = captureContent(root.path, definition, await tree());
  expect(updated.digest).not.toBe(initial.digest);
  expect(captureScope(binding, updated.recipe)).toBe(scope);
  await write('deps/base.txt', 'flask==3.0.1');
  const changed = captureContent(root.path, definition, await tree());
  expect(captureScope(binding, changed.recipe)).not.toBe(scope);
  expect(changedReasons(initial.recipe, changed.recipe, false)).toEqual(['dependencies_changed']);
  expect(captureContent(root.path, definition, before)).toEqual(initial);
  await write('extra.in', 'v2');
  const dirty = captureContent(root.path, definition);
  expect(dirty.digest).not.toBe(changed.digest);
  expect(captureScope(binding, dirty.recipe)).not.toBe(captureScope(binding, changed.recipe));
});

it('accepts direct suggested starts across languages and keeps them distinct from registered commands', async () => {
  const { captureContent, captureScope, changedReasons, suggestedStart } = await import(
    '../src/repo-config/auto-capture.ts'
  );
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-start-'));
  const binding = { projectId: 'app', bindingId: 'binding', originalId: 'folder' };
  for (const name of ['app.py', 'app.js', 'server.pl', 'App.java', 'index.web'])
    await writeFile(join(root.path, name), 'before');
  const bind = `other-tool serve index.web --bind \${HOST}:\${PORT}`;
  for (const command of [
    'python3 app.py',
    'perl server.pl',
    'java --add-modules jdk.httpserver App.java',
    'node app.js --port=$PORT',
    bind,
  ]) {
    const definition = suggested({ command });
    const { recipe } = captureContent(root.path, definition);
    expect(recipe).toMatchObject({ source: 'suggested', command, cwd: '.', installCommand: null });
  }
  expect(suggestedStart(bind, 3456)).toEqual({
    executable: 'other-tool',
    args: ['serve', 'index.web', '--bind', '127.0.0.1:3456'],
  });
  const { service, launch } = suggested({ command: 'node app.js' });
  const direct = captureContent(root.path, suggested(launch)).recipe;
  const registered = captureContent(root.path, { scenario, service, source: 'registered' }).recipe;
  expect(captureScope(binding, direct)).not.toBe(captureScope(binding, registered));
  expect(changedReasons(registered, direct, false)).toEqual(['command_changed']);
});

it('rejects mismatched, chained, out-of-tree and system install suggestions before offering them', async () => {
  const { captureContent } = await import('../src/repo-config/auto-capture.ts');
  const { ContentReviewRequired } = await import('../src/repo-config/decisions.ts');
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-refuse-'));
  const command = 'node app.js';
  await writeFile(join(root.path, 'app.js'), '');
  await writeFile(join(root.path, 'dependencies.txt'), '');
  const direct = suggested({ command });
  for (const definition of [
    { ...direct, launch: { command: 'python3 app.py' } },
    { ...direct, launch: { command, cwd: 'other' } },
    { ...direct, service: { ...direct.service, shellId: 'bash' as const } },
    { ...direct, scenario: { ...scenario, preparation: 'npm_ci' as const } },
    ...[
      'node app.js && node other.js',
      'npm i',
      'bash -c true',
      'other-tool --port=$TOKEN',
      'tool ../app',
      'tool --path=/tmp',
      'node app.js;exit',
      'node app.js | other',
    ].map((start) => suggested({ command: start })),
    ...[
      'npm i other',
      'pnpm install --ignore-scripts=false',
      'pip install --user flask',
      'apt install app',
      'sudo make install',
      'other-tool --global',
      'node app.js && echo done',
      'other-tool --target=../outside',
    ].map((installCommand) =>
      suggested({ command, installCommand, dependencyFiles: ['dependencies.txt'] }),
    ),
    suggested({ command, installCommand: 'other-tool sync' }),
    suggested({ command, installCommand: 'other-tool sync', dependencyFiles: ['missing'] }),
    suggested({ command, installCommand: 'other-tool sync', dependencyFiles: ['../other'] }),
  ])
    expect(() => captureContent(root.path, definition), JSON.stringify(definition.launch)).toThrow(
      ContentReviewRequired,
    );
});

it('accepts runtime options with quoted port arguments and a local Python requirements file', async () => {
  const { captureContent, suggestedStart } = await import('../src/repo-config/auto-capture.ts');
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-options-'));
  await writeFile(join(root.path, 'app.py'), '');
  await writeFile(join(root.path, 'requirements.txt'), 'flask==3.0.0');
  const command = 'python3 -u app.py -p "$PORT"';
  expect(suggestedStart(command, 3210)).toEqual({
    executable: 'python3',
    args: ['-u', 'app.py', '-p', '3210'],
  });
  const installCommand = 'python3 -m pip install -r ./requirements.txt';
  expect(captureContent(root.path, suggested({ command, installCommand })).recipe).toMatchObject({
    installCommand,
    dependencyFiles: ['requirements.txt'],
  });
});

it('binds nested installer arguments in addition to the declared dependency files', async () => {
  const { captureContent, changedReasons } = await import('../src/repo-config/auto-capture.ts');
  const { ContentReviewRequired } = await import('../src/repo-config/decisions.ts');
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-inputs-'));
  await gitText(root.path, ['init', '-q']);
  await mkdir(join(root.path, 'tools'));
  const path = join(root.path, 'tools/manifest.data');
  await writeFile(path, 'before');
  await writeFile(join(root.path, 'lockfile'), 'v1');
  await gitText(root.path, ['add', '.']);
  const tree = await gitText(root.path, ['write-tree']);
  const definition = suggested({
    command: 'my-preview --port=$PORT',
    installCommand: 'my-tool sync --file=tools/manifest.data',
    dependencyFiles: ['lockfile'],
  });
  const planned = captureContent(root.path, definition, tree);
  expect(planned.recipe.dependencyFiles).toEqual(['lockfile', 'tools/manifest.data']);
  await writeFile(path, 'after');
  const updated = captureContent(root.path, definition);
  expect(changedReasons(planned.recipe, updated.recipe, false)).toEqual(['dependencies_changed']);
  if (process.platform !== 'win32') {
    await rm(path);
    await symlink('../lockfile', path);
    expect(() => captureContent(root.path, definition)).toThrow(ContentReviewRequired);
    await gitText(root.path, ['add', '.']);
    const linkTree = await gitText(root.path, ['write-tree']);
    expect(() => captureContent(root.path, definition, linkTree)).toThrow(ContentReviewRequired);
  }
});

it('keeps suggested npm and pnpm installs on the existing private, script-free recipes', async () => {
  const { captureContent, suggestedPreparation, captureScope, changedReasons } = await import(
    '../src/repo-config/auto-capture.ts'
  );
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-planned-'));
  await gitText(root.path, ['init', '-q']);
  await writeFile(join(root.path, 'app.js'), '');
  await writeFile(join(root.path, 'package.json'), '{}');
  const lock = join(root.path, 'package-lock.json');
  await writeFile(lock, '{"lockfileVersion":3}');
  await gitText(root.path, ['add', '.']);
  const definition = suggested({ command: 'node app.js', installCommand: 'npm install' });
  expect(() => captureContent(root.path, definition)).toThrow();
  expect(suggestedPreparation(definition.launch)).toBe('npm_ci');
  const npm = { ...definition, scenario: { ...scenario, preparation: 'npm_ci' as const } };
  const initial = captureContent(root.path, npm);
  expect(initial.recipe).toMatchObject({
    source: 'suggested',
    installCommand: 'npm ci --ignore-scripts',
    installCwd: '.',
    installMayRunCode: false,
    installMayUseNetwork: true,
    preparation: 'npm_ci',
  });
  const binding = { projectId: 'app', bindingId: 'binding', originalId: 'folder' };
  await writeFile(lock, '{"lockfileVersion":3,"requires":true}');
  const updated = captureContent(root.path, npm);
  expect(updated.digest).not.toBe(initial.digest);
  expect(captureScope(binding, updated.recipe)).toBe(captureScope(binding, initial.recipe));
  const declared = captureContent(root.path, {
    ...npm,
    launch: { ...npm.launch, dependencyFiles: ['package-lock.json'] },
  });
  expect(captureScope(binding, declared.recipe)).not.toBe(captureScope(binding, updated.recipe));
  expect(changedReasons(updated.recipe, declared.recipe, false)).toEqual(['dependencies_changed']);
  await writeFile(join(root.path, 'package.json'), '{"packageManager":"pnpm@12.0.0"}');
  await writeFile(
    join(root.path, 'pnpm-lock.yaml'),
    "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
  );
  await gitText(root.path, ['add', '.']);
  const pnpm = suggested({ command: 'node app.js', installCommand: 'pnpm install' });
  expect(suggestedPreparation(pnpm.launch)).toBe('pnpm_frozen');
  expect(
    captureContent(root.path, {
      ...pnpm,
      scenario: { ...scenario, preparation: 'pnpm_frozen' },
    }).recipe.installCommand,
  ).toBe('pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --no-runtime');
});

it.each([
  ['yarn', 'yarn.lock', '.yarnrc.yml', '--frozen-lockfile --ignore-scripts'],
  ['bun', 'bun.lock', 'bunfig.toml', '--frozen-lockfile --ignore-scripts'],
  ['composer', 'composer.lock', 'composer.json', '--no-plugins --no-scripts --no-interaction'],
])(
  'disables %s install scripts and requires another approval for changed installer settings',
  async (tool, lock, settings, flags) => {
    const { captureContent, changedReasons } = await import('../src/repo-config/auto-capture.ts');
    await using root = await mkdtempDisposable(join(tmpdir(), 'brief-other-install-'));
    const write = (name: string, body: string) => writeFile(join(root.path, name), body);
    await write(lock, 'locked');
    await write(settings, 'first');
    const definition = suggested({ command: 'my-preview', installCommand: `${tool} install` });
    const approved = captureContent(root.path, definition).recipe;
    expect(approved).toMatchObject({
      installCommand: `${tool} install ${flags}`,
      installCwd: '.',
      dependencyFiles: [lock, settings].sort(),
      installMayRunCode: true,
      installMayUseNetwork: true,
    });
    await write(settings, 'second');
    const changed = captureContent(root.path, definition).recipe;
    expect(changedReasons(approved, changed, false)).toEqual(['dependencies_changed']);
  },
);

it.each(['install', 'revoke', 'stale', 'changed', 'cancel'] as const)(
  'runs an approved custom installer only in the disposable copy and private environment (%s)',
  async (mode) => {
    const { captureContent } = await import('../src/repo-config/auto-capture.ts');
    const { ContentReviewRequired } = await import('../src/repo-config/decisions.ts');
    const { prepareSuggestedCapture } = await import('../src/proof-brief/capture-preparation.ts');
    await using root = await mkdtempDisposable(join(tmpdir(), 'brief-custom-'));
    const repo = join(root.path, 'project');
    const shop = join(repo, 'shop');
    let disposableHome = '';
    await mkdir(shop, { recursive: true });
    await gitText(repo, ['init', '-q']);
    await writeFile(join(shop, 'app.js'), '');
    await writeFile(join(shop, 'deps.lock'), 'original');
    await writeFile(
      join(shop, 'install.cjs'),
      `const fs = require('node:fs');
      const {HOME, USERPROFILE, CORRAL_CAPTURE_TEST_SECRET} = process.env;
      fs.writeFileSync(HOME + '/receipt', JSON.stringify({
        home: HOME, profile: USERPROFILE, secret: CORRAL_CAPTURE_TEST_SECRET,
        npm: process.env.NPM_CONFIG_IGNORE_SCRIPTS, pnpm: process.env.PNPM_CONFIG_IGNORE_SCRIPTS,
        cwd: process.cwd(), dependency: fs.readFileSync('deps.lock', 'utf8'), pid: process.pid
      }));
      if (process.argv[2] === 'changed') fs.writeFileSync('deps.lock', 'changed');
      if (process.argv[2] === 'cancel') setInterval(() => {}, 100);`,
    );
    await gitText(repo, ['add', '.']);
    let tree = await gitText(repo, ['write-tree']);
    const definition = suggested({
      command: 'node app.js',
      cwd: 'shop',
      installCommand: `node install.cjs ${mode}`,
      dependencyFiles: ['shop/deps.lock'],
    });
    const { recipe } = captureContent(repo, definition, tree);
    expect(recipe.installCommand).toBe(definition.launch.installCommand);
    if (mode === 'stale') {
      await writeFile(join(shop, 'deps.lock'), 'unapproved');
      await gitText(repo, ['add', '.']);
      tree = await gitText(repo, ['write-tree']);
      await writeFile(join(shop, 'deps.lock'), 'original');
    }
    const controller = new AbortController();
    vi.stubEnv('CORRAL_CAPTURE_TEST_SECRET', 'private');
    try {
      await captureTree(
        {
          sourceDirectory: repo,
          copyRoot: join(root.path, 'copies'),
          current: async () => true,
          signal: controller.signal,
          now: () => source.recordedAt,
          capture: async (input) => {
            disposableHome = input.home;
            const receipt = join(input.home, 'receipt');
            const read = async () => JSON.parse(await readFile(receipt, 'utf8'));
            let authorized = false;
            const result = prepareSuggestedCapture(
              input,
              recipe,
              { sessionId: 'session', operationId: 'operation' },
              () => {
                if (mode === 'revoke' && authorized) throw new ContentReviewRequired();
                authorized = true;
              },
              controller.signal,
            );
            if (mode === 'revoke') {
              await expect(result).rejects.toThrow(ContentReviewRequired);
              await expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
            } else if (mode === 'stale') {
              await expect(result).rejects.toMatchObject({ reason: 'source_drift' });
              await expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
            } else if (mode === 'cancel') {
              try {
                await vi.waitFor(read, { timeout: 3000 });
              } finally {
                controller.abort();
              }
              await expect(result).rejects.toMatchObject({ reason: 'not_run' });
              const { pid } = await read();
              expect(() => process.kill(pid, 0)).toThrow();
            } else if (mode === 'changed') {
              await expect(result).rejects.toMatchObject({ reason: 'source_drift' });
            } else {
              await result;
              expect(await read()).toEqual({
                home: input.home,
                profile: input.home,
                npm: 'true',
                pnpm: 'true',
                cwd: join(input.directory, 'shop'),
                dependency: 'original',
                pid: expect.any(Number),
              });
            }
            return [];
          },
        },
        scenario,
        tree,
      );
      expect(await readFile(join(shop, 'deps.lock'), 'utf8')).toBe('original');
      await expect(readFile(disposableHome)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      controller.abort();
      vi.unstubAllEnvs();
    }
  },
);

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
      groups: [{ ordinal: 0 }],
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

const clock = { fixedTime: '2026-05-01T12:34:56.000Z', timezone: 'Asia/Tokyo', locale: 'ko-KR' };

it('keeps saved proof origins exact while allowing the secure-context fixture', () => {
  for (const origin of ['http://proof.test', 'http://proof.localhost'])
    expect(ProofOrigin.parse(origin)).toBe(origin);
  for (const origin of ['http://proof.localhost:5432', 'http://proof.localhost.example'])
    expect(ProofOrigin.safeParse(origin).success).toBe(false);
});

it('sends the anonymous origin and wait policy to the desktop capture channel', async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-origin-'));
  await gitText(root.path, ['init', '-q']);
  const tree = await gitText(root.path, ['write-tree']);
  const identity = { kind: 'electron-chromium' as const, version: 'test' };
  for (const wait of [{ longWait: true }, { shortWait: true }]) {
    const messages: object[] = [];
    const desktop = createDesktopProofCaptureChannel((message) => {
      messages.push(message);
      desktop.receive({
        type: 'proof-capture-reply',
        requestId: (message as { requestId: string }).requestId,
        ok: true,
        result: {
          browserKind: identity.kind,
          browserVersion: identity.version,
          cleanupConfirmed: true,
          images: [{ stability: 'stable', pngBase64: 'AA==' }],
        },
      });
    });
    await browserCapture(
      { id: 'serve', command: 'static-tree' },
      { desktop, identity },
      systemTimers,
      () => {},
      undefined,
      undefined,
      undefined,
      { clock, stability: [], launched() {}, ...wait },
    )({
      staticTree: true,
      directory: root.path,
      home: root.path,
      tree,
      port: 0,
      blockedExternalRequests: [],
      side: 'head',
      scenario,
    });
    expect(messages).toMatchObject([
      {
        type: 'proof-capture-run',
        capture: {
          ...wait,
          stabilize: true,
          allowedOrigin: 'http://proof.localhost',
          url: 'http://proof.localhost/',
        },
      },
    ]);
  }
});

it('refuses signed-in proposals and never accepts a desktop screenshot without action results', async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-screen-channel-'));
  await gitText(root.path, ['init', '-q']);
  const tree = await gitText(root.path, ['write-tree']);
  const screens: ScreenProposal[] = [
    {
      route: '/details',
      actions: [{ kind: 'click', role: 'button', name: 'Open' }],
      ready: { role: 'dialog', name: 'Details' },
      focus: 'Dialog',
      reason: 'Changed',
      files: [],
    },
  ];
  const messages: object[] = [];
  const identity = { kind: 'electron-chromium' as const, version: 'test' };
  let observation: ScreenObservation | undefined;
  const desktop = createDesktopProofCaptureChannel((message) => {
    messages.push(message);
    desktop.receive({
      type: 'proof-capture-reply',
      requestId: (message as { requestId: string }).requestId,
      ok: true,
      result: {
        browserKind: identity.kind,
        browserVersion: identity.version,
        cleanupConfirmed: true,
        images: [{ stability: 'stable', pngBase64: 'AA==', observation }],
      },
    });
  });
  const observations: ScreenObservation[] = [];
  const automatic = { clock, stability: [], screens, observations, previous: false, launched() {} };
  const run = browserCapture(
    { id: 'serve', command: 'static-tree' },
    { desktop, identity },
    systemTimers,
    () => {},
    undefined,
    undefined,
    undefined,
    automatic,
  );
  const input = {
    staticTree: true,
    directory: root.path,
    home: root.path,
    tree,
    port: 0,
    blockedExternalRequests: [],
    side: 'head' as const,
    scenario,
  };
  const authState = {
    origin: 'http://proof.localhost',
    storageState: { cookies: [], origins: [] },
    signedInText: 'Sign out',
  };
  await expect(run({ ...input, authState })).rejects.toMatchObject({ reason: 'auth_unavailable' });
  expect(messages).toEqual([]);
  await expect(run(input)).rejects.toMatchObject({ reason: 'fixture_mismatch' });
  expect(messages).toMatchObject([{ capture: { screens } }]);
  observation = { readyOnlyAfter: true };
  await expect(run(input)).rejects.toMatchObject({ reason: 'fixture_mismatch' });
  automatic.previous = true;
  await run({ ...input, side: 'base' });
  expect(messages.at(-1)).toMatchObject({ capture: { screens, previous: true } });
  expect(observations).toEqual([{ readyOnlyAfter: true }]);
});

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE).each([
  { route: '/late-data', longWait: false },
  { route: '/long-poll', longWait: false },
  { route: '/timer-after-load', longWait: true },
  { route: '/abort', longWait: false },
])(
  'settles or cancels $route in Chrome with an open event stream',
  async ({ route, longWait }) => {
    assert(process.env.CORRAL_BROWSER_EXECUTABLE);
    await using root = await mkdtempDisposable(join(tmpdir(), 'brief-settle-'));
    await gitText(root.path, ['init', '-q']);
    await writeFile(
      join(root.path, 'app.mjs'),
      `import {createServer} from 'node:http';
      createServer((req, res) => {
        if (req.url === '/events') {
          res.writeHead(200, {'content-type': 'text/event-stream'});
          return res.write('data: ready\\n\\n');
        }
        if (req.url === '/data') return setTimeout(() => res.end('ok'), 800);
        if (req.url === '/poll') return;
        if (req.url === '/slow.png') return setTimeout(() => res.writeHead(404).end(), 1600);
        res.writeHead(200, {'content-type':'text/html'}).end(\`
          <body style="background:black">Ready<script>
          const stream = new EventSource('/events');
          const fixed = Date.now();
          const reveal = () => {
            if (location.origin === 'http://proof.localhost' && crypto.randomUUID() &&
                stream.readyState === 1 && Date.now() === fixed)
              document.body.style.background = 'red';
          };
          if (location.pathname === '/long-poll') {
            fetch('/poll');
            stream.onmessage = reveal;
          } else if (location.pathname === '/timer-after-load') {
            const image = new Image();
            image.src = '/slow.png';
            addEventListener('load', () => setTimeout(reveal, 3000));
          } else {
            setTimeout(async () => {
              await fetch('/data');
              document.body.style.background = 'blue';
              setTimeout(reveal, 800);
            }, 700);
          }
          </script>\`);
      }).listen(Number(process.env.PORT), process.env.HOST);`,
    );
    await gitText(root.path, ['add', 'app.mjs']);
    const tree = await gitText(root.path, ['write-tree']);
    const stability: Stability[] = [];
    const controller = new AbortController();
    const capture = captureTree(
      {
        signal: controller.signal,
        sourceDirectory: root.path,
        copyRoot: join(root.path, 'copies'),
        now: () => source.recordedAt,
        current: async () => true,
        capture: browserCapture(
          { id: 'serve', command: 'node app.mjs' },
          process.env.CORRAL_BROWSER_EXECUTABLE,
          systemTimers,
          () => {},
          controller.signal,
          undefined,
          undefined,
          {
            clock,
            stability,
            longWait,
            launched() {
              if (route === '/abort') setTimeout(() => controller.abort(), 500).unref();
            },
          },
        ),
      },
      { ...scenario, route, readiness: { kind: 'selector', value: 'body', timeoutMs: 5000 } },
      tree,
    );
    if (route === '/abort') {
      await expect(capture).rejects.toMatchObject({ reason: 'not_run' });
      expect(stability).toEqual([]);
      return;
    }
    const [frame] = await capture;
    assert(frame);
    expect(PNG.sync.read(frame).data.subarray(0, 3)).toEqual(Buffer.from([255, 0, 0]));
    expect(stability).toEqual(['stable']);
  },
  20_000,
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'isolates proposed screens, blocks writes and keeps a stable stopping point after late data in Chrome',
  async () => {
    assert(process.env.CORRAL_BROWSER_EXECUTABLE);
    await using root = await mkdtempDisposable(join(tmpdir(), 'brief-screens-'));
    await gitText(root.path, ['init', '-q']);
    const log = join(root.path, 'methods');
    await writeFile(
      join(root.path, 'app.mjs'),
      `import {createServer} from 'node:http';
      import {appendFileSync} from 'node:fs';
      createServer((req, res) => {
        if (req.method !== 'GET') appendFileSync(${JSON.stringify(log)}, req.method + '\\n');
        if (req.url === '/data') return setTimeout(() => res.end('Ready'), 1300);
        if (req.url === '/leave') return res.writeHead(307, {location:'https://outside.invalid/'}).end();
        res.writeHead(200, {'content-type':'text/html'}).end(\`
          <body style="background:black">
          <iframe hidden src="https://outside.invalid/widget"></iframe>
          <button hidden>Open</button><button onclick="show()">Open</button>
          <a href="/leave">Leave</a>
          <dialog aria-label="Details"><h1></h1></dialog>
          <script>
            const fresh = !localStorage.used && !document.cookie;
            localStorage.used = 'yes';
            document.cookie = 'used=yes';
            async function show() {
              fetch('/write', {method:'POST'}).catch(() => {});
              fetch('/change', {method:'PATCH'}).catch(() => {});
              navigator.sendBeacon('/beacon', 'data');
              fetch('https://outside.invalid/asset').catch(() => {});
              await fetch('/read', {method:'HEAD'});
              const text = await (await fetch('/data')).text();
              if (fresh && location.pathname === '/open') {
                document.querySelector('h1').innerText = text;
                document.querySelector('dialog').showModal();
                document.body.style.background = 'red';
              }
            }
          </script>\`);
      }).listen(Number(process.env.PORT), process.env.HOST);`,
    );
    await gitText(root.path, ['add', 'app.mjs']);
    const tree = await gitText(root.path, ['write-tree']);
    const stability: Stability[] = [];
    const observations: ScreenObservation[] = [];
    const blocked: number[] = [];
    const base = { route: '/open', focus: 'Dialog', reason: 'Changed', files: ['app.mjs'] };
    const open = { kind: 'click', role: 'button', name: 'Open' } as const;
    const screens: ScreenProposal[] = [
      { ...base, actions: [open], ready: { role: 'dialog', name: 'Details' } },
      { ...base, actions: [open, { ...open, name: 'Unavailable' }] },
      { ...base, route: '/navigate', actions: [{ kind: 'click', role: 'link', name: 'Leave' }] },
    ];
    const launched = vi.fn();
    const frames = await captureTree(
      {
        sourceDirectory: root.path,
        copyRoot: join(root.path, 'copies'),
        now: () => source.recordedAt,
        current: async () => true,
        capture: browserCapture(
          { id: 'serve', command: 'node app.mjs' },
          process.env.CORRAL_BROWSER_EXECUTABLE,
          systemTimers,
          () => {},
          undefined,
          undefined,
          undefined,
          { clock, stability, observations, screens, previous: true, launched },
        ),
      },
      {
        ...scenario,
        viewports: [{ label: 'test', width: 360, height: 240 }],
        readiness: { kind: 'selector', value: 'body', timeoutMs: 3000 },
      },
      tree,
      blocked,
    );
    expect(launched).toHaveBeenCalledTimes(1);
    expect(await readFile(log, 'utf8').catch(() => '')).toEqual('HEAD\nHEAD\n');
    expect(observations).toEqual([
      { blockedWriteRequests: 3 },
      { blockedWriteRequests: 3, failure: 'missing' },
      expect.objectContaining({ failure: 'navigation' }),
    ]);
    expect(blocked).toEqual([2, 2, 1]);
    expect(frames).toHaveLength(3);
    expect(stability).toHaveLength(3);
    for (const [index, image] of frames.slice(0, 2).entries()) {
      expect(stability[index]).toBe('stable');
      const [red, green, blue] = PNG.sync.read(image).data;
      expect(red).toBeGreaterThan(150);
      expect([green, blue]).toEqual([0, 0]);
    }
  },
  30_000,
);

async function captureStaticScreens(
  html: string,
  states: Pick<ScreenProposal, 'actions' | 'ready'>[],
  previous: boolean,
  readiness: VisualScenarioConfig['readiness'] = {
    kind: 'selector',
    value: 'body',
    timeoutMs: 1000,
  },
  {
    guide,
    guidedReplay,
    signal,
  }: Pick<AutomaticBrowser, 'guide' | 'guidedReplay'> & {
    signal?: AbortSignal;
  } = {},
) {
  assert(process.env.CORRAL_BROWSER_EXECUTABLE);
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-static-screen-'));
  await gitText(root.path, ['init', '-q']);
  await writeFile(join(root.path, 'index.html'), html);
  await gitText(root.path, ['add', 'index.html']);
  const tree = await gitText(root.path, ['write-tree']);
  const observations: ScreenObservation[] = [];
  const stability: Stability[] = [];
  const screen = {
    route: '/index.html',
    focus: 'Demo',
    reason: 'Changed',
    files: ['index.html'],
  };
  const screens = states.map((state) => ({ ...screen, ...state }));
  const blocked: number[] = [];
  const frames = await browserCapture(
    { id: 'serve', command: 'static-tree' },
    process.env.CORRAL_BROWSER_EXECUTABLE,
    systemTimers,
    () => {},
    signal,
    undefined,
    undefined,
    {
      clock,
      launched() {},
      stability,
      observations,
      screens,
      previous,
      shortWait: true,
      ...(guide && { guide, variantIndices: [0] }),
      guidedReplay,
    },
  )({
    staticTree: true,
    directory: root.path,
    home: root.path,
    tree,
    port: 0,
    blockedExternalRequests: blocked,
    side: previous ? 'base' : 'head',
    scenario: {
      ...scenario,
      readiness,
      ...((guide || guidedReplay) && {
        viewports: [{ label: 'test', width: 480, height: 320 }],
      }),
    },
  });
  return { observations, frames, stability, blocked };
}

const chooseScreen = { kind: 'capture', focus: 'Discount', reason: 'New total' } as const;
function elementId(view: GuideView, name: string) {
  const element = view.elements.find((element) => element.name === name);
  assert(element, `Expected a visible ${name}`);
  return element.id;
}

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'guides one live Chrome page by visible IDs and replays the resolved disclosure from scratch',
  async () => {
    const html = `<!doctype html>
      <h1>Store</h1>
      <details><summary>Orders</summary>
        <button onclick="document.querySelector('dialog').showModal()">Apply</button>
      </details>
      <button hidden>Hidden</button><button style="opacity:0">Invisible</button>
      <label>Password<input type=password value="never-in-view"></label>
      <dialog aria-label="Details"><h2>Discount applied</h2></dialog>
      <p>${'x'.repeat(5000)}</p>`;
    const views: GuideView[] = [];
    const guide: ScreenGuide = async (view) => {
      views.push(view);
      if (views.length === 1) return { kind: 'click', id: elementId(view, 'Orders') };
      if (views.length === 2) return { kind: 'click', id: elementId(view, 'Apply') };
      if (views.length === 3) return { kind: 'wait' };
      return { ...chooseScreen, id: elementId(view, 'Details') };
    };
    const live = await captureStaticScreens(html, [{}], false, undefined, { guide });
    expect(views).toHaveLength(4);
    const [initial, opened, modal, waited] = views;
    assert(initial && opened && modal && waited);
    expect(initial.text).toContain('Store');
    expect(initial.text.length).toBeLessThanOrEqual(4096);
    expect(initial.elements).toContainEqual({
      id: expect.any(Number),
      role: 'DisclosureTriangle',
      name: 'Orders',
    });
    expect(initial.elements.map(({ name }) => name)).not.toContain('Apply');
    expect(JSON.stringify([initial.elements, initial.text])).not.toMatch(
      /Hidden|Invisible|never-in-view/,
    );
    expect(opened.text).toContain('Apply');
    expect(modal.elements).toContainEqual({
      id: expect.any(Number),
      role: 'heading',
      name: 'Discount applied',
    });
    const actions = [
      { kind: 'click', role: 'DisclosureTriangle', name: 'Orders' },
      { kind: 'click', role: 'button', name: 'Apply' },
    ];
    expect(views.map((view) => view.actions)).toEqual([[], actions.slice(0, 1), actions, actions]);
    expect(new Set(views.map((view) => view.pngBase64)).size).toBe(3);
    assert(live.frames[0]);
    expect(live.frames[0].toString('base64') === waited.pngBase64).toBe(true);
    const guided = live.observations[0]?.guided;
    expect(guided).toEqual({
      route: '/index.html',
      files: ['index.html'],
      focus: chooseScreen.focus,
      reason: chooseScreen.reason,
      actions,
      ready: { role: 'dialog', name: 'Details' },
    });
    assert(guided);
    const replay = await captureStaticScreens(html, [guided], false, undefined, {
      guidedReplay: true,
    });
    expect(replay.observations).toEqual([{}]);
    expect(replay.frames[0]?.equals(live.frames[0])).toBe(true);
    const previous = await captureStaticScreens(
      html.replace('>Apply<', '>Other<'),
      [guided],
      true,
      undefined,
      { guidedReplay: true },
    );
    expect(previous.observations).toEqual([{ failure: 'missing' }]);
    expect(previous.stability).toEqual(['stable']);
    expect(previous.frames[0]?.length).toBeGreaterThan(0);
  },
  35_000,
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE).each([
  ['duplicate', 'Repeat', 'ambiguous'],
  ['password', 'Password', 'unsafe'],
  ['credential field', 'API key', 'unsafe'],
  ['file', 'Upload', 'unsafe'],
  ['file label', 'Attach', 'unsafe'],
  ['duplicate revealed by hover', 'Open', 'ambiguous'],
  ['external navigation', 'Leave', 'navigation'],
  ['blocked write', 'Save', 'unsafe'],
  ['invalid ID', '', 'action'],
  ['explicit stop', '', 'action'],
  ['forged role and selector', 'Safe', 'unsafe'],
  ['ambiguous ready anchor', 'Repeat', 'ambiguous'],
  ['invalid ready ID', '', 'action'],
] as const)('rejects a guided %s in Chrome', async (kind, name, failure) => {
  const html = `<button>Repeat</button><button>Repeat</button>
    <label>Password<input type=password></label><label>Upload<input type=file></label>
    <label>API key<input></label><input hidden id="upload" type=file><label for="upload" role="button">Attach</label>
    <button onmouseenter="this.nextElementSibling.hidden=false">Open</button><button hidden>Open</button>
    <a href="https://outside.invalid/">Leave</a><button>Safe</button>
    <button onclick="fetch('/save',{method:'POST'}).catch(()=>{});this.innerText='Saved'">Save</button>`;
  const views: GuideView[] = [];
  const guide: ScreenGuide = async (view) => {
    views.push(view);
    if (views.length > 1) return chooseScreen;
    const id = name ? elementId(view, name) : 9999;
    if (kind === 'explicit stop') return { kind: 'stop' };
    if (kind === 'credential field') return { kind: 'fill', id, value: 'sample' };
    if (kind === 'forged role and selector')
      return { kind: 'click', id, role: 'button', selector: 'button' } as GuideDecision;
    if (kind.includes('ready')) return { ...chooseScreen, id };
    return { kind: 'click', id };
  };
  const result = await captureStaticScreens(html, [{}], false, undefined, { guide });
  expect(views).toHaveLength(1);
  expect(result.observations[0]?.failure).toBe(failure);
  expect(result.observations[0]?.guided).toBeUndefined();
  expect(result.frames[0]?.length).toBe(0);
  if (kind === 'blocked write') expect(result.observations[0]?.blockedWriteRequests).toBe(1);
});

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'replays typed, selected, hovered and keyboard choices using only host-observed names',
  async () => {
    const html = `<label>Query<input id="query"></label>
      <label>City<select id="city"><option>Any</option><option value="ny">New York</option></select></label>
      <label>Show password<input type="checkbox"></label>
      <button id="menu">Menu</button><button id="go" hidden>Open</button>
      <dialog aria-label="Details">Changed</dialog>
      <script>
        menu.onmouseenter = () => {
          if (query.value === 'book' && city.value === 'ny') go.hidden = false;
        };
        go.onkeydown = (event) => {
          if (event.key === 'Enter') document.querySelector('dialog').showModal();
        };
      </script>`;
    const guide: ScreenGuide = async (view) => {
      switch (view.actions.length) {
        case 0:
          return { kind: 'fill', id: elementId(view, 'Query'), value: 'book' };
        case 1:
          return { kind: 'select', id: elementId(view, 'City'), value: 'New York' };
        case 2:
          return { kind: 'hover', id: elementId(view, 'Menu') };
        case 3:
          return { kind: 'press', id: elementId(view, 'Open'), key: 'Enter' };
        default:
          return { ...chooseScreen, id: elementId(view, 'Details') };
      }
    };
    const live = await captureStaticScreens(html, [{}], false, undefined, { guide });
    const guided = live.observations[0]?.guided;
    assert(guided && live.frames[0]);
    expect(guided.actions).toEqual([
      { kind: 'fill', role: 'textbox', name: 'Query', value: 'book' },
      { kind: 'select', role: 'combobox', name: 'City', value: 'New York' },
      { kind: 'hover', role: 'button', name: 'Menu' },
      { kind: 'press', role: 'button', name: 'Open', key: 'Enter' },
    ]);
    const replay = await captureStaticScreens(html, [guided], false, undefined, {
      guidedReplay: true,
    });
    expect(replay.observations).toEqual([{}]);
    expect(replay.frames[0]?.equals(live.frames[0])).toBe(true);
  },
  25_000,
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'rejects the previous view’s ID when a different button takes its place',
  async () => {
    let oldId = 0;
    const guide: ScreenGuide = async (view) => {
      if (!oldId) oldId = elementId(view, 'First');
      return view.actions.length > 1 ? chooseScreen : { kind: 'click', id: oldId };
    };
    const page = await captureStaticScreens(
      '<button onclick="this.innerText=\'Second\'">First</button>',
      [{}],
      false,
      undefined,
      { guide },
    );
    expect(page.observations).toEqual([{ failure: 'action' }]);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'refuses blocked writes while a guide decides and keeps only the last safe replay image',
  async () => {
    const html = `<button onclick="save()">Save</button>
      <script>
        function save() {
          setTimeout(() => {
            navigator.sendBeacon('/save', 'data');
            document.body.style.background = 'red';
          }, 1500);
        }
      </script>`;
    const views: GuideView[] = [];
    const guide: ScreenGuide = async (view) => {
      views.push(view);
      if (!view.actions.length) return { kind: 'click', id: elementId(view, 'Save') };
      await delay(1200);
      return chooseScreen;
    };
    const live = await captureStaticScreens(html, [{}], false, undefined, { guide });
    expect(live.observations).toMatchObject([{ failure: 'unsafe', blockedWriteRequests: 1 }]);
    expect(live.observations[0]?.guided).toBeUndefined();
    expect(live.frames[0]?.length).toBe(0);
    const replay = await captureStaticScreens(
      html.replace('1500', '50'),
      [{ actions: [{ kind: 'click', role: 'button', name: 'Save' }] }],
      false,
      undefined,
      { guidedReplay: true },
    );
    expect(replay.frames[0]?.length).toBe(0);
    assert(views[0]?.pngBase64);
    expect(replay.observations).toEqual([
      { failure: 'unsafe', blockedWriteRequests: 1, lastStablePng: views[0].pngBase64 },
    ]);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'replays a delayed guided state without a ready anchor on the final frame',
  async () => {
    const html = `<button onclick="setTimeout(() => document.body.style.background='lime', 1800)">Show</button>`;
    const replay = await captureStaticScreens(
      html,
      [{ actions: [{ kind: 'click', role: 'button', name: 'Show' }] }],
      false,
      undefined,
      { guidedReplay: true },
    );
    expect(replay.observations).toEqual([{}]);
    assert(replay.frames[0]);
    expect([...PNG.sync.read(replay.frames[0]).data.subarray(0, 3)]).toEqual([0, 255, 0]);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'drops a guide decision after abort even when the model callback does not resolve',
  async () => {
    const controller = new AbortController();
    const guide: ScreenGuide = async () => {
      controller.abort();
      return new Promise(() => {});
    };
    await expect(
      captureStaticScreens('<button>Open</button>', [{}], false, undefined, {
        guide,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ reason: 'not_run' });
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'stops before sending credential-bearing text to the guide or putting its secret into a trace',
  async () => {
    const secret = 'sk-untrusted-placeholder';
    const guide = vi.fn<ScreenGuide>(async (view) => ({
      kind: 'fill',
      id: elementId(view, 'Code'),
      value: secret,
    }));
    const form = '<label>Code<input></label>';
    const exposed = await captureStaticScreens(form + secret, [{}], false, undefined, { guide });
    expect(exposed.observations[0]?.failure).toBeTruthy();
    expect(guide).not.toHaveBeenCalled();
    const sensitivePage = `${'<button>X</button>'.repeat(65)}<div></div>
      <script>
        document.querySelector('div').attachShadow({mode:'open'}).innerHTML =
          '<span id="hint">API key</span><input aria-labelledby="hint" value="${secret}">';
      </script>`;
    const filled = await captureStaticScreens(sensitivePage, [{}], false, undefined, { guide });
    expect(filled.observations[0]?.failure).toBe('unsafe');
    expect(guide).not.toHaveBeenCalled();
    const replay = await captureStaticScreens(
      sensitivePage,
      [{ ready: { text: 'X' } }],
      false,
      undefined,
      {
        guidedReplay: true,
      },
    );
    expect(replay.observations).toEqual([{ failure: 'unsafe' }]);
    expect(replay.frames[0]?.length).toBe(0);
    const input = await captureStaticScreens(form, [{}], false, undefined, { guide });
    expect(input.observations[0]?.failure).toBeTruthy();
    expect(guide).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(input.observations)).not.toContain(secret);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'enforces the eight-action limit even if a guide keeps clicking',
  async () => {
    const steps: number[] = [];
    const guide: ScreenGuide = async (view) => {
      steps.push(view.actions.length);
      if (view.actions.length > 8) return chooseScreen;
      return { kind: 'click', id: elementId(view, 'More') };
    };
    const result = await captureStaticScreens('<button>More</button>', [{}], false, undefined, {
      guide,
    });
    expect(steps).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.observations[0]?.failure).toBe('action');
    expect(result.observations[0]?.guided).toBeUndefined();
  },
  24_000,
);

it('discards duplicate desktop views and late guide decisions after disconnect', async () => {
  const messages: object[] = [];
  const channel = createDesktopProofCaptureChannel((message) => messages.push(message));
  let resolve!: (choice: GuideDecision) => void;
  const guide = vi.fn<ScreenGuide>(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const requestId = 'private-guide';
  const running = channel.capture(
    {
      url: 'http://proof.localhost/',
      proxyUrl: 'http://127.0.0.1:4567',
      allowedOrigin: 'http://proof.localhost',
      variants: [{ viewport: { label: 'desktop', width: 800, height: 600 }, theme: 'light' }],
      ready: scenario.readiness,
      screens: [{ route: '/', files: [], focus: 'Test', reason: 'Changed' }],
      variantIndices: [0],
      stabilize: true,
    },
    undefined,
    requestId,
    guide,
  );
  const event = {
    type: 'proof-capture-view',
    requestId,
    stepId: 1,
    view: { elements: [], text: 'Ready', actions: [], pngBase64: 'AA==' },
  };
  channel.receive({ ...event, requestId: 'other' });
  channel.receive({ ...event, stepId: 2 });
  channel.receive(event);
  channel.receive(event);
  await Promise.resolve();
  channel.disconnect();
  resolve(chooseScreen);
  await expect(running).rejects.toMatchObject({ cleanupConfirmed: false });
  expect(guide).toHaveBeenCalledExactlyOnceWith(event.view);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ type: 'proof-capture-run', requestId, guided: true });
});

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'captures the same final pixels for late animated dialogs by role and repeated visible text in Chrome',
  async () => {
    const open = { kind: 'click', role: 'button', name: 'Go' } as const;
    const { observations, frames, stability } = await captureStaticScreens(
      `<!doctype html><style>
        dialog { inset: 0; margin: 0; padding: 0; border: 0; background: green }
        .fade { opacity: 0; animation: show 30s 1.5s step-end forwards }
        @keyframes show { to { opacity: 1 } }
        .fade span { animation: blink 0.4s infinite alternate }
        @keyframes blink { from { color: red } to { color: blue } }
      </style>
      <button onclick="show(false)">Ref</button><button onclick="setTimeout(() => show(true), 1500)">Go</button>
      <script>
        function show(animated) {
          const dialog = document.createElement('dialog');
          dialog.setAttribute('aria-label', 'Details');
          dialog.innerHTML = '<span>OKOK</span>';
          document.body.replaceChildren(dialog);
          dialog.show();
          if (!animated) return;
          dialog.className = 'fade';
          dialog.firstChild.animate([{opacity:0}, {opacity:1}], {duration:30000, fill:'forwards'});
        }
      </script>`,
      [
        { actions: [{ ...open, name: 'Ref' }] },
        { actions: [open], ready: { role: 'dialog', name: 'Details' } },
        { actions: [open], ready: { text: 'OK' } },
      ],
      false,
    );
    expect(observations).toEqual([{}, {}, {}]);
    expect(stability).toEqual(['stable', 'stable', 'stable']);
    const [reference, ...animated] = frames;
    assert(reference?.length);
    for (const frame of animated) expect(frame.equals(reference)).toBe(true);
  },
  20_000,
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'finishes shadow animations before actions and delivers closing events before capture in Chrome',
  async () => {
    const { observations, frames } = await captureStaticScreens(
      `<style>
        body { background: red; transition: background-color 30s 1.5s }
        @keyframes close { to { opacity: 0 } }
      </style>
      <div></div><script>
        const host = document.querySelector('div');
        const shadow = host.attachShadow({mode:'open'});
        shadow.innerHTML = '<button>Exit</button>';
        shadow.firstChild.animate([{opacity:0}, {opacity:1}], {duration:30000, easing:'step-end', fill:'forwards'});
        shadow.firstChild.onclick = () => {
          host.onanimationend = () => {
            host.remove();
            document.body.style.backgroundColor = 'lime';
          };
          host.style.animation = 'close 30s';
        };
      </script>`,
      [{ actions: [{ kind: 'click', role: 'button', name: 'Exit' }] }],
      false,
    );
    expect(observations).toEqual([{}]);
    const [frame] = frames;
    assert(frame);
    expect([...PNG.sync.read(frame).data.subarray(0, 3)]).toEqual([0, 255, 0]);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'compares the settled previous screen when only the new ready text is absent after an action',
  async () => {
    const { observations, frames, stability, blocked } = await captureStaticScreens(
      `<button onclick="openDetails()">Open</button><button>Ready</button><button>Ready</button>
      <script>
        function openDetails() {
          fetch('/write', {method:'POST'}).catch(() => {});
          setTimeout(() => { document.body.style.background = 'red'; }, 3500);
        }
      </script>`,
      [
        {
          actions: [{ kind: 'click', role: 'button', name: 'Open' }],
          ready: { text: 'New details' },
        },
        { ready: { text: 'Ready' } },
        { ready: { role: 'button', name: 'Ready' } },
      ],
      true,
    );
    expect(observations).toEqual([
      { blockedWriteRequests: 1, readyOnlyAfter: true },
      {},
      { failure: 'ambiguous' },
    ]);
    const result = observedFrames(
      scenario,
      frames,
      stability,
      blocked,
      observations,
      [0, 1, 2],
      true,
    );
    expect(result.failed).toEqual(new Map([[2, 'ambiguous']]));
    expect(result.frames).toMatchObject([
      { stability: 'stable', stopped: false, blockedWriteRequests: 1, readyOnlyAfter: true },
      { stability: 'stable', stopped: false },
    ]);
    const [prior] = result.frames;
    assert(prior);
    expect([...PNG.sync.read(prior.bytes).data.subarray(0, 3)]).toEqual([255, 0, 0]);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'matches visible text inside a longer dialog, excluding hidden text and partial role names',
  async () => {
    const { observations } = await captureStaticScreens(
      `<body>Ready<span hidden>Before</span><dialog open>Discount <h1>Before</h1><span hidden>Hidden</span>
       <span style="opacity:0">Hidden</span></dialog>`,
      [
        { ready: { text: 'Discount' } },
        { ready: { text: 'Hidden' } },
        { ready: { role: 'heading', name: 'Bef' } },
      ],
      false,
      { kind: 'text', value: 'Before', timeoutMs: 1000 },
    );
    const failed = { failure: 'ready', lastStablePng: expect.stringMatching(/^iVBOR/) };
    expect(observations).toEqual([{}, failed, failed]);
  },
  15_000,
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'distinguishes unstable frames from absent readiness and missing actions in a previous tree',
  async () => {
    const { observations, frames, stability } = await captureStaticScreens(
      `<button onclick="move()">Start</button>
      <script>
        let color = 0;
        function move() {
          document.body.style.background = 'rgb(' + (++color % 255) + ',0,0)';
          requestAnimationFrame(move);
        }
      </script>`,
      [
        { actions: [{ kind: 'click', role: 'button', name: 'Start' }] },
        { ready: { role: 'button', name: 'Absent' } },
        { actions: [{ kind: 'click', role: 'button', name: 'Absent' }] },
      ],
      true,
    );
    expect(observations).toEqual([
      { failure: 'unstable' },
      { readyOnlyAfter: true },
      { failure: 'missing' },
    ]);
    expect(frames.map((image) => image.length > 0)).toEqual([false, true, true]);
    expect(stability).toEqual(['unstable', 'stable', 'stable']);
  },
  15_000,
);

it('waits for desktop proof teardown on abort and fails closed on disconnect or timeout', async () => {
  const messages: { type?: string; requestId?: string }[] = [];
  const channel = createDesktopProofCaptureChannel((message) => messages.push(message));
  const request = {
    url: 'http://proof.test/',
    proxyUrl: 'http://127.0.0.1:4567',
    allowedOrigin: 'http://proof.test',
    variants: [{ viewport: scenario.viewports[0]!, theme: scenario.themes[0]! }],
    ready: scenario.readiness,
  };
  const preflight = channel.preflight();
  const probe = messages.pop();
  expect(probe).toEqual({ type: 'proof-capture-preflight', requestId: expect.any(String) });
  const result = { available: false, platform: 'darwin', reason: 'unsupported_platform' };
  channel.receive({ type: 'proof-capture-reply', requestId: probe!.requestId, ok: true, result });
  await expect(preflight).resolves.toEqual(result);
  const controller = new AbortController();
  const running = channel.capture(request, controller.signal);
  const run = messages.pop();
  expect(run).toEqual({
    type: 'proof-capture-run',
    requestId: expect.any(String),
    capture: request,
  });
  const reply = {
    type: 'proof-capture-reply',
    requestId: run!.requestId,
    ok: false,
    error: { stage: 'other', code: 'aborted', message: 'Capture aborted', cleanupConfirmed: true },
  };
  const finished = vi.fn();
  void running.catch(finished);
  controller.abort();
  expect(messages.pop()).toEqual({ type: 'proof-capture-abort', requestId: run!.requestId });
  channel.receive({ ...reply, requestId: probe!.requestId });
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  channel.receive(reply);
  await expect(running).rejects.toMatchObject({ cleanupConfirmed: true, code: 'aborted' });
  vi.useFakeTimers();
  try {
    const lost = new AbortController();
    const timeout = expect(channel.capture(request, lost.signal)).rejects.toMatchObject({
      cleanupConfirmed: false,
    });
    lost.abort();
    await vi.advanceTimersByTimeAsync(30_000);
    await timeout;
  } finally {
    vi.useRealTimers();
  }
  const pending = channel.capture(request);
  const checking = channel.preflight();
  channel.disconnect();
  await expect(pending).rejects.toMatchObject({ cleanupConfirmed: false });
  await expect(checking).rejects.toThrow();
});

it.each([true, false])('waits for aborted desktop preflight cleanup (%s)', async (confirmed) => {
  const messages: { type?: string; requestId?: string }[] = [];
  const channel = createDesktopProofCaptureChannel((message) => messages.push(message));
  const controller = new AbortController();
  const result = selectProofBrowser(channel, controller.signal).catch((error) => error);
  const requestId = messages[0]?.requestId;
  controller.abort();
  expect(messages[1]).toEqual({ type: 'proof-capture-abort', requestId });
  channel.receive({
    type: 'proof-capture-reply',
    requestId,
    ok: false,
    error: { stage: 'other', code: 'aborted', cleanupConfirmed: confirmed },
  });
  expect(await result).toMatchObject({ reason: confirmed ? 'not_run' : 'cleanup_unconfirmed' });
});

it.each([
  [
    {
      available: true,
      browserKind: 'electron-chromium',
      browserVersion: 'chrome-156/electron-45',
      platform: 'linux',
    },
    'not_run',
  ],
  [{ available: false, reason: 'unsupported_platform', platform: 'darwin' }, 'not_run'],
  [{ available: false, reason: 'cleanup_unconfirmed', platform: 'linux' }, 'cleanup_unconfirmed'],
] as const)(
  'classifies a late preflight reply after cancellation cleanly (%#)',
  async (replyResult, expectedReason) => {
    const messages: { type?: string; requestId?: string }[] = [];
    const channel = createDesktopProofCaptureChannel((message) => messages.push(message));
    const controller = new AbortController();
    const result = selectProofBrowser(channel, controller.signal).catch((error) => error);
    const requestId = messages[0]?.requestId;
    controller.abort();
    channel.receive({
      type: 'proof-capture-reply',
      requestId,
      ok: true,
      result: replyResult,
    });
    expect(await result).toMatchObject({ reason: expectedReason });
  },
);

it('reports a desktop preflight disconnect as unconfirmed cleanup', async () => {
  const channel = createDesktopProofCaptureChannel(() => {});
  const disconnected = selectProofBrowser(channel);
  channel.disconnect();
  await expect(disconnected).rejects.toMatchObject({ reason: 'cleanup_unconfirmed' });
});

it('bounds desktop preflight teardown and reports a lost reply as unconfirmed', async () => {
  const messages: { type?: string; requestId?: string }[] = [];
  const channel = createDesktopProofCaptureChannel((message) => messages.push(message));
  vi.useFakeTimers();
  try {
    const finished = vi.fn();
    const timeout = selectProofBrowser(channel).catch(finished);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(messages[1]).toEqual({ type: 'proof-capture-abort', requestId: messages[0]?.requestId });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await timeout;
    expect(finished).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'cleanup_unconfirmed' }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it('keeps npm-specific peer and link options out of pnpm preparation', async () => {
  const { preparationInputs } = await import('../src/files/check-preparation.ts');
  const { writeWorkspace } = await import('./fixtures/frozen-workspace.ts');
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-pnpm-'));
  await gitText(root.path, ['init', '-q']);
  writeWorkspace(root.path);
  await gitText(root.path, ['add', '.']);
  expect(() => preparationInputs(root.path)).not.toThrow();
  for (const key of ['legacy-peer-deps', 'strict-peer-deps', 'install-links']) {
    await writeFile(join(root.path, '.npmrc'), `${key}=true`);
    expect(() => preparationInputs(root.path)).toThrow();
  }
});

it('binds npm preparation to tracked, in-repository manifests and lockfiles and safe npmrc settings', async () => {
  const { executionContent } = await import('../src/repo-config/content.ts');
  const { RegisteredCheck, SharedScenario } = await import('@corral/contracts');
  const root = await mkdtempDisposable(join(tmpdir(), 'brief-npm-'));
  try {
    const write = (path: string, value: unknown) =>
      writeFile(join(root.path, path), typeof value === 'string' ? value : JSON.stringify(value));
    await gitText(root.path, ['init', '-q']);
    const selected = { ...scenario, preparation: 'npm_ci' as const };
    expect(SharedScenario.safeParse(selected).success).toBe(false);
    expect(
      RegisteredCheck.safeParse({
        id: 'check',
        name: 'check',
        argv: ['node'],
        timeoutMs: 1000,
        preparation: 'npm_ci',
      }).success,
    ).toBe(false);
    const inspect = (tree?: string) =>
      executionContent(
        root.path,
        'scenario',
        scenario.scenarioId,
        { scenario: selected },
        'vite',
        '.',
        undefined,
        tree,
      );
    const app = { workspaces: ['packages/*'], dependencies: { local: 'file:packages/ui' } };
    const lock = {
      lockfileVersion: 3,
      packages: {
        '': app,
        'node_modules/local': { link: true, resolved: 'packages/ui' },
        'packages/ui': { version: '1.0.0' },
      },
    };
    await mkdir(join(root.path, 'packages/ui'), { recursive: true });
    await write('packages/ui/package.json', { name: 'local', version: '1.0.0' });
    await write('package.json', app);
    await write('package-lock.json', lock);
    expect(inspect().valid).toBe(false);
    await gitText(root.path, ['add', '.']);
    const tree = await gitText(root.path, ['write-tree']);
    const original = inspect(tree);
    expect(original.valid).toBe(true);
    expect(inspect()).toEqual(original);
    const { captureContent, captureScope } = await import('../src/repo-config/auto-capture.ts');
    const definition = {
      scenario: selected,
      service: { id: 'serve', command: 'vite' },
      source: 'package' as const,
    };
    const binding = { projectId: 'demo', bindingId: 'binding', originalId: 'root' };
    const initial = captureContent(root.path, definition, tree);
    expect(initial.recipe.install).toMatchObject({
      method: 'npm_ci',
      manager: 'npm',
      args: ['ci', '--ignore-scripts'],
      ignoreScripts: true,
    });
    await write('package-lock.json', { ...lock, requires: true });
    const updated = captureContent(root.path, definition);
    expect(updated.digest).not.toBe(initial.digest);
    expect(captureScope(binding, updated.recipe)).toBe(captureScope(binding, initial.recipe));
    await write('package-lock.json', lock);
    await write('packages/ui/package.json', { name: 'local', version: '1.0.1' });
    expect(inspect().digest).not.toEqual(original.digest);
    await write('packages/ui/.npmrc', 'engine-strict=true');
    expect(inspect().inputs['packages/ui/.npmrc']).toBeDefined();
    await write('.npmrc', 'legacy-peer-deps=true\nstrict-peer-deps=false\ninstall-links=true\n');
    expect(inspect().valid).toBe(true);
    await gitText(root.path, ['add', '.']);
    expect(inspect(await gitText(root.path, ['write-tree']))).toEqual(inspect());
    for (const setting of [
      'legacy-peer-deps=1',
      'strict-peer-deps=TRUE',
      'install-links=./dir',
      'install-links=false\nregistry=https://registry.example',
      '//registry.npmjs.org/:_authToken=fixture',
      '_auth=fixture',
      'registry=https://user:pass@registry.example',
      'script-shell=/bin/sh',
      'onload-script=load.cjs',
      'cache=/tmp',
      'prefix=/tmp',
      'cafile=/tmp/ca',
    ]) {
      await write('.npmrc', setting);
      expect(inspect().valid, setting).toBe(false);
    }
    await rm(join(root.path, '.npmrc'));
    for (const value of [
      'file:../outside',
      '/outside',
      'git+https://example.org/x',
      'ssh://example.org/x',
      'github:org/x',
      'https://github.com/org/x.git',
      'git://example.org/x',
      'gitlab:org/x',
      'bitbucket:org/x',
      'https://user:pass@example.org/x',
      'https://example.org/x?token=fixture',
    ]) {
      await write('package.json', { dependencies: { dep: value } });
      expect(inspect().valid, value).toBe(false);
      await write('package.json', app);
      await write('package-lock.json', {
        ...lock,
        packages: { ...lock.packages, 'node_modules/dep': { resolved: value } },
      });
      expect(inspect().valid, value).toBe(false);
      await write('package-lock.json', lock);
    }
    for (const packages of [
      { '../outside': {} },
      { 'node_modules/x': { resolved: '../outside', link: true } },
      { 'node_modules/x': { dependencies: { other: 'file:../../outside' } } },
    ]) {
      await write('package-lock.json', { ...lock, packages });
      expect(inspect().valid).toBe(false);
    }
    await write('package-lock.json', lock);
    await write('npm-shrinkwrap.json', {
      lockfileVersion: 2,
      dependencies: { x: { version: 'git+ssh://example.org/x' } },
    });
    await gitText(root.path, ['add', 'npm-shrinkwrap.json']);
    expect(inspect().valid).toBe(false);
    await rm(join(root.path, 'npm-shrinkwrap.json'));
    if (process.platform !== 'win32') {
      await symlink(tmpdir(), join(root.path, 'packages/escape'));
      await write('package.json', {});
      await write('package-lock.json', {
        lockfileVersion: 3,
        packages: { 'packages/escape/node_modules/x': { version: '1.0.0' } },
      });
      expect(inspect().valid).toBe(false);
      await write('package-lock.json', lock);
      await write('package.json', { dependencies: { x: 'file:packages/escape' } });
      await gitText(root.path, ['add', '.']);
      expect(inspect().valid).toBe(false);
      expect(inspect(await gitText(root.path, ['write-tree'])).valid).toBe(false);
    }
    expect(inspect(tree)).toEqual(original);
  } finally {
    await root.remove();
  }
});

it.skipIf(process.platform === 'win32')(
  'refuses repository npm executables even through a PATH symlink and reports a missing host npm at install',
  async () => {
    const { planPreparation, prepareCapture } = await import(
      '../src/proof-brief/capture-preparation.ts'
    );
    const { captureTree } = await import('../src/proof-brief/pair-capture.ts');
    const root = await mkdtempDisposable(join(tmpdir(), 'brief-missing-npm-'));
    const originalExec = process.execPath;
    try {
      const repo = join(root.path, 'repo');
      await mkdir(join(repo, 'node_modules/.bin'), { recursive: true });
      await gitText(repo, ['init', '-q']);
      await writeFile(join(repo, 'package.json'), '{}');
      await writeFile(
        join(repo, 'package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }),
      );
      await gitText(repo, ['add', '.']);
      const tree = await gitText(repo, ['write-tree']);
      const marker = join(root.path, 'executed');
      const bin = join(repo, 'node_modules/npm/bin');
      await mkdir(bin, { recursive: true });
      await writeFile(
        join(bin, '../package.json'),
        JSON.stringify({ name: 'npm', version: '10.0.0', bin: { npm: 'bin/npm-cli.js' } }),
      );
      await writeFile(
        join(bin, 'npm-cli.js'),
        "#!/usr/bin/env node\nrequire('fs').writeFileSync(" + JSON.stringify(marker) + ",'bad')",
        { mode: 0o755 },
      );
      for (const dir of [repo, join(repo, 'node_modules/.bin'), root.path])
        await symlink(join(bin, 'npm-cli.js'), join(dir, 'npm'));
      await symlink('/usr/bin/git', join(root.path, 'git'));
      vi.stubEnv('PATH', [repo, join(repo, 'node_modules/.bin'), root.path].join(':'));
      process.execPath = join(root.path, 'node');
      await expect(planPreparation(repo, tree, 'npm_ci')).rejects.toMatchObject({
        stage: 'install',
        detail: 'missing_npm',
      });
      await symlink(originalExec, process.execPath);
      vi.stubEnv('PATH', [process.env.PATH, dirname(originalExec), '/usr/bin', '/bin'].join(':'));
      const plan = await planPreparation(repo, tree, 'npm_ci');
      await captureTree(
        {
          sourceDirectory: repo,
          copyRoot: join(root.path, 'copies'),
          current: async () => true,
          now: () => source.recordedAt,
          capture: async (input) => {
            await prepareCapture(
              input,
              plan,
              { sessionId: 'session', operationId: 'operation' },
              () => {},
            );
            return [];
          },
        },
        { ...scenario, preparation: 'npm_ci' },
        tree,
      );
      await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      process.execPath = originalExec;
      vi.unstubAllEnvs();
      await root.remove();
    }
  },
);

it('serves only supported regular blobs at safe paths from the pinned static tree', async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), 'brief-static-'));
  const run = (...args: string[]) => gitText(root.path, args);
  await run('init', '-q');
  for (const path of [
    'index.html',
    'sub/index.html',
    'sub/theme.css',
    'sub/hero.bmp',
    '.hidden/page.html',
    '.env',
    '.npmrc',
    'id_rsa',
    'secrets.json',
    'credentials/data.txt',
    'private.bin',
  ]) {
    await mkdir(dirname(join(root.path, path)), { recursive: true });
    await writeFile(join(root.path, path), 'pinned ' + path);
  }
  await run('add', '-f', '.');
  await run(
    'update-index',
    '--add',
    '--cacheinfo',
    '120000,' + (await run('rev-parse', ':index.html')) + ',link.html',
  );
  const tree = await run('write-tree');
  await writeFile(join(root.path, 'index.html'), 'uncommitted');
  await writeFile(join(root.path, 'missing.html'), 'uncommitted');
  const { staticTree } = await import('../src/proof-brief/static-tree.ts');
  const read = await staticTree(root.path, tree);
  expect((await read('/'))?.bytes.toString()).toBe('pinned index.html');
  expect((await read('/sub/'))?.bytes.toString()).toBe('pinned sub/index.html');
  expect((await read('/sub/theme.css?v=2'))?.type).toMatch(/^text\/css/);
  expect(await read('/sub/hero.bmp')).toEqual({
    type: 'image/bmp',
    bytes: Buffer.from('pinned sub/hero.bmp'),
  });
  for (const path of [
    '/.env',
    '/.git/config',
    '/.npmrc',
    '/id_rsa',
    '/secrets.json',
    '/credentials/data.txt',
    '/%73ecrets.json',
    '/.hidden/page.html',
    '/link.html',
    '/missing.html',
    '/private.bin',
    '/../index.html',
    '/sub/%2e%2e/index.html',
    '/sub/..%2Findex.html',
    '//index.html',
    '/sub%5Ctheme.css',
    '/sub\\theme.css',
    '/index.html%00',
    '/%zz',
    'index.html',
  ])
    expect(await read(path), path).toBeNull();
});

it('does not share static approval with a registered command named static-tree', async () => {
  const { captureContent, captureScope, changedReasons } = await import(
    '../src/repo-config/auto-capture.ts'
  );
  const binding = { projectId: 'app', bindingId: 'binding', originalId: 'folder' };
  const service = { id: 'serve', command: 'static-tree' };
  const recipe = captureContent('', { scenario, service, source: 'static' }, head).recipe;
  const command = captureContent('', { scenario, service, source: 'registered' }, head).recipe;
  expect(captureScope(binding, recipe)).not.toBe(captureScope(binding, command));
  expect(changedReasons(recipe, command, false)).toEqual(['command_changed']);
});
