import { ConversationBranchesApi } from '@corral/client';
import { OpenMessageLinkContext } from '@corral/react/components';
import { type ComponentProps, useMemo } from 'react';
import { BranchConversation, useBranchDraft } from '../branchData.ts';
import { useServerApi } from '../useServerApi.ts';
import { type SessionConnection, SessionConnectionContext } from './SessionConnection.tsx';
import { WorkTab } from './WorkTab.tsx';

/**
 * The session page's conversation view: the conversation with the page's link to the server.
 * A lost link is told by the composer's activity bar, not by a banner above the timeline.
 */
export function SessionChat({
  connection,
  openBrowserLink,
  ...work
}: {
  connection: SessionConnection;
  openBrowserLink?: ((href: string) => void) | undefined;
} & ComponentProps<typeof WorkTab>) {
  const api = useServerApi(ConversationBranchesApi);
  const title = work.session.title;
  const branches = useMemo(() => (api ? { api, title } : null), [api, title]);
  return (
    <SessionConnectionContext.Provider value={connection}>
      <div className="flex h-full min-h-0 flex-col">
        <OpenMessageLinkContext.Provider value={openBrowserLink}>
          <BranchConversation.Provider value={branches}>
            {api ? <BranchAwareWorkTab {...work} /> : <WorkTab {...work} />}
          </BranchConversation.Provider>
        </OpenMessageLinkContext.Provider>
      </div>
    </SessionConnectionContext.Provider>
  );
}

function BranchAwareWorkTab(work: ComponentProps<typeof WorkTab>) {
  const draft = useBranchDraft(work.session.sessionId);
  return <WorkTab {...work} branch={draft.value} />;
}
