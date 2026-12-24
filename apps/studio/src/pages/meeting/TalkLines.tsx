import type { MeetingBotFace, MeetingHandoffReceipt } from '@corral/contracts';
import { AgentAvatar, cn, focusRing } from '@corral/react/components';
import { Check, ChevronRight, CornerDownRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { type BoardEntry, conclusionOf, NOTE_KINDS, type RoundNote } from './board/boardModel.ts';
import { semibold, useRulingWord } from './board/DecisionCards.tsx';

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
      <AgentAvatar name={name} face={face} size={22} pose={busy ? 'running' : undefined} round />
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

export function DecidedLines({ entries }: { entries: readonly BoardEntry[] }) {
  const t = useTranslations('MeetingBoard');
  const word = useRulingWord();
  return (
    <ul className="m-0 mb-8 flex list-none flex-col gap-2 p-0 ps-[calc(var(--answer-face)+12px)]">
      {entries.map((entry) => (
        <li
          key={entry.id}
          data-chat-part={entry.id}
          data-decided-line={entry.id}
          tabIndex={-1}
          className={cn(line, 'outline-none')}
        >
          <Check aria-hidden="true" className="mt-px size-3.5 shrink-0 text-success" />
          <span className="min-w-0">
            {entry.kind === 'point' ? entry.topic : (entry.card.title ?? entry.card.text)}{' '}
            <span className="text-foreground" style={semibold}>
              {entry.kind === 'point' ? (conclusionOf(entry) ?? t('none')) : word(entry)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const handedWord = ({ action, state }: MeetingHandoffReceipt) =>
  state === 'refused'
    ? 'notStarted'
    : action === 'draft' && state === 'drafted'
      ? 'draftSaved'
      : 'handed';

export function HandedLine({ receipt }: { receipt: MeetingHandoffReceipt }) {
  const talk = useTranslations('MeetingBoard.talk');
  const title = receipt.targetTitle ?? receipt.brief.trimStart().split('\n', 1)[0];
  return (
    <p
      data-handed-line={receipt.commandId}
      className={cn(line, 'mb-4 ps-[calc(var(--answer-face)+12px)]')}
    >
      <CornerDownRight aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">
        {talk(handedWord(receipt))}{' '}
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
  );
}
