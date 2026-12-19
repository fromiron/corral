import { emptyProjection, InMemoryRunStore } from '@corral/core';
import { runSnapshot } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../workbench/runResult.ts';
import { DemoWorkspace } from './workspace.ts';

const cancellation = { aborted: false, onCancel: () => () => {} };

function workspace() {
  const store = new InMemoryRunStore();
  const projection = { ...emptyProjection('run_1'), status: 'running' as const };
  store.insertRun({
    runId: 'run_1',
    sessionId: 'session_1',
    projection,
    snapshot: runSnapshot({ criteriaVersionId: 'crit_1', startedAt: '2026-01-01T00:00:00.000Z' }),
  });
  const demo = new DemoWorkspace(store);
  demo.bind('default', 'demo://example-repo');
  demo.createWorktree('session_1', 'default');
  let calls = 0;
  const call = (name: 'list_files' | 'read_file' | 'write_file', args: Record<string, unknown>) =>
    demo.execute(
      { name, args, runId: 'run_1', executionId: 'exec_1', toolCallId: `tool_${++calls}` },
      cancellation,
    );
  return { call, demo, projection, store };
}

describe('the demo file broker', () => {
  it('call review compares only its own write, even after another call edits the same or a different file', async () => {
    const { demo, call } = workspace();
    await call('write_file', { path: 'kept.txt', text: 'first' });
    await call('write_file', { path: 'kept.txt', text: 'second' });
    await call('write_file', { path: 'other.txt', text: 'unrelated' });
    const scope = { kind: 'call' as const, runId: 'run_1', toolCallId: 'tool_1' };
    const changes = demo.changes('session_1', scope);
    expect(changes.callEvidence).toEqual({ kind: 'file_operation', paths: ['kept.txt'] });
    expect(changes.files.map((f) => f.path)).toEqual(['kept.txt']);
    expect(demo.fileVersions('session_1', changes.from!, changes.to!, 'kept.txt').after).toEqual({
      kind: 'text',
      text: 'first',
    });
    expect(demo.changes('session_1', { ...scope, runId: 'other' }).files).toEqual([]);
  });

  it('list_files with a folder that names the root lists the root; other paths keep their refusals', async () => {
    const { call } = workspace();
    const whole = await call('list_files', {});
    expect((whole.files as unknown[]).length).toBeGreaterThan(0);
    for (const path of ['.', './', '']) expect(await call('list_files', { path })).toEqual(whole);
    await expect(call('list_files', { path: '..' })).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
    });
    await expect(call('list_files', { path: '/etc' })).rejects.toMatchObject({
      code: 'SCHEMA_INVALID',
    });
    for (const path of ['.git', '.corral'])
      await expect(call('list_files', { path })).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
    await expect(call('read_file', { path: '.' })).rejects.toMatchObject({
      code: 'SCHEMA_INVALID',
      message: 'the path names no file',
    });
  });
});

