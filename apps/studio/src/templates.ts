import { type CorralDefinition, FILE_TOOLS, isWorkAgent } from '@corral/contracts';
import {
  type CorralRepository,
  type CorralSummary,
  compileDefinition,
  DEFAULT_PROJECT_ID,
  type PlanStep,
  type RolePresetId,
  type RoleWording,
  TEAM_TEMPLATE_IDS,
  TEAM_TEMPLATE_ROLES,
  type TeamTemplateId,
  type TeamTemplateLabels,
  type TeamTemplateWording,
  type TeamWording,
  teamTemplate,
} from '@corral/core';
import { emptyDraft } from '@corral/react';
import { useMemo } from 'react';
import { useMessages } from 'use-intl';
import { type DemoTemplateId, templateForWorkspace } from './demo/templates.ts';
import type { WorkspacesClient } from './demo/workspaces-client.ts';

export type WorkspaceTemplateId = DemoTemplateId | TeamTemplateId | 'blank';

/** The library's templates in the order it shows them (docs/specs/features/library.md). */
export const WORKSPACE_TEMPLATES: readonly WorkspaceTemplateId[] = [
  'starter',
  'implement-review',
  'feature',
  'bug-fix',
  'refactor',
  'performance',
  'build-and-break',
  'adversarial-review',
  'tech-decision',
  'code-investigation',
  'research-team',
  'blank',
];

const isTeamTemplate = (id: WorkspaceTemplateId): id is TeamTemplateId =>
  (TEAM_TEMPLATE_IDS as readonly string[]).includes(id);

/** The wording of a template the demo also opens: every role and node, by id. */
interface DemoWording {
  name: string;
  brief: string;
  criteria: string[];
  roles: Record<string, RoleWording>;
  nodes: Record<string, string>;
}

/** The messages a template is written in: its name, and its roles' names and duties. */
interface TemplateMessages {
  Workspace: { newName: string; template: Record<string, { name: string }> };
  TeamTemplates: {
    presets: Record<RolePresetId, RoleWording>;
    labels: TeamTemplateLabels;
    templates: Record<
      TeamTemplateId,
      { brief: string; criteria: Record<string, string>; roles?: Record<string, RoleWording> }
    > &
      Record<
        DemoTemplateId,
        {
          brief: string;
          criteria: Record<string, string>;
          roles: Record<string, RoleWording>;
          nodes: Record<string, string>;
        }
      >;
  };
}

/** What a template needs from the screen language. */
export interface TemplateText {
  /** A blank team's name. */
  blankName: string;
  /** The wording of a template built from role presets. */
  wording: (id: TeamTemplateId) => TeamTemplateWording;
  /** The wording of a template the demo also opens, which the demo keeps in English. */
  demo: (id: DemoTemplateId) => DemoWording;
}

/** A template's own role wording, else its preset's. */
export function templateText(messages: unknown): TemplateText {
  const { Workspace, TeamTemplates } = messages as TemplateMessages;
  return {
    blankName: Workspace.newName,
    demo: (id) => {
      const own = TeamTemplates.templates[id];
      return {
        name: Workspace.template[id]?.name ?? id,
        brief: own.brief,
        criteria: Object.values(own.criteria),
        roles: own.roles,
        nodes: own.nodes,
      };
    },
    wording: (id) => {
      const own = TeamTemplates.templates[id];
      const presets: Readonly<Record<string, RolePresetId>> = TEAM_TEMPLATE_ROLES[id];
      return {
        name: Workspace.template[id]?.name ?? id,
        brief: own.brief,
        criteria: Object.values(own.criteria),
        roles: Object.fromEntries(
          Object.entries(presets).map(([roleId, preset]) => [
            roleId,
            own.roles?.[roleId] ?? TeamTemplates.presets[preset],
          ]),
        ) as TeamTemplateWording['roles'],
        labels: TeamTemplates.labels,
      };
    },
  };
}

export function useTemplateText(): TemplateText {
  const messages = useMessages();
  return useMemo(() => templateText(messages), [messages]);
}

/** The words the team assistant's proposals use: the step labels a drafted plan names. */
export function draftWording(messages: unknown): Pick<TeamWording, 'labels'> {
  return (messages as { TeamDraft: { wording: Pick<TeamWording, 'labels'> } }).TeamDraft.wording;
}

