import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

export interface AcpAgent {
  readonly id: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly writeCheckPassed?: { readonly version: string; readonly checkedAt: string };
}

export function registerAcpAgent(config: AcpAgent): AcpAgent {
  const { id, command, args = [], writeCheckPassed: check } = config;
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) ||
    typeof command !== 'string' ||
    command.includes('\0') ||
    !(isAbsolute(command) || /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(command)) ||
    !Array.isArray(args) ||
    !Array.from(args).every((arg) => typeof arg === 'string' && !arg.includes('\0'))
  )
    throw new Error('Invalid ACP command configuration');
  if (
    check !== undefined &&
    (!check ||
      typeof check.version !== 'string' ||
      !check.version.trim() ||
      typeof check.checkedAt !== 'string' ||
      !Number.isFinite(Date.parse(check.checkedAt)))
  )
    throw new Error('Invalid ACP write verification');
  return Object.freeze({
    id,
    command,
    args: Object.freeze([...args]),
    ...(check && { writeCheckPassed: Object.freeze({ ...check }) }),
  });
}

export const ACP_PRESETS = Object.freeze({
  'codex-acp': registerAcpAgent({ id: 'codex-acp', command: 'codex-acp' }),
  'claude-code-acp': registerAcpAgent({ id: 'claude-code-acp', command: 'claude-agent-acp' }),
  'agy-acp': registerAcpAgent({ id: 'agy-acp', command: 'agy', args: ['acp'] }),
});

export async function executable(command: string) {
  const paths = isAbsolute(command)
    ? [command]
    : (process.env.PATH ?? '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, command));
  for (const path of paths) {
    try {
      const actual = await realpath(path);
      await access(actual, constants.X_OK);
      if ((await stat(actual)).isFile()) return actual;
    } catch {}
  }
  return null;
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export type ProbeResult = {
  detectedVersion?: string | null;
  authMethods?: 'none' | 'advertised';
  status:
    | 'not_found'
    | 'handshake_failed'
    | 'unsupported_version'
    | 'isolation_unavailable'
    | 'ready';
  access: 'read_only' | 'brokered_write' | 'write_denied';
};

export function classify(agent: AcpAgent, init: Record<string, unknown>): ProbeResult {
  if (!Number.isSafeInteger(init.protocolVersion))
    return { status: 'handshake_failed', access: 'write_denied' };
  if (init.protocolVersion !== 1) return { status: 'unsupported_version', access: 'write_denied' };
  const capabilities = record(init.agentCapabilities);
  if (!capabilities) return { status: 'handshake_failed', access: 'write_denied' };
  const claim = record(capabilities._meta)?.['corral/brokeredWrite'];
  if (claim === undefined) return { status: 'ready', access: 'read_only' };
  const broker = record(claim);
  const verified =
    agent.writeCheckPassed && record(init.agentInfo)?.version === agent.writeCheckPassed.version;
  return {
    status: 'ready',
    access:
      verified && broker?.method === 'fs/write_text_file' && broker.directFilesystem === false
        ? 'brokered_write'
        : 'write_denied',
  };
}
