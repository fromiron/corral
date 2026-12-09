import { realpath } from 'node:fs/promises';
import type { AgentHost, AgentSettlement } from '@corral/contracts';
import { pinDirectory, plainTarget, relativeTarget } from './file-broker.ts';
import { type AcpAgent, classify, executable, record, registerAcpAgent } from './provider.ts';
import type { ReviewResult } from './reviewer.ts';
import {
  AcpWorkerLost,
  type Connection,
  connect,
  initialize,
  isolationAvailable,
  type TerminationMode,
} from './transport.ts';

export interface WriterLease {
  release(): void | Promise<void>;
  retainUncertain(): void | Promise<void>;
}
export interface WriteAudit {
  method: 'fs/write_text_file';
  path: string | null;
  outcome: 'allowed' | 'refused' | 'uncertain';
}
export interface WriterBinding extends Pick<AgentHost, 'invokeTool'> {
  mode?: 'read-only' | 'brokered-write';
  agent: AcpAgent;
  turnTimeoutMs?: number;
  worktreeRoot: string;
  acquireWriter(root: string): Promise<WriterLease | null>;
  audit(event: WriteAudit): void | Promise<void>;
  reportExternalTurn(result: ReviewResult): void;
}
export interface WriterSettlement extends AgentSettlement {
  outputText?: string;
  writeState: 'clean' | 'uncertain';
  terminationMode: TerminationMode;
}
export interface BrokeredWriteSession {
  cancel(): Promise<void>;
  waitForSettlement(): Promise<WriterSettlement>;
}
const denied = () =>
  Object.assign(new Error('CAPABILITY_DENIED: verified brokered ACP required'), {
    code: 'CAPABILITY_DENIED',
  });
