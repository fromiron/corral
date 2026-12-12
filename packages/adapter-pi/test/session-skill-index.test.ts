import { DEFAULT_LIMITS, type TaskBrief } from '@corral/contracts';
import { expect, it } from 'vitest';
import type { SdkResources } from '../src/protocol.ts';
import { sessionSkillIndex, visibleDescription } from '../src/session-skill-index.ts';

it('shortens only unbound discoverable library entries, retaining the full manifest and required data', () => {
  const entries: TaskBrief['resources'] = Array.from({ length: 38 }, (_, i) => ({
    hash: 'a'.repeat(64),
    entry: `skills/s_${i}/SKILL.md`,
    skillName: `s_${i}`,
    name: 'fixture',
    version: 'v1',
    kind: 'skill',
    required: false,
    skillMode: 'auto',
    library: true,
  }));
  entries[0] = { ...entries[0]!, library: undefined };
  entries[1] = { ...entries[1]!, selectedByRole: true };
  entries[2] = { ...entries[2]!, required: true, skillMode: 'mandatory' };
  entries[3] = { ...entries[3]!, skillMode: 'explicit' };
  const skills: SdkResources['skills'] = entries.map((r) => ({
    hash: r.hash,
    name: r.skillName!,
    entry: r.entry!,
    mode: r.skillMode!,
    description: '검토 시 파일과 검증 근거를 보존합니다. '.repeat(14),
    content: r.required ? 'NEVER_DROP_REQUIRED_RULE' : '',
  }));
  const brief: TaskBrief = {
    version: 1,
    inputHash: '1'.repeat(64),
    criteriaVersionId: 'criteria',
    assignment: 'scheduled',
    outputContract: 'text',
    taskScope: 'review_only',
    verificationScope: 'targeted',
    canModifyFiles: false,
    limits: DEFAULT_LIMITS,
    sourceRefs: [{ name: 'requested-file', artifactVersionId: 'source_id' }],
    resources: entries,
  };
  const window = {
    scopeHash: '2'.repeat(64),
    hardLimit: 8000,
    requestHeadroom: 8000,
    repositoryTokens: 0,
    ledger: { files: [], pins: [], goal: [] },
  };
  const start = {
    harness: { resources: entries },
    resources: { skills },
    conversation: { turns: [], omittedTurns: 0, window },
    taskBrief: brief,
  };
  const index = sessionSkillIndex(start);
  expect(index?.taskBrief).toEqual({ ...brief, resources: entries.slice(0, 4) });
  for (const skill of skills.slice(0, 4))
    expect(visibleDescription(skill, index)).toBe(skill.description);
  for (const skill of skills.slice(4)) {
    const description = visibleDescription(skill, index);
    expect(description.length).toBeLessThan(skill.description.length);
    expect(description).toMatch(/^검토.*…$/);
  }
  expect(start.resources.skills[2]?.content).toBe('NEVER_DROP_REQUIRED_RULE');
  expect(start.taskBrief.resources).toHaveLength(38);
  const wide = {
    ...start,
    conversation: { ...start.conversation, window: { ...window, hardLimit: 120000 } },
  };
  const full = sessionSkillIndex(wide);
  expect(full?.taskBrief).toEqual({ ...brief, resources: entries.slice(0, 4) });
  for (const skill of skills) expect(visibleDescription(skill, full)).toBe(skill.description);
  const missing = sessionSkillIndex({ ...wide, resources: { skills: skills.slice(0, -1) } });
  expect(missing?.taskBrief?.resources).toEqual([...entries.slice(0, 4), entries.at(-1)]);
  expect(sessionSkillIndex({ ...wide, resources: { skills: [] } })).toBeNull();
  expect(start.taskBrief.resources).toHaveLength(38);
  expect(sessionSkillIndex({ ...start, conversation: undefined })).toBeNull();
});
