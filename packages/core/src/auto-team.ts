import {
  type AgentRole,
  AUTO_REASON_MAX,
  AUTO_TEMPLATE_VERSION,
  type AutoModelChoice,
  type AutoRoute,
  AutoTemplate,
  type CommandError,
  type ConversationSource,
  type CorralDefinition,
  currentAutoModelChoice,
  DEFAULT_ADVISOR_REVIEW,
  FILE_TOOLS,
  type HarnessBindingRef,
  isWorkAgent,
  legacyRoutedChoice,
  type ModelProfileSnapshot,
  type PatternSlot,
  type PermissionMode,
  type RunInput,
  type RunReference,
  type StartFrom,
  type StartRunRequest,
  type TeamPlan,
  type TeamSlot,
  WEB_RESEARCH_TOOLS,
  type WorkAgentNode,
  type WorkTool,
} from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import {
  ADVISOR_COLLABORATION_TOOLS,
  ADVISOR_WORK_TOOLS,
  advisorRoleIds,
} from './advisor/tools.ts';
import { canonicalJson } from './canonical-json.ts';
import type { GoalWork } from './conversation-goal.ts';
import type { StartRunResult } from './coordinator.ts';
import { sha256Hex } from './definition-hash.ts';
import { piModelProfiles } from './model-profiles.ts';
import type { CorralRecord } from './repository/index.ts';
import { rolePrompt } from './role-prompt.ts';
import { basePatternFromGoal, draftFromPlan, type TeamWording } from './team-draft.ts';

// a session without a chosen team runs in auto mode. A start model picks one of the
// built-in templates (the team patterns); the template fixes roles, tools, wiring and
// limits, and every role uses the session's model and reasoning. The choice is recorded with
// the run it starts, never the model's answer itself.

const WORDING: TeamWording = {
  roles: {
    worker: {
      name: 'Assistant',
      duty: 'Do what the request asks, directly and completely. State routine assumptions; use ask_user when a missing decision would materially change the work.',
    },
    planner: {
      name: 'Planner',
      duty: 'Outline what the result must contain and how it will be checked.',
    },
    researcher: {
      name: 'Researcher',
      duty: 'Collect the facts and sources the request needs, noting where each one came from.',
    },
    writer: {
      name: 'Writer',
      duty: 'Write the result from the request and the notes, and revise it from the review.',
    },
    reviewer: {
      name: 'Reviewer',
      duty: 'Check the draft against the request and the criteria; pass it or say exactly what to revise.',
    },
  },
  criteria: {
    direct: 'Do what the request asks.',
    sources: 'Name the sources or evidence used.',
  },
  labels: { loop: 'Review loop', decision: 'Review decision', output: 'Output' },
};

const SLOTS: Record<AutoTemplate, PatternSlot<AutoTemplate>[]> = {
  single: ['worker'],
  write_review: ['planner', 'writer', 'reviewer'],
  research_write_review: ['researcher', 'writer', 'reviewer'],
};
const NAMES: Record<AutoTemplate, string> = {
  single: 'Auto · single agent',
  write_review: 'Auto · write and review',
  research_write_review: 'Auto · research, write and review',
};
/** Roles that write the result; the others only read the working copy. */
const WRITERS = new Set<TeamSlot>(['worker', 'writer']);
const READ_TOOLS: WorkTool[] = ['list_files', 'read_file'];
const FILE_NOTE =
  ' The session has a working copy: read files with the file tools before relying on them.';
const WRITE_NOTE = ' Make the changes the request asks for with the file tools.';

/**
 * Where a session turn's file tools point. Absent on a definition means the historical
 * rule: `fileTools` true is a working copy. Names stay the labels the screen already uses.
 */
export type SessionFiles =
  | { mode: 'copy' }
  | { mode: 'direct' }
  | { mode: 'none'; reason: 'unlinked' | 'missing' };

function workspaceNote(workspace: SessionFiles): string {
  if (workspace.mode === 'copy')
    return " You work in this session's working copy, not in the project source folder.";
  if (workspace.mode === 'direct')
    return ' You work directly in the project source folder. List, read and search files there. Commands run in that folder. File tools do not change files.';
  if (workspace.reason === 'unlinked')
    return ' You have no file or command tools because this project has no linked folder. The person links a folder in the project settings.';
  return ' You have no file or command tools because the linked folder is unavailable. The person checks the folder link in the project settings.';
}

export interface AutoDefinitionInput {
  harness?: HarnessBindingRef;
  commandTools?: boolean;
  taskScope?: RunInput['taskScope'];
  verificationScope?: RunInput['verificationScope'];
  id: string;
  template: AutoTemplate;
  brief: string;
  criteria?: string[];
  choice: AutoModelChoice;
  /** The session has a working copy, so the roles get file tools. */
  fileTools: boolean;
  /**
   * The session folder this turn works in. When set, it decides reads, writes and the
   * prompt; `fileTools` alone stays the historical working-copy switch.
   */
  workspace?: SessionFiles;
}

