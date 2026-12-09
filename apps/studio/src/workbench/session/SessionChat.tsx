import { OpenMessageLinkContext } from '@corral/react/components';
import type { ComponentProps } from 'react';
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
  return (
    <SessionConnectionContext.Provider value={connection}>
      <div className="flex h-full min-h-0 flex-col">
        <OpenMessageLinkContext.Provider value={openBrowserLink}>
          <WorkTab {...work} />
        </OpenMessageLinkContext.Provider>
      </div>
    </SessionConnectionContext.Provider>
  );
}