/** The definition a template saves, under `corralId`. */
export function templateDefinition(
  id: WorkspaceTemplateId,
  corralId: string,
  text: TemplateText,
): CorralDefinition {
  if (id === 'blank')
    return {
      ...emptyDraft(corralId, text.blankName).definition,
      input: { brief: '', criteria: [] },
    };
  if (isTeamTemplate(id)) return teamTemplate(id, corralId, text.wording(id));
  return demoDefinition(id, corralId, text.demo(id));
}

/** The demo's team with the same structure, worded in the screen language. */
function demoDefinition(
  id: DemoTemplateId,
  corralId: string,
  wording: DemoWording,
): CorralDefinition {
  const { definition } = templateForWorkspace(id, corralId);
  return {
    ...definition,
    name: wording.name,
    input: { ...definition.input, brief: wording.brief, criteria: wording.criteria },
    roles: definition.roles.map((role) => {
      const own = wording.roles[role.id];
      if (!own) return role;
      // The single agent's prompt is its duty alone, as a new agent's is.
      return {
        ...role,
        name: own.name,
        prompt: id === 'starter' ? own.duty : role.prompt,
      };
    }),
    nodes: definition.nodes.map((node) => ({
      ...node,
      label: wording.nodes[node.id] ?? node.label,
      ...(isWorkAgent(node) && node.stepInstruction !== undefined
        ? { stepInstruction: wording.roles[node.roleId]?.duty ?? node.stepInstruction }
        : {}),
    })),
  };
}

export interface TeamShapeRole {
  name: string;
  /** The roles this one hands work to or asks, which run only when called. */
  calls: string[];
}

/** One step of a team's shape, as a template card draws it (docs/specs/features/library.md). */
export type TeamShapeStep =
  | ({ kind: 'role' } & TeamShapeRole)
  | { kind: 'together'; roles: TeamShapeRole[] }
  | { kind: 'loop'; rounds: number | null; steps: TeamShapeStep[] };

export function teamShape(definition: CorralDefinition): TeamShapeStep[] {
  const compiled = compileDefinition(definition);
  if (!compiled.ok) return [];
  const { plan } = compiled;
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  const roleName = (roleId: string) =>
    definition.roles.find((role) => role.id === roleId)?.name ?? roleId;
  const branchOf = new Map<string, string>();
  for (const step of Object.values(plan.steps))
    for (const [port, targets] of Object.entries(portsOf(step)))
      if (targets.length > 1)
        for (const target of targets) branchOf.set(target.nodeId, `${step.nodeId}:${port}`);
  const drawn = new Set<string>();
  for (const nodeId of plan.order) {
    const step = plan.steps[nodeId];
    if (step?.kind === 'agent') drawn.add(step.roleId);
  }
  const callsOf = (nodeId: string) =>
    definition.capabilityLinks.flatMap((link) => {
      const called = nodes.get(link.targetNodeId);
      if (link.sourceNodeId !== nodeId || link.kind === 'advise' || called?.type !== 'agent')
        return [];
      if (drawn.has(called.roleId)) return [];
      drawn.add(called.roleId);
      return [roleName(called.roleId)];
    });
  const loopsAround = (nodeId: string) => {
    const loops: { id: string; rounds: number | null }[] = [];
    const walked = new Set<string>();
    for (
      let at = nodes.get(nodeId)?.parentId;
      at && !walked.has(at);
      at = nodes.get(at)?.parentId
    ) {
      walked.add(at);
      const box = nodes.get(at);
      if (box?.type === 'loop') loops.unshift({ id: at, rounds: box.maxIterations ?? null });
    }
    return loops;
  };

  const shape: TeamShapeStep[] = [];
  const open: { id: string; steps: TeamShapeStep[] }[] = [];
  const forkOf = new WeakMap<TeamShapeStep, string>();
  const placed = new Set<string>();
  for (const nodeId of plan.order) {
    const step = plan.steps[nodeId];
    if (step?.kind !== 'agent' || placed.has(step.roleId)) continue;
    placed.add(step.roleId);
    const loops = loopsAround(nodeId);
    let shared = 0;
    while (shared < open.length && open[shared]?.id === loops[shared]?.id) shared++;
    open.length = shared;
    for (const loop of loops.slice(shared)) {
      const steps: TeamShapeStep[] = [];
      (open.at(-1)?.steps ?? shape).push({ kind: 'loop', rounds: loop.rounds, steps });
      open.push({ id: loop.id, steps });
    }
    const into = open.at(-1)?.steps ?? shape;
    const role = { name: roleName(step.roleId), calls: callsOf(nodeId) };
    const fork = branchOf.get(nodeId);
    const last = into.at(-1);
    if (fork && last?.kind === 'together' && forkOf.get(last) === fork) last.roles.push(role);
    else if (fork) {
      const together: TeamShapeStep = { kind: 'together', roles: [role] };
      forkOf.set(together, fork);
      into.push(together);
    } else into.push({ kind: 'role', ...role });
  }
  const alone = (steps: TeamShapeStep[]): TeamShapeStep[] =>
    steps.map((step) =>
      step.kind === 'loop'
        ? { ...step, steps: alone(step.steps) }
        : step.kind === 'together' && step.roles.length === 1 && step.roles[0]
          ? { kind: 'role', ...step.roles[0] }
          : step,
    );
  return alone(shape);
}