/** Auto and conversation use the same shapes, but keep each duty in a single role prompt. */
function singlePromptAutoDraft(plan: TeamPlan, id: string): CorralDefinition {
  const { definition } = draftFromPlan(plan, id, WORDING.labels);
  // This is a fresh auto draft: each worker seat has its own role.
  for (const node of definition.nodes) {
    if (!isWorkAgent(node)) continue;
    const role = definition.roles.find((candidate) => candidate.id === node.roleId);
    if (!role || !node.stepInstruction) throw new Error(`missing auto role or duty for ${node.id}`);
    role.prompt = rolePrompt(node.stepInstruction);
    delete node.stepInstruction;
  }
  return definition;
}

export function autoDefinition(input: AutoDefinitionInput): CorralDefinition {
  const template = AutoTemplate.parse(input.template);
  const plan: TeamPlan = {
    name: NAMES[template],
    pattern: template,
    brief: input.brief,
    criteria:
      input.criteria ??
      (template === 'single'
        ? [WORDING.criteria.direct]
        : [WORDING.criteria.direct, WORDING.criteria.sources]),
    roles: SLOTS[template].map((slot) => ({ slot, ...WORDING.roles[slot] })),
    ...(template === 'single' ? {} : { reviewRounds: 2 }),
    // Nobody designed this team, so its result does not wait for an approval.
    finalApproval: false,
  };
  const definition = singlePromptAutoDraft(plan, input.id);
  const reasoning = input.choice.reasoning;
  const mode = input.workspace?.mode ?? (input.fileTools ? 'copy' : 'none');
  const reads = mode === 'copy' || mode === 'direct';
  const roles = definition.roles.map((role) => {
    const writes =
      reads &&
      mode === 'copy' &&
      WRITERS.has(role.id as TeamSlot) &&
      input.taskScope !== 'review_only';
    const commands =
      Boolean(input.commandTools) &&
      reads &&
      input.taskScope !== 'review_only' &&
      (writes || mode === 'direct');
    const tools: WorkTool[] = reads
      ? [
          'write_artifact',
          ...(writes ? FILE_TOOLS : READ_TOOLS),
          ...(input.commandTools && mode === 'copy' ? ['preview_file' as const] : []),
          ...(commands && mode === 'copy'
            ? ['run_command' as const, 'preview_app' as const, 'preview_action' as const]
            : []),
          ...(commands && mode === 'direct' ? ['run_command' as const] : []),
        ]
      : ['write_artifact'];
    const fileNote =
      mode === 'copy' && (input.workspace || input.fileTools)
        ? `${FILE_NOTE}${writes ? WRITE_NOTE : ''}`
        : '';
    return {
      ...role,
      prompt: `${role.prompt}${fileNote}${input.workspace ? workspaceNote(input.workspace) : ''}`,
      modelProfile: input.choice.modelProfile,
      ...(input.harness ? { harness: { ...input.harness } } : {}),
      ...(reasoning ? { reasoning } : {}),
      allowedWorkTools: tools,
      allowedCollaborationTools: [
        ...role.allowedCollaborationTools,
        'ask_user' as const,
        'update_plan' as const,
      ],
    };
  });
  const nodes = definition.nodes.map((node) =>
    node.type === 'agent' && node.invocation !== 'observer' && node.roleId === 'reviewer'
      ? {
          ...node,
          inputBindings: [...node.inputBindings, { kind: 'run_input' as const, name: 'brief' }],
        }
      : node,
  );
  return {
    ...definition,
    input: {
      ...definition.input,
      ...(input.taskScope ? { taskScope: input.taskScope } : {}),
      ...(input.verificationScope ? { verificationScope: input.verificationScope } : {}),
    },
    roles,
    nodes,
    ...(roles.some((role) => role.id === 'planner') ? { planOwnerRoleId: 'planner' } : {}),
  };
}

/** The conversation lead's duty; file and command notes follow it as for auto roles. */
const LEAD_DUTY =
  "You are the assistant in this conversation. Answer the person's latest message directly and completely, using the earlier messages as context. Use tools only when the request needs them. Delegate to subagents only when the person explicitly asks for subagents, parallel agents or a team; then give each a self-contained task, read their results and answer yourself. State routine assumptions; use ask_user when a missing decision would materially change the work.";
const HELPER_PROMPT =
  'You are a subagent. Do the delegated task given below completely and reply with your findings. You do not see the conversation; rely only on the task text and your tools.';
const EXTERNAL_LEAD_DUTY =
  "You are the assistant in this conversation. Answer the person's latest message directly and completely, using the earlier messages as context. State routine assumptions.";
const HELPER = { id: 'helper', name: 'Helper' };

type DelegateSeat = Pick<WorkAgentNode, 'id' | 'roleId' | 'label' | 'stepInstruction'>;

/** Without distinct seat instructions the lead has always called one target per role. */
function roleSeat(role: Pick<AgentRole, 'id' | 'name'>): DelegateSeat {
  return { id: role.id, label: role.name, roleId: role.id };
}

/** delegates the lead may call; `guidance` describes how a saved team worked. */
export interface ConversationRoster {
  roles: AgentRole[];
  /** Absent for a legacy roster: one callable with each role's id and name. */
  seats?: DelegateSeat[];
  guidance?: string;
}

/**
 * session chat is one lead agent that answers with its final reply. It keeps the auto
 * single role's tools, model and harness, minus the output tools. Without a roster, the helper
 * copies the lead's reasoning; with a roster, it leads that team by itself.
 */
