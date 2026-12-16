import { type MeetingAnswerView, SECRETARY_ID } from '@corral/contracts';
import {
  AgentIdentity,
  type AgentStatus,
  AgentStatusLabel,
  Button,
  CopyTextButton,
  cn,
  FailureNotice,
  fontWeights,
  SafeMarkdown,
  Tooltip,
} from '@corral/react/components';
import { FileText, Pin, Presentation } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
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
  minutes,
  anchor,
  embedded = false,
  onOpenFile,
  onPin,
}: {
  answer: MeetingAnswerView;
  name: string;
  stopped: boolean;
  minutes?: { summary: string; onOpen(): void } | undefined;
  anchor?: string;
  embedded?: boolean;
  onOpenFile?: ((path: string) => void) | undefined;
  onPin?: ((text: string) => Promise<boolean>) | undefined;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const tp = useTranslations('Presence');
  const body = useRef<HTMLDivElement>(null);
  const [pinNote, setPinNote] = useState('');
  const pin = async () => {
    const selection = window.getSelection();
    const text = selection?.toString().trim() ?? '';
    const inside = selection?.anchorNode && body.current?.contains(selection.anchorNode);
    if (!text || !inside || !onPin) {
      setPinNote(tb('pinFromAnswer'));
      return;
    }
    setPinNote('');
    if (await onPin(text)) selection?.removeAllRanges();
  };
  const read = answer.readFiles ?? [];
  const detailed = useStore(preferences, (state) => state.chatDensity === 'detailed');
  const failed = FAILED_ANSWER.has(answer.status);
  const httpStatus = /\b(?:HTTP|status)\s*:?\s*(\d{3})\b/i.exec(answer.detail ?? '')?.[1];
  const milestone = answer.status === 'answered' ? minutes : undefined;
  const report = answer.verification;
  const sections = report
    ? [
        {
          label: tb('confirmedEvidence'),
          lines: report.evidence.map(({ source, quote }) => `${source} — ${quote}`),
          empty: tb('noEvidence'),
        },
        { label: tb('differences'), lines: report.dissent, empty: tb('noneReported') },
        { label: tb('unknowns'), lines: report.unverified, empty: tb('noneReported') },
      ]
    : [];
  return (
    <article
      aria-label={name}
      data-meeting-answer={anchor}
      tabIndex={anchor ? -1 : undefined}
      className={cn(
        'turn-actions-scope flex min-w-0 flex-col gap-1.5 wrap-anywhere outline-none',
        embedded ? 'p-3' : 'chat-turn',
      )}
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
      {milestone ? (
        <div
          data-minutes-card
          className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border/60 p-3"
        >
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span style={{ fontVariationSettings: fontWeights.semibold }}>{t('minutesCard')}</span>
            {milestone.summary ? (
              <span className="text-caption text-muted-foreground tabular-nums">
                {milestone.summary}
              </span>
            ) : null}
          </div>
          <Button variant="secondary" onClick={milestone.onOpen}>
            <Presentation />
            {t('viewMinutes')}
          </Button>
        </div>
      ) : answer.text ? (
        <div ref={body}>
          <SafeMarkdown text={answer.text} size="chat" />
        </div>
      ) : answer.status === 'answered' ? (
        <p className="text-body text-muted-foreground">{t('answerNotKept')}</p>
      ) : answer.status === 'running' && answer.runId && answer.participantId !== SECRETARY_ID ? (
        <StreamingAnswer runId={answer.runId} />
      ) : null}
      {sections.length ? (
        <dl className="grid gap-2 border-l border-border ps-3 text-body">
          {sections.map(({ label, lines, empty }) => (
            <div key={label}>
              <dt className="text-caption text-muted-foreground">{label}</dt>
              {lines.length ? lines.map((line) => <dd key={line}>{line}</dd>) : <dd>{empty}</dd>}
            </div>
          ))}
        </dl>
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
      {read.length && answer.status === 'answered' ? (
        <details data-read-files className="text-caption text-muted-foreground">
          <summary>
            <FileText aria-hidden="true" className="size-3.5" />
            {tb('readFiles', { count: read.length })}
          </summary>
          <ul className="mt-1 flex flex-col items-start gap-0.5 ps-5">
            {read.map((path) => (
              <li key={path} className="max-w-full min-w-0">
                {onOpenFile ? (
                  <Button
                    variant="ghost"
                    data-read-path={path}
                    className="h-auto max-w-full justify-start px-1.5 py-0.5 font-mono text-caption"
                    onClick={() => onOpenFile(path)}
                  >
                    <span className="truncate">{path}</span>
                  </Button>
                ) : (
                  <span className="font-mono wrap-anywhere">{path}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {answer.text && !milestone ? (
        <TurnActions>
          <CopyTextButton
            text={[
              answer.text,
              ...sections.map(
                ({ label, lines, empty }) => `${label}\n${lines.length ? lines.join('\n') : empty}`,
              ),
            ].join('\n\n')}
          />
          {onPin ? (
            <Tooltip content={tb('pin')}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tb('pin')}
                data-pin-passage
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void pin()}
              >
                <Pin />
              </Button>
            </Tooltip>
          ) : null}
        </TurnActions>
      ) : null}
      {pinNote ? (
        <p role="status" className="text-caption text-muted-foreground">
          {pinNote}
        </p>
      ) : null}
    </article>
  );
}

function StreamingAnswer({ runId }: { runId: string }) {
  const tb = useTranslations('MeetingBoard');
  const { state } = useCorralRun(runId, true, false);
  const reading = Object.values(state.projection?.toolCalls ?? {})
    .flatMap((call) => (call.readPath ? [call.readPath] : []))
    .at(-1);
  const text = Object.entries(state.streams)
    .filter(([id, stream]) => {
      const call = state.projection?.modelCalls[id];
      return call && !call.finished && !stream.broken && !stream.completed;
    })
    .at(-1)?.[1].text;
  return (
    <>
      {reading ? (
        <p data-reading className="shimmer-text text-caption wrap-anywhere">
          {tb('reading', { path: reading })}
        </p>
      ) : null}
      {text ? <SafeMarkdown text={text} size="chat" /> : null}
    </>
  );
}
