import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_SKILLS,
  builtinPlaybooks,
  Coordinator,
  DEFAULT_GATES,
  InProcessTransport,
  planSessionCreate,
  waitForProjection,
} from '@corral/core';
import { bundledManifest, runtimeTarget } from '@corral/local-intelligence';
import { startCorralServer } from '@corral/server';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '@corral/server/testing';
import {
  openDatabase,
  openReadOnlyDatabase,
  SqliteCorralRepository,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeOnce } from '../src/exec.ts';
import { runCli, watchRun } from '../src/index.ts';

import { requireApproval } from './fixtures/approval.ts';

const choice = { modelProfile: 'model-a' };
const brief = 'Write a memo.';
const normalGates = DEFAULT_GATES['model.request'];
const draft = (fields: Partial<ReturnType<typeof builtinPlaybooks>[number]['content']>) => ({
  kind: 'draft' as const,
  content: { ...builtinPlaybooks()[0]!.content, ...fields },
});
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
  DEFAULT_GATES['model.request'] = normalGates;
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
  it('moves Studio discovery outside an attached project before it becomes a working folder', async () => {
    const cwd = workspace(),
      state = workspace(),
      alternate = workspace();
    vi.stubEnv('XDG_RUNTIME_DIR', state);
    vi.stubEnv('XDG_STATE_HOME', alternate);
    const server = await startCorralServer({
      workspace: cwd,
      staticDir: studioFixture(cwd),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      port: 0,
    });
    const id = readFileSync(join(cwd, '.corral-state', 'workspace-id'), 'utf8').trim();
    const first = join(state, 'corral', id, 'server-runtime.json'),
      second = join(alternate, 'corral', id, 'server-runtime.json');
    try {
      const login = await fetch(server.url + '/api/v1/session', {
        method: 'POST',
        headers: { origin: server.url, 'content-type': 'application/json' },
        body: JSON.stringify({
          token: new URLSearchParams(new URL(server.bootstrapUrl).hash.slice(1)).get('bootstrap'),
        }),
      });
      const headers = {
        origin: server.url,
        'content-type': 'application/json',
        cookie: login.headers.get('set-cookie')!.split(';')[0]!,
        'x-corral-csrf': login.headers.get('x-corral-csrf')!,
      };
      expect(existsSync(first)).toBe(true);
      const bound = await fetch(server.url + '/api/v1/projects/default/workspace', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: state }),
      });
      expect(bound.status).toBe(201);
      expect(existsSync(first)).toBe(false);
      expect(statSync(second).mode & 0o777).toBe(0o600);
      expect(
        await runCli(['exec', '--text', brief, '--demo', '--json'], {
          cwd,
          signal: new AbortController().signal,
          write: () => {},
        }),
      ).toBe(0);
      expect(server.coordinator.listRuns()).toHaveLength(1);
    } finally {
      await server.close();
      vi.unstubAllEnvs();
    }
    expect(existsSync(second)).toBe(false);
  });
  it('ignores a stale Studio record and refuses explicit nonloopback and foreign workspace links', async () => {
    const cwd = workspace(),
      second = workspace(),
      state = workspace(),
      lines: string[] = [];
    vi.stubEnv('XDG_RUNTIME_DIR', state);
    const server = await startCorralServer({
      workspace: cwd,
      staticDir: studioFixture(cwd),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      port: 0,
    });
    const id = readFileSync(join(cwd, '.corral-state', 'workspace-id'), 'utf8').trim();
    const record = join(state, 'corral', id, 'server-runtime.json');
    const saved = readFileSync(record, 'utf8');
    const run = (root: string, link?: string) =>
      runCli(['exec', '--text', brief, '--demo', '--json', ...(link ? ['--studio', link] : [])], {
        cwd: root,
        signal: new AbortController().signal,
        write: (line) => lines.push(line),
      });
    try {
      expect(await run(cwd, 'http://example.invalid/#bootstrap=private-value')).toBe(1);
      const other = await startCorralServer({
        workspace: second,
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        port: 0,
      });
      await other.close();
      expect(await run(second, server.bootstrapUrl)).toBe(1);
      expect(server.coordinator.listRuns()).toHaveLength(0);
      expect(lines.join(' ')).not.toContain('private-value');
      expect(lines.join(' ')).not.toContain(JSON.parse(saved).bootstrap);
    } finally {
      await server.close();
    }
    try {
      writeFileSync(record, saved, { mode: 0o600, flag: 'wx' });
      expect(await run(cwd)).toBe(0);
      expect(existsSync(record)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30000);
  it.each(['approval', 'question'] as const)(
    'attached exec leaves a live %s on the same Studio Run',
    async (kind) => {
      const cwd = workspace(),
        state = workspace();
      vi.stubEnv('XDG_RUNTIME_DIR', state);
      if (kind === 'approval') DEFAULT_GATES['model.request'] = requireApproval;
      const question = {
        key: 'format',
        questions: [{ id: 'format', kind: 'text', prompt: 'Choose a format' }],
      };
      const agents = new ScriptedAgentAdapter({
        turns: 1,
        script: async (_input, host) => {
          if (kind === 'question') await host.invokeTool({ name: 'ask_user', args: question });
          return null;
        },
      });
      const server = await startCorralServer({
        workspace: cwd,
        staticDir: studioFixture(cwd),
        agents,
        port: 0,
      });
      const id = readFileSync(join(cwd, '.corral-state', 'workspace-id'), 'utf8').trim();
      const record = join(state, 'corral', id, 'server-runtime.json');
      try {
        const child = spawn(
          process.execPath,
          [
            fileURLToPath(new URL('../src/main.ts', import.meta.url)),
            'exec',
            '--text',
            brief,
            '--demo',
            '--json',
            ...(kind === 'question' ? ['--studio', server.bootstrapUrl] : []),
          ],
          { cwd, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        const [[code], stdout, stderr] = await Promise.all([
          once(child, 'close'),
          text(child.stdout),
          text(child.stderr),
        ]);
        expect(code).toBe(3);
        const report = JSON.parse(stdout);
        expect(report).toMatchObject({
          status: kind === 'question' ? 'needs_input' : 'awaiting_user',
          runUrl: server.url + '/runs/' + report.runId,
        });
        expect(stdout + stderr).not.toContain(server.bootstrapUrl.split('#bootstrap=')[1]!);
        expect(statSync(record).mode & 0o777).toBe(0o600);
        const transport = new InProcessTransport(server.coordinator);
        const p = (await transport.getSnapshot(report.runId)).projection;
        expect(p.status).toBe('awaiting_user');
        expect(
          server.coordinator.listRuns().find((r) => r.runId === report.runId)?.sessionId,
        ).toBeTruthy();
        const approval = Object.values(p.approvals).find((a) => a.status === 'pending');
        const q = report.pendingInput?.[0];
        const cmd =
          kind === 'approval'
            ? {
                type: 'resolve_approval' as const,
                payload: {
                  approvalId: approval!.approvalId,
                  decision: 'approve' as const,
                  subjectVersionId: approval!.subjectVersionIds[0]!,
                },
              }
            : {
                type: 'answer_user' as const,
                payload: {
                  requestId: q.requestId,
                  attemptNo: q.attemptNo,
                  executionId: q.executionId,
                  schemaHash: q.schemaHash,
                  answers: [{ questionId: 'format', text: 'Table' }],
                },
              };
        expect(
          (
            await transport.sendCommand({
              ...cmd,
              schemaVersion: '0.1',
              runId: report.runId,
              commandId: 'answer',
              expectedControlRevision: p.controlRevision,
            })
          ).error,
        ).toBeUndefined();
        expect(
          (await waitForProjection(transport, report.runId, (p) => p.status === 'succeeded'))
            .status,
        ).toBe('succeeded');
      } finally {
        await server.close();
        vi.unstubAllEnvs();
      }
      expect(existsSync(record)).toBe(false);
    },
    60000,
  );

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
    DEFAULT_GATES['model.request'] = requireApproval;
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
      brief,
      choice,
      mode: 'mock',
    });
    if (!runId) throw new Error('expected run');
    const waiting = await waitForProjection(transport, runId, (p) => p.status === 'awaiting_user');
    const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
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
          [
            'run',
            '--text',
            brief,
            '--demo',
            '--port',
            new URL(owner.url).port,
            '--static',
            staticDir,
          ],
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

  it('runs a brief in mock mode to terminal and exports its history', async () => {
    const cwd = workspace();
    const output: string[] = [];
    const io = {
      cwd,
      write: (line: string) => output.push(line),
      signal: new AbortController().signal,
    };
    expect(
      await runCli(
        ['run', '--text', brief, '--demo', '--port', '0', '--static', studioFixture(cwd)],
        io,
      ),
    ).toBe(0);
    expect(output.some((line) => line.includes('succeeded'))).toBe(true);
    const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
    const run = new SqliteRunStore(db).listRuns()[0];
    expect(new SqliteRunStore(db).getRun(run!.runId)?.snapshot).toMatchObject({
      permissionMode: 'auto',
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
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL('./fixtures/approval-entry.ts', import.meta.url)),
          'run',
          '--text',
          brief,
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
      const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
      try {
        expect(new SqliteRunStore(db).listRuns().map((run) => run.status)).toEqual(['cancelled']);
      } finally {
        db.close();
      }
    },
    60_000,
  );

  it('reports invalid input without echoing a path or raw user input', async () => {
    const cwd = workspace();
    const path = join(cwd, 'private-file.json');
    writeFileSync(path, '{secret-user-body');
    const output: string[] = [];
    expect(
      await runCli(['eval', path, '--demo'], {
        cwd,
        write: (line) => output.push(line),
        signal: new AbortController().signal,
      }),
    ).toBe(1);
    expect(output.join('')).not.toContain(cwd);
    expect(output.join('')).not.toContain('secret-user-body');
  });

  it('terminal approval resolves the same approvalId without automatic approval', async () => {
    DEFAULT_GATES['model.request'] = requireApproval;
    const transport = runtime();
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_start',
      brief,
      choice,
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
      brief,
      choice,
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
        await runCli(['exec', ...flags, '--input', brief, '--demo', '--json'], io(cwd, output)),
      ).toBe(1);
      expect(output).toEqual([`Unknown option ${flags[0]}. See corral --help.`]);
    }
  });
  const io = (cwd: string, output: string[]) => ({
    cwd,
    write: (line: string) => output.push(line),
    signal: new AbortController().signal,
  });

  it.each(['exec', 'run'])(
    'uses the saved criteria with --session in standalone %s',
    async (command) => {
      const cwd = workspace();
      const sessionId = 'session_criteria';
      const criteria = ['Keep this specific acceptance criterion.'];
      mkdirSync(join(cwd, '.corral-state'));
      const file = join(cwd, '.corral-state', 'corral.db');
      const db = openDatabase(file);
      const clock = new FakeClock();
      try {
        new SqliteCorralRepository(db, { clock }).saveSession(
          planSessionCreate(
            { projectId: 'default', title: 'Saved criteria', criteria },
            { sessionId, now: clock.nowIso() },
          ),
        );
      } finally {
        db.close();
      }
      const args = command === 'run' ? ['--port', '0', '--static', studioFixture(cwd)] : ['--json'];
      const lines: string[] = [];
      expect(
        await runCli(
          [command, '--demo', '--text', brief, '--session', sessionId, ...args],
          io(cwd, lines),
        ),
      ).toBe(0);
      const reader = openReadOnlyDatabase(file);
      try {
        const runs = new SqliteRunStore(reader);
        expect(runs.listRuns()).toHaveLength(1);
        expect(runs.getRun(runs.listRuns()[0]!.runId)?.snapshot.input.criteria).toEqual(criteria);
      } finally {
        reader.close();
      }
    },
    30000,
  );

  it.each(['exec', 'run'])(
    'rejects an unknown --session before %s can start work',
    async (command) => {
      const cwd = workspace();
      const lines: string[] = [];
      const args = command === 'run' ? ['--port', '0', '--static', studioFixture(cwd)] : ['--json'];
      expect(
        await runCli(
          [command, '--demo', '--text', brief, '--session', 'session_missing', ...args],
          io(cwd, lines),
        ),
      ).toBe(1);
      const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
      try {
        expect(new SqliteRunStore(db).listRuns()).toEqual([]);
      } finally {
        db.close();
      }
    },
    30000,
  );

  it('writes exactly one JSON result when a standalone exec needs a decision', async () => {
    DEFAULT_GATES['model.request'] = requireApproval;
    const lines: string[] = [];
    expect(
      await runCli(['exec', '--text', brief, '--demo', '--json'], io(workspace(), lines)),
    ).toBe(3);
    expect(JSON.parse(lines.join('\n'))).toMatchObject({ status: 'cancelled', needsUser: true });
  });

  it('exec does not start a run after interruption', async () => {
    const transport = runtime();
    const start = vi.spyOn(transport, 'startRun');
    const controller = new AbortController();
    controller.abort();
    await expect(
      executeOnce(transport, { brief, choice }, 'mock', { signal: controller.signal }),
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
    const result = await executeOnce(transport, { brief, choice }, 'mock', {
      signal: controller.signal,
    });
    expect(result.status).toBe('cancelled');
    expect((await transport.getSnapshot(result.runId)).projection.status).toBe('cancelled');
  });

  function approvalProfile() {
    const profile = workspace();
    vi.stubEnv('CORRAL_CONFIG_DIR', profile);
    vi.stubEnv('XDG_RUNTIME_DIR', workspace());
    mkdirSync(join(profile, 'playbooks'));
    writeFileSync(
      join(profile, 'playbooks', 'approve-me.md'),
      [
        '---',
        'version: 1',
        'id: approve-me',
        'name: Review final text',
        'userApproval: true',
        '---',
        'Check the wording.',
      ].join('\n'),
    );
    return profile;
  }
  it('keeps the result in Studio when a met CLI goal still needs approval', async () => {
    const cwd = workspace();
    const profile = approvalProfile();
    const fake = fakeOpenAI({ configDir: profile, codexLogin: {} });
    fake.setResponses([
      fauxAssistantMessage('A complete note.'),
      fauxAssistantMessage(JSON.stringify({ verdict: 'met', summary: 'The note is complete.' })),
    ]);
    const server = await startCorralServer({
      workspace: cwd,
      port: 0,
      staticDir: studioFixture(cwd),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
    });
    try {
      const output: string[] = [];
      const exit = await runCli(
        ['exec', '--text', '/goal Produce a note', '--playbook', 'personal:approve-me', '--json'],
        io(cwd, output),
      );
      const result = JSON.parse(output.join('\n'));
      expect(result.goal.stopReason).toBe('met');
      expect(exit).toBe(3);
      expect(result.runUrl).toBe(server.url + '/runs/' + result.goal.latestResultRunId);
      const snapshot = server.coordinator.getRunSnapshot(result.goal.latestResultRunId)!;
      expect(server.coordinator.getWorkRequest(snapshot.requestId)?.phase).toBe(
        'awaiting_approval',
      );
    } finally {
      await server.close();
      vi.unstubAllEnvs();
    }
  }, 30000);

  it('run watches a pending result in Studio and stops it on interruption', async () => {
    const cwd = workspace();
    approvalProfile();
    const output: string[] = [];
    const controller = new AbortController();
    try {
      const exit = await runCli(
        [
          'run',
          '--text',
          brief,
          '--playbook',
          'personal:approve-me',
          '--demo',
          '--watch',
          '--port',
          '0',
          '--static',
          studioFixture(cwd),
        ],
        {
          cwd,
          signal: controller.signal,
          write(line) {
            output.push(line);
            if (line.includes('adopt or reject')) controller.abort();
          },
        },
      );
      expect(exit).toBe(130);
      const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
      try {
        const store = new SqliteRunStore(db);
        const run = store.getRun(store.listRuns()[0]!.runId)!;
        expect(store.getWorkRequest(run.snapshot.requestId)?.phase).toBe('cancelled');
      } finally {
        db.close();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30000);

  it.each([true, false])(
    'exec respects saved result approval with Studio attached=%s',
    async (attached) => {
      const cwd = workspace();
      approvalProfile();
      const server = attached
        ? await startCorralServer({
            workspace: cwd,
            staticDir: studioFixture(cwd),
            port: 0,
            agents: new ScriptedAgentAdapter({ turns: 1 }),
          })
        : null;
      try {
        const lines: string[] = [];
        const code = await runCli(
          ['exec', '--text', brief, '--demo', '--playbook', 'personal:approve-me', '--json'],
          io(cwd, lines),
        );
        expect(code, lines.join('\n')).toBe(3);
        const result = JSON.parse(lines.join('\n'));
        expect(result).toMatchObject({
          status: attached ? 'awaiting_approval' : 'cancelled',
          needsUser: true,
          humanRequests: 1,
          playbook: { scope: 'personal', id: 'approve-me' },
        });
        if (server) {
          expect(result.runUrl).toBe(server.url + '/runs/' + result.runId);
          expect(server.coordinator.getWorkRequest(result.requestId)).toMatchObject({
            phase: 'awaiting_approval',
            currentRunId: result.runId,
          });
        } else expect(result.runUrl).toBeUndefined();
      } finally {
        await server?.close();
        vi.unstubAllEnvs();
      }
    },
  );

  it('applies a built-in playbook to one request without creating a roster or a file', async () => {
    const cwd = workspace();
    const lines: string[] = [];
    expect(
      await runCli(
        ['exec', '--text', 'Fix the example', '--playbook', 'fix-bug', '--demo', '--json'],
        io(cwd, lines),
      ),
    ).toBe(0);
    const result = JSON.parse(lines.at(-1) ?? '{}');
    expect(result).toMatchObject({
      status: 'succeeded',
      executions: 1,
      playbook: { scope: 'builtin', id: 'fix-bug' },
    });
    expect(existsSync(join(cwd, '.corral', 'playbooks', 'fix-bug.md'))).toBe(false);
  });
  it('exec runs one request without Studio and reports the result as JSON', async () => {
    const cwd = workspace();
    mkdirSync(join(cwd, '.corral-state'), { recursive: true });
    const preferences = openDatabase(join(cwd, '.corral-state', 'corral.db'));
    try {
      preferences
        .prepare(
          "UPDATE personal_permission_setting SET permission_mode='accept_edits',permission_revision=1 WHERE id=1",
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
    expect(await runCli(['exec', '--text', brief, '--demo', '--json'], io(cwd, output))).toBe(0);
    expect(output.some((line) => line.includes('Building Studio'))).toBe(false);
    const result = JSON.parse(output.at(-1) ?? '{}');
    expect(result).toMatchObject({ status: 'succeeded', needsUser: false });
    expect(result.output).toContain('Simulated response from Assistant');
    expect(result.modelCalls).toBe(2);
    const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
    try {
      expect(new SqliteRunStore(db).getRun(result.runId)?.snapshot).toMatchObject({
        permissionMode: 'accept_edits',
        permissionModeSource: 'personal',
      });
    } finally {
      db.close();
    }
    expect(result.executions).toBe(1);
    expect(typeof result.wallMs).toBe('number');
  });

  it('exec never approves for a person: a run that needs a decision is cancelled with exit 3', async () => {
    const cwd = workspace();
    DEFAULT_GATES['model.request'] = requireApproval;
    const lines: string[] = [];
    expect(await runCli(['exec', '--text', brief, '--demo'], io(cwd, lines))).toBe(3);
    expect(lines.join('\n')).toContain('needs a person');
    const db = openReadOnlyDatabase(join(cwd, '.corral-state', 'corral.db'));
    const run = new SqliteRunStore(db).listRuns()[0];
    db.close();
    expect(run?.status).toBe('cancelled');
  });

  it('eval runs every variant on every brief and summarises calls, tokens and time', async () => {
    const cwd = workspace();
    writeFileSync(
      join(cwd, 'suite.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        briefs: [
          { id: 'compare', brief: 'Compare two databases.' },
          { id: 'explain', brief: 'Explain a cache.' },
        ],
        variants: [
          { id: 'single', choice },
          { id: 'parallel', choice, playbook: draft({ parallelInvestigation: true }) },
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
    ).toEqual(['single:compare', 'parallel:compare', 'single:explain', 'parallel:explain']);
    const parallel = report.summary.find((s: { variant: string }) => s.variant === 'parallel');
    const single = report.summary.find((s: { variant: string }) => s.variant === 'single');
    expect(parallel.succeeded).toBe(2);
    expect(parallel.meanModelCalls).toBeGreaterThan(single.meanModelCalls);
    expect(lines.join('\n')).toMatch(/\| single \|/);
    expect(lines.join('\n')).toMatch(/\| parallel \|/);
  });

  // harness-contract.md, "그 밖에 쓸 수 있는 스킬": a `corral eval` run uses only what its
  // selected playbook specifies, while an ordinary request gets the bundled library.
  it('eval variants keep exactly the skills they define while bundled packs are installed', async () => {
    const cwd = workspace();
    const [picked] = BUILTIN_SKILLS;
    if (!picked) throw new Error('no bundled skill');
    writeFileSync(
      join(cwd, 'suite.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        briefs: [{ id: 'answer', brief: 'Answer briefly.' }],
        variants: [
          { id: 'none', choice, playbook: draft({ skills: [] }) },
          {
            id: 'one',
            choice,
            playbook: draft({
              skills: [{ resourceHash: picked.resourceHash, entry: picked.entry }],
            }),
          },
        ],
      }),
    );
    await runCli(['eval', 'suite.json', '--demo', '--out', 'report.json'], io(cwd, []));
    const report = JSON.parse(readFileSync(join(cwd, 'report.json'), 'utf8'));
    const bound = (id: string) =>
      report.results.find((row: { variant: string }) => row.variant === id)?.skillEvidence.bound;
    expect(bound('none')).toEqual([]);
    expect(bound('one')).toEqual([picked.name]);
    const ordinary = await startCorralServer({
      workspace: cwd,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      port: 0,
    });
    try {
      const result = await executeOnce(
        new InProcessTransport(ordinary.coordinator),
        {
          brief,
          choice,
          playbook: draft({ skills: [{ resourceHash: picked.resourceHash, entry: picked.entry }] }),
        },
        'mock',
        { signal: new AbortController().signal },
      );
      expect(result.skillEvidence.bound).toEqual(
        [...new Set(BUILTIN_SKILLS.map((skill) => skill.name))].sort(),
      );
    } finally {
      await ordinary.close();
    }
  }, 60_000);

  it('an invalid suite is refused before any run starts', async () => {
    const cwd = workspace();
    writeFileSync(
      join(cwd, 'suite.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        briefs: [{ id: 'a', brief: 'x' }],
        variants: [
          { id: 'v', choice },
          { id: 'v', choice },
        ],
      }),
    );
    const lines: string[] = [];
    expect(await runCli(['eval', 'suite.json', '--demo'], io(cwd, lines))).toBe(1);
    expect(lines.join('\n')).toMatch(/duplicate variant id v/);
    expect(existsSync(join(cwd, '.corral-state', 'corral.db'))).toBe(false);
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
    agents: new ScriptedAgentAdapter({
      turns: 1,
      appendNotes: false,
      reply: () => 'Done',
      script: async (_input, host) => {
        const answer = await host.invokeTool({ name: 'ask_user', args: question });
        return answer.ok && answer.result.status === 'answered' ? null : { outcome: 'cancelled' };
      },
    }),
  });
  const transport = new InProcessTransport(coordinator);
  const first = await executeOnce(transport, { brief, choice }, 'mock', {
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
  const second = await executeOnce(transport, { brief, choice }, 'mock', {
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
