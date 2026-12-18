import {
  type AgentConfig,
  type CreateRunRequest,
  DEFAULT_LIMITS,
  FILE_TOOLS,
  type HarnessBindingRef,
  type PlaybookSnapshot,
  type StartRunRequest,
  WEB_RESEARCH_TOOLS,
  type WorkTool,
} from '@corral/contracts';
import { ADVISOR_COLLABORATION_TOOLS, ADVISOR_WORK_TOOLS } from './advisor/tools.ts';

export type SessionFiles =
  | { mode: 'copy' }
  | { mode: 'direct' }
  | { mode: 'none'; reason: 'unlinked' | 'missing' };

export interface SessionAdvisorChoice {
  modelProfile: string;
}

export interface RunPreparation {
  workspace?: SessionFiles;
  commandTools?: boolean;
  criteria?: readonly string[];
  playbook?: PlaybookSnapshot;
  advisor?: SessionAdvisorChoice | null;
  harness?: HarnessBindingRef;
  requestHash?: string;
  aside?: true;
  evaluation?: true;
  webSearch?: boolean;
}

export const SESSION_ADVISOR_NAME = 'Advisor';
export const SESSION_ADVISOR_PROMPT = [
  "Watch the assistant's work and advise it only when something would make the result wrong.",
  'Look for a departure from the request, mistaken assumptions, and unverified claims.',
  'Explain only what would change the outcome. Omit style preferences and empty encouragement.',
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

export function mainAgent(request: CreateRunRequest, context: RunPreparation = {}): AgentConfig {
  const { choice, mode } = request;
  const external = choice.externalAgent;
  const workspace = context.workspace ?? { mode: 'none', reason: 'unlinked' };
  const commands = context.commandTools ?? mode === 'live';
  const allowedWorkTools: WorkTool[] = [];
  const canEdit = request.taskScope !== 'review_only';
  const harness = context.harness ?? request.harness;
  if (workspace.mode !== 'none') {
    if (workspace.mode === 'copy' && canEdit) allowedWorkTools.push(...FILE_TOOLS);
    else allowedWorkTools.push('list_files', 'read_file');
    if (commands && workspace.mode === 'copy') allowedWorkTools.push('preview_file');
    if (commands && canEdit) {
      allowedWorkTools.push('run_command');
      if (workspace.mode === 'copy') allowedWorkTools.push('preview_app', 'preview_action');
    }
  }
  if (request.imageProfile && !external && canEdit) allowedWorkTools.push('generate_image');
  const web = !external && mode === 'live' && context.webSearch;
  if (web) allowedWorkTools.push(...WEB_RESEARCH_TOOLS);
  const investigate = !external && context.playbook?.content.parallelInvestigation;
  const prompt = [
    "Answer the person's latest request directly and completely, using earlier messages as context.",
    'State routine assumptions. Keep exact evidence references. Report failures and any unverified work.',
    ...(!external
      ? [
          'Use tools as needed. Ask the person only for decisions that materially change the work.',
          workspaceNote(workspace),
        ]
      : []),
    ...(investigate
      ? [
          'You may delegate up to two independent read-only investigations. Give each a self-contained task, read their results, and integrate the answer and edits yourself.',
        ]
      : []),
  ].join(' ');
  const skills = context.playbook?.content.skills;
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
    ...(!external && skills?.length ? { skills } : {}),
    ...(web ? { webSourcesOnly: true } : {}),
    allowedWorkTools,
    allowedCollaborationTools: external
      ? []
      : [
          'read_artifact',
          'ask_user',
          'update_plan',
          ...(investigate ? (['spawn_subagents', 'await_tasks', 'reply'] as const) : []),
        ],
    outputContract: 'text',
  };
}

export function investigationAgent(main: AgentConfig): AgentConfig {
  return {
    name: 'Investigator',
    prompt:
      'Investigate the assigned question with read-only tools. Return findings and supporting evidence to the parent. Ask the parent for missing context if needed.',
    modelProfile: main.modelProfile,
    ...(main.reasoning ? { reasoning: main.reasoning } : {}),
    allowedWorkTools: main.allowedWorkTools.filter((tool) => ADVISOR_WORK_TOOLS.includes(tool)),
    allowedCollaborationTools: ['read_artifact', 'ask'],
    outputContract: 'text',
  };
}

function sessionAdvisor(main: AgentConfig, choice: SessionAdvisorChoice): AgentConfig {
  return {
    name: SESSION_ADVISOR_NAME,
    prompt: SESSION_ADVISOR_PROMPT,
    modelProfile: choice.modelProfile,
    allowedWorkTools: main.allowedWorkTools.filter((tool) => ADVISOR_WORK_TOOLS.includes(tool)),
    allowedCollaborationTools: [...ADVISOR_COLLABORATION_TOOLS],
    outputContract: 'notes',
  };
}

export function buildRunRequest(
  request: CreateRunRequest,
  context: RunPreparation = {},
): StartRunRequest {
  const { schemaVersion, commandId, sessionId, brief, conversation, references, ...options } =
    request;
  const main = mainAgent(request, context);
  const { playbook, advisor, requestHash } = context;
  const criteria = context.criteria?.length
    ? [...context.criteria]
    : (request.goal?.criteria ?? ['Do what the request asks.']);
  return {
    schemaVersion,
    commandId,
    ...(sessionId ? { sessionId } : {}),
    mode: options.mode,
    options,
    input: {
      brief,
      criteria,
      ...(options.taskScope ? { taskScope: options.taskScope } : {}),
      ...(options.verificationScope ? { verificationScope: options.verificationScope } : {}),
    },
    main,
    limits: { ...DEFAULT_LIMITS },
    ...(advisor ? { advisor: sessionAdvisor(main, advisor) } : {}),
    ...(playbook ? { playbook } : {}),
    ...(options.reviewer && playbook?.content.independentReview
      ? { reviewer: options.reviewer }
      : {}),
    ...(requestHash ? { requestHash } : {}),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(options.startFrom ? { startFrom: options.startFrom } : {}),
    ...(conversation ? { conversation } : {}),
    ...(references?.length ? { references } : {}),
    ...(context.aside ? { aside: true } : {}),
    ...(context.evaluation ? { evaluation: true } : {}),
  };
}
