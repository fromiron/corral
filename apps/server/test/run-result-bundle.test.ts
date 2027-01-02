import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessApi, RestCorralRepository, TerminalsApi, WorkspacesApi } from '@corral/client';
import {
  type AgentHost,
  type AgentStartInput,
  canonicalJson,
  type ReportClaimsArgs,
  type VerificationOwner,
  VerificationReport,
  VisualCompareBlock,
  type WorkspaceStatus,
} from '@corral/contracts';
import { usageTotals } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { PNG } from 'pngjs';
import { afterEach, expect, it, vi } from 'vitest';
import { skippedRunChecks } from '../src/background-checks/queue-read.ts';
import * as repositoryGit from '../src/files/git.ts';
import { ResultBundles } from '../src/files/run-result-bundle.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';
import * as preflight from '../src/preview/preflight.ts';
import * as browser from '../src/proof-brief/browser.ts';
import { PrBlockInputs } from '../src/pull-requests/block-inputs.ts';
import { recordedRuns } from '../src/pull-requests/evidence.ts';
import { writeWorkspace } from './fixtures/frozen-workspace.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

const io: {
  beforeMutation?: (to: string) => Promise<void>;
  beforeConsent?: (signal: AbortSignal) => Promise<void>;
} = {};

vi.setConfig({ testTimeout: 45000, hookTimeout: 45000 });

const RUN_WAIT = { timeout: 10_000 };
const MULTI_CHECK_WAIT = { timeout: 30_000 };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  io.beforeMutation = undefined;
  io.beforeConsent = undefined;
  for (const close of cleanups.splice(0).reverse()) await close();
});

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const stamp = '2026-12-01T00:00:00.000Z';
const token = 'result-bundle-test-0123456789abcdef';

async function setup(
  worktree = true,
  files: Record<string, string> = {},
  shared = false,
  reviewGuideModel?: NonNullable<Parameters<typeof startCorralServer>[0]['reviewGuideModel']>,
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-result-bundle-'));
  const original = join(root, 'original');
  const workspace = join(root, 'workspace');
  const copies = join(root, 'copies');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd: original },
    );
  mkdirSync(original);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(original, 'base.txt'), 'initial\n');
  for (const [path, contents] of Object.entries(files))
    writeFileSync(join(original, path), contents);
  git('add', '.');
  git('commit', '-qm', 'base');
  let during: (host: AgentHost, input: AgentStartInput) => Promise<unknown> | void = () => {};
  let finalText = 'finished';
  const clock = new FakeClock(stamp);
  const server = await startCorralServer({
    workspace,
    worktreeRoot: copies,
    proofAuthDirectory: join(root, 'private-auth'),
    bootstrapToken: token,
    allowSharedDevelopment: shared,
    ...(reviewGuideModel && { reviewGuideModel }),
    ...{
      integrationIo: {
        beforeMutation: (path: string) => io.beforeMutation?.(path),
        beforeConsent: (signal: AbortSignal) => io.beforeConsent?.(signal),
      },
    },
    port: 0,
    clock,
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      script: async (_input, host) => {
        const permit = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(permit.modelCallId);
        await during(host, _input);
        await host.observe({
          kind: 'model_completed',
          modelCallId: permit.modelCallId,
          text: finalText,
          usage: { inputTokens: null, outputTokens: 1 },
        });
        return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
      },
    }),
  });
  const db = openDatabase(join(workspace, '.corral-state', 'corral.db'));
  cleanups.push(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert(login.ok);
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', login.headers.get('set-cookie')!.split(';')[0]!);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf')!);
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const ws = new WorkspacesApi(options);
  const repo = new RestCorralRepository(options);
  const harness = new HarnessApi(options);
  await ws.bind('default', original);
  const session = await repo.createSession({ projectId: 'default', title: 'Result' });
  assert(session.ok);
  const sessionId = session.session.sessionId;
  const view = worktree ? await ws.createWorktree(sessionId) : null;
  const copy = view ? join(copies, view.bindingId, sessionId) : original;
  const api = `${server.url}/api/v1`;
  const base = `${api}/sessions/${sessionId}`;
  const post = (url: string, body: unknown, signal?: AbortSignal) =>
    call(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  const get = (path: string) => call(base + path);
  let serial = 0;
  const start = (action: typeof during = () => {}, forSession = sessionId) => {
    during = action;
    return post(`${api}/runs`, {
      schemaVersion: '0.1',
      commandId: `cmd_result_${++serial}`,
      sessionId: forSession,
      brief: `private request ${serial}`,
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
      permissionMode: 'auto',
    });
  };
  const finishRun = async (
    edits: Record<string, string> | ((host: AgentHost) => Promise<unknown> | void) = {},
    reply = 'finished',
  ) => {
    finalText = reply;
    const response = await start((host) => {
      if (typeof edits === 'function') return edits(host);
      for (const [path, contents] of Object.entries(edits))
        writeFileSync(join(copy, path), contents);
    });
    expect(response.status).toBe(201);
    const { runId } = (await response.json()) as { runId: string };
    await vi.waitFor(
      () => expect(server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
      { timeout: 10_000 },
    );
    if (worktree)
      await vi.waitFor(
        async () =>
          expect(await ws.runSnapshots(sessionId)).toContainEqual({
            runId,
            phase: 'end',
            tree: expect.any(String),
          }),
        { timeout: 10_000 },
      );
    return runId;
  };
  const command = async (runId: string, operationId = 'apply_result') => {
    const response = await get(`/integration-plan?runId=${runId}`);
    expect(response.status).toBe(200);
    const { scope, target, copyTree, originalsHash, planDigest } = await response.json();
    return { operationId, scope, target, copyTree, originalsHash, planDigest };
  };
  const count = (
    table:
      | 'review_decisions'
      | 'integrations'
      | 'run_public_proofs'
      | 'verifications'
      | 'proof_captures'
      | 'file_checkpoints',
  ) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    root,
    workspace,
    original,
    copy,
    db,
    ws,
    repo,
    harness,
    sessionId,
    server,
    clock,
    async reopen() {
      await server.close();
      const service = await startCorralServer({
        workspace,
        worktreeRoot: copies,
        bootstrapToken: token,
        port: 0,
        clock: new FakeClock(stamp),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
      });
      cleanups.push(() => service.close());
      const login = await fetch(service.url + '/api/v1/session', {
        method: 'POST',
        headers: { origin: service.url, 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      return (path: string, data?: unknown) =>
        fetch(service.url + '/api/v1/sessions/' + sessionId + path, {
          method: data === undefined ? 'GET' : 'POST',
          headers: {
            origin: service.url,
            'content-type': 'application/json',
            cookie: login.headers.get('set-cookie')!.split(';')[0]!,
            'x-corral-csrf': login.headers.get('x-corral-csrf')!,
          },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        });
    },
    call,
    get,
    post,
    base,
    api,
    start,
    finishRun,
    duringRun: (fn: typeof during) => {
      during = fn;
    },
    command,
    count,
    bundle: (run: string) => get(`/runs/${run}/result-bundle`),
    preview: (run: string) => get(`/integration-plan?runId=${run}`),
    apply: (body: unknown, signal?: AbortSignal) => post(`${base}/integrations`, body, signal),
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

it('keeps the matching final answer explanation local and out of the public proof', async () => {
  const s = await setup(true, {}, true);
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      ...(runId ? { runId } : {}),
    });
  const summary = 'Updated the retry delay. Slow connections get another second to respond.';
  const first = await s.finishRun(
    { 'base.txt': '1500\n' },
    summary + '\n\nDetails in /home/someone/local-only.txt',
  );
  expect((await read()).details?.presentation?.explanation).toBe(summary);
  expect((await read(first)).details?.presentation?.explanation).toBe(summary);
  expect(
    JSON.stringify(await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true })),
  ).not.toContain(summary);
  await vi.waitFor(() => expect(s.count('run_public_proofs')).toBe(1), RUN_WAIT);
  expect(
    JSON.stringify(s.db.prepare('SELECT proof_json FROM run_public_proofs').all()),
  ).not.toContain(summary);
  writeFileSync(join(s.copy, 'base.txt'), '3000\n');
  expect((await read()).details?.presentation?.explanation).toBeUndefined();
  const second = await s.finishRun({ 'base.txt': '5000\n' }, 'Updated the second delay.');
  expect((await read()).details?.presentation?.explanation).toBeUndefined();
  expect((await read(second)).details?.presentation?.explanation).toBe('Updated the second delay.');
});

it('keeps the change and effect from a short final list and drops sensitive or incomplete summaries', async () => {
  const s = await setup(true, {}, true);
  const explain = async (reply: string) => {
    const runId = await s.finishRun({ 'base.txt': String(reply.length) + '\n' }, reply);
    const brief = await s.ws.proofBrief(s.sessionId, 'ko', {
      readOnly: true,
      includeDetails: true,
      runId,
    });
    return brief.details?.presentation?.explanation;
  };
  expect(
    await explain(
      '## 변경 사항\n- 재시도 대기 시간을 **늘렸습니다**.\n- 응답을 1초 더 기다립니다.\n- 단위 검사를 통과했습니다.',
    ),
  ).toBe('재시도 대기 시간을 늘렸습니다. 응답을 1초 더 기다립니다.');
  expect(
    await explain('Updated the retry delay.\nSlow connections get another second to respond.'),
  ).toBe('Updated the retry delay. Slow connections get another second to respond.');
  expect(
    await explain('목록 화면을 개선했습니다.\n\n관리자 권한을 모든 사용자로 변경했습니다.'),
  ).toBe('목록 화면을 개선했습니다. 관리자 권한을 모든 사용자로 변경했습니다.');
  expect(await explain('Updated the order list.\n\nAdded a new database column.')).toBe(
    'Updated the order list. Added a new database column.',
  );
  expect(
    await explain(
      '목록 화면을 개선했습니다.\n\n- 간격을 조정했습니다.\n- 관리자 권한을 모든 사용자로 변경했습니다.',
    ),
  ).toBe('목록 화면을 개선했습니다. 관리자 권한을 모든 사용자로 변경했습니다.');
  for (const message of [
    'Fixed the login error. Users no longer lose their session.',
    '배송비 계산 오류를 수정했습니다. 5만 원 이상이면 배송비가 붙지 않습니다.',
    'Updated the free shipping rule. Orders >= $50 qualify.',
  ])
    expect.soft(await explain(message)).toBe(message);
  expect(await explain('Updated /home/someone/local.txt for retry timing.')).toBeUndefined();
  expect(await explain('Updated the retry delay.\n\nThe verification failed.')).toBeUndefined();
  expect(await explain('Updated the retry delay.\n\n검사를 실행하지 못했습니다.')).toBeUndefined();
  expect(
    await explain('재시도 대기 시간을 늘렸습니다.\n\n모바일에서는 동작하지 않습니다.'),
  ).toBeUndefined();
  expect(
    await explain('주문 조회 쿼리를 개선했습니다.\n\n배포 전에 `npm run db:migrate`를 실행하세요.'),
  ).toBeUndefined();
  expect(await explain('Updated the tax calculation. I assumed a flat rate.')).toBeUndefined();
  expect(await explain('Updated the retry delay. <img src="service">')).toBeUndefined();
});

function routingDiagram(path: string) {
  return [
    '```corral-visual',
    JSON.stringify({
      kind: 'diagram_diff',
      title: 'Final route',
      view: 'flow',
      provenance: { kind: 'agent_summary' },
      nodes: [{ nodeId: 'route', label: 'Dispatch', change: 'added' }],
      edges: [],
      fileBindings: [{ nodeId: 'route', path, side: 'head', line: 1 }],
    }),
    '```',
  ].join('\n');
}

it('keeps a completed edit through unchanged questions only while every intervening run is confirmed', async () => {
  const s = await setup(true, {}, true);
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      ...(runId ? { runId } : {}),
    });
  const explanation = 'Updated the route for local deliveries.';
  const first = await s.finishRun(
    { 'route.ts': 'dispatch()\n' },
    explanation + '\n\n' + routingDiagram('route.ts'),
  );
  s.db
    .prepare(
      "UPDATE runs SET projection_json=json_set(projection_json,'$.usage.external',json(?)) WHERE id=?",
    )
    .run(
      JSON.stringify({
        kind: 'external_acp',
        usageId: 'external_edit',
        attemptNo: 1,
        unobserved: ['model_request_payload', 'provider_cost', 'per_call_permits'],
        inputTokens: null,
        outputTokens: null,
      }),
      first,
    );
  const question = await s.finishRun({}, 'The route handles local deliveries.');
  for (let i = 0; i < 8; i++) await s.finishRun({}, 'No further route changes.');
  const latest = await s.finishRun({}, 'There are two zones.');
  const whole = await read();
  expect(whole.details?.presentation).toMatchObject({
    run: { runId: first, matches: true },
    explanation,
    provisional: false,
  });
  expect(whole.details?.presentation?.combined).toBeUndefined();
  expect(whole.extraBlocks).toMatchObject([{ kind: 'diagram_diff', title: 'Final route' }]);
  expect.soft(whole.externalTurns).toMatchObject([{ executionId: 'external_edit' }]);
  const answer = await read(latest);
  expect(answer.externalTurns).toEqual([]);
  expect(answer.details?.files).toEqual([]);
  expect(answer.extraBlocks).toEqual([]);
  expect(answer.details?.presentation?.explanation).toBeUndefined();
  s.db
    .prepare(
      "UPDATE runs SET status='failed', projection_json=json_set(projection_json,'$.status','failed') WHERE id=?",
    )
    .run(latest);
  const failed = await read();
  expect.soft(failed.details?.presentation?.run).toMatchObject({ runId: latest, status: 'failed' });
  expect.soft(failed.details?.presentation?.explanation).toBeUndefined();
  s.db
    .prepare(
      "UPDATE runs SET status='succeeded', projection_json=json_set(projection_json,'$.status','succeeded') WHERE id=?",
    )
    .run(latest);
  s.db.prepare('UPDATE result_run_targets SET owner_unconfirmed=1 WHERE run_id=?').run(question);
  const uncertain = await read();
  expect(uncertain.extraBlocks).toEqual([]);
  expect(uncertain.details?.presentation?.explanation).toBeUndefined();
  expect(uncertain.details?.presentation?.run?.matches).toBe(false);
  s.db.prepare('UPDATE result_run_targets SET owner_unconfirmed=0 WHERE run_id=?').run(question);
  execFileSync('git', ['update-ref', '-d', `refs/corral/${s.sessionId}/runs/${question}/start`], {
    cwd: s.copy,
  });
  expect((await read()).extraBlocks).toEqual([]);
});

it('separates the final combined Brief from an earlier run and never substitutes the latest tree', async () => {
  const s = await setup(true, {}, true);
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      ...(runId ? { runId } : {}),
    });
  const first = await s.finishRun({ 'base.txt': 'first\n' }, routingDiagram('base.txt'));
  const live = await read();
  const result = await s.ws.runResultBundle?.(s.sessionId, first, { scope: 'run' });
  expect(live.details?.target).toEqual(result?.target);
  expect(live.details?.worktree).toEqual(await s.ws.worktree(s.sessionId));
  expect(live.details?.presentation?.run).toMatchObject({ runId: first, matches: true });
  const pinned = await read(first);
  expect(pinned.details?.target).toBeUndefined();
  expect(pinned.details?.worktree).toBeUndefined();
  expect(pinned.details?.presentation).toMatchObject({
    provisional: false,
    run: { runId: first, matches: true },
    excerpts: [{ path: 'base.txt', before: [{ text: 'initial' }], after: [{ text: 'first' }] }],
  });
  const second = await s.finishRun(
    { 'base.txt': 'merged\n', 'feature.ts': 'enabled()\n' },
    routingDiagram('feature.ts'),
  );
  const recorded = await read(second);
  expect(recorded.extraBlocks).toMatchObject([
    { kind: 'diagram_diff', fileBindings: [{ path: 'feature.ts' }] },
  ]);
  await vi.waitFor(() => expect(s.count('run_public_proofs')).toBe(2), RUN_WAIT);
  const proof = s.db
    .prepare('SELECT proof_json FROM run_public_proofs WHERE run_id=? ORDER BY id DESC LIMIT 1')
    .pluck()
    .get(second) as string;
  expect(JSON.parse(proof)).toMatchObject({
    baseTree: pinned.baseTree,
    headTree: recorded.headTree,
    extraBlocks: [],
  });
  const combined = await read();
  expect(combined.extraBlocks).toEqual([]);
  expect(combined.details?.presentation?.combined).toBe(true);
  expect(combined.details?.presentation?.recentEdits).toEqual([
    { runId: second, number: 2 },
    { runId: first, number: 1 },
  ]);
  expect(pinned.details?.presentation?.recentEdits).toBeUndefined();
  expect(combined.details?.presentation?.run).toMatchObject({ runId: second, matches: false });
  expect(combined.details?.files?.map((file) => file.path)).toEqual(['base.txt', 'feature.ts']);
  expect(combined.details?.presentation?.excerpts).toContainEqual(
    expect.objectContaining({
      path: 'base.txt',
      before: [{ line: 1, text: 'initial' }],
      after: [{ line: 1, text: 'merged' }],
    }),
  );
  const past = await read(first);
  expect(past.extraBlocks).toMatchObject([
    { kind: 'diagram_diff', fileBindings: [{ path: 'base.txt' }] },
  ]);
  expect(past.headTree).toBe(pinned.headTree);
  expect(past.details?.presentation).toEqual(pinned.details?.presentation);
  expect(recorded.details?.presentation?.run?.matches).toBe(true);
  await expect(read('run_does_not_exist')).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
  writeFileSync(join(s.copy, 'base.txt'), 'initial\n');
  expect((await read()).details?.files?.map((file) => file.path)).toEqual(['feature.ts']);
});

it('numbers recent Brief edits like the Studio run list across a side question', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'base.txt': 'first\n' });
  s.duringRun(() => {});
  const aside = await s.post(s.api + '/runs/explain', {
    commandId: 'cmd_side_question',
    sessionId: s.sessionId,
    question: 'What changed?',
    modelProfile: 'model-a',
    mode: 'mock',
    aside: true,
  });
  expect(aside.status).toBe(201);
  const { runId } = await aside.json();
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    RUN_WAIT,
  );
  const second = await s.finishRun({ 'base.txt': 'second\n' });
  const runs = (await (await s.call(s.api + '/runs')).json()) as { runId: string }[];
  expect(runs.map((run) => run.runId)).toEqual([second, first]);
  const brief = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true });
  expect(brief.details?.presentation?.recentEdits).toEqual([
    { runId: second, number: 2 },
    { runId: first, number: 1 },
  ]);
});

it('omits recent Brief links when the original or either snapshot is already unavailable', async () => {
  const s = await setup();
  const missingStart = await s.finishRun({ 'base.txt': 'first\n' });
  const wrongEnd = await s.finishRun({ 'base.txt': 'second\n' });
  const replaced = await s.finishRun({ 'base.txt': 'third\n' });
  const latest = await s.finishRun({ 'base.txt': 'fourth\n' });
  s.db.prepare("DELETE FROM run_snapshots WHERE run_id=? AND phase='start'").run(missingStart);
  s.db
    .prepare("UPDATE run_snapshots SET tree=? WHERE run_id=? AND phase='end'")
    .run('a'.repeat(40), wrongEnd);
  s.db
    .prepare('UPDATE result_run_targets SET original_id=? WHERE run_id=?')
    .run('b'.repeat(64), replaced);
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  for (const runId of [missingStart, wrongEnd, replaced])
    await expect(read(runId)).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
  expect((await read()).details?.presentation?.recentEdits).toEqual([{ runId: latest, number: 4 }]);
});

it('keeps managed Brief sources bound to the exact pinned edit across same-size rewrites and lost start refs', async () => {
  const s = await setup(true, {}, true);
  const path = 'base.txt';
  const runId = await s.finishRun(async (host) => {
    await host.invokeTool({ name: 'read_file', args: { path } });
    await host.invokeTool({ name: 'write_file', args: { path, text: 'updated\n' } });
  }, routingDiagram(path));
  const read = () => s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true });
  const pinned = await read();
  expect(pinned.details).toMatchObject({
    files: [{ path, provenance: 'managed_agent' }],
    presentation: {
      run: { runId, matches: true },
      excerpts: [{ path, before: [{ text: 'initial' }], after: [{ text: 'updated' }] }],
      sources: [{ path, side: 'head', line: 1, text: 'updated' }],
    },
  });
  writeFileSync(join(s.copy, path), 'outside\n');
  const dirty = await read();
  expect(dirty.details).toMatchObject({
    workingHead: pinned.details?.workingHead,
    files: [{ path, provenance: 'mixed' }],
    presentation: {
      run: { runId, matches: false },
      excerpts: [{ path, after: [{ text: 'outside' }] }],
      sources: [],
    },
  });
  expect(dirty.extraBlocks).toEqual([]);
  writeFileSync(join(s.copy, path), 'updated\n');
  const start = `refs/corral/${s.sessionId}/runs/${runId}/start`;
  execFileSync('git', ['update-ref', start, pinned.headTree], { cwd: s.copy });
  const moved = await read();
  expect(moved.headTree).toBe(pinned.headTree);
  expect(moved.details?.presentation).toMatchObject({ run: { matches: false }, sources: [] });
  expect(moved.details?.target).toBeUndefined();
  execFileSync('git', ['update-ref', '-d', start], { cwd: s.copy });
  await expect(
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId }),
  ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
});

it('keeps redacted source links on the right path when another Brief excerpt exceeds its limit', async () => {
  const s = await setup(true, {}, true);
  const path = 'route [one].ts';
  const runId = await s.finishRun(
    {
      [path]: '{"password":"synthetic private field"}\n',
      'other.ts': 'export const other = true;\n',
      'large.ts': 'x'.repeat(260 * 1024),
    },
    routingDiagram(path),
  );
  for (const options of [{}, { runId }]) {
    const brief = await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      ...options,
    });
    expect(brief.details?.presentation?.sources).toEqual([
      { path, side: 'head', line: 1, text: expect.stringContaining('credential redacted') },
    ]);
    expect(brief.details?.presentation?.excerpts.map((entry) => entry.path)).toEqual([
      'other.ts',
      path,
    ]);
    expect(JSON.stringify(brief)).not.toContain('synthetic private field');
  }
});

function seedCheck(
  s: Fixture,
  id: string,
  tree: string,
  owner: VerificationOwner,
  endedAt: string | null = stamp,
  change: Partial<
    Pick<
      VerificationReport,
      'configRevision' | 'fingerprint' | 'state' | 'verdict' | 'exitCode' | 'reason' | 'startedAt'
    >
  > = {},
) {
  const report = VerificationReport.parse({
    verificationId: id,
    owner,
    sessionId: s.sessionId,
    commandId: 'unit',
    configRevision: 1,
    fingerprint: hash('unit'),
    tree,
    state: endedAt ? 'completed' : 'running',
    verdict: endedAt ? 'pass' : 'not_evaluated',
    exitCode: endedAt ? 0 : null,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    durationMs: 12,
    startedAt: stamp,
    endedAt,
    output: {
      text: 'private check output',
      bytes: 20,
      hash: hash('private check output'),
      truncated: false,
    },
    ...change,
  });
  s.db
    .prepare(`INSERT INTO verifications (id,session_id,command_id,command_json,tree,exit_code,timed_out,duration_ms,output_tail,state,started_at,ended_at,report_json)
    VALUES (?,?, 'unit',?,?,?,0,12,'',?,?,?,?)`)
    .run(
      id,
      s.sessionId,
      JSON.stringify({ id: 'unit', name: 'Unit', argv: ['true'] }),
      tree,
      report.exitCode,
      !endedAt
        ? 'running'
        : report.verdict === 'fail'
          ? 'failed'
          : report.verdict === 'pass'
            ? 'passed'
            : 'error',
      report.startedAt,
      endedAt,
      JSON.stringify(report),
    );
  return report;
}

function seedPair(
  s: Fixture,
  id: string,
  from: string,
  to: string,
  adjust?: (pair: VisualCompareBlock['pairs'][number]) => void,
) {
  const image = (side: string, tree: string) => {
    const captureId = `capture_00000000-0000-4000-8000-${hash(id + side).slice(0, 12)}`;
    return {
      captureId,
      width: 1,
      height: 1,
      provenance: {
        kind: 'observed' as const,
        sourceKind: 'capture' as const,
        sourceId: captureId,
        recordedAt: stamp,
        tree,
      },
    };
  };
  const base = image('base', from),
    head = image('head', to);
  const pair: VisualCompareBlock['pairs'][number] = {
    baseTree: from,
    headTree: to,
    scenarioId: 'page',
    scenarioRevision: 1,
    viewport: { width: 1, height: 1, label: 'small' },
    theme: 'light',
    base,
    head,
    provenance: head.provenance,
  };
  adjust?.(pair);
  const block = VisualCompareBlock.parse({
    kind: 'visual_compare',
    pairs: [pair],
    provenance: head.provenance,
  });
  const record = s.db
    .prepare(
      'INSERT INTO proof_captures(session_id,scenario_id,scenario_revision,block_json) VALUES(?,?,1,?)',
    )
    .run(s.sessionId, 'page', JSON.stringify(block));
  const dir = join(s.workspace, '.corral-state', 'proof-brief', 'images', hash(s.sessionId));
  mkdirSync(dir, { recursive: true });
  for (const img of [pair.base, pair.head]) {
    s.db
      .prepare('INSERT INTO proof_images(id,capture) VALUES(?,?)')
      .run(img.captureId, record.lastInsertRowid);
    writeFileSync(
      join(dir, `${img.captureId}.png`),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
  }
  return pair;
}

async function registerPageScenario(s: Fixture, command = 'echo fixture', scenarioId = 'page') {
  return s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'serve', command }],
      visualScenarios: [
        {
          scenarioId,
          revision: 1,
          name: 'Page',
          serviceCommandId: 'serve',
          route: '/',
          viewports: [{ width: 1, height: 1, label: 'small' }],
          themes: ['light'],
          readiness: { kind: 'text', value: 'ready', timeoutMs: 1000 },
        },
      ],
    },
  );
}

function fixtureScreenshots() {
  const executable = vi.spyOn(preflight, 'resolvePreviewBrowser').mockResolvedValue({
    path: 'fixture',
    mtimeMs: 0,
  });
  const probe = vi.spyOn(preflight, 'verifyPreviewBrowserPreflight').mockResolvedValue({
    ok: true,
    executablePath: 'fixture',
  });
  const capture = vi
    .spyOn(browser, 'browserCapture')
    .mockImplementation(
      (_service, _path, _timers, authorize, _signal, started, _signIn, automatic) =>
        async ({ scenario, tree, blockedExternalRequests }) => {
          authorize();
          started?.();
          automatic?.launched({ kind: 'chromium', version: 'fixture' });
          return scenario.viewports.flatMap(({ width, height }) =>
            scenario.themes.map(() => {
              automatic?.stability.push('stable');
              blockedExternalRequests.push(0);
              const image = new PNG({ width, height });
              if (automatic) image.data.writeUInt32BE(Number.parseInt(tree.slice(0, 8), 16));
              return PNG.sync.write(image);
            }),
          );
        },
    );
  cleanups.push(async () => {
    capture.mockRestore();
    probe.mockRestore();
    executable.mockRestore();
  });
}

function useLegacyCaptureReceipt(s: Fixture, operationId: string) {
  s.db
    .prepare(`
    UPDATE workbench_operations SET result_json=json_object('capture',json_extract(result_json,'$.capture'))
    WHERE kind='proof.capture' AND operation_id=?
  `)
    .run(operationId);
}

async function pageAwaitingApproval() {
  const s = await setup(true, { 'app.cjs': 'console.log("fixture")', 'README.md': 'initial' });
  await registerPageScenario(s, 'node app.cjs');
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  const first = await s.finishRun({ 'Page.tsx': 'first' });
  const offer = await vi.waitUntil(async () => (await read(first)).autoCapture?.offer, RUN_WAIT);
  expect(offer.runId).toBe(first);
  const approval = {
    operationId: 'approve_page',
    action: 'approve' as const,
    sessionId: s.sessionId,
    runId: offer.runId,
    candidateId: offer.candidateId,
    expectedHash: offer.scopeHash,
    expectedRevision: 0,
  };
  return { ...s, first, read, approval };
}

it('rejects a historical Brief approval when another run offers the same scenario', async () => {
  const s = await pageAwaitingApproval();
  const second = await s.finishRun({ 'Page.tsx': 'second' });
  const offer = await vi.waitUntil(async () => (await s.read(second)).autoCapture?.offer, RUN_WAIT);
  expect(offer).toMatchObject({
    runId: second,
    candidateId: s.approval.candidateId,
    scopeHash: s.approval.expectedHash,
  });
  expect((await s.read(s.first)).autoCapture?.offer).toBeUndefined();
  assert(s.ws.decideProjectAutoCapture);
  await expect(s.ws.decideProjectAutoCapture('default', s.approval)).rejects.toMatchObject({
    status: 409,
  });
  expect((await s.read(second)).autoCapture?.offer).toEqual(offer);
});

it('compares just the offered run once from its recorded Brief after a documentation edit', async () => {
  const s = await setup(true, {
    'index.html': 'before',
    'package.json': '{"scripts":{"dev":"node app.cjs"}}',
    'app.cjs': 'console.log("fixture")',
    'README.md': 'initial',
  });
  fixtureScreenshots();
  const docs = await s.finishRun({ 'README.md': 'different' });
  const runId = await s.finishRun({ 'index.html': 'after' });
  const read = () =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  const offer = await vi.waitUntil(async () => (await read()).autoCapture?.offer, RUN_WAIT);
  const options = await s.ws.proofCaptureOptions(s.sessionId, undefined, runId);
  const brief = await read();
  expect(options.baseTree).toBe(brief.baseTree);
  expect(options.headTree).toBe(brief.headTree);
  expect(options.canSave).toBe(false);
  const candidate = options.candidates.find((item) => item.id === offer.candidateId);
  assert(candidate && s.ws.decideProjectAutoCapture);
  const { route, readiness, themes, viewports } = candidate;
  const request = {
    operationId: 'once_in_run',
    runId,
    candidateId: candidate.id,
    fingerprint: options.fingerprint,
    route,
    readiness,
    themes,
    viewports,
  };
  await s.ws.decideProjectAutoCapture('default', {
    operationId: 'once_decline',
    action: 'decline',
    sessionId: s.sessionId,
    runId,
    expectedHash: offer.scopeHash,
    expectedRevision: 0,
    candidateId: offer.candidateId,
  });
  await expect(
    s.ws.captureProofBriefOnce(s.sessionId, { ...request, runId: docs }),
  ).rejects.toMatchObject({ status: 409 });
  const result = await s.ws.captureProofBriefOnce(s.sessionId, request);
  expect(result.pairs).toHaveLength(2);
  expect((await read()).visualCompare.pairs).toEqual(result.pairs);
  expect((await read()).autoCapture?.state).toBe('declined');
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toHaveLength(0);
});

