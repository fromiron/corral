import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolOutcome, ToolProposal } from '@corral/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ACP_PRESETS,
  acpWriter,
  probeAcpAgent,
  registerAcpAgent,
  type WriterBinding,
} from '../src/index.ts';
import * as transport from '../src/transport.ts';

const script = readFileSync(new URL('./broker-worker.mjs', import.meta.url), 'utf8');
const checked = { version: '1.0', checkedAt: '2026-01-05T01:00:00Z' };
const agent = (behavior: string) => ({
  id: 'mock',
  command: process.execPath,
  args: ['--input-type=module', '-e', script, behavior],
  writeCheckPassed: checked,
});
let dir: string, root: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'acp-broker-'));
  root = join(dir, 'worktree');
  await mkdir(root);
  await writeFile(join(root, 'private-marker'), 'private');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});
function binding(behavior: string) {
  let held = false;
  const lease = {
    release: vi.fn(() => {
      held = false;
    }),
    retainUncertain: vi.fn(),
  };
  const config = {
    mode: 'brokered-write',
    worktreeRoot: root,
    agent: agent(behavior),
    acquireWriter: vi.fn(async (path: string) => {
      expect(path).toBe(root);
      if (held) return null;
      held = true;
      return lease;
    }),
    invokeTool: vi.fn(async (proposal: ToolProposal): Promise<ToolOutcome> => {
      expect(proposal.name).toBe('write_file');
      await writeFile(join(root, String(proposal.args.path)), String(proposal.args.text));
      return { ok: true, toolCallId: 'test-write', result: {} };
    }),
    audit: vi.fn(),
    reportExternalTurn: vi.fn(),
  } satisfies WriterBinding;
  return { config, lease };
}

it('registers the three presets without granting write and rejects malformed command vectors', () => {
  expect(Object.keys(ACP_PRESETS).sort()).toEqual(['agy-acp', 'claude-code-acp', 'codex-acp']);
  expect(() => registerAcpAgent({ ...agent('ok'), command: 'relative/bin' })).toThrow();
  expect(() => registerAcpAgent({ ...agent('ok'), args: ['bad\0arg'] })).toThrow();
});

