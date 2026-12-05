import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, test } from 'vitest';
import { runCli } from '../src/index.ts';

test('inspect, explicit verify, eval list and missing proof use local headless paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-config-'));
  try {
    const lines: string[] = [];
    const cli = (...args: string[]) =>
      runCli(args, {
        cwd: root,
        signal: new AbortController().signal,
        write: (line) => lines.push(line),
      });
    mkdirSync(join(root, '.corral'));
    writeFileSync(
      join(root, '.corral/checks.json'),
      JSON.stringify([
        {
          id: 'touch',
          name: 'Create marker',
          timeoutMs: 10000,
          argv: [process.execPath, '-e', "require('fs').writeFileSync('marker','yes')"],
        },
      ]),
    );
    expect(await cli('config', 'inspect', '.', '--json')).toBe(0);
    const hash = JSON.parse(lines.pop()!).diskHash;
    expect(await cli('verify', '.', '--check', 'touch')).not.toBe(0);
    expect(await cli('verify', '.', '--check', 'touch', '--trust-hash', 'bad')).not.toBe(0);
    expect(existsSync(join(root, 'marker'))).toBe(false);
    expect(await cli('verify', '.', '--check', 'touch', '--trust-hash', hash)).toBe(0);
    expect(existsSync(join(root, 'marker'))).toBe(true);
    expect(await cli('eval', 'list', '.', '--json')).toBe(0);
    expect(JSON.parse(lines.pop()!)).toEqual([]);
    expect(await cli('proof', 'absent', '--db', 'not-created')).not.toBe(0);
    expect(existsSync(join(root, 'not-created'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('proof reads the recorded public projection from SQLite and preserves provenance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-proof-')),
    path = join(root, 'history.db');
  try {
    const db = openDatabase(path);
    const provenance = { kind: 'agent_summary' } as const;
    const record = {
      sessionId: 'session',
      baseTree: 'a'.repeat(40),
      headTree: 'b'.repeat(40),
      latestVerdict: 'revise',
      overallProvenance: provenance,
      criteriaMatrix: {
        kind: 'criteria_matrix',
        rows: [],
        unlinkedChecks: [],
        latestVerdict: 'revise',
        provenance,
      },
      checksCompare: { kind: 'checks_compare', rows: [], provenance },
      visualCompare: { kind: 'visual_compare', pairs: [], provenance },
      extraBlocks: [],
    };
    try {
      db.prepare(
        "INSERT INTO runs(id,corral_id,definition_hash,snapshot_json,status,last_seq,projection_json,started_at) VALUES('run','crew','h','{}','succeeded',1,'{}','2026')",
      ).run();
      db.prepare('INSERT INTO run_public_proofs(run_id,proof_json) VALUES(?,?)').run(
        'run',
        JSON.stringify(record),
      );
    } finally {
      db.close();
    }
    const lines: string[] = [];
    const cli = (...args: string[]) =>
      runCli(args, {
        cwd: root,
        write: (s) => lines.push(s),
        signal: new AbortController().signal,
      });
    expect(await cli('proof', 'run', '--db', 'history.db', '--json')).toBe(0);
    expect(JSON.parse(lines.pop()!)).toEqual(record);
    expect(await cli('proof', 'run', '--db', 'history.db')).toBe(0);
    expect(lines.join('\n')).toContain('Verdict: revise');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
