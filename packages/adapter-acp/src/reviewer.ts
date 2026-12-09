import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AcpConfigSetting, ExternalAgentConfig } from '@corral/contracts';
import { AcpWorkerLost } from './transport.ts';

export interface ReviewResult {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}
export interface ReviewConfig {
  command: string;
  args?: readonly string[];
  provider?: { apiKey: string };
  codexRuntime?: { acpEntry: string; codexBinary: string };
  agentConfig?: ExternalAgentConfig;
  onApplied?: (setting: AcpConfigSetting) => void;
}
export interface SnapshotFile {
  path: string;
  data: Uint8Array;
}
interface Review extends ReviewConfig {
  files: readonly SnapshotFile[];
  mode: string;
  prompt: string;
  observe: (result: ReviewResult) => void;
  onText?: () => void;
  model?: string;
}
type Offered = { id?: unknown; category?: unknown; currentValue?: unknown };
const listOf = (options: unknown) => (Array.isArray(options) ? (options as Offered[]) : []);
const offered = (options: unknown, configId: string) =>
  listOf(options).find((option) => option?.id === configId);
const selectsModel = (option: Offered | undefined) =>
  option?.id === 'model' || option?.category === 'model';
const count = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
const denied = () =>
  Object.assign(new Error('CAPABILITY_DENIED: read-only ACP snapshot required'), {
    code: 'CAPABILITY_DENIED',
  });
