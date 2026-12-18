import { z } from 'zod';
import { ExternalAgentConfig } from './acp-registry.ts';
import { ImageAttachments } from './attachments.ts';
import {
  ContentHash,
  HarnessBindingRef,
  HarnessResourceRef,
  MAX_SNAPSHOT_RESOURCES,
} from './harness.ts';
import { Identifier } from './ids.ts';
import { SkillRef } from './playbook.ts';
import { ReasoningPolicy } from './reasoning.ts';

export const ExecutionPurpose = z.enum(['main', 'inspect', 'check', 'review', 'advisor', 'reply']);
export type ExecutionPurpose = z.infer<typeof ExecutionPurpose>;
export const InputSource = z.enum([
  'run_input',
  'task_output',
  'explicit_version',
  'question_answer',
]);
export type InputSource = z.infer<typeof InputSource>;

export const ItemRef = z.strictObject({
  batchId: Identifier,
  index: z.int().min(1).max(4),
  total: z.int().min(1).max(4),
});
export type ItemRef = z.infer<typeof ItemRef>;

export const WorkTool = z.enum([
  'search',
  'read_document',
  'write_artifact',
  'list_files',
  'read_file',
  'read_batch',
  'code_graph',
  'recall',
  'write_file',
  'delete_file',
  'move_file',
  'run_command',
  'generate_image',
  'preview_file',
  'preview_app',
  'preview_action',
]);
export const FILE_TOOLS = [
  'list_files',
  'read_file',
  'write_file',
  'delete_file',
  'move_file',
] as const;
export type FileToolName = (typeof FILE_TOOLS)[number];
export type WorkTool = z.infer<typeof WorkTool>;

export const CollaborationTool = z.enum([
  'spawn_subagents',
  'await_tasks',
  'ask',
  'reply',
  'read_artifact',
  'submit_result',
  'ask_user',
  'update_plan',
  'advise',
]);
export type CollaborationTool = z.infer<typeof CollaborationTool>;

export const OutputContract = z.enum(['text', 'notes', 'draft', 'review']);
export type OutputContract = z.infer<typeof OutputContract>;

export const McpToolRef = z
  .strictObject({
    serverId: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_]+$/),
  })
  .refine((ref) => ref.name.startsWith(`mcp__${ref.serverId}__`), {
    message: 'MCP tool does not belong to this server',
    path: ['name'],
  });
export type McpToolRef = z.infer<typeof McpToolRef>;

export const AgentConfig = z.strictObject({
  externalAgentId: Identifier.optional(),
  externalAgentConfig: ExternalAgentConfig.optional(),
  name: z.string().min(1),
  prompt: z.string().min(1).max(20000),
  modelProfile: Identifier,
  reasoning: ReasoningPolicy.optional(),
  allowedWorkTools: z.array(WorkTool).max(WorkTool.options.length),
  webSourcesOnly: z.literal(true).optional(),
  imageProfile: Identifier.optional(),
  editingMode: z.enum(['pi', 'hashline', 'model']).optional(),
  allowedCollaborationTools: z.array(CollaborationTool).max(9),
  outputContract: OutputContract,
  harness: HarnessBindingRef.optional(),
  skills: z.array(SkillRef).max(64).optional(),
  mcpTools: z.array(McpToolRef).max(64).optional(),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

/** How often an advisor reviews and how many model requests one review may make. */
export const AdvisorReview = z.strictObject({
  interval: z.int().min(1),
  /** At most 64: the advisor worker's review frame takes no more (features/advisor.md). */
  maxRequestsPerReview: z.int().min(1).max(64),
});
export type AdvisorReview = z.infer<typeof AdvisorReview>;

export const DEFAULT_ADVISOR_REVIEW: AdvisorReview = { interval: 3, maxRequestsPerReview: 8 };

export const RunLimits = z.strictObject({
  maxDelegationDepth: z.int().min(1),
  maxModelConcurrency: z.int().min(1),
  maxSpawns: z.int().min(1),
  maxQuestions: z.int().min(0).max(6),
  questionTimeoutMs: z.int().min(1000).max(300000),
});
export type RunLimits = z.infer<typeof RunLimits>;

/** Starting limits from product contract §9; hard caps are enforced by the installation policy. */
export const DEFAULT_LIMITS: RunLimits = {
  maxDelegationDepth: 2,
  maxModelConcurrency: 6,
  maxSpawns: 12,
  maxQuestions: 6,
  questionTimeoutMs: 120000,
};

/** What a run works on: the brief and the completion criteria. */
export const RunInput = z.strictObject({
  images: ImageAttachments.optional(),
  taskScope: z.enum(['work', 'review_only']).optional(),
  verificationScope: z.enum(['targeted', 'release']).optional(),
  brief: z.string().min(1),
  criteria: z.array(z.string().min(1)).min(1).max(20),
});
export type RunInput = z.infer<typeof RunInput>;

/** A projection of owned inputs and effective capabilities, not another task state machine. */
export const TaskBrief = z.strictObject({
  version: z.literal(1),
  inputHash: ContentHash,
  criteriaVersionId: Identifier,
  assignment: z.enum(['main', 'delegated', 'question', 'advisor']),
  outputContract: OutputContract,
  taskScope: z.enum(['work', 'review_only']),
  verificationScope: z.enum(['targeted', 'release']),
  canModifyFiles: z.boolean(),
  limits: RunLimits,
  sourceRefs: z
    .array(z.strictObject({ name: z.string().min(1), artifactVersionId: Identifier.nullable() }))
    .max(1000),
  resources: z.array(HarnessResourceRef).max(MAX_SNAPSHOT_RESOURCES),
});
export type TaskBrief = z.infer<typeof TaskBrief>;
