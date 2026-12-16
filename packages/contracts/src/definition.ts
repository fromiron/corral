import { z } from 'zod';
import { ExternalAgentConfig } from './acp-registry.ts';
import { ImageAttachments } from './attachments.ts';
import {
  ContentHash,
  HarnessBindingRef,
  HarnessResourceRef,
  MAX_SNAPSHOT_RESOURCES,
  ResourcePath,
} from './harness.ts';
import { Identifier, SchemaVersion } from './ids.ts';
import { ReasoningLevel, ReasoningPolicy } from './reasoning.ts';
import { ReviewRecipeRevision } from './review-recipe.ts';

// Canonical definition of a Corral. Where nodes are drawn is derived from it, never stored.

export const InputBindingKind = z.enum([
  'run_input',
  'task_output',
  'previous_iteration_output',
  'explicit_version',
  'question_answer',
]);
export type InputBindingKind = z.infer<typeof InputBindingKind>;

export const InputBinding = z.strictObject({
  kind: InputBindingKind,
  name: z.string().min(1),
  sourceNodeId: Identifier.optional(),
  artifactVersionId: Identifier.optional(),
  optional: z.boolean().optional(),
});
export type InputBinding = z.infer<typeof InputBinding>;

export const ItemRef = z.strictObject({
  batchId: Identifier,
  index: z.int().min(1).max(4),
  total: z.int().min(1).max(4),
});
export type ItemRef = z.infer<typeof ItemRef>;

// File tools work only inside a session's managed worktree.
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

export const ROLE_RULES =
  'Use only the task and inputs you were given, keep exact artifact versions and evidence references, and submit with submit_result. Do not hide tool failures or missing evidence.';

/**
 * Where a team's copy of a role came from: a project's saved agent at one revision, or a
 * built-in role preset. Kept for display and for the task field's rule only; a run never
 * reads it and the copy does not follow its original (docs/specs/features/agent-library.md).
 */
export const RoleOrigin = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('library'),
    agentId: Identifier,
    revision: z.int().min(1),
  }),
  z.strictObject({ kind: z.literal('preset'), presetId: Identifier }),
]);
export type RoleOrigin = z.infer<typeof RoleOrigin>;

/** One installed skill entry at one exact package hash (docs/specs/features/skill-library.md). */
export const RoleSkillRef = z.strictObject({ resourceHash: ContentHash, entry: ResourcePath });
export type RoleSkillRef = z.infer<typeof RoleSkillRef>;

/**
 * One exact MCP tool of one registered server (docs/specs/features/role-tools.md). `name` is the
 * identifier allowlists and run events use, so it carries the server's namespace.
 */
export const RoleMcpToolRef = z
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
export type RoleMcpToolRef = z.infer<typeof RoleMcpToolRef>;

export const AgentRole = z.strictObject({
  externalAgentId: Identifier.optional(),
  externalAgentConfig: ExternalAgentConfig.optional(),
  id: Identifier,
  name: z.string().min(1),
  /**
   * What this agent does and when to use it: the `description` of the Markdown agent format.
   * Lists, pickers and the team proposal's catalog read it; a run never does
   * (docs/specs/features/agent-library.md).
   */
  description: z.string().min(1).max(2000).optional(),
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
  /**
   * The optional skills this role may use. Absent inherits, an empty list selects none, a list
   * selects exactly those entries; required skills of upper layers stay in every case
   * (docs/specs/harness-contract.md, "역할의 스킬 선택").
   */
  skills: z.array(RoleSkillRef).max(64).optional(),
  /**
   * The MCP tools this role may use. Absent inherits, an empty list selects none, a list keeps
   * exactly those tools; the selection only narrows what the role's policy allows
   * (docs/specs/harness-contract.md, "역할의 MCP 도구 선택").
   */
  mcpTools: z.array(RoleMcpToolRef).max(64).optional(),
  origin: RoleOrigin.optional(),
  /**
   * the agent's last reply without a tool call is its result. It is offered neither
   * write_artifact nor submit_result; the Coordinator records and submits that reply.
   */
  answer: z.literal('final_reply').optional(),
});
export type AgentRole = z.infer<typeof AgentRole>;