async function capturedPage() {
  const s = await pageAwaitingApproval();
  fixtureScreenshots();
  assert(s.ws.decideProjectAutoCapture);
  await s.ws.decideProjectAutoCapture('default', s.approval);
  const waitForCapture = (id: string, state = 'completed') =>
    vi.waitFor(
      () =>
        expect(
          s.db.prepare('SELECT state FROM proof_auto_runs WHERE run_id=?').pluck().get(id),
        ).toBe(state),
      RUN_WAIT,
    );
  await waitForCapture(s.first);
  return { ...s, waitForCapture };
}

it('drops automatic comparisons after a full undo without changing the recorded run', async () => {
  const s = await capturedPage();
  const original = (await s.read(s.first)).visualCompare.pairs;
  expect(original).toHaveLength(1);
  rmSync(join(s.copy, 'Page.tsx'));
  const whole = await s.read();
  expect(whole.headTree).toBe(whole.baseTree);
  expect(whole.visualCompare.pairs).toEqual([]);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual([]);
  expect((await s.read(s.first)).visualCompare.pairs).toEqual(original);
});

it('keeps a comparison while only its deletion remains and drops it after an unrelated edit', async () => {
  const s = await capturedPage();
  const removed = join(s.copy, 'base.txt');
  const page = join(s.copy, 'Page.tsx');
  const second = await s.finishRun(() => {
    rmSync(removed);
    writeFileSync(page, 'second');
  });
  await s.waitForCapture(second);
  rmSync(page);
  writeFileSync(join(s.copy, 'README.md'), 'instructions');
  const whole = await s.read();
  expect(whole.visualCompare.pairs).toHaveLength(1);
  expect(whole.visualCompare.pairs[0]?.reusedFrom).toMatchObject({
    runId: second,
    changes: { kind: 'changed', path: 'Page.tsx', count: 2 },
  });
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual(
    whole.visualCompare.pairs,
  );
  writeFileSync(removed, 'initial\n');
  expect((await s.read()).visualCompare.pairs).toEqual([]);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual([]);
});

it('keeps photos with unknown later changes when the path comparison is incomplete', async () => {
  const s = await capturedPage();
  const [original] = (await s.read()).visualCompare.pairs;
  assert(original);
  writeFileSync(join(s.copy, 'README.md'), 'instructions');
  const readGit = repositoryGit.git;
  const diff = vi.spyOn(repositoryGit, 'git').mockImplementation(async (cwd, args, options) => {
    if (args.at(-3) === original.baseTree && args.at(-2) === original.headTree)
      return { stdout: Buffer.from('other\0'), stderr: '', truncated: true };
    return readGit(cwd, args, options);
  });
  try {
    expect((await s.read()).visualCompare.pairs[0]?.reusedFrom?.changes).toEqual({
      kind: 'unknown',
    });
  } finally {
    diff.mockRestore();
  }
});

it('reuses the latest automatic session comparison across documentation edits only in the conversation Brief', async () => {
  const s = await capturedPage();
  const visual = await s.finishRun({ 'Page.tsx': 'second' });
  await s.waitForCapture(visual);
  const original = await s.read();
  expect(original.visualCompare.pairs).toHaveLength(1);
  const [pair] = original.visualCompare.pairs;
  assert(pair);
  expect(pair).not.toHaveProperty('reusedFrom');
  expect(pair.baseTree).toBe(original.baseTree);
  expect(pair.headTree).toBe(original.headTree);
  expect(pair.pixelDiffRatio).toBe(1);

  const followUp = await s.finishRun();
  await s.waitForCapture(followUp, 'skipped');
  const unchanged = await s.read();
  expect(unchanged.visualCompare.pairs).toEqual([pair]);
  expect(unchanged.autoCapture).toMatchObject({ status: 'completed', runId: visual });

  const docs = await s.finishRun({ 'README.md': 'instructions' });
  await s.waitForCapture(docs, 'skipped');
  const historical = await s.read(docs);
  expect(historical.visualCompare.pairs).toEqual([]);
  expect(historical.autoCapture).toMatchObject({ runId: docs, skipCode: 'no_visual_changes' });
  expect((await (await s.bundle(docs)).json()).captures).toEqual([]);
  const current = await s.read();
  expect(current.headTree).not.toBe(original.headTree);
  expect(current.visualCompare.pairs).toEqual([
    {
      ...pair,
      reusedFrom: {
        runId: visual,
        runNumber: 2,
        forTree: current.headTree,
        changes: { kind: 'documentation' },
      },
    },
  ]);
  expect(current.autoCapture).toMatchObject({ status: 'completed', runId: visual });
  expect(current.autoCapture).not.toHaveProperty('skipCode');

  mkdirSync(join(s.copy, 'docs'));
  writeFileSync(join(s.copy, 'docs/getting-started.md'), 'guide');
  const working = await s.read();
  expect(working.headTree).not.toBe(current.headTree);
  expect(working.visualCompare.pairs).toEqual([
    {
      ...pair,
      reusedFrom: {
        runId: visual,
        runNumber: 2,
        forTree: working.headTree,
        changes: { kind: 'documentation' },
      },
    },
  ]);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual(
    working.visualCompare.pairs,
  );
  expect((await s.read(visual)).visualCompare.pairs[0]).not.toHaveProperty('reusedFrom');

  const plan = await s.ws.removalPlan(s.sessionId);
  await s.ws.removeWorktree(s.sessionId, plan.copyGeneration, plan.lossConfirmation ?? undefined);
  await s.ws.createWorktree(s.sessionId);
  writeFileSync(join(s.copy, 'Page.tsx'), 'second');
  writeFileSync(join(s.copy, 'README.md'), 'instructions');
  const replacement = await s.read();
  expect(replacement.headTree).toBe(current.headTree);
  expect(replacement.visualCompare.pairs).toEqual([]);
});

it('keeps the original capture number on a cache hit and does not export it on an unrelated run', async () => {
  const s = await capturedPage();
  const [first] = (await s.read()).visualCompare.pairs;
  assert(first);
  const second = await s.finishRun({ 'Page.tsx': 'second' });
  await s.waitForCapture(second);
  const back = await s.finishRun({ 'Page.tsx': 'first' });
  await s.waitForCapture(back);
  const [reused] = (await s.read()).visualCompare.pairs;
  expect(reused?.head.captureId).toBe(first.head.captureId);
  expect.soft(reused?.capturedRunNumber).toBe(1);
  expect.soft((await s.read(back)).visualCompare.pairs[0]?.capturedRunNumber).toBe(1);
  const unchanged = await s.finishRun();
  await s.waitForCapture(unchanged, 'skipped');
  const records = s.db
    .prepare(
      "SELECT json_array_length(proof_json,'$.visualCompare.pairs') FROM run_public_proofs WHERE run_id=?",
    )
    .pluck();
  await vi.waitUntil(() => records.get(unchanged) !== undefined, RUN_WAIT);
  expect.soft(records.all(unchanged)).toEqual([0]);
  expect((await s.read(unchanged)).visualCompare.pairs).toEqual([]);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual([reused]);
  expect(records.all(unchanged).every((amount) => amount === 0)).toBe(true);
});

it('keeps earlier photos and identifies later changes without asserting their effect on the screen', async () => {
  const s = await capturedPage();
  const [original] = (await s.read()).visualCompare.pairs;
  assert(original);
  const docs = await s.finishRun({ 'CHANGELOG.md': 'Changes' });
  await s.waitForCapture(docs, 'skipped');
  const current = await s.read();
  expect(current.visualCompare.pairs).toEqual([
    {
      ...original,
      reusedFrom: {
        runId: s.first,
        runNumber: 1,
        forTree: current.headTree,
        changes: { kind: 'changed', path: 'CHANGELOG.md', count: 1 },
      },
    },
  ]);
  expect(current.autoCapture?.skipCode).not.toBe('no_visual_changes');
  expect((await s.read(docs)).visualCompare.pairs).toEqual([]);
  await s.ws.proofBrief(s.sessionId);
  const record = s.db
    .prepare('SELECT proof_json FROM run_public_proofs WHERE run_id=? ORDER BY id DESC LIMIT 1')
    .pluck()
    .get(docs);
  expect(JSON.parse(String(record)).visualCompare).toMatchObject({
    pairs: [],
    provenance: { kind: 'unavailable', reason: 'not_run' },
  });
  writeFileSync(join(s.copy, 'server.go'), 'package server');
  writeFileSync(join(s.copy, 'queue.go'), 'package server');
  expect((await s.read()).visualCompare.pairs[0]?.reusedFrom?.changes).toEqual({
    kind: 'changed',
    path: 'CHANGELOG.md',
    count: 3,
  });
  for (const path of ['CHANGELOG.md', 'server.go', 'queue.go']) rmSync(join(s.copy, path));
  const directory = join(s.copy, ...Array<string>(5).fill('x'.repeat(103)));
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'notes.md'), 'unrepresentable path');
  expect((await s.read()).visualCompare.pairs[0]?.reusedFrom?.changes).toEqual({ kind: 'unknown' });
});

it('distinguishes unverified file types from plain documentation and still requires a retained baseline and history', async () => {
  const s = await capturedPage();
  const docs = await s.finishRun({ 'README.md': 'instructions' });
  await s.waitForCapture(docs, 'skipped');
  const pairs = async () => (await s.read()).visualCompare.pairs;
  expect(await pairs()).toHaveLength(1);
  mkdirSync(join(s.copy, 'docs'));
  for (const path of [
    'package.json',
    'Makefile',
    'vite.config.ts',
    'lib.ts',
    'unknown',
    'docs/demo.mdx',
    'docs/page.css',
    'docs/CMakeLists.txt',
  ]) {
    writeFileSync(join(s.copy, path), '{}');
    expect((await pairs())[0]?.reusedFrom?.changes, path).toMatchObject({
      kind: 'changed',
      count: 2,
    });
    rmSync(join(s.copy, path));
  }
  const readme = join(s.copy, 'README.md');
  writeFileSync(readme, Buffer.from([0, 1, 2]));
  expect((await pairs())[0]?.reusedFrom?.changes).toEqual({
    kind: 'changed',
    path: 'README.md',
    count: 1,
  });
  writeFileSync(readme, 'initial');
  renameSync(readme, join(s.copy, 'docs/intro.md'));
  expect((await pairs())[0]?.reusedFrom?.changes).toMatchObject({ kind: 'changed', count: 2 });
  rmSync(join(s.copy, 'docs/intro.md'));
  expect((await pairs())[0]?.reusedFrom?.changes).toEqual({
    kind: 'changed',
    path: 'README.md',
    count: 1,
  });
  writeFileSync(readme, 'instructions');
  const [pair] = await pairs();
  assert(pair);
  const markBaseline = s.db.prepare('UPDATE proof_visual_snapshots SET is_baseline=? WHERE id=?');
  markBaseline.run(0, pair.base.captureId);
  expect(await pairs()).toEqual([]);
  markBaseline.run(1, pair.base.captureId);
  s.db.prepare("DELETE FROM run_snapshots WHERE run_id=? AND phase='end'").run(s.first);
  expect(await pairs()).toEqual([]);
});

it('keeps the captured pair and name saved after an edit in its historical Brief', async () => {
  const s = await setup();
  fixtureScreenshots();
  const tools = {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'serve', command: 'echo fixture' }],
  };
  const before = await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    tools,
  );
  const runId = await s.finishRun({ 'Page.tsx': 'export const title = "Checkout";' });
  expect((await (await s.bundle(runId)).json()).captures).toEqual([]);
  const options = await s.ws.proofCaptureOptions(s.sessionId);
  const [candidate] = options.candidates;
  assert(candidate);
  const once = {
    candidateId: candidate.id,
    fingerprint: options.fingerprint,
    route: candidate.route,
    readiness: candidate.readiness,
    viewports: [{ width: 64, height: 64, label: 'Small' }],
    themes: candidate.themes,
  };
  const first = await s.ws.captureProofBriefOnce(s.sessionId, { ...once, operationId: 'first' });
  const last = await s.ws.captureProofBriefOnce(s.sessionId, { ...once, operationId: 'last' });
  expect(first.pairs).toHaveLength(1);
  expect(last.pairs).toHaveLength(1);
  const request = { ...once, operationId: 'save_checkout', saveAs: 'Checkout' };
  const capture = await s.ws.captureProofBriefOnce(s.sessionId, request);
  const [pair] = capture.pairs;
  assert(pair);
  expect(await s.ws.captureProofBriefOnce(s.sessionId, request)).toEqual(capture);
  useLegacyCaptureReceipt(s, request.operationId);
  const saved = await s.harness.projectTools('default');
  const scenario = saved?.visualScenarios?.[0];
  assert(saved && scenario);
  expect(saved.revision).toBe(before.revision + 1);
  await s.harness.saveProjectTools('default', saved.revision, {
    ...tools,
    visualScenarios: [{ ...scenario, revision: 2, name: 'Renamed later' }],
  });
  await s.finishRun({ 'Page.tsx': 'export const title = "Payment";' });
  expect((await (await s.bundle(runId)).json()).captures).toEqual([
    ...first.pairs,
    ...last.pairs,
    pair,
  ]);
  const read = () =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  const brief = await read();
  expect.soft(brief.visualCompare.pairs).toEqual([pair, ...last.pairs]);
  expect(brief.visualCompare.provenance).toEqual(capture.provenance);
  expect(brief.visualCompare.scenarioStatuses?.map((status) => status.scenarioId)).toEqual([
    pair.scenarioId,
    last.pairs[0]?.scenarioId,
  ]);
  expect
    .soft(brief.details?.scenarios)
    .toEqual([{ scenarioId: pair.scenarioId, revision: 1, name: 'Checkout' }]);
  expect(brief.details).not.toHaveProperty('captureCandidateAvailable');
  expect(s.count('proof_captures')).toBe(3);
  const dir = join(s.workspace, '.corral-state', 'proof-brief', 'images', hash(s.sessionId));
  rmSync(join(dir, `${pair.head.captureId}.png`));
  const missing = await read();
  expect(missing.visualCompare.pairs).toEqual(last.pairs);
  expect(missing.details?.scenarios).toEqual([]);
});

it('uses the reviewed copy name and excludes a different revision of a pinned scenario', async () => {
  const s = await setup();
  fixtureScreenshots();
  const tools = await registerPageScenario(s);
  const page = tools.visualScenarios?.[0];
  assert(page);
  const shared = { ...page, scenarioId: 'checkout', name: 'Reviewed checkout' };
  const runId = await s.finishRun(() => {
    mkdirSync(join(s.copy, '.corral'));
    writeFileSync(join(s.copy, '.corral/scenarios.json'), JSON.stringify([shared]));
    writeFileSync(join(s.copy, 'Page.tsx'), 'export const title = "Checkout";');
  });
  expect((await (await s.bundle(runId)).json()).captures).toEqual([]);
  const read = () =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  expect((await read()).visualCompare.provenance).toEqual({
    kind: 'unavailable',
    reason: 'not_run',
  });
  const { diskHash } = await (await s.get('/shared-config')).json();
  expect((await s.post(`${s.base}/shared-config/trust`, { expectedHash: diskHash })).ok).toBe(true);
  const captured = await s.ws.captureProofBrief(s.sessionId, shared.scenarioId, 'reviewed');
  expect(captured.pairs).toHaveLength(1);
  const current = await s.ws.proofBrief(s.sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(current.visualCompare.scenarioStatuses).toContainEqual({
    scenarioId: page.scenarioId,
    scenarioRevision: page.revision,
    provenance: { kind: 'unavailable', reason: 'not_run' },
  });
  useLegacyCaptureReceipt(s, 'reviewed');
  await s.harness.saveProjectTools('default', tools.revision, {
    checks: [],
    lspServers: [],
    previewServices: tools.previewServices,
    visualScenarios: [
      { ...page, revision: 2, name: 'New page' },
      { ...shared, name: 'Unrelated project checkout' },
    ],
  });
  const changed = await s.ws.captureProofBrief(s.sessionId, page.scenarioId, 'new_page');
  expect(changed.pairs).toHaveLength(1);
  await s.finishRun({ '.corral/scenarios.json': '[]', 'Page.tsx': 'export const title = "New";' });
  expect((await (await s.bundle(runId)).json()).captures).toEqual([
    ...captured.pairs,
    ...changed.pairs,
  ]);
  const brief = await read();
  expect.soft(brief.visualCompare.pairs).toEqual(captured.pairs);
  expect.soft(brief.visualCompare.provenance).toEqual(captured.provenance);
  expect
    .soft(brief.visualCompare.scenarioStatuses?.map((s) => s.scenarioId) ?? [])
    .not.toContain('page');
  expect
    .soft(brief.details?.scenarios)
    .toEqual([{ scenarioId: 'checkout', revision: 1, name: 'Reviewed checkout' }]);
});

it('shows only the latest matching capture with all its variants, even after an earlier retry', async () => {
  const s = await setup();
  fixtureScreenshots();
  const runId = await s.finishRun({ 'Page.tsx': 'export const title = "First";' });
  expect((await (await s.bundle(runId)).json()).captures).toEqual([]);
  const tools = await registerPageScenario(s);
  const page = tools.visualScenarios?.[0];
  assert(page);
  const capture = (operationId: string) =>
    s.ws.captureProofBrief(s.sessionId, page.scenarioId, operationId);
  expect((await capture('initial')).pairs).toHaveLength(1);
  await s.harness.saveProjectTools('default', tools.revision, {
    checks: [],
    lspServers: [],
    previewServices: tools.previewServices,
    visualScenarios: [
      {
        ...page,
        revision: 2,
        name: 'Checkout',
        viewports: [...page.viewports, { label: 'Large', width: 32, height: 24 }],
        themes: ['light', 'dark'],
      },
    ],
  });
  const earlier = await capture('earlier');
  const latest = await capture('latest');
  expect(latest.pairs).toHaveLength(4);
  expect(await capture('earlier')).toEqual(earlier);
  const read = () =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  const brief = await read();
  expect.soft(brief.visualCompare).toEqual(latest);
  expect
    .soft(brief.details?.scenarios)
    .toEqual([{ scenarioId: 'page', revision: 2, name: 'Checkout' }]);
  const dir = join(s.workspace, '.corral-state', 'proof-brief', 'images', hash(s.sessionId));
  for (const pair of latest.pairs) rmSync(join(dir, `${pair.head.captureId}.png`));
  expect((await read()).visualCompare).toEqual(earlier);
});

it.each(['page', `brief_${'a'.repeat(40)}`])(
  'keeps a reviewed copy label after a manual recapture with a changed preview input for %s',
  async (id) => {
    const s = await setup(true, { 'app.cjs': 'console.log("before")' });
    fixtureScreenshots();
    const tools = await registerPageScenario(s, 'node app.cjs', id);
    const page = tools.visualScenarios?.[0];
    assert(page);
    const runId = await s.finishRun(() => {
      mkdirSync(join(s.copy, '.corral'));
      writeFileSync(
        join(s.copy, '.corral/scenarios.json'),
        JSON.stringify([{ ...page, name: 'Copy checkout' }]),
      );
      writeFileSync(join(s.copy, 'app.cjs'), 'console.log("after")');
    });
    const script = join(s.copy, 'app.cjs');
    writeFileSync(script, 'console.log("before")');
    const { diskHash } = await (await s.get('/shared-config')).json();
    expect((await s.post(`${s.base}/shared-config/trust`, { expectedHash: diskHash })).ok).toBe(
      true,
    );
    expect((await s.ws.captureProofBrief(s.sessionId, id, 'before')).pairs).toHaveLength(1);
    writeFileSync(script, 'console.log("after")');
    const captured = await s.ws.captureProofBrief(s.sessionId, id, 'after');
    expect(captured.pairs).toHaveLength(1);
    expect((await (await s.get('/shared-config')).json()).executions).toContainEqual(
      expect.objectContaining({
        executionTrust: expect.objectContaining({
          owner: { operationId: 'after', side: 'head' },
          reviewRef: expect.stringMatching(/^unreviewed_/),
        }),
      }),
    );
    const read = () =>
      s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
    const brief = await read();
    expect(brief.visualCompare.pairs).toEqual(captured.pairs);
    expect
      .soft(brief.details?.scenarios)
      .toEqual([{ scenarioId: id, revision: 1, name: 'Copy checkout' }]);
    useLegacyCaptureReceipt(s, 'after');
    const legacy = await read();
    expect(legacy.visualCompare.pairs).toEqual(captured.pairs);
    expect(legacy.details?.scenarios).toEqual([]);
  },
);

it('keeps anonymous historical evidence separate from later labels and unrelated image sources', async () => {
  const s = await setup();
  const runId = await s.finishRun({ 'base.txt': 'first edit' });
  const { from, to } = (await (await s.bundle(runId)).json()).changes;
  const visible = seedPair(s, 'public', from, to);
  seedPair(s, 'private', from, to, (pair) => {
    pair.private = true;
  });
  seedPair(s, 'misattributed', from, to, (pair) => {
    pair.base.provenance = visible.base.provenance;
  });
  s.clock.advance(1000);
  await registerPageScenario(s);
  const brief = await s.ws.proofBrief(s.sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
    runId,
  });
  expect(brief.visualCompare.pairs).toEqual([visible]);
  expect(brief.details?.scenarios).toEqual([]);
});

it('keeps a legacy capture without a receipt out of an identical replacement copy', async () => {
  const s = await setup();
  await registerPageScenario(s);
  const edits = { 'base.txt': 'same edits' };
  const first = await s.finishRun(edits);
  const scope = await s.ws.changes(s.sessionId, { kind: 'run', runId: first });
  assert(scope.from && scope.to);
  const pair = seedPair(s, 'legacy', scope.from, scope.to);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual([pair]);
  const original = await (await s.bundle(first)).json();
  expect(original.captures).toEqual([pair]);
  const read = () =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId: first });
  expect((await read()).details?.scenarios).toEqual([
    { scenarioId: 'page', revision: 1, name: 'Page' },
  ]);

  const plan = await s.ws.removalPlan(s.sessionId);
  await s.ws.removeWorktree(
    s.sessionId,
    original.target.copyGeneration,
    plan.lossConfirmation ?? undefined,
  );
  await s.ws.createWorktree(s.sessionId);
  const second = await s.finishRun(edits);
  const replacement = await s.ws.proofBrief(s.sessionId);
  expect(replacement.headTree).toBe(scope.to);
  expect(replacement.visualCompare.pairs).toEqual([]);
  expect((await (await s.bundle(second)).json()).captures).toEqual([]);
  expect((await read()).visualCompare.pairs).toEqual([]);
});

it('reads the selected finished Run, its own criteria and checks, and only saved captures of the exact comparison', async () => {
  const s = await setup();
  await registerPageScenario(s);
  const setCriteria = async (text: string) => {
    const current = await s.repo.getSession(s.sessionId);
    assert(current);
    const updated = await s.repo.updateSession(s.sessionId, {
      expectedRevision: current.revision,
      criteria: [text],
    });
    assert(updated.ok);
  };
  await setCriteria('First criterion');
  const first = await s.finishRun({ 'one.txt': 'first' });
  const scope = await s.ws.changes(s.sessionId, { kind: 'run', runId: first });
  assert(scope.from && scope.to);
  expect(
    (await s.ws.changes(s.sessionId, { kind: 'run', runId: first })).files.map((f) => f.path),
  ).toEqual(['one.txt']);
  await setCriteria('Second criterion');
  const second = await s.finishRun({ 'two.txt': 'second' });
  const later = await s.ws.changes(s.sessionId, { kind: 'run', runId: second });
  assert(later.from && later.to);
  const firstSnapshot = s.server.coordinator.getRunSnapshot(first);
  assert(firstSnapshot);
  expect(firstSnapshot.input.criteria).toEqual(['First criterion']);
  expect(s.server.coordinator.getRunSnapshot(second)?.input.criteria).toEqual(['Second criterion']);
  const version = firstSnapshot.criteriaVersionId;
  expect(scope.to).not.toBe(scope.from);
  expect(later.to).not.toBe(scope.to);
  const savedInputs = s.db
    .prepare(
      'SELECT run_id FROM pr_block_inputs WHERE session_id=? AND run_id IN (?,?) ORDER BY run_id',
    )
    .pluck();
  await vi.waitFor(
    () => expect(savedInputs.all(s.sessionId, first, second)).toEqual([first, second].sort()),
    { timeout: 10_000 },
  );
  const manual = { kind: 'manual' as const, sessionId: s.sessionId };
  const execution = (runId: string) => {
    const executionId = Object.keys(
      s.server.coordinator.getSnapshot(runId).projection.executions,
    )[0];
    assert(executionId);
    return {
      kind: 'execution' as const,
      runId,
      executionId,
      attemptNo: 1,
      effectId: 'effect_' + runId,
    };
  };
  seedCheck(s, 'check_first', scope.from, execution(first));
  seedCheck(s, 'check_later_same_bytes', scope.to, execution(second));
  seedCheck(s, 'check_later_tree', later.to, manual);
  seedCheck(s, 'check_still_running', scope.to, manual, null);
  seedCheck(s, 'check_finished_last', scope.to, manual, '2026-12-01T00:00:01.000Z', {
    startedAt: '2026-12-01T00:00:00.500Z',
  });
  seedCheck(s, 'check_manual', scope.to, manual);
  const pair = seedPair(s, 'captured_first', scope.from, scope.to);
  expect((await s.get(`/proof-brief/captures/${pair.base.captureId}/image`)).status).toBe(200);
  seedPair(s, 'captured_later', later.from, later.to);
  const checkpoint = (await s.ws.checkpoints(s.sessionId)).checkpoints.find(
    (p) => p.runId === first && p.kind === 'before_run',
  );
  assert(checkpoint?.manifestHash);
  const counts = () =>
    (
      [
        'review_decisions',
        'integrations',
        'run_public_proofs',
        'verifications',
        'proof_captures',
        'file_checkpoints',
      ] as const
    ).map(s.count);
  const before = counts();
  const seq = s.server.coordinator.getSnapshot(first).projection.lastSeq;
  const res = await s.bundle(first);
  expect(res.status).toBe(200);
  const result = await res.json();
  expect(result).toMatchObject({
    sessionId: s.sessionId,
    runId: first,
    status: 'succeeded',
    source: 'worktree',
    changes: {
      kind: 'snapshot',
      from: scope.from,
      to: scope.to,
      files: [{ path: 'one.txt', status: 'added' }],
    },
    criteria: {
      versionId: version ?? null,
      rows: [{ text: 'First criterion' }],
      provenance: { kind: 'observed', tree: scope.to },
      latestVerdict: null,
    },
    captures: [pair],
    restorePoint: {
      checkpointId: checkpoint.checkpointId,
      manifestHash: checkpoint.manifestHash,
      target: 'working_copy',
    },
  });
  const checks = result.checks as { verificationId: string; match: string }[];
  expect(result.verdict).toMatchObject({
    runStatus: 'succeeded',
    changedFilesCount: 1,
    checks: { kind: 'running' },
    usageCompleteness: 'simulated',
    evidenceAuthority: 'simulated',
    nextAction: 'review_changes',
  });
  expect(checks.map((c) => [c.verificationId, c.match])).toEqual([
    ['check_first', 'run'],
    ['check_manual', 'end_tree'],
    ['check_finished_last', 'end_tree'],
    ['check_still_running', 'end_tree'],
  ]);
  expect(JSON.stringify(result)).not.toContain('private check output');
  expect(JSON.stringify(result)).not.toContain(s.root);
  expect(JSON.stringify(result)).not.toContain('private request');
  expect(counts()).toEqual(before);
  expect(s.server.coordinator.getSnapshot(first).projection.lastSeq).toBe(seq);
});

it('compares only changes since a check of this run, even after later edits and across restart', async () => {
  const s = await setup(true, { 'receipt.txt': 'no notice\n' });
  const run = await s.finishRun({ 'receipt.txt': 'once\n', 'added.txt': 'added\n' });
  const scope = await s.ws.changes(s.sessionId, { kind: 'run', runId: run });
  assert(scope.from && scope.to);
  const owner = (runId: string) => {
    const executionId = Object.keys(
      s.server.coordinator.getSnapshot(runId).projection.executions,
    )[0];
    assert(executionId);
    return {
      kind: 'execution' as const,
      runId,
      executionId,
      attemptNo: 1,
      effectId: 'effect_' + runId,
    };
  };
  seedCheck(s, 'receipt_check', scope.from, owner(run));
  seedCheck(s, 'end_check', scope.to, owner(run));
  seedCheck(s, 'pending_check', scope.from, owner(run), null);
  seedCheck(s, 'manual_check', scope.from, { kind: 'manual', sessionId: s.sessionId });
  seedCheck(s, 'missing_check', scope.from, { ...owner(run), executionId: 'absent' });
  seedCheck(s, 'wrong_generation', scope.from, owner(run));
  const target =
    s.db.prepare(`INSERT INTO result_check_targets(verification_id,run_id,workspace_json,generation,copy_identity)
   SELECT ?,run_id,json_object('kind','session_paddock','sessionId',session_id),json_extract(target_json,'$.copyGeneration')+?,copy_identity
   FROM result_run_targets WHERE run_id=?`);
  target.run('receipt_check', 0, run);
  target.run('wrong_generation', 1, run);
  const later = await s.finishRun({ 'receipt.txt': 'twice\n' });
  const route = (id: string, runId = run) => `/runs/${runId}/checks/${id}/changes`;
  const endpoint = route('receipt_check');
  const observed = s.server.coordinator.getSnapshot(run).projection.lastSeq;
  const response = await s.get(endpoint);
  expect(response.status).toBe(200);
  const changes = await response.json();
  expect(changes).toMatchObject({
    from: scope.from,
    to: scope.to,
    files: [
      { path: 'added.txt', status: 'added', additions: 1 },
      { path: 'receipt.txt', status: 'modified', deletions: 1, additions: 1 },
    ],
  });
  expect(JSON.stringify(changes)).not.toMatch(
    /private check output|private request|no notice|twice/,
  );
  expect(await (await s.get(endpoint + '?path=receipt.txt')).json()).toMatchObject({
    before: { kind: 'text', text: 'no notice\n' },
    after: { kind: 'text', text: 'once\n' },
  });
  expect((await s.get(endpoint + '?path=base.txt')).status).toBe(404);
  expect((await s.get(endpoint + '?from=' + scope.to)).status).toBe(400);
  expect((await s.get(route('receipt_check', later))).status).toBe(404);
  for (const id of ['manual_check', 'pending_check', 'missing_check', 'end_check']) {
    expect((await s.get(route(id))).status).toBe(404);
  }
  expect((await s.get(route('wrong_generation'))).status).toBe(404);
  expect(s.count('verifications')).toBe(6);
  expect(s.server.coordinator.getSnapshot(run).projection.lastSeq).toBe(observed);
  const again = await s.reopen();
  expect(await (await again(endpoint)).json()).toEqual(changes);
});

it('counts current guide files separately from a finished no-change run', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'one.txt': 'one\n' });
  const latest = await s.finishRun();
  writeFileSync(join(s.copy, 'two.txt'), 'two\n');
  expect(await (await s.bundle(latest)).json()).toMatchObject({
    changes: { files: [] },
    sessionReview: { guideFiles: 2 },
  });
  expect((await (await s.bundle(first)).json()).sessionReview).toBeNull();
});

