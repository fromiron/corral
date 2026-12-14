import type { AgentAdapter, AgentHost, DecisionCancellation } from '@corral/contracts';
import { FALLBACK_OUTPUT_TOKENS, type MeetingNotesRequest, type ReserveNote } from '@corral/core';

export async function acpMeetingNotes(
  adapter: AgentAdapter,
  request: MeetingNotesRequest,
  signal: DecisionCancellation,
  reserve: ReserveNote,
) {
  const { externalAgent, modelProfile, roundId, sessionId } = request;
  if (!externalAgent || request.mode !== 'live' || signal.aborted) return null;
  const id = `meeting_notes_${roundId}`;
  const unavailable = async () => {
    throw new Error('Tools are unavailable for meeting notes');
  };
  const budget: { release?: () => void } = {};
  let text: string | null = null;
  let usedTools = false;
  const host: AgentHost = {
    answerExternalPermission: async () => ({ outcome: 'cancelled' }),
    invokeTool: unavailable,
    executeTool: unavailable,
    authorizeTool: unavailable,
    reportExternalTool: async () => {
      usedTools = true;
    },
    prepareModelRequest: async () => {
      if (signal.aborted || budget.release) throw new Error('Meeting notes cancelled');
      const release = reserve();
      if (!release) throw new Error('Meeting notes budget unavailable');
      budget.release = release;
      return {
        modelCallId: id,
        contextSnapshotId: id,
        profile: modelProfile,
        maxOutputTokens: FALLBACK_OUTPUT_TOKENS,
        directives: [],
      };
    },
    streamText() {},
    observe: async (reply) => {
      if (reply.modelCallId === id && !reply.interrupted && !reply.failed) text = reply.text;
    },
  };
  let off: (() => void) | undefined;
  try {
    const handle = await adapter.start(
      {
        sessionId,
        meeting: { sessionId, roundId, participantId: 'secretary' },
        runId: id,
        executionId: id,
        taskId: id,
        nodeId: 'notes',
        attemptNo: 1,
        role: {
          id: 'secretary',
          name: 'Secretary',
          modelProfile,
          externalAgentId: externalAgent.agentId,
          ...(externalAgent.config ? { externalAgentConfig: externalAgent.config } : {}),
          prompt: request.systemPrompt + '\nUse only the supplied record. Do not use tools.',
          allowedWorkTools: [],
          allowedCollaborationTools: [],
          outputContract: 'text',
        },
        modelProfile,
        model: { profile: modelProfile, provider: null, modelId: null, auth: 'mock' },
        mode: 'live',
        depth: 0,
        round: null,
        criteriaVersionId: id,
        assignment: { kind: 'scheduled' },
        capabilities: { delegateTo: [], askTo: [] },
        inputs: [
          { kind: 'run_input', name: 'Meeting', artifactVersionId: null, text: request.content },
        ],
      },
      host,
    );
    const cancel = () => {
      void handle.cancel('meeting_notes_cancelled').catch(() => {});
    };
    off = signal.onCancel(cancel);
    if (signal.aborted) cancel();
    const result = await handle.waitForSettlement();
    if (signal.aborted) return null;
    if (usedTools || result.outcome !== 'succeeded' || result.finalTextModelCallId !== id || !text)
      throw new Error('ACP meeting notes failed');
    return text;
  } finally {
    off?.();
    budget.release?.();
  }
}