export function conversationDefinition(
  input: Omit<AutoDefinitionInput, 'template'> & {
    roster?: ConversationRoster;
  },
): CorralDefinition {
  const { roster, ...rest } = input;
  const base = autoDefinition({ ...rest, template: 'single' });
  const external = input.choice.externalAgent;
  if (external)
    return {
      ...base,
      name: 'Conversation',
      roles: base.roles.map((role) => ({
        ...role,
        name: 'Assistant',
        prompt: rolePrompt(EXTERNAL_LEAD_DUTY),
        answer: 'final_reply' as const,
        outputContract: 'text' as const,
        allowedWorkTools: role.allowedWorkTools.filter((tool) => tool !== 'write_artifact'),
        allowedCollaborationTools: [],
        externalAgentId: external.agentId,
        ...(external.config ? { externalAgentConfig: external.config } : {}),
      })),
    };
  const seats = roster?.seats ?? (roster?.roles ?? [HELPER]).map(roleSeat);
  const duty = roster ? leadTeamDuty(seats, roster.guidance) : LEAD_DUTY;
  const roles = base.roles.map((role) => ({
    ...role,
    name: 'Assistant',
    prompt: role.prompt.replace(WORDING.roles.worker.duty, duty),
    answer: 'final_reply' as const,
    outputContract: 'text' as const,
    allowedWorkTools: role.allowedWorkTools.filter((tool) => tool !== 'write_artifact'),
    allowedCollaborationTools: [
      ...role.allowedCollaborationTools.filter((tool) => tool !== 'submit_result'),
      'spawn_subagents' as const,
      'await_tasks' as const,
    ],
  }));
  const lead = roles[0];
  const leadNode = base.nodes.find((node) => node.type === 'agent');
  if (!lead || !leadNode) return { ...base, name: 'Conversation', roles };
  // Without a team, one helper with the lead's model and tools and a fresh context.
  const delegates = roster?.roles ?? [
    {
      ...lead,
      ...HELPER,
      prompt: lead.prompt.replace(duty, HELPER_PROMPT),
      allowedCollaborationTools: [],
    },
  ];
  return {
    ...base,
    name: 'Conversation',
    roles: [...roles, ...delegates],
    nodes: [
      ...base.nodes,
      ...seats.map((seat) => ({
        id: seat.id,
        type: 'agent' as const,
        label: seat.label,
        roleId: seat.roleId,
        invocation: 'callable' as const,
        inputBindings: [],
        outputName: 'notes',
        ...(seat.stepInstruction ? { stepInstruction: seat.stepInstruction } : {}),
      })),
    ],
    capabilityLinks: [
      ...base.capabilityLinks,
      ...seats.map((seat) => ({
        id: `lead_${seat.id}`,
        kind: 'delegate' as const,
        sourceNodeId: leadNode.id,
        targetNodeId: seat.id,
      })),
    ],
  };
}

/** The session advisor's built-in review principles (features/advisor.md, 두는 곳 › 대화). */
export const SESSION_ADVISOR_PROMPT = [
  "You are the advisor in this conversation. You watch the assistant's work and advise it only when something would make the result wrong.",
  'Look for: drifting from what the person asked; wrong assumptions; claims that were not checked; saying the work is done or works without verifying it.',
  'Say only what would change the outcome. Do not comment on style, wording or taste.',
  'When nothing would change the outcome, do not advise.',
].join('\n');

/**
 * A refused model preparation names the session advisor's model when the profile that failed is
 * the advisor's alone (a preparation's message starts with the profile that failed).
 */
function advisorModelError(
  definition: CorralDefinition,
  advisor: SessionAdvisorChoice | null | undefined,
  error: CommandError,
): CommandError {
  const profile = advisor?.modelProfile;
  if (!profile || !error.message.startsWith(`${profile}: `)) return error;
  const advisors = advisorRoleIds(definition);
  const shared = definition.roles.some(
    (role) => !advisors.has(role.id) && role.modelProfile === profile,
  );
  return shared ? error : { ...error, message: `Advisor model ${error.message}` };
}

/** The advisor name its advice's heading carries. */
export const SESSION_ADVISOR_NAME = 'Advisor';

/** The node and role id of the advisor a session adds; a taken id gets `_2`, `_3`… */
export const SESSION_ADVISOR_ID = 'session_advisor';

/**
 * Whether a definition's node is the advisor a conversation's session setting added
 * (`withSessionAdvisor`): an observer whose node and role share the session advisor's id. Such
 * an advisor has no name of its own (features/advisor.md, 보이는 곳).
 */
export function isSessionAdvisor(definition: CorralDefinition, nodeId: string): boolean {
  const node = definition.nodes.find((candidate) => candidate.id === nodeId);
  return (
    node?.type === 'agent' &&
    node.invocation === 'observer' &&
    node.roleId === node.id &&
    new RegExp(`^${SESSION_ADVISOR_ID}(_[0-9]+)?$`).test(node.id)
  );
}

/** The session's advisor setting: on with a model, or off (null). */
export interface SessionAdvisorChoice {
  modelProfile: string;
}

