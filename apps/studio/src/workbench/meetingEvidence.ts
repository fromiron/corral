import { TEXT_ATTACHMENT_MAX_BYTES, type TextAttachment } from '@corral/contracts';
import {
  type ArtifactVersionView,
  createTextAttachment,
  type RunSummary,
  type RuntimeTransport,
  type WorkSession,
} from '@corral/core';

/** Only an explicit result choice calls this; HTML and links remain inert captured text. */
export async function captureMeetingResult(
  transport: Pick<RuntimeTransport, 'getArtifactText'>,
  runId: string,
  artifact: ArtifactVersionView,
): Promise<TextAttachment> {
  if (artifact.media || artifact.byteLength > TEXT_ATTACHMENT_MAX_BYTES)
    throw new Error('This result cannot be attached as text.');
  const text = await transport.getArtifactText(runId, artifact.artifactVersionId);
  if (text === null) throw new Error('This result is no longer available.');
  const captured = createTextAttachment('result.txt', 'text/plain', text);
  if (captured.sha256 !== artifact.contentHash || captured.bytes !== artifact.byteLength)
    throw new Error('The result does not match the selected version.');
  return createTextAttachment(
    `${
      artifact.name
        .replace(/[/\\\p{Cc}]/gu, '_')
        .trim()
        .slice(0, 70) || 'result'
    }.txt`,
    'text/plain',
    `Run: ${runId}\nArtifact version: ${artifact.artifactVersionId}\n\n${text}`,
  );
}

export interface EvidenceRun {
  runId: string;
  status: RunSummary['status'];
  startedAt: string;
  title: string | null;
  request: string | null;
}

export function evidenceRuns(
  runs: readonly RunSummary[],
  sessions: readonly WorkSession[],
  projectId: string,
): EvidenceRun[] {
  const byId = new Map(sessions.map((session) => [session.sessionId, session]));
  return runs
    .filter((run) =>
      run.sessionId
        ? byId.has(run.sessionId) && !byId.get(run.sessionId)?.meeting
        : run.projectId === projectId,
    )
    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((run) => {
      const session = run.sessionId ? byId.get(run.sessionId) : undefined;
      const asked = session?.entries.find((entry) => entry.runId === run.runId)?.text.trim();
      return {
        runId: run.runId,
        status: run.status,
        startedAt: run.startedAt,
        title: session?.title.trim() || null,
        request: asked || session?.objective.trim() || null,
      };
    });
}

export function resultPreview(text: string, length = 160): string {
  const characters = [...text.replace(/\s+/g, ' ').trim()];
  return characters.length > length
    ? `${characters.slice(0, length).join('')}…`
    : characters.join('');
}
