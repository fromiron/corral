import {
  type AgentConfig,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  type EventPayload,
  FILE_TOOLS,
  hashlineEffectPaths,
  Identifier,
  isReportTool,
  type PermissionMode,
  type ResolvedPermissionMode,
  ResourcePath,
  type RestorePointUnavailable,
  type ToolDescriptor,
  type ToolGrantBasis,
  type ToolGrantTarget,
  type ToolPermissionPlan,
  type ToolPermissionPolicy,
  type ToolProposal,
  type ToolRuleMatch,
} from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { isSecretName } from './credential-file.ts';
import type { ConversationGrantKey } from './store/run-store.ts';

const managedEdits = new Set([
  'write_file',
  'delete_file',
  'move_file',
  'edit',
  'write',
  'edit_hashline',
]);
export const acceptsOwnedTool = (name: string) =>
  managedEdits.has(name) || ['preview_app', 'preview_action', 'run_check'].includes(name);

export interface PermissionDefaults {
  conversation?: PermissionMode | null;
  project?: PermissionMode | null;
  personal?: PermissionMode | null;
}

export function resolvePermissionMode(
  defaults: PermissionDefaults,
  request?: PermissionMode,
): ResolvedPermissionMode {
  if (request) return { mode: request, source: 'request' };
  if (defaults.conversation) return { mode: defaults.conversation, source: 'conversation' };
  if (defaults.project) return { mode: defaults.project, source: 'project' };
  if (defaults.personal) return { mode: defaults.personal, source: 'personal' };
  return { mode: 'auto', source: 'builtin' };
}

type PolicyAction = 'allow' | 'ask' | 'deny';
export function toolPermission(
  policies: EffectiveHarnessSnapshot['permissionPolicies'],
  proposal: ToolProposal,
  descriptorHash: string | undefined,
  mode: PermissionMode = 'legacy',
  descriptor?: ToolDescriptor,
  target?: 'owned_worktree' | 'registered_preview',
): { action: PolicyAction; matches: ToolRuleMatch[]; namedAsk?: true } {
  if (isReportTool(proposal.name) && (!descriptor || descriptor.source === 'corral'))
    return { action: 'allow', matches: [] };
  const matches: ToolRuleMatch[] = [];
  let action: PolicyAction = 'allow';
  let namedAsk = false;
  for (const [policyIndex, policy] of (policies ?? []).entries()) {
    const candidates = policy.rules.filter(
      (rule) =>
        rule.tool === proposal.name &&
        (!rule.descriptorHash || rule.descriptorHash === descriptorHash) &&
        Object.entries(rule.arguments ?? {}).every(
          ([key, value]) => Object.hasOwn(proposal.args, key) && proposal.args[key] === value,
        ) &&
        (!rule.path || matchesPathRule(proposal, rule)),
    );
    if (candidates.some((rule) => rule.action === 'deny')) return { action: 'deny', matches: [] };
    const specificity = (rule: ToolPermissionPolicy['rules'][number]) =>
      Object.keys(rule.arguments ?? {}).length +
      Number(Boolean(rule.path)) +
      Number(Boolean(rule.descriptorHash));
    candidates.sort(
      (a, b) =>
        specificity(b) - specificity(a) || Number(b.action === 'ask') - Number(a.action === 'ask'),
    );
    const rule = candidates[0];
    const result = rule?.action ?? policy.default;
    if (result === 'deny') return { action: 'deny', matches: [] };
    if (result === 'ask') action = 'ask';
    if (rule?.action === 'ask') namedAsk = true;
    if (rule?.action === 'allow') {
      const conditions = Object.keys(rule.arguments ?? {})
        .sort()
        .map((key) => `${key}=…`);
      if (rule.path) conditions.push(`${rule.path.argument}^=…`);
      const displayText = conditions.length ? `${rule.tool}(${conditions.join(', ')})` : rule.tool;
      matches.push({
        policyIndex,
        ruleIndex: policy.rules.indexOf(rule),
        displayText: displayText.slice(0, 200),
      });
    }
  }
  if (
    managedEdits.has(proposal.name) &&
    (!descriptor || descriptor.source === 'corral') &&
    protectedFileMutation(proposal)
  )
    return { action: 'ask', namedAsk: true, matches: [] };
  return {
    action: action === 'ask' ? action : modePermission(proposal, mode, descriptor, target),
    ...(namedAsk ? { namedAsk: true as const } : {}),
    matches,
  };
}