/**
 * The conversation with the session's advisor added: one observer Agent with the built-in
 * principles, every advisor read tool and the default review, watching the role that answers
 * the conversation. Its role is bound to that role's work style so the style's permission rules
 * hold for its reads; it writes no answer. Advisors the definition already has stay.
 */
export function withSessionAdvisor(
  definition: CorralDefinition,
  advisor: SessionAdvisorChoice,
  watches: readonly string[] = [definition.entryNodeId],
): CorralDefinition {
  const watched = definition.nodes.filter(
    (node) => node.type === 'agent' && watches.includes(node.id),
  );
  const answering = watched[0];
  if (answering?.type !== 'agent') return definition;
  const lead = definition.roles.find((role) => role.id === answering.roleId);
  const taken = new Set([
    ...definition.roles.map((role) => role.id),
    ...definition.nodes.map((node) => node.id),
    ...definition.capabilityLinks.map((link) => link.id),
  ]);
  // It reads no further than the conversation's own roles do (features/advisor.md, 두는 곳 › 대화).
  const advisors = advisorRoleIds(definition);
  const held = new Set(
    definition.roles
      .filter((role) => !advisors.has(role.id))
      .flatMap((role) => role.allowedWorkTools),
  );
  const reads = ADVISOR_WORK_TOOLS.filter((tool) => held.has(tool));
  let id = SESSION_ADVISOR_ID;
  const linkIds = (base: string) =>
    watched.map((_, index) => (index ? `${base}_watch_${index + 1}` : `${base}_watch`));
  for (let n = 2; taken.has(id) || linkIds(id).some((link) => taken.has(link)); n++)
    id = `${SESSION_ADVISOR_ID}_${n}`;
  return {
    ...definition,
    roles: [
      ...definition.roles,
      {
        id,
        name: SESSION_ADVISOR_NAME,
        prompt: SESSION_ADVISOR_PROMPT,
        modelProfile: advisor.modelProfile,
        ...(lead?.harness ? { harness: { ...lead.harness } } : {}),
        allowedWorkTools: reads,
        allowedCollaborationTools: [...ADVISOR_COLLABORATION_TOOLS],
        outputContract: 'notes',
      },
    ],
    nodes: [
      ...definition.nodes,
      {
        id,
        type: 'agent',
        label: SESSION_ADVISOR_NAME,
        roleId: id,
        invocation: 'observer',
        outputName: 'notes',
        review: { ...DEFAULT_ADVISOR_REVIEW },
      },
    ],
    capabilityLinks: [
      ...definition.capabilityLinks,
      ...watched.map((node, index) => ({
        id: linkIds(id)[index] as string,
        kind: 'advise' as const,
        sourceNodeId: id,
        targetNodeId: node.id,
      })),
    ],
  };
}

export function withRouteAdvisor(
  definition: CorralDefinition,
  advisor: SessionAdvisorChoice,
): CorralDefinition {
  const reviewers = new Set(
    definition.roles.filter((role) => role.outputContract === 'review').map((role) => role.id),
  );
  return withSessionAdvisor(
    definition,
    advisor,
    definition.nodes.flatMap((node) =>
      node.type === 'agent' && node.invocation !== 'observer' && !reviewers.has(node.roleId)
        ? [node.id]
        : [],
    ),
  );
}

export function routeAdvisorOf(definition: CorralDefinition): SessionAdvisorChoice | null {
  const node = definition.nodes.find((candidate) => isSessionAdvisor(definition, candidate.id));
  const role = node && definition.roles.find((candidate) => candidate.id === node.id);
  return role ? { modelProfile: role.modelProfile } : null;
}

function leadTeamDuty(seats: DelegateSeat[], guidance?: string): string {
  const members = seats.map((seat) => `${seat.label} (${seat.id})`).join(', ');
  return [
    "You lead a team in this conversation. Answer the person's latest message, using the earlier messages as context.",
    `Your team: ${members}. When the work benefits, give them self-contained tasks with spawn_subagents, wait with await_tasks, read their results and write the answer yourself. Answer simple messages directly.`,
    ...(guidance
      ? [`The team was designed to work like this; use it as guidance: ${guidance}`]
      : []),
    'State routine assumptions; use ask_user when a missing decision would materially change the work.',
  ].join(' ');
}

/** A delegate's copy of a role: it answers with its reply and publishes nothing itself. */
function delegateRole(role: AgentRole, id: string, prompt = role.prompt): AgentRole {
  return {
    ...role,
    id,
    prompt,
    answer: 'final_reply',
    outputContract: 'text',
    allowedWorkTools: role.allowedWorkTools.filter((tool) => tool !== 'write_artifact'),
    allowedCollaborationTools: role.allowedCollaborationTools.filter(
      (tool) => !['submit_result', 'spawn_subagents', 'await_tasks', 'reply'].includes(tool),
    ),
  };
}

/** auto: the auto team's roles as delegates, with the session's model and tools. */
export function autoRoster(input: Omit<AutoDefinitionInput, 'template'>): ConversationRoster {
  const team = autoDefinition({ ...input, template: 'research_write_review' });
  const planner = autoDefinition({ ...input, template: 'write_review' }).roles.find(
    (role) => role.id === 'planner',
  );
  const order = ['planner', 'researcher', 'writer', 'reviewer'];
  const roles = [...(planner ? [planner] : []), ...team.roles]
    .filter((role, index, all) => all.findIndex((other) => other.id === role.id) === index)
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return { roles: roles.map((role) => delegateRole(role, `team_${role.id}`)) };
}