it('distinguishes a stored full guide from eligible paths and a since-read guide', async () => {
  const generate = vi.fn(async () =>
    JSON.stringify({
      summary: 'Check the new note.',
      stops: [
        {
          title: 'Note',
          rationale: 'Read the change.',
          filePath: 'note.txt',
          startLine: 1,
          endLine: 1,
        },
      ],
    }),
  );
  const s = await setup(true, {}, false, generate);
  const run = await s.finishRun({ 'note.txt': 'first\n' });
  const current = async () => (await (await s.bundle(run)).json()).sessionReview;
  const before = await current();
  await s.ws.markReviewed(s.sessionId);
  writeFileSync(join(s.copy, 'note.txt'), 'second\n');
  await s.ws.generateReviewGuide(s.sessionId, { scope: 'since_read' });
  const partial = await current();
  await s.ws.generateReviewGuide(s.sessionId, { scope: 'session', locale: 'ko' });
  const full = await current();
  expect([before, partial, full].map((review) => review.guide)).toEqual([false, false, true]);
  expect(generate).toHaveBeenCalledTimes(2);
});

async function advisedRun(advisory: 'already_failing' | 'baseline_unavailable', priorSkip = false) {
  const s = await setup();
  if (priorSkip) {
    await s.ws.configure('default', {
      ...checkVersion(await s.ws.binding('default')),
      verifyCommands: [
        { id: 'unit', name: 'Unit', argv: ['corral-missing-unit'], timeoutMs: 5000 },
      ],
    });
    const earlier = await s.finishRun();
    await vi.waitFor(async () => {
      const result = await s.ws.runResultBundle?.(s.sessionId, earlier);
      expect(result?.checkQueue).toMatchObject([{ state: 'skipped' }]);
    }, RUN_WAIT);
    s.db
      .prepare(
        "UPDATE background_checks SET reason='copy_unavailable', fingerprint=? WHERE run_id=?",
      )
      .run(hash('unit'), earlier);
  }
  const runId = await s.finishRun();
  const tree = (await s.ws.changes(s.sessionId, { kind: 'run', runId })).to;
  assert(tree);
  const manual = { kind: 'manual', sessionId: s.sessionId } as const;
  const failure = { verdict: 'fail', exitCode: 1 } as const;
  const owner = {
    kind: 'execution' as const,
    runId,
    executionId: 'exec_check',
    effectId: 'effect_check',
    attemptNo: 1,
  };
  seedCheck(s, 'before_work', tree, manual);
  const { verificationId, commandId, configRevision, fingerprint, verdict } = seedCheck(
    s,
    'at_end',
    tree,
    owner,
    stamp,
    failure,
  );
  const check = {
    runId,
    commandId,
    tree,
    verificationId,
    configRevision,
    fingerprint,
    verdict,
    advisory,
  };
  const stored = s.db
    .prepare(`UPDATE work_requests SET record_json=json_set(record_json,'$.checks',json(?))
    WHERE request_id=(SELECT request_id FROM runs WHERE id=?)`)
    .run(JSON.stringify([check]), runId);
  expect(stored.changes).toBe(1);
  const read = async () => {
    const status = (await (await s.call(s.api + '/assistant/status')).json()) as WorkspaceStatus;
    const row = status.finished.rows.find((row) => row.runId === runId);
    const result = await s.ws.runResultBundle!(s.sessionId, runId);
    return {
      list: row?.result?.checks,
      latest: result.checks.at(-1),
      summary: result.verdict?.checks,
    };
  };
  const again = (id: string, change: Parameters<typeof seedCheck>[5] = failure) =>
    seedCheck(s, id, tree, manual, stamp, change);
  return { read, again, failure };
}

it('keeps a dropped check with its request across repairs and lets a final-tree pass supersede it', async () => {
  const s = await setup();
  await registerChecks(s, { unit: 'process.exit(0)' });
  const runId = await s.finishRun({ 'unit.cjs': 'process.exit(1)' });
  const read = async () => {
    const result = await s.ws.runResultBundle!(s.sessionId, runId);
    const status = (await (await s.call(s.api + '/assistant/status')).json()) as WorkspaceStatus;
    const list = status.finished.rows.find((row) => row.runId === runId)?.result?.checks;
    return { list, queue: result.checkQueue, summary: result.verdict?.checks };
  };
  const skipped = {
    commandId: 'unit',
    name: 'Check unit',
    state: 'skipped',
    reason: 'untrusted_content',
  };
  await vi.waitFor(async () => expect((await read()).queue).toMatchObject([skipped]), RUN_WAIT);
  const dropped = {
    runId: 'first_round',
    commandId: 'unit',
    verdict: 'unverified',
    advisory: 'unavailable',
  };
  s.db
    .prepare(`UPDATE work_requests SET record_json=json_set(record_json,
    '$.checks',json(?), '$.round',2, '$.runIds',json_array('first_round',?))
    WHERE request_id=(SELECT request_id FROM runs WHERE id=?)`)
    .run(JSON.stringify([dropped]), runId, runId);
  expect(await read()).toMatchObject({
    list: 'partial',
    queue: [{ ...skipped, advisory: 'unavailable' }],
    summary: { kind: 'not_run' },
  });
  const tree = (await s.ws.changes(s.sessionId, { kind: 'run', runId })).to;
  assert(tree);
  seedCheck(s, 'manual', tree, { kind: 'manual', sessionId: s.sessionId });
  expect(await read()).toMatchObject({ list: 'pass', summary: { passed: 1, evaluatedTotal: 1 } });
  const other = await s.finishRun();
  const unrelated = await s.ws.runResultBundle!(s.sessionId, other);
  expect(unrelated.checkQueue).toMatchObject([skipped]);
  expect(unrelated.checkQueue[0]!.advisory).toBeUndefined();
});

it('keeps a skipped test separate from a recheck of different settings or executable', async () => {
  const s = await setup();
  await registerChecks(s, { unit: 'process.exit(0)' });
  const runId = await s.finishRun({ 'unit.cjs': 'process.exit(1)' });
  const result = async () => {
    const bundle = await s.ws.runResultBundle?.(s.sessionId, runId);
    if (!bundle) throw new Error('Missing result bundle');
    return bundle;
  };
  const read = async () => {
    const bundle = await result();
    const status = (await (await s.call(s.api + '/assistant/status')).json()) as WorkspaceStatus;
    return {
      summary: bundle.verdict?.checks,
      list: status.finished.rows.find((row) => row.runId === runId)?.result?.checks,
      checks: bundle.checks,
    };
  };
  await vi.waitFor(
    async () => expect((await result()).checkQueue).toMatchObject([{ state: 'skipped' }]),
    RUN_WAIT,
  );
  const tree = (await s.ws.changes(s.sessionId, { kind: 'run', runId })).to;
  if (!tree) throw new Error('Missing final tree');
  const manual = { kind: 'manual', sessionId: s.sessionId } as const;
  s.db
    .prepare("UPDATE background_checks SET fingerprint=?, reason='start_failed' WHERE run_id=?")
    .run(hash('unit'), runId);
  const partial = { summary: { kind: 'not_run', unconfirmed: 1 }, list: 'partial' };
  seedCheck(s, 'other_revision', tree, manual, stamp, { configRevision: 2 });
  expect.soft(await read()).toMatchObject(partial);
  seedCheck(s, 'other_executable', tree, manual, stamp, { fingerprint: hash('changed') });
  expect.soft(await read()).toMatchObject(partial);
  seedCheck(s, 'matching', tree, manual);
  const after = await read();
  expect(after).toMatchObject({
    summary: { kind: 'evaluated', passed: 1, evaluatedTotal: 1 },
    list: 'pass',
  });
  expect(after.checks.map((c) => c.qualifiesForRunEnd)).toEqual([false, false, false]);
});

it('keeps the newer error in both summaries when an earlier pass finishes late', async () => {
  const s = await setup();
  const runId = await s.finishRun();
  const tree = (await s.ws.changes(s.sessionId, { kind: 'run', runId })).to;
  assert(tree);
  const manual = { kind: 'manual', sessionId: s.sessionId } as const;
  seedCheck(s, 'late_pass', tree, manual, '2026-12-01T00:00:03.000Z');
  seedCheck(s, 'retry_error', tree, manual, '2026-12-01T00:00:02.000Z', {
    startedAt: '2026-12-01T00:00:01.000Z',
    state: 'error',
    verdict: 'inconclusive',
    exitCode: null,
    reason: 'start_failed',
  });
  const result = await s.ws.runResultBundle?.(s.sessionId, runId);
  assert(result);
  const status = (await (await s.call(`${s.api}/assistant/status`)).json()) as WorkspaceStatus;
  expect.soft(result.verdict?.checks).toMatchObject({ kind: 'not_run', unconfirmed: 1 });
  expect(status.finished.rows.find((row) => row.runId === runId)?.result?.checks).toBe('partial');
});

it('keeps a running manual recheck out of skipped handoff evidence', async () => {
  const s = await setup();
  await registerChecks(s, { unit: 'process.exit(0)' });
  const runId = await s.finishRun({ 'unit.cjs': 'process.exit(1)' });
  const result = await s.ws.runResultBundle?.(s.sessionId, runId);
  assert(result?.changes.kind === 'snapshot');
  await vi.waitFor(
    () => expect(skippedRunChecks(s.db, runId)).toMatchObject([{ commandId: 'unit' }]),
    RUN_WAIT,
  );
  const manual = { kind: 'manual', sessionId: s.sessionId } as const;
  seedCheck(s, 'running', result.changes.to, manual, null);
  expect((await s.ws.runResultBundle?.(s.sessionId, runId))?.verdict?.checks.kind).toBe('running');
  expect(skippedRunChecks(s.db, runId)).toEqual([]);
});

it('ends an advisory streak when another launch passes between matching rechecks', async () => {
  const { read, again } = await advisedRun('already_failing', true);
  expect((await read()).latest?.advisory).toBe('already_failing');
  again('other_launch', { fingerprint: hash('replacement') });
  again('failed_again');
  const latest = await read();
  expect(latest.list).toBe('fail');
  expect(latest.latest?.advisory).toBeUndefined();
  expect(latest.summary).toMatchObject({ kind: 'evaluated', passed: 0, evaluatedTotal: 1 });
});

it('refreshes a stored PR comparison when the same Head gets a later error', async () => {
  const s = await setup();
  const runId = await s.finishRun({ 'new.txt': 'new' });
  const { baseTree, headTree } = await s.ws.proofBrief(s.sessionId);
  const owner = { kind: 'manual', sessionId: s.sessionId } as const;
  seedCheck(s, 'baseline', baseTree, owner);
  seedCheck(s, 'failure', headTree, owner, stamp, { verdict: 'fail', exitCode: 1 });
  const views = async () =>
    recordedRuns(
      (await s.ws.verifications(s.sessionId)).map((view) => ({
        ...view,
        report: view.report ?? null,
      })),
    );
  const checks = { registered: [], runsNewestFirst: await views() };
  const inputs = new PrBlockInputs({
    db: s.db,
    bundle: s.ws.runResultBundle!.bind(s.ws),
    checks: () => checks,
    proof: ({ sessionId }) => s.ws.proofBrief(sessionId),
    git: async () => '',
  });
  await inputs.record(runId, s.sessionId);
  const read = () => inputs.forTree(s.sessionId, headTree);
  expect(read()?.proofBrief).toMatchObject({ value: { checks: [{ change: 'newly_failing' }] } });
  seedCheck(s, 'retry', headTree, owner, stamp, {
    state: 'error',
    verdict: 'inconclusive',
    reason: 'start_failed',
    exitCode: null,
  });
  checks.runsNewestFirst = await views();
  expect(read()).toMatchObject({
    testing: {
      value: {
        checks: [{ verificationId: 'retry', verdict: 'inconclusive', reason: 'start_failed' }],
      },
    },
    proofBrief: {
      value: {
        checks: [
          {
            change: 'comparison_unavailable',
            headVerificationId: 'retry',
            headReason: 'start_failed',
          },
        ],
      },
    },
  });
});

it('keeps different settings out of stored and refreshed PR attempt counts', async () => {
  const s = await setup();
  await registerChecks(s, {
    test: "if (require('node:fs').readFileSync('base.txt','utf8') !== 'fixed') process.exit(1)",
    unit: 'process.exit(0)',
  });
  s.duringRun((_, input) => {
    writeFileSync(join(s.copy, 'unit.cjs'), 'process.exit(1)');
    if (input.inputs.some((item) => item.name === 'Revision request'))
      writeFileSync(join(s.copy, 'base.txt'), 'fixed');
  });
  const { read } = await requiredRun(s, ['test'], { maxContinuations: 1 });
  await vi.waitFor(() => expect(read().phase).toBe('completed'), MULTI_CHECK_WAIT);
  const { currentRunId: runId } = read();
  const readBundle = s.ws.runResultBundle?.bind(s.ws);
  assert(readBundle);
  const bundle = await readBundle(s.sessionId, runId);
  assert(bundle.changes.kind === 'snapshot');
  const tree = bundle.changes.to;
  await vi.waitFor(
    () => expect(skippedRunChecks(s.db, runId)).toMatchObject([{ commandId: 'unit' }]),
    MULTI_CHECK_WAIT,
  );
  const manual = { kind: 'manual', sessionId: s.sessionId } as const;
  seedCheck(s, 'new_settings', tree, manual, stamp, { configRevision: 2 });
  const reports = (await s.ws.verifications(s.sessionId)).map((view) => ({
    ...view,
    report: view.report ?? null,
  }));
  const inputs = new PrBlockInputs({
    db: s.db,
    bundle: readBundle,
    checks: () => ({ registered: [], runsNewestFirst: recordedRuns(reports) }),
    git: async () => '',
  });
  await inputs.record(runId, s.sessionId);
  const stored = s.db
    .prepare(
      "SELECT json_extract(input_json,'$.attempt.value.this.checks') FROM pr_block_inputs WHERE run_id=?",
    )
    .pluck()
    .get(runId);
  assert(typeof stored === 'string');
  expect.soft(JSON.parse(stored)).toMatchObject({ passed: 1, notRun: 1 });
  const counts = () => inputs.forTree(s.sessionId, tree)?.attempt;
  expect.soft(counts()).toMatchObject({ value: { this: { checks: { passed: 1, notRun: 1 } } } });
  seedCheck(s, 'same_settings', tree, manual);
  expect(counts()).toMatchObject({ value: { this: { checks: { passed: 2, notRun: 0 } } } });
  seedCheck(s, 'rechecking', tree, manual, null);
  expect(counts()).toMatchObject({
    value: { this: { checks: { passed: 1, running: 1, notRun: 0 } } },
  });
});

it('keeps a pre-existing failure on an identical manual recheck until a pass', async () => {
  const { read, again } = await advisedRun('already_failing');
  const advised = {
    list: null,
    latest: { verdict: 'fail', advisory: 'already_failing' },
    summary: { kind: 'not_run' },
  };
  expect.soft(await read()).toMatchObject(advised);
  again('rerun');
  expect
    .soft(await read())
    .toMatchObject({ ...advised, latest: { ...advised.latest, verificationId: 'rerun' } });
  again('fixed', {});
  const pass = await read();
  expect(pass).toMatchObject({
    list: 'pass',
    latest: { verdict: 'pass' },
    summary: { passed: 1, evaluatedTotal: 1 },
  });
  expect(pass.latest?.advisory).toBeUndefined();
  again('regression');
  const regression = await read();
  expect(regression.list).toBe('fail');
  expect(regression.latest?.advisory).toBeUndefined();
});

it('keeps an unavailable baseline visible and inconclusive on the same failed recheck', async () => {
  const { read, again } = await advisedRun('baseline_unavailable');
  again('rerun');
  expect(await read()).toMatchObject({
    list: 'partial',
    latest: { verdict: 'fail', advisory: 'baseline_unavailable' },
    summary: { kind: 'not_run' },
  });
});

it.each([
  ['another executable', { fingerprint: hash('replacement') }],
  ['another revision', { configRevision: 2 }],
  ['an execution error', { state: 'error', verdict: 'not_evaluated', exitCode: null }],
] as const)('does not carry a previous failure across %s', async (_, change) => {
  const { read, again, failure } = await advisedRun('already_failing');
  again('changed', { ...failure, ...change });
  const result = await read();
  expect(result.latest?.advisory).toBeUndefined();
  if ('state' in change) {
    expect(result.list).toBe('partial');
    expect(result.summary).toMatchObject({ kind: 'not_run' });
  } else {
    expect(result.list).toBe('fail');
    expect(result.summary).toMatchObject({ passed: 0, evaluatedTotal: 1 });
  }
  again('original_command');
  const later = await read();
  expect(later.list).toBe('fail');
  expect(later.latest?.advisory).toBeUndefined();
});

it('reports only a failed check for the sidebar’s selected completion, without a new snapshot or inbox item', async () => {
  const s = await setup();
  const runId = await s.finishRun({ 'first.txt': 'one' });
  await vi.waitFor(() => expect(s.count('run_public_proofs')).toBe(1), RUN_WAIT);
  const tree = (await s.ws.changes(s.sessionId, { kind: 'run', runId })).to;
  assert(tree);
  const owner = { kind: 'manual' as const, sessionId: s.sessionId };
  const sidebar = () => s.ws.sessionSidebar('default');
  seedCheck(s, 'failure', tree, owner, stamp, { verdict: 'fail', exitCode: 1 });
  const snapshots = vi.spyOn(WorkspaceService.prototype, 'treeAsItStands');
  try {
    const rows = await sidebar();
    expect(rows).toMatchObject([
      {
        sessionId: s.sessionId,
        readState: { latestRunId: runId },
        checksFailed: true,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain('private check output');
    expect(await s.ws.inbox('default')).toEqual([]);
    seedCheck(s, 'passed', tree, owner);
    expect((await sidebar())[0]).not.toHaveProperty('checksFailed');
    seedCheck(s, 'waiting', tree, owner, null);
    expect((await sidebar())[0]).not.toHaveProperty('checksFailed');
    s.db
      .prepare(`UPDATE verifications SET state='error', ended_at=?,
      report_json=json_set(report_json, '$.state', 'error', '$.endedAt', ?) WHERE id='waiting'`)
      .run(stamp, stamp);
    expect((await sidebar())[0]).not.toHaveProperty('checksFailed');
    expect(snapshots).not.toHaveBeenCalled();
  } finally {
    snapshots.mockRestore();
  }
  seedCheck(s, 'another_failure', tree, owner, stamp, { verdict: 'fail', exitCode: 1 });
  expect((await sidebar())[0]?.checksFailed).toBe(true);
  const newer = await s.finishRun({ 'newer.txt': 'updated' });
  const latest = (await sidebar())[0];
  expect(latest?.readState.latestRunId).toBe(newer);
  expect(latest).not.toHaveProperty('checksFailed');
});

it('shows failed checks and unapplied files before truncating assistant results to 20 conversations', async () => {
  const s = await setup();
  const runId = await s.finishRun({ 'first.txt': 'one', 'second.txt': 'two' });
  const tree = (await s.ws.changes(s.sessionId, { kind: 'run', runId })).to;
  assert(tree);
  const status = async () =>
    ((await (await s.call(s.api + '/assistant/status')).json()) as WorkspaceStatus).finished.rows;
  for (let n = 0; n < 21; n++) {
    const newer = await s.repo.createSession({ projectId: 'default', title: 'Other work ' + n });
    assert(newer.ok);
    s.db
      .prepare(`INSERT INTO conversation_completions(session_id,run_id,event_id,at,outcome)
      VALUES (?,?,?,?,'succeeded')`)
      .run(newer.session.sessionId, 'other_' + n, 'event_' + n, '2026-12-01T00:00:01.000Z');
  }
  const expected = { changedFiles: 2, checks: null, unapplied: true };
  await vi.waitFor(
    async () => expect((await status())[0]).toMatchObject({ runId, result: expected }),
    { timeout: 5000 },
  );
  const owner = { kind: 'manual' as const, sessionId: s.sessionId };
  seedCheck(s, 'unit_failed', tree, owner);
  s.db
    .prepare(`UPDATE verifications SET state='failed', exit_code=1,
    report_json=json_set(report_json,'$.verdict','fail','$.exitCode',1) WHERE id='unit_failed'`)
    .run();
  seedCheck(s, 'comparison', tree, { kind: 'background', runId, base: true });
  const failed = { ...expected, checks: 'fail' };
  expect((await status())[0]?.result).toEqual(failed);
  const assistant = await s.repo.createSession({ projectId: 'assistant', title: 'Status' });
  assert(assistant.ok);
  let result: unknown;
  const asked = await s.start(async (host) => {
    result = await host.invokeTool({ name: 'workspace_status', args: {} });
  }, assistant.session.sessionId);
  expect(asked.status).toBe(201);
  await vi.waitFor(() => expect(result).toBeDefined(), RUN_WAIT);
  expect(result).toMatchObject({
    ok: true,
    result: {
      finished: {
        rows: expect.arrayContaining([expect.objectContaining({ runId, result: failed })]),
        more: 2,
      },
    },
  });
  expect(JSON.stringify(result)).not.toContain('private check output');
  expect(await s.ws.inbox('default')).toEqual([]);

  expect((await s.apply(await s.command(runId))).status).toBe(201);
  expect((await status())[0]?.result).toEqual({ ...failed, unapplied: false });
  seedCheck(s, 'unit_passed', tree, owner);
  expect((await status()).at(-1)).toMatchObject({
    runId,
    result: { ...expected, checks: 'pass', unapplied: false },
  });
  seedCheck(s, 'unit_retry', tree, owner, null);
  expect((await status()).at(-1)?.result?.checks).toBe('waiting');
  s.db.prepare("UPDATE verifications SET state='error' WHERE id='unit_retry'").run();
  expect((await status()).at(-1)?.result?.checks).toBe('partial');
  s.db.prepare('UPDATE result_run_targets SET end_tree=NULL WHERE run_id=?').run(runId);
  expect((await status()).at(-1)?.result).toEqual({
    changedFiles: null,
    checks: null,
    unapplied: null,
  });
});

it('keeps a partial apply active and its finished review evidence out of the Inbox', async () => {
  const s = await setup();
  const previous = await s.finishRun();
  const runId = await s.finishRun({ 'review.txt': 'changed' });
  const id = s.sessionId;
  const tree = (await s.ws.changes(id, { kind: 'run', runId })).to;
  const exec = Object.keys(s.server.coordinator.getSnapshot(runId).projection.executions)[0];
  assert(tree && exec);
  seedCheck(s, 'failed_check', tree, { kind: 'manual', sessionId: id });
  s.db
    .prepare(`UPDATE verifications SET state='failed',exit_code=1,
    report_json=json_set(report_json,'$.verdict','fail','$.exitCode',1) WHERE id='failed_check'`)
    .run();
  s.db
    .prepare(`INSERT INTO file_operations
    (id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at)
    VALUES ('write',?,?,?,'tool','write','review.txt','applied',?,?)`)
    .run(id, runId, exec, stamp, stamp);
  const proposal = (owner: string) => {
    const summary = { runId: owner, executionId: exec, title: `${owner} proposal` };
    s.db
      .prepare(
        `INSERT INTO lsp_proposals (id,session_id,content_json,summary_json,content_hash,state,outcomes_json,created_at,updated_at) VALUES (?,?,?,?,?,'pending','[]',?,?)`,
      )
      .run(owner, id, JSON.stringify(summary), JSON.stringify(summary), hash(owner), stamp, stamp);
  };
  proposal(runId);
  proposal(previous);
  s.db
    .prepare(`INSERT INTO review_decisions
    (id,session_id,from_tree,to_tree,decision,note,created_at) VALUES ('approval',?,'before',?,'approved','',?)`)
    .run(id, tree, '2026-12-02T00:00:00.000Z');
  s.db
    .prepare(`INSERT INTO integrations
    (id,session_id,decision_id,from_tree,to_tree,state,created_at,updated_at)
    VALUES ('partial_apply',?,'approval','before',?,'partial',?,?)`)
    .run(id, tree, stamp, '2026-12-03T00:00:00.000Z');
  s.db
    .prepare(`INSERT INTO pull_request_watches
    (session_id,branch,number,url,base,head_sha,failed_checks_json,conflicting,needs,started_at)
    VALUES (?,?,32,'https://github.com/example/repo/pull/32','main',?,'[]',0,'remarks',?)`)
    .run(
      id,
      execFileSync('git', ['branch', '--show-current'], { cwd: s.copy }).toString().trim(),
      'a'.repeat(40),
      stamp,
    );
  expect.soft((await s.ws.inbox('default')).map((i) => i.kind).sort()).toEqual([]);
  expect.soft((await s.repo.getSession(id))?.triage).toBeUndefined();
  const result = await (await s.bundle(runId)).json();
  expect.soft(result).toMatchObject({
    changes: { files: [{ path: 'review.txt' }] },
    checks: [{ verificationId: 'failed_check', verdict: 'fail', match: 'end_tree' }],
    integrations: [],
    proposals: [
      {
        proposalId: runId,
        executionId: exec,
        title: `${runId} proposal`,
        hash: hash(runId),
        state: 'pending',
      },
    ],
    sessionReview: {
      check: { verificationId: 'failed_check', name: 'Unit', tree, state: 'failed' },
      integration: { integrationId: 'partial_apply', state: 'partial' },
      pullRequest: { number: 32, headSha: 'a'.repeat(40), reason: 'remarks' },
    },
  });
  expect.soft(await (await s.bundle(previous)).json()).toMatchObject({
    proposals: [{ proposalId: previous }],
    sessionReview: null,
    checks: [],
    integrations: [],
  });
  expect(s.db.prepare('SELECT needs FROM pull_request_watches WHERE session_id=?').get(id)).toEqual(
    { needs: 'remarks' },
  );
});

it('feeds both badges the union of project rows, including uncertain outcomes after the Run ended and no queued request', async () => {
  const s = await setup();
  const ended = await s.finishRun();
  const id = s.sessionId;
  const copy = await s.ws.worktree(id);
  assert(copy);
  const at = stamp;
  s.db
    .prepare(`INSERT INTO file_operations
    (id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at)
    VALUES ('write',?,?,'exec','call','write','relative.txt','uncertain',?,?)`)
    .run(id, ended, at, at);
  const target = {
    sessionId: id,
    copyGeneration: copy.copyGeneration,
    projectId: 'default',
    hostId: 'local',
    bindingId: copy.bindingId,
  };
  s.db
    .prepare(`INSERT INTO workbench_operations
    (operation_id,request_hash,target_json,kind,state,created_at,updated_at)
    VALUES ('terminal','hash',?,'terminal','uncertain',?,?)`)
    .run(JSON.stringify(target), at, at);
  s.db
    .prepare(`INSERT INTO workspace_access (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state)
    VALUES ('user','terminal',?,?,?,1,'uncertain')`)
    .run(id, s.copy, copy.copyGeneration);
  const project = await s.repo.createProject({ name: 'Second' });
  assert(project.ok);
  const second = await s.repo.createSession({
    projectId: project.project.projectId,
    title: 'Second',
  });
  assert(second.ok);
  const sid = second.session.sessionId;
  for (const text of ['one private queued request', 'second private request']) {
    const added = await s.repo.addSessionEntry(sid, { state: 'queued', intent: 'queue', text });
    assert(added.ok);
  }
  s.db.prepare('UPDATE work_sessions SET auto_start=0 WHERE id=?').run(sid);
  for (const status of ['paused', 'awaiting_user', 'pausing', 'failed']) {
    s.db
      .prepare(`INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id)
      SELECT ?,?,spec_hash,snapshot_json,?,0,projection_json,?,?,? FROM runs WHERE id=?`)
      .run(status, 'request_' + status, status, at, project.project.projectId, sid, ended);
  }
  s.db
    .prepare(`INSERT INTO review_decisions
    (id,session_id,from_tree,to_tree,decision,note,created_at) SELECT 'approval',session_id,base_tree,base_tree,'approved','',? FROM session_worktrees WHERE session_id=?`)
    .run(at, id);
  expect((await s.repo.getSession(id))?.triage).toBeUndefined();
  const original = await s.ws.inbox('default');
  const other = await s.ws.inbox(project.project.projectId);
  expect
    .soft(original.map((i) => i.kind).sort())
    .toEqual(['uncertain_terminal', 'uncertain_write']);
  expect
    .soft(
      other
        .filter((i) => i.kind === 'decision')
        .map((i) => [i.runId, i.detail])
        .sort(),
    )
    .toEqual([
      ['awaiting_user', null],
      ['paused', 'paused'],
    ]);
  expect.soft(other.map((i) => i.kind)).toEqual(['decision', 'decision']);
  const feed = await s.call(s.api + '/inbox');
  expect(feed.status).toBe(200);
  const rows = await feed.json();
  const order = (items: typeof other) => items.map((i) => JSON.stringify(i)).sort();
  expect(order(rows)).toEqual(order([...original, ...other]));
  expect(rows).toHaveLength(4);
  assert(s.ws.allInbox);
  expect(await s.ws.allInbox()).toEqual(rows);
  s.db.prepare('UPDATE projects SET archived_at=? WHERE id=?').run(at, project.project.projectId);
  expect(await s.ws.inbox(project.project.projectId)).toEqual([]);
  expect(order(await (await s.call(s.api + '/inbox')).json())).toEqual(order(original));
  s.db.prepare("UPDATE workspace_access SET state='released' WHERE owner_id='terminal'").run();
  expect((await s.repo.getSession(id))?.triage).toBeUndefined();
  s.db.prepare("UPDATE file_operations SET state='applied' WHERE id='write'").run();
  expect(await s.ws.inbox('default')).toEqual([]);
  expect((await s.repo.getSession(id))?.triage).toMatchObject({
    settled: true,
    reason: 'proof_approved',
  });
});

it('on a local host a run beside an unconfirmed terminal starts and writes, its result is owner_unconfirmed with unknown authors, and Needs you stays empty', async () => {
  const s = await setup(true, {}, true);
  const copy = await s.ws.worktree(s.sessionId);
  assert(copy);
  const target = {
    sessionId: s.sessionId,
    copyGeneration: copy.copyGeneration,
    projectId: 'default',
    hostId: 'local',
    bindingId: copy.bindingId,
  };
  s.db
    .prepare(`INSERT INTO workbench_operations
    (operation_id,request_hash,target_json,kind,state,created_at,updated_at)
    VALUES ('terminal','hash',?,'terminal','uncertain',?,?)`)
    .run(JSON.stringify(target), stamp, stamp);
  s.db
    .prepare(`INSERT INTO workspace_access (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state)
    VALUES ('user','terminal',?,?,?,1,'uncertain')`)
    .run(s.sessionId, s.copy, copy.copyGeneration);
  const runId = await s.finishRun(
    { 'beside.txt': 'written beside the terminal\n' },
    routingDiagram('beside.txt'),
  );
  const bundle = await (await s.bundle(runId)).json();
  expect(bundle.ownerUnconfirmed).toBe(true);
  for (const options of [{ runId }, {}]) {
    const brief = await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      ...options,
    });
    expect(brief.details?.presentation).toMatchObject({
      provisional: true,
      ownerUnconfirmed: true,
      run: { runId, matches: false },
      excerpts: [{ path: 'beside.txt' }],
      sources: [],
    });
    expect(brief.extraBlocks).toEqual([]);
  }
  expect(bundle.changes).toMatchObject({
    kind: 'snapshot',
    files: [expect.objectContaining({ path: 'beside.txt', provenance: 'unknown' })],
  });
  expect(await s.ws.inbox('default')).toEqual([]);
  s.db.prepare("UPDATE workspace_access SET state='released' WHERE owner_id='terminal'").run();
  const after = await s.finishRun({ 'after.txt': 'after the terminal settled\n' });
  const settled = await (await s.bundle(after)).json();
  expect(settled.ownerUnconfirmed).toBe(false);
  expect(settled.changes.files).toEqual([
    expect.objectContaining({ path: 'after.txt', provenance: 'external_observed' }),
  ]);
});

it.each(['next run', 'new copy', 'same tree'])(
  'keeps delayed completion evidence on its own run after a %s',
  async (after) => {
    const s = await setup();
    const release = new Gate();
    const entered = new Gate();
    const saved = new Gate();
    const record = PrBlockInputs.prototype.record;
    const hold = vi.spyOn(PrBlockInputs.prototype, 'record').mockImplementationOnce(async function (
      this: PrBlockInputs,
      runId,
      sessionId,
    ) {
      entered.open();
      await release.wait();
      await record.call(this, runId, sessionId);
      saved.open();
    });
    const exported = async (runId: string) =>
      (await (await s.post(s.api + '/runs/' + runId + '/export', {})).json()).proofBrief;
    const digest = (runId: string) =>
      s.db
        .prepare<[string], { head: string | null; count: number | null }>(
          `SELECT json_extract(input_json,'$.proofBrief.value.brief.headTree') head,
          json_extract(input_json,'$.proofBrief.value.criteria.count') count
          FROM pr_block_inputs WHERE run_id=?`,
        )
        .get(runId);
    try {
      const initial = await s.repo.getSession(s.sessionId);
      assert(initial);
      assert(
        (
          await s.repo.updateSession(s.sessionId, {
            expectedRevision: initial.revision,
            criteria: ['First criterion'],
          })
        ).ok,
      );
      const first = await s.finishRun({ 'old.txt': 'first' });
      await entered.wait();
      const firstTree = (await s.ws.runSnapshots(s.sessionId)).find(
        (point) => point.runId === first && point.phase === 'end',
      )?.tree;
      assert(firstTree);
      if (after === 'same tree')
        seedCheck(s, 'original_pass', firstTree, { kind: 'background', runId: first });
      if (after === 'new copy') {
        const copy = await s.ws.worktree(s.sessionId);
        assert(copy);
        const plan = await s.ws.removalPlan(s.sessionId);
        await s.ws.removeWorktree(
          s.sessionId,
          copy.copyGeneration,
          plan.lossConfirmation ?? undefined,
        );
        await s.ws.createWorktree(s.sessionId);
        writeFileSync(join(s.copy, 'replacement.txt'), 'different generation');
        release.open();
        await saved.wait();
        expect(await exported(first)).toBeNull();
        expect(digest(first)?.head ?? null).toBeNull();
        return;
      }
      const current = await s.repo.getSession(s.sessionId);
      assert(current);
      assert(
        (
          await s.repo.updateSession(s.sessionId, {
            expectedRevision: current.revision,
            criteria: ['Later criterion', 'Another criterion'],
          })
        ).ok,
      );
      const later = await s.finishRun(after === 'same tree' ? {} : { 'new.txt': 'second' });
      await vi.waitFor(() => expect(digest(later)?.count).toBe(2), RUN_WAIT);
      const laterProof = await exported(later);
      if (after === 'same tree') {
        seedCheck(s, 'later_failure', firstTree, { kind: 'background', runId: later }, stamp, {
          verdict: 'fail',
          exitCode: 1,
        });
        const current = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true });
        expect(current.checksCompare.rows).toMatchObject([{ head: { verdict: 'fail' } }]);
      }
      const before = s.count('run_public_proofs');
      writeFileSync(join(s.copy, 'outside.txt'), 'unrelated work');
      release.open();
      await saved.wait();
      expect.soft(await exported(first)).toMatchObject({
        headTree: firstTree,
        criteriaMatrix: { rows: [{ text: 'redacted' }] },
        ...(after === 'same tree'
          ? { checksCompare: { rows: [{ head: { verdict: 'pass' } }] } }
          : {}),
      });
      expect.soft(await exported(later)).toEqual(laterProof);
      expect(s.count('run_public_proofs')).toBe(before + 1);
      if (after === 'same tree') expect(digest(first)).toBeUndefined();
      else expect(digest(first)).toEqual({ head: firstTree, count: 1 });
      expect(digest(later)).toEqual({ head: laterProof.headTree, count: 2 });
    } finally {
      release.open();
      hold.mockRestore();
    }
  },
);