async function snapshot(files: readonly SnapshotFile[]) {
  const path = await mkdtemp(join(tmpdir(), 'corral-acp-'));
  try {
    let bytes = 0;
    if (files.length > 4096) throw denied();
    for (const entry of files) {
      bytes += entry.data.byteLength;
      if (
        bytes > 32 * 1024 * 1024 ||
        entry.path.length > 1024 ||
        entry.path
          .split('/')
          .some(
            (segment) =>
              !segment || segment === '.' || segment === '..' || /[\\:\p{Cc}]/u.test(segment),
          )
      )
        throw denied();
      const target = join(path, entry.path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, entry.data, { flag: 'wx', mode: 0o400 });
    }
    return path;
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}

export async function runReview(options: Review) {
  if (
    process.platform !== 'linux' ||
    options.mode !== 'read-only' ||
    !(await stat(options.command)).isFile()
  )
    throw denied();
  const executable = realpathSync(options.command);
  const runtime = options.codexRuntime;
  const assets = runtime
    ? [
        [runtime.acpEntry, '/runtime/codex-acp.mjs'],
        [runtime.codexBinary, '/runtime/codex'],
      ]
    : [];
  const runtimeMounts: string[] = [];
  for (const pair of assets) {
    const [source, target] = pair as [string, string];
    if (!(await stat(source)).isFile()) throw denied();
    runtimeMounts.push('--ro-bind', realpathSync(source), target);
  }
  const root = await snapshot(options.files);
  const mounts = [
    '/usr/bin',
    '/usr/lib',
    '/usr/lib64',
    '/lib',
    '/lib64',
    '/bin',
    ...(options.provider
      ? ['/etc/ssl/certs', '/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf']
      : []),
  ]
    .filter(existsSync)
    .flatMap((path) => ['--ro-bind', path, path]);
  const child = spawn(
    '/usr/bin/bwrap',
    [
      '--unshare-all',
      ...(options.provider ? ['--share-net'] : []),
      '--die-with-parent',
      '--cap-drop',
      'ALL',
      ...mounts,
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      '--dir',
      '/tmp/home',
      ...runtimeMounts,
      '--ro-bind',
      executable,
      '/agent',
      '--ro-bind',
      root,
      '/snapshot',
      '--chdir',
      '/snapshot',
      '--',
      '/agent',
      ...(runtime ? ['/runtime/codex-acp.mjs'] : []),
      ...(options.args ?? []),
    ],
    {
      cwd: '/',
      env: {
        HOME: '/tmp/home',
        PATH: '/usr/bin',
        ...(runtime
          ? {
              CODEX_PATH: '/runtime/codex',
              CODEX_CONFIG: JSON.stringify({
                sandbox_mode: 'read-only',
                approval_policy: 'never',
                ...(options.model ? { model: options.model } : {}),
              }),
            }
          : {}),
      },
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  const pending = new Map<
    number,
    {
      method: string;
      resolve: (value: Record<string, unknown>) => void;
      reject: (reason: Error) => void;
    }
  >();
  let next = 0,
    sessionId = '',
    text = '',
    buffer = '',
    cancelled = false,
    force = false;
  const fail = (message: string, disconnected = false) => {
    for (const item of pending.values())
      item.reject(
        disconnected && item.method === 'session/prompt'
          ? new AcpWorkerLost(message)
          : new Error(message),
      );
    pending.clear();
  };
  const closed = new Promise<void>((resolve) => {
    child.once('error', () => fail('ACP worker unavailable'));
    child.once('close', () => {
      fail('ACP worker closed', true);
      resolve();
    });
  });
  const kill = () => {
    force = true;
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fail('ACP worker stopped');
  };
  child.stdin.on('error', () => fail('ACP input closed', true));
  const send = (message: object) => {
    if (child.stdin.writable)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const request = (method: string, params: object) => {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++next;
      pending.set(id, { method, resolve, reject });
      send({ id, method, params });
    });
  };
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    try {
      buffer += chunk;
      if (buffer.length > 2 * 1024 * 1024) throw new Error();
      let end = buffer.indexOf('\n');
      while (end >= 0) {
        const msg = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf('\n');
        if (msg.jsonrpc !== '2.0') throw new Error();
        if (msg.method && msg.id !== undefined) {
          if (msg.method === 'session/request_permission')
            send({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
          else send({ id: msg.id, error: { code: -32601, message: 'Unsupported client method' } });
        } else if (!msg.method) {
          const item = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error || !msg.result || typeof msg.result !== 'object')
            item?.reject(new Error('ACP request refused'));
          else item?.resolve(msg.result);
        } else if (msg.method === 'session/update' && msg.params?.sessionId === sessionId) {
          const update = msg.params.update;
          if (
            update.sessionUpdate === 'agent_message_chunk' &&
            update.content?.type === 'text' &&
            typeof update.content.text === 'string'
          ) {
            text += update.content.text;
            if (text.length > 256 * 1024) throw new Error();
            options.onText?.();
          }
        }
      }
    } catch {
      kill();
    }
  });
  const deadline = setTimeout(kill, 120_000);
  const prompt = async () => {
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (init.protocolVersion !== 1 || cancelled) throw denied();
    if (runtime) {
      const agent = init.agentInfo as { name?: unknown; version?: unknown } | undefined;
      if (agent?.name !== '@agentclientprotocol/codex-acp' || agent.version !== '2.13.0')
        throw new Error('Unsupported Codex ACP runtime');
    }
    if (options.provider && !cancelled)
      await request('authenticate', {
        methodId: 'api-key',
        _meta: { 'api-key': { apiKey: options.provider.apiKey } },
      });
    if (cancelled) throw new Error('ACP cancelled');
    const session = await request('session/new', { cwd: '/snapshot', mcpServers: [] });
    if (typeof session.sessionId !== 'string' || !session.sessionId || cancelled) throw denied();
    sessionId = session.sessionId;
    await request('session/set_mode', { sessionId, modeId: 'read-only' });
    if (options.model && !cancelled)
      await request('session/set_config_option', {
        sessionId,
        configId: 'model',
        value: options.model,
      });
    const config = options.agentConfig;
    if (config && !selectsModel(offered(session.configOptions, config.model.configId)))
      throw new Error('ACP model option not offered');
    let listed: unknown = session.configOptions;
    for (const setting of config
      ? [config.model, ...(config.reasoning ? [config.reasoning] : [])]
      : []) {
      if (cancelled) break;
      if (setting !== config?.model) {
        const option = offered(listed, setting.configId);
        if (option?.category !== 'thought_level' || selectsModel(option))
          throw new Error('ACP reasoning option not offered');
      }
      const reply = await request('session/set_config_option', { sessionId, ...setting });
      listed = reply.configOptions;
      if (offered(listed, setting.configId)?.currentValue !== setting.value)
        throw new Error('ACP setting not confirmed');
      if (
        listOf(listed).some(
          (option) =>
            (selectsModel(option) || option.id === config?.model.configId) &&
            option.currentValue !== config?.model.value,
        )
      )
        throw new Error('ACP model changed');
      options.onApplied?.(setting);
    }
    if (cancelled) throw new Error('ACP cancelled');
    const turn = await request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: options.prompt }],
    });
    const usage = turn.usage as Partial<ReviewResult> | undefined;
    options.observe({
      inputTokens: count(usage?.inputTokens),
      outputTokens: count(usage?.outputTokens),
      totalTokens: count(usage?.totalTokens),
    });
    if (cancelled || turn.stopReason === 'cancelled') throw new Error('ACP cancelled');
    if (turn.stopReason !== 'end_turn' || !text.trim()) throw new Error('Incomplete ACP review');
    return text;
  };
  const closeWorker = async () => {
    clearTimeout(deadline);
    child.stdin.end();
    const timer = setTimeout(kill, 1500);
    await closed;
    clearTimeout(timer);
    await rm(root, { recursive: true, force: true });
    if (child.pid) {
      const deadlineMs = Date.now() + 500;
      let killed = false;
      for (;;) {
        try {
          process.kill(-child.pid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
            throw new Error('ACP termination unconfirmed');
          return;
        }
        if (!killed) {
          killed = true;
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
          }
        }
        if (Date.now() >= deadlineMs) throw new Error('ACP termination unconfirmed');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  };
  const result = prompt()
    .finally(closeWorker)
    .then((value) => {
      if (!cancelled && (force || child.exitCode !== 0)) throw new Error('ACP worker stopped');
      return value;
    });
  void result.catch(() => {});
  return {
    result,
    get terminationMode() {
      return force ? ('forced' as const) : ('normal' as const);
    },
    async cancel() {
      if (!cancelled) {
        cancelled = true;
        if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
        child.stdin.end();
      }
      const timer = setTimeout(kill, 1500);
      try {
        await result.catch((error) => {
          if (error.message.includes('unconfirmed')) throw error;
        });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
