import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import type { ExternalAgent } from '@corral/contracts';
import { isolatedChecksAvailable } from '../files/check-isolation.ts';
export type ProbeResult = {
  probeState: Exclude<ExternalAgent['probeState'], 'not_checked'>;
  detectedVersion?: string | null;
  accessLevel?: 'read_only' | 'write_denied';
};
export type AgentProber = (command: readonly string[]) => Promise<ProbeResult>;
export const probeAgent: AgentProber = async (command) => {
  const [binary, ...args] = command;
  if (!binary) return { probeState: 'not_found' };
  const candidates = binary.includes('/')
    ? [binary]
    : (process.env.PATH ?? '').split(delimiter).map((dir) => resolve(dir, binary));
  const executable = candidates.find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
  if (!executable) return { probeState: 'not_found' };
  if (!isolatedChecksAvailable()) return { probeState: 'isolation_unavailable' };
  return new Promise<ProbeResult>((done) => {
    const system = ['/usr/bin', '/usr/lib', '/usr/lib64', '/bin', '/lib', '/lib64']
      .filter(existsSync)
      .flatMap((dir) => ['--ro-bind', dir, dir]);
    const child = spawn(
      '/usr/bin/bwrap',
      [
        '--unshare-all',
        '--new-session',
        '--die-with-parent',
        '--cap-drop',
        'ALL',
        ...system,
        '--dev',
        '/dev',
        '--proc',
        '/proc',
        '--tmpfs',
        '/tmp',
        '--dir',
        '/tmp/home',
        '--chdir',
        '/tmp',
        '--ro-bind',
        realpathSync(executable),
        '/agent',
        '--',
        '/agent',
        ...args,
      ],
      {
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', HOME: '/tmp/home' },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    let result: ProbeResult = { probeState: 'handshake_failed' };
    let bytes = 0,
      output = '';
    const stop = (value: ProbeResult) => {
      result = value;
      child.kill('SIGKILL');
    };
    const timeout = setTimeout(() => stop({ probeState: 'handshake_failed' }), 5000);
    child.on('error', () => {
      clearTimeout(timeout);
      done({ probeState: 'isolation_unavailable' });
    });
    child.stdin.on('error', () => {});
    child.once('close', () => {
      clearTimeout(timeout);
      done(result);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data: string) => {
      bytes += Buffer.byteLength(data);
      if (bytes > 65536) return stop({ probeState: 'handshake_failed' });
      output += data;
      for (let newline = output.indexOf('\n'); newline !== -1; newline = output.indexOf('\n')) {
        const line = output.slice(0, newline);
        output = output.slice(newline + 1);
        try {
          const reply = JSON.parse(line);
          if (reply.id !== 1 || reply.jsonrpc !== '2.0') continue;
          if (!Number.isInteger(reply.result?.protocolVersion))
            return stop({ probeState: 'handshake_failed' });
          if (reply.result.protocolVersion !== 1)
            return stop({ probeState: 'unsupported_version' });
          const capabilities = reply.result.agentCapabilities;
          if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities))
            return stop({ probeState: 'handshake_failed' });
          return stop({
            probeState: 'ready',
            detectedVersion: reply.result.agentInfo?.version,
            accessLevel:
              capabilities._meta?.['corral/brokeredWrite'] === undefined
                ? 'read_only'
                : 'write_denied',
          });
        } catch {
          return stop({ probeState: 'handshake_failed' });
        }
      }
    });
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: 1, clientCapabilities: {} },
      })}\n`,
    );
  });
};
