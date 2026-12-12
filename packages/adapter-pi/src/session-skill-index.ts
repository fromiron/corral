import { contextTextTokens, isLibraryDiscoveryEntry } from '@corral/pi-runtime-port/budget';
import type { SdkStartFrame } from './protocol.ts';

const refKey = (ref: { hash: string; entry?: string }) => `${ref.hash}:${ref.entry}`;

function excerpt(text: string, limit: number) {
  if (contextTextTokens(text) <= limit) return text;
  const points = Array.from(text);
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (contextTextTokens(points.slice(0, mid).join('') + '…') <= limit) low = mid;
    else high = mid - 1;
  }
  const prefix = points.slice(0, low).join('').trimEnd();
  return prefix + '…';
}

export function sessionSkillIndex(
  start: Pick<SdkStartFrame, 'conversation' | 'taskBrief'> & {
    harness: Pick<SdkStartFrame['harness'], 'resources'>;
    resources: Pick<SdkStartFrame['resources'], 'skills'>;
  },
) {
  const limit = start.conversation?.window?.hardLimit;
  if (!limit) return null;
  const entries = start.harness.resources.filter(isLibraryDiscoveryEntry);
  if (!entries.length) return null;
  const library = new Set(entries.map(refKey));
  const visible = start.resources.skills.filter(
    (skill) => skill.mode === 'auto' && library.has(refKey(skill)),
  );
  if (!visible.length) return null;
  const indexed = new Set(visible.map(refKey));
  const shorten = contextTextTokens(JSON.stringify(entries)) > limit * 0.15;
  const perEntry = Math.max(8, Math.floor((limit * 0.08) / visible.length));
  return {
    descriptions: new Map(
      visible.map((skill) => [
        refKey(skill),
        shorten ? excerpt(skill.description, perEntry) : skill.description,
      ]),
    ),
    taskBrief: start.taskBrief && {
      ...start.taskBrief,
      resources: start.taskBrief.resources.filter(
        (r) => !isLibraryDiscoveryEntry(r) || !indexed.has(refKey(r)),
      ),
    },
  };
}

export function visibleDescription(
  skill: SdkStartFrame['resources']['skills'][number],
  index: ReturnType<typeof sessionSkillIndex>,
) {
  return index?.descriptions.get(refKey(skill)) ?? skill.description;
}
