import {
  type AgentConfig,
  type CreateRunRequest,
  DEFAULT_LIMITS,
  FILE_TOOLS,
  type HarnessBindingRef,
  type StartRunRequest,
  type ToolEvalGroup,
  WEB_RESEARCH_TOOLS,
  type WorkTool,
} from '@corral/contracts';
import { ADVISOR_COLLABORATION_TOOLS, ADVISOR_WORK_TOOLS } from './advisor/tools.ts';
import { type AssistantVoice, assistantAgent } from './assistant.ts';
import type { SessionAdvisor } from './repository/index.ts';

export type SessionFiles =
  { mode: 'copy' } | { mode: 'direct' } | { mode: 'none'; reason: 'unlinked' | 'missing' };

export type SessionAdvisorChoice = SessionAdvisor;

export interface RunPreparation {
  assistant?: AssistantVoice | null;
  workspace?: SessionFiles;
  commandTools?: boolean;
  criteria?: readonly string[];
  advisor?: SessionAdvisorChoice | null;
  harness?: HarnessBindingRef;
  requestHash?: string;
  aside?: true;
  evaluation?: true;
  toolGroup?: ToolEvalGroup;
  webSearch?: boolean;
  ciLogs?: boolean;
}

export const SESSION_ADVISOR_NAME = 'Advisor';
export const SESSION_ADVISOR_PROMPT = [
  'You are an advisor answering one question from the working agent. Give direct guidance with the evidence or tradeoff that matters.',
  'Work from the supplied question and authorized reads. Identify uncertainty explicitly and answer in the language of the question.',
].join('\n');

const ACP_CHANGE_DIAGRAM = [
  'You may append one diagram to this reply if it clarifies a flow or architecture change. Without exact changed Git lines, use prose only.',
  '```corral-visual',
  '{"kind":"diagram_diff","view":"flow","title":"…","nodes":[{"nodeId":"a","change":"changed","beforeLabel":"…","label":"…"}],"edges":[],"fileBindings":[{"nodeId":"a","path":"<repo-relative path>","side":"head","line":1}],"provenance":{"kind":"agent_summary"}}',
  '```',
  'Use added, removed, changed or unchanged for node and edge change. Cite 1-based lines on base for deletions and head for additions. Edges use from and to node IDs.',
].join('\n');

function workspaceNote(workspace: SessionFiles): string {
  if (workspace.mode === 'copy')
    return "You work in this session's working copy. Read files before relying on or changing them.";
  if (workspace.mode === 'direct')
    return 'You work directly in the project source folder. Files can be listed, read and searched. Commands run in that folder. File tools do not change files.';
  return workspace.reason === 'unlinked'
    ? 'There are no file or command tools because this project has no linked folder. The person can link a folder in project settings.'
    : 'There are no file or command tools because the linked folder is unavailable. The person can check the folder link in project settings.';
}

export function requestMode(text: string): 'plan' | 'persistent' | null {
  const command = /^\/(plan|persistent)\s+\S/u.exec(text.trim())?.[1];
  return command === 'plan' || command === 'persistent' ? command : null;
}

