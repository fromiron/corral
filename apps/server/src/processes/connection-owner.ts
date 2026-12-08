import type { ChildProcess } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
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
  return attestLinuxSocket(port, peerPort, live, (p) => p.group === leader);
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
  const address = (number: number) =>
    `0100007F:${number.toString(16).padStart(4, '0').toUpperCase()}`;
  try {
    if (!live()) return false;
    const rows = (await readFile(join(root, 'net/tcp'), 'utf8'))
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => line.trim().split(/\s+/));
    const sockets = new Set(
      rows
        .filter(
          (row) =>
            row[1] === address(port) &&
            row[2] === address(peerPort) &&
            row[3] === '01' &&
            row[9] &&
            row[9] !== '0',
        )
        .map((row) => `socket:[${row[9]}]`),
    );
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
