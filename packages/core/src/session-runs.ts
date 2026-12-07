import { type CorralDefinition, DEFAULT_LIMITS } from '@corral/contracts';

// Runs a work session starts. A follow-up uses the session's team with the person's
// words as the brief; a question about a result is a run of its own: one agent with no tools
// that answers with its reply, on the model profile the team's first role uses.

const EXPLAIN_PROMPT = [
  'You answer a question about an earlier result of this work session.',
  'The result is in the brief. Explain from it; do not redo the work or invent new findings.',
  'If the result does not answer the question, say so plainly and say what is missing.',
].join(' ');

const ASIDE_PROMPT = [
  'You answer a side question about this work session.',
  'The earlier turns of the conversation come before the question. Answer from them only;',
  'you cannot run tools, read files or change anything. If the turns do not answer the',
  'question, say so plainly and say what is missing.',
].join(' ');

export const ASIDE_DEFINITION_PREFIX = 'aside_';
export const isAsideRun = (run: { corralId: string }) =>
  run.corralId.startsWith(ASIDE_DEFINITION_PREFIX);

export function asideDefinition(input: {
  sessionId: string;
  question: string;
  modelProfile: string;
}): CorralDefinition {
  const explain = explainDefinition({ ...input, id: 'explain' });
  return {
    ...explain,
    id: `${ASIDE_DEFINITION_PREFIX}${input.sessionId.replace(/^session_/, '')}`,
    name: 'Side question',
    input: {
      brief: input.question,
      criteria: ['Answer from the earlier turns only, and say what they do not cover.'],
    },
    roles: explain.roles.map((role) => ({ ...role, prompt: ASIDE_PROMPT })),
  };
}

export function explainDefinition(input: {
  id: string;
  question: string;
  modelProfile: string;
}): CorralDefinition {
  return {
    schemaVersion: '0.1',
    id: input.id,
    name: 'Question about a result',
    entryNodeId: 'explainer',
    input: {
      brief: input.question,
      criteria: ['Answer from the given result only, and say what it does not cover.'],
    },
    roles: [
      {
        id: 'explainer_role',
        name: 'Explainer',
        prompt: EXPLAIN_PROMPT,
        modelProfile: input.modelProfile,
        // no tools; the explainer's reply is its answer, so it cannot loop on rewrites.
        allowedWorkTools: [],
        allowedCollaborationTools: [],
        outputContract: 'text',
        answer: 'final_reply',
      },
    ],
    nodes: [
      {
        id: 'explainer',
        type: 'agent',
        label: 'Explainer',
        roleId: 'explainer_role',
        invocation: 'scheduled',
        inputBindings: [{ kind: 'run_input', name: 'brief' }],
        outputName: 'answer',
      },
      {
        id: 'output',
        type: 'output',
        label: 'Output',
        inputBindings: [{ kind: 'task_output', name: 'final', sourceNodeId: 'explainer' }],
        requireApproval: false,
      },
    ],
    controlEdges: [
      { id: 'e1', source: 'explainer', sourcePort: 'out', target: 'output', targetPort: 'in' },
    ],
    capabilityLinks: [],
    limits: DEFAULT_LIMITS,
  };
}
