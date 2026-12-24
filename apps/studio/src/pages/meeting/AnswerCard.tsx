import {
  type MeetingAnswerSource,
  type MeetingAnswerView,
  type MeetingBotFace,
  SECRETARY_ID,
} from '@corral/contracts';
import {
  AgentAvatar,
  type AgentStatus,
  AgentStatusLabel,
  Button,
  CopyTextButton,
  cn,
  FailureNotice,
  focusRing,
  fontWeights,
  SafeMarkdown,
  Tooltip,
} from '@corral/react/components';
import { FileText, Pin, UserPlus } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { Elapsed } from '../../workbench/Elapsed.tsx';
import { MeetingDiagnostics } from '../../workbench/MeetingDiagnostics.tsx';
import { answerLabel } from '../../workbench/meetingActivity.ts';
import { preferences } from '../../workbench/preferences.ts';
import { TurnActions } from '../../workbench/RunMessage.tsx';
import { FAILED_ANSWER } from '../../workbench/session/composer/meeting.tsx';
import { useCorralRun } from '../../workbench/useCorralChat.ts';
import { usePetPose } from '../../workbench/usePetPose.ts';

const ANSWER_GLYPH: Record<string, AgentStatus> = {
  running: 'running',
  waiting: 'queued',
  stopped: 'stopped',
};

function quotePreview(quote: string) {
  const characters = Array.from(quote);
  return characters.length > 180 ? `${characters.slice(0, 180).join('')}…` : quote;
}

