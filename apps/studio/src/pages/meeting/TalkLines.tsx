import type { MeetingBotFace, MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import { AgentAvatar, AgentStatusIcon, cn, focusRing } from '@corral/react/components';
import { Check, ChevronRight, CornerDownRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import {
  AskAgainButton,
  type HandoffAction,
  HandoffMoves,
  handoffMoves,
  OutcomeWords,
  resultSpeakers,
  useHandoffOutcome,
} from '../../workbench/handoffOutcome.tsx';
import {
  type BoardEntry,
  cardName,
  filingsOf,
  NOTE_KINDS,
  type RoundNote,
} from './board/boardModel.ts';
import { FilingIcon, semibold, useRulingWord } from './board/DecisionCards.tsx';

export function SecretaryLine({
  name,
  face,
  side,
  busy,
  children,
  onOpen,
}: {
  name: string;
  face: MeetingBotFace | undefined;
  side?: string | undefined;
  busy?: string | undefined;
  children: ReactNode;
  onOpen?: (() => void) | undefined;
}) {
  const body = (
    <>
      <AgentAvatar name={name} face={face} size={22} round />
      <span
        data-presence-label={busy}
        role={busy ? 'status' : undefined}
        className={cn('min-w-0 flex-1', busy && 'shimmer-text')}
      >
        {children}
      </span>
      {side ? (
        <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{side}</span>
      ) : null}
    </>
  );
  const box =
    'mb-8 flex w-full min-w-0 items-center gap-2 rounded-xl bg-hover py-1.5 ps-1.5 pe-2.5 text-start text-body wrap-anywhere';
  return onOpen ? (
    <button
      type="button"
      data-secretary-line
      className={cn(box, focusRing, 'cursor-pointer transition-colors hover:bg-active')}
      onClick={onOpen}
    >
      {body}
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </button>
  ) : (
    <div data-secretary-line className={box}>
      {body}
    </div>
  );
}

export function NoteLine({
  note,
  name,
  face,
  onOpen,
}: {
  note: RoundNote;
  name: string;
  face: MeetingBotFace | undefined;
  onOpen(): void;
}) {
  const talk = useTranslations('MeetingBoard.talk');
  const list = NOTE_KINDS.flatMap((kind) =>
    note.counts[kind] ? [talk(`noted.${kind}`, { count: note.counts[kind] })] : [],
  ).join(', ');
  const choices = note.counts.point + note.counts.dissent;
  return (
    <SecretaryLine
      name={name}
      face={face}
      side={
        choices ? (note.open ? talk('left', { count: note.open }) : talk('allDecided')) : undefined
      }
      onOpen={onOpen}
    >
      {talk('note', { list })}
    </SecretaryLine>
  );
}

const line = 'flex min-w-0 items-start gap-2 text-caption text-muted-foreground wrap-anywhere';

export function DecidedLines({
  entries,
  board,
}: {
  entries: readonly BoardEntry[];
  board: MeetingView['board'];
}) {
  const fields = useTranslations('MeetingsDecisions');
  const t = useTranslations('MeetingBoard');
  const word = useRulingWord();
  return (
    <ul className="m-0 mb-8 flex list-none flex-col gap-2 p-0 ps-[calc(var(--answer-face)+12px)]">
      {entries.map((entry) => {
        const filings = filingsOf(entry, board);
        const result =
          entry.kind === 'point'
            ? filings
                .map(({ card, field }) =>
                  field === 'risks' ? `${fields(field)}: ${cardName(card)}` : cardName(card),
                )
                .join(' · ') || t('none')
            : word(entry);
        return (
          <li
            key={entry.id}
            data-chat-part={entry.id}
            data-decided-line={entry.id}
            tabIndex={-1}
            className={cn(line, 'outline-none')}
          >
            <FilingIcon filings={filings} className="mt-px size-3.5" />
            <span className="min-w-0">
              {entry.kind === 'point' ? entry.topic : (entry.card.title ?? entry.card.text)}{' '}
              <span className="text-foreground" style={semibold}>
                {result}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const HANDED_WORD: Partial<Record<MeetingHandoffReceipt['state'], 'draftSaved' | 'notStarted'>> = {
  drafted: 'draftSaved',
  refused: 'notStarted',
};

interface HandedResult {
  receipt: MeetingHandoffReceipt;
  view: MeetingView;
  busy: boolean;
  onAct: (action: HandoffAction, askedId?: string) => void;
}

function HandedOutcome({ receipt, view, busy, onAct }: HandedResult) {
  const { ended, words, why, icon } = useHandoffOutcome(receipt, true);
  const [first] = ended ? resultSpeakers(receipt, view) : [];
  const live = HANDED_WORD[receipt.state] ? [] : words;
  if (!live.length && !why) return null;
  return (
    <div
      data-handed-outcome={receipt.commandId}
      className="flex min-w-0 items-start gap-2 text-caption text-muted-foreground"
    >
      <span className="flex h-7 w-3.5 shrink-0 items-center justify-center">
        <AgentStatusIcon status={icon} />
      </span>
      <div className="flex min-w-0 flex-wrap items-start gap-x-3">
        <p role="status" className="m-0 flex min-w-0 flex-wrap gap-x-1.5 py-1.5">
          <OutcomeWords words={live} />
          {why ? <span className="min-w-0 wrap-anywhere">{why}</span> : null}
        </p>
        {receipt.result ? null : (
          <HandoffMoves moves={handoffMoves(receipt, ended, view)} busy={busy} onAct={onAct} />
        )}
        {ended && !receipt.targetDeleted ? (
          <AskAgainButton
            speaker={first}
            meeting={view}
            busy={busy}
            onAsk={(participantId) => onAct('rediscuss', participantId)}
          />
        ) : null}
      </div>
    </div>
  );
}

export function HandedLine({
  receipt,
  result,
}: {
  receipt: MeetingHandoffReceipt;
  result: Omit<HandedResult, 'receipt'> | null;
}) {
  const talk = useTranslations('MeetingBoard.talk');
  const title = receipt.targetTitle ?? receipt.brief.trimStart().split('\n', 1)[0];
  return (
    <div
      data-handed-line={receipt.commandId}
      className="mb-4 min-w-0 ps-[calc(var(--answer-face)+12px)]"
    >
      <p className={cn(line, 'm-0')}>
        <CornerDownRight aria-hidden="true" className="mt-px size-3.5 shrink-0" />
        <span className="min-w-0">
          {talk(HANDED_WORD[receipt.state] ?? 'handed')}{' '}
          {receipt.targetDeleted ? (
            <span style={semibold}>{title}</span>
          ) : (
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: receipt.targetSessionId }}
              className="text-foreground hover:underline"
              style={semibold}
            >
              {title}
            </Link>
          )}
        </span>
      </p>
      {result ? <HandedOutcome receipt={receipt} {...result} /> : null}
    </div>
  );
}
