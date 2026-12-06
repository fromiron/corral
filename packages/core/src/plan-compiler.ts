import {
  CorralDefinition,
  Identifier,
  PlanCriterion,
  PlanExecutionOptions,
  TEAM_CRITERIA_MAX_COUNT,
  TEAM_LIMITS,
  TEAM_SLOTS,
  TeamPlan,
  type TeamSlot,
} from '@corral/contracts';
import { z } from 'zod';
import { draftFromPlan } from './team-draft.ts';

const Input = z.strictObject({
  corralId: Identifier,
  name: TeamPlan.shape.name,
  brief: TeamPlan.shape.brief,
  criteria: z.array(PlanCriterion).max(100),
  options: PlanExecutionOptions,
  savedDefinition: z
    .strictObject({ revision: z.int().positive(), definition: CorralDefinition })
    .optional(),
  registeredScenarioIds: z.array(Identifier).optional(),
});
export type PlanCompilerInput = z.infer<typeof Input>;
const conflict = (field: string, reason: string, suggestion?: string) => ({
  ok: false as const,
  code: 'PLAN_CONFLICT' as const,
  field,
  reason,
  ...(suggestion ? { suggestion } : {}),
});
const distinct = (items: readonly string[]) => new Set(items).size === items.length;
export function planCriteriaLimit(lines: readonly string[]) {
  const maxCount = TEAM_CRITERIA_MAX_COUNT,
    maxLength = TEAM_LIMITS.criterion;
  const offendingIndices = lines.flatMap((text, i) =>
    i >= maxCount || text.length > maxLength ? [i] : [],
  );
  return offendingIndices.length
    ? {
        ok: false as const,
        code: 'CRITERIA_LIMIT_EXCEEDED' as const,
        total: lines.length,
        maxCount,
        maxLength,
        offendingIndices,
      }
    : null;
}
export function compilePlanOptions(input: PlanCompilerInput) {
  const parsed = Input.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return conflict(issue.path.join('.'), 'invalid_input');
  }
  const { options, criteria, savedDefinition } = parsed.data;
  if (options.reviewRounds !== undefined && options.pattern === 'single')
    return conflict('reviewRounds', 'requires_review_pattern', 'write_review');
  if (
    options.proofScenarioId &&
    !parsed.data.registeredScenarioIds?.includes(options.proofScenarioId)
  )
    return conflict('proofScenarioId', 'unknown_scenario');
  if (options.savedCorral || savedDefinition) {
    if (
      !options.savedCorral ||
      !savedDefinition ||
      savedDefinition.definition.id !== options.savedCorral.corralId ||
      savedDefinition.revision !== options.savedCorral.revision
    )
      return conflict('savedCorral', 'revision_mismatch');
  }
  const slots: readonly TeamSlot[] = TEAM_SLOTS[options.pattern];
  const included = options.includedSlots ?? slots;
  if (!included.length || !distinct(included) || included.some((s) => !slots.includes(s)))
    return conflict('includedSlots', 'invalid_pattern_slots');
  const omitReview = options.pattern !== 'single' && !included.includes('reviewer');
  if (omitReview && !included.includes('writer'))
    return conflict('includedSlots', 'writer_required');
  if (!omitReview && included.length !== slots.length)
    return conflict('includedSlots', 'review_loop_requires_entry_and_writer');
  if (omitReview && options.reviewRounds) return conflict('reviewRounds', 'reviewer_disabled');
  if (Object.keys(options.slotModels ?? {}).some((s) => !included.includes(s as TeamSlot)))
    return conflict('slotModels', 'slot_not_in_plan');
  if (!distinct(criteria.map((c) => c.itemId))) return conflict('criteria', 'duplicate_item');
  const source = new Map(criteria.map((c) => [c.itemId, c]));
  const ids = options.selectedCriterionIds ?? criteria.map((c) => c.itemId);
  const edited = new Map((options.editedCriteria ?? []).map((c) => [c.itemId, c]));
  if (!distinct(ids) || ids.some((id) => !source.has(id)))
    return conflict('selectedCriterionIds', 'invalid_selection');
  if (
    edited.size !== (options.editedCriteria ?? []).length ||
    [...edited.keys()].some((id) => !ids.includes(id))
  )
    return conflict('editedCriteria', 'invalid_selection');
  const selected = ids.map((id) => edited.get(id) ?? source.get(id)!);
  const limit = planCriteriaLimit(selected.map((c) => c.text));
  if (limit) return limit;
  if (!selected.length) return conflict('selectedCriterionIds', 'at_least_one_required');
  const duties = {
    worker: 'Complete the requested work.',
    planner: 'Plan the work.',
    researcher: 'Collect evidence for the brief.',
    writer: 'Write the requested result.',
    reviewer: 'Review the result against the criteria.',
  };
  const plan: TeamPlan = {
    name: parsed.data.name,
    brief: parsed.data.brief,
    pattern: options.pattern,
    criteria: selected.map((c) => c.text),
    roles: slots.map((slot) => ({ slot, name: slot, duty: duties[slot] })),
    finalApproval: options.finalApproval,
    ...(options.reviewRounds ? { reviewRounds: options.reviewRounds } : {}),
    ...(options.outrider?.enabled ? { outrider: options.outrider.mode } : {}),
  };
  const draft = savedDefinition
    ? { definition: savedDefinition.definition }
    : draftFromPlan(plan, input.corralId);
  const definition = draft.definition;
  if (savedDefinition && omitReview) return conflict('includedSlots', 'cannot_remove_saved_steps');
  if (options.savedCorral)
    definition.sourceTeam = { ...options.savedCorral, name: definition.name };
  definition.input = { ...definition.input, brief: plan.brief, criteria: plan.criteria };
  if (omitReview) {
    const agents = definition.nodes.filter(
      (n) => n.type === 'agent' && included.includes(n.roleId as TeamSlot),
    );
    const output = definition.nodes.find((n) => n.type === 'output')!;
    const writer = agents.find((n) => n.type === 'agent' && n.roleId === 'writer');
    if (writer?.type !== 'agent' || writer.invocation !== 'scheduled')
      return conflict('includedSlots', 'writer_required');
    delete writer.parentId;
    writer.inputBindings = writer.inputBindings.filter(
      (b) =>
        b.kind === 'run_input' ||
        (b.kind === 'task_output' && agents.some((n) => n.id === b.sourceNodeId)),
    );
    definition.nodes = [...agents, output];
    definition.entryNodeId = agents[0]!.id;
    definition.controlEdges = definition.nodes.slice(1).map((node, i) => ({
      id: `edge_${i}`,
      source: definition.nodes[i]!.id,
      sourcePort: 'out',
      target: node.id,
      targetPort: 'in',
    }));
    definition.roles = definition.roles.filter((r) => included.includes(r.id as TeamSlot));
  }
  for (const [slot, profile] of Object.entries(options.slotModels ?? {})) {
    const role = definition.roles.find((r) => r.id === slot);
    if (!role) return conflict('slotModels', 'unknown_saved_role');
    role.modelProfile = profile;
  }
  const loops = definition.nodes.filter((n) => n.type === 'loop');
  if (options.reviewRounds) {
    if (loops.length !== 1) return conflict('reviewRounds', 'requires_one_review_loop');
    loops[0]!.maxIterations = options.reviewRounds;
  }
  for (const node of definition.nodes)
    if (node.type === 'output') node.requireApproval = options.finalApproval;
  if (savedDefinition && options.outrider) return conflict('outrider', 'configured_by_saved_team');
  if (definition.sharedOutrider && options.outrider?.enabled) {
    definition.sharedOutrider.modelProfile = options.outrider.modelProfile;
    if (options.outrider.mode === 'required_review') {
      if (options.pattern === 'single' || omitReview)
        return conflict('outrider.mode', 'requires_review_pattern', 'write_review');
      const reviewer = definition.roles.find((role) => role.id === 'reviewer')!;
      if (
        options.slotModels?.reviewer &&
        options.slotModels.reviewer !== options.outrider.modelProfile
      )
        return conflict('slotModels.reviewer', 'requires_outrider_model');
      reviewer.modelProfile = options.outrider.modelProfile;
      reviewer.prompt = definition.sharedOutrider.principles;
      const output = definition.nodes.find((node) => node.type === 'output')!;
      output.requiredReviews = [
        {
          bindingName: 'draft',
          sourceNodeId: 'write',
          loopNodeId: 'review_loop',
          reviewerNodeId: 'review',
          decisionNodeId: 'review_decision',
        },
      ];
      definition.controlEdges = definition.controlEdges.filter(
        (edge) => edge.source !== 'review_loop' || edge.sourcePort !== 'exhausted',
      );
    }
  }
  const breakpoints: string[] = [];
  for (const id of options.breakpoints ?? []) {
    const node =
      definition.nodes.find((n) => n.id === id) ??
      definition.nodes.find((n) => n.type === 'agent' && n.roleId === id);
    if (
      !node ||
      !(node.type === 'decision' || (node.type === 'agent' && node.invocation === 'scheduled'))
    )
      return conflict('breakpoints', 'unknown_step');
    if (!breakpoints.includes(node.id)) breakpoints.push(node.id);
  }
  return {
    ok: true as const,
    draft,
    selectedCriteria: selected,
    leftOutCriteria: criteria.filter((c) => !ids.includes(c.itemId)),
    breakpoints,
    ...(options.savedCorral ? { savedCorral: options.savedCorral } : {}),
    ...(options.proofScenarioId ? { proofScenarioId: options.proofScenarioId } : {}),
  };
}
