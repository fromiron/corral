import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PreviewCandidates } from '../src/preview/candidates.ts';
import { attestTerminalConnection } from '../src/processes/connection-owner.ts';

const owner = {
  ownerKind: 'task',
  ownerId: 'task_1',
  ownerLabel: 'dev',
  copyGeneration: 1,
} as const;
function setup() {
  let generation = 1;
  const registry = new PreviewCandidates(
    () => generation,
    () => '2026-12-01T00:00:00.000Z',
  );
  const output = registry.observe('s1', owner);
  return {
    registry,
    output,
    replace: () => {
      generation++;
      registry.refresh('s1');
    },
  };
}

it('recognizes split ANSI-styled loopback HTTP authorities without recording the output', () => {
  const { registry, output } = setup();
  const changed = vi.fn();
  registry.onChange('s1', changed);
  for (const char of '\x1b]0;http://localhost:9000/\x1b\\Local: \x1b[36mhttp://localhost:5173/private?q=secret\x1b[0m\n')
    output.write('stdout', char);
  output.write('stderr', 'http://0.0.0.0:1024/ http://127.0.0.1:65535\nhttp://localhost:5173/\n');
  expect(registry.list('s1').map((candidate) => candidate.port)).toEqual([5173, 1024, 65535]);
  expect(changed).toHaveBeenCalled();
  expect(registry.list('s1')[0]).toEqual({
    ...owner,
    port: 5173,
    id: expect.any(String),
    observedAt: '2026-12-01T00:00:00.000Z',
  });
  expect(registry.list('s2')).toEqual([]);
});

it('completes a bare port at stream EOF and strips OSC split between UTF-8 bytes', () => {
  const { registry, output } = setup();
  for (const byte of Buffer.from(
    '\u009dtitle http://localhost:3000/\u009c http://localhost:65535',
  )) {
    output.write('stderr', Buffer.of(byte));
  }
  expect(registry.list('s1')).toEqual([]);
  output.end('stderr');
  expect(registry.list('s1').map((candidate) => candidate.port)).toEqual([65535]);
});

it('rejects ambiguous authorities, unsupported transports and mixed output streams', () => {
  const { registry, output } = setup();
  for (const word of [
    'http://192.168.1.10:3000',
    'https://localhost:5173',
    'http://127.0.0.1:80',
    'javascript:http://localhost:5173',
    'http://[::1]:5173',
    'http://localhost:5173@remote',
    'http://localhost:99111',
    'http://localhost:3000.evil',
    'http://localhost:12345:6',
    'http://evil/path/http://localhost:5000/',
    'x'.repeat(100_000) + 'http://localhost:3456',
  ])
    output.write('stdout', word + '\n');
  output.write('stdout', 'http://local');
  output.write('stderr', 'host:3030/\n');
  expect(registry.list('s1')).toEqual([]);
});

it('bounds a session and rejects stale or foreign candidate requests and late output', () => {
  const { registry, output, replace } = setup();
  for (let port = 2000; port < 2012; port++)
    output.write('stdout', 'http://localhost:' + port + '\n');
  expect(registry.list('s1')).toHaveLength(8);
  const [candidate] = registry.list('s1');
  if (!candidate) throw new Error('Missing candidate');
  const open = { candidateId: candidate.id, ownerKind: owner.ownerKind, copyGeneration: 1 };
  expect(registry.require('s1', open)).toEqual(candidate);
  expect(() => registry.require('s2', open)).toThrow();
  expect(() => registry.require('s1', { ...open, ownerKind: 'terminal' })).toThrow();
  replace();
  expect(registry.list('s1')).toEqual([]);
  expect(() => registry.require('s1', open)).toThrow();
  output.write('stdout', 'http://localhost:5173/\n');
  expect(registry.list('s1')).toEqual([]);
  const replacement = registry.observe('s1', { ...owner, copyGeneration: 2 });
  replacement.write('stdout', 'http://localhost:2000/\n');
  const [next] = registry.list('s1');
  if (!next) throw new Error('Missing replacement candidate');
  replacement.close();
  replacement.write('stdout', 'http://localhost:2001/\n');
  expect(registry.list('s1')).toEqual([]);
  expect(() =>
    registry.require('s1', { ...open, copyGeneration: 2, candidateId: next.id }),
  ).toThrow();
});

it.skipIf(process.platform !== 'linux').each([
  ['tcp', '0100007F'],
  ['tcp6', '0000000000000000FFFF00000100007F'],
])(
  'attests an established %s pair only while peer port, births and SID match',
  async (table, address) => {
    const procRoot = await mkdtemp(join(tmpdir(), 'corral-proc-'));
    const shell = { bootId: 'boot', pid: 40, startTicks: '123', sessionId: 40, owner: 'term' };
    const leader = { startTicks: '123', session: 40, group: 40, state: 'S', terminalGroup: 42 };
    let job = { ...leader, startTicks: '222', group: 42 };
    let boot = 'boot';
    let leaderReads = 0;
    let replaceLeader = false;
    const hooks = {
      procRoot,
      bootId: () => boot,
      identity: (pid: number) =>
        pid === 40
          ? { ...leader, startTicks: replaceLeader && ++leaderReads > 1 ? '999' : '123' }
          : job,
    };
    try {
      await mkdir(join(procRoot, 'net'));
      await writeFile(
        join(procRoot, 'net', table),
        `header\n0: ${address}:1435 ${address}:9C40 01 0 0 0 0 0 555\n`,
      );
      await mkdir(join(procRoot, '42/fd'), { recursive: true });
      await symlink('socket:[555]', join(procRoot, '42/fd/3'));
      const check = () => attestTerminalConnection(shell, 5173, 40000, hooks);
      expect(await check()).toBe(true);
      expect(await attestTerminalConnection(shell, 5173, 40001, hooks)).toBe(false);
      job = { ...job, session: 41 };
      expect(await check()).toBe(false);
      job = { ...job, session: 40 };
      boot = 'other';
      expect(await check()).toBe(false);
      boot = 'boot';
      replaceLeader = true;
      expect(await check()).toBe(false);
    } finally {
      await rm(procRoot, { recursive: true, force: true });
    }
  },
);
