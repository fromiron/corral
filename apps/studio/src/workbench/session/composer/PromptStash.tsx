import {
  Button,
  chipClass,
  fontWeights,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SizeScope,
  Tooltip,
} from '@corral/react/components';
import { Archive, FileText, ImageIcon } from '@corral/react/icons';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { type StashEntry, usePromptStash } from '../../promptStash.ts';

const TODAY = { timeStyle: 'short' } as const;
const OTHER_DAY = { dateStyle: 'short' } as const;
const FULL = { dateStyle: 'medium', timeStyle: 'short' } as const;

const titleOf = (entry: StashEntry) =>
  entry.text.trim() || entry.textAttachments[0]?.name || entry.images[0]?.name || '';

export function PromptStash({
  sessionId,
  canStash,
  disabled,
  onStash,
  onRestore,
}: {
  sessionId: string;
  canStash: boolean;
  disabled: boolean;
  onStash: () => void;
  onRestore: (entry: StashEntry) => void;
}) {
  const tc = useTranslations('Composer');
  const ts = useTranslations('Sessions');
  const format = useFormatter();
  const { promptStash } = useServices();
  const entries = usePromptStash(promptStash, sessionId);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const locked = disabled || deleting;
  const now = promptStash.now();
  const today = new Date(now).toDateString();
  if (!entries.length) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void promptStash.pruneExpired(sessionId);
      }}
    >
      <Tooltip content={tc('stash.title')}>
        <PopoverTrigger
          render={<button type="button" />}
          disabled={locked}
          data-slot="prompt-stash"
          aria-label={tc('stash.open', { count: entries.length })}
          className={`${chipClass} shrink-0`}
        >
          <Archive className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="tabular-nums">{entries.length}</span>
        </PopoverTrigger>
      </Tooltip>
      <PopoverPopup width="md" padding="compact" side="top" aria-label={tc('stash.title')}>
        <SizeScope size="compact">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
                {tc('stash.title')}
              </p>
              <Button
                variant="ghost"
                disabled={locked || !canStash}
                onClick={() => {
                  onStash();
                  setOpen(false);
                }}
              >
                {tc('stash.save')}
              </Button>
            </div>
            <ul className="flex max-h-72 min-w-0 flex-col gap-1 overflow-y-auto">
              {entries.map((entry) => {
                const title = titleOf(entry);
                const short = title.slice(0, 40);
                const { attachments, expired } = promptStash.restorable(entry, now);
                const FileIcon = entry.textAttachments.length ? FileText : ImageIcon;
                const created = new Date(entry.createdAt);
                return (
                  <li
                    key={entry.id}
                    className="flex min-w-0 flex-col gap-1 rounded-lg fill-group px-2 py-1.5"
                  >
                    {entry.text.trim() ? (
                      <p className="line-clamp-2 whitespace-pre-wrap break-words text-caption">
                        {entry.text}
                      </p>
                    ) : (
                      <p className="flex min-w-0 items-center gap-1.5 text-caption">
                        <FileIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 truncate">{title}</span>
                      </p>
                    )}
                    <div className="flex min-w-0 items-center gap-1">
                      <div className="flex min-w-0 flex-1 flex-col text-micro text-muted-foreground">
                        <span className="truncate">
                          <time dateTime={entry.createdAt} title={format.dateTime(created, FULL)}>
                            {format.dateTime(
                              created,
                              created.toDateString() === today ? TODAY : OTHER_DAY,
                            )}
                          </time>
                          {attachments
                            ? ` · ${ts('queueAttachments', { count: attachments })}`
                            : null}
                        </span>
                        {expired ? (
                          <span className="truncate text-warning">
                            {tc('stash.expired', { count: expired })}
                          </span>
                        ) : null}
                      </div>
                      <Button
                        variant="tertiary"
                        disabled={locked}
                        aria-label={tc('stash.restoreOne', { text: short })}
                        onClick={() => {
                          onRestore(entry);
                          setOpen(false);
                        }}
                      >
                        {tc('stash.restore')}
                      </Button>
                      <Button
                        variant="ghost"
                        tone="destructive"
                        disabled={locked}
                        aria-label={tc('stash.deleteOne', { text: short })}
                        onClick={() => {
                          setDeleting(true);
                          void promptStash
                            .remove(sessionId, entry.id)
                            .finally(() => setDeleting(false));
                        }}
                      >
                        {tc('stash.delete')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </SizeScope>
      </PopoverPopup>
    </Popover>
  );
}