/** Corral: a saved Corral's roles as delegates; its graph becomes guidance. */
export function corralRoster(
  corral: CorralDefinition,
  harness?: HarnessBindingRef,
): ConversationRoster {
  const label = (id: string) => corral.nodes.find((node) => node.id === id)?.label ?? id;
  const advisors = advisorRoleIds(corral);
  const flow = corral.controlEdges
    .map((edge) => `${label(edge.source)} → ${label(edge.target)}`)
    .join('; ');
  const roster: ConversationRoster = {
    // The conversation borrows roles, not the flow: the team's advisors have nothing of theirs to
    // watch there, and their roles are no one's delegate.
    roles: corral.roles
      .filter((role) => !advisors.has(role.id))
      .map((role) =>
        delegateRole(
          harness && !role.harness && !role.externalAgentId ? { ...role, harness } : role,
          `team_${role.id}`,
        ),
      ),
    ...(flow ? { guidance: `${corral.name}: ${flow}.` } : {}),
  };
  if (!corral.nodes.some((node) => isWorkAgent(node) && node.stepInstruction)) return roster;

  const byRole = new Map<string, WorkAgentNode[]>();
  for (const node of corral.nodes) {
    if (!isWorkAgent(node)) continue;
    const id = `team_${node.roleId}`;
    const group = byRole.get(id);
    if (group) group.push(node);
    else byRole.set(id, [node]);
  }
  roster.seats = roster.roles.flatMap((role): DelegateSeat[] => {
    const group = byRole.get(role.id);
    const stepInstruction = group?.[0]?.stepInstruction;
    if (!group || group.every((seat) => seat.stepInstruction === stepInstruction)) {
      const seat = roleSeat(role);
      if (stepInstruction) seat.stepInstruction = stepInstruction;
      return [seat];
    }
    return group.map((seat) => ({
      // Distinct namespaces for role ids (team_), seat ids and long seat ids. Leave room
      // within Identifier's 120 characters for the `lead_` capability link prefix.
      id:
        seat.id.length <= 110
          ? `seat_${seat.id}`
          : `seat.${bytesToHex(sha256(utf8ToBytes(seat.id)))}`,
      label: seat.label,
      roleId: role.id,
      ...(seat.stepInstruction ? { stepInstruction: seat.stepInstruction } : {}),
    }));
  });
  return roster;
}

export const AUTO_ROUTE_MAX_RESPONSE_BYTES = 4096;
export const AUTO_ROUTE_TIMEOUT_MS = 30_000;

export const AUTO_ROUTER_PROMPT = [
  'You choose how a request to a team of AI agents is handled. Answer with one JSON object and nothing else: {"template": "<id>", "reason": "<one short sentence>"}.',
  'Templates:',
  '- single: one agent answers or does the work directly. Questions, explanations, small edits and short tasks.',
  '- write_review: a planner outlines, a writer drafts, a reviewer checks and asks for revisions. Documents or changes that need a careful check.',
  '- research_write_review: a researcher collects facts and sources, then a writer drafts and a reviewer checks. Comparisons, investigations and anything that needs sources.',
  'Prefer single unless the request clearly needs a review or research.',
  "Write the reason in the request's language as a short phrase a person can scan at a glance.",
  `Return compact JSON, at most ${AUTO_ROUTE_MAX_RESPONSE_BYTES} UTF-8 bytes.`,
].join('\n');

const RouteAnswerText = z.strictObject({
  template: AutoTemplate,
  reason: z.string().trim().min(1).max(AUTO_REASON_MAX),
  reasoning: z.unknown().optional(),
});

export function parseAutoRoute(text: string): { template: AutoTemplate; reason: string } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = RouteAnswerText.safeParse(value);
  if (!parsed.success) return null;
  const { template, reason } = parsed.data;
  return { template, reason };
}

/** The choice without a model (the demo, simulated runs): the local suggestion. */
export function localAutoRoute(brief: string): { template: AutoTemplate; reason: string } {
  return { template: basePatternFromGoal(brief), reason: '' };
}

export type RouteAnswer =
  | { ok: true; text: string; usage: { inputTokens: number; outputTokens: number } | null }
  | {
      ok: false;
      reason: 'timeout' | 'model_error' | 'output_limit';
      usage?: { inputTokens: number; outputTokens: number } | null;
    };

export interface AutoStart {
  invokedSkill?: import('@corral/contracts').RoleSkillRef;
  goal?: import('@corral/contracts').ConversationGoalInput;
  harness?: HarnessBindingRef;
  permissionMode?: PermissionMode;
  taskScope?: RunInput['taskScope'];
  verificationScope?: RunInput['verificationScope'];
  commandId: string;
  sessionId?: string;
  brief: string;
  criteria?: string[];
  mode: 'mock' | 'live';
  choice: AutoModelChoice;
  startFrom?: StartFrom;
  /** the session's turns through this ended run. */
  conversation?: ConversationSource;
  /**
   * the conversation lead, alone (`none`), leading the auto roster (`auto`) or a saved
   * Corral's roles. No chooser request runs. Absent keeps the auto choice.
   */
  team?: 'none' | 'auto' | { corralId: string; flow?: true };
  references?: RunReference[];
}

