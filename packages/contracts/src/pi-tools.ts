import {
  type AgentConfig,
  type CollaborationTool,
  FILE_TOOLS,
  type WorkTool,
} from './definition.ts';
import type { AgentStartInput } from './ports.ts';

type ReportTool = 'report_claims' | 'show_screens';
type BrokerTool = WorkTool | CollaborationTool | ReportTool | 'read_hashline' | 'edit_hashline';
type PiTool = BrokerTool | 'read' | 'write' | 'edit' | 'run_check' | 'lsp_query';

export const isReportTool = (name: string): name is ReportTool =>
  name === 'report_claims' || name === 'show_screens';

export function reportToolOffers(tools: readonly { name: string }[]) {
  return {
    ...(tools.some(({ name }) => name === 'report_claims')
      ? { claimReportOffered: true as const }
      : {}),
    ...(tools.some(({ name }) => name === 'show_screens')
      ? { screenReportOffered: true as const }
      : {}),
  };
}

export const WEB_RESEARCH_TOOLS = ['search', 'read_document'] as const;
export const isWebTool = (name: string) => name === 'search' || name === 'read_document';

export const isAssistant = (agent: Pick<AgentConfig, 'allowedWorkTools'>) =>
  agent.allowedWorkTools.includes('workspace_status');

function canModify(input: AgentStartInput) {
  return input.purpose === 'main' && input.taskBrief?.taskScope !== 'review_only';
}

function agentTools(input: AgentStartInput): BrokerTool[] {
  const { agent, assignment } = input;
  const may = (tool: string) =>
    (agent.allowedCollaborationTools as readonly string[]).includes(tool);
  if (input.meeting)
    return agent.allowedWorkTools.filter(
      (name) =>
        name === 'list_files' || name === 'read_file' || (agent.webSourcesOnly && isWebTool(name)),
    );
  if (isAssistant(agent)) return input.sessionId ? ['workspace_status', 'propose'] : [];
  const tools: BrokerTool[] = [];
  if (input.sessionId && assignment.kind !== 'advisor' && !agent.externalAgentId)
    for (const name of ['recall', 'ci_logs'] as const)
      if (agent.allowedWorkTools.includes(name)) tools.push(name);
  if (!agent.webSourcesOnly || !input.harness?.allowedTools.includes('load_tools'))
    for (const name of WEB_RESEARCH_TOOLS)
      if (agent.allowedWorkTools.includes(name)) tools.push(name);
  const writable = canModify(input);
  if (
    agent.allowedWorkTools.includes('preview_file') &&
    agent.allowedWorkTools.includes('read_file')
  )
    tools.push('preview_file');
  if (input.harness?.policy === 'trusted-native' && writable) {
    if (agent.allowedWorkTools.includes('preview_app')) tools.push('preview_app');
    if (agent.allowedWorkTools.includes('preview_action')) tools.push('preview_action');
  }
  if (agent.allowedWorkTools.includes('generate_image') && agent.imageProfile && writable)
    tools.push('generate_image');
  for (const file of FILE_TOOLS) {
    if (!writable && file !== 'list_files' && file !== 'read_file') continue;
    if (agent.allowedWorkTools.includes(file)) tools.push(file);
  }
  if (
    agent.allowedWorkTools.includes('read_batch') &&
    (agent.allowedWorkTools.includes('read_file') || agent.allowedWorkTools.includes('list_files'))
  )
    tools.push('read_batch');
  if (
    agent.allowedWorkTools.includes('code_graph') &&
    agent.allowedWorkTools.includes('read_file') &&
    (!input.harness || input.harness.allowedTools.includes('read_file'))
  )
    tools.push('code_graph');
  if (
    agent.allowedWorkTools.includes('run_command') &&
    input.harness?.policy === 'trusted-native' &&
    writable
  )
    tools.push('run_command');
  if (agent.editingMode === 'hashline' && agent.allowedWorkTools.includes('read_file')) {
    tools.push('read_hashline');
    if (agent.allowedWorkTools.includes('write_file') && writable) tools.push('edit_hashline');
  }
  if (assignment.kind !== 'advisor') {
    tools.push('report_claims');
    if (input.screenProposals) tools.push('show_screens');
  }
  if (
    !input.meeting &&
    (input.purpose === 'main' || input.purpose === 'inspect') &&
    may('ask_advisor')
  )
    tools.push('ask_advisor');
  if (may('update_plan')) tools.push('update_plan');
  if (may('ask_user')) tools.push('ask_user');
  if (may('read_artifact')) tools.push('read_artifact');
  if (input.purpose === 'main' && input.canDelegate) {
    if (may('spawn_subagents')) tools.push('spawn_subagents');
    if (may('await_tasks')) tools.push('await_tasks');
  }
  if (may('ask') && input.canAskParent) tools.push('ask');
  if (may('reply') && (assignment.kind === 'question' || input.canDelegate)) tools.push('reply');
  return tools;
}

export function piExecutionTools(input: AgentStartInput): PiTool[] {
  const { agent, harness } = input;
  const offered = agentTools(input);
  if (!harness || input.meeting) return offered;
  const may = (name: string) => harness.allowedTools.includes(name);
  const tools: PiTool[] = offered.filter((name) => isReportTool(name) || may(name));
  const reads = agent.allowedWorkTools.includes('read_file');
  if (may('read') && (reads || harness.resources.some((resource) => resource.kind === 'skill')))
    tools.push('read');
  if (
    canModify(input) &&
    agent.editingMode !== 'hashline' &&
    agent.allowedWorkTools.includes('write_file')
  ) {
    if (may('write')) tools.push('write');
    if (reads && may('edit')) tools.push('edit');
  }
  if (input.purpose === 'main' && may('run_check') && harness.projectTools?.checkIds.length)
    tools.push('run_check');
  if (may('lsp_query') && reads && harness.projectTools?.lspServerIds.length)
    tools.push('lsp_query');
  return tools;
}

type PiExecution = {
  agent: { webSourcesOnly?: boolean };
  assignment: { kind: string };
  harness?: { permissionPolicies?: readonly unknown[]; allowedTools?: readonly string[] };
  meeting?: AgentStartInput['meeting'];
};

export function usesOnDemandTools(start: PiExecution) {
  return (
    !start.meeting &&
    (start.assignment.kind === 'main' || start.assignment.kind === 'delegated') &&
    !start.harness?.permissionPolicies?.length &&
    !start.harness?.allowedTools?.includes('load_tools')
  );
}

export function deferredPiTools(start: PiExecution & { tools: readonly string[] }): string[] {
  if (!usesOnDemandTools(start) || start.tools.length <= 2)
    return start.agent.webSourcesOnly ? start.tools.filter(isWebTool).sort() : [];
  const primary = ['run_command', 'read_file', 'read', 'list_files'].find((name) =>
    start.tools.includes(name),
  );
  return start.tools
    .filter(
      (name) =>
        name !== primary &&
        name !== 'show_screens' &&
        name !== 'update_plan' &&
        name !== 'ask_advisor',
    )
    .sort();
}
