import type { CreateProposal, SharedConfigStatus, SkillRef } from '@corral/contracts';
import type { RunProjection, RunSnapshot } from '@corral/core';

export type ProposalSource = CreateProposal['source'];
export type ProposalTarget = CreateProposal['target'];

export const WORKTREE_INSTRUCTIONS = 'AGENTS.md';

export interface ProposalContext {
  sessionId: string;
  source: ProposalSource;
  runNumber: number | null;
  agentName: string;
  skills: readonly SkillRef[];
  verbatim: boolean;
}

export interface TargetChoice {
  key: string;
  target: ProposalTarget;
  label: string;
  name: string;
  disabled: string | null;
}

export interface TargetLabels {
  skill: (skill: string) => string;
  worktree: (path: string) => string;
  noWorktree: string;
}

export const targetKey = (target: ProposalTarget) => {
  switch (target.kind) {
    case 'playbook':
      return `playbook:${target.location.key}:${target.id}`;
    case 'worktree':
    case 'shared_config':
      return `${target.kind}:${target.path}`;
    case 'skill':
      return `skill:${target.key.resourceHash}:${target.key.entry}`;
  }
};

export const skillName = (entry: string) => entry.split('/').at(-2) ?? entry;

export function targetChoices({
  context,
  worktree,
  shared,
  installedSkills = [],
  skillLabel,
  labels,
}: {
  context: ProposalContext;
  worktree: boolean;
  shared: SharedConfigStatus | null;
  installedSkills?: { resourceHash: string; entry: string }[];
  skillLabel: (ref: { resourceHash: string; entry: string }) => string | null;
  labels: TargetLabels;
}): TargetChoice[] {
  const choices: TargetChoice[] = [];
  const skills = context.source.kind === 'experience' ? installedSkills : context.skills;
  for (const ref of skills) {
    const target: ProposalTarget = {
      kind: 'skill',
      key: { kind: 'skill', resourceHash: ref.resourceHash, entry: ref.entry },
    };
    const name = skillLabel(ref) ?? skillName(ref.entry);
    choices.push({
      key: targetKey(target),
      target,
      label: labels.skill(name),
      name,
      disabled: null,
    });
  }
  const sharedSkills = (shared?.items ?? []).filter((item) => item.kind === 'skill');
  for (const path of [
    WORKTREE_INSTRUCTIONS,
    ...sharedSkills.map((item) => `.corral/${item.path}`),
  ]) {
    const target: ProposalTarget = { kind: 'worktree', path };
    choices.push({
      key: targetKey(target),
      target,
      label: labels.worktree(path),
      name: path,
      disabled: worktree ? null : labels.noWorktree,
    });
  }
  return choices;
}

export function beforeText(diff: string): string | null {
  if (!diff) return null;
  const lines = diff.split('\n');
  const start = lines.findIndex((line) => line.startsWith('@@'));
  if (start < 0) return null;
  let text = '';
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index] as string;
    if (line.startsWith('-')) text += `${line.slice(1)}\n`;
    else if (line === '\\ No newline at end of file' && lines[index - 1]?.startsWith('-'))
      text = text.slice(0, -1);
  }
  return text;
}

export function evalId(name: string, now: number): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return slug || `eval-${now.toString(36)}`;
}

type RunParts = Pick<RunProjection, 'executions' | 'tasks'>;

export function stepOf(
  projection: RunParts,
  snapshot: RunSnapshot | null,
  executionId: string | null | undefined,
) {
  const execution = executionId ? projection.executions[executionId] : undefined;
  const task = execution ? projection.tasks[execution.taskId] : undefined;
  const agent =
    execution?.purpose === 'main'
      ? snapshot?.main
      : execution?.purpose === 'advisor'
        ? snapshot?.advisor
        : undefined;
  return {
    skills: agent?.skills ?? [],
    stepId: execution?.executionId ?? null,
    stepName: execution?.name ?? task?.label ?? '',
  };
}

export function reviewFor(
  projection: Pick<RunProjection, 'reviews' | 'artifacts'>,
  reviewerExecutionId: string,
  criterionId: string,
) {
  return (
    Object.values(projection.reviews)
      .filter(
        (review) =>
          projection.artifacts[review.reviewVersionId]?.authorExecutionId === reviewerExecutionId &&
          review.issues.some((issue) => issue.criterionId === criterionId),
      )
      .at(-1) ?? null
  );
}

export const criterionId = (index: number) => `c${index}`;