const bindings = (min: number) => z.array(InputBinding).min(min).max(20);

/**
 * Fields every node has. `parentId` names the Loop or inline Team that holds the node; `note` is
 * for people only and never reaches a run (docs/specs/features/team-graph.md).
 */
const nodeBase = {
  id: Identifier,
  label: z.string().min(1),
  parentId: Identifier.optional(),
  note: z.string().max(4000).optional(),
};

/** An Agent in the run order, or one other Agents call through capability links. */
export const WorkAgentNode = z.strictObject({
  ...nodeBase,
  type: z.literal('agent'),
  roleId: Identifier,
  invocation: z.enum(['scheduled', 'callable']),
  inputBindings: bindings(0),
  outputName: z.string().min(1),
  /**
   * What this seat does in this team, given to the worker apart from the role's reusable
   * prompt. Absent means the role's prompt alone (docs/specs/features/agent-library.md).
   */
  stepInstruction: z.string().min(1).max(20000).optional(),
  /** Further attempts after a failure; then the `error` port. */
  retry: z.strictObject({ maxAttempts: z.int().min(0) }).optional(),
});
export type WorkAgentNode = z.infer<typeof WorkAgentNode>;

/** How often an advisor reviews and how many model requests one review may make. */
export const AdvisorReview = z.strictObject({
  interval: z.int().min(1),
  /** At most 64: the advisor worker's review frame takes no more (features/advisor.md). */
  maxRequestsPerReview: z.int().min(1).max(64),
});
export type AdvisorReview = z.infer<typeof AdvisorReview>;

/** An absent `review` (docs/specs/features/advisor.md). */
export const DEFAULT_ADVISOR_REVIEW: AdvisorReview = { interval: 3, maxRequestsPerReview: 8 };

const OutriderTargets = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('selected'), nodeIds: z.array(Identifier) }),
]);

/** A team's on-demand consultant. Targets are the intent, including future workers in all mode. */
export const SharedOutrider = z.strictObject({
  observation: z.strictObject({ targets: OutriderTargets, review: AdvisorReview }).optional(),
  modelProfile: AgentRole.shape.modelProfile,
  principles: AgentRole.shape.prompt,
  /** Enables advisory review of a version explicitly selected by the asker. */
  artifactReview: z.literal(true).optional(),
  targets: OutriderTargets,
});
export type SharedOutrider = z.infer<typeof SharedOutrider>;

/**
 * An advisor: outside the run order, it watches the Agents its `advise` links point to
 * (docs/specs/features/advisor.md). It takes no input bindings and no retry.
 */
export const ObserverAgentNode = z.strictObject({
  ...nodeBase,
  type: z.literal('agent'),
  roleId: Identifier,
  invocation: z.literal('observer'),
  outputName: z.string().min(1),
  review: AdvisorReview.optional(),
});
export type ObserverAgentNode = z.infer<typeof ObserverAgentNode>;

export const AgentNode = z.discriminatedUnion('invocation', [WorkAgentNode, ObserverAgentNode]);
export type AgentNode = z.infer<typeof AgentNode>;
export type AgentInvocation = AgentNode['invocation'];

/** The review settings an advisor node runs with: its own, or the defaults. */
export function advisorReview(node: ObserverAgentNode): AdvisorReview {
  return node.review ?? DEFAULT_ADVISOR_REVIEW;
}

export const DecisionRule = z.enum([
  'review_verdict',
  'required_tasks_submitted',
  'human_approval',
]);
export type DecisionRule = z.infer<typeof DecisionRule>;

