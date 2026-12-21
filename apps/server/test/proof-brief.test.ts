import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { VerificationReport, VisualScenarioConfig } from '@corral/contracts';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';
import { gitText } from '../src/files/git.ts';
import { checksCompare, criteriaMatrix, resolveProvenance } from '../src/proof-brief/assemble.ts';
import { CaptureFailure, capturePair } from '../src/proof-brief/pair-capture.ts';
import { proofSection } from '../src/pull-requests/evidence.ts';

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
function report(commandId: string, tree: string, verdict: 'pass' | 'fail') {
  const id = commandId + tree[0];
  return {
    name: commandId,
    report: {
      verificationId: id,
      commandId,
      tree,
      state: 'completed',
      verdict,
      endedAt: source.recordedAt,
    } as VerificationReport,
  };
}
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
    readText: async () => 'line one\nline two\n',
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
