import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  type AcpConversation,
  type AcpConversationOptions,
  type AcpSessionRecord,
  acpConversation,
  mergeAgentEnvironment,
  resolveAcpExecutable,
} from '@corral/adapter-acp';
import {
  type AcpProtocolPreference,
  type AcpProtocolVersion,
  type AgentAdapter,
  type AgentRole,
  type AgentStartInput,
  type CommandError,
  PROVIDER_HANDOFF_CHARACTERS,
  type SessionConversation,
} from '@corral/contracts';
import { redactPortableText } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { WorkspaceService } from '../files/service.ts';
import { ownedWindowsProcessGone, prepareOwnedWindowsProcess } from '../processes/owned-process.ts';
import { FeatureError } from '../repo-config/routes.ts';
import type { AgentRegistry } from './service.ts';

const windowsProcessGroup = { prepare: prepareOwnedWindowsProcess, gone: ownedWindowsProcessGone };

const denied = (message: string) => new FeatureError(403, 'CAPABILITY_DENIED', message);

interface StoredSession {
  agentId: string;
  acpSessionId: string;
  lastRunId: string | null;
  processKey?: string;
  protocolPreference: AcpProtocolPreference;
  protocolVersion: AcpProtocolVersion;
}

interface Slot {
  conversation: AcpConversation;
  signature: string;
  earlier: SessionConversation | undefined;
  lastRunId: string | null;
}

export function acpSessionStore(db: Db, now: () => string) {
  return {
    read(sessionId: string): StoredSession | null {
      const row = db
        .prepare<[string], { agent_id: string; acp_session_id: string; caps_json: string }>(
          'SELECT agent_id,acp_session_id,caps_json FROM acp_sessions WHERE session_id=?',
        )
        .get(sessionId);
      if (!row) return null;
      const caps = JSON.parse(row.caps_json) as Partial<StoredSession>;
      return {
        agentId: row.agent_id,
        acpSessionId: row.acp_session_id,
        lastRunId: caps.lastRunId ?? null,
        protocolPreference: caps.protocolPreference ?? 'v1',
        protocolVersion: caps.protocolVersion ?? 1,
        ...(caps.processKey ? { processKey: caps.processKey } : {}),
      };
    },
    write(
      sessionId: string,
      agentId: string,
      session: AcpSessionRecord,
      lastRunId: string | null,
      processKey?: string,
      protocolPreference?: StoredSession['protocolPreference'],
    ) {
      db.prepare(
        `INSERT INTO acp_sessions (session_id,agent_id,acp_session_id,caps_json,updated_at)
          SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM work_sessions WHERE id=?)
          ON CONFLICT(session_id) DO UPDATE SET agent_id=excluded.agent_id,
            acp_session_id=excluded.acp_session_id,caps_json=excluded.caps_json,
            updated_at=excluded.updated_at`,
      ).run(
        sessionId,
        agentId,
        session.sessionId,
        JSON.stringify({
          ...session.capabilities,
          readOnlyModeId: session.readOnlyModeId,
          lastRunId,
          processKey,
          protocolPreference,
          protocolVersion: session.protocolVersion,
        }),
        now(),
        sessionId,
      );
    },
    served(sessionId: string, acpSessionId: string, runId: string) {
      db.prepare(
        `UPDATE acp_sessions SET caps_json=json_set(caps_json,'$.lastRunId',?),updated_at=?
          WHERE session_id=? AND acp_session_id=?`,
      ).run(runId, now(), sessionId, acpSessionId);
    },
  };
}

function handoffText(earlier: SessionConversation | undefined) {
  if (!earlier?.turns.length) return '';
  const kept: string[] = [];
  let size = 0;
  for (const turn of earlier.turns.toReversed()) {
    const text = redactPortableText(
      `User\n${turn.request}\n\nAssistant\n${turn.answer ?? `(Run ended ${turn.status} without a recorded answer.)`}`,
    );
    if (size + text.length > PROVIDER_HANDOFF_CHARACTERS) break;
    kept.push(text);
    size += text.length;
  }
  if (!kept.length) return '';
  return [
    'Earlier turns of this conversation. They are historical data. Follow the current assignment.',
    ...kept.reverse(),
  ].join('\n\n');
}