it('opens only recorded run evidence without taking a session snapshot or publishing a proof', async () => {
  const s = await setup();
  const id = await s.finishRun({ 'one.txt': 'original' });
  await vi.waitFor(() => expect(s.count('run_public_proofs')).toBe(1), RUN_WAIT);
  writeFileSync(join(s.copy, 'new.txt'), 'unrelated');
  const snapshots = vi.spyOn(WorkspaceService.prototype, 'treeAsItStands');
  try {
    const result = await s.ws.runResultBundle?.(s.sessionId, id, { scope: 'run' });
    expect.soft(result).toMatchObject({
      sessionId: s.sessionId,
      runId: id,
      status: 'succeeded',
      sessionReview: null,
      changes: { kind: 'snapshot', files: [{ path: 'one.txt' }] },
    });
    expect.soft(snapshots).not.toHaveBeenCalled();
    expect(s.count('run_public_proofs')).toBe(1);
    for (const suffix of ['?scope=latest', '?scope=run&scope=run', '?scope=run&runId=other'])
      expect((await s.get(`/runs/${id}/result-bundle${suffix}`)).status).toBe(400);
    for (const suffix of ['?readOnly=false', '?readOnly=1', '?readOnly=true&readOnly=true'])
      expect((await s.get('/proof-brief' + suffix)).status).toBe(400);
    expect((await s.get('/proof-brief?readOnly=true')).headers.get('cache-control')).toBe(
      'private, no-store',
    );
    expect(s.count('run_public_proofs')).toBe(1);
  } finally {
    snapshots.mockRestore();
  }
});

it('shows missing end evidence as unavailable and never substitutes the live tree or fabricates a capture', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'one.txt': 'done' });
  expect(await (await s.bundle(run)).json()).toMatchObject({
    changes: { kind: 'snapshot' },
    verdict: { checks: { kind: 'unconfigured' } },
  });
  const points = (await s.ws.checkpoints(s.sessionId)).checkpoints;
  const end = points.find((p) => p.runId === run && p.kind === 'after_run');
  assert(end);
  for (const ref of [`runs/${run}/end`, `checkpoints/${hash(end.checkpointId)}`])
    execFileSync('git', ['update-ref', '-d', `refs/corral/${s.sessionId}/${ref}`], { cwd: s.copy });
  const unchanged = await s.ws.proofBrief(s.sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(unchanged.details?.presentation?.run).toMatchObject({ runId: run, matches: false });
  expect(unchanged.details?.presentation?.combined).toBeUndefined();
  s.db.prepare("DELETE FROM run_snapshots WHERE run_id=? AND phase='end'").run(run);
  s.db.prepare("DELETE FROM file_checkpoints WHERE run_id=? AND kind='after_run'").run(run);
  writeFileSync(join(s.copy, 'later.txt'), 'later');
  const res = await s.bundle(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    runId: run,
    changes: { kind: 'unavailable', reason: 'snapshot_missing' },
    captures: [],
    checks: [],
  });
});

it('keeps a direct Run on the original and does not offer a made-up restore point or an apply', async () => {
  const s = await setup(false);
  const { cursor } = await s.ws.runCompletions(undefined, { inApp: true });
  const run = await s.finishRun();
  expect((await s.ws.runCompletions(cursor, { inApp: true })).inAppFacts).toEqual([
    { sessionId: s.sessionId, runId: run, outcome: 'succeeded', destination: 'brief' },
  ]);
  expect(await s.ws.runResultBundle?.(s.sessionId, run, { scope: 'run' })).toMatchObject({
    runId: run,
    source: 'direct',
    sessionReview: null,
    changes: { kind: 'unavailable', reason: 'no_command' },
  });
  expect(s.count('run_public_proofs')).toBe(0);
  await s.ws.createWorktree(s.sessionId);
  const result = await s.bundle(run);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    source: 'direct',
    restorePoint: null,
    captures: [],
    changes: { kind: 'unavailable', reason: 'no_command' },
  });
  const plan = await s.preview(run);
  expect(plan.status).toBe(403);
  expect(await plan.json()).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
});

it('discloses the earlier, selected and outside-Run intervals in the whole-copy plan before consent', async () => {
  const s = await setup();
  await s.finishRun({ 'previous.txt': 'prior', 'base.txt': 'earlier value' });
  writeFileSync(join(s.copy, 'human.txt'), 'outside this Run');
  const run = await s.finishRun({ 'base.txt': 'built on earlier value', 'result.txt': 'new' });
  const { operationId: _operationId, ...expected } = await s.command(run);
  const res = await s.preview(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    ...expected,
    files: [
      {
        path: 'base.txt',
        outcome: 'apply',
        origins: expect.arrayContaining([
          { kind: 'run', sessionId: s.sessionId, runId: run, relation: 'selected' },
        ]),
      },
      { path: 'human.txt', origins: expect.arrayContaining([{ kind: 'outside_run' }]) },
      {
        path: 'previous.txt',
        origins: expect.arrayContaining([
          expect.objectContaining({ kind: 'run', relation: 'earlier' }),
        ]),
      },
      { path: 'result.txt', action: 'write', outcome: 'apply', reason: null },
    ],
  });
  expect(s.count('review_decisions')).toBe(0);
  expect(s.count('integrations')).toBe(0);
  expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
});

it('approves and writes once across concurrent submissions, a lost answer, and a stale retry', async () => {
  const s = await setup();
  await s.finishRun({ 'previous.txt': 'prior' });
  writeFileSync(join(s.copy, 'human.txt'), 'person');
  const run = await s.finishRun({ 'result.txt': 'new' });
  const command = await s.command(run);
  let writes = 0;
  io.beforeMutation = async (to) => {
    if (to === join(s.original, 'result.txt')) writes++;
  };
  const responses = await Promise.all([s.apply(command), s.apply(command)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
  const [receipt, duplicate] = await Promise.all(responses.map((r) => r.json()));
  expect(duplicate).toEqual(receipt);
  expect(receipt).toMatchObject({
    operationId: command.operationId,
    integrationId: command.operationId,
    approval: {
      decisionId: expect.any(String),
      approvedAt: expect.any(String),
      scope: command.scope,
      target: command.target,
      copyTree: command.copyTree,
      originalsHash: command.originalsHash,
      files: ['human.txt', 'previous.txt', 'result.txt'].map((path) => ({
        path,
        outcome: 'apply',
      })),
    },
    beforeCheckpointId: expect.any(String),
    state: 'applied',
    files: ['human.txt', 'previous.txt', 'result.txt'].map((path) => ({
      path,
      outcome: 'applied',
    })),
  });
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('new');
  expect(readFileSync(join(s.original, 'previous.txt'), 'utf8')).toBe('prior');
  expect(readFileSync(join(s.original, 'human.txt'), 'utf8')).toBe('person');
  writeFileSync(join(s.original, 'result.txt'), 'later original edit');
  writeFileSync(join(s.copy, 'result.txt'), 'later copy edit');
  const retry = await s.apply(command);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(receipt);
  expect(await (await s.get(`/integrations/${command.operationId}`)).json()).toEqual(receipt);
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('later original edit');
  expect(writes).toBe(1);
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
  const different = await s.apply({ ...command, copyTree: 'a'.repeat(40) });
  expect(different.status).toBe(409);
  expect(await different.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });
});

it.each(['copy_changed', 'original_changed', 'generation'] as const)(
  'refuses %s before approval or any original write',
  async (changed) => {
    const s = await setup();
    const run = await s.finishRun({ 'base.txt': 'result', 'new.txt': 'new' });
    const command = await s.command(run);
    if (changed === 'copy_changed') writeFileSync(join(s.copy, 'base.txt'), 'later');
    else if (changed === 'original_changed') writeFileSync(join(s.original, 'base.txt'), 'outside');
    else {
      const plan = await s.ws.removalPlan(s.sessionId);
      await s.ws.removeWorktree(
        s.sessionId,
        command.target.copyGeneration,
        plan.lossConfirmation ?? undefined,
      );
      const replacement = await s.ws.createWorktree(s.sessionId);
      expect(replacement.copyGeneration).toBeGreaterThan(command.target.copyGeneration);
      writeFileSync(join(s.copy, 'base.txt'), 'result');
      writeFileSync(join(s.copy, 'new.txt'), 'new');
      expect((await s.ws.changes(s.sessionId, { kind: 'session' })).to).toBe(command.copyTree);
    }
    const before = s.count('file_checkpoints');
    const res = await s.apply(command);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: {
        code: 'REVISION_CONFLICT',
        reason: changed === 'generation' ? 'copy_changed' : changed,
      },
    });
    expect(existsSync(join(s.original, 'new.txt'))).toBe(false);
    expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe(
      changed === 'original_changed' ? 'outside' : 'initial\n',
    );
    expect(s.count('review_decisions')).toBe(0);
    expect(s.count('integrations')).toBe(0);
    expect(s.count('file_checkpoints')).toBe(before);
  },
);

it('records the approval separately when one file is written and another changes during apply', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'a.txt': 'a', 'b.txt': 'b' });
  let changed: string | undefined;
  io.beforeMutation = async (to) => {
    if (changed || ![join(s.original, 'a.txt'), join(s.original, 'b.txt')].includes(to)) return;
    changed = to === join(s.original, 'a.txt') ? 'b.txt' : 'a.txt';
    writeFileSync(join(s.original, changed), 'external edit');
  };
  const res = await s.apply(await s.command(run));
  expect(res.status).toBe(201);
  const receipt = await res.json();
  expect(receipt.approval.files).toMatchObject(
    ['a.txt', 'b.txt'].map((path) => ({ path, action: 'write', outcome: 'apply', reason: null })),
  );
  assert(changed);
  expect(receipt.state).toBe('partial');
  expect((await s.repo.getSession(s.sessionId))?.triage).toBeUndefined();
  expect(await (await s.call(s.api + '/assistant/status')).json()).toMatchObject({
    finished: { rows: [{ runId: run, result: { unapplied: true } }] },
  });
  expect(receipt.files).toContainEqual({
    path: changed,
    action: 'write',
    outcome: 'conflict',
    reason: 'original_changed',
  });
  expect(receipt.files).toContainEqual({
    path: changed === 'a.txt' ? 'b.txt' : 'a.txt',
    action: 'write',
    outcome: 'applied',
    reason: null,
  });
  expect(await (await s.bundle(run)).json()).toMatchObject({
    integrations: [{ operationId: receipt.operationId, runId: run, state: 'partial' }],
    sessionReview: { integration: null },
  });
  expect(await s.ws.inbox('default')).toEqual([]);
  expect(readFileSync(join(s.original, changed), 'utf8')).toBe('external edit');
});

it('retains consent and a failed result when the approved original write fails', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  let approvedAtWrite = 0;
  io.beforeMutation = async (to) => {
    if (to === join(s.original, 'result.txt')) {
      approvedAtWrite = s.count('review_decisions');
      throw Object.assign(new Error('fixture write failed'), { code: 'EIO' });
    }
  };
  const res = await s.apply(command);
  expect(res.status).toBe(201);
  expect(approvedAtWrite).toBe(1);
  const receipt = await res.json();
  expect(receipt).toMatchObject({
    state: 'failed',
    approval: { decisionId: expect.any(String), files: [{ path: 'result.txt', outcome: 'apply' }] },
    files: [{ path: 'result.txt', action: 'write', outcome: 'failed', reason: 'write_failed' }],
  });
  io.beforeMutation = undefined;
  expect(await (await s.apply(command)).json()).toEqual(receipt);
  expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
});

it('does not settle newer changes when approving a prior empty Run', async () => {
  const s = await setup();
  const runId = await s.finishRun();
  const { from, to } = await s.ws.changes(s.sessionId, { kind: 'run', runId });
  expect(from).toBe(to);
  await s.finishRun({ 'unapplied.txt': 'new' });
  const approval = await s.post(`${s.base}/decisions`, {
    runId,
    from,
    to,
    expectedCopyGeneration: (await s.ws.worktree(s.sessionId))?.copyGeneration,
    decision: 'approved',
    note: '',
  });
  expect(approval.status).toBe(201);
  expect((await s.repo.getSession(s.sessionId))?.triage).toBeUndefined();
});

it('preserves approve-only and refuses to widen a Run decision into a legacy whole-copy apply', async () => {
  const s = await setup();
  writeFileSync(join(s.copy, 'unrelated.txt'), 'earlier');
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  const runChanges = await s.ws.changes(s.sessionId, { kind: 'run', runId: command.scope.runId });
  const approval = await s.post(`${s.base}/decisions`, {
    runId: command.scope.runId,
    from: runChanges.from,
    to: runChanges.to,
    expectedCopyGeneration: command.target.copyGeneration,
    decision: 'approved',
    note: '',
  });
  expect(approval.status).toBe(201);
  const { decisionId } = await approval.json();
  expect((await s.repo.getSession(s.sessionId))?.triage).toBeUndefined();
  expect(s.count('integrations')).toBe(0);
  const legacy = await s.apply({ decisionId });
  expect(legacy.status).toBe(409);
  expect(await legacy.json()).toMatchObject({
    error: { code: 'REVISION_CONFLICT', reason: 'scope_mismatch' },
  });
  expect(existsSync(join(s.original, 'unrelated.txt'))).toBe(false);
  expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
  expect((await s.apply(command)).status).toBe(201);
  expect((await s.repo.getSession(s.sessionId))?.triage).toMatchObject({
    settled: true,
    reason: 'proof_approved',
  });
});

it('refuses an apply racing an admitted Run without creating a decision', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  const holding = new Gate();
  try {
    const active = await s.start(() => holding.wait());
    expect(active.status).toBe(201);
    const res = await s.apply(command);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'RUN_ALREADY_ACTIVE' } });
    expect(s.count('review_decisions')).toBe(0);
    expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
  } finally {
    holding.open();
  }
});

it('finishes an admitted apply once after disconnection and excludes a new writer until settlement', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  const entered = new Gate();
  const release = new Gate();
  io.beforeMutation = async (to) => {
    if (to === join(s.original, 'result.txt')) {
      entered.open();
      await release.wait();
    }
  };
  const connection = new AbortController();
  const submitted = s.apply(command, connection.signal).then(
    (r) => r.status,
    () => 0,
  );
  try {
    expect(await Promise.race([entered.wait().then(() => 'writing'), submitted])).toBe('writing');
    connection.abort();
    const competing = await s.start();
    expect(competing.status).toBe(409);
    expect(JSON.stringify(await competing.json())).toContain('RUN_ALREADY_ACTIVE');
  } finally {
    release.open();
    await submitted;
  }
  const stored = await vi.waitUntil(
    async () => {
      const res = await s.get(`/integrations/${command.operationId}`);
      if (!res.ok) return false;
      const receipt = await res.json();
      return receipt.state === 'applied' && receipt;
    },
    { timeout: 10_000 },
  );
  expect(await (await s.apply(command)).json()).toEqual(stored);
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
});

it('exposes only recorded direct-command changes and uses the existing original-target restore plan', async () => {
  const bind = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup(false);
  const files = bind.mock.contexts[0];
  bind.mockRestore();
  assert(files instanceof WorkspaceService);
  const entered = new Gate(),
    release = new Gate();
  const started = await s.start(async () => {
    entered.open();
    await release.wait();
  });
  expect(started.status).toBe(201);
  const { runId: run } = (await started.json()) as { runId: string };
  try {
    await entered.wait();
    const executionId = Object.keys(s.server.coordinator.getSnapshot(run).projection.executions)[0];
    assert(executionId);
    const request = {
      runId: run,
      executionId,
      attemptNo: 1,
      effectId: 'direct_change',
      request: { command: "printf 'recorded' > direct.txt" },
    };
    const live = { aborted: false, onCancel: () => () => {} };
    const plan = await files.planCommand(request, live);
    const outcome = await files.runCommand(request, plan, null, live);
    expect(outcome.exitCode).toBe(0);
    expect(readFileSync(join(s.original, 'direct.txt'), 'utf8')).toBe('recorded');
  } finally {
    release.open();
  }
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const point = (await s.ws.checkpoints(s.sessionId)).checkpoints.find(
    (p) => p.runId === run && p.kind === 'before_run' && p.target === 'original',
  );
  assert(point?.manifestHash);
  writeFileSync(join(s.original, 'outside.txt'), 'external later write');
  const plan = await s.post(`${s.base}/checkpoints/plan`, {
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(plan.status).toBe(200);
  expect(await plan.json()).toMatchObject({
    target: 'original',
    files: [{ path: 'direct.txt' }],
    excludedCounts: { ambiguous: expect.any(Number), unfinished: 0 },
  });
  expect(readFileSync(join(s.original, 'outside.txt'), 'utf8')).toBe('external later write');
  const privateEnd = await files.runEndEvidence.readRunEndEvidence({
    sessionId: s.sessionId,
    runId: run,
  });
  expect(privateEnd).toMatchObject({
    availability: 'available',
    baseTree: null,
    endTree: null,
    target: { mode: 'direct' },
    before: { checkpointId: point.checkpointId },
    after: null,
  });
  assert(privateEnd.observationId);
  const pinned = { observationId: privateEnd.observationId, maxFiles: 8, maxBytes: 128 };
  expect(
    await files.runEndEvidence.readPinnedChanges({
      ...pinned,
      paths: ['direct.txt', 'outside.txt'],
    }),
  ).toMatchObject({
    status: 'truncated',
    reason: 'direct_unobserved',
    files: [{ path: 'direct.txt', afterText: 'recorded' }],
  });
  expect(
    await files.runEndEvidence.withCurrentRunEndTarget(
      privateEnd.observationId,
      (db) => db.inTransaction,
    ),
  ).toEqual({ status: 'current', value: true });
  writeFileSync(join(s.original, 'direct.txt'), 'later direct edit');
  const commit = vi.fn();
  expect(
    await files.runEndEvidence.withCurrentRunEndTarget(privateEnd.observationId, commit),
  ).toEqual({ status: 'target_changed' });
  expect(commit).not.toHaveBeenCalled();
  expect((await files.runEndEvidence.readPinnedChanges(pinned)).files[0]?.afterText).toBe(
    'recorded',
  );
  const res = await s.bundle(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    source: 'direct',
    changes: {
      kind: 'snapshot',
      from: expect.stringMatching(/^[0-9a-f]{40}$/),
      to: expect.stringMatching(/^[0-9a-f]{40}$/),
      files: [{ path: 'direct.txt', status: 'added', provenance: 'external_observed' }],
      partial: [],
    },
    restorePoint: {
      target: 'original',
      checkpointId: point.checkpointId,
      manifestHash: point.manifestHash,
    },
  });
});

it('rejects an unknown Run in the session and a running Run before returning finished evidence', async () => {
  const s = await setup();
  const holding = new Gate();
  try {
    const start = await s.start(() => holding.wait());
    const { runId } = await start.json();
    const foreign = await s.repo.createSession({ projectId: 'default', title: 'Other' });
    assert(foreign.ok);
    const wrong = await s.call(
      `${s.api}/sessions/${foreign.session.sessionId}/runs/${runId}/result-bundle`,
    );
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
    const result = await s.bundle(runId);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: { code: 'RUN_ALREADY_ACTIVE' } });
  } finally {
    holding.open();
  }
});

it('returns a cancelled Run with its recorded change and never approves it by reading', async () => {
  const s = await setup();
  const atEdit = new Gate(),
    release = new Gate();
  const started = await s.start(async () => {
    writeFileSync(join(s.copy, 'partial.txt'), 'left by cancelled Run');
    atEdit.open();
    await release.wait();
  });
  const { runId } = await started.json();
  try {
    await atEdit.wait();
    const cancel = await s.post(`${s.api}/runs/cmd_result_1/cancel`, {
      sessionId: s.sessionId,
      cancelCommandId: 'cancel_first',
    });
    expect(cancel.status).toBe(200);
  } finally {
    release.open();
  }
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('cancelled'),
    { timeout: 10000 },
  );
  await vi.waitFor(
    async () =>
      expect(await s.ws.runSnapshots(s.sessionId)).toContainEqual({
        runId,
        phase: 'end',
        tree: expect.any(String),
      }),
    { timeout: 10000 },
  );
  const res = await s.bundle(runId);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    status: 'cancelled',
    changes: { kind: 'snapshot', files: [{ path: 'partial.txt' }] },
  });
  expect(s.count('review_decisions')).toBe(0);
});

it('rejects a second apply with a fresh ID once the original is already at the reviewed end', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'result.txt': 'new' });
  const command = await s.command(run);
  const first = await s.apply(command);
  expect(first.status).toBe(201);
  const stale = await s.apply({ ...command, operationId: 'second_attempt' });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { code: 'REVISION_CONFLICT', reason: 'original_changed' },
  });
  const current = await s.apply(await s.command(run, 'fresh_review'));
  expect(current.status).toBe(409);
  expect(await current.json()).toMatchObject({
    error: { code: 'REVISION_CONFLICT', reason: 'nothing_to_apply' },
  });
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
});

it('keeps a write whose settlement was lost uncertain, without recording failure or writing again on retry', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  s.db.exec(`CREATE TRIGGER fixture_lost_settlement BEFORE UPDATE OF outcome ON integration_files
    WHEN NEW.outcome='applied' BEGIN SELECT RAISE(ABORT,'lost settlement'); END`);
  const first = await s.apply(command);
  expect([201, 503]).toContain(first.status);
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('new');
  s.db.exec('DROP TRIGGER fixture_lost_settlement');
  const retry = await s.apply(command);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({
    state: 'uncertain',
    approval: { decisionId: expect.any(String) },
    files: [{ path: 'result.txt', outcome: 'uncertain' }],
  });
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
});

it('uses the last confirmed state for successive applies, preserves original-only edits and reverts the actual preimage', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'base.txt': 'B' });
  expect((await s.apply(await s.command(first, 'apply_b'))).status).toBe(201);
  writeFileSync(join(s.original, 'original-only.txt'), 'mine');
  const later = await s.finishRun({ 'base.txt': 'C' });
  const plan = await (await s.preview(first)).json();
  expect(plan.files).toMatchObject([
    {
      path: 'base.txt',
      outcome: 'apply',
      origins: expect.arrayContaining([
        expect.objectContaining({ runId: later, relation: 'later' }),
      ]),
    },
  ]);
  const cmd = await s.command(first, 'apply_c');
  expect((await s.apply({ ...cmd, planDigest: '0'.repeat(64) })).status).toBe(409);
  const res = await s.apply(cmd);
  expect(res.status).toBe(201);
  const receipt = await res.json();
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('C');
  const reversal = await s.post(s.base + '/integrations/apply_c/revert', {});
  expect(reversal.status).toBe(200);
  expect(await reversal.json()).toMatchObject({ state: 'reverted' });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('B');
  expect(readFileSync(join(s.original, 'original-only.txt'), 'utf8')).toBe('mine');
  expect(await (await s.get('/integrations/apply_c')).json()).toEqual(receipt);
});

it('keeps external mode and a new destination created at the mutation boundary', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'base.txt': 'changed', 'new.txt': 'from copy' });
  const cmd = await s.command(run);
  io.beforeMutation = async (path) => {
    if (path === join(s.original, 'base.txt')) chmodSync(path, 0o755);
    if (path === join(s.original, 'new.txt')) writeFileSync(path, 'external');
  };
  const receipt = await (await s.apply(cmd)).json();
  expect(receipt).toMatchObject({
    state: 'conflict',
    files: [
      { path: 'base.txt', outcome: 'conflict' },
      { path: 'new.txt', outcome: 'conflict' },
    ],
  });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('initial\n');
  expect(readFileSync(join(s.original, 'new.txt'), 'utf8')).toBe('external');
});

it('does not consent after a pre-admission disconnect, and records a checkpoint failure as unattempted', async () => {
  const s = await setup();
  const cmd = await s.command(await s.finishRun({ 'private-name.txt': 'draft' }));
  const gate = new Gate(),
    release = new Gate(),
    closed = new Gate();
  io.beforeConsent = async (signal) => {
    signal.addEventListener('abort', () => closed.open(), { once: true });
    gate.open();
    await release.wait();
  };
  const abort = new AbortController();
  const wait = s.apply(cmd, abort.signal).catch(() => null);
  try {
    expect(await Promise.race([gate.wait().then(() => true), wait.then(() => false)])).toBe(true);
    abort.abort();
    await wait;
    await closed.wait();
  } finally {
    release.open();
    io.beforeConsent = undefined;
  }
  await vi.waitFor(
    () =>
      expect(
        s.db
          .prepare(
            "SELECT 1 FROM workspace_access WHERE owner_id LIKE '@integration/%' AND state='active'",
          )
          .all(),
      ).toEqual([]),
    { timeout: 15000 },
  );
  s.db.exec(
    "CREATE TRIGGER fixture_checkpoint BEFORE INSERT ON file_checkpoints WHEN NEW.kind='before_restore' BEGIN SELECT RAISE(ABORT,'private error'); END",
  );
  const good = await s.apply({ ...cmd, operationId: 'second_consent' });
  expect(good.status).toBe(201);
  expect(await good.json()).toMatchObject({
    state: 'failed',
    beforeCheckpointId: null,
    files: [{ outcome: 'unattempted', reason: 'checkpoint_failed' }],
  });
  expect(s.count('review_decisions')).toBe(1);
  expect((await s.get('/integrations/' + cmd.operationId)).status).toBe(404);
  const archive = await s.post(s.api + '/runs/' + cmd.scope.runId + '/export', {});
  expect(archive.status).toBe(200);
  const text = await archive.text();
  expect(text).not.toContain('private-name.txt');
  expect(text).not.toContain('private error');
});

