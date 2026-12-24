import { type MeetingConfig, SECRETARY_ID } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { useAssistant } from './assistant.ts';
import { faceIn } from './meetingBots.ts';

export function useMeetingPeople(config: MeetingConfig | undefined) {
  const t = useTranslations('Meetings');
  const { face } = useAssistant();
  return {
    nameOf: (id: string) =>
      id === SECRETARY_ID
        ? (config?.secretary.name ?? t('secretary'))
        : (config?.participants.find((person) => person.participantId === id)?.name ?? id),
    faceOf: (id: string) => (id === SECRETARY_ID ? face : config ? faceIn(config, id) : undefined),
  };
}
