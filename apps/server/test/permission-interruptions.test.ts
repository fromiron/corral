import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandReport, type RunEvent, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { Coordinator } from '@corral/core';
import { openDatabase, SqliteCorralRepository, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { WorkspaceError, WorkspaceService } from '../src/files/service.ts';
import { HarnessService } from '../src/harness/service.ts';

const cases = [
  { setting: 'trusted worktree', approvals: 2, questions: 1, trust: 0, total: 3 },
  { setting: 'direct folder', approvals: 2, questions: 1, trust: 0, total: 3 },
  { setting: 'new project', approvals: 2, questions: 1, trust: 1, total: 4 },
] as const;

it.each(cases)(
  'counts every human wait for one repository report in a $setting',
  async (expected) => {
    const root = await mkdtemp(join(tmpdir(), 'corral-person-calls-'));
    const repo = join(root, 'project');
    const db = openDatabase(':memory:');
    const clock = new FakeClock();
    const ids = new SequentialIdFactory();
    const files = new WorkspaceService({
      db,
      clock,
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
    });
    const harnesses = new HarnessService({ db, clock, root: join(root, 'harness') });
    let detach = () => {};
    try {
      execFileSync('git', ['init', '-q', repo]);
      await writeFile(join(repo, 'README.md'), 'Sample project\n');
      execFileSync('git', ['add', '.'], { cwd: repo });
      execFileSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Sample'],
        { cwd: repo },
      );
      const sessions = new SqliteCorralRepository(db, {
        clock,
        newCorralId: () => ids.next('artifact'),
      });
      const created = await sessions.createSession({
        projectId: 'default',
        title: 'Repository report',
      });
      if (!created.ok) throw new Error(created.message);
      const { sessionId } = created.session;
      const waits: string[] = [];
      await files.bind('default', repo);
      if (expected.setting === 'new project') {
        expect(files.sessionFiles(sessionId)).toEqual({ mode: 'none', reason: 'untrusted' });
        try {
          await files.createWorktree(sessionId, 'default');
          throw new Error('untrusted worktree started');
        } catch (error) {
          if (!(error instanceof WorkspaceError) || error.code !== 'CAPABILITY_DENIED') throw error;
          waits.push('trust');
        }
      }
      await files.configure('default', { trusted: true });
      if (expected.setting !== 'direct folder') await files.createWorktree(sessionId, 'default');
      const definition = linearCorral(['writer']);
      definition.input = {
        brief: 'Report the current commit and working tree status. Ask which report format to use.',
        criteria: ['Return the report.'],
      };
      const role = definition.roles[0]!;
      role.allowedWorkTools.push('run_command');
      role.allowedCollaborationTools.push('ask_user');
      role.harness = harnesses.sessionDefault()!;
      const store = new SqliteRunStore(db);
      const agents = new ScriptedAgentAdapter({
        turns: 0,
        script: async (input, host) => {
          const harness = input.harness!;
          await host.reportHarness!({
            ok: true,
            snapshotHash: harness.snapshotHash,
            tools: harness.tools,
            diagnostics: [],
          });
          const outputs = [];
          for (const command of ['git rev-parse --short HEAD', 'git status --short']) {
            const result = await host.invokeTool({ name: 'run_command', args: { command } });
            if (!result.ok) throw new Error(result.error.message);
            const report = CommandReport.parse(result.result);
            expect(report.exitCode).toBe(0);
            outputs.push(report.output!.text.trim());
          }
          const answer = await host.invokeTool({
            name: 'ask_user',
            args: {
              key: 'format',
              questions: [{ id: 'format', kind: 'text', prompt: 'Which report format?' }],
            },
          });
          if (!answer.ok) throw new Error(answer.error.message);
          expect(answer.result.answers).toEqual([{ questionId: 'format', text: 'Plain text' }]);
          expect(outputs).toEqual([expect.stringMatching(/^[a-f0-9]+$/), '']);
          const artifact = await host.invokeTool({
            name: 'write_artifact',
            args: { text: outputs.join('\n') },
          });
          if (!artifact.ok) throw new Error(artifact.error.message);
          const submitted = await host.invokeTool({
            name: 'submit_result',
            args: { artifactVersionIds: [artifact.result.artifactVersionId] },
          });
          if (!submitted.ok) throw new Error(submitted.error.message);
          return { outcome: 'succeeded' };
        },
      });
      const coordinator = new Coordinator({
        clock,
        timers: clock,
        ids,
        store,
        files,
        harnesses,
        agents,
      });
      const { runId, receipt } = coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'report',
        sessionId,
        definition,
        mode: 'mock',
      });
      if (!runId) throw new Error(receipt.error?.message);
      const answer = (event: RunEvent) => {
        const common = {
          schemaVersion: '0.1' as const,
          commandId: 'answer_' + event.runSeq,
          runId,
          expectedControlRevision: coordinator.getSnapshot(runId).projection.controlRevision,
        };
        if (event.type === 'approval.requested') {
          waits.push('approval');
          expect(
            coordinator.submit({
              ...common,
              type: 'resolve_approval',
              payload: {
                approvalId: event.payload.approvalId,
                decision: 'approve',
                subjectVersionId: event.payload.subjectVersionIds[0]!,
              },
            }).status,
          ).toBe('applied');
        } else if (event.type === 'user_input.requested') {
          waits.push('question');
          const { requestId, executionId, attemptNo, schemaHash } = event.payload;
          expect(
            coordinator.submit({
              ...common,
              type: 'answer_user',
              payload: {
                requestId,
                executionId,
                attemptNo,
                schemaHash,
                answers: [{ questionId: 'format', text: 'Plain text' }],
              },
            }).status,
          ).toBe('applied');
        } else if (event.type === 'extension.ui_requested') waits.push('extension');
      };
      let responseError: unknown;
      detach = coordinator.subscribe(runId, 0, answer, (error) => {
        responseError = error;
      });
      await vi.waitFor(
        () => {
          if (responseError) throw responseError;
          const status = coordinator.getSnapshot(runId).projection.status;
          expect(TERMINAL_RUN_STATUSES.has(status)).toBe(true);
        },
        { timeout: 10000 },
      );
      expect(
        coordinator.getSnapshot(runId).projection.status,
        JSON.stringify(store.readEvents(runId, 0).slice(-10)),
      ).toBe('succeeded');
      expect(waits.filter((kind) => kind === 'approval')).toHaveLength(expected.approvals);
      expect(waits.filter((kind) => kind === 'question')).toHaveLength(expected.questions);
      expect(waits.filter((kind) => kind === 'trust')).toHaveLength(expected.trust);
      expect(waits).toHaveLength(expected.total);
    } finally {
      detach();
      await harnesses.dispose();
      await files.dispose();
      db.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  15000,
);
