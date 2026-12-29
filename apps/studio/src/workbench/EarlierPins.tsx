import {
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import {
  AgentAvatar,
  Button,
  CheckboxGroup,
  CheckboxItem,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  fontWeights,
  ScrollArea,
} from '@corral/react/components';
import { Pin } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { earlierPins } from './meetingQuote.ts';
import { useReading } from './reading.ts';
import { useSessionAge } from './useSessionAge.ts';

interface Place {
  projectId: string;
  sessionId: string;
}

function useEarlierPins({ projectId, sessionId }: Place) {
  const { repository } = useServices();
  return useReading('earlier-pins', `${projectId}:${sessionId}`, async () =>
    earlierPins(await repository.listSessions(projectId), sessionId),
  );
}

export function EarlierPinsOffer({ onOpen, ...place }: Place & { onOpen: () => void }) {
  const t = useTranslations('Meetings');
  const read = useEarlierPins(place);
  const count = read.value?.reduce((sum, meeting) => sum + meeting.pins.length, 0) ?? 0;
  if (!count) return null;
  return (
    <div className="flex justify-center pt-3">
      <Button variant="tertiary" size="compact" leadingIcon={Pin} onClick={onOpen}>
        {t('earlierPinsOffer', { count })}
      </Button>
    </div>
  );
}

export function EarlierPinsDialog({
  value,
  onChange,
  onClose,
  ...place
}: Place & {
  value: TextAttachment[];
  onChange: (next: TextAttachment[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations('Meetings');
  const age = useSessionAge();
  const read = useEarlierPins(place);
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const meetings = read.value ?? [];
  const quotes = meetings.flatMap((meeting) => meeting.pins.map((pin) => pin.quote));
  const held = new Set(value.map(textAttachmentKey));
  const isPicked = (quote: TextAttachment) => {
    const key = textAttachmentKey(quote);
    return changed.get(key) ?? held.has(key);
  };
  const listed = new Set(quotes.map(textAttachmentKey));
  const others = value.filter((item) => !listed.has(textAttachmentKey(item)));
  const picked = quotes.filter(isPicked);
  const full = others.length + picked.length >= TEXT_ATTACHMENT_MAX_COUNT;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" position="top" className="origin-top overflow-hidden">
        <div className="grid max-h-[calc(88dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] text-body">
          <DialogHeader className="min-h-7 flex-row items-center justify-between pe-8">
            <DialogTitle>{t('earlierPins')}</DialogTitle>
            {picked.length ? (
              <span role="status" className="shrink-0 text-muted-foreground">
                {t('earlierPinsPicked', { count: picked.length })}
              </span>
            ) : null}
          </DialogHeader>
          <ScrollArea scrollFade className="-mx-4 -my-1 h-auto min-h-0 w-[calc(100%+2rem)]">
            <div className="flex flex-col gap-5 px-4 py-1">
              {meetings.map((meeting) => (
                <section key={meeting.sessionId} className="flex min-w-0 flex-col gap-1">
                  <div className="flex min-w-0 items-baseline gap-2 px-2.5">
                    <h3
                      className="min-w-0 truncate"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      {meeting.title}
                    </h3>
                    <span className="shrink-0 text-caption text-muted-foreground">
                      {age(meeting.updatedAt)}
                    </span>
                  </div>
                  <CheckboxGroup
                    aria-label={meeting.title}
                    className="w-full"
                    checkedIndices={
                      new Set(
                        meeting.pins.flatMap(({ quote }, index) =>
                          isPicked(quote) ? [index] : [],
                        ),
                      )
                    }
                  >
                    {meeting.pins.map(({ cardId, quote, speaker }, index) => {
                      const checked = isPicked(quote);
                      return (
                        <CheckboxItem
                          key={cardId}
                          index={index}
                          checked={checked}
                          disabled={!checked && full}
                          label={`${speaker.name}: ${quote.text}`}
                          onToggle={() =>
                            setChanged((now) =>
                              new Map(now).set(textAttachmentKey(quote), !checked),
                            )
                          }
                          className="gap-3 py-2.5"
                        >
                          <span className="grid min-w-0 flex-1 gap-1">
                            <span className="line-clamp-3 whitespace-pre-line break-words">
                              {quote.text}
                            </span>
                            <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
                              <AgentAvatar
                                name={speaker.name}
                                face={speaker.face}
                                size={16}
                                round
                              />
                              <span className="truncate">{speaker.name}</span>
                            </span>
                          </span>
                        </CheckboxItem>
                      );
                    })}
                  </CheckboxGroup>
                </section>
              ))}
              {read.state === 'failed' ? (
                <p role="alert" className="px-2.5 text-destructive">
                  {t('earlierPinsFailed')}
                </p>
              ) : read.state === 'ready' && !meetings.length ? (
                <p role="status" className="px-2.5 py-6 text-center text-muted-foreground">
                  {t('earlierPinsNone')}
                </p>
              ) : null}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="tertiary" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              disabled={!changed.size}
              onClick={() => {
                onChange([...others, ...picked]);
                onClose();
              }}
            >
              {t('earlierPinsAdd')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