describe('the demo result of a run', () => {
  function finishedRun() {
    const { call, demo, projection, store } = workspace();
    const startTree = demo.runStarting('session_1');
    if (!startTree) throw new Error('Missing starting workspace snapshot');
    demo.runStarted('run_1', 'session_1', startTree);
    const write = async (path: string, content: string) => {
      await call('read_file', { path }).catch(() => null);
      return call('write_file', { path, text: content });
    };
    const end = () => {
      store.saveProjection('run_1', { ...projection, status: 'succeeded' });
      demo.runEnded('run_1');
    };
    const original = (path: string) =>
      demo.readFile({ kind: 'project', id: 'default' }, path).content;
    return { demo, write, end, original };
  }

  it('keeps the first simulated failure in its own result after a later edit', async () => {
    const { demo, write, end } = finishedRun();
    const check = {
      runId: 'run_1',
      commandId: 'demo-login',
      executionId: 'verification',
      attemptNo: 1,
      effectId: 'effect',
      selection: demo.projectChecks('session_1', ['demo-login']),
    };
    const plan = await demo.planCheck(check);
    const result = await demo.runCheck(check, plan, null, cancellation);
    end();
    await write('src/logout.ts', 'edited');
    expect(demo.verifications('session_1')[0]?.stale).toBe(true);
    const bundle = demo.runResultBundle('session_1', 'run_1');
    expect(bundle.checks).toMatchObject([
      {
        verificationId: result.verificationId,
        verdict: 'fail',
        matchesFinalTree: true,
        tree: plan.tree,
      },
    ]);
    expect(bundle.verdict?.checks).toMatchObject({
      kind: 'evaluated',
      passed: 0,
      evaluatedTotal: 1,
    });
  });

  it('reads what the run changed, applies the whole copy to the folder and reverts it', async () => {
    const { demo, write, end, original } = finishedRun();
    expect(() => demo.runResultBundle('session_1', 'run_1')).toThrow(
      expect.objectContaining({ code: 'RUN_ALREADY_ACTIVE' }),
    );
    await write('src/version.ts', "export const VERSION = '1.4.0';\n");
    await write('notes/1.4.md', '# 1.4\n');
    end();
    const bundle = demo.runResultBundle('session_1', 'run_1');
    expect(bundle).toMatchObject({ status: 'succeeded', source: 'worktree', integrations: [] });
    expect(bundle.changes.kind === 'snapshot' && bundle.changes.files.map((f) => f.path)).toEqual([
      'notes/1.4.md',
      'src/version.ts',
    ]);
    expect(bundle.sessionReview).toEqual({ check: null, integration: null, pullRequest: null });
    const plan = demo.wholeCopyPlan('session_1', 'run_1');
    expect(plan.files.map((f) => [f.path, f.outcome, f.origins])).toEqual(
      ['notes/1.4.md', 'src/version.ts'].map((path) => [
        path,
        'apply',
        [{ kind: 'run', sessionId: 'session_1', runId: 'run_1', relation: 'selected' }],
      ]),
    );
    const command = applyCommand(plan, 'op_1');
    const receipt = demo.applyWholeCopy('session_1', command);
    expect(receipt).toMatchObject({ operationId: 'op_1', state: 'applied' });
    expect(original('src/version.ts')).toEqual({
      kind: 'text',
      text: "export const VERSION = '1.4.0';\n",
    });
    expect(demo.applyWholeCopy('session_1', command)).toEqual(receipt);
    expect(demo.runIntegration('session_1', 'op_1')).toEqual(receipt);
    expect(demo.integrations('session_1')).toEqual([
      expect.objectContaining({ integrationId: 'op_1', runId: 'run_1', state: 'applied' }),
    ]);
    expect(demo.runResultBundle('session_1', 'run_1').integrations).toEqual([
      { operationId: 'op_1', runId: 'run_1', state: 'applied', revert: null },
    ]);
    expect(() =>
      demo.applyWholeCopy(
        'session_1',
        applyCommand(demo.wholeCopyPlan('session_1', 'run_1'), 'op_2'),
      ),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', reason: 'nothing_to_apply' }));
    expect(demo.runIntegrationRevert('session_1', 'op_1')).toBeNull();
    const reverted = demo.revertRunIntegration('session_1', 'op_1');
    expect(reverted.state).toBe('reverted');
    expect(demo.runIntegrationRevert('session_1', 'op_1')).toEqual(reverted);
    expect(demo.runResultBundle('session_1', 'run_1').integrations).toEqual([
      { operationId: 'op_1', runId: 'run_1', state: 'applied', revert: { state: 'reverted' } },
    ]);
    expect(original('src/version.ts')).toEqual({
      kind: 'text',
      text: "export const VERSION = '1.3.0';\n",
    });
    expect(() => original('notes/1.4.md')).toThrow();
  });

  it('refuses a plan the copy no longer matches, as the server does', async () => {
    const { demo, write, end } = finishedRun();
    await write('src/version.ts', "export const VERSION = '1.4.0';\n");
    end();
    const stale = applyCommand(demo.wholeCopyPlan('session_1', 'run_1'), 'op_1');
    await write('README.md', '# Changed after the plan was read\n');
    expect(() => demo.applyWholeCopy('session_1', stale)).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT', reason: 'copy_changed' }),
    );
    demo.removeWorktree('session_1');
    expect(() => demo.wholeCopyPlan('session_1', 'run_1')).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT', reason: 'copy_changed' }),
    );
    expect(() => demo.runIntegration('session_1', 'op_missing')).toThrow(
      expect.objectContaining({ code: 'TARGET_NOT_FOUND' }),
    );
  });
});