export function mainAgent(request: CreateRunRequest, context: RunPreparation = {}): AgentConfig {
  if (context.assistant) return assistantAgent(request, context.assistant);
  const { choice, mode } = request;
  const external = choice.externalAgent;
  const workspace = context.workspace ?? { mode: 'none', reason: 'unlinked' };
  const commands = context.commandTools ?? mode === 'live';
  const allowedWorkTools: WorkTool[] = [];
  const canEdit = request.taskScope !== 'review_only';
  const harness = context.harness ?? request.harness;
  if (workspace.mode !== 'none') {
    if (workspace.mode === 'copy' && canEdit) {
      allowedWorkTools.push(...FILE_TOOLS);
      if (context.evaluation && !external && !context.aside) {
        const group = context.toolGroup;
        if (group === 'read_batch' || group === 'both') allowedWorkTools.push('read_batch');
        if (group === 'code_graph' || group === 'both') allowedWorkTools.push('code_graph');
      }
    } else allowedWorkTools.push('list_files', 'read_file');
    if (commands && workspace.mode === 'copy') allowedWorkTools.push('preview_file');
    if (commands && canEdit) {
      allowedWorkTools.push('run_command');
      if (workspace.mode === 'copy') allowedWorkTools.push('preview_app', 'preview_action');
    }
  }
  if (context.ciLogs && !external && !context.aside) allowedWorkTools.push('ci_logs');
  if (request.imageProfile && !external && canEdit) allowedWorkTools.push('generate_image');
  const web = !external && mode === 'live' && context.webSearch;
  if (web) allowedWorkTools.push(...WEB_RESEARCH_TOOLS);
  const investigate = !external && !context.aside && canEdit;
  const instruction = requestMode(request.brief);
  const prompt = [
    "Answer the person's latest request directly and completely, using earlier messages as context.",
    'State routine assumptions. Keep exact evidence references. Report failures and any unverified work.',
    'Match your effort to the request. For self-contained questions, give the answer directly. For longer work, briefly share what you will do next when a finding changes the plan.',
    ...(instruction === 'plan'
      ? [
          'The person asks you to propose a plan only. Investigate as needed, describe the approach and validation, then wait for a follow-up before making changes.',
        ]
      : instruction === 'persistent'
        ? [
            'Persist through implementation, verification and corrections until the requested result is ready, the person stops you or a concrete blocker requires their input.',
          ]
        : []),
    ...(external
      ? [
          'When distinct steps are worth following, keep a short live plan in the language of the request using your native task list if available, or a brief progress update.',
        ]
      : []),
    ...(!external
      ? [
          'Use tools as needed. Ask the person only for decisions that materially change the work.',
          workspaceNote(workspace),
        ]
      : []),
    ...(workspace.mode === 'copy' &&
    canEdit &&
    instruction !== 'plan' &&
    !context.aside &&
    !context.evaluation
      ? [
          'After editing, start with one short sentence about what changed and another about its visible effect if known. Flag failures, risks and decisions up front.',
          external
            ? ACP_CHANGE_DIAGRAM
            : 'If corral-visual-blocks is available, you may use it for one diagram_diff in a corral-visual fence when it clarifies a flow or dependency change tied to exact changed Git lines. Otherwise use prose.',
        ]
      : []),
    ...(context.advisor
      ? [
          'If you are blocked or need a second opinion, call ask_advisor with one self-contained question and the relevant facts. Evaluate its answer yourself. Routine turns and completion need no consultation.',
        ]
      : []),
    ...(investigate
      ? [
          'If independent investigations benefit from running in parallel, delegate the research and integrate the findings yourself.',
        ]
      : []),
  ].join(' ');
  return {
    name: 'Assistant',
    prompt,
    modelProfile: choice.modelProfile,
    ...(choice.reasoning ? { reasoning: choice.reasoning } : {}),
    ...(external
      ? {
          externalAgentId: external.agentId,
          ...(request.mcpTools?.length ? { mcpTools: request.mcpTools } : {}),
          ...(external.config ? { externalAgentConfig: external.config } : {}),
        }
      : {}),
    ...(!external && harness ? { harness } : {}),
    ...(request.imageProfile && !external && canEdit ? { imageProfile: request.imageProfile } : {}),
    ...(request.editingMode && !external && canEdit ? { editingMode: request.editingMode } : {}),
    ...(web ? { webSourcesOnly: true } : {}),
    allowedWorkTools,
    allowedCollaborationTools: [
      ...(context.advisor ? (['ask_advisor'] as const) : []),
      ...(external
        ? []
        : ([
            'read_artifact',
            'ask_user',
            'update_plan',
            ...(investigate ? (['spawn_subagents', 'await_tasks', 'reply'] as const) : []),
          ] as const)),
    ],
    outputContract: 'text',
  };
}

export function investigationAgent(main: AgentConfig): AgentConfig {
  return {
    name: 'Investigator',
    prompt:
      'Investigate the assigned question with read-only tools. Return findings and supporting evidence to the parent. Ask the parent for missing context if needed.' +
      (main.allowedCollaborationTools.includes('ask_advisor')
        ? ' If blocked or in need of a second opinion, use ask_advisor with a self-contained question.'
        : ''),
    modelProfile: main.modelProfile,
    ...(main.reasoning ? { reasoning: main.reasoning } : {}),
    allowedWorkTools: main.allowedWorkTools.filter((tool) => ADVISOR_WORK_TOOLS.includes(tool)),
    allowedCollaborationTools: [
      'read_artifact',
      'ask',
      ...(main.allowedCollaborationTools.includes('ask_advisor') ? (['ask_advisor'] as const) : []),
    ],
    outputContract: 'text',
  };
}

function sessionAdvisor(main: AgentConfig, choice: SessionAdvisorChoice): AgentConfig {
  return {
    name: SESSION_ADVISOR_NAME,
    prompt: SESSION_ADVISOR_PROMPT,
    modelProfile: choice.modelProfile,
    ...(choice.reasoning ? { reasoning: choice.reasoning } : {}),
    allowedWorkTools: main.allowedWorkTools.filter((tool) => ADVISOR_WORK_TOOLS.includes(tool)),
    allowedCollaborationTools: [...ADVISOR_COLLABORATION_TOOLS],
    outputContract: 'text',
  };
}

export function buildRunRequest(
  request: CreateRunRequest,
  context: RunPreparation = {},
): StartRunRequest {
  const { schemaVersion, commandId, sessionId, brief, conversation, references, ...options } =
    request;
  const main = mainAgent(request, context);
  const { advisor, requestHash } = context;
  const criteria = context.criteria?.length ? [...context.criteria] : request.goal?.criteria;
  return {
    schemaVersion,
    commandId,
    ...(sessionId ? { sessionId } : {}),
    mode: options.mode,
    options,
    input: {
      brief,
      criteria: criteria ?? ['Do what the request asks.'],
      ...(!criteria ? { defaultCriteria: true as const } : {}),
      ...(options.taskScope ? { taskScope: options.taskScope } : {}),
      ...(options.verificationScope ? { verificationScope: options.verificationScope } : {}),
    },
    main,
    limits: { ...DEFAULT_LIMITS },
    ...(advisor ? { advisor: sessionAdvisor(main, advisor) } : {}),
    ...(options.reviewer ? { reviewer: options.reviewer } : {}),
    ...(requestHash ? { requestHash } : {}),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(options.startFrom ? { startFrom: options.startFrom } : {}),
    ...(conversation ? { conversation } : {}),
    ...(references?.length ? { references } : {}),
    ...(context.aside ? { aside: true } : {}),
    ...(context.evaluation ? { evaluation: true } : {}),
  };
}
