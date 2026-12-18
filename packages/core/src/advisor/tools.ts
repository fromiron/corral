import type { AgentConfig, CollaborationTool, WorkTool } from '@corral/contracts';

export const ADVISOR_WORK_TOOLS: readonly WorkTool[] = [
  'search',
  'read_document',
  'list_files',
  'read_file',
];
export const ADVISOR_COLLABORATION_TOOLS: readonly CollaborationTool[] = [
  'read_artifact',
  'advise',
];

/** Whether an advisor's execution may use this tool at all; the arguments are checked after. */
export function advisorMayUse(agent: AgentConfig, tool: string): boolean {
  return (
    (ADVISOR_COLLABORATION_TOOLS as readonly string[]).includes(tool) ||
    ((ADVISOR_WORK_TOOLS as readonly string[]).includes(tool) &&
      (agent.allowedWorkTools as readonly string[]).includes(tool))
  );
}