function portsOf(step: PlanStep): Record<string, { nodeId: string }[]> {
  switch (step.kind) {
    case 'agent':
      return { out: step.next, error: step.error };
    case 'decision':
      return step.branches;
    case 'loop':
      return { body: step.body, next: step.next, exhausted: step.exhausted };
    case 'team':
      return { body: step.body, next: step.next };
    case 'join':
      return { out: step.next };
    case 'output':
      return {};
  }
}

export function templateCopyName(
  name: string,
  projectId: string,
  corrals: readonly Pick<CorralSummary, 'name' | 'projectId'>[],
): string {
  const names = new Set(
    corrals.filter((team) => team.projectId === projectId).map((team) => team.name),
  );
  let uniqueName = name;
  for (let suffix = 2; names.has(uniqueName); suffix++) uniqueName = `${name} (${suffix})`;
  return uniqueName;
}

/** A conversation (or demo seed) materializes its chosen runnable template immediately. */
export async function createFromTemplate(
  repository: CorralRepository,
  id: Exclude<WorkspaceTemplateId, 'blank'>,
  text: TemplateText,
  projectId?: string,
): Promise<{ ok: true; corralId: string } | { ok: false; message: string }> {
  const definition = templateDefinition(id, id.replaceAll('-', '_'), text);
  const uniqueName = templateCopyName(
    definition.name,
    projectId ?? DEFAULT_PROJECT_ID,
    await repository.list(),
  );
  const result = await repository.save({
    definition: { ...definition, name: uniqueName },
    expectedDefinitionRevision: null,
    ...(projectId ? { projectId } : {}),
  });
  return result.ok
    ? { ok: true, corralId: result.record.corralId }
    : { ok: false, message: result.message };
}

/**
 * Example projects for the in-browser demo: two projects, a team each and
 * six sessions with their purposes. Simulated runs only; nothing here is a real record.
 */
export async function createDemoExamples(
  repository: CorralRepository,
  workspaces: WorkspacesClient | null,
  text: {
    projects: [string, string];
    sessions: [string, string, string, string, string, string];
    templates: TemplateText;
  },
): Promise<string | null> {
  const plan: { name: string; template: DemoTemplateId; sessions: string[] }[] = [
    { name: text.projects[0], template: 'research-team', sessions: text.sessions.slice(0, 3) },
    { name: text.projects[1], template: 'starter', sessions: text.sessions.slice(3, 6) },
  ];
  let first: string | null = null;
  for (const [index, entry] of plan.entries()) {
    const project = await repository.createProject({ name: entry.name });
    if (!project.ok) return first;
    first ??= project.project.projectId;
    const team = await createFromTemplate(
      repository,
      entry.template,
      text.templates,
      project.project.projectId,
    );
    const sessionIds: string[] = [];
    for (const objective of entry.sessions) {
      const made = await repository.createSession({
        projectId: project.project.projectId,
        title: '',
        objective,
        corralId: team.ok ? team.corralId : null,
      });
      if (made.ok) sessionIds.push(made.session.sessionId);
    }
    // The second project works on files: a linked example folder, a team that may change
    // files, and a working copy for its first session.
    if (index === 1 && workspaces && team.ok) {
      const record = await repository.get(team.corralId);
      if (record) {
        const definition = {
          ...record.definition,
          roles: record.definition.roles.map((role) => ({
            ...role,
            allowedWorkTools: [...new Set([...role.allowedWorkTools, ...FILE_TOOLS])],
          })),
        };
        await repository.save({
          definition,
          expectedDefinitionRevision: record.definitionRevision,
        });
      }
      const projectId = project.project.projectId;
      await workspaces.bind(projectId, 'demo://example-repo').catch(() => null);
      await workspaces.configure(projectId, { trusted: true }).catch(() => null);
      if (sessionIds[0]) await workspaces.createWorktree(sessionIds[0]).catch(() => null);
    }
  }
  return first;
}
