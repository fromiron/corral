import { ContentLaunchReview } from '../ContentLaunchReview.tsx';

export function McpContentReview({
  serverId,
  ...rest
}: {
  sessionId: string;
  serverId: string;
  reviewRef: string;
  onClose(): void;
  onApproved(): void;
}) {
  return <ContentLaunchReview entryKey={`mcp:${serverId}`} {...rest} />;
}