export const RuleDecisionNode = z.strictObject({
  ...nodeBase,
  type: z.literal('decision'),
  mode: z.enum(['review', 'approval', 'rule']),
  rule: DecisionRule,
  inputBindings: bindings(1),
});

/** Branches on registered checks only: no user code or expression is evaluated. */
export const CheckDecisionNode = z.strictObject({
  ...nodeBase,
  type: z.literal('decision'),
  mode: z.literal('check'),
  checkIds: z.array(Identifier).min(1).max(20),
  inputBindings: bindings(1),
});

export const RouterRoute = z.strictObject({
  id: Identifier,
  label: z.string().min(1),
  description: z.string().max(2000).optional(),
});
export type RouterRoute = z.infer<typeof RouterRoute>;

/** A model picks one of the named routes; each route id is one outgoing port. */
export const RouterDecisionNode = z.strictObject({
  ...nodeBase,
  type: z.literal('decision'),
  mode: z.literal('router'),
  routes: z.array(RouterRoute).max(20),
  modelProfile: Identifier.optional(),
  inputBindings: bindings(1),
});

export const DecisionNode = z.discriminatedUnion('mode', [
  RuleDecisionNode,
  CheckDecisionNode,
  RouterDecisionNode,
]);
export type DecisionNode = z.infer<typeof DecisionNode>;
export type DecisionNodeMode = DecisionNode['mode'];

/**
 * What a Loop does when a round that asks to repeat reaches its cap or stalls: end, raise its
 * Agents' reasoning or switch them to an upper model for more rounds, or have no cap at all
 * (docs/specs/features/team-graph.md, "루프 실행"). Absent is `exhaust`.
 */
export const LoopLimitPolicy = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('exhaust') }),
  z.strictObject({ kind: z.literal('raise_reasoning'), level: ReasoningLevel }),
  z.strictObject({ kind: z.literal('upper_model'), modelProfile: Identifier }),
  z.strictObject({ kind: z.literal('unlimited') }),
]);
export type LoopLimitPolicy = z.infer<typeof LoopLimitPolicy>;

export const LoopNode = z.strictObject({
  ...nodeBase,
  type: z.literal('loop'),
  /** Absent only with the `unlimited` policy (a compiler rule). */
  maxIterations: z.int().min(1).optional(),
  limitPolicy: LoopLimitPolicy.optional(),
  stallDetection: z.boolean().optional(),
  reviewRecipe: ReviewRecipeRevision.optional(),
});
export type LoopNode = z.infer<typeof LoopNode>;

export const TeamSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inline') }),
  z.strictObject({
    kind: z.literal('reference'),
    corralId: Identifier,
    definitionRevision: z.int().min(1),
  }),
]);
export type TeamSource = z.infer<typeof TeamSource>;

export const TeamNode = z.strictObject({
  ...nodeBase,
  type: z.literal('team'),
  source: TeamSource,
  /** A reference Team's inputs: its child run's brief. An inline Team takes none. */
  inputBindings: bindings(0).optional(),
});
export type TeamNode = z.infer<typeof TeamNode>;

export const JoinNode = z.strictObject({
  ...nodeBase,
  type: z.literal('join'),
  branchWorktrees: z.enum(['shared', 'isolated']).optional(),
  policy: z.enum(['all', 'any']),
});
export type JoinNode = z.infer<typeof JoinNode>;

/** A required review belongs to one named input and one producer on this Output. */
export const RequiredOutputReview = z.strictObject({
  bindingName: InputBinding.shape.name,
  bindingId: Identifier.optional(),
  sourceNodeId: Identifier,
  loopNodeId: Identifier,
  reviewerNodeId: Identifier,
  decisionNodeId: Identifier,
});
export type RequiredOutputReview = z.infer<typeof RequiredOutputReview>;

