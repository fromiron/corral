import { type CollaborationTool, FILE_TOOLS, type WorkTool } from './definition.ts';
import type { AgentStartInput } from './ports.ts';

type BrokerTool =
  | WorkTool
  | CollaborationTool
  | 'report_claims'
  | 'read_hashline'
  | 'edit_hashline';
type PiTool = BrokerTool | 'read' | 'write' | 'edit' | 'run_check' | 'lsp_query';

export const WEB_RESEARCH_TOOLS = ['search', 'read_document'] as const;
export const isWebTool = (name: string) => name === 'search' || name === 'read_document';

function roleTools(input: AgentStartInput): BrokerTool[] {
  const { role, capabilities, assignment } = input;
  const may = (tool: string) =>
    (role.allowedCollaborationTools as readonly string[]).includes(tool);
  if (input.meeting)
    return role.allowedWorkTools.filter(
      (name) =>
        name === 'list_files' || name === 'read_file' || (role.webSourcesOnly && isWebTool(name)),
    );
  const tools: BrokerTool[] = [];
  if (
    input.sessionId &&
    assignment.kind !== 'advisor' &&
    !role.externalAgentId &&
    role.allowedWorkTools.includes('recall')
  )
    tools.push('recall');
  if (!role.webSourcesOnly || !input.harness?.allowedTools.includes('load_tools'))
    for (const name of WEB_RESEARCH_TOOLS)
      if (role.allowedWorkTools.includes(name)) tools.push(name);
  const replies = role.answer === 'final_reply';
  if (role.allowedWorkTools.includes('write_artifact') && !replies) tools.push('write_artifact');
  if (role.allowedWorkTools.includes('preview_file') && role.allowedWorkTools.includes('read_file'))
    tools.push('preview_file');
  if (input.harness?.policy === 'trusted-native' && input.taskBrief?.taskScope !== 'review_only') {
    if (role.allowedWorkTools.includes('preview_app')) tools.push('preview_app');
    if (role.allowedWorkTools.includes('preview_action')) tools.push('preview_action');
  }
  if (
    role.allowedWorkTools.includes('generate_image') &&
    role.imageProfile &&
    input.taskBrief?.taskScope !== 'review_only'
  )
    tools.push('generate_image');
  for (const file of FILE_TOOLS) if (role.allowedWorkTools.includes(file)) tools.push(file);
  if (
    role.allowedWorkTools.includes('read_batch') &&
    (role.allowedWorkTools.includes('read_file') || role.allowedWorkTools.includes('list_files'))
  )
    tools.push('read_batch');
  if (
    role.allowedWorkTools.includes('code_graph') &&
    role.allowedWorkTools.includes('read_file') &&
    (!input.harness || input.harness.allowedTools.includes('read_file'))
  )
    tools.push('code_graph');
  if (
    role.allowedWorkTools.includes('run_command') &&
    input.harness?.policy === 'trusted-native' &&
    input.taskBrief?.taskScope !== 'review_only'
  )
    tools.push('run_command');
  if (role.editingMode === 'hashline' && role.allowedWorkTools.includes('read_file')) {
    tools.push('read_hashline');
    if (
      role.allowedWorkTools.includes('write_file') &&
      input.taskBrief?.taskScope !== 'review_only'
    )
      tools.push('edit_hashline');
  }
  if (assignment.kind !== 'advisor') tools.push('report_claims');
  if (may('update_plan')) tools.push('update_plan');
  if (may('ask_user')) tools.push('ask_user');
  if (may('read_artifact')) tools.push('read_artifact');
  if (may('spawn_subagents') && capabilities.delegateTo.length > 0) tools.push('spawn_subagents');
  if (may('await_tasks') && capabilities.delegateTo.length > 0) tools.push('await_tasks');
  if (may('ask') && capabilities.askTo.length > 0) tools.push('ask');
  if (may('reply') && (assignment.kind === 'question' || capabilities.replyToChildren))
    tools.push('reply');
  if (may('submit_result') && assignment.kind !== 'question' && !replies)
    tools.push('submit_result');
  return tools;
}

export function piExecutionTools(input: AgentStartInput): PiTool[] {
  const { role, harness } = input;
  const offered = roleTools(input);
  if (!harness || input.meeting) return offered;
  const may = (name: string) => harness.allowedTools.includes(name);
  const tools: PiTool[] = offered.filter((name) => name === 'report_claims' || may(name));
  const reads = role.allowedWorkTools.includes('read_file');
  if (may('read') && (reads || harness.resources.some((resource) => resource.kind === 'skill')))
    tools.push('read');
  if (role.editingMode !== 'hashline' && role.allowedWorkTools.includes('write_file')) {
    if (may('write')) tools.push('write');
    if (reads && may('edit')) tools.push('edit');
  }
  if (may('run_check') && harness.projectTools?.checkIds.length) tools.push('run_check');
  if (may('lsp_query') && reads && harness.projectTools?.lspServerIds.length)
    tools.push('lsp_query');
  return tools;
}

type PiExecution = {
  role: { answer?: string; webSourcesOnly?: boolean };
  assignment: { kind: string };
  harness?: { permissionPolicies?: readonly unknown[]; allowedTools?: readonly string[] };
  meeting?: AgentStartInput['meeting'];
};

export function usesOnDemandTools(start: PiExecution) {
  return (
    !start.meeting &&
    start.role.answer === 'final_reply' &&
    (start.assignment.kind === 'scheduled' || start.assignment.kind === 'delegated') &&
    !start.harness?.permissionPolicies?.length &&
    !start.harness?.allowedTools?.includes('load_tools')
  );
}

export function deferredPiTools(start: PiExecution & { tools: readonly string[] }): string[] {
  if (!usesOnDemandTools(start) || start.tools.length <= 2)
    return start.role.webSourcesOnly ? start.tools.filter(isWebTool).sort() : [];
  const primary = ['run_command', 'read_file', 'read', 'list_files'].find((name) =>
    start.tools.includes(name),
  );
  return start.tools.filter((name) => name !== primary).sort();
}
