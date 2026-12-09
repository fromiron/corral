import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_SKILLS, Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { bundledManifest, runtimeTarget } from '@corral/local-intelligence';
import { startCorralServer } from '@corral/server';
import { openDatabase, openReadOnlyDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  collaborationCorral,
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeOnce } from '../src/exec.ts';
import { runCli, watchRun } from '../src/index.ts';

const directories: string[] = [];
function workspace() {
  const path = mkdtempSync(join(tmpdir(), 'corral-cli-'));
  directories.push(path);
  return path;
}
function studioFixture(cwd: string) {
  const directory = join(cwd, 'studio');
  mkdirSync(directory);
  writeFileSync(join(directory, 'index.html'), '<head></head>');
  return directory;
}
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function runtime(beforeReply?: () => Promise<void>) {
  return new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1, ...(beforeReply ? { beforeReply } : {}) }),
    }),
  );
}

describe('CLI command/query parity', () => {
  it('sets, reads and clears one conversation goal through explicit exec text', async () => {
    const cwd = workspace(),
      output: string[] = [];
    const io = {
      cwd,
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    const goal = (text: string, sessionId?: string) =>
      runCli(
        [
          'exec',
          'auto',
          '--text',
          text,
          '--demo',
          '--json',
          ...(sessionId ? ['--session', sessionId] : []),
        ],
        io,
      );
    expect(await goal('/goal Produce a note')).toBe(1);
    const created = JSON.parse(output.at(-1)!);
    expect(created.goal).toMatchObject({
      criteria: ['Produce a note'],
      stopReason: 'judgement_unavailable',
    });
    expect(await goal('/goal', created.sessionId)).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual(created);
    expect(await goal('/goal clear', created.sessionId)).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual({ sessionId: created.sessionId, goal: null });
  }, 30000);
  it('rejects concurrent startup without corrupting the owner and permits history queries', async () => {
    const cwd = workspace();
    const definition = linearCorral(['writer']);
    const outputNode = definition.nodes.find((node) => node.type === 'output');
    if (outputNode?.type === 'output') outputNode.requireApproval = true;
    const path = join(cwd, 'workflow.json');
    writeFileSync(path, JSON.stringify(definition));
    const staticDir = studioFixture(cwd);
    const owner = await startCorralServer({
      workspace: cwd,
      port: 0,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    const transport = new InProcessTransport(owner.coordinator);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cli_owner',
      definition,
      mode: 'mock',
    });
    if (!runId) throw new Error('expected run');
    const waiting = await waitForProjection(transport, runId, (p) => p.status === 'awaiting_user');
    const db = openReadOnlyDatabase(join(cwd, '.corral', 'corral.db'));
    const store = new SqliteRunStore(db);
    const before = store.getRun(runId);
    const events = store.readEvents(runId, 0);
    const output: string[] = [];
    const io = {
      cwd,
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    try {
      expect(
        await runCli(
          ['run', path, '--demo', '--port', new URL(owner.url).port, '--static', staticDir],
          io,
        ),
      ).toBe(1);
      expect(store.getRun(runId)).toEqual(before);
      expect(store.readEvents(runId, 0)).toEqual(events);
      expect(await runCli(['inspect', runId], io)).toBe(0);
      expect(JSON.parse(output.at(-1) ?? '{}').status).toBe('awaiting_user');
      expect(await runCli(['export', runId, '--private'], io)).toBe(0);
      expect(JSON.parse(output.at(-1) ?? '{}').visibility).toBe('private');
      expect(store.readEvents(runId, 0)).toEqual(events);
      const approval = Object.values(waiting.approvals).find((a) => a.status === 'pending');
      if (!approval?.subjectVersionIds[0]) throw new Error('expected approval');
      const receipt = await transport.sendCommand({
        schemaVersion: '0.1',
        commandId: 'cli_owner_approve',
        runId,
        type: 'resolve_approval',
        expectedControlRevision: waiting.controlRevision,
        payload: {
          approvalId: approval.approvalId,
          decision: 'approve',
          subjectVersionId: approval.subjectVersionIds[0],
        },
      });
      expect(receipt.status).not.toBe('rejected');
      await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    } finally {
      db.close();
      await owner.close();
    }
  }, 45_000);

  it('validates without starting a server and runs mock to terminal', async () => {
    const cwd = workspace();
    const path = join(cwd, 'workflow.json');
    writeFileSync(path, JSON.stringify(linearCorral(['writer'])));
    const output: string[] = [];
    const io = {
      cwd,
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    expect(await runCli(['validate', path], io)).toBe(0);
    expect(
      await runCli(['run', path, '--demo', '--port', '0', '--static', studioFixture(cwd)], io),
    ).toBe(0);
    expect(output.some((line) => line.includes('succeeded'))).toBe(true);
    const db = openReadOnlyDatabase(join(cwd, '.corral', 'corral.db'));
    const run = new SqliteRunStore(db).listRuns()[0];
    expect(new SqliteRunStore(db).getRun(run!.runId)?.snapshot).toMatchObject({
      permissionMode: 'legacy',
      permissionModeSource: 'builtin',
    });
    db.close();
    if (!run) throw new Error('expected recorded run');
    expect(await runCli(['inspect', run.runId], io)).toBe(0);
    expect(await runCli(['export', run.runId, '--redact'], io)).toBe(0);
    expect(JSON.parse(output.at(-1) ?? '{}').visibility).toBe('public');
    const publicFile = join(cwd, 'public.json');
    expect(await runCli(['export', run.runId, '--out', publicFile], io)).toBe(0);
    expect(await runCli(['inspect', '--archive', publicFile], io)).toBe(0);
    expect(JSON.parse(output.at(-1) ?? '{}')).toMatchObject({
      visibility: 'public',
      formatVersion: 1,
    });
    expect(await runCli(['export', run.runId, '--private'], io)).toBe(0);
    const archivePath = join(cwd, 'archive.json');
    writeFileSync(archivePath, output.at(-1) ?? '{}');
    expect(await runCli(['inspect', '--archive', archivePath], io)).toBe(0);
    expect(JSON.parse(output.at(-1) ?? '{}').projection.status).toBe('succeeded');
    expect(await runCli(['export', 'missing', '--redact'], io)).toBe(1);
  });

  // On Windows child.kill('SIGINT') forcibly terminates the child; it cannot exercise
  // the CLI's Ctrl+C handler. Keep this OS-signal test on platforms that deliver it.
  // https://nodejs.org/api/child_process.html#subprocesskillsignal
  // The AbortSignal -> Coordinator settlement test below runs on every platform.
  it.skipIf(process.platform === 'win32')(
    'the executable handles POSIX SIGINT and persists cancellation before exiting',
    async () => {
      const cwd = workspace();
      const definition = linearCorral(['writer']);
      const output = definition.nodes.find((node) => node.type === 'output');
      if (output?.type === 'output') output.requireApproval = true;
      const path = join(cwd, 'workflow.json');
      writeFileSync(path, JSON.stringify(definition));
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL('../src/main.ts', import.meta.url)),
          'run',
          path,
          '--demo',
          '--watch',
          '--port',
          '0',
          '--static',
          studioFixture(cwd),
        ],
        { cwd, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let interrupted = false;
      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        if (!interrupted && stdout.includes('awaiting_user')) {
          interrupted = true;
          child.kill('SIGINT');
        }
      });
      const code = await new Promise<number | null>((done, reject) => {
        child.once('exit', done);
        child.once('error', reject);
      });
      expect(interrupted).toBe(true);
      expect(code).toBe(130);
      const db = openReadOnlyDatabase(join(cwd, '.corral', 'corral.db'));
      try {
        expect(new SqliteRunStore(db).listRuns().map((run) => run.status)).toEqual(['cancelled']);
      } finally {
        db.close();
      }
    },
    15_000,
  );

  it('reports invalid input without echoing a path or raw user input', async () => {
    const cwd = workspace();
    const path = join(cwd, 'private-file.json');
    writeFileSync(path, '{secret-user-body');
    const output: string[] = [];
    expect(
      await runCli(['validate', path], {
        cwd,
        write: (line) => output.push(line),
        signal: new AbortController().signal,
      }),
    ).toBe(1);
    expect(output.join('')).not.toContain(cwd);
    expect(output.join('')).not.toContain('secret-user-body');
  });

  it('terminal approval resolves the same approvalId without automatic approval', async () => {
    const transport = runtime();
    const definition = linearCorral(['writer']);
    const output = definition.nodes.find((n) => n.type === 'output');
    if (output?.type === 'output') output.requireApproval = true;
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_start',
      definition,
      mode: 'mock',
    });
    if (!runId) throw new Error('expected run');
    const waiting = await waitForProjection(transport, runId, (p) => p.status === 'awaiting_user');
    let line: (input: string) => void = () => {};
    const done = watchRun(transport, runId, {
      write() {},
      signal: new AbortController().signal,
      commandId: () => 'cmd_approve',
      onLine: (listener) => {
        line = listener;
        return () => {};
      },
    });
    await Promise.resolve();
    const approval = Object.values(waiting.approvals).find((a) => a.status === 'pending');
    if (!approval) throw new Error('expected pending approval');
    expect(
      (await transport.getSnapshot(runId)).projection.approvals[approval.approvalId]?.status,
    ).toBe('pending');
    line(`approve ${approval.approvalId}`);
    expect((await done).status).toBe('succeeded');
    expect(
      (await transport.getSnapshot(runId)).projection.approvals[approval.approvalId]?.status,
    ).toBe('approved');
  });

  it('SIGINT semantics cancel the whole run and await backend settlement', async () => {
    const gate = new Gate();
    const transport = runtime(() => gate.wait());
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_start',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    if (!runId) throw new Error('expected run');
    await waitForProjection(transport, runId, (p) => Object.keys(p.modelCalls).length > 0);
    const controller = new AbortController();
    const done = watchRun(transport, runId, {
      write() {},
      signal: controller.signal,
      commandId: () => 'cmd_cancel',
    });
    controller.abort();
    await waitForProjection(transport, runId, (p) => p.status === 'cancelling');
    gate.open();
    expect((await done).status).toBe('cancelled');
  });

  it('the removed judge command is refused like any unknown command', async () => {
    const output: string[] = [];
    const io = {
      cwd: workspace(),
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    expect(await runCli(['judge', 'status'], io)).toBe(1);
    expect(output.join('\n')).toContain('local-ai install|status');
    expect(output.join('\n')).not.toMatch(/judge install|--model-dir/);
  });

  it('local-ai status reports the release folder and whether it is installed, without downloading', async () => {
    const dir = workspace();
    const output: string[] = [];
    const io = {
      cwd: dir,
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    const bundle = bundledManifest();
    const target = runtimeTarget(bundle, process.platform, process.arch);
    expect(await runCli(['local-ai', 'status', '--data-dir', dir], io)).toBe(0);
    if (!target) {
      expect(output.join('\n')).toContain('no runtime');
      return;
    }
    expect(output.join('\n')).toContain('not installed');
    expect(output.join('\n')).toContain(join(dir, bundle.release));
    mkdirSync(join(dir, bundle.release));
    writeFileSync(
      join(dir, bundle.release, 'install.json'),
      JSON.stringify({ release: bundle.release, target }),
    );
    output.length = 0;
    expect(await runCli(['local-ai', 'status', '--data-dir', dir], io)).toBe(0);
    expect(output.join('\n')).toContain(`${bundle.release} installed`);
    expect(await runCli(['local-ai', 'remove'], io)).toBe(1);
  });
});