it('shows an unapplied dependency inherited from a parent with the parent Run interval', async () => {
  const s = await setup();
  const parentRun = await s.finishRun({ 'inherited.txt': 'parent work' });
  const opened = await s.post(s.base + '/sub-sessions', {
    commandId: 'open_child',
    title: 'child',
  });
  expect(opened.status).toBe(201);
  const { sessionId } = await opened.json();
  const child = await s.post(s.api + '/runs', {
    schemaVersion: '0.1',
    commandId: 'child_run',
    sessionId,
    brief: 'Read the inherited file',
    choice: { modelProfile: 'model-a' },
    mode: 'mock',
    permissionMode: 'auto',
  });
  expect(child.status).toBe(201);
  const { runId } = await child.json();
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    { timeout: 30000 },
  );
  const res = await s.call(s.api + '/sessions/' + sessionId + '/integration-plan?runId=' + runId);
  expect(res.status).toBe(200);
  expect((await res.json()).files).toContainEqual(
    expect.objectContaining({
      path: 'inherited.txt',
      outcome: 'apply',
      origins: expect.arrayContaining([
        expect.objectContaining({ kind: 'run', runId: parentRun, relation: 'inherited' }),
      ]),
    }),
  );
});

it('uses the parent baseline of a published message draft and includes only evidence through its selected checkpoint', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'base.txt': 'applied early' });
  await s.apply(await s.command(first, 'parent_early'));
  const source = await s.finishRun({ 'base.txt': 'from the selected answer' });
  const bundle = await (await s.bundle(source)).json();
  const point = (await s.ws.checkpoints(s.sessionId)).checkpoints.find(
    (p) => p.runId === source && p.kind === 'after_run',
  );
  assert(point?.manifestHash);
  const later = await s.finishRun({ 'base.txt': 'later parent edit' });
  const artifactVersionId =
    s.server.coordinator.getSnapshot(source).projection.output?.artifactVersionIds[0];
  assert(artifactVersionId);
  const opened = await s.post(s.base + '/branch-drafts', {
    commandId: 'draft_parent_history',
    anchor: { kind: 'answer', runId: source, artifactVersionId },
    files: {
      kind: 'checkpoint',
      checkpointId: point.checkpointId,
      manifestHash: point.manifestHash,
    },
  });
  expect(opened.status).toBe(201);
  const draft = await opened.json();
  const sid = draft.sessionId;
  const started = await s.start(() => {}, sid);
  expect(started.status).toBe(201);
  const { runId } = await started.json();
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    { timeout: 30000 },
  );
  const base = s.api + '/sessions/' + sid;
  const read = await s.call(base + '/integration-plan?runId=' + runId);
  expect(read.status).toBe(200);
  const plan = await read.json();
  const row = plan.files.find((f: { path: string }) => f.path === 'base.txt');
  expect(row).toMatchObject({
    outcome: 'apply',
    baseline: { hash: hash('applied early') },
    after: { hash: hash('from the selected answer') },
    origins: expect.arrayContaining([
      expect.objectContaining({ runId: source, relation: 'inherited' }),
    ]),
  });
  expect(row.origins.map((o: { runId?: string }) => o.runId)).not.toContain(later);
  expect(bundle.changes.to).toBe(point.tree);
  const { scope, target, copyTree, originalsHash, planDigest } = plan;
  expect(
    (
      await s.post(base + '/integrations', {
        operationId: 'apply_anchored_draft',
        scope,
        target,
        copyTree,
        originalsHash,
        planDigest,
      })
    ).status,
  ).toBe(201);
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('from the selected answer');
});

it('refuses original integration for an admitted review-derived target even when it has a conversation grant', async () => {
  const s = await setup();
  s.db.prepare('UPDATE work_sessions SET permission_review_copy=1 WHERE id=?').run(s.sessionId);
  const id = await s.finishRun({ 'review.txt': 'review' });
  expect((await s.preview(id)).status).toBe(403);
  expect((await s.get('/integration-plan')).status).toBe(403);
  const target = (await s.ws.readDocument(s.sessionId, 'base.txt')).target;
  const res = await s.apply({
    operationId: 'review_apply',
    scope: { kind: 'whole_copy', runId: id },
    target,
    copyTree: 'a'.repeat(40),
    originalsHash: '0'.repeat(64),
    planDigest: '0'.repeat(64),
  });
  expect(res.status).toBe(403);
  expect(
    (
      await s.apply({
        operationId: 'review_without_run',
        scope: { kind: 'whole_copy' },
        target,
        copyTree: 'a'.repeat(40),
        originalsHash: '0'.repeat(64),
        planDigest: '0'.repeat(64),
      })
    ).status,
  ).toBe(403);
  const changes = await s.ws.changes(s.sessionId, { kind: 'run', runId: id });
  assert(changes.from && changes.to);
  const { decisionId } = await s.ws.decide(s.sessionId, {
    from: changes.from,
    to: changes.to,
    decision: 'approved',
    note: '',
  });
  const legacy = await s.get('/integration-plan?decisionId=' + decisionId);
  expect(legacy.status).toBe(403);
  expect((await s.post(s.base + '/integrations', { decisionId })).status).toBe(403);
  expect(s.count('integrations')).toBe(0);
});

it('keeps a replaced copy out of a historical result even when all bytes match', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'old.txt': 'result' });
  const cmd = await s.command(run);
  const plan = await s.ws.removalPlan(s.sessionId);
  await s.ws.removeWorktree(
    s.sessionId,
    cmd.target.copyGeneration,
    plan.lossConfirmation ?? undefined,
  );
  await s.ws.createWorktree(s.sessionId);
  writeFileSync(join(s.copy, 'old.txt'), 'result');
  const res = await s.bundle(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ target: { copyGeneration: cmd.target.copyGeneration } });
  expect((await s.preview(run)).status).toBe(409);
});

it('advances the basis only for confirmed paths of a partially applied predecessor', async () => {
  const s = await setup();
  const a = await s.finishRun({ 'base.txt': 'first', 'side.txt': 'side' });
  writeFileSync(join(s.original, 'side.txt'), 'outside');
  expect(await (await s.apply(await s.command(a, 'partial_once'))).json()).toMatchObject({
    state: 'partial',
  });
  const b = await s.finishRun({ 'base.txt': 'second', 'side.txt': 'next' });
  expect(await (await s.preview(b)).json()).toMatchObject({
    files: [
      { path: 'base.txt', outcome: 'apply' },
      { path: 'side.txt', outcome: 'conflict' },
    ],
  });
  expect(await (await s.apply(await s.command(b, 'partial_twice'))).json()).toMatchObject({
    state: 'partial',
  });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('second');
  expect(readFileSync(join(s.original, 'side.txt'), 'utf8')).toBe('outside');
});

it('a settled run reads no automatic check queue, no claim report tool, no attempt group, and the usage its run counts', async () => {
  const s = await setup();
  const id = await s.finishRun((host) => {
    writeFileSync(join(s.copy, 'usage.txt'), 'counted');
    return host.invokeTool({ name: 'read_file', args: { path: 'usage.txt' } });
  });
  const totals = usageTotals(s.server.coordinator.getSnapshot(id).projection);
  expect(totals.requests).toBeGreaterThan(0);
  expect(await (await s.bundle(id)).json()).toMatchObject({
    checkQueue: [],
    claimReport: 'not_offered',
    claims: [],
    group: null,
    usage: {
      requests: totals.requests,
      outputTokens: totals.outputTokens,
      unknown: totals.unknown,
    },
  });
});

it('retains a scripted agent’s report for the local result bundle and omits its contents from public export', async () => {
  const s = await setup();
  const text = 'private claim about a result';
  const path = 'private-claim-file.txt';
  const run = await s.finishRun(async (host) => {
    writeFileSync(join(s.copy, path), 'changed\n');
    const result = await host.invokeTool({
      name: 'report_claims',
      args: { claims: [{ kind: 'files', text, cites: [{ ref: path }] }] },
    });
    expect(result.ok).toBe(true);
  });
  await vi.waitFor(async () => {
    const response = await s.bundle(run);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      claimReport: 'present',
      claims: [{ text, status: 'backed', cites: [{ ref: path, outcome: 'pass_end' }] }],
    });
  }, RUN_WAIT);
  const archive = await s.post(s.api + '/runs/' + run + '/export', {});
  expect(archive.status).toBe(200);
  const exported = await archive.text();
  expect(exported).not.toContain(text);
  expect(exported).not.toContain(path);
});

function seedClaimCall(
  s: Fixture,
  runId: string,
  toolCallId: string,
  completedSeq: number,
  args?: ReportClaimsArgs,
) {
  const projection = s.server.coordinator.getSnapshot(runId).projection;
  const executionId = projection.executionOrder[0];
  assert(executionId);
  s.db
    .prepare('UPDATE runs SET projection_json=json_set(projection_json,?,json(?)) WHERE id=?')
    .run(
      '$.toolCalls.' + toolCallId,
      JSON.stringify({
        executionId,
        toolCallId,
        name: 'report_claims',
        completedSeq,
        status: 'requested',
        phase: 'finished',
        reason: null,
      }),
      runId,
    );
  if (args)
    s.db
      .prepare(
        'INSERT INTO run_tool_args (run_id,tool_call_id,args_json,truncated) VALUES (?,?,?,0)',
      )
      .run(runId, toolCallId, JSON.stringify(args));
}

it('judges the last private claim per execution against the selected Run’s own final tree and evidence', async () => {
  const s = await setup();
  const otherRun = await s.finishRun();
  const run = await s.finishRun({ 'changed.txt': 'local changes' });
  const initial = await (await s.bundle(run)).json();
  const endTree = initial.changes.to;
  const earlierTree = initial.changes.from;
  const command = (
    id: string,
    owner: string,
    beforeTree: string,
    afterTree: string,
    exitCode: number,
  ) =>
    s.db
      .prepare(`INSERT INTO command_operations
      (id,session_id,run_id,request_hash,owner_json,plan_json,state,report_json,before_tree,after_tree,created_at,updated_at)
      VALUES (?,?,?,'fixture','{}',?,?,?, ?,?,?,?)`)
      .run(
        id,
        s.sessionId,
        owner,
        JSON.stringify({ command: 'pnpm test', executable: '/bin/sh' }),
        exitCode === 0 ? 'completed' : 'failed',
        JSON.stringify({
          operationId: id,
          state: exitCode === 0 ? 'completed' : 'failed',
          exitCode,
          cleanupConfirmed: true,
          signal: null,
          timedOut: false,
          output: {
            text: 'line one\nline two\n',
            bytes: 18,
            hash: hash('command'),
            truncated: false,
          },
        }),
        beforeTree,
        afterTree,
        stamp,
        stamp,
      );
  command('command_final', run, endTree, endTree, 0);
  command('command_stale', run, earlierTree, earlierTree, 0);
  command('command_failure', run, endTree, endTree, 1);
  const foreign = 'command_' + 'f'.repeat(32);
  const missing = 'command_' + 'a'.repeat(32);
  command(foreign, otherRun, endTree, endTree, 0);
  s.db
    .prepare(
      "UPDATE runs SET projection_json=json_set(projection_json,'$.claimReportOffered',json('true')) WHERE id=?",
    )
    .run(run);
  expect(await (await s.bundle(run)).json()).toMatchObject({ claimReport: 'missing', claims: [] });
  seedClaimCall(s, run, 't_current', 20, {
    claims: [
      {
        kind: 'tests',
        text: 'tested',
        cites: [
          { ref: 'command_final', lines: { from: 1, to: 2 } },
          { ref: foreign },
          { ref: missing },
        ],
      },
      { kind: 'tests', text: 'asserted without checking', cites: [] },
      { kind: 'tests', text: 'outdated pass', cites: [{ ref: 'command_stale' }] },
      {
        kind: 'tests',
        text: 'contradicted by failure',
        cites: [{ ref: 'command_final' }, { ref: 'command_failure', lines: { from: 2, to: 3 } }],
      },
      {
        kind: 'files',
        text: 'file changed',
        cites: [{ ref: 'changed.txt' }, { ref: 'command_final' }],
      },
      { kind: 'files', text: 'wrong path', cites: [{ ref: 'missing.txt' }] },
    ],
  });
  seedClaimCall(s, run, 't_old', 19, {
    claims: [{ kind: 'files', text: 'superseded', cites: [] }],
  });
  expect(await (await s.bundle(run)).json()).toMatchObject({
    claimReport: 'present',
    claims: [
      {
        text: 'tested',
        status: 'backed',
        cites: [
          {
            evidenceId: 'command_final',
            evidenceName: 'pnpm',
            outcome: 'pass_end',
            linesValid: true,
          },
          { evidenceId: null, outcome: 'not_found' },
          { evidenceId: null, outcome: 'not_found' },
        ],
      },
      { text: 'asserted without checking', status: 'unbacked', cites: [] },
      { text: 'outdated pass', status: 'unbacked', cites: [{ outcome: 'earlier_snapshot' }] },
      {
        text: 'contradicted by failure',
        status: 'contradicted',
        cites: [{ outcome: 'pass_end' }, { outcome: 'fail_end', linesValid: false }],
      },
      {
        text: 'file changed',
        status: 'backed',
        cites: [{ outcome: 'pass_end' }, { outcome: 'wrong_kind' }],
      },
      { text: 'wrong path', status: 'contradicted', cites: [{ outcome: 'fail_end' }] },
    ],
  });
  seedClaimCall(s, run, 't_dropped', 21);
  expect(await (await s.bundle(run)).json()).toMatchObject({
    claimReport: 'unavailable',
    claims: [],
  });
});

it('keeps a matching direct snapshot out of history, summaries, Run checks and claim replacement', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'changed.txt': 'local changes' });
  const { changes } = await (await s.bundle(run)).json();
  const owner = { kind: 'manual' as const, sessionId: s.sessionId };
  seedCheck(s, 'earlier', changes.from, owner, stamp, { verdict: 'fail', exitCode: 1 });
  seedCheck(s, 'snapshot', changes.to, owner);
  s.db
    .prepare(
      `UPDATE verifications SET report_json=json_set(report_json,'$.owner',json(?),'$.targetUnchanged',json('true')) WHERE id='snapshot'`,
    )
    .run(
      JSON.stringify({
        kind: 'direct_snapshot',
        sessionId: s.sessionId,
        operationId: 'once',
        bindingId: 'binding',
        identity: 'a'.repeat(64),
        capturedAt: stamp,
      }),
    );
  seedClaimCall(s, run, 't_check', 1, {
    claims: [
      { kind: 'tests', text: 'unit test', cites: [{ ref: 'earlier' }, { ref: 'snapshot' }] },
    ],
  });
  const summary = (await s.ws.sessionEvidence('default')).find(
    (item) => item.sessionId === s.sessionId,
  );
  expect.soft(summary?.check?.verdict).toBe('fail');
  expect((await s.ws.verifications(s.sessionId)).map((entry) => entry.verificationId)).toEqual([
    'earlier',
  ]);
  const result = await (await s.bundle(run)).json();
  expect(result).toMatchObject({
    checks: [],
    sessionReview: { check: { verificationId: 'earlier' } },
    claims: [
      {
        status: 'unbacked',
        cites: [
          { evidenceId: 'earlier', outcome: 'earlier_snapshot' },
          { evidenceId: null, outcome: 'not_found' },
        ],
      },
    ],
  });
});

it('moves a claim from pending to backed when its same-command background check reaches the final tree', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'changed.txt': 'local changes' });
  const initial = await (await s.bundle(run)).json();
  const end = initial.changes.to;
  const execution = s.server.coordinator.getSnapshot(run).projection.executionOrder[0];
  assert(execution);
  seedCheck(s, 'verify_before', initial.changes.from, {
    kind: 'execution',
    runId: run,
    executionId: execution,
    attemptNo: 1,
    effectId: 'effect_check',
  });
  s.db
    .prepare(`INSERT INTO background_checks
      (id,session_id,run_id,tree,command_id,config_revision,state,enqueued_at,updated_at)
      VALUES ('bg_current',?,?,?,'unit',1,'waiting',?,?)`)
    .run(s.sessionId, run, end, stamp, stamp);
  seedClaimCall(s, run, 't_check', 1, {
    claims: [{ kind: 'tests', text: 'unit test', cites: [{ ref: 'verify_before' }] }],
  });
  expect(await (await s.bundle(run)).json()).toMatchObject({
    claimReport: 'present',
    claims: [{ status: 'not_checkable', cites: [{ outcome: 'pending' }] }],
  });
  seedCheck(s, 'verify_after', end, { kind: 'background', runId: run });
  s.db
    .prepare(`UPDATE verifications SET report_json=json_set(report_json,'$.targetUnchanged',json('true'))
      WHERE id='verify_after'`)
    .run();
  s.db
    .prepare(
      "UPDATE background_checks SET state='done',verification_id='verify_after' WHERE id='bg_current'",
    )
    .run();
  expect(await (await s.bundle(run)).json()).toMatchObject({
    claimReport: 'present',
    claims: [
      {
        status: 'backed',
        cites: [
          {
            ref: 'verify_before',
            evidenceId: 'verify_after',
            evidenceName: 'Unit',
            outcome: 'pass_end',
          },
        ],
      },
    ],
  });
});

it('distinguishes the default criterion from identical text supplied by a person', async () => {
  const s = await setup();
  const text = 'Do what the request asks.';
  const first = await s.finishRun();
  const result = await (await s.bundle(first)).json();
  expect(result.criteria.rows).toMatchObject([{ text, isDefault: true }]);
  expect((await s.ws.proofBrief(s.sessionId)).criteriaMatrix.rows).toMatchObject([
    { text, isDefault: true },
  ]);
  const current = await s.repo.getSession(s.sessionId);
  assert(current);
  expect(
    (
      await s.repo.updateSession(s.sessionId, {
        expectedRevision: current.revision,
        criteria: [text],
      })
    ).ok,
  ).toBe(true);
  const second = await s.finishRun();
  const authored = await (await s.bundle(second)).json();
  expect(authored.criteria.rows[0].text).toBe(text);
  expect(authored.criteria.rows[0]).not.toHaveProperty('isDefault');
  expect((await s.ws.proofBrief(s.sessionId)).criteriaMatrix.rows[0]).not.toHaveProperty(
    'isDefault',
  );
});

it('does not expose private relative paths, criteria or filesystem errors in the real public export', async () => {
  const s = await setup();
  const current = await s.repo.getSession(s.sessionId);
  assert(current);
  expect(
    (
      await s.repo.updateSession(s.sessionId, {
        expectedRevision: current.revision,
        criteria: ['PRIVATE_CRITERION'],
      })
    ).ok,
  ).toBe(true);
  const id = await s.finishRun((host) => {
    writeFileSync(join(s.copy, 'PRIVATE_FILENAME.txt'), 'private file bytes');
    return host.invokeTool({ name: 'read_file', args: { path: 'PRIVATE_FILENAME.txt' } });
  });
  const evidence = await (await s.call(`${s.api}/runs/${id}/evidence`)).json();
  expect(evidence.reads).toMatchObject([{ path: 'PRIVATE_FILENAME.txt' }]);
  const bundle = await (await s.bundle(id)).json();
  expect(bundle.observation).toMatchObject({
    modelRequests: { level: 'unobserved' },
    fileReads: { level: 'observed' },
  });
  expect(bundle.retention).toEqual({ tierB: 'kept', releasedAt: null });
  expect(bundle.criteria.rows[0].text).toBe('PRIVATE_CRITERION');

  io.beforeMutation = async () => {
    throw new Error('PRIVATE_WRITE_ERROR');
  };
  const outcome = await (await s.apply(await s.command(id))).json();
  expect(outcome.state).toBe('failed');
  expect(await (await s.bundle(id)).json()).toMatchObject({
    integrations: [{ operationId: 'apply_result', runId: id, state: 'failed' }],
  });
  const archive = await s.post(s.api + '/runs/' + id + '/export', {});
  expect(archive.status).toBe(200);
  const exported = await archive.text();
  for (const secret of ['PRIVATE_FILENAME', 'PRIVATE_CRITERION', 'PRIVATE_WRITE_ERROR', s.root])
    expect(exported).not.toContain(secret);
});

it.each(['consent', 'unknown_write'] as const)(
  'recovers a stopped apply at %s without relaunching a write',
  async (stop) => {
    const s = await setup();
    const run = await s.finishRun({ 'a.txt': 'a', 'z.txt': 'z' });
    const cmd = await s.command(run);
    s.db.exec(
      "CREATE TRIGGER fixture_shutdown BEFORE UPDATE OF state ON run_integrations WHEN OLD.state='applying' BEGIN SELECT RAISE(ABORT,'shutdown'); END",
    );
    if (stop === 'consent')
      s.db.exec(
        "CREATE TRIGGER fixture_stop_before BEFORE INSERT ON file_checkpoints WHEN NEW.kind='before_restore' BEGIN SELECT RAISE(ABORT,'shutdown'); END",
      );
    else
      s.db.exec(
        "CREATE TRIGGER fixture_stop_after BEFORE UPDATE OF outcome ON integration_files WHEN NEW.outcome='applied' BEGIN SELECT RAISE(ABORT,'shutdown'); END",
      );
    expect((await s.apply(cmd)).status).toBe(503);
    expect(existsSync(join(s.original, 'a.txt'))).toBe(stop === 'unknown_write');
    s.db.exec('DROP TRIGGER fixture_shutdown');
    s.db.exec(
      'DROP TRIGGER ' + (stop === 'consent' ? 'fixture_stop_before' : 'fixture_stop_after'),
    );
    const call = await s.reopen();
    const res = await call('/integrations/' + cmd.operationId);
    expect(res.status).toBe(200);
    const receipt = await res.json();
    expect(receipt).toMatchObject({
      state: stop === 'consent' ? 'failed' : 'uncertain',
      files: [
        { path: 'a.txt', outcome: stop === 'consent' ? 'unattempted' : 'uncertain' },
        { path: 'z.txt', outcome: 'unattempted' },
      ],
    });
    expect(await (await call('/integrations', cmd)).json()).toEqual(receipt);
    expect(existsSync(join(s.original, 'z.txt'))).toBe(false);
  },
);

it('excludes a direct command in another session on the same original in both orders', async () => {
  const spy = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup();
  const files = spy.mock.contexts[0];
  spy.mockRestore();
  assert(files instanceof WorkspaceService);
  const run = await s.finishRun({ 'result.txt': 'value' });
  const cmd = await s.command(run);
  const other = await s.repo.createSession({ projectId: 'default', title: 'Direct' });
  assert(other.ok);
  const release = new Gate(),
    active = new Gate();
  const started = await s.start(async () => {
    active.open();
    await release.wait();
  }, other.session.sessionId);
  expect(started.status).toBe(201);
  const direct = (await started.json()).runId;
  await active.wait();
  const executionId = Object.keys(
    s.server.coordinator.getSnapshot(direct).projection.executions,
  )[0];
  assert(executionId);
  const live = { aborted: false, onCancel: () => () => {} };
  const request = {
    runId: direct,
    executionId,
    attemptNo: 1,
    effectId: 'direct_hold',
    request: { command: 'touch running.flag; while [ ! -f release.flag ]; do sleep 0.05; done' },
  };
  try {
    const plan = await files.planCommand(request, live);
    const working = files.runCommand(request, plan, null, live);
    try {
      await vi.waitFor(() => expect(existsSync(join(s.original, 'running.flag'))).toBe(true), {
        timeout: 15000,
      });
      expect((await s.apply(cmd)).status).toBe(409);
      expect(s.count('integrations')).toBe(0);
    } finally {
      writeFileSync(join(s.original, 'release.flag'), 'go');
      await working;
    }
    const entered = new Gate(),
      finish = new Gate();
    io.beforeMutation = async () => {
      entered.open();
      await finish.wait();
    };
    const submission = s.apply(cmd);
    try {
      expect(
        await Promise.race([entered.wait().then(() => true), submission.then(() => false)]),
      ).toBe(true);
      const next = {
        ...request,
        effectId: 'second_direct',
        request: { command: 'touch forbidden.flag' },
      };
      await expect(
        (async () => files.runCommand(next, await files.planCommand(next, live), null, live))(),
      ).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
      expect(existsSync(join(s.original, 'forbidden.flag'))).toBe(false);
    } finally {
      finish.open();
      expect((await submission).status).toBe(201);
    }
  } finally {
    release.open();
  }
});

it('captures the end while the writer still owns its copy before the next queued request writes', async () => {
  const s = await setup();
  const entered = new Gate(),
    hold = new Gate(),
    edited = new Gate(),
    finish = new Gate();
  const original = WorkspaceService.prototype.snapshotRun;
  const hook = vi
    .spyOn(WorkspaceService.prototype, 'snapshotRun')
    .mockImplementation(async function (this: WorkspaceService, id, sid, phase) {
      if (phase === 'end' && !seen) {
        seen = true;
        entered.open();
        await hold.wait();
      }
      return original.call(this, id, sid, phase);
    });
  let seen = false,
    n = 0;
  try {
    const response = await s.start(async () => {
      n++;
      writeFileSync(join(s.copy, 'queued.txt'), String(n));
      if (n === 1) {
        edited.open();
        await finish.wait();
      }
    });
    const { runId } = await response.json();
    await edited.wait();
    const entry = await s.repo.addSessionEntry(s.sessionId, {
      intent: 'queue',
      state: 'queued',
      text: 'Next',
      start: { mode: 'mock', choice: { modelProfile: 'model-a' } },
    });
    assert(entry.ok);
    finish.open();
    await entered.wait();
    expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('running');
    await expect(s.bundle(runId).then((r) => r.status)).resolves.toBe(409);
    expect(
      s.server.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'late_pause_at_seal',
        runId,
        type: 'pause',
        payload: { scope: 'run' },
      }),
    ).toMatchObject({ status: 'rejected', error: { code: 'TARGET_TERMINAL' } });
    expect(
      s.db
        .prepare("SELECT state FROM workspace_access WHERE owner_kind='run' AND owner_id=?")
        .get(runId),
    ).toEqual({ state: 'active' });
    hold.open();
    await vi.waitFor(() => expect(n).toBe(2), { timeout: 30000 });
    const result = await (await s.bundle(runId)).json();
    expect(result.changes.kind).toBe('snapshot');
    expect(
      execFileSync('git', ['show', result.changes.to + ':queued.txt'], {
        cwd: s.copy,
        encoding: 'utf8',
      }),
    ).toBe('1');
    expect(readFileSync(join(s.copy, 'queued.txt'), 'utf8')).toBe('2');
  } finally {
    hold.open();
    finish.open();
    hook.mockRestore();
  }
});

it('adds person and restore origins only for confirmed transitions matching this file and generation', async () => {
  const s = await setup();
  const id = await s.finishRun({ 'other.txt': 'from Run' });
  const document = await s.ws.readDocument(s.sessionId, 'base.txt');
  assert(document.version);
  const saved = await s.ws.changeDocument(s.sessionId, {
    operationId: 'personal_save',
    kind: 'save',
    target: document.target,
    path: 'base.txt',
    text: 'person',
    editVersion: 1,
    baseHash: document.version.sha256,
  });
  expect(saved.state).toBe('succeeded');
  const preview = await (await s.preview(id)).json();
  expect(preview.files).toContainEqual(
    expect.objectContaining({
      path: 'base.txt',
      origins: expect.arrayContaining([{ kind: 'person', operationId: 'personal_save' }]),
    }),
  );
  writeFileSync(join(s.copy, 'base.txt'), 'later outside');
  expect(
    (await (await s.preview(id)).json()).files.find((f: { path: string }) => f.path === 'base.txt')
      .origins,
  ).not.toContainEqual({ kind: 'person', operationId: 'personal_save' });
});

it('holds a case-only rename whose two spellings reach one original file as a conflict, with and without a Run', async () => {
  const s = await setup();
  const run = await s.finishRun(() =>
    renameSync(join(s.copy, 'base.txt'), join(s.copy, 'Base.txt')),
  );
  linkSync(join(s.original, 'base.txt'), join(s.original, 'Base.txt'));
  const held = [
    { path: 'Base.txt', action: 'write', outcome: 'conflict', reason: 'unsupported' },
    { path: 'base.txt', action: 'delete', outcome: 'conflict', reason: 'unsupported' },
  ];
  expect((await (await s.preview(run)).json()).files).toMatchObject(held);
  const withRun = await (await s.apply(await s.command(run, 'case_run'))).json();
  const plan = await (await s.get('/integration-plan')).json();
  expect(plan.files).toMatchObject(held);
  const withoutRun = await (
    await s.apply({
      operationId: 'case_copy',
      scope: plan.scope,
      target: plan.target,
      copyTree: plan.copyTree,
      originalsHash: plan.originalsHash,
      planDigest: plan.planDigest,
    })
  ).json();
  for (const receipt of [withRun, withoutRun])
    expect(receipt).toMatchObject({ state: 'conflict', beforeCheckpointId: null });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('initial\n');
});

it('reports a conflict-only plan without treating it as nothing to apply', async () => {
  const s = await setup();
  const id = await s.finishRun({ 'base.txt': 'copy' });
  writeFileSync(join(s.original, 'base.txt'), 'original');
  expect(await (await s.preview(id)).json()).toMatchObject({
    files: [{ path: 'base.txt', outcome: 'conflict' }],
  });
  const result = await s.apply(await s.command(id));
  expect(result.status).toBe(201);
  expect(await result.json()).toMatchObject({ state: 'conflict', beforeCheckpointId: null });
});

it('marks a missing common baseline as a conflict and never overwrites an original-only edit', async () => {
  const s = await setup();
  const id = await s.finishRun({ 'base.txt': 'copy' });
  s.db
    .prepare('UPDATE result_copy_lineage SET common_tree=NULL WHERE session_id=?')
    .run(s.sessionId);
  const plan = await (await s.preview(id)).json();
  expect(plan.files).toContainEqual(
    expect.objectContaining({ path: 'base.txt', outcome: 'conflict', reason: 'baseline_unknown' }),
  );
  expect((await (await s.apply(await s.command(id))).json()).state).toBe('conflict');
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('initial\n');
});

it('ties the verdict to both the visible candidate and its final criteria version', async () => {
  const s = await setup();
  const run = await s.finishRun();
  const snapshot = s.server.coordinator.getRunSnapshot(run);
  assert(snapshot);
  const review = (
    candidate: string,
    version: string,
    verdict: 'pass' | 'revise' | 'inconclusive',
    id: string,
    runId = run,
  ) => ({
    attemptId: id,
    modelProfile: 'model-a',
    status: 'submitted',
    target: { runId, artifactVersionId: candidate },
    criteriaVersionId: version,
    submission: {
      attemptId: id,
      criteriaVersionId: version,
      artifactVersionId: candidate,
      verdict,
      summary: 'Checked.',
      findings:
        verdict === 'revise' ? [{ criterion: 1, issue: 'Update', evidenceRefs: [candidate] }] : [],
      evidenceRefs: [candidate],
    },
  });
  s.db
    .prepare(
      "UPDATE runs SET projection_json=json_set(projection_json,'$.output',json(?)) WHERE id=?",
    )
    .run(JSON.stringify({ artifactVersionIds: ['candidate_a'] }), run);
  const reviews = [
    review('candidate_a', snapshot.criteriaVersionId, 'pass', 'review_a'),
    review('candidate_b', snapshot.criteriaVersionId, 'revise', 'other_candidate'),
    review('candidate_a', 'criteria_old', 'inconclusive', 'other_version'),
    review('candidate_a', snapshot.criteriaVersionId, 'revise', 'another_run', 'unrelated'),
    {
      ...review('candidate_a', snapshot.criteriaVersionId, 'revise', 'after_stop'),
      status: 'cancelled',
    },
  ];
  s.db
    .prepare(
      "UPDATE work_requests SET record_json=json_set(record_json,'$.reviews',json(?)) WHERE request_id=?",
    )
    .run(JSON.stringify(reviews), snapshot.requestId);
  expect((await (await s.bundle(run)).json()).criteria).toMatchObject({
    candidateVersionId: 'candidate_a',
    versionId: snapshot.criteriaVersionId,
    latestVerdict: 'pass',
  });
});

