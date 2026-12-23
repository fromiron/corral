import type { MeetingBotFace, MeetingView } from '@corral/contracts';
import { AgentIdentity, type AgentStatus, AgentStatusLabel } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { Elapsed } from '../../workbench/Elapsed.tsx';
import { FAILED_ANSWER } from '../../workbench/session/composer/meeting.tsx';

type Round = MeetingView['rounds'][number];

const GLYPH: Record<string, AgentStatus> = {
  running: 'running',
  waiting: 'queued',
  answered: 'done',
};
const STAGE = {
  review: { label: 'reviewLabel', working: 'reviewing' },
  synthesis: { label: 'synthesisLabel', working: 'synthesisStage' },
} as const;
const ANALYSIS = { label: 'analysisLabel', working: 'analyzing' } as const;

export function WaitingStage({
  stage,
  nameOf,
  faceOf,
}: {
  stage: Round;
  nameOf(participantId: string): string;
  faceOf(participantId: string): MeetingBotFace | undefined;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const tp = useTranslations('Presence');
  const words =
    stage.kind === 'review' || stage.kind === 'synthesis' ? STAGE[stage.kind] : ANALYSIS;
  return (
    <ul aria-label={tb(words.label)} className="chat-turn m-0 flex list-none flex-col gap-3 p-0">
      {stage.answers.map((answer) => {
        const working = answer.status === 'running';
        const face = faceOf(answer.participantId);
        return (
          <li key={answer.participantId} data-waiting-for={answer.participantId}>
            <AgentIdentity
              name={nameOf(answer.participantId)}
              face={face}
              pose={working ? 'running' : undefined}
              avatarSize={face ? 28 : 20}
              trailing={
                <>
                  <AgentStatusLabel
                    status={
                      FAILED_ANSWER.has(answer.status)
                        ? 'failed'
                        : (GLYPH[answer.status] ?? 'stopped')
                    }
                    label={
                      !working
                        ? t(`status.${answer.status}`)
                        : stage.stoppedAt
                          ? tp('state.stopping')
                          : tb(words.working)
                    }
                  />
                  {working ? <Elapsed since={answer.startedAt} /> : null}
                </>
              }
            />
          </li>
        );
      })}
    </ul>
  );
}