export function AnswerCard({
  answer,
  name,
  role,
  face,
  faceSize,
  stopped,
  anchor,
  embedded = false,
  fold,
  onOpenFile,
  onPin,
  onWiden,
  sourceLink,
  reading,
}: {
  answer: MeetingAnswerView;
  reading?: ReactNode;
  sourceLink?: (source: MeetingAnswerSource) => { name: string; stage: string; open: () => void };
  name: string;
  role?: string | undefined;
  face?: MeetingBotFace | undefined;
  faceSize: number;
  stopped: boolean;
  anchor?: string;
  embedded?: boolean;
  fold?: { open: boolean; onOpen(open: boolean): void } | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
  onPin?: ((text: string) => Promise<boolean>) | undefined;
  onWiden?: ((passage: string | null) => boolean) | undefined;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const tp = useTranslations('Presence');
  const body = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState('');
  const selected = () => {
    const selection = window.getSelection();
    const inside = selection?.anchorNode && body.current?.contains(selection.anchorNode);
    return (inside && selection.toString().trim()) || null;
  };
  const pin = async () => {
    const text = selected();
    if (!text || !onPin) return setNote(tb('pinFromAnswer'));
    setNote('');
    if (await onPin(text)) window.getSelection()?.removeAllRanges();
  };
  const pose = usePetPose(answer.status);
  const read = answer.readFiles ?? [];
  const detailed = useStore(preferences, (state) => state.chatDensity === 'detailed');
  const failed = FAILED_ANSWER.has(answer.status);
  const httpStatus = /\b(?:HTTP|status)\s*:?\s*(\d{3})\b/i.exec(answer.detail ?? '')?.[1];
  const report = answer.verification;
  type Row = {
    text: string;
    sources?: MeetingAnswerSource[];
    header?: boolean;
    issue?: string;
    literal?: boolean;
  };
  const sections: { label: string; lines: Row[]; empty: string }[] = report
    ? [
        {
          label: tb('confirmedEvidence'),
          lines: report.evidence.map(({ source, quote }) => ({
            text: `${source} — ${quote}`,
            literal: true,
          })),
          empty: tb('noEvidence'),
        },
        {
          label: tb('differences'),
          lines: report.dissent.flatMap((item): Row[] =>
            typeof item === 'string'
              ? [{ text: item }]
              : [
                  { text: item.issue, header: true },
                  ...item.positions.map((position) => ({
                    issue: item.issue,
                    text: position.stance,
                    sources: position.sources,
                  })),
                ],
          ),
          empty: report.incomplete ? '' : tb('noneReported'),
        },
        {
          label: tb('unknowns'),
          lines: report.unverified.map((item) =>
            typeof item === 'string' ? { text: item } : item,
          ),
          empty: report.incomplete ? '' : tb('noneReported'),
        },
      ].filter((section) => section.lines.length || section.empty)
    : [];
  const copySection = (line: Row) =>
    [
      line.text,
      ...(line.sources ?? []).map((source) => {
        const link = sourceLink?.(source);
        return link ? `${link.name} · ${link.stage} — ${source.quote}` : source.quote;
      }),
    ].join('\n');
  return (
    <article
      aria-label={name}
      data-meeting-answer={anchor}
      data-chat-part={anchor}
      tabIndex={anchor ? -1 : undefined}
      className={cn(
        'turn-actions-scope flex min-w-0 items-start gap-3 wrap-anywhere outline-none',
        embedded ? 'p-3' : 'chat-turn',
      )}
    >
      <AgentAvatar name={name} face={face} pose={pose} size={faceSize} round className="shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-body">
          <span
            className="max-w-full truncate"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {name}
          </span>
          {role ? (
            <span className="max-w-full truncate text-caption text-muted-foreground">{role}</span>
          ) : null}
          {answer.status !== 'answered' ? (
            <AgentStatusLabel
              data-presence-label={
                answer.status === 'running' && answer.runId ? answerLabel(answer.runId) : undefined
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
          {answer.status === 'running' ? <Elapsed since={answer.startedAt} /> : null}
          {reading}
          {detailed && answer.runId ? (
            <Link
              to="/runs/$runId"
              params={{ runId: answer.runId }}
              className="text-caption text-muted-foreground hover:text-foreground hover:underline"
            >
              {t('openRun')}
            </Link>
          ) : null}
        </header>
        {answer.text ? (
          <Foldable fold={answer.status === 'running' ? undefined : fold}>
            <div ref={body}>
              <SafeMarkdown text={answer.text} size="chat" />
            </div>
          </Foldable>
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
                {lines.length ? (
                  lines.map((line, index) => (
                    <dd
                      key={JSON.stringify(line)}
                      className={cn(
                        'min-w-0',
                        line.header && index > 0 ? 'mt-4' : 'mt-1',
                        line.issue && 'ps-3',
                      )}
                    >
                      <div
                        className="min-w-0 max-w-full wrap-anywhere"
                        style={
                          line.header ? { fontVariationSettings: fontWeights.semibold } : undefined
                        }
                      >
                        {line.literal ? line.text : <SafeMarkdown text={line.text} proseOnly />}
                      </div>
                      {line.sources?.length && sourceLink ? (
                        <div className="mt-1 flex min-w-0 flex-wrap gap-1">
                          {line.sources.map((source) => {
                            const link = sourceLink(source);
                            return (
                              <Tooltip
                                key={JSON.stringify(source)}
                                content={quotePreview(source.quote)}
                              >
                                <Button
                                  variant="tertiary"
                                  className="max-w-full text-caption"
                                  aria-label={tb('sourceLabel', {
                                    name: link.name,
                                    stage: link.stage,
                                  })}
                                  onClick={link.open}
                                >
                                  <span className="truncate">
                                    {link.name} · {link.stage}
                                  </span>
                                </Button>
                              </Tooltip>
                            );
                          })}
                        </div>
                      ) : null}
                    </dd>
                  ))
                ) : (
                  <dd>{empty}</dd>
                )}
              </div>
            ))}
          </dl>
        ) : null}
        {report?.incomplete ? (
          <p className="text-caption text-warning">{tb('unmatchedSources')}</p>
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
        {answer.text ? (
          <TurnActions>
            <CopyTextButton
              text={[
                answer.text,
                ...sections.map(
                  ({ label, lines, empty }) =>
                    `${label}\n${lines.length ? lines.map(copySection).join('\n') : empty}`,
                ),
                ...(report?.incomplete ? [tb('unmatchedSources')] : []),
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
            {onWiden ? (
              <Tooltip content={tb('widenMeeting')}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tb('widenMeeting')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setNote(onWiden(selected()) ? '' : tb('widenTooLarge'))}
                >
                  <UserPlus />
                </Button>
              </Tooltip>
            ) : null}
          </TurnActions>
        ) : null}
        {note ? (
          <p role="status" className="text-caption text-muted-foreground">
            {note}
          </p>
        ) : null}
      </div>
    </article>
  );
}

const FOLDED = 176;
const WORTH_FOLDING = FOLDED + 72;

function Foldable({
  fold,
  children,
}: {
  fold: { open: boolean; onOpen(open: boolean): void } | undefined;
  children: ReactNode;
}) {
  const talk = useTranslations('MeetingBoard.talk');
  const [tall, setTall] = useState(false);
  const measured = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const read = () => setTall(node.offsetHeight > WORTH_FOLDING);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const folded = tall && fold !== undefined && !fold.open;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a control reached by the keyboard under the fold opens it. */}
      <div
        data-folded={folded || undefined}
        className="w-full min-w-0"
        style={
          folded
            ? {
                maxHeight: FOLDED,
                overflow: 'clip',
                maskImage: 'linear-gradient(#000 calc(100% - 44px), transparent)',
              }
            : undefined
        }
        onFocus={(event) => {
          if (folded && event.target.matches(':focus-visible')) fold.onOpen(true);
        }}
      >
        <div ref={measured}>{children}</div>
      </div>
      {tall && fold ? (
        <button
          type="button"
          data-fold-answer
          aria-expanded={fold.open}
          className={cn(
            'cursor-pointer rounded-sm text-caption text-muted-foreground hover:text-foreground',
            focusRing,
          )}
          onClick={() => fold.onOpen(!fold.open)}
        >
          {talk(fold.open ? 'less' : 'more')}
        </button>
      ) : null}
    </div>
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
