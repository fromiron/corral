import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';

export function lowerBackgroundPriority(pid: number) {
  if (process.platform !== 'linux') return;
  try {
    setPriority(pid, constants.priority.PRIORITY_LOW);
  } catch {}
  try {
    spawn('/usr/bin/ionice', ['-c', '3', '-P', String(pid)], {
      stdio: 'ignore',
      env: {},
      timeout: 1000,
    }).on('error', () => {});
  } catch {}
}
