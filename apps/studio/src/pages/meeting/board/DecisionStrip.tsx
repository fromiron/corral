import { Button } from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import type { MeetingLanes } from './boardModel.ts';

export function DecisionStrip({
  lanes,
  handed,
  noting,
  onOpen,
}: {
  lanes: MeetingLanes;
  handed: number;
  noting: boolean;
  onOpen(): void;
}) {
  const t = useTranslations('MeetingBoard');
  const [lane, count] = lanes.open
    ? (['decide', lanes.open] as const)
    : lanes.decided
      ? (['settled', lanes.decided] as const)
      : lanes.verify.length
        ? (['verify', lanes.verify.length] as const)
        : lanes.agreed.length
          ? (['agreed', lanes.agreed.length] as const)
          : (['work', handed] as const);
  if (!count) return null;
  return (
    <>
      <Button
        variant="ghost"
        size="compact"
        trailingIcon={ChevronRight}
        data-decision-strip
        className="tabular-nums"
        onClick={onOpen}
      >
        {t(`lanes.${lane}`)} {count}
      </Button>
      <span role="status" className="sr-only">
        {noting ? t('liveNotes.reading') : ''}
      </span>
    </>
  );
}
