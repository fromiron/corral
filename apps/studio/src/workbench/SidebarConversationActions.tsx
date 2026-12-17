import type { WorkspacesApi } from '@corral/client';
import { latestCompletion } from '@corral/contracts';
import type { ListedSession } from '@corral/core';
import { MenuItem, SidebarMenuAction, Tooltip } from '@corral/react/components';
import { CircleCheck } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useSessionSettle } from './useConversationSignals.ts';

export function SidebarConversationActions({
  api,
  session,
  working = false,
  menu = false,
  onError,
  focusAction,
}: {
  api: Pick<
    WorkspacesApi,
    'markSessionOpened' | 'markSessionUnread' | 'settleSession' | 'undoSessionSettle'
  >;
  session: ListedSession;
  working?: boolean;
  menu?: boolean;
  onError: (error: unknown) => void;
  focusAction: () => void;
}) {
  const t = useTranslations('Sessions');
  const [busy, setBusy] = useState(false);
  const { settle, activate, undo, undoRevision } = useSessionSettle(
    api,
    session.sessionId,
    session.revision,
    session.pinned,
  );
  const action = async (operation: () => Promise<unknown>, focus = false) => {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
      if (focus) focusAction();
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };
  const retained = undoRevision !== null;
  const settled = session.triage?.settled || retained;
  if (!menu) {
    if (settled && !retained) return null;
    const label = t(retained ? 'undoSettle' : 'settle');
    return (
      <Tooltip escapeThrough content={label}>
        <SidebarMenuAction
          type="button"
          className={
            retained
              ? 'right-8 top-1/2 w-auto -translate-y-1/2 px-1'
              : 'right-8 top-1/2 -translate-y-1/2'
          }
          showOnHover={!retained}
          aria-label={label}
          aria-busy={busy}
          data-settle-action=""
          onClick={(e) => {
            e.stopPropagation();
            void action(retained ? undo : settle, true);
          }}
        >
          {retained ? label : <CircleCheck aria-hidden="true" />}
        </SidebarMenuAction>
      </Tooltip>
    );
  }
  const state = session.readState;
  const completion = latestCompletion(state);
  const mark = async () => {
    if (!completion) return;
    if (state?.unread) await api.markSessionOpened(session.sessionId, completion);
    else await api.markSessionUnread(session.sessionId, completion);
    projectsChanged();
  };
  return (
    <>
      {completion && (state?.unread || !working) ? (
        <MenuItem disabled={busy} onClick={() => void action(mark)}>
          {t(state?.unread ? 'markRead' : 'markUnread')}
        </MenuItem>
      ) : null}
      <MenuItem disabled={busy} onClick={() => void action(settled ? activate : settle, !settled)}>
        {t(settled ? 'moveToActive' : 'settle')}
      </MenuItem>
    </>
  );
}
