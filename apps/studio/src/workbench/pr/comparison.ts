import type {
  PullRequestDetail,
  PullRequestMergeTarget,
  PullRequestTimelineQuery,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';

export function comparisonOf(detail: PullRequestDetail, session: WorkSession) {
  const { pr, comparison, comparisonIdentity: id } = detail;
  const { local, remote } = comparison;
  const origin = session.reviewPrOrigin;
  const review =
    detail.context === 'review' &&
    origin?.repository.toLowerCase() === detail.repository.toLowerCase() &&
    origin.number === detail.number
      ? origin
      : null;
  const author = detail.context === 'author' && !origin;
  const moved =
    !!review &&
    (review.headSha !== detail.headSha ||
      review.baseSha !== detail.baseSha ||
      review.headRefName !== pr.headRefName ||
      review.baseRefName !== pr.baseRefName);
  const matched =
    !!(author || review) &&
    !!local &&
    !!remote &&
    !moved &&
    comparison.status === 'matched' &&
    local.baseTree === remote.baseTree &&
    local.headTree === remote.headTree;
  const identity =
    author &&
    matched &&
    !session.archivedAt &&
    id &&
    id.viewer === detail.viewer &&
    id.headSha === detail.headSha &&
    id.baseSha === detail.baseSha &&
    id.mergeBase === remote?.mergeBase &&
    id.baseTree === remote.baseTree &&
    id.headTree === remote.headTree
      ? id
      : null;
  const issued = (target?: PullRequestMergeTarget) =>
    identity &&
    target &&
    target.copyGeneration === identity.copyGeneration &&
    target.repository.toLowerCase() === detail.repository.toLowerCase() &&
    target.number === detail.number &&
    target.head.branch === pr.headRefName &&
    target.base.branch === pr.baseRefName &&
    target.head.commit === detail.headSha &&
    target.base.commit === detail.baseSha
      ? target
      : undefined;
  return {
    author,
    review,
    moved,
    linked: author || !!review,
    matched,
    identity,
    mergeTarget: issued(detail.mergeTarget),
    deleteTarget: issued(detail.deleteTarget),
  };
}
export type Comparison = ReturnType<typeof comparisonOf>;

export function pageQuery(detail: PullRequestDetail, cursor?: string): PullRequestTimelineQuery {
  return {
    expectedRepository: detail.repository,
    number: detail.number,
    expectedViewer: detail.viewer,
    expectedHeadSha: detail.headSha,
    expectedBaseSha: detail.baseSha,
    ...(cursor ? { cursor } : {}),
  };
}
export function samePage(
  detail: PullRequestDetail,
  page: Pick<PullRequestDetail, 'repository' | 'number' | 'viewer' | 'baseSha' | 'headSha'>,
) {
  return (
    page.repository.toLowerCase() === detail.repository.toLowerCase() &&
    page.number === detail.number &&
    page.viewer === detail.viewer &&
    page.baseSha === detail.baseSha &&
    page.headSha === detail.headSha
  );
}
