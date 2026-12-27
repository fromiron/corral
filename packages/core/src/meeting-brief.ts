import type { MeetingDecisionContent } from '@corral/contracts';

const fields = [
  ['scope', 'Scope'],
  ['agreements', 'Participant agreements'],
  ['excludedScope', 'Excluded scope'],
  ['acceptanceCriteria', 'Acceptance criteria'],
  ['remainingDissent', 'Remaining dissent'],
  ['risks', 'Risks'],
  ['evidence', 'Selected evidence'],
  ['actions', 'Next actions'],
  ['rejectedAlternatives', 'Rejected background (not instructions)'],
] as const;
type BriefSection = { field: (typeof fields)[number][0]; lines: string[] };

export function decisionBrief(content: MeetingDecisionContent) {
  return [
    'Goal\n' + content.goal,
    ...fields.flatMap(([field, heading]) =>
      content[field]?.length
        ? [[heading, ...content[field].map((value) => '- ' + value)].join('\n')]
        : [],
    ),
  ].join('\n\n');
}

export function decisionSections(text: string): { goal: string; sections: BriefSection[] } | null {
  const [first, ...remaining] = text.split('\n\n');
  if (!first?.startsWith('Goal\n')) return null;
  const goal = first.slice('Goal\n'.length);
  if (!goal || goal.includes('\n')) return null;
  const sections: BriefSection[] = [];
  let previous = -1;
  for (const block of remaining) {
    const [heading, ...lines] = block.split('\n');
    const index = fields.findIndex(([, name]) => name === heading);
    const pair = fields[index];
    if (!pair || index <= previous || !lines.length) return null;
    previous = index;
    if (
      remaining.length === fields.length - 1 &&
      lines.length === 1 &&
      lines[0] === '(none recorded)'
    )
      continue;
    if (lines.some((line) => !line.startsWith('- ') || line.length === 2)) return null;
    sections.push({ field: pair[0], lines: lines.map((line) => line.slice(2)) });
  }
  return { goal, sections };
}
