import type { PlaybookRef, PlaybookSnapshot } from '@corral/contracts';
import type { RunSnapshot, RunSummary, WorkSession } from '@corral/core';

export interface RunIdentity {
  name: string | null;
  sessionName: string | null;
  number: number | null;
}

/** A request or name as one short line: its first line, at most 120 characters. */
export const summary = (text: string | undefined) =>
  text?.trim().split(/\r?\n/, 1)[0]?.slice(0, 120) || null;
const sessionFor = (run: RunSummary, sessions: readonly WorkSession[]) =>
  sessions.find((session) => session.sessionId === run.sessionId);
const requestFor = (run: RunSummary, session: WorkSession | undefined) =>
  session?.entries.find((entry) => entry.runId === run.runId && entry.intent !== 'steer');

/** Session context is current; the request and run snapshot are immutable execution evidence. */
export function runIdentity(
  run: RunSummary,
  runs: readonly RunSummary[],
  sessions: readonly WorkSession[],
  snapshot?: RunSnapshot | null,
  includeRequest = true,
  playbookName?: (book: PlaybookRef | PlaybookSnapshot) => string,
): RunIdentity {
  const session = sessionFor(run, sessions);
  const siblings = run.sessionId
    ? runs
        .filter((item) => item.sessionId === run.sessionId)
        .toReversed()
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    : [];
  const book = snapshot?.playbook ?? run.playbook;
  const number = siblings.findIndex((item) => item.runId === run.runId) + 1;
  return {
    name:
      (includeRequest
        ? (summary(requestFor(run, session)?.text) ??
          summary(snapshot?.authoredRequest ?? snapshot?.input.brief))
        : summary(session?.title)) ??
      (book
        ? summary(playbookName?.(book) ?? snapshot?.playbook?.content.name ?? book.id)
        : null) ??
      summary(session?.title),
    sessionName: summary(session?.title),
    number: number || null,
  };
}

export function runIdentityText(
  identity: RunIdentity,
  unnamed: string,
  numbered: (number: number) => string,
) {
  return [
    identity.sessionName !== identity.name ? identity.sessionName : null,
    identity.number ? numbered(identity.number) : null,
    identity.name ?? unnamed,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Load the pinned snapshot only for labels missing from the session. */
export async function loadRunIdentities(
  shown: readonly RunSummary[],
  all: readonly RunSummary[],
  sessions: readonly WorkSession[],
  getSnapshot: (runId: string) => Promise<RunSnapshot | null>,
  includeRequest = true,
  playbookName?: (book: PlaybookRef | PlaybookSnapshot) => string,
): Promise<Record<string, RunIdentity>> {
  return Object.fromEntries(
    await Promise.all(
      shown.map(async (run) => {
        const session = sessionFor(run, sessions);
        const knownName = includeRequest
          ? summary(requestFor(run, session)?.text)
          : summary(session?.title);
        const snapshot = knownName ? null : await getSnapshot(run.runId).catch(() => null);
        return [run.runId, runIdentity(run, all, sessions, snapshot, includeRequest, playbookName)];
      }),
    ),
  );
}
