import { accessSync, constants } from 'node:fs';

const LOWEST: [program: string, ...args: string[]][] = [
  ['/usr/bin/ionice', '-c', '3'],
  ['/usr/bin/nice', '-n', '19'],
];
let prefix: string[] | undefined;

function runnable(program: string) {
  try {
    accessSync(program, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function lowestPriority(): string[] {
  prefix ??=
    process.platform === 'linux' ? LOWEST.filter(([program]) => runnable(program)).flat() : [];
  return prefix;
}

export function backgroundLaunch(executable: string, args: readonly string[]) {
  const [first = executable, ...rest] = [...lowestPriority(), executable, ...args];
  return { executable: first, args: rest };
}
