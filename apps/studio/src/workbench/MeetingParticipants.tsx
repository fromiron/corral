import { type MeetingView, type ModelChoice, SECRETARY_ID } from '@corral/contracts';
import { modelNameAlone } from '@corral/core';
import { useModelDisplayName } from '@corral/react';
import {
  AgentAvatar,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  fontWeights,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { SaveTeamDialog } from './MeetingBotEditor.tsx';
import { MeetingJudgeEditor } from './MeetingJudgeField.tsx';
import { useMeetingPeople } from './meetingPeople.ts';
import { sessionRunMode } from './modelChoice.ts';
import { openNewMeeting } from './newMeetingRequest.ts';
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
 * Who is in the meeting: each by name, short role and model. Whether one answers, waits or failed
 * is said by the answer rows and the activity bar, not here (workbench.md, the meeting).
 */
export function MeetingParticipants({
  view,
  projectId,
  open,
  onOpenChange,
  refresh,
}: {
  view: MeetingView;
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refresh?: () => Promise<void>;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBots');
  const [savingTeam, setSavingTeam] = useState(false);
  const { mode, live, meetings, models } = useServices();
  const model = useMeetingModelLabel(sessionRunMode(mode, live));
  const { nameOf, faceOf } = useMeetingPeople(view.config);
  const secretary = nameOf(SECRETARY_ID);
  const people = [
    ...view.config.participants.map((participant) => ({
      id: participant.participantId,
      name: participant.name,
      role: participant.role,
      face: faceOf(participant.participantId),
      model: model(participant, participant.name),
    })),
    {
      id: SECRETARY_ID,
      name: secretary,
      role: undefined,
      face: faceOf(SECRETARY_ID),
      model: model(view.config.secretary, secretary),
    },
  ];
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('participants')}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <ul aria-label={t('participants')} className="flex flex-col">
              {people.map((person) => (
                <li
                  key={person.id}
                  data-participant={person.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 py-1.5"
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
                      <span className="max-w-1/2 shrink-0 truncate text-caption text-muted-foreground">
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
            {open &&
            refresh &&
            live &&
            models &&
            meetings.setJudge &&
            view.config.participants.length > 1 ? (
              <MeetingJudgeEditor
                key={JSON.stringify(view.config.judge)}
                view={view}
                refresh={refresh}
              />
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="tertiary"
              onClick={() => {
                onOpenChange(false);
                openNewMeeting(projectId, {
                  participants: view.config.participants,
                  secretary: view.config.secretary,
                });
              }}
            >
              {tb('sameTeam')}
            </Button>
            <Button
              variant="tertiary"
              onClick={() => {
                onOpenChange(false);
                setSavingTeam(true);
              }}
            >
              {tb('saveTeam')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {savingTeam ? (
        <SaveTeamDialog config={view.config} onClose={() => setSavingTeam(false)} />
      ) : null}
    </>
  );
}