export const OutputNode = z.strictObject({
  ...nodeBase,
  type: z.literal('output'),
  inputBindings: z
    .array(InputBinding.extend({ bindingId: Identifier.optional() }))
    .min(1)
    .max(20),
  requireApproval: z.boolean(),
  requiredReviews: z.array(RequiredOutputReview).min(1).max(20).optional(),
});
export type OutputNode = z.infer<typeof OutputNode>;

export const CorralNode = z.discriminatedUnion('type', [
  AgentNode,
  DecisionNode,
  LoopNode,
  TeamNode,
  JoinNode,
  OutputNode,
]);
export type CorralNode = z.infer<typeof CorralNode>;
export type NodeType = CorralNode['type'];
/** Nodes that hold other nodes. */
export type BoxNode = LoopNode | TeamNode;

/** A scheduled or callable Agent: one that runs work, as opposed to an advisor. */
export function isWorkAgent(node: CorralNode | undefined): node is WorkAgentNode {
  return node?.type === 'agent' && node.invocation !== 'observer';
}

export function isCrewFlow(definition: Pick<CorralDefinition, 'nodes'>): boolean {
  return (
    definition.nodes.filter(
      (node) =>
        node.type !== 'output' && (node.type !== 'agent' || node.invocation === 'scheduled'),
    ).length > 1
  );
}

/** Named ports of the port table; a router adds one port per route id. */
export const SourcePort = z.enum([
  'out',
  'error',
  'body',
  'next',
  'exhausted',
  'pass',
  'revise',
  'fail',
  'approve',
  'reject',
  'yes',
  'no',
]);
export type SourcePort = z.infer<typeof SourcePort>;
export const TargetPort = z.enum(['in', 'enter', 'repeat', 'exit']);
export type TargetPort = z.infer<typeof TargetPort>;

export const ControlEdge = z.strictObject({
  id: Identifier,
  source: Identifier,
  /** A port of the port table, or a router route id. */
  sourcePort: Identifier,
  target: Identifier,
  targetPort: TargetPort,
});
export type ControlEdge = z.infer<typeof ControlEdge>;

export const CapabilityLink = z.strictObject({
  id: Identifier,
  kind: z.enum(['delegate', 'question', 'advise']),
  sourceNodeId: Identifier,
  targetNodeId: Identifier,
  /** Delegate-only opt-in: its child may ask the existing current parent execution. */
  parentQuestions: z.literal(true).optional(),
});
export type CapabilityLink = z.infer<typeof CapabilityLink>;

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
  assignment: z.enum(['scheduled', 'delegated', 'question', 'advisor']),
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

export const CorralDefinition = z.strictObject({
  sourceTeam: z
    .strictObject({
      corralId: Identifier,
      name: z.string().min(1),
      revision: z.int().min(1),
      inheritedHarness: HarnessBindingRef.optional(),
    })
    .optional(),
  planOwnerRoleId: Identifier.optional(),
  sharedOutrider: SharedOutrider.optional(),
  schemaVersion: SchemaVersion,
  id: Identifier,
  name: z.string().min(1),
  entryNodeId: Identifier,
  input: RunInput,
  roles: z.array(AgentRole).min(1),
  nodes: z.array(CorralNode).min(2),
  controlEdges: z.array(ControlEdge).min(1),
  capabilityLinks: z.array(CapabilityLink),
  limits: RunLimits,
});
export type CorralDefinition = z.infer<typeof CorralDefinition>;

/**
 * A definition still being drawn: same fields and the same refusal of unknown fields and
 * versions, but without the minimum counts a runnable definition needs. Saving and importing
 * use this; starting a run always compiles the strict CorralDefinition.
 */
export const CorralDefinitionDraft = CorralDefinition.extend({
  entryNodeId: z.union([Identifier, z.literal('')]),
  roles: z.array(AgentRole),
  nodes: z.array(CorralNode),
  controlEdges: z.array(ControlEdge),
});
export type CorralDefinitionDraft = z.infer<typeof CorralDefinitionDraft>;