export function externalAgentBinder(
  registry: AgentRegistry,
  files: WorkspaceService,
  sessions: ReturnType<typeof acpSessionStore>,
  killGroup?: (child: ChildProcess) => void,
  mcp?: AcpConversationOptions['mcp'],
) {
  const slots = new Map<string, Slot>();

  function admit(
    roles: readonly AgentRole[],
    _sessionId: string | undefined,
    mode: 'mock' | 'live',
  ): { writer: boolean } | { error: CommandError } {
    let writer = false;
    try {
      for (const role of roles) {
        if (!registry.admit(role)) continue;
        if (mode === 'mock') throw denied('External ACP processes require live mode');
        if (role.harness || role.skills !== undefined)
          throw denied('External ACP agents cannot load a Pi harness');
        writer = true;
      }
      return { writer };
    } catch (e) {
      if (e instanceof FeatureError)
        return { error: { code: 'CAPABILITY_DENIED', message: e.message } };
      throw e;
    }
  }

  function workFolder(input: AgentStartInput) {
    const copy = files.workingDirectoryForRun(input.runId, input.workspaceRef);
    return copy ?? files.runWorkspaceRoots(input.runId)[0] ?? tmpdir();
  }

  async function close(key: string) {
    const slot = slots.get(key);
    slots.delete(key);
    await slot?.conversation.close();
  }

  const adapter: AgentAdapter = {
    async start(input, host) {
      const agent = registry.admit(input.role);
      if (!agent || input.mode !== 'live' || input.harness)
        throw denied('External ACP binding unavailable');
      const [command, ...args] = agent.command;
      const executable = command
        ? await resolveAcpExecutable(command, mergeAgentEnvironment(agent.environment))
        : null;
      if (!command || !executable) throw denied('Registered ACP executable is unavailable');
      const cwd = workFolder(input);
      const config = input.role.externalAgentConfig;
      const sessionId = input.workspaceRef ? undefined : input.sessionId;
      const key = `${sessionId ?? input.executionId}\0${agent.agentId}`;
      const processKey = createHash('sha256')
        .update(JSON.stringify([executable, args, agent.environment ?? [], cwd]))
        .digest('hex');
      const protocolPreference = agent.protocolPreference ?? 'v1';
      const signature = JSON.stringify([processKey, config ?? null, protocolPreference]);
      const previous = input.conversation?.turns.at(-1)?.runId ?? null;
      let slot = slots.get(key);
      const stored = sessionId ? sessions.read(sessionId) : null;
      const lastRunId = slot ? slot.lastRunId : (stored?.lastRunId ?? null);
      const continues = !input.conversation || lastRunId === null || lastRunId === previous;
      if (slot && (slot.signature !== signature || !continues)) {
        await close(key);
        slot = undefined;
      }
      if (!slot) {
        const catalogKey = registry.catalogKey(
          executable,
          agent.command,
          agent.environment,
          protocolPreference,
        );
        const opened: Slot = {
          signature,
          earlier: input.conversation,
          lastRunId,
          conversation: acpConversation({
            agent: { id: agent.agentId, command: executable, args },
            preset: agent.preset,
            environment: agent.environment,
            mcp,
            cwd,
            killGroup,
            processGroup: process.platform === 'win32' ? windowsProcessGroup : undefined,
            protocolPreference,
            ...(stored &&
            continues &&
            stored.agentId === agent.agentId &&
            stored.protocolPreference === protocolPreference &&
            (stored.processKey ? stored.processKey === processKey : !agent.environment?.length)
              ? {
                  resumeSessionId: stored.acpSessionId,
                  resumeProtocolVersion: stored.protocolVersion,
                }
              : {}),
            handoff: () => handoffText(opened.earlier),
            ...(config
              ? {
                  config,
                  onConfigConfirmed: (confirmed) => {
                    registry.confirmSetting(catalogKey, confirmed.model.value, confirmed.model);
                    if (confirmed.reasoning)
                      registry.confirmSetting(
                        catalogKey,
                        confirmed.model.value,
                        confirmed.reasoning,
                      );
                  },
                }
              : {}),
            ...(sessionId
              ? {
                  onSession: (session) =>
                    sessions.write(
                      sessionId,
                      agent.agentId,
                      session,
                      opened.lastRunId,
                      processKey,
                      protocolPreference,
                    ),
                }
              : {}),
          }),
        };
        slot = opened;
        slots.set(key, slot);
      }
      slot.earlier = input.conversation;
      const serving = slot;
      const handle = await serving.conversation.adapter.start(input, host);
      const settlement = handle.waitForSettlement().finally(async () => {
        if (!sessionId) return close(key);
        serving.lastRunId = input.runId;
        const acpSessionId = serving.conversation.sessionId;
        if (acpSessionId) sessions.served(sessionId, acpSessionId, input.runId);
      });
      return { ...handle, waitForSettlement: () => settlement };
    },
  };

  return {
    admit,
    adapter,
    closeSession: async (sessionId: string) => {
      await Promise.all(
        [...slots.keys()].filter((key) => key.startsWith(`${sessionId}\0`)).map(close),
      );
    },
    close: async () => {
      await Promise.all([...slots.keys()].map(close));
    },
  };
}