export function automaticCheckSelection(
  ids: string[],
  harness: EffectiveHarnessSnapshot | null | undefined,
  mode: PermissionMode,
  resolve: (id: string) => EffectiveHarnessSnapshot['projectTools'],
) {
  if (harness && !harness.allowedTools.includes('run_check')) return;
  const descriptor = harness?.tools.find((tool) => tool.name === 'run_check');
  const hash = descriptor && toolDescriptorHash(descriptor);
  let selection: EffectiveHarnessSnapshot['projectTools'];
  for (const commandId of ids) {
    const permission = toolPermission(
      harness?.permissionPolicies,
      { name: 'run_check', args: { commandId } },
      hash,
      mode,
      descriptor,
      'owned_worktree',
    );
    if (permission.action !== 'allow') continue;
    try {
      const check = resolve(commandId);
      if (!check?.checkIds.includes(commandId)) continue;
      selection ??= { ...check, checkIds: [] };
      selection.checkIds.push(commandId);
    } catch (error) {
      if (error instanceof Error && error.name === 'SqliteError') throw error;
    }
  }
  return selection;
}

function protectedFileMutation({ name, args }: ToolProposal): boolean {
  const paths =
    name === 'move_file'
      ? [args.from, args.to]
      : name === 'edit_hashline'
        ? hashlineEffectPaths(args)
        : [args.path];
  if (!paths) return true;
  return paths.some((path) => {
    if (typeof path !== 'string') return false;
    const name = path
      .split('/')
      .filter((part) => part && part !== '.')
      .at(-1);
    return !!name && (name.toLowerCase().startsWith('.env') || isSecretName(name));
  });
}

function modePermission(
  proposal: ToolProposal,
  mode: PermissionMode,
  descriptor?: ToolDescriptor,
  target?: 'owned_worktree' | 'registered_preview',
): PolicyAction {
  if (mode === 'auto') return 'allow';
  if (mode === 'legacy')
    return ['generate_image', 'preview_app', 'preview_action'].includes(proposal.name)
      ? 'ask'
      : 'allow';
  if (mode === 'accept_checks') {
    if (
      acceptsOwnedTool(proposal.name) ||
      (target === 'registered_preview' && proposal.name === 'run_command')
    )
      return target && (!descriptor || descriptor.source === 'corral') ? 'allow' : 'ask';
    if (descriptor?.sideEffect === 'unknown' || proposal.name === 'preview_file') return 'ask';
  }
  if (
    (!descriptor || descriptor.source === 'corral') &&
    [
      'write_artifact',
      'submit_result',
      'update_plan',
      'ask_user',
      'spawn_subagents',
      'await_tasks',
      'ask',
      'reply',
      'read_artifact',
      'ask_advisor',
    ].includes(proposal.name)
  )
    return 'allow';
  const processes = [
    'run_command',
    'run_check',
    'lsp_query',
    'generate_image',
    'preview_app',
    'preview_action',
  ];
  if (managedEdits.has(proposal.name)) return mode === 'ask' ? 'ask' : 'allow';
  if (processes.includes(proposal.name) || (descriptor && descriptor.sideEffect !== 'none'))
    return 'ask';
  return 'allow';
}

function matchesPathRule(
  proposal: ToolProposal,
  rule: ToolPermissionPolicy['rules'][number],
): boolean {
  if (!rule.path) return true;
  if (proposal.name !== 'edit_hashline' || rule.path.argument !== 'path')
    return withinPath(proposal.args[rule.path.argument], rule.path.prefix);
  const paths = hashlineEffectPaths(proposal.args);
  if (!paths) return rule.action !== 'allow';
  return rule.action === 'allow'
    ? paths.every((path) => withinPath(path, rule.path!.prefix))
    : paths.some((path) => withinPath(path, rule.path!.prefix));
}

function withinPath(value: unknown, prefix: string): boolean {
  const path = ResourcePath.safeParse(value);
  return path.success && (path.data === prefix || path.data.startsWith(`${prefix}/`));
}

export type ToolApprovalGrant = {
  approvalId: string;
  fingerprint: string;
} & (
  | { kind: 'approval'; conversation?: ConversationGrantKey; summary?: string }
  | { kind: 'conversation_grant'; originRunId: string; conversation: ConversationGrantKey }
);

export function grantPolicyIdentity(
  harness: EffectiveHarnessSnapshot | null | undefined,
  role: AgentConfig,
) {
  return hash({
    work: role.allowedWorkTools,
    collaboration: role.allowedCollaborationTools,
    external: role.externalAgentId ?? null,
    mcp: role.mcpTools ?? [],
    policy: harness?.policy ?? null,
    rules: harness?.permissionPolicies ?? [],
    layers: harness?.layers ?? harness?.binding ?? null,
    allowedTools: harness?.allowedTools ?? [],
    descriptors: harness?.tools ?? [],
    resources: harness?.resources.filter((resource) => resource.kind === 'extension') ?? [],
    projectTools: harness?.projectTools ?? null,
  });
}
export interface DispatchTarget {
  kind: ToolGrantTarget['kind'];
  id: string;
  name?: string;
  targetLease?: string;
  configRevision?: number;
  fingerprint?: string;
  trusted?: boolean;
  matches?: ToolRuleMatch[];
  approval?: ToolApprovalGrant;
  restorePointUnavailable?: RestorePointUnavailable;
}
export const brokerFileTool = (name: string) =>
  (FILE_TOOLS as readonly string[]).includes(name) ||
  ['edit', 'write', 'read_hashline', 'edit_hashline'].includes(name);