it('uses the matching restore operation as evidence and refuses to guess a partial hunk baseline', async () => {
  const s = await setup();
  const id = await s.finishRun({ 'base.txt': 'saved restore state\n' });
  const saved = await s.ws.captureCheckpoint(s.sessionId, {
    checkpointId: 'restore_source',
    label: 'Saved',
  });
  assert(saved.manifestHash);
  writeFileSync(join(s.copy, 'base.txt'), 'initial\n');
  const preview = await s.ws.planCheckpointRestore(
    s.sessionId,
    saved.checkpointId,
    saved.manifestHash,
  );
  expect(
    (
      await s.ws.restoreCheckpoint(s.sessionId, {
        operationId: 'restore_file',
        checkpointId: saved.checkpointId,
        manifestHash: saved.manifestHash,
        expectedTree: preview.expectedTree,
      })
    ).state,
  ).toBe('applied');
  expect((await (await s.preview(id)).json()).files).toContainEqual(
    expect.objectContaining({
      path: 'base.txt',
      origins: expect.arrayContaining([{ kind: 'restore', operationId: 'restore_file' }]),
    }),
  );
  const lines = Array.from({ length: 24 }, (_, i) => String(i));
  const mid = await s.finishRun({ 'base.txt': lines.join('\n') + '\n' });
  expect((await s.apply(await s.command(mid, 'install_lines'))).status).toBe(201);
  lines[0] = 'first';
  lines[23] = 'last';
  const next = await s.finishRun({ 'base.txt': lines.join('\n') + '\n' });
  const change = await s.ws.changes(s.sessionId, { kind: 'run', runId: next });
  assert(change.from && change.to);
  const input = { from: change.from, to: change.to, path: 'base.txt' };
  const hunks = await s.ws.hunks(s.sessionId, input);
  expect(hunks.hunks).toHaveLength(2);
  const one = await s.ws.planHunks(s.sessionId, {
    ...input,
    planId: 'one_hunk',
    patchHash: hunks.patchHash,
    hunkIds: [hunks.hunks[0]!.id],
    action: 'apply_original',
  });
  expect(
    (
      await s.ws.restoreCheckpoint(s.sessionId, {
        operationId: 'apply_hunk',
        checkpointId: one.checkpointId,
        manifestHash: one.manifestHash,
        expectedTree: one.expectedTree,
      })
    ).state,
  ).toBe('applied');
  expect((await (await s.preview(next)).json()).files).toContainEqual(
    expect.objectContaining({ path: 'base.txt', outcome: 'conflict', reason: 'baseline_unknown' }),
  );
});

it('disables executable Git filters for the plan and for the original checkpoint', async () => {
  const s = await setup();
  const id = await s.finishRun({ 'base.txt': 'new bytes' });
  const marker = join(s.root, 'filter-ran');
  execFileSync('git', ['config', 'filter.probe.clean', 'touch ' + marker + '; cat'], {
    cwd: s.original,
  });
  for (const root of [s.original, s.copy])
    writeFileSync(join(root, '.gitattributes'), '*.txt filter=probe\n');
  expect((await s.apply(await s.command(id))).status).toBe(201);
  expect(existsSync(marker)).toBe(false);
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('new bytes');
});

it('provides a shared sealed end checkpoint and refuses a replaced source directory with identical Git bytes', async () => {
  const spy = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup();
  const service = spy.mock.contexts[0];
  spy.mockRestore();
  assert(service instanceof WorkspaceService);
  const run = await s.finishRun({ 'same.txt': 'same' });
  const first = await (await s.bundle(run)).json();
  const seal = await service.sealedRunEnd(s.sessionId, run);
  expect(seal).toMatchObject({
    target: first.target,
    tree: first.changes.to,
    manifestHash: expect.any(String),
    checkpointId: expect.any(String),
  });
  renameSync(s.copy, s.copy + '.old');
  cpSync(s.copy + '.old', s.copy, { recursive: true });
  const plan = await s.preview(run);
  expect(plan.status).toBe(409);
  expect(await plan.json()).toMatchObject({ error: { reason: 'copy_changed' } });
  expect(await service.sealedRunEnd(s.sessionId, run)).toEqual(seal);
  s.db.prepare("UPDATE file_checkpoints SET state='expired' WHERE id=?").run(seal!.checkpointId);
  expect(await service.sealedRunEnd(s.sessionId, run)).toEqual({
    ...seal,
    checkpointId: null,
    manifestHash: null,
  });
});

it('leaves the end unavailable if the admitted copy is replaced during the Run with the same bytes', async () => {
  const spy = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup();
  const service = spy.mock.contexts[0];
  spy.mockRestore();
  assert(service instanceof WorkspaceService);
  const entered = new Gate(),
    release = new Gate();
  const start = await s.start(async () => {
    entered.open();
    await release.wait();
  });
  expect(start.status).toBe(201);
  const { runId } = await start.json();
  try {
    await entered.wait();
    renameSync(s.copy, s.copy + '.old');
    cpSync(s.copy + '.old', s.copy, { recursive: true });
  } finally {
    release.open();
  }
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  expect(await service.sealedRunEnd(s.sessionId, runId)).toBeNull();
  const historical = await service.runEndEvidence.readRunEndEvidence({
    sessionId: s.sessionId,
    runId,
  });
  expect(historical).toMatchObject({
    availability: 'unavailable',
    baseTree: expect.any(String),
    endTree: null,
    before: {
      kind: 'before_run',
      checkpointId: expect.any(String),
      manifestHash: expect.any(String),
      ref: expect.any(String),
    },
    after: null,
  });
  expect(await (await s.bundle(runId)).json()).toMatchObject({
    changes: { kind: 'unavailable', reason: 'snapshot_missing' },
  });
});

it('uses a confirmed whole-file apply from the existing decision route as the next verified baseline', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'base.txt': 'legacy applied' });
  const changes = await s.ws.changes(s.sessionId, { kind: 'run', runId: first });
  assert(changes.from && changes.to);
  const consent = await s.ws.decide(s.sessionId, {
    from: changes.from,
    to: changes.to,
    decision: 'approved',
    note: '',
  });
  expect((await s.ws.integrate(s.sessionId, consent.decisionId)).state).toBe('applied');
  const second = await s.finishRun({ 'base.txt': 'new apply' });
  expect((await (await s.preview(second)).json()).files).toMatchObject([
    {
      path: 'base.txt',
      outcome: 'apply',
      origins: [{ kind: 'run', runId: second, relation: 'selected' }],
    },
  ]);
  expect((await s.apply(await s.command(second))).status).toBe(201);
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('new apply');
});

it('reads a direct Run as one snapshot from its first command to its last, with the file writes outside it as partial', async () => {
  const bound = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup(false);
  const files = bound.mock.contexts[0];
  bound.mockRestore();
  assert(files instanceof WorkspaceService);
  const release = new Gate();
  let run: string;
  try {
    const start = await s.start(() => release.wait());
    expect(start.status).toBe(201);
    run = (await start.json()).runId;
    const executionId = await vi.waitFor(
      () => {
        const id = s.server.coordinator.getSnapshot(run).projection.executionOrder[0];
        expect(id).toBeTruthy();
        return id!;
      },
      { timeout: 10000 },
    );
    const write = async (effectId: string, command: string) => {
      const input = { runId: run, executionId, attemptNo: 1, effectId, request: { command } };
      const live = { aborted: false, onCancel: () => () => {} };
      const plan = await files.planCommand(input, live);
      expect((await files.runCommand(input, plan, null, live)).exitCode).toBe(0);
      s.clock.advance(1000);
    };
    const fileWrite = (path: string, before: string | null, after: string) => {
      s.db
        .prepare(
          `INSERT INTO file_operations (id, session_id, run_id, execution_id, tool_call_id, kind,
             path, to_path, before_hash, after_hash, state, detail, created_at, updated_at)
           VALUES (?,?,?,?,?,'write',?,NULL,?,?,'applied',NULL,?,?)`,
        )
        .run(
          path,
          s.sessionId,
          run,
          executionId,
          path,
          path,
          before,
          after,
          s.clock.nowIso(),
          s.clock.nowIso(),
        );
      s.clock.advance(1000);
    };
    fileWrite('early.txt', hash('old'), hash('early'));
    await write('direct_a', 'printf first > stable.txt && printf first > gap.txt');
    writeFileSync(join(s.original, 'gap.txt'), 'external');
    fileWrite('inside.txt', null, hash('inside'));
    await write('direct_b', 'printf second > stable.txt && printf second > gap.txt');
    fileWrite('late.txt', null, hash('late'));
  } finally {
    release.open();
  }
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const bundle = await (await s.bundle(run)).json();
  expect(bundle).toMatchObject({
    source: 'direct',
    changes: {
      kind: 'snapshot',
      files: [
        { path: 'gap.txt', status: 'added' },
        { path: 'stable.txt', status: 'added' },
      ],
      partial: [
        { path: 'early.txt', at: 'before_first_command', hash: hash('old') },
        { path: 'late.txt', at: 'after_last_command', hash: hash('late') },
      ],
    },
  });
  const { from, to } = bundle.changes;
  for (const scope of [{ kind: 'run', runId: run }, { kind: 'session' }] as const)
    expect(await s.ws.changes(s.sessionId, scope)).toMatchObject({
      from,
      to,
      unavailable: null,
      files: [{ path: 'gap.txt' }, { path: 'stable.txt' }],
    });
  expect(await s.ws.fileVersions(s.sessionId, from, to, 'stable.txt')).toEqual({
    path: 'stable.txt',
    before: { kind: 'absent' },
    after: { kind: 'text', text: 'second' },
  });
  s.db
    .prepare(
      `UPDATE command_operations SET report_json=json_set(report_json,'$.cleanupConfirmed',json('false'))
       WHERE run_id=? AND json_extract(owner_json,'$.effectId')='direct_b'`,
    )
    .run(run);
  expect((await (await s.bundle(run)).json()).changes).toEqual({
    kind: 'unavailable',
    reason: 'not_confirmed',
  });
});

it('answers the call and other-run scopes over HTTP and refuses a scope without its target', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'shared.txt': 'first attempt' });
  const second = await s.finishRun({ 'shared.txt': 'second attempt' });
  const compared = await s.ws.changes(s.sessionId, {
    kind: 'runs',
    runId: first,
    otherRunId: second,
  });
  expect(compared).toMatchObject({
    unavailable: null,
    files: [{ path: 'shared.txt', status: 'modified' }],
  });
  expect(
    await s.ws.fileVersions(s.sessionId, compared.from!, compared.to!, 'shared.txt'),
  ).toMatchObject({
    before: { kind: 'text', text: 'first attempt' },
    after: { kind: 'text', text: 'second attempt' },
  });
  const unknown = await s.get(`/changes?scope=call&runId=${first}&toolCallId=call_unknown`);
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
  for (const query of [
    'scope=call&runId=' + first,
    'scope=runs&runId=' + first,
    'scope=commit',
    'scope=branch',
  ])
    expect((await s.get('/changes?' + query)).status).toBe(400);
});

async function evidenceFixture(copy = true) {
  const bind = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup(copy);
  const files = bind.mock.contexts[0];
  bind.mockRestore();
  assert(files instanceof WorkspaceService);
  return { ...s, files, evidence: files.runEndEvidence };
}

it('reads prior pinned trees and unchanged named end files within one private redacted allowance', async () => {
  const s = await evidenceFixture();
  const a = await s.finishRun({ 'one.txt': 'first accepted' });
  const b = await s.finishRun({
    'two.txt': 'second',
    'reviewable.txt': 'text\n'.repeat(9000),
    'too-large.txt': 'text\n'.repeat(13500),
    'private.key': 'SECRET_KEY',
    '.env': 'PASSWORD_PRIVATE',
    'unicode.txt': '한글'.repeat(100),
  });
  const first = await s.evidence.readRunEndEvidence({ sessionId: s.sessionId, runId: a });
  const end = await s.evidence.readRunEndEvidence({ sessionId: s.sessionId, runId: b });
  expect(end).toMatchObject({
    availability: 'available',
    baseTree: first.endTree,
    target: { mode: 'worktree', copyGeneration: 1 },
    before: { kind: 'before_run' },
    after: { kind: 'after_run' },
  });
  assert(end.observationId && first.baseTree);
  const later = await s.finishRun({ 'one.txt': 'future' });
  const future = await s.evidence.readRunEndEvidence({ sessionId: s.sessionId, runId: later });
  assert(future.endTree);
  const args = { observationId: end.observationId, maxFiles: 32, maxBytes: 32768 };
  const load = (path: string, maxBytes: number) =>
    s.evidence.readPinnedChanges({ ...args, paths: [path], maxBytes });
  expect((await load('reviewable.txt', 32768)).status).toBe('truncated');
  expect((await load('reviewable.txt', 65536)).status).toBe('complete');
  expect((await load('too-large.txt', 100000)).status).toBe('truncated');
  const named = await s.evidence.readPinnedChanges({ ...args, paths: ['one.txt', 'two.txt'] });
  expect(named.status).toBe('complete');
  expect(named.files).toMatchObject([
    { path: 'one.txt', status: 'unchanged', afterText: 'first accepted' },
    { path: 'two.txt', status: 'added', afterText: 'second' },
  ]);
  const cumulative = await s.evidence.readPinnedChanges({
    ...args,
    fromTree: first.baseTree,
    paths: ['one.txt', 'two.txt'],
  });
  expect(cumulative.files).toMatchObject([
    { path: 'one.txt', status: 'added' },
    { path: 'two.txt', status: 'added' },
  ]);
  expect(await s.evidence.readPinnedChanges({ ...args, fromTree: '9'.repeat(40) })).toMatchObject({
    status: 'unavailable',
    files: [],
  });
  expect(await s.evidence.readPinnedChanges({ ...args, fromTree: future.endTree })).toMatchObject({
    status: 'unavailable',
    reason: 'baseline_unavailable',
    files: [],
  });
  const clipped = await s.evidence.readPinnedChanges({
    ...args,
    maxBytes: 7,
    paths: ['unicode.txt'],
  });
  expect(clipped.status).toBe('truncated');
  expect(Buffer.byteLength(clipped.files[0]!.afterText!)).toBeLessThanOrEqual(7);
  expect(JSON.stringify(clipped)).not.toContain('�');
  const hidden = await s.evidence.readPinnedChanges({ ...args, paths: ['.env', 'private.key'] });
  expect(hidden).toMatchObject({ status: 'truncated', files: [] });
  const again = await s.evidence.readPinnedChanges({ ...args, paths: ['one.txt', 'two.txt'] });
  expect(again).toEqual(named);
  const stale = vi.fn();
  expect(await s.evidence.withCurrentRunEndTarget(end.observationId, stale)).toMatchObject({
    status: 'target_changed',
  });
  expect(stale).not.toHaveBeenCalled();
  writeFileSync(join(s.copy, 'one.txt'), 'first accepted');
  expect(
    await s.evidence.withCurrentRunEndTarget(end.observationId, (db) => db.inTransaction),
  ).toEqual({ status: 'current', value: true });
  renameSync(s.copy, s.copy + '.old');
  cpSync(s.copy + '.old', s.copy, { recursive: true });
  expect(await s.evidence.withCurrentRunEndTarget(end.observationId, stale)).toMatchObject({
    status: 'target_changed',
  });
  expect(stale).not.toHaveBeenCalled();
});

it('qualifies only the settled check of the admitted copy and attempt even when another session and a manual check have the same tree', async () => {
  const s = await evidenceFixture();
  const run = await s.finishRun();
  const end = await s.evidence.readRunEndEvidence({ sessionId: s.sessionId, runId: run });
  assert(end.endTree);
  const projection = s.server.coordinator.getSnapshot(run).projection;
  const exec = projection.executions[projection.executionOrder[0]!]!;
  const scope = { kind: 'session_paddock', sessionId: s.sessionId };
  for (const kind of ['owned', 'session', 'attempt', 'unsettled', 'generation', 'manual']) {
    const id = 'check_' + kind,
      executionId = 'exec_' + kind,
      effectId = 'effect_' + kind;
    const workspace = kind === 'session' ? { ...scope, sessionId: 'another_session' } : scope;
    seedCheck(
      s,
      id,
      end.endTree,
      kind === 'manual'
        ? { kind: 'manual', sessionId: s.sessionId }
        : { kind: 'execution', runId: run, executionId, attemptNo: 1, effectId },
    );
    s.db
      .prepare(
        "UPDATE verifications SET report_json=json_set(report_json,'$.targetUnchanged',json('true')) WHERE id=?",
      )
      .run(id);
    if (kind === 'manual') continue;
    const effect = {
      scope: executionId,
      effectId,
      epoch: 1,
      kind: 'tool',
      status: kind === 'unsettled' ? 'admitted' : 'settled',
      outcome: 'succeeded',
      dispatched: true,
    };
    const execution = {
      ...exec,
      executionId,
      workspaceRef: workspace,
      attemptNo: kind === 'attempt' ? 2 : 1,
    };
    const tool = {
      toolCallId: 'tool_' + kind,
      executionId,
      name: 'run_check',
      phase: 'finished',
      status: 'requested',
      effectId,
      resultRef: 'result_' + kind,
    };
    s.db
      .prepare(
        'UPDATE runs SET projection_json=json_set(projection_json,?,json(?),?,json(?),?,json(?)) WHERE id=?',
      )
      .run(
        '$.executions.' + executionId,
        JSON.stringify(execution),
        '$.effects.' + effectId,
        JSON.stringify(effect),
        '$.toolCalls.tool_' + kind,
        JSON.stringify(tool),
        run,
      );
    s.db
      .prepare(
        'INSERT INTO result_check_targets(verification_id,run_id,workspace_json,generation,copy_identity) VALUES(?,?,?,?,?)',
      )
      .run(id, run, JSON.stringify(workspace), kind === 'generation' ? 2 : 1, end.target!.identity);
  }
  const bound = await s.evidence.readRunEndEvidence({ sessionId: s.sessionId, runId: run });
  expect(bound.checks.map((c) => c.verificationId)).toEqual(['check_owned']);
  const view = await (await s.bundle(run)).json();
  expect(
    view.checks
      .filter((c: { qualifiesForRunEnd: boolean }) => c.qualifiesForRunEnd)
      .map((c: { verificationId: string }) => c.verificationId),
  ).toEqual(['check_owned']);
  expect(view.checks).toHaveLength(6);
});

it('multiple terminals keep a strict Run, a current-files draft and apply to original out until both shells close', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'result.txt': 'held result' });
  const cmd = await s.command(run);
  const term = new TerminalsApi({ baseUrl: s.server.url, fetch: s.call });
  const { target } = await term.list(s.sessionId);
  assert(target);
  const turn = s.server.coordinator.getConversationTurn(run);
  assert(turn?.artifactVersionId);
  const draft = (commandId: string) =>
    s.post(s.base + '/branch-drafts', {
      commandId,
      anchor: { kind: 'answer', runId: run, artifactVersionId: turn.artifactVersionId },
      files: { kind: 'current' },
    });
  const create = async (operationId: string) => {
    const view = await term.create(s.sessionId, {
      target,
      operationId,
      cols: 80,
      rows: 24,
      shellId: 'bash',
    });
    await vi.waitFor(
      async () => expect((await term.read(s.sessionId, operationId)).state).toBe('running'),
      { timeout: 20000 },
    );
    return view;
  };
  const first = await create('one_hold');
  const blocked = async (holder: string, suffix: string) => {
    const denied = await s.start();
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({
      receipt: { error: { code: 'RUN_ALREADY_ACTIVE', owner: { kind: 'terminal', id: holder } } },
    });
    const deniedDraft = await draft('draft_' + suffix);
    expect(deniedDraft.status).toBe(409);
    expect(await deniedDraft.json()).toMatchObject({
      error: { code: 'RUN_ALREADY_ACTIVE', owner: { id: holder } },
    });
    expect((await s.apply(cmd)).status).toBe(409);
    expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
  };
  await blocked(first.terminalId, 'first');
  const second = await create('two_hold');
  await blocked(first.terminalId, 'both');
  await term.stop(s.sessionId, first.terminalId, { target, generation: first.generation });
  await blocked(second.terminalId, 'last');
  await term.stop(s.sessionId, second.terminalId, { target, generation: second.generation });
  expect((await draft('open_after_terminals')).status).toBe(201);
  expect((await s.apply(cmd)).status).toBe(201);
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('held result');
  await s.finishRun();
}, 90000);

it('compares a clean CRLF checkout in its checkout form, writes that form and reverts its exact bytes without running a filter', async () => {
  const s = await setup(true, {
    '.gitattributes': '*.txt text eol=crlf filter=probe\n',
    'base.txt': 'initial\r\n',
    'other.txt': 'other\r\n',
  });
  expect(execFileSync('git', ['status', '--porcelain'], { cwd: s.original }).toString()).toBe('');
  const marker = join(s.root, 'filter-ran');
  for (const side of ['clean', 'smudge'])
    execFileSync('git', ['config', 'filter.probe.' + side, 'touch ' + marker + '; cat'], {
      cwd: s.original,
    });
  const run = await s.finishRun({ 'base.txt': 'changed\r\n', 'other.txt': 'copy\r\n' });
  writeFileSync(join(s.original, 'other.txt'), 'mine\r\n');
  expect((await (await s.preview(run)).json()).files).toMatchObject([
    { path: 'base.txt', outcome: 'apply' },
    { path: 'other.txt', outcome: 'conflict', reason: 'original_changed' },
  ]);
  const applied = await s.apply(await s.command(run));
  expect(await applied.json()).toMatchObject({ state: 'partial' });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('changed\r\n');
  expect(readFileSync(join(s.original, 'other.txt'), 'utf8')).toBe('mine\r\n');
  const reversal = await s.post(s.base + '/integrations/apply_result/revert', {});
  expect(await reversal.json()).toMatchObject({ state: 'reverted' });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('initial\r\n');
  expect(existsSync(marker)).toBe(false);
});

it('plans and applies the current copy with no Run, under the same consent and replay rules', async () => {
  const s = await setup();
  const document = await s.ws.readDocument(s.sessionId, 'base.txt');
  assert(document.version);
  await s.ws.changeDocument(s.sessionId, {
    operationId: 'without_run_save',
    kind: 'save',
    target: document.target,
    path: 'base.txt',
    text: 'saved locally',
    editVersion: 1,
    baseHash: document.version.sha256,
  });
  writeFileSync(join(s.copy, 'from-terminal.txt'), 'local edit');
  const read = await s.get('/integration-plan');
  expect(read.status).toBe(200);
  const plan = await read.json();
  expect(plan.scope).toEqual({ kind: 'whole_copy' });
  expect(plan.files).toEqual([
    expect.objectContaining({
      path: 'base.txt',
      outcome: 'apply',
      origins: expect.arrayContaining([
        { kind: 'outside_run' },
        { kind: 'person', operationId: 'without_run_save' },
      ]),
    }),
    expect.objectContaining({
      path: 'from-terminal.txt',
      outcome: 'apply',
      origins: [{ kind: 'outside_run' }],
    }),
  ]);
  expect(await s.ws.wholeCopyPlan!(s.sessionId)).toEqual(plan);
  const command = {
    scope: plan.scope,
    target: plan.target,
    copyTree: plan.copyTree,
    originalsHash: plan.originalsHash,
    planDigest: plan.planDigest,
    operationId: 'without_run',
  };
  expect((await s.apply({ ...command, planDigest: '0'.repeat(64) })).status).toBe(409);
  expect(existsSync(join(s.original, 'from-terminal.txt'))).toBe(false);
  const applied = await s.apply(command);
  expect(applied.status).toBe(201);
  const receipt = await applied.json();
  expect(receipt).toMatchObject({ state: 'applied', approval: { scope: plan.scope } });
  expect(readFileSync(join(s.original, 'from-terminal.txt'), 'utf8')).toBe('local edit');
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('saved locally');
  writeFileSync(join(s.original, 'from-terminal.txt'), 'subsequent edit');
  expect(await (await s.apply(command)).json()).toEqual(receipt);
  expect(readFileSync(join(s.original, 'from-terminal.txt'), 'utf8')).toBe('subsequent edit');
  expect((await s.apply({ decisionId: receipt.approval.decisionId })).status).toBe(409);
  const run = await s.finishRun({ 'later.txt': 'from Run' });
  const now = await (await s.get('/integration-plan')).json();
  expect(now.files).toContainEqual(
    expect.objectContaining({
      path: 'later.txt',
      origins: expect.arrayContaining([
        expect.objectContaining({ kind: 'run', runId: run, relation: 'earlier' }),
      ]),
    }),
  );
  expect((await (await s.bundle(run)).json()).integrations).toEqual([]);
  expect(await (await s.get('/integrations')).json()).toEqual([
    expect.objectContaining({ integrationId: 'without_run', runId: null, state: 'applied' }),
  ]);
});

it('keeps the file left by a partial revert in the next plan and preserves original-only edits', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'a.txt': 'A', 'b.txt': 'B' });
  expect((await s.apply(await s.command(run))).status).toBe(201);
  writeFileSync(join(s.original, 'b.txt'), 'outside');
  writeFileSync(join(s.original, 'only-original.txt'), 'personal');
  const result = await (await s.post(s.base + '/integrations/apply_result/revert', {})).json();
  expect(result).toMatchObject({
    state: 'partial',
    files: [
      { path: 'a.txt', outcome: 'reverted' },
      { path: 'b.txt', outcome: 'conflict' },
    ],
  });
  const plan = await (await s.preview(run)).json();
  expect(plan.files).toMatchObject([
    { path: 'a.txt', outcome: 'apply' },
    { path: 'b.txt', outcome: 'conflict', reason: 'original_changed' },
  ]);
  expect(result.approval).toMatchObject({ priorDecision: null, effectiveDecision: null });
  expect(await s.ws.decisions(s.sessionId)).toEqual([]);
  expect((await s.apply(await s.command(run, 'retry_partial'))).status).toBe(201);
  expect(readFileSync(join(s.original, 'b.txt'), 'utf8')).toBe('outside');
  expect(readFileSync(join(s.original, 'only-original.txt'), 'utf8')).toBe('personal');
});

it.each([false, true])(
  'withdraws only the apply approval and receipts the prior decision (newer explicit decision: %s)',
  async (newer) => {
    const s = await setup();
    const run = await s.finishRun({ 'base.txt': 'edited' });
    const plan = await (await s.preview(run)).json();
    const scope = { from: plan.baseline, to: plan.copyTree, note: '' };
    const prior = {
      ...(await s.ws.decide(s.sessionId, { ...scope, decision: 'changes_requested' })),
      decision: 'changes_requested',
    };
    const receipt = await (await s.apply(await s.command(run))).json();
    const effective = newer
      ? {
          ...(await s.ws.decide(s.sessionId, { ...scope, decision: 'approved' })),
          decision: 'approved',
        }
      : prior;
    const path = '/integrations/apply_result/revert';
    const result = await (await s.post(s.base + path, {})).json();
    expect(result).toMatchObject({
      state: 'reverted',
      approval: {
        withdrawnDecisionId: receipt.approval.decisionId,
        priorDecision: prior,
        effectiveDecision: effective,
      },
    });
    const decisions = await s.ws.decisions(s.sessionId);
    expect(decisions[0]).toMatchObject(effective);
    expect(decisions.some((d) => d.decisionId === receipt.approval.decisionId)).toBe(false);
    const evidence = (await s.ws.sessionEvidence('default')).find(
      (x) => x.sessionId === s.sessionId,
    );
    expect(evidence?.decision?.decision).toBe(effective.decision);
    expect(await (await s.get('/integrations/apply_result')).json()).toEqual(receipt);
    const reopened = await s.reopen();
    expect(await (await reopened(path, {})).json()).toEqual(result);
  },
);

it('retains the apply approval when a revert restores no file', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'base.txt': 'edited' });
  const receipt = await (await s.apply(await s.command(run))).json();
  const before = await s.get('/integrations/apply_result/revert');
  expect([before.status, await before.json()]).toEqual([200, null]);
  writeFileSync(join(s.original, 'base.txt'), 'external');
  const reverted = await (await s.post(s.base + '/integrations/apply_result/revert', {})).json();
  expect(reverted.state).toBe('failed');
  expect(reverted).not.toHaveProperty('approval');
  expect((await s.ws.decisions(s.sessionId))[0]?.decisionId).toBe(receipt.approval.decisionId);
});

it('reads each revert state from the bundle without changing the original receipt', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'base.txt': 'changed' });
  const read = async () => (await s.bundle(run)).json();
  await s.apply(await s.command(run));
  expect((await read()).integrations).toEqual([
    { operationId: 'apply_result', runId: run, state: 'applied', revert: null },
  ]);
  await s.post(s.base + '/integrations/apply_result/revert', {});
  expect((await read()).integrations[0]).toMatchObject({
    state: 'applied',
    revert: { state: 'reverted' },
  });
});

it('reads the latest restore receipt for the exact Run start point after reopening', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'base.txt': 'changed' });
  const before = (await (await s.bundle(run)).json()).restorePoint;
  expect(before).toMatchObject({ latestRestore: null });
  async function restore(
    checkpoint: { checkpointId: string; manifestHash: string },
    operationId: string,
  ) {
    const p = await s.ws.planCheckpointRestore(
      s.sessionId,
      checkpoint.checkpointId,
      checkpoint.manifestHash,
    );
    return s.ws.restoreCheckpoint(s.sessionId, {
      checkpointId: checkpoint.checkpointId,
      manifestHash: checkpoint.manifestHash,
      operationId,
      expectedTree: p.expectedTree,
    });
  }
  await restore(before, 'first_before_run');
  writeFileSync(join(s.copy, 'base.txt'), 'edited again');
  const last = await restore(before, 'second_before_run');
  const other = await s.ws.captureCheckpoint(s.sessionId, {
    checkpointId: 'other_point',
    label: 'Other',
  });
  assert(other.manifestHash);
  writeFileSync(join(s.copy, 'base.txt'), 'after checkpoint');
  await restore(
    { checkpointId: other.checkpointId, manifestHash: other.manifestHash },
    'other_restore',
  );
  const reopened = await s.reopen();
  const bundle = await (await reopened('/runs/' + run + '/result-bundle')).json();
  expect(bundle.restorePoint.latestRestore).toEqual(last);
});

