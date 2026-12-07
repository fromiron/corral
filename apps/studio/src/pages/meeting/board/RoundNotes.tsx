import type { MeetingView } from '@corral/contracts';
import { meetingAnchored } from '@corral/core';
import {
  AgentAvatar,
  Button,
  Card,
  CardAction,
  CardDescription,
  CardGroup,
  CardHeader,
  CardTitle,
  cn,
  focusRing,
  fontWeights,
  Tooltip,
} from '@corral/react/components';
import {
  ArrowUpRight,
  Check,
  CircleDashed,
  CircleHelp,
  ClipboardList,
  Pin,
} from '@corral/react/icons';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { carryAnswerToDraft } from '../../../workbench/sessionDraft.ts';
import { type BoardCommand, chooseAlternative, reopenCards } from './boardActions.ts';
import {
  type BoardCard,
  conclusionOf,
  contestedName,
  type DecisionPoint,
  type NoteKind,
  type RoundNotes as Notes,
} from './boardModel.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };
const NOTE_KINDS: readonly NoteKind[] = ['agreement', 'dissent', 'unverified'];

export function RoundNotes({
  view,
  notes,
  command,
  deferred,
  onDefer,
  onOpenBoard,
}: {
  view: MeetingView;
  notes: Notes;
  command: BoardCommand;
  deferred: readonly string[];
  onDefer(pointId: string, later: boolean): void;
  onOpenBoard(cardId: string | null): void;
}) {
  const t = useTranslations('MeetingBoard');
  const counted = NOTE_KINDS.filter((kind) => notes.counts[kind] > 0);
  return (
    <div data-round-notes className="chat-turn flex min-w-0 flex-col gap-3 text-body">
      {notes.points.map((point) => (
        <DecisionCard
          key={point.id}
          view={view}
          point={point}
          command={command}
          later={deferred.includes(point.id)}
          onDefer={(later) => onDefer(point.id, later)}
          onOpenBoard={onOpenBoard}
        />
      ))}
      {notes.raised.map((card) => (
        <RaisedLine
          key={card.cardId}
          view={view}
          card={card}
          command={command}
          onOpenBoard={onOpenBoard}
        />
      ))}
      {counted.length ? (
        <div className="-ms-2.5 flex min-w-0">
          <Button
            variant="ghost"
            data-round-notes-open
            className="h-auto min-h-7 max-w-full min-w-0 justify-start gap-1.5 px-2.5 text-caption text-muted-foreground"
            onClick={() => onOpenBoard(notes.first)}
          >
            <ClipboardList aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">
              {counted.map((kind) => `${t(`kinds.${kind}`)} ${notes.counts[kind]}`).join(' · ')}
            </span>
            <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function QuietActions({
  targetId,
  anchored,
  command,
  onOpen,
}: {
  targetId: string;
  anchored: boolean;
  command: BoardCommand;
  onOpen(): void;
}) {
  const t = useTranslations('MeetingBoard');
  const pinLabel = t(anchored ? 'decide.unpin' : 'decide.pin');
  return (
    <span className="flex shrink-0 items-center">
      <Tooltip content={pinLabel}>
        <Button
          variant="ghost"
          size="icon"
          data-decision-pin
          aria-label={pinLabel}
          aria-pressed={anchored}
          disabled={command.busy || !command.available}
          onClick={() => void command.send({ kind: 'set_anchor', targetId, anchored: !anchored })}
        >
          <Pin className={anchored ? 'fill-current text-foreground' : undefined} />
        </Button>
      </Tooltip>
      <Tooltip content={t('decide.open')}>
        <Button variant="ghost" size="icon" aria-label={t('decide.open')} onClick={onOpen}>
          <ArrowUpRight />
        </Button>
      </Tooltip>
    </span>
  );
}

function DecisionCard({
  view,
  point,
  command,
  later,
  onDefer,
  onOpenBoard,
}: {
  view: MeetingView;
  point: DecisionPoint;
  command: BoardCommand;
  later: boolean;
  onDefer(later: boolean): void;
  onOpenBoard(cardId: string | null): void;
}) {
  const t = useTranslations('MeetingBoard');
  const [picking, setPicking] = useState<string | null>(null);
  const idle = !command.busy && command.available;
  const nameOf = (id: string) =>
    view.config.participants.find((p) => p.participantId === id)?.name ?? id;
  const quiet = (
    <QuietActions
      targetId={point.id}
      anchored={point.anchored}
      command={command}
      onOpen={() => onOpenBoard(point.cards[0]?.cardId ?? null)}
    />
  );
  const choose = async (card: BoardCard) => {
    setPicking(card.cardId);
    await chooseAlternative(command, view.sessionId, point.id, point.cards, card);
    setPicking(null);
  };
  const frame = (state: 'decided' | 'later' | 'open', body: ReactNode) => (
    <section
      data-decision-point={point.id}
      data-decision-state={state}
      aria-label={point.question}
      tabIndex={-1}
      className={cn('flex min-w-0 flex-col gap-2 rounded-lg', focusRing)}
    >
      {body}
    </section>
  );
  if (point.settled)
    return frame(
      'decided',
      <div className="flex min-w-0 items-center gap-2">
        <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
        <p className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="sr-only">{t('decide.decided')}</span>
          <span className="max-w-[45%] shrink-0 truncate text-muted-foreground">{point.topic}</span>
          <span aria-hidden="true" className="shrink-0 text-muted-foreground">
            →
          </span>
          <span className="min-w-0 truncate" style={semibold}>
            {conclusionOf(point) ?? t('decide.none')}
          </span>
        </p>
        <Button
          variant="ghost"
          data-decision-change
          className="shrink-0 text-muted-foreground"
          disabled={!idle}
          onClick={() =>
            void reopenCards(
              command,
              view.sessionId,
              point.cards.map((card) => card.cardId),
            )
          }
        >
          {t('decide.change')}
        </Button>
        {quiet}
      </div>,
    );
  if (later)
    return frame(
      'later',
      <div className="flex min-w-0 items-center gap-2">
        <CircleDashed aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-muted-foreground">{point.topic}</p>
        <Button variant="ghost" className="shrink-0" onClick={() => onDefer(false)}>
          {t('decide.resume')}
        </Button>
        {quiet}
      </div>,
    );
  return frame(
    'open',
    <>
      <div className="flex min-w-0 items-start gap-2">
        <CircleHelp aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emphasis" />
        <h4 className="min-w-0 flex-1 wrap-anywhere" style={semibold}>
          {point.question}
        </h4>
        <span className="-my-1.5">{quiet}</span>
      </div>
      <CardGroup border="outlined">
        {point.cards.map((card) => {
          const names = [...new Set(card.sourceRefs.map((ref) => nameOf(ref.participantId)))];
          return (
            <Card
              key={card.cardId}
              data-decision-option={card.cardId}
              label={card.title ?? card.text}
              selected={picking === card.cardId}
              disabled={!idle && picking !== card.cardId}
              onClick={point.passed.has(card.cardId) ? undefined : () => void choose(card)}
            >
              <CardHeader>
                <CardTitle className={point.passed.has(card.cardId) ? 'line-through' : undefined}>
                  {card.title ?? card.text}
                  {point.passed.has(card.cardId) ? (
                    <span className="sr-only"> · {t('decide.passed')}</span>
                  ) : null}
                </CardTitle>
                {card.title ? (
                  <CardDescription className="line-clamp-2 wrap-anywhere">
                    {card.text}
                  </CardDescription>
                ) : null}
                {names.length ? (
                  <CardAction className="pointer-events-none">
                    <span
                      role="img"
                      aria-label={t('decide.by', { names: names.join(', ') })}
                      className="flex -space-x-1"
                    >
                      {names.map((name) => (
                        <AgentAvatar
                          key={name}
                          name={name}
                          size={16}
                          className="ring-2 ring-background"
                        />
                      ))}
                    </span>
                  </CardAction>
                ) : null}
              </CardHeader>
            </Card>
          );
        })}
      </CardGroup>
      <div className="-ms-2.5 flex min-w-0 flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          data-decision-later
          className="text-muted-foreground"
          onClick={() => onDefer(true)}
        >
          {t('decide.later')}
        </Button>
        <Button
          variant="ghost"
          data-decision-answer
          className="text-muted-foreground"
          onClick={() =>
            carryAnswerToDraft(
              view.sessionId,
              t('decide.answerDraft', { question: point.question }),
            )
          }
        >
          {t('decide.answer')}
        </Button>
      </div>
    </>,
  );
}

function RaisedLine({
  view,
  card,
  command,
  onOpenBoard,
}: {
  view: MeetingView;
  card: BoardCard;
  command: BoardCommand;
  onOpenBoard(cardId: string | null): void;
}) {
  const t = useTranslations('MeetingBoard');
  const contested = contestedName(view, card);
  const kind = NOTE_KINDS.find((k) => k === card.kind) ?? 'unverified';
  return (
    <div
      data-raised-note={card.cardId}
      tabIndex={-1}
      className={cn('flex min-w-0 items-center gap-2 rounded-lg', focusRing)}
    >
      {kind === 'agreement' ? (
        <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
      ) : (
        <CircleHelp aria-hidden="true" className="size-4 shrink-0 text-warning" />
      )}
      <p className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="shrink-0 text-muted-foreground">
          {contested ? t('contests', { topic: contested }) : t(`kinds.${kind}`)}
        </span>
        <span className="min-w-0 truncate" style={card.title ? semibold : undefined}>
          {card.title ?? card.text}
        </span>
      </p>
      <QuietActions
        targetId={card.cardId}
        anchored={Boolean(view.board && meetingAnchored(view.board, card.cardId))}
        command={command}
        onOpen={() => onOpenBoard(card.cardId)}
      />
    </div>
  );
}
