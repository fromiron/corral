import { type ChildProcess, execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  type LinuxProcessIdentity,
  type linuxBootId,
  linuxProcessIdentity,
} from '@corral/adapter-pi/processes';
import { attestOwnedWindowsConnection } from './owned-process.ts';
import { livePtyLeader, type PtySessionIdentity } from './pty-session.ts';

const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;

export async function attestProcessConnection(child: ChildProcess, port: number, peerPort: number) {
  const leader = child.pid;
  const live = () => child.exitCode === null && child.signalCode === null;
  if (!leader || !live() || !validPort(port) || !validPort(peerPort)) return false;
  if (process.platform === 'win32') return attestOwnedWindowsConnection(leader, port, peerPort);
  if (process.platform === 'darwin') return attestDarwinSocket(leader, port, peerPort, live);
  return attestLinuxSocket(port, peerPort, live, (p) => p.session === leader);
}

async function darwinConnections(group: number, port: number) {
  const { stdout } = await promisify(execFile)(
    '/usr/sbin/lsof',
    ['-nP', '-a', `-g${group}`, `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fpgfn'],
    {
      timeout: 2000,
      maxBuffer: 256 * 1024,
      env: { LC_ALL: 'C' },
    },
  );
  return stdout;
}

export async function attestDarwinSocket(
  leader: number,
  port: number,
  peerPort: number,
  live: () => boolean,
  connections = darwinConnections,
) {
  if (
    !Number.isSafeInteger(leader) ||
    leader <= 0 ||
    !validPort(port) ||
    !validPort(peerPort) ||
    !live()
  )
    return false;
  try {
    const rows = await connections(leader, port);
    let group = false;
    for (const row of rows.split('\n')) {
      if (row.startsWith('p')) group = false;
      if (row.startsWith('g')) group = row === 'g' + leader;
      if (group && row === `n127.0.0.1:${port}->127.0.0.1:${peerPort}`) return live();
    }
  } catch {
    return false;
  }
  return false;
}

type ProcHooks = {
  procRoot?: string;
  bootId?: typeof linuxBootId;
  identity?: typeof linuxProcessIdentity;
};
export function attestTerminalConnection(
  owned: PtySessionIdentity,
  port: number,
  peerPort: number,
  hooks: ProcHooks = {},
) {
  if (!validPort(port) || !validPort(peerPort)) return Promise.resolve(false);
  return attestLinuxSocket(
    port,
    peerPort,
    () => livePtyLeader(owned, hooks.bootId, hooks.identity),
    (p) => p.session === owned.sessionId,
    hooks.procRoot,
    hooks.identity,
  );
}

async function attestLinuxSocket(
  port: number,
  peerPort: number,
  live: () => boolean,
  member: (process: LinuxProcessIdentity) => boolean,
  root = '/proc',
  identity = linuxProcessIdentity,
) {
  if (process.platform !== 'linux') return false;
  const hexPort = (number: number) => number.toString(16).padStart(4, '0').toUpperCase();
  try {
    if (!live()) return false;
    const sockets = new Set<string>();
    for (const [table, loopback] of [
      ['tcp', '0100007F'],
      ['tcp6', '0000000000000000FFFF00000100007F'],
    ] as const) {
      const local = `${loopback}:${hexPort(port)}`;
      const peer = `${loopback}:${hexPort(peerPort)}`;
      const rows = await readFile(join(root, 'net', table), 'utf8').catch(() => '');
      for (const line of rows.trim().split('\n').slice(1)) {
        const row = line.trim().split(/\s+/);
        if (row[1] === local && row[2] === peer && row[3] === '01' && row[9] && row[9] !== '0')
          sockets.add(`socket:[${row[9]}]`);
      }
    }
    if (!sockets.size) return false;
    for (const name of await readdir(root)) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      try {
        const before = identity(pid);
        if (!before || !member(before) || ['Z', 'X'].includes(before.state)) continue;
        const dir = join(root, name, 'fd');
        for (const fd of await readdir(dir)) {
          if (!sockets.has(await readlink(join(dir, fd)).catch(() => ''))) continue;
          const after = identity(pid);
          if (
            after &&
            after.startTicks === before.startTicks &&
            member(after) &&
            !['Z', 'X'].includes(after.state) &&
            live()
          )
            return true;
        }
      } catch {}
    }
  } catch {}
  return false;
}
