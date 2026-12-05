import type { VerificationReport } from '@corral/contracts';

export interface PullRequestEvidence {
  registered: { id: string; name: string }[];
  runsNewestFirst: {
    commandId: string;
    name: string;
    tree: string;
    state: VerificationReport['state'] | null;
    verdict: VerificationReport['verdict'] | null;
  }[];
  decision: {
    goal: string;
    acceptanceCriteria: string[];
    rejectedAlternatives: string[];
  } | null;
}

export function recordedRuns(
  views: readonly {
    commandId: string;
    name: string;
    tree: string;
    report: Pick<VerificationReport, 'state' | 'verdict'> | null;
  }[],
): PullRequestEvidence['runsNewestFirst'] {
  return views.map((view) => ({
    commandId: view.commandId,
    name: view.name,
    tree: view.tree,
    state: view.report?.state ?? null,
    verdict: view.report?.verdict ?? null,
  }));
}

const WORDS: Record<string, string> = {
  pass: 'passed',
  fail: 'failed',
  inconclusive: 'inconclusive',
};

export function testingSection(evidence: PullRequestEvidence | null, headTree: string): string {
  const settled = (evidence?.runsNewestFirst ?? []).filter(
    (run) => run.state === 'completed' && run.verdict !== null && run.verdict in WORDS,
  );
  const names = new Map<string, string>();
  for (const check of evidence?.registered ?? []) names.set(check.id, check.name);
  for (const run of settled) if (!names.has(run.commandId)) names.set(run.commandId, run.name);
  const lines = [...names].map(([id, name]) => {
    const own = settled.filter((run) => run.commandId === id);
    const here = own.find((run) => run.tree === headTree);
    if (here) return `- ${name}: ${WORDS[here.verdict ?? '']}`;
    const last = own[0];
    return last
      ? `- ${name}: not run on this commit (${WORDS[last.verdict ?? '']} on different contents)`
      : `- ${name}: not run`;
  });
  return lines.length
    ? `## Testing\n\nRecorded by Corral for the contents of this commit:\n\n${lines.join('\n')}`
    : '## Testing\n\nNot run';
}

export function decisionSection(decision: NonNullable<PullRequestEvidence['decision']>): string {
  const list = (title: string, items: string[]) =>
    items.length ? [`${title}:`, items.map((item) => `- ${item}`).join('\n')] : [];
  return [
    '## Decision',
    decision.goal,
    ...list('Acceptance criteria', decision.acceptanceCriteria),
    ...list('Rejected alternatives', decision.rejectedAlternatives),
  ].join('\n\n');
}

export function withoutRecordedSections(body: string): string {
  const kept: string[] = [];
  let dropping = false;
  for (const line of body.split('\n')) {
    if (/^##\s/.test(line)) dropping = /^##\s+(testing|decision)\s*$/i.test(line);
    if (!dropping) kept.push(line);
  }
  return kept.join('\n').trim();
}
