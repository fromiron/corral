import type { ListedSession, RunSummary } from '@corral/core';
import {
  Button,
  fontWeights,
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  Tooltip,
} from '@corral/react/components';
import { ChevronDown, MessagesSquare } from '@corral/react/icons';
import { memo, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import { latestRunsBySession, listedRunPresence } from './sessionList.ts';
import { bySidebarOrder } from './sessionOrder.ts';
import { useTopbarLayout } from './TopbarSlot.tsx';

// Each segment of the top bar's path is the menu for its level (project / session), so moving
// between siblings needs neither the sidebar nor a second row of controls. The path ends at the
// session: runs are chosen in the session panel's tabs and its "+" list.

const crumb = 'min-w-0 gap-1 px-2';

/**
 * The session segment: the page title, and the project's sessions in sidebar order. Its menu only
 * chooses a session; the session's actions are in the top bar's more menu (SessionActions.tsx).
 */
export const SessionMenu = memo(function SessionMenu({
  sessions,
  runs,
  projectId,
  sessionId,
  title,
  onOpen,
  inline = false,
}: {
  sessions: readonly ListedSession[];
  runs: readonly RunSummary[];
  projectId: string;
  sessionId: string;
  title: string;
  onOpen: (sessionId: string) => void;
  inline?: boolean;
}) {
  const n = useTranslations('Navigation');
  const compact = useTopbarLayout().project === 'icon';
  const presenceText = useTranslations('Presence');
  const format = useFormatter();
  const [opened, setOpened] = useState(false);
  const siblings = useMemo(
    () =>
      opened
        ? sessions
            .filter((session) => session.projectId === projectId && !session.archivedAt)
            .sort(bySidebarOrder)
        : [],
    [opened, sessions, projectId],
  );
  const latest = useMemo(() => (opened ? latestRunsBySession(runs) : null), [opened, runs]);
  const menu = (
    <Menu
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
    >
      {inline ? (
        <Tooltip content={n('switchSession')}>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="compact"
                className="shrink-0 gap-1 px-2"
                aria-label={n('switchSession')}
              />
            }
          >
            <MessagesSquare
              aria-hidden="true"
              className={compact ? undefined : 'hidden @max-xl/strip:block'}
            />
            {!compact && <span className="@max-xl/strip:hidden">{n('conversation')}</span>}
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </MenuTrigger>
        </Tooltip>
      ) : (
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="compact"
              className={`${crumb} max-w-full text-foreground`}
            />
          }
        >
          <span
            data-crumb-label=""
            className="truncate"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {title}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </MenuTrigger>
      )}
      <MenuPopup align="start" aria-label={n('switchSession')} className="max-w-96 min-w-64">
        <MenuRadioGroup value={sessionId} onValueChange={(value) => onOpen(String(value))}>
          {siblings.map((session) => {
            const run = latest?.get(session.sessionId);
            const presence = run ? listedRunPresence(run) : null;
            return (
              <MenuRadioItem
                key={session.sessionId}
                value={session.sessionId}
                // The item's name is its title and its state: the mark alone is not read.
                label={
                  presence
                    ? format.list([session.title, presenceText(presence.labelKey)], {
                        type: 'unit',
                      })
                    : session.title
                }
                closeOnClick
              >
                {/* A grid, not a flex row: its title column asks for no width of its own, so a
                      long title truncates inside the popup and the status keeps its place. */}
                <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <span className="truncate">{session.title}</span>
                  {/* The mark and its name only: the open conversation says the state in words. */}
                  {presence ? <PresenceMark presence={presence} /> : null}
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
  return inline ? (
    menu
  ) : (
    <h2 data-crumb="current" className="flex max-w-64 min-w-0">
      {menu}
    </h2>
  );
});
