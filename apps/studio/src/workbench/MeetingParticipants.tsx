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
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { SaveTeamDialog } from './MeetingBotEditor.tsx';
import { sessionRunMode } from './modelChoice.ts';
import { openNewMeeting } from './NewMeeting.tsx';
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
export function MeetingParticipants({ view, projectId }: { view: MeetingView; projectId: string }) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBots');
  const [open, setOpen] = useState(false);
  const [savingTeam, setSavingTeam] = useState(false);
  const { mode, live } = useServices();
  const model = useMeetingModelLabel(sessionRunMode(mode, live));
  const people = [
    ...view.config.participants.map((participant) => ({
      id: participant.participantId,
      name: participant.name,
      role: participant.role,
      face: participant.face,
      model: model(participant, participant.name),
    })),
    {
      id: SECRETARY_ID,
      name: t('secretary'),
      role: undefined,
      face: undefined,
      model: model(view.config.secretary, t('secretary')),
    },
  ];
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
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
                <AgentAvatar
                  name={person.name}
                  face={person.face}
                  size={24}
                  className="row-span-2 self-start"
                />
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span
                    className="min-w-0 wrap-anywhere"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {person.name}
                  </span>
                  {person.role ? (
                    <span className="shrink-0 text-caption text-muted-foreground">
                      {person.role}
                    </span>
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
          <div className="mt-1 flex flex-wrap gap-1 border-t border-border/60 px-1 pt-1.5">
            <Button
              variant="ghost"
              size="compact"
              onClick={() => {
                setOpen(false);
                openNewMeeting(projectId, {
                  participants: view.config.participants,
                  secretary: view.config.secretary,
                });
              }}
            >
              {tb('sameTeam')}
            </Button>
            <Button
              variant="ghost"
              size="compact"
              onClick={() => {
                setOpen(false);
                setSavingTeam(true);
              }}
            >
              {tb('saveTeam')}
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
      {savingTeam ? (
        <SaveTeamDialog config={view.config} onClose={() => setSavingTeam(false)} />
      ) : null}
    </>
  );
}