export function matchesAutoRequestHash(
  stored: string | undefined,
  hash: string,
  request?: AutoStart,
): boolean {
  if (stored === hash) return true;
  const choice = request && legacyRoutedChoice(request.choice);
  return !!stored && !!choice && stored === sha256Hex(canonicalJson({ ...request, choice }));
}

export type AutoStartResult = StartRunResult & { autoRoute: AutoRoute | null };

/** The part of an AbortSignal the starter reads; core has no DOM or Node types. */
export interface AutoSignal {
  readonly aborted: boolean;
}

const cancelled = () => new Error('the auto request was cancelled before a run started');

/** What the server knows when it admits a request; none of it is part of the request identity. */
export interface AutoStartContext<S extends AutoSignal = AutoSignal> {
  fileTools: boolean;
  goalWork?: GoalWork;
  signal?: S;
  preparedModels?: Record<string, ModelProfileSnapshot>;
  /**
   * the stored session's completion criteria, read when the request was admitted. They stand in
   * for the team's or auto default; criteria the request carries itself (a meeting handoff's
   * adopted ones) win. A resend of the same command keeps what its first admission used.
   */
  sessionCriteria?: readonly string[];
  /**
   * the stored session's advisor, read when the request was admitted. A conversation started with
   * it has the advisor in its definition; a resend keeps what its first admission used.
   */
  sessionAdvisor?: SessionAdvisorChoice | null;
  routeAdvisor?: SessionAdvisorChoice | null;
}

export interface AutoStarterDeps<S extends AutoSignal = AutoSignal> {
  webSearch?: boolean;
  prepareModels?(
    request: AutoStart,
    /** every profile a roster uses; the request's own profiles when absent. */
    profiles?: readonly string[],
  ):
    | { ok: true; models: Record<string, ModelProfileSnapshot> }
    | { ok: false; error: CommandError };
  /** The Coordinator itself, or a transport to it (the in-browser runtime). */
  startRun(
    request: StartRunRequest,
    signal?: S,
    models?: Record<string, ModelProfileSnapshot>,
    options?: {
      flow?: true;
      goalWork?: GoalWork;
      invokedSkill?: import('@corral/contracts').RoleSkillRef;
    },
  ): StartRunResult | Promise<StartRunResult>;
  /** The earlier start after checking its original request identity; null if never recorded. */
  previousStart?(
    commandId: string,
    requestHash: string,
    request: AutoStart,
  ): AutoStartResult | null;
  /**
   * whether the session has a working copy for the conversation lead's file tools, or the
   * folder mode when the server can name it. The start context's boolean when absent.
   * No chooser runs, so the answer is read at start.
   */
  fileTools?(
    request: AutoStart,
    signal?: S,
  ): boolean | SessionFiles | Promise<boolean | SessionFiles>;
  /** a saved Corral whose roles the lead may call; null when it does not exist. */
  corral?(
    corralId: string,
  ):
    | Pick<CorralRecord, 'definition' | 'definitionRevision'>
    | null
    | Promise<Pick<CorralRecord, 'definition' | 'definitionRevision'> | null>;
  projectLead?(sessionId: string, role: AgentRole): Pick<AgentRole, 'harness' | 'mcpTools'> | null;
  /**
   * the work style a session turn uses in a linked folder when none was chosen, so
   * the lead can run commands and previews; null leaves the turn without one.
   */
  sessionHarness?(
    request: AutoStart,
    signal?: S,
  ): HarnessBindingRef | null | undefined | Promise<HarnessBindingRef | null | undefined>;
  /** A refusal before any choice is asked for (busy, model not connected); null to go on. */
  precheck?(request: AutoStart): StartRunResult | null;
  /**
   * The start model. Null (or no function) means the local rule chooses and no model is
   * called, as for simulated runs.
   */
  route?(input: {
    commandId: string;
    sessionId?: string;
    models?: Record<string, ModelProfileSnapshot>;
    brief: string;
    choice: AutoModelChoice;
    mode: 'mock' | 'live';
    signal: S | undefined;
  }): Promise<RouteAnswer> | null;
}