describe('inspect without effort judgments', () => {
  it('refuses the removed --judgments option', async () => {
    const output: string[] = [];
    const io = {
      cwd: workspace(),
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    expect(await runCli(['inspect', 'run_1', '--judgments'], io)).not.toBe(0);
  });
});

describe('headless exec and eval (roadmap Core-③)', () => {
  it('exec has no Ultra options any more', async () => {
    const cwd = workspace();
    const brief = join(cwd, 'brief.txt');
    writeFileSync(brief, 'Hello');
    for (const flags of [
      ['--ultra'],
      ['--ultra', '--ultra-models', 'model-a,model-b', '--ultra-verifier', 'model-b'],
      ['--ultra-models', 'model-a,model-b'],
    ]) {
      const output: string[] = [];
      expect(
        await runCli(
          ['exec', 'auto', ...flags, '--input', brief, '--demo', '--json'],
          io(cwd, output),
        ),
      ).toBe(1);
      expect(output).toEqual([`Unknown option ${flags[0]}. See corral --help.`]);
    }
  });
  const io = (cwd: string, output: string[]) => ({
    cwd,
    write: (line: string) => output.push(line),
    signal: new AbortController().signal,
  });

  it('exec does not start a run after interruption', async () => {
    const transport = runtime();
    const start = vi.spyOn(transport, 'startRun');
    const controller = new AbortController();
    controller.abort();
    await expect(
      executeOnce(transport, linearCorral(['writer']), 'mock', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(start).not.toHaveBeenCalled();
  });

  it('exec settles cancellation when interruption arrives while starting a run', async () => {
    const transport = runtime();
    const controller = new AbortController();
    const start = transport.startRun.bind(transport);
    vi.spyOn(transport, 'startRun').mockImplementationOnce(async (request) => {
      const result = await start(request);
      controller.abort();
      return result;
    });
    const result = await executeOnce(transport, linearCorral(['writer']), 'mock', {
      signal: controller.signal,
    });
    expect(result.status).toBe('cancelled');
    expect((await transport.getSnapshot(result.runId)).projection.status).toBe('cancelled');
  });

  it('exec runs one Corral without Studio and reports the result as JSON', async () => {
    const cwd = workspace();
    const path = join(cwd, 'one.corral.json');
    writeFileSync(path, JSON.stringify(linearCorral(['writer'])));
    mkdirSync(join(cwd, '.corral'), { recursive: true });
    const preferences = openDatabase(join(cwd, '.corral', 'corral.db'));
    try {
      preferences
        .prepare(
          "UPDATE personal_permission_setting SET permission_mode='auto',permission_revision=1 WHERE id=1",
        )
        .run();
      preferences
        .prepare(
          "UPDATE projects SET permission_mode='auto',permission_revision=1 WHERE id='default'",
        )
        .run();
    } finally {
      preferences.close();
    }
    const output: string[] = [];
    expect(await runCli(['exec', path, '--demo', '--json'], io(cwd, output))).toBe(0);
    expect(output.some((line) => line.includes('Building Studio'))).toBe(false);
    const result = JSON.parse(output.at(-1) ?? '{}');
    expect(result).toMatchObject({ status: 'succeeded', needsUser: false });
    expect(result.output).toContain('writer');
    expect(result.modelCalls).toBe(2);
    const db = openReadOnlyDatabase(join(cwd, '.corral', 'corral.db'));
    try {
      expect(new SqliteRunStore(db).getRun(result.runId)?.snapshot).toMatchObject({
        permissionMode: 'legacy',
        permissionModeSource: 'builtin',
      });
    } finally {
      db.close();
    }
    expect(result.executions).toBe(1);
    expect(typeof result.wallMs).toBe('number');
  });

  it('exec never approves for a person: a run that needs a decision is cancelled with exit 3', async () => {
    const cwd = workspace();
    const definition = linearCorral(['writer']);
    const output = definition.nodes.find((n) => n.type === 'output');
    if (output?.type === 'output') output.requireApproval = true;
    const path = join(cwd, 'approval.corral.json');
    writeFileSync(path, JSON.stringify(definition));
    const lines: string[] = [];
    expect(await runCli(['exec', path, '--demo'], io(cwd, lines))).toBe(3);
    expect(lines.join('\n')).toContain('needs a person');
    const db = openReadOnlyDatabase(join(cwd, '.corral', 'corral.db'));
    const run = new SqliteRunStore(db).listRuns()[0];
    db.close();
    expect(run?.status).toBe('cancelled');
  });

  it('eval runs every variant on every brief and summarises calls, tokens and time', async () => {
    const cwd = workspace();
    writeFileSync(join(cwd, 'single.corral.json'), JSON.stringify(linearCorral(['writer'])));
    writeFileSync(join(cwd, 'team.corral.json'), JSON.stringify(collaborationCorral()));
    writeFileSync(
      join(cwd, 'suite.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        briefs: [
          { id: 'compare', brief: 'Compare two databases.' },
          { id: 'explain', brief: 'Explain a cache.' },
        ],
        variants: [
          { id: 'single', corral: 'single.corral.json' },
          { id: 'team', corral: 'team.corral.json' },
        ],
      }),
    );
    const lines: string[] = [];
    expect(
      await runCli(['eval', 'suite.json', '--demo', '--out', 'report.json'], io(cwd, lines)),
    ).toBe(0);
    const report = JSON.parse(readFileSync(join(cwd, 'report.json'), 'utf8'));
    expect(report.results).toHaveLength(4);
    expect(
      report.results.map((r: { variant: string; brief: string }) => `${r.variant}:${r.brief}`),
    ).toEqual(['single:compare', 'team:compare', 'single:explain', 'team:explain']);
    const team = report.summary.find((s: { variant: string }) => s.variant === 'team');
    const single = report.summary.find((s: { variant: string }) => s.variant === 'single');
    expect(team.succeeded).toBe(2);
    expect(team.meanModelCalls).toBeGreaterThan(single.meanModelCalls);
    expect(lines.join('\n')).toMatch(/\| single \|/);
    expect(lines.join('\n')).toMatch(/\| team \|/);
  });

  // harness-contract.md, "그 밖에 쓸 수 있는 스킬": a `corral eval` run uses only what its
  // definition fixes, while an ordinary run of the same definition gets the bundled library.
  it('eval variants keep exactly the skills they define while bundled packs are installed', async () => {
    const cwd = workspace();
    const [picked] = BUILTIN_SKILLS;
    if (!picked) throw new Error('no bundled skill');
    const variant = (skills: { resourceHash: string; entry: string }[]) => {
      const definition = linearCorral(['writer']);
      definition.roles[0]!.skills = skills;
      return definition;
    };
    writeFileSync(join(cwd, 'none.corral.json'), JSON.stringify(variant([])));
    writeFileSync(
      join(cwd, 'one.corral.json'),
      JSON.stringify(variant([{ resourceHash: picked.resourceHash, entry: picked.entry }])),
    );
    writeFileSync(
      join(cwd, 'suite.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        briefs: [{ id: 'answer', brief: 'Answer briefly.' }],
        variants: [
          { id: 'none', corral: 'none.corral.json' },
          { id: 'one', corral: 'one.corral.json' },
        ],
      }),
    );
    await runCli(['eval', 'suite.json', '--demo', '--out', 'report.json'], io(cwd, []));
    const report = JSON.parse(readFileSync(join(cwd, 'report.json'), 'utf8'));
    const bound = (id: string) =>
      report.results.find((row: { variant: string }) => row.variant === id)?.skillEvidence.bound;
    expect(bound('none')).toEqual([]);
    expect(bound('one')).toEqual([picked.name]);
    const output: string[] = [];
    await runCli(['exec', join(cwd, 'none.corral.json'), '--demo', '--json'], io(cwd, output));
    expect(JSON.parse(output.at(-1) ?? '{}').skillEvidence.bound).toEqual(
      [...new Set(BUILTIN_SKILLS.map((skill) => skill.name))].sort(),
    );
  }, 60_000);

  it('an invalid suite is refused before any run starts', async () => {
    const cwd = workspace();
    writeFileSync(join(cwd, 'single.corral.json'), JSON.stringify(linearCorral(['writer'])));
    writeFileSync(
      join(cwd, 'suite.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        briefs: [{ id: 'a', brief: 'x' }],
        variants: [
          { id: 'v', corral: 'single.corral.json' },
          { id: 'v', corral: 'missing.corral.json' },
        ],
      }),
    );
    const lines: string[] = [];
    expect(await runCli(['eval', 'suite.json', '--demo'], io(cwd, lines))).toBe(1);
    expect(lines.join('\n')).toMatch(/duplicate variant id v|missing\.corral\.json/);
    expect(existsSync(join(cwd, '.corral', 'corral.db'))).toBe(false);
  });
});

