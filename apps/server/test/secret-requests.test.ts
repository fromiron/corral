import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpSseTransport } from '@corral/client';
import { waitForProjection } from '@corral/core';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage, fauxToolCall } from '../src/testing.ts';

it('transmits a value through authenticated HTTP, passes it again in the conversation without a card, and retains no output or answer data', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-secret-request-'));
  const workspace = join(root, 'workspace');
  mkdirSync(join(workspace, '.corral'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral', 'config.json'),
    JSON.stringify({ schemaVersion: '0.1', modelProfiles: FAKE_PROFILES }),
  );
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  const token = 'test-bootstrap-token-0123456789abcdef';
  const server = await startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: token,
    worktreeRoot: join(root, 'worktrees'),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: fake.live,
  });

  const nextTurn = new Gate();
  const errors = vi.spyOn(console, 'error');
  let closeStream: (() => void) | undefined;
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const call: typeof fetch = (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('cookie', cookie);
      headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
      headers.set('origin', server.url);
      if (init.body) headers.set('content-type', 'application/json');
      return fetch(input, { ...init, headers });
    };
    const json = async (path: string, body?: unknown, method = 'POST') => {
      const response = await call(`${server.url}/api/v1${path}`, {
        method: body === undefined ? 'GET' : method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok)
        throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
      return response.status === 204 ? null : response.json();
    };
    const original = join(root, 'original');
    mkdirSync(original);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
        cwd: original,
      });
    git('init', '-q');
    writeFileSync(join(original, 'a.txt'), 'base\n');
    git('add', '.');
    git('commit', '-qm', 'initial');
    await json('/projects/default/workspace', { path: original }, 'PUT');
    const { session } = await json('/sessions', { projectId: 'default', title: 'One-use command' });

    await json(
      '/harness/profiles/auto_commands',
      {
        expectedRevision: 0,
        profile: {
          name: 'Explicit Auto commands',
          policy: 'trusted-native',
          allowedTools: ['run_command', 'write_artifact', 'submit_result'],
          resources: [],
          startupCommands: [],
        },
      },
      'PUT',
    );

    await json(`/sessions/${session.sessionId}/worktree`, {});
    const command =
      process.platform === 'win32'
        ? 'if (!$env:SECRET_VAR) { exit 5 }; echo $env:SECRET_VAR; echo http://127.0.0.1:5173; New-Item emitted -ItemType File | Out-Null; while (!(Test-Path release)) {Start-Sleep -Milliseconds 50}'
        : 'test -n "$SECRET_VAR" || exit 5; echo "$SECRET_VAR"; echo http://127.0.0.1:5173; touch emitted; while [ ! -f release ]; do sleep 0.05; done';
    const again =
      process.platform === 'win32'
        ? 'if (!$env:SECRET_VAR) { exit 5 }; echo $env:SECRET_VAR'
        : 'test -n "$SECRET_VAR" || exit 5; echo "$SECRET_VAR"';
    fake.setResponses([
      fauxAssistantMessage('{"template":"single","reason":"Direct answer."}'),
      fauxAssistantMessage(
        [
          fauxToolCall('run_command', {
            command,
            requiredSecretEnvVars: ['SECRET_VAR'],
            reason: 'Check the service.',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      async () => {
        await nextTurn.wait();
        return fauxAssistantMessage(
          [
            fauxToolCall('run_command', {
              command: again,
              requiredSecretEnvVars: ['SECRET_VAR'],
              reason: 'Check the service again.',
            }),
          ],
          { stopReason: 'toolUse' },
        );
      },
      fauxAssistantMessage([fauxToolCall('write_artifact', { text: 'Done.' })], {
        stopReason: 'toolUse',
      }),
      (context) =>
        fauxAssistantMessage(
          [
            fauxToolCall('submit_result', {
              artifactVersionIds: [
                JSON.stringify(context.messages)
                  .match(/artv_[a-f0-9]{32}/g)
                  ?.at(-1) ?? 'missing_artifact',
              ],
            }),
          ],
          { stopReason: 'toolUse' },
        ),
    ]);
    const { runId } = await json('/runs/auto', {
      schemaVersion: '0.1',
      commandId: 'start_secret',
      sessionId: session.sessionId,
      brief: 'Run the requested check.',
      choice: { modelProfile: 'model-a' },
      mode: 'live',
      permissionMode: 'auto',
      harness: { profileId: 'auto_commands', revision: 1 },
    });
    const request = await vi.waitFor(
      () => {
        const approvals = Object.values(server.coordinator.getSnapshot(runId).projection.approvals);
        expect(approvals).toHaveLength(1);
        expect(approvals[0]?.secretRequest).toBeDefined();
        return approvals[0]!.secretRequest!;
      },
      { timeout: 5000 },
    );
    const value = 'TEST_ONLY_SYNTHETIC_SECRET_VALUE';
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const stream: unknown[] = [];
    closeStream = transport.subscribe(runId, 0, {
      onEvent: (event) => stream.push(event),
      onFrame: (frame) => stream.push(frame),
      onSnapshot: (snapshot) => stream.push(snapshot.partialOutputs),
    });
    await vi.waitFor(() => expect(stream.length).toBeGreaterThan(0));
    const submission = {
      commandId: 'provide_once',
      requestId: request.requestId,
      expectedRevision: request.revision,
      decision: 'provide',
      values: { SECRET_VAR: value },
    };
    const path = `/runs/${runId}/secret-responses`;
    const url = server.url + '/api/v1' + path;
    for (const [headers, status] of [
      [{ origin: server.url }, 401],
      [{ origin: server.url, cookie }, 403],
      [
        {
          origin: 'https://other.example',
          cookie,
          'x-corral-csrf': login.headers.get('x-corral-csrf'),
        },
        403,
      ],
    ] as const)
      expect(
        (await fetch(url, { method: 'POST', headers: headers as Record<string, string> })).status,
      ).toBe(status);
    const invalid = await call(url, {
      method: 'POST',
      body: JSON.stringify({ ...submission, values: { SECRET_VAR: value + '\nmore' } }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain(value);
    const credentialFile = join(root, 'config', 'credentials.json');
    const savedCredentials = () =>
      existsSync(credentialFile) ? readFileSync(credentialFile) : null;
    const credentialsBefore = savedCredentials();
    const [receipt, concurrent] = await Promise.all([
      json(path, submission),
      json(path, submission),
    ]);
    expect(concurrent).toEqual(receipt);
    expect(receipt.secretResponse).toEqual({
      requestId: request.requestId,
      envSlots: ['SECRET_VAR'],
      outcome: 'provided',
      injected: false,
    });
    expect(await json(path, submission)).toEqual(receipt);
    const operation = `/sessions/${session.sessionId}/processes/${request.operationId}`;
    const empty = { text: '', nextOffset: 0, truncated: false };
    const treeRoot = join(root, 'worktrees');
    try {
      await vi.waitFor(
        () =>
          expect(
            server.coordinator.getSnapshot(runId).projection.approvals[request.requestId]
              ?.secretResponse?.injected,
          ).toBe(true),
        { timeout: 10000 },
      );
      const copy = join(treeRoot, readdirSync(treeRoot)[0]!, session.sessionId);
      await vi.waitFor(() => expect(existsSync(join(copy, 'emitted'))).toBe(true), {
        timeout: 10000,
      });
      expect(await json(`/sessions/${session.sessionId}/previews/candidates`)).toEqual({
        candidates: [],
      });
      expect(await json(operation)).toEqual({
        operationId: request.operationId,
        state: 'running',
        exitCode: null,
        cleanupConfirmed: false,
      });
      expect(await json(operation + '/output')).toEqual(empty);
    } finally {
      writeFileSync(join(treeRoot, readdirSync(treeRoot)[0]!, session.sessionId, 'release'), '');
    }
    await vi.waitFor(() => expect(nextTurn.waiting).toBe(1), { timeout: 10000 });
    const journal = new DatabaseSync(join(workspace, '.corral', 'corral.db'), { readOnly: true });
    try {
      const ref =
        server.coordinator.getSnapshot(runId).projection.approvals[request.requestId]?.tool
          ?.toolCallId;
      const body = journal
        .prepare('SELECT text_body FROM artifact_texts WHERE run_id=? AND artifact_version_id=?')
        .get(runId, `result_${ref}`);
      expect(JSON.parse(String(body?.text_body))).toEqual({
        operationId: request.operationId,
        state: 'completed',
        exitCode: 0,
        cleanupConfirmed: true,
      });
      expect(
        journal.prepare("SELECT count(*) AS n FROM run_events WHERE type='secret.injected'").get()
          ?.n,
      ).toBe(1);
    } finally {
      journal.close();
      nextTurn.open();
    }
    const settledOrAsked = await vi.waitFor(
      () => {
        const projection = server.coordinator.getSnapshot(runId).projection;
        if (
          Object.keys(projection.approvals).length === 1 &&
          !['succeeded', 'failed', 'cancelled'].includes(projection.status)
        )
          throw new Error('the second command has not finished');
        return projection;
      },
      { timeout: 10000 },
    );
    expect(Object.keys(settledOrAsked.approvals)).toEqual([request.requestId]);
    const done = await waitForProjection(
      new HttpSseTransport({ baseUrl: server.url, fetch: call }),
      runId,
      (p) => ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(done.status).toBe('succeeded');
    await vi.waitFor(() =>
      expect(stream).toContainEqual(expect.objectContaining({ type: 'secret.injected' })),
    );
    const report = await json(operation);
    expect(report).toEqual({
      operationId: request.operationId,
      state: 'completed',
      exitCode: 0,
      cleanupConfirmed: true,
    });
    expect(await json(operation + '/output')).toEqual({
      text: '',
      nextOffset: 0,
      truncated: false,
    });
    const operations = (await json(`/sessions/${session.sessionId}/processes`)) as {
      id: string;
    }[];
    expect(operations).toHaveLength(2);
    for (const { id } of operations) {
      expect(await json(`/sessions/${session.sessionId}/processes/${id}`)).toEqual({
        operationId: id,
        state: 'completed',
        exitCode: 0,
        cleanupConfirmed: true,
      });
      expect(await json(`/sessions/${session.sessionId}/processes/${id}/output`)).toEqual({
        text: '',
        nextOffset: 0,
        truncated: false,
      });
    }
    expect(
      (await json('/sessions/search', { query: value, includeTranscript: true })).hits,
    ).toEqual([]);
    expect(savedCredentials()).toEqual(credentialsBefore);
    const db = new DatabaseSync(join(workspace, '.corral', 'corral.db'), { readOnly: true });
    try {
      const events = JSON.stringify(db.prepare('SELECT * FROM run_events').all());
      expect(
        db.prepare("SELECT count(*) AS n FROM run_events WHERE type='secret.injected'").get()?.n,
      ).toBe(2);
      expect(events).not.toContain('user_input.requested');
      expect(events).not.toContain('user_input.answered');
      for (const data of [
        events,
        JSON.stringify(db.prepare('SELECT * FROM artifact_texts').all()),
        JSON.stringify(db.prepare('SELECT * FROM commands').all()),
        JSON.stringify(await json(`/runs/${runId}/export`)),
        JSON.stringify(fake.seen),
        JSON.stringify(await transport.getSnapshot(runId)),
        JSON.stringify(stream),
        JSON.stringify(errors.mock.calls),
      ]) {
        expect(data).not.toContain(value);
        expect(data).not.toContain(
          createHash('sha256')
            .update(value + '\n')
            .digest('hex'),
        );
      }
    } finally {
      db.close();
    }
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && (entry.name.endsWith('.json') || entry.name.endsWith('.jsonl')))
        expect(readFileSync(join(entry.parentPath, entry.name), 'utf8')).not.toContain(value);
    }
  } finally {
    closeStream?.();
    errors.mockRestore();
    nextTurn.open();
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
}, 30000);
