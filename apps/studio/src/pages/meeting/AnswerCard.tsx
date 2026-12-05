import { type MeetingAnswerView, SECRETARY_ID } from '@corral/contracts';
import {
  AgentIdentity,
  type AgentStatus,
  AgentStatusLabel,
  Button,
  CopyTextButton,
  FailureNotice,
  SafeMarkdown,
} from '@corral/react/components';
import { PanelRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { MeetingDiagnostics } from '../../workbench/MeetingDiagnostics.tsx';
import { answerLabel } from '../../workbench/meetingActivity.ts';
import { preferences } from '../../workbench/preferences.ts';
import { TurnActions } from '../../workbench/RunMessage.tsx';
import { FAILED_ANSWER } from '../../workbench/session/composer/meeting.tsx';
import { useCorralRun } from '../../workbench/useCorralChat.ts';

const ANSWER_GLYPH: Record<string, AgentStatus> = {
  running: 'running',
  waiting: 'queued',
  stopped: 'stopped',
};

export function AnswerCard({
  answer,
  name,
  stopped,
  onOpenMinutes,
}: {
  answer: MeetingAnswerView;
  name: string;
  stopped: boolean;
  onOpenMinutes?: (() => void) | undefined;
}) {
  const t = useTranslations('Meetings');
  const tp = useTranslations('Presence');
  const detailed = useStore(preferences, (state) => state.chatDensity === 'detailed');
  const failed = FAILED_ANSWER.has(answer.status);
  const httpStatus = /\b(?:HTTP|status)\s*:?\s*(\d{3})\b/i.exec(answer.detail ?? '')?.[1];
  const minutes = answer.status === 'answered' && onOpenMinutes;
  return (
    <article
      aria-label={name}
      className="chat-turn turn-actions-scope flex min-w-0 flex-col gap-1.5 wrap-anywhere"
    >
      <header>
        <AgentIdentity
          name={name}
          avatarSize={20}
          trailing={
            <>
              {answer.status !== 'answered' ? (
                <AgentStatusLabel
                  data-presence-label={
                    answer.status === 'running' && answer.runId
                      ? answerLabel(answer.runId)
                      : undefined
                  }
                  role={answer.status === 'running' ? 'status' : undefined}
                  status={failed ? 'failed' : (ANSWER_GLYPH[answer.status] ?? 'stopped')}
                  label={
                    answer.status === 'running' && stopped
                      ? tp('state.stopping')
                      : t(`status.${answer.status}`)
                  }
                  className={failed ? 'text-danger' : undefined}
                />
              ) : null}
              {detailed && answer.runId ? (
                <Link
                  to="/runs/$runId"
                  params={{ runId: answer.runId }}
                  className="text-caption text-muted-foreground hover:text-foreground hover:underline"
                >
                  {t('openRun')}
                </Link>
              ) : null}
            </>
          }
        />
      </header>
      {minutes ? (
        <div className="flex flex-col items-start gap-2">
          <Button variant="secondary" onClick={onOpenMinutes}>
            <PanelRight />
            {t('viewMinutes')}
          </Button>
        </div>
      ) : answer.text ? (
        <SafeMarkdown text={answer.text} size="chat" />
      ) : answer.status === 'answered' ? (
        <p className="text-body text-muted-foreground">{t('answerNotKept')}</p>
      ) : answer.status === 'running' && answer.runId && answer.participantId !== SECRETARY_ID ? (
        <StreamingAnswer runId={answer.runId} />
      ) : null}
      {failed && answer.detail ? (
        answer.detail.startsWith('the model request failed: ') ? (
          <FailureNotice message={answer.detail} />
        ) : (
          <div className="text-caption">
            <p className="text-danger">
              {t(httpStatus ? 'requestFailed' : 'answerFailedHint', { status: httpStatus ?? '' })}
            </p>
            <MeetingDiagnostics text={answer.detail} />
          </div>
        )
      ) : null}
      {detailed && answer.usage ? (
        <p className="text-caption text-muted-foreground tabular-nums">
          {t('usage', { tokens: answer.usage.outputTokens, calls: answer.usage.modelCalls })}
          {answer.usage.unknown ? ` · ${t('usageUnknown')}` : ''}
        </p>
      ) : null}
      {answer.text && !minutes ? (
        <TurnActions>
          <CopyTextButton text={answer.text} />
        </TurnActions>
      ) : null}
    </article>
  );
}

function StreamingAnswer({ runId }: { runId: string }) {
  const { state } = useCorralRun(runId, true, false);
  const text = Object.entries(state.streams)
    .filter(([id, stream]) => {
      const call = state.projection?.modelCalls[id];
      return call && !call.finished && !stream.broken && !stream.completed;
    })
    .at(-1)?.[1].text;
  return text ? <SafeMarkdown text={text} size="chat" /> : null;
}
