import type { BinaryArtifact, OutputContract, ReviewSubmission } from '@corral/contracts';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection } from '@corral/core';

export interface ResultItem {
  artifactVersionId: string;
  artifactId: string;
  name: string;
  version: number;
  contract: OutputContract;
  authorExecutionId: string;
  authorExecutionNumber: number | null;
  submitted: boolean;
  byteLength: number;
  parentVersionId: string | null;
  media?: BinaryArtifact;
  review?: ReviewSubmission;
}

export interface ResultGroup {
  artifactId: string;
  name: string;
  latest: ResultItem;
  /** Newest first; final versions are listed under final results instead. */
  versions: ResultItem[];
}

export interface RunResults {
  /**
   * final: the Output has versions. partial: the run ended without them but made something.
   * pending: still working and no final result yet. none: ended with nothing to show.
   */
  kind: 'final' | 'partial' | 'pending' | 'none';
  final: ResultItem[];
  intermediate: ResultGroup[];
  /** What the view opens on when nothing is chosen. */
  defaultId: string | null;
}

export function currentReview(projection: RunProjection | null, review?: ReviewSubmission) {
  const ids = projection?.output?.artifactVersionIds;
  return review &&
    projection?.status === 'succeeded' &&
    ids?.length === 1 &&
    ids[0] === review.artifactVersionId &&
    projection.currentCriteriaVersionId === review.criteriaVersionId
    ? review
    : undefined;
}

export function isConversationAnswer(projection: RunProjection, id: string) {
  const item = projection.artifacts[id];
  return (
    item?.name === 'answer' && !item.media && !!projection.output?.artifactVersionIds.includes(id)
  );
}

export function conversationResults(projection: RunProjection) {
  const results = runResults(projection);
  const final = results.final.filter(
    (item) => !isConversationAnswer(projection, item.artifactVersionId),
  );
  return {
    ...results,
    final,
    defaultId:
      final[0]?.artifactVersionId ?? results.intermediate[0]?.latest.artifactVersionId ?? null,
  };
}

export function runResults(projection: RunProjection, submission?: ReviewSubmission): RunResults {
  const review = currentReview(projection, submission);
  const order = Object.keys(projection.artifacts);
  const executionNumber = (executionId: string | null) =>
    executionId ? projection.executionOrder.indexOf(executionId) + 1 || null : null;
  const item = (id: string): ResultItem | null => {
    const artifact = projection.artifacts[id];
    if (!artifact) return null;
    return {
      artifactVersionId: id,
      artifactId: artifact.artifactId,
      name: artifact.name,
      version: artifact.version,
      contract: artifact.contract,
      authorExecutionId: artifact.authorExecutionId,
      authorExecutionNumber: executionNumber(artifact.authorExecutionId),
      submitted: artifact.submitted,
      byteLength: artifact.byteLength,
      parentVersionId: artifact.parentVersionId,
      ...(artifact.media ? { media: artifact.media } : {}),
      ...(review?.artifactVersionId === id ? { review } : {}),
    };
  };

  const finalIds = [...new Set(projection.output?.artifactVersionIds ?? [])];
  const final = finalIds.flatMap((id) => item(id) ?? []);
  const finalSet = new Set(finalIds);

  // Groups ordered by their most recent version, newest first.
  const groups = new Map<string, { position: number; versions: ResultItem[] }>();
  order.forEach((id, position) => {
    if (finalSet.has(id)) return;
    const result = item(id);
    if (!result) return;
    const group = groups.get(result.artifactId) ?? { position, versions: [] };
    group.position = position;
    group.versions.push(result);
    groups.set(result.artifactId, group);
  });
  const intermediate = [...groups.entries()]
    .sort((a, b) => b[1].position - a[1].position)
    .map(([artifactId, group]) => {
      const versions = [...group.versions].sort((a, b) => b.version - a.version);
      const latest = versions[0] as ResultItem;
      return { artifactId, name: latest.name, latest, versions };
    });

  const ended = TERMINAL_RUN_STATUSES.has(projection.status);
  const kind: RunResults['kind'] =
    final.length > 0 ? 'final' : !ended ? 'pending' : intermediate.length > 0 ? 'partial' : 'none';
  return {
    kind,
    final,
    intermediate,
    defaultId: final[0]?.artifactVersionId ?? intermediate[0]?.latest.artifactVersionId ?? null,
  };
}