it('headless questions return needs_input and only a schema-bound answer continues the run', async () => {
  const question = {
    key: 'format',
    questions: [{ id: 'format', kind: 'text', prompt: 'Private format question' }],
  };
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: {
      start: async (_input, host) => {
        const settlement = (async () => {
          const answer = await host.invokeTool({ name: 'ask_user', args: question });
          if (!answer.ok || answer.result.status !== 'answered')
            return { outcome: 'cancelled' as const };
          const written = await host.invokeTool({ name: 'write_artifact', args: { text: 'Done' } });
          if (!written.ok) return { outcome: 'failed' as const };
          await host.invokeTool({
            name: 'submit_result',
            args: { artifactVersionIds: [written.result.artifactVersionId] },
          });
          return { outcome: 'succeeded' as const };
        })();
        return { cancel: async () => {}, waitForSettlement: () => settlement };
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  const definition = linearCorral(['writer']);
  definition.roles[0]!.allowedCollaborationTools.push('ask_user');
  const first = await executeOnce(transport, definition, 'mock', {
    signal: new AbortController().signal,
  });
  expect(first).toMatchObject({ status: 'needs_input', needsUser: true });
  expect((await transport.getSnapshot(first.runId)).projection.status).toBe('awaiting_user');
  const pending = first.pendingInput?.[0];
  expect(pending?.request.key).toBe('format');
  await transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'cancel_input',
    runId: first.runId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'fixture' },
  });
  await waitForProjection(transport, first.runId, (p) => p.status === 'cancelled');
  const second = await executeOnce(transport, definition, 'mock', {
    signal: new AbortController().signal,
    wallNow: () => Date.parse('2026-10-15T00:00:00Z'),
    answers: [
      {
        key: 'format',
        schemaHash: pending!.schemaHash,
        answers: [{ questionId: 'format', text: 'Table' }],
      },
    ],
  });
  expect(second).toMatchObject({ status: 'succeeded', needsUser: false, output: 'Done' });
});