export function createAutoStarter<S extends AutoSignal = AutoSignal>(deps: AutoStarterDeps<S>) {
  // One choice per command ID: a resend while choosing waits for that choice.
  const pending = new Map<string, { requestHash: string; result: Promise<AutoStartResult> }>();
  const conflict = (request: AutoStart, runId = 'none'): AutoStartResult => ({
    runId: null,
    autoRoute: null,
    receipt: {
      commandId: request.commandId,
      runId,
      status: 'rejected',
      acceptedSeq: null,
      target: `run:${runId}`,
      requestedBoundary: 'immediate',
      relatedEventIds: [],
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'the command was already used with a different payload',
      },
    },
  });

  const choose = async (
    request: AutoStart,
    signal: S | undefined,
    models?: Record<string, ModelProfileSnapshot>,
  ) => {
    const asked = deps.route?.({
      commandId: request.commandId,
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      ...(models ? { models } : {}),
      brief: request.brief,
      choice: request.choice,
      mode: request.mode,
      signal,
    });
    if (!asked)
      return {
        ...localAutoRoute(request.brief),
        source: 'local' as const,
        usage: null,
      };
    const answer = await asked;
    if (signal?.aborted) throw cancelled();
    const usage = answer.usage ?? null;
    const picked = answer.ok ? parseAutoRoute(answer.text) : null;
    if (picked) return { ...picked, source: 'model' as const, usage };
    return {
      template: 'single' as const,
      reason: '',
      source: 'fallback' as const,
      fallback: answer.ok ? ('invalid_answer' as const) : answer.reason,
      usage,
    };
  };

  // A deleted team is never silently replaced by another way of working.
  const missingCorral = (request: AutoStart): AutoStartResult => ({
    runId: null,
    autoRoute: null,
    receipt: {
      ...conflict(request).receipt,
      error: { code: 'TARGET_NOT_FOUND', message: 'the chosen Corral no longer exists' },
    },
  });

  const run = async (
    request: AutoStart,
    context: AutoStartContext<S>,
    requestHash: string,
  ): Promise<AutoStartResult> => {
    const startRun: AutoStarterDeps<S>['startRun'] =
      context.goalWork || request.invokedSkill
        ? (body, signal, models, options) =>
            deps.startRun(body, signal, models, {
              ...options,
              goalWork: context.goalWork,
              invokedSkill: request.invokedSkill,
            })
        : deps.startRun;
    const signal = context.signal;
    if (signal?.aborted) throw cancelled();
    const criteria =
      request.criteria ?? (context.sessionCriteria?.length ? [...context.sessionCriteria] : null);
    if (typeof request.team === 'object' && request.team.flow) {
      const corral = (await deps.corral?.(request.team.corralId)) ?? null;
      if (signal?.aborted) throw cancelled();
      if (!corral) return missingCorral(request);
      const result = await startRun(
        {
          schemaVersion: '0.1',
          commandId: request.commandId,
          definition: {
            ...corral.definition,
            input: {
              ...corral.definition.input,
              brief: request.brief,
              ...(criteria ? { criteria } : {}),
              ...(request.taskScope ? { taskScope: request.taskScope } : {}),
              ...(request.verificationScope
                ? { verificationScope: request.verificationScope }
                : {}),
            },
          },
          mode: request.mode,
          autoRequestHash: requestHash,
          ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          ...(request.startFrom ? { startFrom: request.startFrom } : {}),
          ...(request.conversation ? { conversation: request.conversation } : {}),
          ...(request.references?.length ? { references: request.references } : {}),
        },
        signal,
        undefined,
        { flow: true },
      );
      return { ...result, autoRoute: null };
    }
    const external = Boolean(request.choice.externalAgent);
    const refused = external ? null : deps.precheck?.(request);
    if (refused) return { ...refused, autoRoute: null };
    const prepared = external
      ? undefined
      : context.preparedModels
        ? { ok: true as const, models: context.preparedModels }
        : deps.prepareModels?.(request);
    if (prepared && !prepared.ok)
      return {
        runId: null,
        autoRoute: null,
        receipt: { ...conflict(request).receipt, error: prepared.error },
      };
    const models = prepared?.models;
    if (request.team !== undefined || external) {
      const reported = deps.fileTools ? await deps.fileTools(request, signal) : undefined;
      const workspace = reported && typeof reported === 'object' ? reported : undefined;
      const fileTools = workspace
        ? workspace.mode !== 'none'
        : typeof reported === 'boolean'
          ? reported
          : context.fileTools;
      if (signal?.aborted) throw cancelled();
      // a live session with a working copy or a direct folder uses the built-in work style
      // unless one was chosen. The person's and project's defaults may still narrow it.
      // Simulated agents get none: a work style would only be simulated and would take their file tools away.
      const harness = external
        ? undefined
        : (request.harness ??
          (fileTools && request.mode === 'live'
            ? ((await deps.sessionHarness?.(request, signal)) ?? undefined)
            : undefined));
      if (signal?.aborted) throw cancelled();
      const common = {
        id: `conversation_${(request.sessionId ?? request.commandId).replace(/^session_/, '')}`,
        brief: request.brief,
        ...(request.taskScope ? { taskScope: request.taskScope } : {}),
        ...(request.verificationScope ? { verificationScope: request.verificationScope } : {}),
        ...(criteria ? { criteria } : {}),
        choice: request.choice,
        ...(harness ? { harness } : {}),
        ...(harness || external ? { commandTools: true } : {}),
        fileTools,
        ...(workspace ? { workspace } : {}),
      };
      let roster: ConversationRoster | undefined;
      let sourceTeam: CorralDefinition['sourceTeam'];
      if (external) roster = undefined;
      else if (request.team === 'auto') roster = autoRoster(common);
      else if (typeof request.team === 'object') {
        const corral = (await deps.corral?.(request.team.corralId)) ?? null;
        if (signal?.aborted) throw cancelled();
        if (!corral) return missingCorral(request);
        roster = corralRoster(corral.definition, harness);
        sourceTeam = {
          corralId: request.team.corralId,
          name: corral.definition.name,
          revision: corral.definitionRevision,
        };
      }
      const conversation = conversationDefinition({ ...common, ...(roster ? { roster } : {}) });
      const lead = conversation.roles[0];
      if (lead && !external && request.mode === 'live' && deps.webSearch) {
        lead.webSourcesOnly = true;
        lead.allowedWorkTools.push(...WEB_RESEARCH_TOOLS);
      }
      if (
        lead?.harness &&
        request.mode === 'live' &&
        request.sessionId &&
        !request.harness &&
        request.taskScope !== 'review_only' &&
        !models?.[lead.modelProfile]?.workerIsolation
      ) {
        const selected = deps.projectLead?.(request.sessionId, lead);
        if (selected) {
          if (sourceTeam) sourceTeam.inheritedHarness = lead.harness;
          Object.assign(lead, selected);
        }
      }
      const definition = context.sessionAdvisor
        ? withSessionAdvisor(conversation, context.sessionAdvisor)
        : conversation;
      if (sourceTeam) definition.sourceTeam = sourceTeam;
      // A saved team's roles may use other models; each must be prepared before the start.
      const profiles = piModelProfiles(definition);
      let teamModels = models;
      if (models && profiles.some((profile) => !models[profile])) {
        const again = deps.prepareModels?.(request, profiles);
        if (again && !again.ok)
          return {
            runId: null,
            autoRoute: null,
            receipt: {
              ...conflict(request).receipt,
              error: advisorModelError(definition, context.sessionAdvisor, again.error),
            },
          };
        teamModels = again?.models;
      }
      const result = await startRun(
        {
          schemaVersion: '0.1',
          commandId: request.commandId,
          definition,
          mode: request.mode,
          autoRequestHash: requestHash,
          ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          ...(request.startFrom ? { startFrom: request.startFrom } : {}),
          ...(request.conversation ? { conversation: request.conversation } : {}),
          ...(request.references?.length ? { references: request.references } : {}),
        },
        signal,
        teamModels,
        external ? { flow: true } : undefined,
      );
      return { ...result, autoRoute: null };
    }
    const outrider = context.routeAdvisor ?? null;
    let routeModels = models;
    if (outrider && models && !models[outrider.modelProfile]) {
      const again = deps.prepareModels?.(request, [
        request.choice.modelProfile,
        outrider.modelProfile,
      ]);
      if (again && !again.ok)
        return {
          runId: null,
          autoRoute: null,
          receipt: {
            ...conflict(request).receipt,
            error: again.error.message.startsWith(`${outrider.modelProfile}: `)
              ? { ...again.error, message: `Advisor model ${again.error.message}` }
              : again.error,
          },
        };
      routeModels = again?.models;
    }
    const chosen = await choose(request, signal, models);
    if (signal?.aborted) throw cancelled();
    const autoRoute: AutoRoute = {
      ...chosen,
      ...(request.harness ? { harness: { ...request.harness } } : {}),
      templateVersion: AUTO_TEMPLATE_VERSION,
      modelProfile: request.choice.modelProfile,
      ...(request.choice.reasoning ? { reasoning: request.choice.reasoning } : {}),
      inputHash: bytesToHex(sha256(utf8ToBytes(request.brief))),
      requestHash,
    };
    const template = autoDefinition({
      id: `auto_${(request.sessionId ?? request.commandId).replace(/^session_/, '')}`,
      template: autoRoute.template,
      brief: request.brief,
      ...(request.taskScope ? { taskScope: request.taskScope } : {}),
      ...(request.verificationScope ? { verificationScope: request.verificationScope } : {}),
      ...(criteria ? { criteria } : {}),
      choice: request.choice,
      ...(request.harness ? { harness: request.harness } : {}),
      fileTools: context.fileTools,
      ...(request.harness ? { commandTools: true } : {}),
    });
    const definition = outrider ? withRouteAdvisor(template, outrider) : template;
    const result = await startRun(
      {
        schemaVersion: '0.1',
        commandId: request.commandId,
        definition,
        mode: request.mode,
        ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.startFrom ? { startFrom: request.startFrom } : {}),
        ...(request.conversation ? { conversation: request.conversation } : {}),
        ...(request.references?.length ? { references: request.references } : {}),
        autoRoute,
      },
      signal,
      routeModels,
    );
    return { ...result, autoRoute: result.runId ? autoRoute : null };
  };

  return {
    start(input: AutoStart, context: AutoStartContext<S>): Promise<AutoStartResult> {
      const request = { ...input, choice: currentAutoModelChoice(input.choice) };
      const requestHash = sha256Hex(canonicalJson(request));
      const previous = deps.previousStart?.(request.commandId, requestHash, request);
      if (previous)
        return Promise.resolve(
          previous.autoRoute?.requestHash &&
            !matchesAutoRequestHash(previous.autoRoute.requestHash, requestHash, request)
            ? conflict(request, previous.runId ?? 'none')
            : previous,
        );
      const running = pending.get(request.commandId);
      if (running)
        return running.requestHash === requestHash
          ? running.result
          : Promise.resolve(conflict(request));
      const work = run(request, context, requestHash).finally(() =>
        pending.delete(request.commandId),
      );
      pending.set(request.commandId, { requestHash, result: work });
      return work;
    },
  };
}