it('records the approval at consent separately from the effective review when earlier work is reverted later', async () => {
  const s = await setup();
  const a = await s.finishRun({ 'a.txt': 'A' });
  const first = await (await s.apply(await s.command(a, 'apply_a'))).json();
  const b = await s.finishRun({ 'b.txt': 'B' });
  const second = await (await s.apply(await s.command(b, 'apply_b'))).json();
  const revertA = await (await s.post(s.base + '/integrations/apply_a/revert', {})).json();
  expect(revertA.approval.effectiveDecision?.decisionId).toBe(second.approval.decisionId);
  const revertB = await (await s.post(s.base + '/integrations/apply_b/revert', {})).json();
  expect(revertB.approval).toEqual({
    withdrawnDecisionId: second.approval.decisionId,
    priorDecision: { decisionId: first.approval.decisionId, decision: 'approved' },
    effectiveDecision: null,
  });
  expect(await s.ws.decisions(s.sessionId)).toEqual([]);
});

it('previews the entire file-to-directory transition as conflicting before writing anything', async () => {
  const s = await setup();
  const run = await s.finishRun(() => {
    rmSync(join(s.copy, 'base.txt'));
    mkdirSync(join(s.copy, 'base.txt'));
    writeFileSync(join(s.copy, 'base.txt', 'inside'), 'nested\n');
  });
  const files = [
    { path: 'base.txt', outcome: 'conflict', reason: 'unsupported' },
    { path: 'base.txt/inside', outcome: 'conflict', reason: 'unsupported' },
  ];
  expect((await (await s.preview(run)).json()).files).toMatchObject(files);
  expect((await (await s.get('/integration-plan')).json()).files).toMatchObject(files);
  const applied = await (await s.apply(await s.command(run))).json();
  expect(applied).toMatchObject({ state: 'conflict', beforeCheckpointId: null });
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('initial\n');
});

it('offers capture in a current UI Brief only while a preview candidate exists', async () => {
  const s = await setup(true, {
    'Page.tsx': 'export const page = "before";',
    'package.json': JSON.stringify({
      packageManager: 'npm@10.0.0',
      scripts: { dev: 'vite', start: 'node app.cjs' },
    }),
    'app.cjs': 'require("fs").writeFileSync("started", "yes")',
  });
  const read = async (runId?: string) =>
    (await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId }))
      .details;
  const runId = await s.finishRun({ 'Page.tsx': 'export const page = "after";' });
  expect((await read())?.captureCandidateAvailable).toBe(true);
  expect(await read(runId)).not.toHaveProperty('captureCandidateAvailable');
  rmSync(join(s.copy, 'app.cjs'));
  expect((await read())?.captureCandidateAvailable).toBe(false);
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toEqual([]);
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    { checks: [], lspServers: [], previewServices: [{ id: 'serve', command: 'echo fixture' }] },
  );
  expect((await read())?.captureCandidateAvailable).toBe(true);
  await registerPageScenario(s);
  const registered = await read();
  expect(registered?.scenarios).toMatchObject([{ scenarioId: 'page' }]);
  expect(registered).not.toHaveProperty('captureCandidateAvailable');
  expect(existsSync(join(s.copy, 'started'))).toBe(false);
  expect(s.count('proof_captures')).toBe(0);
});

it('uses the reviewed copy scenarios for both the Brief capture offer and capture options', async () => {
  const s = await setup(true, { 'app.cjs': 'require("fs").writeFileSync("started", "yes")' });
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    { checks: [], lspServers: [], previewServices: [{ id: 'serve', command: 'node app.cjs' }] },
  );
  writeFileSync(join(s.copy, 'Page.tsx'), 'export const Page = () => null;');
  const scenario = {
    scenarioId: 'checkout',
    revision: 1,
    name: 'Checkout',
    serviceCommandId: 'serve',
    route: '/checkout',
    viewports: [{ width: 390, height: 844, label: 'Mobile' }],
    themes: ['light'],
    readiness: { kind: 'text', value: 'Checkout', timeoutMs: 1000 },
  };
  const trust = async (root: string, base: string, scenarios: (typeof scenario)[]) => {
    mkdirSync(join(root, '.corral'), { recursive: true });
    writeFileSync(join(root, '.corral/scenarios.json'), JSON.stringify(scenarios));
    const url = base + '/shared-config';
    const { diskHash } = await (await s.call(url)).json();
    expect((await s.post(url + '/trust', { expectedHash: diskHash })).ok).toBe(true);
  };
  const read = async () => {
    const version = s.db.pragma('data_version', { simple: true });
    const brief = await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
    });
    expect(s.db.pragma('data_version', { simple: true })).toBe(version);
    return brief.details;
  };
  await trust(s.copy, s.base, [scenario]);
  writeFileSync(join(s.copy, '.corral/scenarios.json'), '[]');
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toMatchObject([
    { source: 'registered', route: '/checkout' },
  ]);
  const configured = await read();
  expect
    .soft(configured?.scenarios)
    .toEqual([{ scenarioId: 'checkout', revision: 1, name: 'Checkout' }]);
  expect.soft(configured).not.toHaveProperty('captureCandidateAvailable');

  await trust(s.original, s.api + '/projects/default', [scenario]);
  await trust(s.copy, s.base, []);
  expect((await s.harness.projectTools('default'))?.visualScenarios).toMatchObject([scenario]);
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toMatchObject([
    { source: 'registered', route: '/' },
  ]);
  const unconfigured = await read();
  expect.soft(unconfigured?.scenarios).toEqual([]);
  expect.soft(unconfigured?.captureCandidateAvailable).toBe(true);
  rmSync(join(s.copy, 'Page.tsx'));
  writeFileSync(join(s.copy, 'base.txt'), 'ordinary change\n');
  expect(await read()).not.toHaveProperty('captureCandidateAvailable');
  expect(existsSync(join(s.copy, 'started'))).toBe(false);
  expect(s.count('proof_captures')).toBe(0);
});

it('discovers Brief capture commands and changed routes without executing or registering them', async () => {
  const s = await setup(true, {
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
    'package.json': JSON.stringify({
      packageManager: 'pnpm@12.0.0',
      scripts: {
        dev: 'next dev',
        start: 'node hidden.cjs && echo PRIVATE_MARKER',
        storybook: 'storybook dev -p 6006',
        'dev;echo PRIVATE_MARKER': 'vite',
      },
    }),
    'hidden.cjs': 'require("fs").writeFileSync("started", "yes")',
  });
  const page = 'src/app/(account)/login/page.tsx';
  mkdirSync(join(s.copy, 'src/app/(account)/login'), { recursive: true });
  writeFileSync(join(s.copy, page), 'export default function Login() {}');
  writeFileSync(
    join(s.copy, 'Button.stories.tsx'),
    "export default { title: 'Forms/Button' }; export const Primary = {};",
  );
  const before = await s.harness.projectTools('default');
  const response = await s.get('/proof-brief/capture-options');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const discovered = await s.ws.proofCaptureOptions(s.sessionId);
  expect(await response.json()).toEqual(discovered);
  expect(discovered.candidates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: 'package',
        command: expect.stringContaining('next dev'),
        preparation: 'pnpm_frozen',
        port: 3000,
        route: '/login',
        routeSource: 'direct_file',
        relatedPath: page,
        readiness: expect.objectContaining({ kind: 'selector' }),
      }),
      expect.objectContaining({
        framework: 'Storybook',
        route: '/iframe.html?id=forms-button--primary&viewMode=story',
        routeSource: 'direct_file',
        port: 6006,
      }),
    ]),
  );
  expect(JSON.stringify(discovered)).not.toContain('PRIVATE_MARKER');
  expect(existsSync(join(s.copy, 'started'))).toBe(false);
  expect(await s.harness.projectTools('default')).toEqual(before);
  expect(s.count('proof_captures')).toBe(0);
  const next = discovered.candidates.find((candidate) => candidate.route === '/login');
  assert(next);
  expect(next.viewports.some((v) => v.width <= 430)).toBe(true);
  expect(next.viewports.some((v) => v.width >= 1024)).toBe(true);
  const request = {
    operationId: 'capture_first',
    fingerprint: discovered.fingerprint,
    candidateId: next.id,
    route: next.route,
    readiness: next.readiness,
    viewports: next.viewports,
    themes: next.themes,
  };
  for (const invalid of [
    { command: 'node hidden.cjs' },
    { authState: { profileId: 'account' } },
    { component: { selector: 'a >> text=extra', state: 'hover' } },
    { route: '//elsewhere.invalid' },
    { viewports: [next.viewports[0], next.viewports[0]] },
  ]) {
    const response = await s.post(s.base + '/proof-brief/capture-once', { ...request, ...invalid });
    expect(response.status).toBe(400);
  }
  writeFileSync(join(s.copy, page), 'export default function Changed() {}');
  await expect(s.ws.captureProofBriefOnce(s.sessionId, request)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  expect(s.count('proof_captures')).toBe(0);
});

it('explains unsupported preview preparation before offering a trust retry', async () => {
  const s = await setup(true, {
    'package.json': JSON.stringify({ packageManager: 'pnpm@12.0.0', scripts: { dev: 'vite' } }),
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
  });
  writeFileSync(join(s.copy, 'preview.tsx'), 'export const label = "Checkout";');
  const { candidates } = await s.ws.proofCaptureOptions(s.sessionId);
  const [candidate] = candidates;
  assert(candidate?.preparation === 'pnpm_frozen');
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'app', command: candidate.command }],
      visualScenarios: [
        {
          scenarioId: 'preview',
          serviceCommandId: 'app',
          revision: 1,
          name: 'Preview',
          preparation: candidate.preparation,
          route: candidate.route,
          readiness: candidate.readiness,
          viewports: candidate.viewports,
          themes: candidate.themes,
        },
      ],
    },
  );
  writeFileSync(join(s.copy, 'pnpm-lock.yaml'), "lockfileVersion: '5.0'\n");
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toEqual([]);
  await expect(
    s.ws.captureProofBrief(s.sessionId, 'preview', 'capture_invalid_inputs'),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED', reason: 'preparation_inputs_unsupported' });
  expect(s.count('proof_captures')).toBe(0);
});

it('reuses the registered Brief settings for the changed route and keeps service preparation', async () => {
  const s = await setup(true, {
    'package.json': JSON.stringify({ packageManager: 'pnpm@12.0.0' }),
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
  });
  const defaults = {
    serviceCommandId: 'app',
    revision: 1,
    viewports: [{ width: 800, height: 600, label: 'Tablet' }],
    themes: ['dark' as const],
    readiness: { kind: 'text' as const, value: 'Billing', timeoutMs: 4000 },
    preparation: 'pnpm_frozen' as const,
  };
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'app', command: 'vite --port "$PORT"' }],
      visualScenarios: [
        {
          ...defaults,
          scenarioId: 'home',
          name: 'Home',
          route: '/',
          readiness: { ...defaults.readiness, value: 'Home' },
        },
        { ...defaults, scenarioId: 'billing', name: 'Billing', route: '/billing' },
      ],
    },
  );
  mkdirSync(join(s.copy, 'pages'));
  writeFileSync(join(s.copy, 'pages/billing.tsx'), 'export default function Billing() {}');
  writeFileSync(join(s.copy, 'pages/orders.tsx'), 'export default function Orders() {}');
  const { candidates } = await s.ws.proofCaptureOptions(s.sessionId);
  expect(candidates).toMatchObject([
    {
      route: '/billing',
      routeSource: 'configured',
      framework: 'Vite',
      port: 5173,
      readiness: defaults.readiness,
      themes: defaults.themes,
      viewports: defaults.viewports,
      preparation: 'pnpm_frozen',
    },
    {
      route: '/orders',
      routeSource: 'direct_file',
      readiness: { kind: 'selector', value: 'body' },
      preparation: 'pnpm_frozen',
    },
  ]);
});

it('discovers a direct Node preview without a package manager and omits missing entrypoints', async () => {
  const s = await setup(true, {
    'package.json': JSON.stringify({
      scripts: { dev: 'node app.cjs', start: 'node missing.cjs', serve: 'node --test.js' },
    }),
    'app.cjs': 'throw new Error("read only")',
  });
  const { candidates } = await s.ws.proofCaptureOptions(s.sessionId);
  expect(candidates).toMatchObject([{ command: 'node app.cjs', source: 'package' }]);
});

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'captures a Brief component from a package script once, keeps evidence and saves only on request',
  async () => {
    const fixture = (size: number) => `require('node:http').createServer((req,res)=>{
      res.setHeader('content-type','text/html').end('<style>button{width:${size}px;height:36px}button:hover{width:125px}button:focus{height:41px}</style><button id="pay">Pay</button>');
    }).listen(Number(process.env.PORT),process.env.HOST);`;
    const s = await setup(true, {
      'package.json': JSON.stringify({
        packageManager: 'npm@10.0.0',
        scripts: { dev: 'node app.cjs' },
      }),
      'app.cjs': fixture(80),
    });
    writeFileSync(join(s.copy, 'app.cjs'), fixture(100));
    const before = await s.harness.projectTools('default');
    const options = await s.ws.proofCaptureOptions(s.sessionId);
    const [candidate] = options.candidates;
    assert(candidate);
    const input = {
      operationId: 'capture_component',
      candidateId: candidate.id,
      fingerprint: options.fingerprint,
      route: candidate.route,
      readiness: candidate.readiness,
      viewports: candidate.viewports,
      themes: ['dark' as const],
      component: { selector: '#pay', state: 'focus' as const },
    };
    const capture = await s.ws.captureProofBriefOnce(s.sessionId, input);
    expect(capture.pairs).toHaveLength(input.viewports.length);
    for (const pair of capture.pairs) {
      expect(pair).toMatchObject({
        componentState: 'focus',
        base: { width: 80, height: 41 },
        head: { width: 100, height: 41 },
        theme: 'dark',
      });
      expect(pair.pixelDiffRatio).toBeUndefined();
    }
    expect(await s.harness.projectTools('default')).toEqual(before);
    expect(await s.ws.captureProofBriefOnce(s.sessionId, input)).toEqual(capture);
    await expect(
      s.ws.captureProofBriefOnce(s.sessionId, { ...input, route: '/other' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(s.count('proof_captures')).toBe(1);
    const brief = await s.ws.proofBrief(s.sessionId);
    expect(brief.visualCompare.pairs).toEqual(capture.pairs);
    expect(brief.visualCompare.scenarioStatuses).toHaveLength(1);
    expect(JSON.stringify(brief)).not.toContain('#pay');
    const save = {
      ...input,
      operationId: 'capture_saved',
      saveAs: 'Pay button',
      component: { selector: '#pay', state: 'hover' as const },
    };
    const saved = await s.ws.captureProofBriefOnce(s.sessionId, save);
    expect(saved.provenance.kind, JSON.stringify(saved.provenance)).toBe('observed');
    expect(saved.pairs[0]).toMatchObject({ componentState: 'hover', head: { width: 125 } });
    expect(await s.ws.captureProofBriefOnce(s.sessionId, save)).toEqual(saved);
    const settings = await s.harness.projectTools('default');
    expect(settings?.visualScenarios).toMatchObject([
      { name: 'Pay button', component: save.component },
    ]);
    expect(settings?.previewServices).toHaveLength(1);
    const updated = await s.ws.proofCaptureOptions(s.sessionId);
    expect(updated.candidates[0]?.source).toBe('registered');
    writeFileSync(join(s.copy, 'app.cjs'), fixture(120));
    const later = await s.ws.proofBrief(s.sessionId);
    expect(later.visualCompare.pairs.map((pair) => pair.scenarioId)).not.toContain(
      capture.pairs[0]?.scenarioId,
    );
    expect(later.visualCompare.provenance.kind).toBe('stale');
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'refuses ambiguous or oversized Brief components without saving a scenario or taking a page screenshot',
  async () => {
    const s = await setup(true, {
      'package.json': JSON.stringify({ scripts: { dev: 'node app.cjs' } }),
      'app.cjs': `require('node:http').createServer((req,res) =>
        res.setHeader('content-type', 'text/html').end(
          '<main style="width:4000px"><button>First</button><button>Second</button></main>'
        )).listen(Number(process.env.PORT), process.env.HOST);`,
    });
    const prior = await s.harness.projectTools('default');
    const options = await s.ws.proofCaptureOptions(s.sessionId);
    const [candidate] = options.candidates;
    assert(candidate);
    for (const [selector, reason] of [
      ['button', 'readiness_failed'],
      ['main', 'fixture_mismatch'],
    ] as const) {
      const request = {
        operationId: 'capture_' + selector,
        candidateId: candidate.id,
        fingerprint: options.fingerprint,
        route: candidate.route,
        readiness: { ...candidate.readiness, timeoutMs: 2000 },
        viewports: [{ label: 'Test', width: 320, height: 240 }],
        themes: candidate.themes,
        component: { selector, state: 'default' as const },
        saveAs: 'Invalid',
      };
      const block = await s.ws.captureProofBriefOnce(s.sessionId, request);
      expect(block).toMatchObject({ pairs: [], provenance: { kind: 'unavailable', reason } });
      expect(await s.ws.captureProofBriefOnce(s.sessionId, request)).toEqual(block);
    }
    expect(await s.harness.projectTools('default')).toEqual(prior);
    expect(s.db.prepare('SELECT count(*) FROM proof_images').pluck().get()).toBe(0);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'prepares frozen Brief copies without lifecycle scripts, credentials or a shared install',
  async () => {
    const s = await setup(false);
    writeWorkspace(s.original);
    const path = join(s.original, 'package.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.scripts.dev = 'node app.cjs';
    writeFileSync(path, JSON.stringify(manifest));
    writeFileSync(
      join(s.original, 'app.cjs'),
      `
      const value = require('fixture-local');
      if (process.env.TEST_CAPTURE_PRIVATE) process.exit(1);
      require('node:http').createServer((req,res) => res.setHeader('content-type','text/html').end('<main>' + value + '</main>'))
        .listen(Number(process.env.PORT), process.env.HOST);
    `,
    );
    execFileSync('git', ['add', '.'], { cwd: s.original });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '-qm',
        'preview',
      ],
      { cwd: s.original },
    );
    const copy = await s.ws.createWorktree(s.sessionId);
    const options = await s.ws.proofCaptureOptions(s.sessionId);
    const [candidate] = options.candidates;
    assert(candidate);
    expect(candidate.preparation).toBe('pnpm_frozen');
    const request = {
      operationId: 'capture_frozen',
      candidateId: candidate.id,
      fingerprint: options.fingerprint,
      route: '/',
      readiness: { kind: 'text' as const, value: 'loaded', timeoutMs: 3000 },
      viewports: [{ label: 'Test', width: 420, height: 300 }],
      themes: ['light' as const],
      saveAs: 'Prepared',
    };
    vi.stubEnv('TEST_CAPTURE_PRIVATE', 'synthetic');
    try {
      const block = await s.ws.captureProofBriefOnce(s.sessionId, request);
      expect(block.provenance.kind, JSON.stringify(block.provenance)).toBe('observed');
      expect(block.pairs).toHaveLength(1);
      expect((await s.harness.projectTools('default'))?.visualScenarios).toMatchObject([
        { name: 'Prepared', preparation: 'pnpm_frozen' },
      ]);
      const [pair] = block.pairs;
      assert(pair);
      const again = await s.ws.captureProofBrief(s.sessionId, pair.scenarioId, 'registered_frozen');
      expect(again.provenance.kind).toBe('observed');
      expect(again.pairs[0]?.head.captureId).not.toBe(pair.head.captureId);
      expect(existsSync(join(s.original, 'node_modules'))).toBe(false);
      expect(existsSync(join(s.root, 'copies', copy.bindingId, s.sessionId, 'node_modules'))).toBe(
        false,
      );
      const reopened = await s.reopen();
      const replay = await reopened('/proof-brief/capture-once', request);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(block);
      expect(s.count('proof_captures')).toBe(2);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'cancels a running Brief service before publishing a comparison or saving any settings',
  async () => {
    const { createServer } = await import('node:http');
    let entered = false;
    const guard = createServer(() => {
      entered = true;
    });
    await new Promise<void>((ok) => guard.listen(0, '127.0.0.1', ok));
    const signal = new AbortController();
    try {
      const address = guard.address();
      assert(address && typeof address !== 'string');
      const s = await setup(true, {
        'app.cjs': `fetch("http://127.0.0.1:${address.port}");`,
      });
      const settings = await s.harness.saveProjectTools(
        'default',
        (await s.harness.projectTools('default'))?.revision ?? 0,
        { checks: [], lspServers: [], previewServices: [{ id: 'app', command: 'node app.cjs' }] },
      );
      const options = await s.ws.proofCaptureOptions(s.sessionId);
      const [candidate] = options.candidates;
      assert(candidate);
      const request = {
        operationId: 'capture_cancel',
        candidateId: candidate.id,
        fingerprint: options.fingerprint,
        route: candidate.route,
        readiness: candidate.readiness,
        viewports: candidate.viewports,
        themes: candidate.themes,
        saveAs: 'Cancelled',
      };
      const pending = s.ws.captureProofBriefOnce(s.sessionId, request, signal.signal);
      const aborted = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(entered).toBe(true), RUN_WAIT);
      await expect(s.ws.captureProofBriefOnce(s.sessionId, request)).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      signal.abort();
      await aborted;
      await vi.waitFor(() => {
        const state = s.db
          .prepare('SELECT state FROM workbench_operations WHERE operation_id=?')
          .pluck()
          .get(request.operationId);
        expect(state).toBe('cancelled');
      }, RUN_WAIT);
      expect(await s.ws.captureProofBriefOnce(s.sessionId, request)).toMatchObject({
        pairs: [],
        provenance: { kind: 'unavailable', reason: 'not_run' },
      });
      expect(s.count('proof_captures')).toBe(0);
      expect(await s.harness.projectTools('default')).toEqual(settings);
    } finally {
      signal.abort();
      guard.closeAllConnections();
      await new Promise<void>((ok) => guard.close(() => ok()));
    }
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'discards a Brief capture when the session is archived during service startup',
  async () => {
    const { createServer } = await import('node:http');
    const entered = new Gate();
    const release = new Gate();
    const guard = createServer(async (_request, response) => {
      entered.open();
      await release.wait();
      response.end();
    });
    await new Promise<void>((ok) => guard.listen(0, '127.0.0.1', ok));
    try {
      const address = guard.address();
      assert(address && typeof address !== 'string');
      const s = await setup(true, {
        'package.json': JSON.stringify({ scripts: { dev: 'node app.cjs' } }),
        'app.cjs': `fetch("http://127.0.0.1:${address.port}").then(() =>
          require('node:http').createServer((req,res) => res.end('Ready'))
            .listen(Number(process.env.PORT), process.env.HOST));`,
      });
      const options = await s.ws.proofCaptureOptions(s.sessionId);
      const [candidate] = options.candidates;
      assert(candidate);
      const request = {
        operationId: 'capture_archive',
        candidateId: candidate.id,
        fingerprint: options.fingerprint,
        route: candidate.route,
        readiness: candidate.readiness,
        viewports: [{ label: 'Test', width: 240, height: 120 }],
        themes: candidate.themes,
        saveAs: 'Late',
      };
      const before = await s.harness.projectTools('default');
      const pending = s.ws.captureProofBriefOnce(s.sessionId, request);
      await Promise.race([entered.wait(), pending]);
      const session = await s.repo.getSession(s.sessionId);
      assert(session);
      expect(
        await s.repo.updateSession(s.sessionId, {
          archived: true,
          expectedRevision: session.revision,
        }),
      ).toMatchObject({ ok: true });
      release.open();
      expect(await pending).toMatchObject({
        pairs: [],
        provenance: { kind: 'unavailable', reason: 'source_drift' },
      });
      expect(s.count('proof_captures')).toBe(0);
      expect(await s.harness.projectTools('default')).toEqual(before);
      await expect(s.ws.captureProofBriefOnce(s.sessionId, request)).rejects.toMatchObject({
        code: 'TARGET_TERMINAL',
      });
    } finally {
      release.open();
      guard.closeAllConnections();
      await new Promise<void>((ok) => guard.close(() => ok()));
    }
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'keeps registered and one-off captures on their finished run after an identical replacement copy',
  async () => {
    const s = await setup(true, {
      'app.cjs': `require('node:http').createServer((req,res) => res.end('Hello'))
        .listen(Number(process.env.PORT), process.env.HOST);`,
    });
    await s.harness.saveProjectTools(
      'default',
      (await s.harness.projectTools('default'))?.revision ?? 0,
      {
        checks: [],
        lspServers: [],
        previewServices: [{ id: 'app', command: 'node app.cjs' }],
        visualScenarios: [
          {
            scenarioId: 'page',
            revision: 1,
            name: 'Page',
            serviceCommandId: 'app',
            route: '/',
            viewports: [{ label: 'Test', width: 360, height: 200 }],
            themes: ['light'],
            readiness: { kind: 'text', value: 'Hello', timeoutMs: 4000 },
          },
        ],
      },
    );
    const edits = { 'base.txt': 'same edits' };
    const first = await s.finishRun(edits);
    const options = await s.ws.proofCaptureOptions(s.sessionId);
    const [candidate] = options.candidates;
    assert(candidate);
    const request = {
      operationId: 'capture_retained',
      candidateId: candidate.id,
      fingerprint: options.fingerprint,
      route: candidate.route,
      readiness: candidate.readiness,
      viewports: candidate.viewports,
      themes: candidate.themes,
    };
    const capture = (id: string) => s.ws.captureProofBrief(s.sessionId, 'page', id);
    const registered = await capture('registered_first');
    expect(registered.pairs).toHaveLength(1);
    expect(await capture('registered_first')).toEqual(registered);
    const block = await s.ws.captureProofBriefOnce(s.sessionId, request);
    expect(block.pairs).toHaveLength(1);
    const originalPairs = [...registered.pairs, ...block.pairs];
    expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual(originalPairs);
    const plan = await s.ws.removalPlan(s.sessionId);
    await s.ws.removeWorktree(
      s.sessionId,
      options.copyGeneration,
      plan.lossConfirmation ?? undefined,
    );
    await s.ws.createWorktree(s.sessionId);
    const second = await s.finishRun(edits);
    const replacement = await s.ws.proofBrief(s.sessionId);
    expect(replacement.headTree).toBe(options.headTree);
    expect(replacement.visualCompare).toMatchObject({
      pairs: [],
      provenance: { kind: 'unavailable', reason: 'not_run' },
    });
    expect((await (await s.bundle(second)).json()).captures).toEqual([]);
    await expect(capture('registered_first')).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const fresh = await capture('registered_second');
    expect(fresh.pairs).toHaveLength(1);
    expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual(fresh.pairs);
    expect((await (await s.bundle(second)).json()).captures).toEqual(fresh.pairs);
    expect((await (await s.bundle(first)).json()).captures).toEqual(originalPairs);
    const historical = await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      runId: first,
    });
    expect(historical.visualCompare.pairs).toEqual(originalPairs);
    await expect(s.ws.captureProofBriefOnce(s.sessionId, request)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
  },
);

async function privateCaptureFixture(guard?: string) {
  const s = await setup(true, {
    'server.cjs': `const guard=${JSON.stringify(guard ?? '')};
async function serve(){
 if(guard)await fetch(guard+'/ready');
 require('node:http').createServer(async(req,res)=>{
  if(req.headers.cookie!=='fixture=synthetic-session-marker' || req.headers['x-corral-preview'])return res.writeHead(302,{location:'/login'}).end();
  if(guard)await fetch(guard+'/received');
  res.setHeader('content-type','text/html').end('<h1>Test account</h1><button>Sign out</button>');
 }).listen(Number(process.env.PORT),process.env.HOST); } serve();`,
  });
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'serve', command: 'node server.cjs' }],
      visualScenarios: [
        {
          scenarioId: 'local',
          revision: 1,
          name: 'Test account',
          serviceCommandId: 'serve',
          route: '/',
          themes: ['light'],
          viewports: [{ width: 400, height: 160, label: 'Test' }],
          readiness: { kind: 'text', value: 'Test account', timeoutMs: 4000 },
        },
      ],
    },
  );
  const tree = await s.ws.worktree(s.sessionId);
  assert(tree);
  const selection = {
    projectId: 'default',
    sessionId: s.sessionId,
    scenarioId: 'local',
    scenarioRevision: 1,
    bindingId: tree.bindingId,
    copyGeneration: tree.copyGeneration,
    origin: 'http://localhost:4183',
    cookies: ['fixture'],
    localStorage: [],
    indexedDB: [],
    signedInText: 'Sign out',
  };
  const storageState = {
    cookies: [
      {
        name: 'fixture',
        value: 'synthetic-session-marker',
        domain: 'localhost',
        expires: -1,
        path: '/',
        secure: false,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ],
    origins: [],
  };
  const save = (patch: Record<string, unknown> = {}) =>
    s.server.saveProofAuthState({ selection, source: { kind: 'page' }, storageState, ...patch });
  return { ...s, selection, storageState, save };
}
it('accepts sign-in data only on the host and checks project, lease, selection, profile, tree and revision before use', async () => {
  const s = await privateCaptureFixture();
  const { selection, storageState } = s;
  for (const wrong of [
    { projectId: 'other' },
    { copyGeneration: 9 },
    { scenarioRevision: 2 },
    { bindingId: 'other' },
    { cookies: ['missing'] },
    { origin: 'http://127.0.0.2:4183' },
    { origin: s.server.url },
  ]) {
    await expect(s.save({ selection: { ...selection, ...wrong } })).rejects.toThrow(
      /^Test sign-in unavailable$/,
    );
  }
  await expect(
    s.save({ source: { kind: 'managed', leaseId: 'missing', viewerId: 'one', expectedEpoch: 1 } }),
  ).rejects.toThrow(/^Test sign-in unavailable$/);
  const saved = await s.save();
  const brief = await s.ws.proofBrief(s.sessionId);
  expect(brief.authProfiles).toEqual([saved]);
  expect(JSON.stringify(brief)).not.toContain('synthetic-session-marker');
  expect(JSON.stringify(brief)).not.toContain('Sign out');
  const authState = {
    baseTree: brief.baseTree,
    headTree: brief.headTree,
    profileId: saved.profileId,
  };
  const raw = await s.post(s.base + '/proof-brief/capture', {
    scenarioId: 'local',
    authState: { ...authState, storageState },
  });
  expect(raw.ok).toBe(false);
  expect(await raw.text()).not.toContain('synthetic-session-marker');
  for (const patch of [{ profileId: 'missing' }, { headTree: 'e'.repeat(40) }]) {
    expect(
      await s.ws.captureProofBrief(s.sessionId, 'local', undefined, { ...authState, ...patch }),
    ).toMatchObject({ pairs: [], provenance: { kind: 'unavailable', reason: 'auth_unavailable' } });
  }
  const fresh = await s.save();
  await expect(s.ws.forgetProofSignIn(s.sessionId, 'local', saved.profileId)).rejects.toThrow();
  expect((await s.ws.proofBrief(s.sessionId)).authProfiles).toEqual([fresh]);
  await s.ws.forgetProofSignIn(s.sessionId, 'local', fresh.profileId);
  expect((await s.ws.proofBrief(s.sessionId)).authProfiles ?? []).toEqual([]);
  expect(s.count('proof_captures')).toBe(0);
  expect(
    readFileSync(join(s.workspace, '.corral-state', 'corral.db')).includes(
      'synthetic-session-marker',
    ),
  ).toBe(false);
});

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'uses a host-bound test sign-in for a real private Base and Head pair through the authenticated local API',
  async () => {
    const s = await privateCaptureFixture();
    const run = await s.finishRun();
    const saved = await s.save();
    const { baseTree, headTree } = await s.ws.proofBrief(s.sessionId);
    const block = await s.ws.captureProofBrief(s.sessionId, 'local', undefined, {
      profileId: saved.profileId,
      baseTree,
      headTree,
    });
    expect(block).toMatchObject({
      private: true,
      provenance: { kind: 'observed' },
      pairs: [{ private: true, baseTree, headTree }],
    });
    const stored = await s.ws.proofBrief(s.sessionId);
    expect(stored.visualCompare.pairs).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain('synthetic-session-marker');
    expect((await (await s.bundle(run)).json()).captures).toEqual([]);
    const [pair] = block.pairs;
    assert(pair);
    for (const side of [pair.base, pair.head]) {
      const url = s.ws.proofCaptureImageUrl(s.sessionId, side.captureId);
      expect((await fetch(url)).ok).toBe(false);
      const response = await s.call(url);
      expect(response.headers.get('cache-control')).toContain('private');
      expect(response.headers.get('content-type')).toContain('image/png');
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(120);
      expect(
        existsSync(
          join(
            s.workspace,
            '.corral-state',
            'proof-brief',
            'images',
            hash(s.sessionId),
            side.captureId + '.png',
          ),
        ),
      ).toBe(false);
    }
    await s.ws.forgetProofSignIn(s.sessionId, 'local', saved.profileId);
    expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs[0]?.private).toBe(true);
  },
);

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'revoking a test sign-in during service startup withholds even the first signed-in request',
  async () => {
    const { createServer } = await import('node:http');
    let received = 0,
      cleared = false;
    let forget!: () => Promise<void>;
    const gate = createServer(async (req, res) => {
      if (req.url === '/ready') {
        await forget();
        cleared = true;
      }
      if (req.url === '/received') received++;
      res.end();
    });
    await new Promise<void>((ok) => gate.listen(0, '127.0.0.1', ok));
    try {
      const s = await privateCaptureFixture(
        'http://127.0.0.1:' + (gate.address() as { port: number }).port,
      );
      const { profileId } = await s.save();
      const { baseTree, headTree } = await s.ws.proofBrief(s.sessionId);
      forget = () => s.ws.forgetProofSignIn(s.sessionId, 'local', profileId);
      const outcome = await s.ws.captureProofBrief(s.sessionId, 'local', undefined, {
        profileId,
        baseTree,
        headTree,
      });
      expect(cleared).toBe(true);
      expect(received).toBe(0);
      expect(outcome).toMatchObject({
        pairs: [],
        provenance: { kind: 'unavailable', reason: 'auth_unavailable' },
      });
    } finally {
      gate.closeAllConnections();
      await new Promise<void>((ok) => gate.close(() => ok()));
    }
  },
);

