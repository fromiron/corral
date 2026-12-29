import type { RunSummary, SessionEntry, WorkSession } from '@corral/core';
import { Button, Input, Tooltip } from '@corral/react/components';
import { ChevronDown, X } from '@corral/react/icons';
import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../../commandRegistry.ts';
import { shortcutLabel } from '../../shortcuts.ts';
import { loadedConversationReplies } from '../useCorralChat.ts';
import { conversationFinder, type FindRow } from './conversationFind.ts';
import { inConversation } from './entryMeta.ts';

type Finder = ReturnType<typeof conversationFinder>;

export function ConversationFind({
  session,
  loose,
  runOnly,
  readWithin,
  revision,
}: {
  session: Pick<WorkSession, 'entries' | 'sessionId'>;
  loose: readonly RunSummary[];
  runOnly: ReadonlySet<string>;
  readWithin: ReadonlyMap<string, readonly SessionEntry[]>;
  revision: string;
}) {
  const sessionId = session.sessionId;
  const rows = (): FindRow[] => {
    const seen = new Set<string>();
    const entries = session.entries.filter(inConversation).map((entry) => {
      const replies =
        entry.runId && !seen.has(entry.runId)
          ? loadedConversationReplies(entry.runId, revision)
          : [];
      if (entry.runId) seen.add(entry.runId);
      return {
        id: entry.entryId,
        request: runOnly.has(entry.entryId) ? '' : entry.text,
        within: (entry.intent !== 'steer' && entry.runId && readWithin.get(entry.runId)) || [],
        replies,
      };
    });
    return [
      ...entries,
      ...loose.map(({ runId }) => ({
        id: runId,
        replies: loadedConversationReplies(runId, revision),
      })),
    ];
  };
  const t = useTranslations('Shortcuts');
  const cmd = useTranslations('Commands');
  const anchor = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<{ host: HTMLElement; opener: HTMLElement | null } | null>(null);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState({ current: 0, total: 0 });
  const finder = useRef<Finder | null>(null);
  const read = useRef(rows);
  read.current = rows;
  const mount = useCallback(
    (node: HTMLInputElement | null) => {
      input.current = node;
      const timeline = open?.host.querySelector<HTMLElement>('[data-testid="chat-timeline"]');
      if (!node || !timeline) return;
      const active = conversationFinder(
        timeline,
        sessionId,
        () => read.current(),
        (current, total) =>
          setPosition((prev) =>
            prev.current === current && prev.total === total ? prev : { current, total },
          ),
        node.closest<HTMLElement>('[data-conversation-find]'),
      );
      finder.current = active;
      node.focus();
      node.select();
      return () => {
        active.dispose();
        finder.current = null;
      };
    },
    [open, sessionId],
  );
  const close = () => {
    setOpen(null);
    setQuery('');
    setPosition({ current: 0, total: 0 });
    if (open?.opener?.isConnected) open.opener.focus({ preventScroll: true });
    else
      open?.host
        .querySelector<HTMLElement>('[data-composer-input]')
        ?.focus({ preventScroll: true });
  };
  useRegisterCommands('conversation-find', [
    {
      id: 'search:conversation',
      title: t('findConversation'),
      group: cmd('groups.go'),
      shortcutId: 'search.conversation',
      shortcut: shortcutLabel('search.conversation'),
      run: () => {
        if (input.current) {
          input.current.focus();
          input.current.select();
          return;
        }
        const host = anchor.current?.parentElement?.querySelector<HTMLElement>('[data-chat-view]');
        if (host)
          setOpen({
            host,
            opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
          });
      },
    },
  ]);
  const b = useTranslations('Browser');
  return (
    <>
      <span ref={anchor} hidden />
      {open
        ? createPortal(
            <search
              data-conversation-find
              aria-label={t('findConversation')}
              className="absolute top-2 right-2 z-20 flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-lg border border-border bg-background p-1 shadow-surface-3"
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
            >
              <Input
                size="compact"
                ref={mount}
                type="search"
                maxLength={200}
                spellCheck={false}
                autoComplete="off"
                value={query}
                aria-label={t('findConversation')}
                placeholder={t('findConversation')}
                onChange={(event) => {
                  setQuery(event.target.value);
                  if (!('isComposing' in event.nativeEvent && event.nativeEvent.isComposing))
                    finder.current?.find(event.target.value);
                }}
                onCompositionEnd={(event) => finder.current?.find(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    event.stopPropagation();
                    finder.current?.step(event.shiftKey ? -1 : 1);
                  }
                }}
              />
              {query.trim() ? (
                <span role="status" className="shrink-0 text-caption tabular-nums">
                  {position.current}/{position.total}
                </span>
              ) : null}
              <Tooltip content={b('previousMatch')}>
                <Button
                  variant="ghost"
                  size="icon-compact"
                  disabled={!position.total}
                  aria-label={b('previousMatch')}
                  onClick={() => finder.current?.step(-1)}
                >
                  <ChevronDown className="rotate-180" />
                </Button>
              </Tooltip>
              <Tooltip content={b('nextMatch')}>
                <Button
                  variant="ghost"
                  size="icon-compact"
                  disabled={!position.total}
                  aria-label={b('nextMatch')}
                  onClick={() => finder.current?.step(1)}
                >
                  <ChevronDown />
                </Button>
              </Tooltip>
              <Tooltip content={b('closeFind')}>
                <Button
                  variant="ghost"
                  size="icon-compact"
                  aria-label={b('closeFind')}
                  onClick={close}
                >
                  <X />
                </Button>
              </Tooltip>
            </search>,
            open.host,
          )
        : null}
    </>
  );
}
