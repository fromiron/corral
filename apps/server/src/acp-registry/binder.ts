import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AcpConversation,
  type AcpConversationOptions,
  type AcpSessionRecord,
  acpConversation,
} from '@corral/adapter-acp';
import {
  type AcpProtocolPreference,
  type AcpProtocolVersion,
  type AgentAdapter,
  type AgentConfig,
  type AgentStartInput,
  type CommandError,
  isAssistant,
  type MeetingRunOrigin,
  PROVIDER_HANDOFF_CHARACTERS,
  type Scheduler,
  SECRETARY_ID,
  type SessionConversation,
} from '@corral/contracts';
import { redactPortableText } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { WorkspaceService } from '../files/service.ts';
import { ownedWindowsProcessGone, prepareOwnedWindowsProcess } from '../processes/owned-process.ts';
import { FeatureError } from '../repo-config/routes.ts';
import { systemTimers } from '../runtime.ts';
import type { AgentRegistry } from './service.ts';

const windowsProcessGroup = { prepare: prepareOwnedWindowsProcess, gone: ownedWindowsProcessGone };

const denied = (message: string) => new FeatureError(403, 'CAPABILITY_DENIED', message);

interface StoredSession {
  agentId: string;
  acpSessionId: string;
  lastRunId: string | null;
  processKey: string;
  protocolPreference: AcpProtocolPreference;
  protocolVersion: AcpProtocolVersion;
}

const IDLE_TTL_MS = 15 * 60_000;

interface Slot {
  leases: number;
  retired: boolean;
  scratch?: string;
  cancelIdle?: (() => void) | undefined;
  conversation: AcpConversation;
  participantSession?: AcpSessionRecord;
  signature: string;
  earlier: SessionConversation | undefined;
  lastRunId: string | null;
}

type Seat = Pick<MeetingRunOrigin, 'sessionId' | 'participantId'>;

