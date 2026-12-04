import { type MeetingView, SECRETARY_ID } from '@corral/contracts';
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
import { useModelProfiles } from './useModels.ts';

/**
 * Who is in the meeting, behind one button: each by name, short role and model. Whether one
 * answers, waits or failed is said by the answer rows and the activity bar, not here
 * (workbench.md, the meeting).
 */
export function MeetingParticipants({ view }: { view: MeetingView }) {
  const t = useTranslations('Meetings');
  const profiles = useModelProfiles();
  const label = (profile: string) =>
    profiles?.find((item) => item.profileId === profile)?.label ?? profile;
  const people = [
    ...view.config.participants.map((participant) => ({
      id: participant.participantId,
      name: participant.name,
      role: participant.role,
      model: label(participant.modelProfile),
    })),
    {
      id: SECRETARY_ID,
      name: t('secretary'),
      role: undefined,
      model: label(view.config.secretary.modelProfile),
    },
  ];
  return (
    <Popover>
      <Tooltip content={t('participants')}>
        <PopoverTrigger
          aria-label={t('participants')}
          render={<Button variant="ghost" size="icon-compact" className="shrink-0" />}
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
              {/* A participant still named after its model shows that name once. */}
              {person.model === person.name ? null : (
                <span className="col-start-2 wrap-anywhere text-caption text-muted-foreground">
                  {person.model}
                </span>
              )}
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
