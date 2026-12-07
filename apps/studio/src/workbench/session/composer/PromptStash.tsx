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
import { Archive } from '@corral/react/icons';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { dropStashed, type StashEntry, usePromptStash } from '../../promptStash.ts';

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
  const format = useFormatter();
  const entries = usePromptStash(sessionId);
  const [open, setOpen] = useState(false);
  if (!entries.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={tc('stash.title')}>
        <PopoverTrigger
          render={<button type="button" />}
          disabled={disabled}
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
                disabled={disabled || !canStash}
                onClick={() => {
                  onStash();
                  setOpen(false);
                }}
              >
                {tc('stash.save')}
              </Button>
            </div>
            <ul className="flex max-h-72 min-w-0 flex-col gap-1 overflow-y-auto">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex min-w-0 flex-col gap-1 rounded-lg fill-group px-2 py-1.5"
                >
                  <p className="line-clamp-2 whitespace-pre-wrap break-words text-caption">
                    {entry.text}
                  </p>
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 flex-1 truncate text-micro text-muted-foreground">
                      {format.dateTime(new Date(entry.createdAt), {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </span>
                    <Button
                      variant="tertiary"
                      disabled={disabled}
                      aria-label={tc('stash.restoreOne', { text: entry.text.slice(0, 40) })}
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
                      disabled={disabled}
                      aria-label={tc('stash.deleteOne', { text: entry.text.slice(0, 40) })}
                      onClick={() => dropStashed(sessionId, entry.id)}
                    >
                      {tc('stash.delete')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </SizeScope>
      </PopoverPopup>
    </Popover>
  );
}