export function toolGrantPayload(
  input: ResolvedPermissionMode & {
    runId: string;
    executionId: string;
    attemptNo: number;
    toolCallId: string;
    proposal: ToolProposal;
    recordedArgs: Record<string, unknown>;
    descriptor: ToolDescriptor | undefined;
    harness: EffectiveHarnessSnapshot | null | undefined;
    matches: ToolRuleMatch[];
    approved: ToolApprovalGrant | null;
    subject: DispatchTarget | undefined;
  },
): EventPayload<'tool.authorized'> {
  const { runId, executionId, attemptNo, toolCallId, proposal, descriptor, harness } = input;
  const artifact =
    proposal.name === 'read_artifact' && Identifier.safeParse(proposal.args.artifactVersionId);
  const subject: DispatchTarget =
    input.subject ??
    (artifact && artifact.success
      ? { kind: 'artifact', id: artifact.data }
      : { kind: 'execution', id: executionId });
  const file = brokerFileTool(proposal.name) || proposal.name === 'read';
  const path = file && ResourcePath.safeParse(input.recordedArgs.path);
  const basename = path && path.success ? path.data.split('/').at(-1) : undefined;
  const named = subject.name && Object.values(input.recordedArgs).includes(subject.name);
  const name = named ? subject.name : basename && basename.length <= 200 ? basename : undefined;
  const id =
    ['project_tool', 'image_profile'].includes(subject.kind) &&
    !Object.values(input.recordedArgs).includes(subject.id)
      ? `target_${hash([subject.kind, subject.id])}`
      : subject.id;
  const target = {
    tool: proposal.name,
    kind: subject.kind,
    id,
    ...(name ? { name } : {}),
    argumentsHash: hash(proposal.args),
  };
  const approval = input.approved;
  const common = {
    executionId,
    attemptNo,
    toolCallId,
    target,
    ...(subject.restorePointUnavailable
      ? { restorePointUnavailable: subject.restorePointUnavailable }
      : {}),
    fingerprint:
      approval?.fingerprint ??
      subject.fingerprint ??
      hash({
        runId,
        target,
        descriptor: descriptor ?? null,
        snapshot: harness?.snapshotHash ?? null,
      }),
  };
  if (approval)
    return {
      ...common,
      approvalId: approval.approvalId,
      basis:
        approval.kind === 'conversation_grant'
          ? { kind: approval.kind, originRunId: approval.originRunId }
          : { kind: 'approval' },
    };
  const policy: Omit<ToolGrantBasis, 'kind'> = {
    mode: input.mode,
    source: input.source,
    policyVersion: harness ? 'role-allowlist@2' : 'role-allowlist@1',
    ...(harness
      ? { harness: { snapshotHash: harness.snapshotHash, policyRevision: harness.policyRevision } }
      : {}),
  };
  const matches = subject.matches ?? input.matches;
  const basis: ToolGrantBasis = matches.length
    ? { ...policy, kind: 'rule', matches }
    : { ...policy, kind: subject.trusted ? 'trust' : 'mode' };
  return {
    ...common,
    basis,
    ...(subject.targetLease ? { targetLease: subject.targetLease } : {}),
    ...(subject.configRevision !== undefined ? { configRevision: subject.configRevision } : {}),
  };
}

export const toolDescriptorHash = (descriptor: ToolDescriptor) => hash(descriptor);
const hash = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
export function toolPermissionPlan(
  snapshot: Pick<EffectiveHarnessSnapshot, 'snapshotHash' | 'policyRevision'>,
  descriptor: ToolDescriptor,
  args: Record<string, unknown>,
): ToolPermissionPlan {
  const details = {
    purpose: 'tool' as const,
    descriptor,
    arguments: args,
    descriptorHash: hash(descriptor),
    argumentsHash: hash(args),
    snapshotHash: snapshot.snapshotHash,
    policyRevision: snapshot.policyRevision,
  };
  return { ...details, fingerprint: hash(details) };
}
export function commandGrantFingerprint(plan: ToolPermissionPlan, launchFingerprint: string) {
  return hash({
    purpose: plan.purpose,
    descriptorHash: plan.descriptorHash,
    snapshotHash: plan.snapshotHash,
    policyRevision: plan.policyRevision,
    launchFingerprint,
  });
}
export function validToolPermissionPlan(plan: ToolPermissionPlan): boolean {
  return (
    canonicalJson(plan) === canonicalJson(toolPermissionPlan(plan, plan.descriptor, plan.arguments))
  );
}
