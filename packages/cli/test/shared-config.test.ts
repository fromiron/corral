import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, test } from 'vitest';
import { runCli } from '../src/index.ts';

test('headless verification rechecks entry bytes before running a reviewed repository command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-entry-'));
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
        { id: 'entry', name: 'Entry', argv: ['node', 'entry.cjs'], timeoutMs: 10000 },
      ]),
    );
    const script = join(root, 'entry.cjs');
    writeFileSync(script, "console.log('first');\n");
    expect(await cli('config', 'inspect', '.', '--json')).toBe(0);
    const reviewed = JSON.parse(lines.at(-1)!).diskHash;
    writeFileSync(script, "require('node:fs').writeFileSync('ran', 'second');\n");
    const verify = (hash: string) => cli('verify', '.', '--check', 'entry', '--trust-hash', hash);
    expect.soft(await verify(reviewed)).not.toBe(0);
    expect(existsSync(join(root, 'ran'))).toBe(false);
    expect(await cli('config', 'inspect', '.', '--json')).toBe(0);
    const changed = JSON.parse(lines.at(-1)!).diskHash;
    expect(changed).not.toBe(reviewed);
    expect(await verify(changed)).toBe(0);
    expect(existsSync(join(root, 'ran'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('config inspect validates shared playbooks separately and omits their instructions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'playbook-inspect-'));
  try {
    const lines: string[] = [];
    const inspect = (json: boolean) =>
      runCli(['config', 'inspect', '.', ...(json ? ['--json'] : [])], {
        cwd: root,
        signal: new AbortController().signal,
        write: (line) => lines.push(line),
      });
    const dir = join(root, '.corral', 'playbooks');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(root, '.corral', 'checks.json'),
      JSON.stringify([
        { id: 'smoke', name: 'Smoke', argv: ['node', '--version'], timeoutMs: 10000 },
      ]),
    );
    expect(await inspect(true)).toBe(0);
    const checkHash = JSON.parse(lines.at(-1)!).diskHash;
    writeFileSync(join(dir, 'bad.md'), '---\nid: bad\n---\nPrivate note');
    writeFileSync(join(dir, 'one.md'), '---\nversion: 1\nid: one\nname: One\n---\nPrivate note');
    expect(await inspect(true)).toBe(1);
    const result = JSON.parse(lines.at(-1)!);
    expect(result).toMatchObject({
      diskHash: checkHash,
      counts: { invalid: 1 },
      playbooks: [
        { path: '.corral/playbooks/one.md', fileHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
      ],
    });
    expect(await inspect(false)).toBe(1);
    expect(lines.join(' ')).toContain('bad.md');
    expect(lines.join(' ')).not.toContain('Private note');
    rmSync(join(dir, 'bad.md'));
    expect(await inspect(false)).toBe(0);
    expect(lines.at(-1)).toContain('one.md');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
    writeFileSync(join(root, 'marker.cjs'), "require('fs').writeFileSync('marker','yes')");
    writeFileSync(
      join(root, '.corral/checks.json'),
      JSON.stringify([
        {
          id: 'touch',
          name: 'Create marker',
          timeoutMs: 10000,
          argv: [process.execPath, 'marker.cjs'],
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
        "INSERT INTO runs(id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at) VALUES('run','request','h','{}','succeeded',1,'{}','2026')",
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

test.skipIf(process.platform === 'win32')(
  'a timed out check stops its grandchildren',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'cli-timeout-'));
    try {
      mkdirSync(join(root, '.corral'));
      const timeoutMs = 3_000;
      const survivorDelayMs = timeoutMs + 500;
      const grandchild = `const fs = require('node:fs'); fs.writeFileSync('started',''); setTimeout(()=>fs.writeFileSync('survived',''),${survivorDelayMs})`;
      writeFileSync(join(root, 'grandchild.cjs'), grandchild);
      writeFileSync(
        join(root, 'parent.cjs'),
        "require('node:child_process').spawn(process.execPath,['grandchild.cjs'],{stdio:'ignore'})",
      );
      writeFileSync(
        join(root, '.corral/checks.json'),
        JSON.stringify([
          {
            id: 'slow',
            name: 'Slow',
            timeoutMs,
            argv: [process.execPath, 'parent.cjs'],
          },
        ]),
      );
      const lines: string[] = [];
      const io = {
        cwd: root,
        signal: new AbortController().signal,
        write: (line: string) => lines.push(line),
      };
      expect(await runCli(['config', 'inspect', '.', '--json'], io)).toBe(0);
      expect(
        await runCli(
          ['verify', '.', '--check', 'slow', '--trust-hash', JSON.parse(lines[0]!).diskHash],
          io,
        ),
      ).not.toBe(0);
      expect(existsSync(join(root, 'started'))).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, survivorDelayMs + 500));
      expect(existsSync(join(root, 'survived'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  45_000,
);
