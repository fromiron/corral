import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type DesktopDiagnosticEvent,
  type DesktopDiagnosticStep,
  type DesktopDiagnosticsBridge,
  diagnosticProcesses,
  diagnosticReasons,
  diagnosticSteps,
} from './diagnostics-bridge.ts';

const limit = 50;
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-(?:alpha|beta|rc)\.\d{1,6})?$/;

function readEvent(value: unknown): DesktopDiagnosticEvent | null {
  if (!value || typeof value !== 'object') return null;
  const { timestamp, version, process, reason, lastStep } = value as DesktopDiagnosticEvent;
  if (
    typeof timestamp !== 'string' ||
    timestamp.length !== 24 ||
    !Number.isFinite(Date.parse(timestamp)) ||
    new Date(timestamp).toISOString() !== timestamp ||
    typeof version !== 'string' ||
    !versionPattern.test(version) ||
    !diagnosticProcesses.includes(process) ||
    !diagnosticReasons.includes(reason)
  )
    return null;
  return {
    timestamp,
    version,
    process,
    reason,
    ...(lastStep && diagnosticSteps.includes(lastStep) ? { lastStep } : {}),
  };
}

function latest(events: DesktopDiagnosticEvent[]) {
  return events.sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, limit);
}

function load(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 16 * 1024) return [];
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw new Error('Diagnostics unavailable');
  }
  if (!Array.isArray(data)) return [];
  return latest(data.map(readEvent).filter((row) => row !== null));
}

function save(file: string, events: DesktopDiagnosticEvent[]) {
  const directory = mkdtempSync(join(dirname(file), '.corral-diagnostics-'));
  try {
    const temporary = join(directory, 'events.json');
    writeFileSync(temporary, JSON.stringify(events, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export type RecordDiagnostic = (
  process: DesktopDiagnosticEvent['process'],
  reason: DesktopDiagnosticEvent['reason'],
  timestampMs?: number,
) => void;

export function createDesktopDiagnostics(file: string, version: string, now: () => number) {
  let last: { at: number; step: DesktopDiagnosticStep } | null = null;
  const step = (step: DesktopDiagnosticStep) => {
    last = { at: now(), step };
  };
  const navigate = ({ pathname, searchParams }: URL) => {
    if (searchParams.has('settings') || pathname.startsWith('/settings')) step('open-settings');
    else if (
      pathname.startsWith('/review/') ||
      (pathname.startsWith('/sessions/') &&
        (searchParams.get('brief') === 'true' || searchParams.get('prView') === 'brief'))
    )
      step('open-brief');
    else if (pathname.startsWith('/sessions/')) step('open-conversation');
    else step('open-workspace');
  };
  const record: RecordDiagnostic = (process, reason, timestampMs = now()) => {
    try {
      const event = readEvent({
        process,
        reason,
        version: versionPattern.test(version) ? version : '0.0.0',
        timestamp: new Date(timestampMs).toISOString(),
        ...(last && last.at <= timestampMs ? { lastStep: last.step } : {}),
      });
      if (event) save(file, latest([event, ...load(file)]));
    } catch {
      return;
    }
  };
  const bridge = (activeFrame: () => object | null, chooseFile: () => Promise<string | null>) => {
    let saving = false;
    return {
      async preview() {
        try {
          if (!activeFrame()) throw new Error();
          return load(file);
        } catch {
          throw new Error('Diagnostics unavailable');
        }
      },
      async export(preview: unknown) {
        const owner = activeFrame();
        if (!owner || saving) throw new Error('Diagnostics unavailable');
        saving = true;
        try {
          const snapshot = load(file);
          if (!snapshot.length || !isDeepStrictEqual(preview, snapshot)) return 'changed';
          const path = await chooseFile();
          if (!path || activeFrame() !== owner) return 'cancelled';
          if (!isAbsolute(path) || !path.toLowerCase().endsWith('.json')) throw new Error();
          if (!isDeepStrictEqual(load(file), snapshot)) return 'changed';
          save(path, snapshot);
          return 'saved';
        } catch {
          throw new Error('Could not save diagnostics');
        } finally {
          saving = false;
        }
      },
    } satisfies DesktopDiagnosticsBridge;
  };
  return { record, bridge, step, navigate };
}
