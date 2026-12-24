import { type MeetingView, SECRETARY_ID } from '@corral/contracts';
import { PeekingPets } from '@corral/react/components';
import { type ReactNode, type Ref, useCallback, useState } from 'react';
import { useTranslations } from 'use-intl';
import { personActivity } from '../../meetingActivity.ts';
import { useMeetingPeople } from '../../meetingPeople.ts';

const SEAT = 60;
const EDGES = 46;
const ACTIVITY_ROOM = 200;

export function usePetRoom(pets: number) {
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  const measured = useCallback((node: HTMLElement | null) => {
    if (!node || typeof ResizeObserver === 'undefined') return;
    const read = () => setWidth(node.clientWidth || Number.POSITIVE_INFINITY);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [width - pets * SEAT - EDGES >= ACTIVITY_ROOM, measured] as const;
}

export function MeetingPets({
  ref,
  view,
  chosen,
  greet,
  disabled,
  activity,
  onPress,
}: {
  ref: Ref<HTMLDivElement>;
  view: MeetingView;
  chosen: readonly string[];
  greet: boolean;
  disabled: boolean;
  activity: ReactNode;
  onPress(participantId: string): void;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const { nameOf, faceOf } = useMeetingPeople(view.config);
  const tp = useTranslations('Presence');
  const words = (id: string) => {
    const { activity, stopping } = personActivity(view, id);
    if (activity === 'rest') return undefined;
    if (stopping) return tp('state.stopping');
    if (activity === 'sealed') return tb('deck.sealedAnswer');
    if (activity === 'failed') return t('status.failed');
    return id === SECRETARY_ID && view.liveNotes?.readingRoundId
      ? tb('liveNotes.reading')
      : t('status.running');
  };
  const pets = [
    ...view.config.participants.map((person) => ({ id: person.participantId, role: person.role })),
    { id: SECRETARY_ID, role: undefined },
  ].flatMap(({ id, role }) => {
    const face = faceOf(id);
    if (!face) return [];
    const { activity, finished } = personActivity(view, id);
    return [
      {
        id,
        name: nameOf(id),
        detail:
          role ??
          (id === SECRETARY_ID && nameOf(id) !== t('secretary') ? t('secretary') : undefined),
        face,
        activity,
        status: words(id),
        finished,
        chosen: chosen.includes(id),
        apart: id === SECRETARY_ID,
      },
    ];
  });
  return (
    <div
      ref={ref}
      data-perch
      className="relative isolate flex h-13 items-end gap-3 px-3 @md/composer-surface:px-4"
    >
      <div className="flex min-w-0 flex-1">{activity}</div>
      <PeekingPets
        label={t('recipients.pick')}
        pets={pets}
        greet={greet}
        disabled={disabled}
        onPress={onPress}
        className="max-w-full"
      />
    </div>
  );
}
