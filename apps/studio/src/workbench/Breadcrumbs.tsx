import type { ListedSession, RunSummary } from '@corral/core';
import {
  Button,
  fontWeights,
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from '@corral/react/components';
import { ChevronDown } from '@corral/react/icons';
import { memo, type ReactNode, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import { latestRunsBySession, listedRunPresence } from './sessionList.ts';
import { bySidebarOrder } from './sessionOrder.ts';

// Each segment of the top bar's path is the menu for its level (project / session), so moving
// between siblings needs neither the sidebar nor a second row of controls. The path ends at the
// session: runs are chosen in the session panel's tabs and its "+" list.

const crumb = 'min-w-0 gap-1 px-2';

/**
 * The session segment: the page title, and the project's sessions in sidebar order. A page with
 * actions of its own puts them first, and the sessions into a menu within it.
 */
export const SessionMenu = memo(function SessionMenu({
  sessions,
  runs,
  projectId,
  sessionId,
  title,
  onOpen,
  actions,
}: {
  sessions: readonly ListedSession[];
  runs: readonly RunSummary[];
  projectId: string;
  sessionId: string;
  title: string;
  onOpen: (sessionId: string) => void;
  actions?: ReactNode;
}) {
  const n = useTranslations('Navigation');
  const td = useTranslations('Desktop');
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
  const choices = (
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
  );
  const menu = (
    <Menu
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
    >
      <MenuTrigger
        render={
          <Button
            aria-label={
              actions ? td('sessionActions', { title }) : n('switchNamedSession', { name: title })
            }
            data-title-menu=""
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
      <MenuPopup
        align="start"
        aria-label={actions ? td('sessionActions', { title }) : n('switchSession')}
        className="max-h-[min(36rem,var(--available-height))] max-w-96 min-w-60"
      >
        {actions ? (
          <>
            <MenuSub>
              <MenuSubTrigger>{n('switchSession')}</MenuSubTrigger>
              <MenuSubPopup aria-label={n('switchSession')} className="max-w-96 min-w-64">
                {choices}
              </MenuSubPopup>
            </MenuSub>
            <MenuSeparator />
            {actions}
          </>
        ) : (
          choices
        )}
      </MenuPopup>
    </Menu>
  );
  return (
    <h2 aria-label={title} data-crumb="current" className="flex max-w-64 min-w-0">
      {menu}
    </h2>
  );
});
