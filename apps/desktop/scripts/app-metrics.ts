import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertRelocatableRuntime, assertRuntimeIdentity } from './packaging.ts';

const windows = process.platform === 'win32';

const run = (command: string, args: string[]) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

const powershell = (command: string) =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]);

let ticksPerSecond: number | undefined;

function linuxCpuMs(pid: number) {
  ticksPerSecond ??= Number(run('getconf', ['CLK_TCK']).trim());
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const values = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return ((Number(values[11]) + Number(values[12])) * 1000) / ticksPerSecond;
}

export function sampleProcessTree(root: number) {
  const table = windows
    ? powershell(
        'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $([long]$_.KernelModeTime + [long]$_.UserModeTime)" }',
      )
    : run('ps', ['-e', '-o', 'pid=,ppid=,rss=']);
  const rows = table
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).map(Number));
  const descendants = new Set([root]);
  for (const parent of descendants) {
    for (const [pid, ppid] of rows) if (pid && ppid === parent) descendants.add(pid);
  }
  const cpuMs = new Map<number, number>();
  let rssBytes = 0;
  for (const [pid, , rss, time] of rows) {
    if (!pid || !descendants.has(pid)) continue;
    try {
      const used = windows ? Number(time) / 10000 : linuxCpuMs(pid);
      assert(Number.isFinite(used));
      cpuMs.set(pid, used);
      rssBytes += Number(rss) * (windows ? 1 : 1024);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  assert(cpuMs.has(root) && rssBytes > 0, 'Missing app process measurements');
  return { cpuMs, rssBytes, at: performance.now() };
}

type ProcessSample = ReturnType<typeof sampleProcessTree>;

export function cpuPercent(before: ProcessSample, after: ProcessSample) {
  assert(after.at > before.at);
  let consumed = 0;
  for (const [pid, current] of after.cpuMs) {
    const previous = before.cpuMs.get(pid);
    if (previous !== undefined && current >= previous) consumed += current - previous;
  }
  return (consumed * 100) / (after.at - before.at);
}

function packageDirectory(pids: number[]) {
  const paths = windows
    ? powershell(
        `[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'corral' } | Select-Object -ExpandProperty Path`,
      )
        .trim()
        .split(/\r?\n/)
    : pids.flatMap((pid) => {
        try {
          return [readlinkSync(`/proc/${pid}/exe`)];
        } catch {
          return [];
        }
      });
  const directory = paths
    .filter(Boolean)
    .map(dirname)
    .find((path) => existsSync(join(path, 'resources/runtime/runtime.json')));
  assert(directory, 'Cannot locate the running app’s packaged runtime');
  return directory;
}

export function packageInventory(executable: string, sample: ProcessSample, candidate: string) {
  const root = packageDirectory([...sample.cpuMs.keys()]);
  const runtime = join(root, 'resources/runtime');
  const identity = JSON.parse(readFileSync(join(runtime, 'runtime.json'), 'utf8'));
  assertRuntimeIdentity(identity, process.platform, process.arch, candidate);
  const { bytes, componentBytes, files } = assertRelocatableRuntime(runtime);
  const appAsar = statSync(join(root, 'resources/app.asar')).size;
  function outsideRuntime(folder: string): number {
    let total = 0;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (path === runtime) continue;
      if (entry.isDirectory()) total += outsideRuntime(path);
      if (entry.isFile()) total += statSync(path).size;
    }
    return total;
  }
  const unpackedBytes = bytes + outsideRuntime(root);
  return {
    executableBytes: statSync(executable).size,
    unpackedBytes,
    runtimeBytes: bytes,
    runtimeFiles: files,
    componentBytes: {
      ...componentBytes,
      appAsar,
      electronAndOther: unpackedBytes - appAsar - bytes,
    },
  };
}

export function distribution(samples: number[]) {
  assert(
    samples.length && samples.every((n) => Number.isFinite(n) && n >= 0),
    'Invalid measurements',
  );
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (p: number) => {
    const value = sorted[Math.ceil(p * samples.length) - 1];
    assert(value !== undefined);
    return value;
  };
  return { count: samples.length, p50: rank(0.5), p95: rank(0.95), max: rank(1), samples };
}
