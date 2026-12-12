import { ConversationBranchesApi } from '@corral/client';
import { OpenMessageLinkContext } from '@corral/react/components';
import { type ComponentProps, memo, useMemo } from 'react';
import { BranchConversation, useBranchDraft } from '../branchData.ts';
import { useServerApi } from '../useServerApi.ts';
import { type SessionConnection, SessionConnectionContext } from './SessionConnection.tsx';
import { WorkTab } from './WorkTab.tsx';

/**
 * The session page's conversation view: the conversation with the page's link to the server.
 * A lost link is told by the composer's activity bar, not by a banner above the timeline.
 */
export const SessionChat = memo(function SessionChat({
  connection,
  canOfferBranches = true,
  openBrowserLink,
  ...work
}: {
  connection: SessionConnection;
  canOfferBranches?: boolean;
  openBrowserLink?: ((href: string) => void) | undefined;
} & ComponentProps<typeof WorkTab>) {
  const api = useServerApi(ConversationBranchesApi);
  return (
    <SessionConnectionContext.Provider value={connection}>
      <div className="flex h-full min-h-0 flex-col">
        <OpenMessageLinkContext.Provider value={openBrowserLink}>
          {api ? (
            <BranchAwareWorkTab {...work} api={api} canOfferBranches={canOfferBranches} />
          ) : (
            <WorkTab {...work} />
          )}
        </OpenMessageLinkContext.Provider>
      </div>
    </SessionConnectionContext.Provider>
  );
});

function BranchAwareWorkTab({
  api,
  canOfferBranches,
  ...work
}: ComponentProps<typeof WorkTab> & {
  api: ConversationBranchesApi;
  canOfferBranches: boolean;
}) {
  const draft = useBranchDraft(work.session.sessionId);
  const title = work.session.title;
  const available =
    !work.session.archivedAt && (canOfferBranches || draft.value?.files.source === 'none');
  const branches = useMemo(() => (available ? { api, title } : null), [api, available, title]);
  return (
    <BranchConversation.Provider value={branches}>
      <WorkTab {...work} branch={draft.value} />
    </BranchConversation.Provider>
  );
}
