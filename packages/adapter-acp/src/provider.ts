import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import type { AcpProtocolPreference, AcpProtocolVersion } from '@corral/contracts';

export interface AcpAgent {
  readonly id: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly protocolPreference?: AcpProtocolPreference | undefined;
  readonly writeCheckPassed?: { readonly version: string; readonly checkedAt: string };
}

export function registerAcpAgent(config: AcpAgent): AcpAgent {
  const { id, command, args = [], protocolPreference, writeCheckPassed: check } = config;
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
    ...(protocolPreference && { protocolPreference }),
    ...(check && { writeCheckPassed: Object.freeze({ ...check }) }),
  });
}

export const ACP_PRESETS = Object.freeze({
  'agy-acp': registerAcpAgent({ id: 'agy-acp', command: 'agy', args: ['acp'] }),
  'codex-acp': registerAcpAgent({ id: 'codex-acp', command: 'codex-acp' }),
  'claude-code-acp': registerAcpAgent({ id: 'claude-code-acp', command: 'claude-agent-acp' }),
});

export async function executable(command: string, env: NodeJS.ProcessEnv = process.env) {
  const windows = process.platform === 'win32';
  const path = windows ? Object.keys(env).find((key) => key.toUpperCase() === 'PATH') : 'PATH';
  const paths = isAbsolute(command)
    ? [command]
    : ((path && env[path]) || '')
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

export function acceptsImages(init: Record<string, unknown>): boolean {
  if (init.protocolVersion === 1)
    return record(record(init.agentCapabilities)?.promptCapabilities)?.image === true;
  const session = record(record(init.capabilities)?.session);
  return init.protocolVersion === 2 && record(record(session?.prompt)?.image) !== undefined;
}

export type ProbeResult = {
  imageInput?: boolean;
  detectedVersion?: string | null;
  detectedProtocolVersion?: AcpProtocolVersion;
  authMethods?: 'none' | 'advertised';
  status: 'not_found' | 'handshake_failed' | 'unsupported_version' | 'ready';
  access: 'read_only' | 'brokered_write' | 'write_denied';
};

export function classify(agent: AcpAgent, init: Record<string, unknown>): ProbeResult {
  if (!Number.isSafeInteger(init.protocolVersion))
    return { status: 'handshake_failed', access: 'write_denied' };
  if (init.protocolVersion !== 1 && init.protocolVersion !== 2)
    return { status: 'unsupported_version', access: 'write_denied' };
  const capabilities = record(
    init.protocolVersion === 2 ? init.capabilities : init.agentCapabilities,
  );
  if (!capabilities) return { status: 'handshake_failed', access: 'write_denied' };
  if (init.protocolVersion === 2) return { status: 'ready', access: 'read_only' };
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
