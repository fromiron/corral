import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { opendir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentStartInput, ModelAttempt } from '@corral/contracts';
import { openDatabase, SqliteModelAttemptStore } from '@corral/storage-sqlite';
import { FakeClock, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { CliSessionImport } from '../src/cli-session-import.ts';
import { type ServerOptions, startCorralServer } from '../src/index.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const at = '2026-12-07T00:00:00.000Z';
const scanner = '/projects/default/cli-sessions/scan';
const importer = '/projects/default/cli-sessions/import';
const quota = '/models/providers';

const codexRecord = (type: string, payload: unknown) =>
  JSON.stringify({ type, payload, timestamp: at });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'corral-portable-provider-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const claude = join(root, 'claude');
  const codex = join(root, 'codex');
  const project = join(root, 'project');
  for (const path of [claude, codex, project]) mkdirSync(path);
  const workspace = join(root, 'workspace');
  const starts: AgentStartInput[] = [];
  const list = vi.fn(opendir);
  const boot = async (patch: Partial<ServerOptions> = {}) => {
    const server = await startCorralServer({
      workspace,
      worktreeRoot: join(root, 'copies'),
      port: 0,
      bootstrapToken: 'test-portable-provider-0123456789ab',
      clock: new FakeClock(at),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        beforeReply: async (_turn, input) => void starts.push(input),
      }),
      cliSessionImport: {
        roots: { claude_code: [claude], codex: [codex] },
        fs: { opendir: list },
        ...patch.cliSessionImport,
      },
      ...(patch.providerQuotaReader ? { providerQuotaReader: patch.providerQuotaReader } : {}),
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await server.close();
    };
    cleanup.push(close);
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token: 'test-portable-provider-0123456789ab' }),
    });
    const send = async (path: string, method = 'GET', body?: unknown) => {
      const response = await fetch(`${server.url}/api/v1${path}`, {
        method,
        headers: {
          cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '',
          'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
          origin: server.url,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    return { close, send };
  };
  const claudeRecord = (sessionId: string, type: 'user' | 'assistant', text: unknown) =>
    JSON.stringify({
      type,
      sessionId,
      cwd: project,
      timestamp: at,
      message: { role: type, content: text },
    });
  return { boot, workspace, root, claude, codex, project, starts, list, claudeRecord };
}

it('scans and imports only on request, keeps 200 visible messages, and carries a private handoff', async () => {
  const f = fixture();
  const transcript = join(f.claude, 'good.jsonl');
  const lines = [
    f.claudeRecord('native-one', 'user', `First request in ${f.project}`),
    'broken JSON',
    f.claudeRecord('native-one', 'user', [{ type: 'tool_result', content: 'RAW_TOOL' }]),
    ...Array.from({ length: 200 }, (_, i) =>
      f.claudeRecord('native-one', 'assistant', `Reply ${i}`),
    ),
  ].join('\n');
  writeFileSync(transcript, lines);
  const { send } = await f.boot();
  expect(f.list).not.toHaveBeenCalled();
  expect((await send('/projects/default/workspace', 'PUT', { path: f.project })).status).toBe(201);
  const scan = await send(scanner, 'POST');
  expect(scan).toMatchObject({
    status: 200,
    body: {
      limited: false,
      candidates: [{ source: 'claude_code', messageCount: 200, omittedMessageCount: 1 }],
    },
  });
  expect(JSON.stringify(scan.body)).not.toContain(f.root);
  const candidateId = scan.body.candidates[0].candidateId;
  const [a, b] = await Promise.all([
    send(importer, 'POST', { candidateId }),
    send(importer, 'POST', { candidateId }),
  ]);
  expect(a.status).toBe(200);
  expect(b.body).toEqual(a.body);
  const id = a.body.sessionId as string;
  expect(a.body.imported).toMatchObject({
    source: 'claude_code',
    omittedMessageCount: 1,
    importedAt: at,
  });
  const historyPath = `/sessions/${id}/imported-history`;
  const history = await send(historyPath);
  expect(history.body.messages).toHaveLength(200);
  expect(history.body.messages[0]).toMatchObject({ role: 'user', text: 'First request in [path]' });
  expect(history.body.messages[1]?.text).toBe('Reply 1');
  expect(JSON.stringify(history.body)).not.toMatch(/RAW_TOOL|Reply 0|private/);
  expect(await send('/sessions?projectId=default')).toMatchObject({ body: [{ sessionId: id }] });
  const run = await send('/runs', 'POST', {
    schemaVersion: '0.1',
    commandId: 'continue_import',
    sessionId: id,
    brief: 'Continue the work',
    mode: 'mock',
    choice: { modelProfile: 'model-a' },
  });
  expect(run).toMatchObject({ status: 201 });
  expect(run.body.runId).toBeTruthy();
  const inputText = () =>
    f.starts
      .find(
        (input) =>
          input.runId === run.body.runId &&
          input.inputs.some((item) => item.name === 'Provider handoff'),
      )
      ?.inputs.find((item) => item.name === 'Provider handoff')?.text;
  await vi.waitFor(() => expect(inputText()).toContain('Reply 199'));
  const packet = await send(`/runs/${run.body.runId}/provider-handoff`);
  expect(packet.body.metadata).toMatchObject({
    sourceKind: 'imported',
    unobservedSource: true,
    sourceSessionId: id,
  });
  expect(packet.body.text).toBe(inputText());
  expect(packet.body.text).toContain('Reply 199');
  expect((await send(historyPath)).body).toEqual(history.body);
  expect(readFileSync(transcript, 'utf8')).toBe(lines);
});

it('rejects symlinks, path input, and another project’s candidate and skips file caps', async () => {
  const f = fixture();
  const valid = f.claudeRecord('native-one', 'user', 'Visible question');
  writeFileSync(join(f.claude, 'good.jsonl'), valid);
  writeFileSync(join(f.root, 'outside.jsonl'), f.claudeRecord('outside', 'user', 'Outside text'));
  symlinkSync(join(f.root, 'outside.jsonl'), join(f.claude, 'outside.jsonl'));
  writeFileSync(
    join(f.claude, 'oversize.jsonl'),
    f.claudeRecord('oversize', 'user', 'Oversize text'),
  );
  truncateSync(join(f.claude, 'oversize.jsonl'), 32 * 1024 * 1024 + 1);
  writeFileSync(
    join(f.claude, 'records.jsonl'),
    `${f.claudeRecord('too-many', 'user', 'Too many lines')}\n${'{}\n'.repeat(100_000)}`,
  );
  const { send } = await f.boot();
  await send('/projects/default/workspace', 'PUT', { path: f.project });
  const scan = await send(scanner, 'POST');
  expect(scan.body.candidates).toHaveLength(1);
  expect(scan.body.limited).toBe(true);
  expect(scan.body.candidates[0].title).toBe('Visible question');
  const candidateId = scan.body.candidates[0].candidateId;
  expect((await send(importer, 'POST', { candidateId: '../outside.jsonl' })).status).toBe(400);
  const other = await send('/projects', 'POST', { name: 'Other' });
  expect(
    (
      await send(`/projects/${other.body.project.projectId}/cli-sessions/import`, 'POST', {
        candidateId,
      })
    ).status,
  ).toBe(404);
  const original = await send(importer, 'POST', { candidateId });
  expect(original.status).toBe(200);
  const projectId = other.body.project.projectId as string;
  expect((await send(`/projects/${projectId}/workspace`, 'PUT', { path: f.project })).status).toBe(
    201,
  );
  const otherScan = await send(`/projects/${projectId}/cli-sessions/scan`, 'POST');
  expect(
    (
      await send(`/projects/${projectId}/cli-sessions/import`, 'POST', {
        candidateId: otherScan.body.candidates[0].candidateId,
      })
    ).status,
  ).toBe(404);
  writeFileSync(
    join(f.claude, 'to-be-replaced.jsonl'),
    f.claudeRecord('replaced', 'user', 'File to replace'),
  );
  const beforeReplacement = await send(scanner, 'POST');
  const replaced = beforeReplacement.body.candidates.find(
    ({ title }: { title: string }) => title === 'File to replace',
  );
  expect(replaced).toBeDefined();
  rmSync(join(f.claude, 'to-be-replaced.jsonl'));
  symlinkSync(join(f.root, 'outside.jsonl'), join(f.claude, 'to-be-replaced.jsonl'));
  expect((await send(importer, 'POST', { candidateId: replaced.candidateId })).status).toBe(404);
  rmSync(join(f.claude, 'good.jsonl'));
  symlinkSync(join(f.root, 'outside.jsonl'), join(f.claude, 'good.jsonl'));
  expect((await send(importer, 'POST', { candidateId })).body.sessionId).toBe(
    original.body.sessionId,
  );
});

it('enforces the injected total byte ceiling and imports a Codex transcript after a server restart', async () => {
  const f = fixture();
  const record = (type: string, payload: unknown) =>
    JSON.stringify({ type, payload, timestamp: at });
  const lines = [
    record('session_meta', { id: 'codex-one', cwd: f.project }),
    record('event_msg', { type: 'user_message', message: 'Codex question' }),
    record('response_item', {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Codex question' }],
    }),
    record('response_item', { type: 'function_call_output', output: 'RAW_TOOL' }),
    record('response_item', {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Codex answer' }],
    }),
  ].join('\n');
  writeFileSync(join(f.codex, 'a.jsonl'), lines);
  writeFileSync(join(f.codex, 'b.jsonl'), lines.replace('codex-one', 'codex-two'));
  const app = await f.boot({ cliSessionImport: { totalScanBytes: Buffer.byteLength(lines) + 1 } });
  await app.send('/projects/default/workspace', 'PUT', { path: f.project });
  const scan = await app.send(scanner, 'POST');
  expect(scan.body).toMatchObject({
    limited: true,
    candidates: [{ source: 'codex', messageCount: 2 }],
  });
  const candidateId = scan.body.candidates[0].candidateId;
  const imported = await app.send(importer, 'POST', { candidateId });
  expect(imported.status).toBe(200);
  const history = await app.send(`/sessions/${imported.body.sessionId}/imported-history`);
  expect(history.body.messages.map(({ text }: { text: string }) => text)).toEqual([
    'Codex question',
    'Codex answer',
  ]);
  await app.close();
  const reopened = await f.boot();
  await reopened.send(scanner, 'POST');
  const again = await reopened.send(importer, 'POST', { candidateId });
  expect(again.body.sessionId).toBe(imported.body.sessionId);
  expect((await reopened.send(`/sessions/${again.body.sessionId}/imported-history`)).body).toEqual(
    history.body,
  );
});

it('aggregates the whole usage window once per physical attempt, preserving price sources, session and project scope', async () => {
  const f = fixture();
  const { send } = await f.boot();
  const path = '/usage-summary?period=7d&offset=540';
  const empty = await send(path);
  expect(empty.body).toMatchObject({
    from: '2026-11-30T15:00:00.000Z',
    total: { requests: 0, tokens: null, costUsd: null },
    availableProviders: [],
    providers: [],
    models: [],
    conversations: [],
  });
  expect(empty.body.buckets).toHaveLength(7);
  const session = await send('/sessions', 'POST', { projectId: 'default', title: 'Private title' });
  const sessionId = session.body.session.sessionId;
  const db = openDatabase(join(f.workspace, '.corral-state', 'corral.db'));
  const base: ModelAttempt = {
    version: 2,
    attemptId: 'a',
    intent: {
      requestId: 'a',
      purpose: 'turn',
      owner: { id: 'private-owner', kind: 'execution', sessionId },
      revision: 0,
    },
    provider: 'service-a',
    modelId: 'a',
    status: 'completed',
    startedAt: at,
    endedAt: at,
    firstEventAt: null,
    payloadHash: 'private-hash',
    payloadBytes: 123,
    failure: null,
    usage: {
      version: 2,
      inputTokens: 100,
      cacheReadTokens: 70,
      cacheWriteTokens: 10,
      outputTokens: 10,
      reasoningTokens: 7,
      source: 'reported',
      costStatus: 'estimated',
      costUsd: 0.00007,
      pricing: {
        source: 'pi-ai-1.3.0-catalog',
        usdPerMillion: { input: 1, output: 2, cacheRead: 0.2, cacheWrite: 1.6 },
      },
    },
  };
  try {
    const attempts = new SqliteModelAttemptStore(db);
    attempts.put({
      ...base,
      usage: { ...base.usage, source: 'unknown', inputTokens: null, outputTokens: null },
    });
    attempts.put(base);
    for (let i = 0; i < 525; i++)
      attempts.put({
        ...base,
        attemptId: 'retry-' + i,
        status: 'failed',
        usage: { ...base.usage, costStatus: 'subscription', costUsd: null },
      });
    attempts.put({ ...base, attemptId: 'bound', startedAt: '2026-11-30T15:00:00.000Z' });
    attempts.put({ ...base, attemptId: 'old', startedAt: '2026-11-30T14:59:59.999Z' });
    attempts.put({ ...base, attemptId: 'future', startedAt: '2026-12-07T00:00:01.000Z' });
    attempts.put({
      ...base,
      attemptId: 'no-price',
      provider: 'service-b',
      intent: { ...base.intent, owner: { kind: 'evaluation', id: 'outside' } },
      usage: {
        version: 2,
        source: 'unknown',
        costStatus: 'unknown',
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
        costUsd: null,
      },
    });
    attempts.put({
      ...base,
      attemptId: 'zero',
      provider: 'free',
      usage: {
        ...base.usage,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costStatus: 'reported',
        costUsd: 0,
      },
    });
  } finally {
    db.close();
  }
  const summary = await send(path);
  expect(summary.status).toBe(200);
  expect(summary.body.buckets).toHaveLength(7);
  expect(summary.body.from).toBe('2026-11-30T15:00:00.000Z');
  expect(summary.body.total).toMatchObject({
    requests: 529,
    sessions: 1,
    tokens: 527 * 110,
    input: 527 * 100,
    otherUsd: null,
    uncached: 527 * 20,
    read: 527 * 70,
    write: 527 * 10,
    output: 527 * 10,
    unpriced: 1,
    missing: 1,
    subscriptions: 525,
    reportedUsd: 0,
  });
  expect(summary.body.total.costUsd).toBeCloseTo(527 * 0.00007, 8);
  expect(summary.body.total.uncachedUsd).toBeCloseTo(527 * 0.00002, 8);
  expect(summary.body.total.readUsd).toBeCloseTo(527 * 0.000014, 8);
  expect(summary.body.total.writeUsd).toBeCloseTo(527 * 0.000016, 8);
  expect(summary.body.total.outputUsd).toBeCloseTo(527 * 0.00002, 8);
  expect(summary.body.total.estimatedUsd).toBeCloseTo(0.00014, 8);
  expect(summary.body.total.subscriptionUsd).toBeCloseTo(525 * 0.00007, 8);
  expect(summary.body.total.savingsUsd).toBeCloseTo(527 * 0.00005, 8);
  expect(summary.body.conversations[0].sessionId).toBe(sessionId);
  expect(JSON.stringify(summary.body)).not.toMatch(/private-hash|private-owner|Private title/);
  const selected = await send(path + '&provider=service-b');
  expect(selected.body.total).toMatchObject({ tokens: null, costUsd: null, requests: 1 });
  expect((await send(path + '&provider=free')).body.total).toMatchObject({
    costUsd: 0,
    tokens: 0,
    unpriced: 0,
  });
  expect((await send(path + '&projectId=default')).body.total.requests).toBe(528);
  expect((await send(path + '&projectId=none')).body.total.requests).toBe(0);
  expect((await send('/usage-summary?period=24h')).body.buckets).toHaveLength(24);
  expect((await send('/usage-summary?period=forever')).status).toBe(400);
  expect((await send('/usage-summary?offset=-1350')).status).toBe(400);
});

it('only calls an explicitly configured quota reader and returns bounded, sourced observations', async () => {
  const f = fixture();
  const read = vi.fn(async () => [
    { label: 'Requests', remaining: 17, limit: null, unit: 'requests', resetAt: null },
  ]);
  const failed = vi.fn(async () => {
    throw new Error('/home/person/key api_key=secret');
  });
  const { send } = await f.boot({ providerQuotaReader: { openai: read, anthropic: failed } });
  expect(read).not.toHaveBeenCalled();
  expect((await send(`${quota}/openai/quota`, 'POST')).body).toEqual({
    providerId: 'openai',
    source: 'provider_endpoint',
    observedAt: at,
    status: 'reported',
    windows: [{ label: 'Requests', remaining: 17, limit: null, unit: 'requests', resetAt: null }],
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect((await send(`${quota}/no-reader/quota`, 'POST')).body).toMatchObject({
    status: 'unsupported',
    windows: [],
  });
  const error = await send(`${quota}/anthropic/quota`, 'POST');
  expect(error.body).toMatchObject({ status: 'failed', windows: [] });
  expect(JSON.stringify(error.body)).not.toMatch(/secret|\/home\//);
});

it('rejects a Codex transcript whose later turn uses a different project directory', async () => {
  const f = fixture();
  const meta = (id: string) => codexRecord('session_meta', { id, cwd: f.project });
  const question = (message: string) => codexRecord('event_msg', { type: 'user_message', message });
  writeFileSync(
    join(f.codex, 'mixed.jsonl'),
    [
      meta('mixed'),
      question('Selected project question'),
      codexRecord('turn_context', { cwd: join(f.root, 'foreign-project') }),
      question('Foreign project question'),
      codexRecord('turn_context', { cwd: f.project }),
      question('Selected project resumed'),
    ].join('\n'),
  );
  writeFileSync(
    join(f.codex, 'same.jsonl'),
    [
      meta('same'),
      question('Eligible control'),
      codexRecord('turn_context', { cwd: f.project }),
    ].join('\n'),
  );
  const { send } = await f.boot();
  await send('/projects/default/workspace', 'PUT', { path: f.project });
  const scan = await send(scanner, 'POST');
  expect(scan.body.candidates.map(({ title }: { title: string }) => title)).toEqual([
    'Eligible control',
  ]);
});

it('redacts standalone PATs and UNC paths from imported titles and messages', async () => {
  const f = fixture();
  const pat = `ghu_${'p'.repeat(30)}`;
  const fineGrained = `github_pat_${'z'.repeat(30)}`;
  const unc = String.raw`\\fixture-host\private-share\secrets`;
  writeFileSync(
    join(f.claude, 'redaction.jsonl'),
    [
      f.claudeRecord('mask', 'user', `Check ${pat} ${unc}`),
      f.claudeRecord('mask', 'assistant', `Found ${fineGrained} at ${unc}`),
    ].join('\n'),
  );
  const { send } = await f.boot();
  await send('/projects/default/workspace', 'PUT', { path: f.project });
  const scan = await send(scanner, 'POST');
  expect(scan.body.candidates[0].title).toContain('Check');
  expect(JSON.stringify(scan.body)).not.toMatch(/ghu_|fixture-host|private-share/);
  const imported = await send(importer, 'POST', {
    candidateId: scan.body.candidates[0].candidateId,
  });
  const history = await send(`/sessions/${imported.body.sessionId}/imported-history`);
  expect(history.body.messages[1].text).toContain('Found');
  expect(JSON.stringify(history.body)).not.toMatch(/ghu_|github_pat_|fixture-host|private-share/);
});

it('preserves a JSONL record with a UTF-8 character split across file reads', async () => {
  const f = fixture();
  const line = f.claudeRecord('chunked', 'user', 'Split 표 across reads');
  const prefix = Buffer.byteLength(line.slice(0, line.indexOf('표')));
  const malformed = 'x'.repeat(64 * 1024 - prefix - 2);
  writeFileSync(join(f.claude, 'chunked.jsonl'), `${malformed}\n${line}`);
  const service = new CliSessionImport({ roots: { claude_code: [f.claude] } });
  const scan = await service.scan('default', f.project);
  expect(scan.limited).toBe(false);
  expect(scan.candidates.map(({ title }) => title)).toEqual(['Split 표 across reads']);
});

it.each([
  ['directory entries', { directoryEntries: 1 }],
  ['files', { files: 1 }],
  ['JSONL lines', { lineBytes: 320 }],
  ['extracted message text', { messageCharacters: 16 }],
] as const)('stops CLI scans at the configured cap for %s', async (_label, scanLimits) => {
  const f = fixture();
  writeFileSync(join(f.claude, 'a.jsonl'), f.claudeRecord('small', 'user', 'Small control'));
  writeFileSync(
    join(f.claude, 'b.jsonl'),
    f.claudeRecord(
      'big',
      'user',
      Array.from({ length: 12 }, () => ({ type: 'text', text: 'long block' })),
    ),
  );
  const service = new CliSessionImport({ roots: { claude_code: [f.claude] }, scanLimits });
  const scan = await service.scan('default', f.project);
  expect(scan.limited).toBe(true);
  expect(scan.candidates.map(({ title }) => title)).toEqual(
    'directoryEntries' in scanLimits ? [] : ['Small control'],
  );
});

it.each(['assistant', 'system'])(
  'excludes a mixed-project Claude Code transcript after a foreign %s record even when later messages omit cwd',
  async (type) => {
    const f = fixture();
    const record = (cwd?: string, kind = 'assistant') =>
      JSON.stringify({
        ...JSON.parse(f.claudeRecord('mixed', 'assistant', 'Unscoped answer')),
        type: kind,
        cwd,
      });
    writeFileSync(
      join(f.claude, 'mixed.jsonl'),
      [
        f.claudeRecord('mixed', 'user', 'First request'),
        record(join(f.root, 'elsewhere'), type),
        record(),
        record(f.project),
      ].join('\n'),
    );
    const { send } = await f.boot();
    await send('/projects/default/workspace', 'PUT', { path: f.project });
    expect((await send(scanner, 'POST')).body.candidates).toEqual([]);
  },
);

it('keeps the CLI title within the UTF-16 limit without splitting a supplementary character', async () => {
  const f = fixture();
  const title = 'x'.repeat(119);
  writeFileSync(join(f.claude, 'emoji.jsonl'), f.claudeRecord('emoji', 'user', title + '🐾'));
  const { send } = await f.boot();
  await send('/projects/default/workspace', 'PUT', { path: f.project });
  const [candidate] = (await send(scanner, 'POST')).body.candidates;
  expect(candidate.title).toBe(title);
  const imported = await send(importer, 'POST', { candidateId: candidate.candidateId });
  expect(imported.body.title).toBe(candidate.title);
});
