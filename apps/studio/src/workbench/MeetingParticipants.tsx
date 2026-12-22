import { type MeetingView, type ModelChoice, SECRETARY_ID } from '@corral/contracts';
import { modelNameAlone } from '@corral/core';
import { useModelDisplayName } from '@corral/react';
import {
  AgentAvatar,
  Button,
  fontWeights,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Tooltip,
} from '@corral/react/components';
import { Users } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { sessionRunMode } from './modelChoice.ts';
import { useModelProfiles } from './useModels.ts';

export function useMeetingModelLabel(mode: 'mock' | 'live' | undefined) {
  const profiles = useModelProfiles();
  const modelName = useModelDisplayName();
  return ({ modelProfile: profileId, externalAgent }: ModelChoice, name: string, short = false) => {
    if (externalAgent) {
      const label = externalAgent.config?.model.value;
      return ['ACP', label === name ? null : label, externalAgent.config?.reasoning?.value]
        .filter(Boolean)
        .join(' · ');
    }
    const profile =
      mode === 'mock' ? undefined : profiles?.find((item) => item.profileId === profileId);
    const label = profile?.label ?? modelName(profileId, mode);
    const model = profile && modelNameAlone(profile);
    if (name === label || name === model) return null;
    return short ? (model ?? label) : label;
  };
}

/**
 * Who is in the meeting, behind one button: each by name, short role and model. Whether one
 * answers, waits or failed is said by the answer rows and the activity bar, not here
 * (workbench.md, the meeting).
 */
export function MeetingParticipants({ view }: { view: MeetingView }) {
  const t = useTranslations('Meetings');
  const { mode, live } = useServices();
  const model = useMeetingModelLabel(sessionRunMode(mode, live));
  const people = [
    ...view.config.participants.map((participant) => ({
      id: participant.participantId,
      name: participant.name,
      role: participant.role,
      model: model(participant, participant.name),
    })),
    {
      id: SECRETARY_ID,
      name: t('secretary'),
      role: undefined,
      model: model(view.config.secretary, t('secretary')),
    },
  ];
  return (
    <Popover>
      <Tooltip content={t('participants')}>
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={t('participants')}
              className="shrink-0"
            />
          }
        >
          <Users />
        </PopoverTrigger>
      </Tooltip>
      <PopoverPopup side="top" align="end" width="md" padding="compact">
        <ul aria-label={t('participants')} className="flex flex-col">
          {people.map((person) => (
            <li
              key={person.id}
              data-participant={person.id}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 px-2 py-1.5"
            >
              <AgentAvatar name={person.name} size={24} className="row-span-2 self-start" />
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span
                  className="min-w-0 wrap-anywhere"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {person.name}
                </span>
                {person.role ? (
                  <span className="shrink-0 text-caption text-muted-foreground">{person.role}</span>
                ) : null}
              </span>
              {person.model ? (
                <span className="col-start-2 wrap-anywhere text-caption text-muted-foreground">
                  {person.model}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