function usage(value: unknown): ReviewResult {
  const counts = record(value);
  const observed = (key: string) => {
    const n = counts?.[key];
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  return {
    inputTokens: observed('inputTokens'),
    outputTokens: observed('outputTokens'),
    totalTokens: observed('totalTokens'),
  };
}
export async function acpWriter(
  binding: WriterBinding,
  prompt: string,
): Promise<BrokeredWriteSession> {
  if (
    binding.mode !== 'brokered-write' ||
    !binding.agent.writeCheckPassed ||
    typeof binding.audit !== 'function' ||
    typeof binding.invokeTool !== 'function' ||
    typeof binding.reportExternalTurn !== 'function'
  )
    throw denied();
  let agent: AcpAgent;
  try {
    agent = registerAcpAgent(binding.agent);
  } catch {
    throw denied();
  }
  const root = await realpath(binding.worktreeRoot);
  const lease = await binding.acquireWriter(root);
  if (!lease)
    throw Object.assign(new Error('WRITER_CONFLICT: worktree in use'), { code: 'WRITER_CONFLICT' });
  let peer: Connection | undefined, directory: Awaited<ReturnType<typeof pinDirectory>> | undefined;
  let sessionId = '',
    cancelled = false,
    uncertain = false;
  let queue = Promise.resolve();
  let auditFailed = false;
  let hostWritePending = false;
  const seen = new Set<unknown>();
  const receive = async (msg: Record<string, unknown>) => {
    if (msg.method !== 'fs/write_text_file') {
      peer?.send({ id: msg.id, error: { code: -32601, message: 'Unsupported client method' } });
      return;
    }
    const params = record(msg.params);
    const path = relativeTarget(root, params?.path);
    const content = params?.content;
    const active =
      peer?.waitingFor === 'session/prompt' && params?.sessionId === sessionId && !seen.has(msg.id);
    seen.add(msg.id);

    const operation = queue.then(async () => {
      let outcome: WriteAudit['outcome'] = 'refused';
      if (
        active &&
        directory &&
        path &&
        typeof content === 'string' &&
        (await plainTarget(directory, root, path).catch(() => false)) &&
        !cancelled &&
        !uncertain &&
        !auditFailed &&
        peer?.waitingFor === 'session/prompt'
      ) {
        hostWritePending = true;
        try {
          const result = await binding.invokeTool({
            name: 'write_file',
            args: { path, text: content },
          });
          outcome = result.ok ? 'allowed' : 'refused';
        } catch {
          uncertain = true;
          outcome = 'uncertain';
        } finally {
          hostWritePending = false;
        }
      }
      try {
        await binding.audit({ method: 'fs/write_text_file', outcome, path });
      } catch {
        auditFailed = true;
        throw new Error('ACP write audit unavailable');
      }
      peer?.send(
        outcome === 'allowed'
          ? { id: msg.id, result: {} }
          : { id: msg.id, error: { code: -32000, message: 'Write refused' } },
      );
    });
    queue = operation.catch(() => {});
    await operation;
  };
  const teardown = async () => {
    const terminationMode = peer ? await peer.close() : 'normal';
    if (hostWritePending) uncertain = true;
    else await queue;
    await directory?.close();
    if (terminationMode === 'unconfirmed') uncertain = true;
    if (uncertain) await lease.retainUncertain();
    else await lease.release();
    return terminationMode;
  };
  let outputText = '';
  let outputBytes = 0;
  function notification(msg: Record<string, unknown>) {
    const params = record(msg.params);
    if (
      peer?.waitingFor !== 'session/prompt' ||
      msg.method !== 'session/update' ||
      params?.sessionId !== sessionId
    )
      return;
    const update = record(params.update);
    const content = record(update?.content);
    if (
      update?.sessionUpdate !== 'agent_message_chunk' ||
      content?.type !== 'text' ||
      typeof content.text !== 'string'
    )
      return;
    outputBytes += Buffer.byteLength(content.text);
    if (outputBytes > 256 * 1024) throw new Error('ACP output exceeds limit');
    outputText += content.text;
  }
  try {
    const binary = await executable(agent.command);
    if (!binary || !isolationAvailable()) throw denied();
    directory = await pinDirectory(root);
    peer = connect(binary, agent.args ?? [], receive, root, notification);
    if (classify(agent, await initialize(peer)).access !== 'brokered_write') throw denied();
    const session = await peer.request('session/new', { cwd: root, mcpServers: [] });
    if (typeof session.sessionId !== 'string' || !session.sessionId) throw denied();
    sessionId = session.sessionId;
    binding.reportExternalTurn(usage(null));
  } catch {
    await teardown();
    throw denied();
  }
  const connection = peer;
  const settlement = (async (): Promise<WriterSettlement> => {
    let outcome: WriterSettlement['outcome'] = 'failed';
    let workerLost = false;
    try {
      const turn = await connection.request(
        'session/prompt',
        { sessionId, prompt: [{ type: 'text', text: prompt }] },
        binding.turnTimeoutMs ?? 120_000,
      );
      binding.reportExternalTurn(usage(turn.usage));
      if (turn.stopReason === 'end_turn' && !cancelled) outcome = 'succeeded';
      if (cancelled || turn.stopReason === 'cancelled') outcome = 'cancelled';
    } catch (error) {
      workerLost = error instanceof AcpWorkerLost;
      if (cancelled) outcome = 'cancelled';
    }
    const terminationMode = await teardown();
    if (
      auditFailed ||
      (outcome === 'succeeded' && (terminationMode !== 'normal' || !connection.cleanExit))
    )
      outcome = 'failed';
    return {
      outcome: uncertain ? 'failed' : outcome,
      ...(workerLost && !cancelled && terminationMode !== 'unconfirmed'
        ? { interruption: { kind: 'adapter_worker_lost' as const } }
        : {}),
      writeState: uncertain ? 'uncertain' : 'clean',
      ...(outcome === 'succeeded' && !uncertain && outputText && { outputText }),
      terminationMode,
    };
  })();
  return {
    async cancel() {
      if (!cancelled && connection.waitingFor === 'session/prompt') {
        cancelled = true;
        connection.send({ method: 'session/cancel', params: { sessionId } });
        await connection.close();
      }
      await settlement;
    },
    waitForSettlement: () => settlement,
  };
}