it('requires an explicit write binding and a recorded check before obtaining a lease or launching', async () => {
  const { config } = binding('ok');
  await expect(
    acpWriter({ ...config, agent: ACP_PRESETS['codex-acp'] }, '[]'),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  await expect(acpWriter({ ...config, mode: 'read-only' }, '[]')).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  expect(config.acquireWriter).not.toHaveBeenCalled();
});
it.each(['readonly', 'direct'])('rechecks %s before allowing a prompt', async (behavior) => {
  const { config, lease } = binding(behavior);
  await expect(acpWriter(config, '[]')).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect(lease.release).toHaveBeenCalledOnce();
});
it('confines writes and audits each wire request before acknowledging it', async () => {
  const outside = join(dir, 'outside.txt');
  await writeFile(outside, 'original');
  await symlink(outside, join(root, 'link'));
  await symlink(dir, join(root, 'dirlink'));
  const paths = [
    '../escape.txt',
    outside,
    'dirlink/outside.txt',
    'link',
    'bad\0name',
    '.git/config',
  ];
  const { config, lease } = binding('ok');
  const session = await acpWriter(
    config,
    JSON.stringify([
      ...paths.map((path) => ({ path, allow: false })),
      { path: 'result.txt', allow: true },
      { path: 'repeat.txt', repeat: true, allow: false },
      { path: 'stale.txt', sessionId: 'previous', allow: false },
    ]),
  );
  expect(await session.waitForSettlement()).toMatchObject({
    outcome: 'succeeded',
    writeState: 'clean',
    terminationMode: 'normal',
  });
  expect(await readFile(outside, 'utf8')).toBe('original');
  await expect(readFile(join(dir, 'escape.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(root, 'result.txt'), 'utf8')).toBe('new text');
  expect(config.audit.mock.calls.map(([event]) => event.outcome)).toEqual([
    ...paths.map(() => 'refused'),
    'allowed',
    'refused',
    'refused',
  ]);
  expect(config.invokeTool).toHaveBeenCalledTimes(1);
  expect(config.reportExternalTurn).toHaveBeenLastCalledWith({
    inputTokens: 3,
    outputTokens: null,
    totalTokens: null,
  });
  expect(lease.release).toHaveBeenCalledOnce();
});
it('refuses the second writer before checking or launching its command', async () => {
  const { config, lease } = binding('wait');
  const first = await acpWriter(config, '[]');
  await expect(
    acpWriter({ ...config, agent: { ...config.agent, command: '/missing-agent' } }, '[]'),
  ).rejects.toMatchObject({ code: 'WRITER_CONFLICT' });
  expect(lease.release).not.toHaveBeenCalled();
  await first.cancel();
  expect(await first.waitForSettlement()).toMatchObject({
    outcome: 'cancelled',
    terminationMode: 'forced',
    writeState: 'clean',
  });
  expect(config.reportExternalTurn).toHaveBeenLastCalledWith({
    inputTokens: null,
    outputTokens: 2,
    totalTokens: null,
  });
  expect(lease.release).toHaveBeenCalledOnce();
});
it('releases the lease after an agent exits with a confirmed host write', async () => {
  const { config, lease } = binding('exit-after-write');
  const session = await acpWriter(config, JSON.stringify([{ path: 'result.txt', allow: true }]));
  expect(await session.waitForSettlement()).toMatchObject({
    outcome: 'failed',
    writeState: 'clean',
    interruption: { kind: 'adapter_worker_lost' },
  });
  expect(await readFile(join(root, 'result.txt'), 'utf8')).toBe('new text');
  expect(lease.release).toHaveBeenCalledOnce();
  const next = await acpWriter({ ...config, agent: agent('ok') }, '[]');
  expect(await next.waitForSettlement()).toMatchObject({ outcome: 'succeeded' });
});
it('retains the lease when cancellation cannot confirm group termination', async () => {
  const { config, lease } = binding('wait');
  const session = await acpWriter(config, '[]');
  const kill = process.kill.bind(process);
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid < 0 && signal === 0) throw Object.assign(new Error('unconfirmed'), { code: 'EPERM' });
    return kill(pid, signal);
  });
  await session.cancel();
  expect(await session.waitForSettlement()).toMatchObject({
    terminationMode: 'unconfirmed',
    writeState: 'uncertain',
  });
  expect(lease.release).not.toHaveBeenCalled();
  expect(lease.retainUncertain).toHaveBeenCalledOnce();
});
it.each([
  ['garbage', 'handshake_failed', 'write_denied'],
  ['invalid-tail', 'handshake_failed', 'write_denied'],
  ['v2', 'unsupported_version', 'write_denied'],
  ['readonly', 'ready', 'read_only'],
  ['probe-verified', 'ready', 'brokered_write'],
  ['direct', 'ready', 'write_denied'],
])('probes %s over stdio', async (behavior, status, access) => {
  expect(await probeAcpAgent(agent(behavior))).toMatchObject({ status, access });
});
it('checks executable availability and binds a write check to the running version', async () => {
  expect(await probeAcpAgent({ ...agent('ok'), command: '/missing-agent' })).toMatchObject({
    status: 'not_found',
  });
  expect(
    await probeAcpAgent({ ...agent('probe'), writeCheckPassed: { ...checked, version: 'old' } }),
  ).toMatchObject({ status: 'ready', access: 'write_denied' });
});

it('honors the host file broker refusal and leaves the target untouched', async () => {
  const { config } = binding('ok');
  config.invokeTool.mockResolvedValue({
    ok: false,
    toolCallId: 'denied',
    error: { code: 'CAPABILITY_DENIED', message: 'Refused' },
  });
  const session = await acpWriter(config, JSON.stringify([{ path: 'result.txt', allow: false }]));
  expect(await session.waitForSettlement()).toMatchObject({ outcome: 'succeeded' });
  expect(config.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'refused' }));
  await expect(readFile(join(root, 'result.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('reports unavailable isolation without attempting an unconfined handshake', async () => {
  vi.spyOn(transport, 'isolationAvailable').mockReturnValue(false);
  expect(await probeAcpAgent(agent('probe'))).toEqual({
    status: 'isolation_unavailable',
    access: 'write_denied',
  });
});

it('keeps a lost broker response uncertain even if the agent ends its turn normally', async () => {
  const { config, lease } = binding('ok');
  config.invokeTool.mockRejectedValue(new Error('lost broker response'));
  const session = await acpWriter(config, JSON.stringify([{ path: 'result.txt', allow: false }]));
  expect(await session.waitForSettlement()).toMatchObject({
    outcome: 'failed',
    writeState: 'uncertain',
  });
  expect(config.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'uncertain' }));
  expect(lease.retainUncertain).toHaveBeenCalledOnce();
  expect(lease.release).not.toHaveBeenCalled();
});

it('releases a timed-out writer after confirming termination', async () => {
  const { config, lease } = binding('wait');
  const session = await acpWriter({ ...config, turnTimeoutMs: 50 }, '[]');
  try {
    expect(await session.waitForSettlement()).toMatchObject({
      outcome: 'failed',
      writeState: 'clean',
    });
    expect(lease.release).toHaveBeenCalledOnce();
  } finally {
    await session.cancel();
  }
});

it('retains the lease when a disconnected turn still has an unconfirmed host write', async () => {
  const { config, lease } = binding('wait');
  let acknowledge!: (reply: ToolOutcome) => void;
  const reply = new Promise<ToolOutcome>((resolve) => {
    acknowledge = resolve;
  });
  config.invokeTool.mockImplementation(() => reply);
  const session = await acpWriter(
    { ...config, turnTimeoutMs: 500 },
    JSON.stringify([{ path: 'result.txt', allow: true }]),
  );
  try {
    await vi.waitFor(() => expect(config.invokeTool).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(lease.retainUncertain).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(await session.waitForSettlement()).toMatchObject({
      outcome: 'failed',
      writeState: 'uncertain',
    });
  } finally {
    acknowledge({ ok: true, toolCallId: 'late', result: {} });
    await session.waitForSettlement();
  }
  expect(lease.release).not.toHaveBeenCalled();
});