export function acpSessionStore(db: Db, now: () => string) {
  return {
    takeParticipant(seat: Seat) {
      return db
        .prepare<
          [string, string],
          {
            agentId: string;
            bindingHash: string;
            lastRunId: string;
            acpSessionId: string;
            protocolVersion: AcpProtocolVersion;
          }
        >(
          `DELETE FROM acp_meeting_sessions WHERE session_id=? AND participant_id=?
         RETURNING agent_id AS agentId, binding_hash AS bindingHash, last_run_id AS lastRunId,
           acp_session_id AS acpSessionId, protocol_version AS protocolVersion`,
        )
        .get(seat.sessionId, seat.participantId);
    },
    saveParticipant(
      seat: Seat,
      agentId: string,
      signature: string,
      session: AcpSessionRecord,
      runId: string,
    ) {
      db.prepare(
        `INSERT INTO acp_meeting_sessions
          (session_id,participant_id,agent_id,binding_hash,acp_session_id,protocol_version,last_run_id)
          SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM work_sessions WHERE id=?)
            AND EXISTS (SELECT 1 FROM external_agents WHERE agent_id=?)
          ON CONFLICT(session_id,participant_id) DO NOTHING`,
      ).run(
        seat.sessionId,
        seat.participantId,
        agentId,
        signature,
        session.sessionId,
        session.protocolVersion ?? 1,
        runId,
        seat.sessionId,
        agentId,
      );
    },
    read(sessionId: string): StoredSession | null {
      const row = db
        .prepare<[string], { agent_id: string; acp_session_id: string; caps_json: string }>(
          'SELECT agent_id,acp_session_id,caps_json FROM acp_sessions WHERE session_id=?',
        )
        .get(sessionId);
      if (!row) return null;
      const caps = JSON.parse(row.caps_json) as Pick<
        StoredSession,
        'lastRunId' | 'protocolPreference' | 'protocolVersion' | 'processKey'
      >;
      return {
        agentId: row.agent_id,
        acpSessionId: row.acp_session_id,
        lastRunId: caps.lastRunId,
        protocolPreference: caps.protocolPreference,
        protocolVersion: caps.protocolVersion,
        processKey: caps.processKey,
      };
    },
    write(
      sessionId: string,
      agentId: string,
      session: AcpSessionRecord,
      lastRunId: string | null,
      processKey: string,
      protocolPreference: StoredSession['protocolPreference'],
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
          protocolVersion: session.protocolVersion ?? 1,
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
  timers: Scheduler = systemTimers,
) {
  const slots = new Map<string, Slot>();
  const closing = new Map<string, Promise<void>>();
  let shutdown = false;

  function admit(
    agents: readonly AgentConfig[],
    _sessionId: string | undefined,
    mode: 'mock' | 'live',
    requiresImages = false,
  ): { writer: boolean } | { error: CommandError } {
    let writer = false;
    try {
      for (const agent of agents) {
        const registered = registry.admit(agent);
        if (!registered) continue;
        if (requiresImages && registered.imageInput !== true)
          return {
            error: {
              code: 'CAPABILITY_DENIED',
              reason: 'images_not_supported',
              message:
                registered.imageInput === false
                  ? 'The selected external agent does not support images. Remove the images or choose another agent.'
                  : 'Check the external agent in Settings to confirm image support before sending images.',
            },
          };
        if (mode === 'mock') throw denied('External ACP processes require live mode');
        if (agent.harness || agent.skills !== undefined)
          throw denied('External ACP agents cannot load a Pi harness');
        writer ||= !isAssistant(agent);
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

  function close(key: string) {
    const slot = slots.get(key);
    if (!slot) return closing.get(key);
    slots.delete(key);
    slot.cancelIdle?.();
    const done = slot.conversation
      .close()
      .then(() => {})
      .finally(() => {
        closing.delete(key);
        if (slot.scratch) rmSync(slot.scratch, { recursive: true, force: true });
      });
    closing.set(key, done);
    return done;
  }

  function retire(matches: (key: string) => boolean) {
    const done = [...closing].filter(([key]) => matches(key)).map(([, promise]) => promise);
    for (const [key, slot] of slots) {
      if (!matches(key)) continue;
      slot.retired = true;
      if (slot.leases === 0) {
        const pending = close(key);
        if (pending) done.push(pending);
      }
    }
    return Promise.all(done).then(() => {});
  }

  function release(key: string, slot: Slot) {
    slot.leases -= 1;
    if (slot.leases || slots.get(key) !== slot) return;
    if (slot.retired) return close(key);
    const cancel = timers.after(IDLE_TTL_MS, () => {
      if (slots.get(key) === slot && !slot.leases && slot.cancelIdle === cancel)
        void close(key)?.catch(() => {});
    });
    slot.cancelIdle = cancel;
  }

  const adapter: AgentAdapter = {
    async start(input, host) {
      const agent = registry.admit(input.agent);
      if (!agent || input.mode !== 'live' || input.harness)
        throw denied('External ACP binding unavailable');
      const { executable, executableId, command, catalogKey } = await registry.resolveLaunch(agent);
      if (!executable) throw denied('Registered ACP executable is unavailable');
      const args = command.slice(1);
      const inProject =
        !isAssistant(input.agent) &&
        (!input.meeting ||
          (input.meeting.participantId !== SECRETARY_ID &&
            input.agent.allowedWorkTools.includes('read_file') &&
            files.meetingReadsAllowed(input.meeting.sessionId)));
      const cwd = inProject ? workFolder(input) : undefined;
      const config = input.agent.externalAgentConfig;
      const sessionId = input.meeting ? undefined : input.sessionId;
      const seat =
        input.meetingAcp &&
        input.meeting &&
        !input.meeting.blind &&
        input.meeting.participantId !== SECRETARY_ID
          ? input.meeting
          : undefined;
      const owner = seat
        ? `${seat.sessionId}\0participant\0${seat.participantId}`
        : (sessionId ?? input.executionId);
      const key = `${owner}\0${agent.agentId}`;
      const processKey = createHash('sha256')
        .update(JSON.stringify([executableId, args, agent.environment ?? [], cwd]))
        .digest('hex');
      const protocolPreference = agent.protocolPreference ?? 'auto';
      const signature = createHash('sha256')
        .update(
          JSON.stringify([processKey, seat ? input.agent : (config ?? null), protocolPreference]),
        )
        .digest('hex');
      const previous = input.conversation?.turns.at(-1)?.runId ?? null;
      if (closing.has(key)) await closing.get(key);
      let slot = slots.get(key);
      if (seat && slot?.leases) throw denied('This participant is still answering');
      const stored = sessionId ? sessions.read(sessionId) : null;
      const participant = seat ? sessions.takeParticipant(seat) : undefined;
      const lastRunId = slot ? slot.lastRunId : (stored?.lastRunId ?? null);
      const continues = seat
        ? participant?.agentId === agent.agentId &&
          participant.bindingHash === signature &&
          participant.lastRunId === input.meetingAcp?.previous?.runId &&
          (!slot || slot.lastRunId === participant.lastRunId)
        : !input.conversation || lastRunId === null || lastRunId === previous;
      if (slot && (slot.signature !== signature || !continues)) {
        if (slot.leases) throw denied('An ACP turn is still using this conversation');
        await close(key);
        slot = slots.get(key);
        if (slot) throw denied('The ACP conversation changed during startup');
      }
      if (shutdown || slot?.retired) throw denied('The ACP conversation is closing');
      registry.get(agent.agentId);
      if (!slot) {
        const scratch = cwd ? undefined : mkdtempSync(join(tmpdir(), 'corral-acp-'));
        const resume =
          participant ??
          (stored &&
          stored.agentId === agent.agentId &&
          stored.protocolPreference === protocolPreference &&
          stored.processKey === processKey
            ? stored
            : undefined);
        const opened: Slot = {
          ...(scratch ? { scratch } : {}),
          leases: 0,
          retired: !sessionId && !seat,
          signature,
          earlier: input.conversation,
          lastRunId,
          conversation: acpConversation({
            agent: { id: agent.agentId, command: executable, args },
            preset: agent.preset,
            onImageSupport: (supported) => registry.recordImageSupport(agent, supported),
            environment: agent.environment,
            mcp: input.meeting ? undefined : mcp,
            cwd: cwd ?? scratch!,
            killGroup,
            processGroup: process.platform === 'win32' ? windowsProcessGroup : undefined,
            protocolPreference,
            ...(resume && continues
              ? {
                  resumeSessionId: resume.acpSessionId,
                  resumeProtocolVersion: resume.protocolVersion,
                }
              : {}),
            handoff: input.meeting ? undefined : () => handoffText(opened.earlier),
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
            onSession: (session) => {
              if (seat) opened.participantSession = session;
              if (sessionId)
                sessions.write(
                  sessionId,
                  agent.agentId,
                  session,
                  opened.lastRunId,
                  processKey,
                  protocolPreference,
                );
            },
          }),
        };
        slot = opened;
        slots.set(key, slot);
      }
      slot.earlier = input.conversation;
      const serving = slot;
      serving.leases += 1;
      serving.cancelIdle?.();
      serving.cancelIdle = undefined;
      const handle = await serving.conversation.adapter.start(input, host).catch(async (error) => {
        await release(key, serving);
        throw error;
      });
      const settlement = handle
        .waitForSettlement()
        .then((result) => {
          if (seat && !serving.retired && slots.get(key) === serving) {
            if (
              result.outcome === 'succeeded' &&
              result.finalTextModelCallId &&
              serving.participantSession
            )
              sessions.saveParticipant(
                seat,
                agent.agentId,
                signature,
                serving.participantSession,
                input.runId,
              );
            else serving.retired = true;
          }
          return result;
        })
        .finally(async () => {
          try {
            serving.lastRunId = input.runId;
            const acpSessionId = serving.conversation.sessionId;
            if (sessionId && acpSessionId) sessions.served(sessionId, acpSessionId, input.runId);
          } finally {
            await release(key, serving);
          }
        });
      return { ...handle, waitForSettlement: () => settlement };
    },
  };

  return {
    admit,
    adapter,
    closeSession: (sessionId: string) => retire((key) => key.startsWith(`${sessionId}\0`)),
    retireAgent: (agentId: string) => retire((key) => key.endsWith(`\0${agentId}`)),
    close: async () => {
      shutdown = true;
      await Promise.all([...closing.values(), ...[...slots.keys()].map(close)]);
    },
  };
}
