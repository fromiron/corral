import type { MeetingBotFace } from '@corral/contracts';
import { AgentAvatar, cn, focusRing } from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import type { MeetingLanes } from './boardModel.ts';
import { semibold } from './DecisionCards.tsx';

export function DecisionStrip({
  lanes,
  handed,
  noting,
  name,
  face,
  onOpen,
}: {
  lanes: MeetingLanes;
  handed: number;
  noting: boolean;
  name: string;
  face: MeetingBotFace | undefined;
  onOpen(): void;
}) {
  const t = useTranslations('MeetingBoard');
  const [lane, count] = lanes.open
    ? (['decide', lanes.open] as const)
    : lanes.decided
      ? (['settled', lanes.decided] as const)
      : lanes.verify.length
        ? (['verify', lanes.verify.length] as const)
        : (['work', handed] as const);
  if (!count) return null;
  return (
    <button
      type="button"
      data-decision-strip
      className={cn(
        'mb-2 flex h-10 w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-border/60 bg-card px-2.5 text-start text-body transition-colors hover:bg-hover',
        focusRing,
      )}
      onClick={onOpen}
    >
      <AgentAvatar name={name} face={face} size={22} pose={noting ? 'running' : undefined} round />
      <span className="min-w-0 flex-1 truncate tabular-nums" style={semibold}>
        {t(`lanes.${lane}`)} {count}
      </span>
      {noting ? (
        <span role="status" className="shimmer-text shrink-0 text-caption">
          {t('liveNotes.reading')}
        </span>
      ) : null}
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