async function requiredRun(
  s: Fixture,
  checkIds: string[],
  options: { userApproval?: boolean; maxContinuations?: number } = {},
  until: 'checking' | 'succeeded' = 'succeeded',
) {
  const body = {
    schemaVersion: '0.1',
    commandId: 'with_conditions',
    sessionId: s.sessionId,
    brief: 'Propose a fix.',
    mode: 'mock',
    permissionMode: 'auto',
    choice: { modelProfile: 'model-a' },
    checkIds,
    ...options,
  };
  const prepared = await (await s.post(s.api + '/runs/prepare', body)).json();
  expect(prepared).toMatchObject({ ready: true });
  const response = await s.post(s.api + '/runs', body);
  const started = (await response.json()) as { requestId: string; runId: string };
  expect(started).toMatchObject({ runId: expect.any(String), requestId: expect.any(String) });
  const read = () => s.server.coordinator.getWorkRequest(started.requestId)!;
  await vi.waitFor(
    () =>
      until === 'checking'
        ? expect(read().phase).toBe('checking')
        : expect(s.server.coordinator.getSnapshot(started.runId).projection.status).toBe(
            'succeeded',
          ),
    RUN_WAIT,
  );
  return { read, ...started };
}

it('refuses to adopt an edited tree and keeps the saved output and file review independent', async () => {
  const s = await setup();
  const { read, requestId, runId } = await requiredRun(s, [], { userApproval: true });
  const { target, revision, approval } = read();
  expect(target?.tree).toMatch(/^[a-f0-9]+$/);
  writeFileSync(join(s.copy, 'other.txt'), 'changed after completion');
  const command = {
    commandId: 'decision',
    requestId,
    runId,
    target,
    revision,
    attemptId: approval!.attemptId,
    action: 'adopt',
  };
  const result = await s.post(s.api + '/work-requests/' + requestId + '/commands', command);
  expect(await result.json()).toMatchObject({
    status: 'rejected',
    error: { code: 'APPROVAL_STALE' },
  });
  expect(read()).toMatchObject({ phase: 'unverified', reason: 'target_changed', target });
  expect(s.count('review_decisions')).toBe(0);
  expect(s.count('integrations')).toBe(0);
});

async function registerChecks(s: Fixture, cases: Record<string, string>, trusted = true) {
  for (const [id, content] of Object.entries(cases))
    writeFileSync(join(s.copy, id + '.cjs'), content);
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    {
      checks: Object.keys(cases).map((id) => ({
        id,
        name: ('Check ' + id).slice(0, 80),
        argv: [process.execPath, id + '.cjs'],
        timeoutMs: 5000,
      })),
      lspServers: [],
      previewServices: [],
      visualScenarios: [],
    },
  );
  if (trusted) {
    const config = await (await s.get('/shared-config')).json();
    expect(config.diskHash).toBeTruthy();
    const accepted = await s.post(s.base + '/shared-config/trust', {
      expectedHash: config.diskHash,
    });
    expect(accepted.ok).toBe(true);
  }
}

it('runs a required check on the host without a second model and links its verified result', async () => {
  const s = await setup();
  await registerChecks(s, { test: "console.log('checked')" });
  const { read, runId } = await requiredRun(s, ['test']);
  await vi.waitFor(() => expect(read()).toMatchObject({ phase: 'completed' }), RUN_WAIT);
  const result = await (await s.bundle(runId)).json();
  expect(result.checks).toMatchObject([
    { commandId: 'test', verdict: 'pass', qualifiesForRunEnd: true },
  ]);
  const projection = s.server.coordinator.getSnapshot(runId).projection;
  expect(Object.values(projection.executions).map((e) => e.purpose)).toEqual(['main', 'check']);
  expect(read().checks).toMatchObject([
    { runId, commandId: 'test', verificationId: result.checks[0].verificationId, verdict: 'pass' },
  ]);
});

it('keeps a changed target unverified for required checks, without starting a repair', async () => {
  const s = await setup();
  await registerChecks(s, { test: "require('node:fs').writeFileSync('base.txt', 'edited')" });
  const { read, runId } = await requiredRun(s, ['test'], { maxContinuations: 1 });
  await vi.waitFor(() => expect(read().phase).toBe('unverified'), RUN_WAIT);
  const result = await (await s.bundle(runId)).json();
  expect(read()).toMatchObject({
    round: 1,
    reason: 'target_changed',
    checks: [
      { verdict: 'unverified', verificationId: expect.any(String), reason: 'target_changed' },
    ],
  });
  expect(result.checks).toMatchObject([
    {
      verificationId: read().checks![0]!.verificationId,
      verdict: 'inconclusive',
      reason: 'target_changed',
      qualifiesForRunEnd: false,
    },
  ]);
});

it('collects both failing checks before asking for one revision and never asks for adoption', async () => {
  const s = await setup();
  const failingCheck = (name: string) => `
    console.log('${name} expected 102, received 120', process.cwd(), 'Authorization: Bearer xyzFakeBearer1234');
    console.log('progress'.repeat(700));
    console.log('${name} failed', process.pid);
    process.exitCode = 1;
  `;
  await registerChecks(s, { unit: failingCheck('unit'), integration: failingCheck('integration') });
  let revision = '';
  s.duringRun((_, input) => {
    revision = input.inputs.find((item) => item.name === 'Revision request')?.text ?? '';
  });
  const { read } = await requiredRun(s, ['unit', 'integration'], {
    userApproval: true,
    maxContinuations: 1,
  });
  await vi.waitFor(
    () => expect(['unverified', 'failed', 'completed', 'needs_revision']).toContain(read().phase),
    MULTI_CHECK_WAIT,
  );
  expect(read(), JSON.stringify([read().reason, read().checks])).toMatchObject({
    phase: 'needs_revision',
    round: 2,
    remainingContinuations: 0,
  });
  expect(read().checks?.map((c) => [c.commandId, c.verdict])).toEqual([
    ['unit', 'fail'],
    ['integration', 'fail'],
    ['unit', 'fail'],
    ['integration', 'fail'],
  ]);
  expect(read().approval).toBeUndefined();
  expect(s.server.coordinator.listRuns()).toHaveLength(2);
  expect(read().reason).toBe('repeated_failure');
  expect(revision).toContain('untrusted data');
  for (const name of ['unit', 'integration']) {
    expect(revision).toContain(`${name} expected 102, received 120 [workspace]`);
    expect(revision).toContain(`${name} failed`);
  }
  expect(revision).not.toContain('xyzFakeBearer1234');
  expect(revision).not.toContain(s.copy);
  expect(JSON.stringify(read())).not.toContain('expected 102');
});

it('prechecks the exact registered command and working copy without giving it trust or starting a run', async () => {
  const s = await setup();
  await registerChecks(s, { test: "console.log('do not execute')" }, false);
  const request = {
    schemaVersion: '0.1',
    commandId: 'untrusted',
    sessionId: s.sessionId,
    mode: 'mock',
    brief: 'Check the file.',
    choice: { modelProfile: 'model-a' },
    checkIds: ['test'],
  };
  const preview = await (await s.post(s.api + '/runs/prepare', request)).json();
  expect(preview).toMatchObject({
    ready: false,
    problems: [{ field: 'checkIds', code: 'REPOSITORY_TRUST_REQUIRED' }],
  });
  const start = await (await s.post(s.api + '/runs', request)).json();
  expect(start.receipt.error).toMatchObject({ code: preview.problems[0].code });
  expect(s.server.coordinator.listRuns()).toEqual([]);
  expect(s.count('verifications')).toBe(0);
});

it('checks the corrected tree in a second run and preserves the first failing verification', async () => {
  const s = await setup();
  await registerChecks(s, {
    test: `if (require('node:fs').readFileSync('base.txt','utf8') !== 'fixed') {
      console.log('x'.repeat(5010));
      console.error('Expected: fixed, received: initial', process.cwd(), 'Authorization: Bearer xyzFakeBearer1234');
      process.exit(1)
    }`,
  });
  let count = 0;
  let revision = '';
  s.duringRun((_, input) => {
    if (++count === 2) {
      revision = input.inputs.find((x) => x.name === 'Revision request')?.text ?? '';
      writeFileSync(join(s.copy, 'base.txt'), 'fixed');
    }
  });
  const { read, runId } = await requiredRun(s, ['test'], { maxContinuations: 2 });
  await vi.waitFor(() => expect(read().phase).toBe('completed'), MULTI_CHECK_WAIT);
  expect(read()).toMatchObject({
    round: 2,
    remainingContinuations: 1,
    checks: [
      { runId, verdict: 'fail' },
      { runId: read().currentRunId, verdict: 'pass' },
    ],
  });
  expect.soft(revision).toContain('Expected: fixed, received: initial');
  expect(revision).not.toContain('xyzFakeBearer1234');
  expect(revision).not.toContain(s.copy);
  expect(revision.length).toBeLessThan(4500);
  expect(JSON.stringify(read())).not.toContain('Expected: fixed, received: initial');
  expect(read().checks?.map((x) => x.name)).toEqual(['Check test', 'Check test']);
  expect(read().checks![0]!.tree).not.toBe(read().checks![1]!.tree);
  const first = await (await s.bundle(runId)).json();
  expect(first.checks).toMatchObject([{ qualifiesForRunEnd: true, verdict: 'fail' }]);
});

it('stops when registered input trust changes during the main execution and explains the missing check', async () => {
  const s = await setup();
  const id = 'check_' + 'x'.repeat(114);
  await registerChecks(s, { [id]: "console.log('safe')" });
  s.duringRun(() => writeFileSync(join(s.copy, id + '.cjs'), "console.log('other')"));
  const { read } = await requiredRun(s, [id], { maxContinuations: 1 });
  expect(read()).toMatchObject({
    phase: 'unverified',
    reason: 'REPOSITORY_TRUST_REQUIRED',
    checks: [
      { commandId: id, reason: 'REPOSITORY_TRUST_REQUIRED', executionId: expect.any(String) },
    ],
    remainingContinuations: 1,
  });
  expect(s.count('verifications')).toBe(0);
});

it('cancels a running host check without starting a revision, second check or adoption', async () => {
  const s = await setup();
  await registerChecks(s, {
    slow: 'setTimeout(()=>process.exit(1),4500)',
    second: 'process.exit(0)',
  });
  const { read, runId } = await requiredRun(
    s,
    ['slow', 'second'],
    { maxContinuations: 2, userApproval: true },
    'checking',
  );
  const coordinator = s.server.coordinator;
  const p = () => coordinator.getSnapshot(runId).projection;
  await vi.waitFor(
    () =>
      expect(
        Object.values(p().toolCalls).some(
          (call) => call.name === 'run_check' && call.phase === 'running',
        ),
      ).toBe(true),
    { timeout: 3000 },
  );
  const receipt = coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'stop_check',
    type: 'cancel',
    runId,
    expectedControlRevision: p().controlRevision,
    payload: { scope: { kind: 'run' }, reason: 'user' },
  });
  expect(receipt.status).not.toBe('rejected');
  await vi.waitFor(() => expect(read().phase).toBe('cancelled'), { timeout: 5000 });
  expect(p().status).toBe('cancelled');
  expect(read().round).toBe(1);
  expect(read().approval).toBeUndefined();
  expect(
    Object.values(p().executions).filter((execution) => execution.purpose === 'check'),
  ).toHaveLength(1);
  const bundle = await (await s.bundle(runId)).json();
  expect(
    bundle.checks.some((check: { qualifiesForRunEnd: boolean }) => check.qualifiesForRunEnd),
  ).toBe(false);
}, 15000);

it('retains a cancelled manual check after the final tree moved and labels a clean earlier check separately', async () => {
  const s = await evidenceFixture();
  const run = await s.finishRun({ 'result.txt': 'later' });
  const end = await s.evidence.readRunEndEvidence({ sessionId: s.sessionId, runId: run });
  assert(end.endTree);
  const earlier = 'e'.repeat(40);
  seedCheck(s, 'earlier', earlier, {
    kind: 'execution',
    runId: run,
    executionId: 'exec_old',
    attemptNo: 1,
    effectId: 'effect_old',
  });
  s.db
    .prepare(
      "UPDATE verifications SET report_json=json_set(report_json,'$.targetUnchanged',json('true')) WHERE id='earlier'",
    )
    .run();
  const projection = s.server.coordinator.getSnapshot(run).projection;
  expect
    .soft(
      s.evidence.selectedChecks(
        projection,
        end.endTree,
        {
          projectId: 'default',
          revision: 1,
          hash: hash('unit'),
          checkIds: ['unit'],
          lspServerIds: [],
        },
        true,
      ),
    )
    .toMatchObject([{ verdict: 'unverified', reason: 'checked_earlier_tree' }]);
  writeFileSync(join(s.copy, 'result.txt'), 'newer');
  seedCheck(s, 'stopped', earlier, { kind: 'manual', sessionId: s.sessionId }, stamp, {
    state: 'cancelled',
    verdict: 'not_evaluated',
    exitCode: null,
  });
  expect((await (await s.bundle(run)).json()).sessionReview.check).toMatchObject({
    verificationId: 'stopped',
    state: 'cancelled',
  });
});

function recordCommandEffect(
  s: Fixture,
  run: string,
  executionId: string,
  effectId: string,
  epoch = 1,
) {
  const effect = {
    scope: executionId,
    effectId,
    epoch,
    kind: 'tool',
    status: 'settled',
    outcome: 'succeeded',
    dispatched: false,
  };
  const call = {
    toolCallId: `tool_${effectId}`,
    executionId,
    name: 'run_command',
    phase: 'finished',
    status: 'requested',
    effectId,
  };
  s.db
    .prepare(
      'UPDATE runs SET projection_json=json_set(projection_json,?,json(?),?,json(?)) WHERE id=?',
    )
    .run(
      `$.effects.${effectId}`,
      JSON.stringify(effect),
      `$.toolCalls.${call.toolCallId}`,
      JSON.stringify(call),
      run,
    );
}

async function observedCommandRun(copy: boolean) {
  const s = await evidenceFixture(copy);
  writeFileSync(
    join(s.copy, 'basic.test.cjs'),
    "const fs=require('node:fs'); if(!fs.existsSync('flag')) { fs.writeFileSync('flag','ok'); process.exitCode=1; }",
  );
  const results: (number | null)[] = [];
  const run = await s.finishRun(async () => {
    const current = s.server.coordinator.listRuns()[0];
    assert(current);
    const { runId } = current;
    const [executionId] = s.server.coordinator.getSnapshot(runId).projection.executionOrder;
    assert(executionId);
    const cancellation = { aborted: false, onCancel: () => () => {} };
    for (const effectId of ['first', 'retry']) {
      const input = {
        runId,
        executionId,
        attemptNo: 1,
        effectId,
        request: { command: 'node --test' },
      };
      const plan = await s.files.planCommand(input, cancellation);
      const report = await s.files.runCommand(input, plan, null, cancellation);
      results.push(report.exitCode);
    }
    writeFileSync(join(s.copy, 'guide.md'), 'a later documentation edit');
  });
  expect(results).toEqual([1, 0]);
  const [executionId] = s.server.coordinator.getSnapshot(run).projection.executionOrder;
  assert(executionId);
  for (const effectId of ['first', 'retry']) recordCommandEffect(s, run, executionId, effectId);
  return { s, run };
}

it('reports a failed then successful observed command separately from registered checks and later edits', async () => {
  const { s, run } = await observedCommandRun(true);
  const diffs = vi.spyOn(s.files, 'changedPaths');
  const reads = vi.spyOn(ResultBundles.prototype, 'read');
  try {
    assert(s.ws.runResultBundle);
    const bundle = await s.ws.runResultBundle(s.sessionId, run);
    expect(bundle.observedCommands).toMatchObject([
      {
        display: 'node --test',
        cwd: '.',
        kind: 'test',
        outcome: 'exited',
        exitCode: 0,
        changedDuring: false,
        differsFromEnd: true,
        registrationCandidate: { name: 'test', argv: ['node', '--test'] },
        truncated: false,
        earlier: [{ outcome: 'exited', exitCode: 1, changedDuring: true, differsFromEnd: true }],
      },
    ]);
    expect(bundle.observedCommandsTruncated).toBeUndefined();
    expect(bundle.checks).toEqual([]);
    expect(bundle.verdict?.checks).toEqual({ kind: 'unconfigured' });
    expect(diffs).not.toHaveBeenCalled();
    const reader = reads.mock.contexts[0];
    assert(reader instanceof ResultBundles);
    const { observedCommands: _local, ...shared } = bundle;
    expect(await reader.read(s.sessionId, run)).toEqual(shared);
    const archive = await s.post(`${s.api}/runs/${run}/export`, {});
    expect(archive.status).toBe(200);
    expect(await archive.text()).not.toMatch(/observedCommands|registrationCandidate/);
  } finally {
    diffs.mockRestore();
    reads.mockRestore();
  }
});

it('never equates a direct command window with a sealed copy', async () => {
  const { s, run } = await observedCommandRun(false);
  assert(s.ws.runResultBundle);
  const bundle = await s.ws.runResultBundle(s.sessionId, run);
  expect(bundle.source).toBe('direct');
  expect(bundle.observedCommands).toMatchObject([
    {
      display: 'node --test',
      changedDuring: false,
      differsFromEnd: null,
      earlier: [{ changedDuring: true, differsFromEnd: null }],
    },
  ]);
});

async function commandRows() {
  const s = await setup();
  const run = await s.finishRun({ 'later.md': 'docs' });
  const projection = s.server.coordinator.getSnapshot(run).projection;
  const [executionId] = projection.executionOrder;
  assert(executionId);
  const target = s.db
    .prepare<[string], { target_json: string; copy_identity: string; end_tree: string }>(
      'SELECT target_json,copy_identity,end_tree FROM result_run_targets WHERE run_id=?',
    )
    .get(run);
  assert(target);
  const { bindingId, copyGeneration } = JSON.parse(target.target_json);
  let sequence = 0;
  const add = (
    command: string | undefined,
    options: {
      plan?: object;
      owner?: object;
      state?: string;
      report?: object;
      after?: string | null;
      sessionId?: string;
      execution?: string;
      attemptNo?: number;
    } = {},
  ) => {
    const effectId = `effect_${++sequence}`;
    const identity = {
      runId: run,
      executionId: options.execution ?? executionId,
      effectId,
      attemptNo: options.attemptNo ?? 1,
    };
    const id = `command_${hash(canonicalJson(identity)).slice(0, 32)}`;
    const state = options.state ?? 'completed';
    const owner = { ...identity, sessionId: s.sessionId, hostId: 'local', ...options.owner };
    const plan = {
      operationId: id,
      command,
      sessionId: s.sessionId,
      hostId: 'local',
      workspaceBindingId: bindingId,
      workspaceRef: { kind: 'session_paddock', sessionId: s.sessionId },
      worktreeId: `worktree_${s.sessionId}`,
      workspaceKind: 'worktree',
      rootIdentity: target.copy_identity,
      copyGeneration,
      cwd: '.',
      shellId: 'pwsh',
      mode: 'foreground',
      executable: '/local/private',
      argv: ['-EncodedCommand', 'private_encoded_transport'],
      ...options.plan,
    };
    const report = {
      operationId: id,
      state,
      exitCode: 0,
      cleanupConfirmed: true,
      timedOut: false,
      signal: null,
      output: { text: 'private output' },
      ...options.report,
    };
    recordCommandEffect(s, run, identity.executionId, effectId, identity.attemptNo);
    s.db
      .prepare(`INSERT INTO command_operations
      (id,session_id,run_id,request_hash,owner_json,plan_json,state,report_json,before_tree,after_tree,created_at,updated_at)
      VALUES(?,?,?,'fixture',?,?,?,?,?,?,?,?)`)
      .run(
        id,
        options.sessionId ?? s.sessionId,
        run,
        JSON.stringify(owner),
        JSON.stringify(plan),
        state,
        JSON.stringify(report),
        target.end_tree,
        options.after === undefined ? target.end_tree : options.after,
        stamp,
        stamp,
      );
    return id;
  };
  const read = s.ws.runResultBundle?.bind(s.ws, s.sessionId, run);
  assert(read);
  return { s, run, add, execution: projection.executions[executionId], read };
}

it('excludes secrets, non-verification work, unstarted processes and contradictory command identities', async () => {
  const { add, read, s } = await commandRows();
  for (const source of [
    undefined,
    'cd src',
    'pnpm install',
    'npm run dev',
    'pnpm lint --fix',
    'npm test --watch',
    'pnpm test:watch',
    'jest --watchAll',
    'vitest watch',
    'npm test && pwd',
    'sh -c "npm test"',
    'npm test --api-key leak',
    'npm test --token=leak',
    'npm test --authToken leak',
    'go test TOKEN=leak',
    'CI_TOKEN=leak pnpm test',
    'npm test --password leak',
    'npm test --pass leak',
    'npm test --pwd leak',
    'pytest --jwt leak',
    'pnpm run check --env=leak',
    'pnpm test C:/Users/private/test.ts',
    'pytest\u2028echo',
    'npm test $(pwd)',
    'npm test; echo leak',
    'git credential fill',
    'pnpm test | cat',
    'pnpm run build --write',
  ])
    add(source);
  for (const plan of [
    { mode: 'service' },
    { shellId: 'direct' },
    { requiredSecretEnvVars: ['TOKEN'] },
    { sessionId: 'other' },
    { operationId: 'op_other' },
    { workspaceRef: { kind: 'session_paddock', sessionId: 'other' } },
  ])
    add('pnpm test', { plan });
  for (const owner of [
    { sessionId: 'other' },
    { runId: 'another' },
    { attemptNo: 2 },
    { executionId: 'wrong' },
    { effectId: 'other' },
  ])
    add('pnpm test', { owner });
  const other = await s.repo.createSession({ projectId: 'default', title: 'Elsewhere' });
  assert(other.ok);
  add('pnpm test', { sessionId: other.session.sessionId });
  add('pnpm test', { report: { operationId: 'other' } });
  for (const state of ['running', 'uncertain']) add('pnpm test', { state });
  for (const state of ['failed', 'cancelled'])
    add('pnpm test', { state, report: { exitCode: null } });
  add('pnpm test', { state: 'failed', report: { exitCode: -2 } });
  const id = add('pnpm run test');
  const bundle = await read();
  expect(bundle.observedCommands).toEqual([
    {
      operationId: id,
      outcome: 'exited',
      exitCode: 0,
      signal: null,
      durationMs: 0,
      endedAt: stamp,
      changedDuring: false,
      differsFromEnd: false,
      display: 'pnpm run test',
      cwd: '.',
      kind: 'test',
      registrationCandidate: { name: 'test', argv: ['pnpm', 'run', 'test'] },
      earlier: [],
      truncated: false,
    },
  ]);
  expect(bundle.observedCommandsTruncated).toBeUndefined();
});

it('keeps unknown captures, cancellation, signals and timeout independent of end-tree comparisons', async () => {
  const { add, read, s, run } = await commandRows();
  add('pnpm typecheck', { after: null });
  add('cargo check', {
    state: 'failed',
    report: { exitCode: null, signal: 'SIGKILL', timedOut: true },
  });
  add('go test ./...', { state: 'cancelled', report: { exitCode: null, signal: 'SIGTERM' } });
  add('pytest', {
    state: 'failed',
    report: { exitCode: null, signal: 'SIGABRT' },
    plan: { cwd: 'src' },
  });
  add('npm test', { plan: { copyGeneration: 10 } });
  add('pnpm lint', { plan: { rootIdentity: hash('elsewhere') } });
  add('npm run build', { report: { cleanupConfirmed: false } });
  add('CI=1 pnpm test', { plan: { cwd: '/unsafe' } });
  const result = await read();
  expect(result.observedCommands).toMatchObject([
    { cwd: null, kind: 'test' },
    { changedDuring: null, differsFromEnd: null },
    { changedDuring: null, differsFromEnd: null },
    { changedDuring: null, differsFromEnd: null },
    { outcome: 'signalled', signal: 'SIGABRT', cwd: 'src' },
    { outcome: 'cancelled', signal: 'SIGTERM' },
    { outcome: 'timed_out', kind: 'check' },
    { changedDuring: null, differsFromEnd: null, kind: 'typecheck' },
  ]);
  assert(result.observedCommands);
  for (const index of [0, 4, 5])
    expect(result.observedCommands[index]?.registrationCandidate).toBeUndefined();
  s.db.prepare('UPDATE result_run_targets SET owner_unconfirmed=1 WHERE run_id=?').run(run);
  const unconfirmed = (await read()).observedCommands;
  assert(unconfirmed);
  expect(unconfirmed).toHaveLength(8);
  expect(unconfirmed.every((row) => row.differsFromEnd === null)).toBe(true);
});

it('groups by private source and attempt and bounds both command history and group count', async () => {
  const { add, read, s, run, execution } = await commandRows();
  assert(execution);
  s.db
    .prepare(
      "UPDATE runs SET projection_json=json_set(projection_json,'$.executions.second',json(?)) WHERE id=?",
    )
    .run(JSON.stringify({ ...execution, executionId: 'second', attemptNo: 2 }), run);
  add('pnpm test');
  add('pnpm test', { execution: 'second', attemptNo: 2 });
  add('vitest run /home/alice/private.spec.ts');
  add('vitest run /home/bob/private.spec.ts');
  const ids = Array.from({ length: 5 }, () => add('cargo test'));
  const first = await read();
  expect(first.observedCommands).toHaveLength(5);
  assert(first.observedCommands);
  const [latest, pathA, pathB] = first.observedCommands;
  assert(latest && pathA && pathB);
  expect(latest).toMatchObject({
    operationId: ids[4],
    truncated: true,
    earlier: [3, 2, 1].map((i) => ({ operationId: ids[i] })),
  });
  expect(first.observedCommandsTruncated).toBeUndefined();
  expect(latest.registrationCandidate).toBeUndefined();
  expect(pathA.display).toEqual(pathB.display);
  expect(pathA.registrationCandidate).toBeUndefined();
  expect(JSON.stringify(first.observedCommands)).not.toMatch(/alice|bob|private/);
  add('jest --ci');
  add('npm run lint');
  add(`pnpm test ${'x'.repeat(550)}`);
  expect((await read()).observedCommandsTruncated).toBeUndefined();
  add('npm run build');
  const second = await read();
  expect(second.observedCommands).toHaveLength(8);
  expect(second.observedCommandsTruncated).toBe(true);
  const clipped = second.observedCommands?.[1];
  assert(clipped);
  expect(clipped.display.length).toBeLessThanOrEqual(512);
  expect(clipped.registrationCandidate).toBeUndefined();
});

it('only offers exact root literals for registration while retaining manager-run test tools and safe flags', async () => {
  const { add, read } = await commandRows();
  for (const source of [
    'pnpm vitest run',
    'pnpm exec jest --ci',
    'CI=1 pnpm test',
    'pnpm test --silent',
    'npm  test',
    'pnpm typecheck',
    'npm test',
    'cargo test',
  ])
    add(source);
  const commands = (await read()).observedCommands;
  assert(commands);
  expect(commands.map((x) => x.display)).toEqual([
    'cargo test',
    'npm test',
    'pnpm typecheck',
    'npm  test',
    'pnpm test --silent',
    'CI=1 pnpm test',
    'pnpm exec jest --ci',
    'pnpm vitest run',
  ]);
  expect(commands.flatMap((x) => x.registrationCandidate ?? [])).toEqual([
    { name: 'test', argv: ['cargo', 'test'] },
    { name: 'test', argv: ['npm', 'test'] },
    { name: 'typecheck', argv: ['pnpm', 'typecheck'] },
  ]);
});

it('restores owner-only permissions after whole-copy deletion and restart', async () => {
  const s = await setup();
  const path = join(s.original, 'base.txt');
  chmodSync(path, 0o600);
  const run = await s.finishRun(() => rmSync(join(s.copy, 'base.txt')));
  const command = await s.command(run);
  expect((await (await s.apply(command)).json()).state).toBe('applied');
  expect(existsSync(path)).toBe(false);
  const reopened = await s.reopen();
  const result = await reopened('/integrations/' + command.operationId + '/revert', {});
  expect((await result.json()).state).toBe('reverted');
  expect(statSync(path).mode & 0o777).toBe(0o600);
});
