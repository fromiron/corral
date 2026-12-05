import type { MeetingAnswerReference, MeetingView } from '@corral/contracts';
import {
  AgentAvatar,
  AgentIdentity,
  Badge,
  Button,
  Card,
  CardGroup,
  CheckboxGroup,
  CheckboxItem,
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  cn,
  focusRing,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  Popover,
  PopoverPopup,
  PopoverTitle,
  SectionLabel,
} from '@corral/react/components';
import { Ellipsis, Pin } from '@corral/react/icons';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { applyBoardDisposition, openCandidateDraft } from '../../../workbench/MeetingDecisions.tsx';
import { reveal } from '../../../workbench/reviewNavigation.ts';
import { RecipientChips } from '../../../workbench/session/composer/RecipientChips.tsx';
import {
  ADOPT_FIELDS,
  type BoardCard,
  boardLayout,
  candidateOf,
  cardForLink,
  type DecisionField,
  decisionNumber,
  letter,
} from './boardModel.ts';
import { useBoardCommand } from './useBoardCommand.ts';

type Challenge = { cardId: string; anchor: HTMLElement };

const answerText = (view: MeetingView, ref: MeetingAnswerReference) =>
  view.rounds
    .find((round) => round.roundId === ref.roundId)
    ?.answers.find(
      (answer) => answer.participantId === ref.participantId && answer.status === 'answered',
    )?.text ?? null;

const pinSource = (view: MeetingView, card: BoardCard) =>
  card.sourceRefs.find((ref) => answerText(view, ref)?.includes(card.text)) ?? null;

export function MeetingBoard({
  view,
  mode,
  focus,
  onChanged,
  onShowAnswer,
}: {
  view: MeetingView;
  mode: 'mock' | 'live';
  focus: string | null;
  onChanged: () => Promise<void>;
  onShowAnswer: (ref: MeetingAnswerReference) => void;
}) {
  const t = useTranslations('MeetingBoard');
  const fieldName = useTranslations('MeetingsDecisions');
  const command = useBoardCommand(view.sessionId, view.revision, onChanged);
  const [checked, setChecked] = useState<readonly string[]>([]);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [challengers, setChallengers] = useState<readonly string[]>([]);
  const [contextCard, setContextCard] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const focused = useRef<string | null>(null);
  const headingId = useId();
  const board = view.board;
  if (!board?.cards.length) return null;
  const layout = boardLayout(board);
  const linked = cardForLink(view, focus);
  const cardOf = (id: string) => board.cards.find((card) => card.cardId === id);
  const selection = checked.filter((id) => cardOf(id));
  const nameOf = (id: string) =>
    view.config.participants.find((p) => p.participantId === id)?.name ?? id;
  const roundNumber = (roundId: string) =>
    view.rounds.findIndex((round) => round.roundId === roundId) + 1;
  const roundActive = view.rounds.some((round) => round.active);
  const targetsOf = (cardId: string) => (selection.includes(cardId) ? selection : [cardId]);
  const cardsOf = (ids: readonly string[]) => ids.flatMap((id) => cardOf(id) ?? []);
  const toggle = (cardId: string) =>
    setChecked((current) =>
      current.includes(cardId) ? current.filter((id) => id !== cardId) : [...current, cardId],
    );

  const pin = async (ids: readonly string[]) => {
    setNotice('');
    for (const card of cardsOf(ids)) {
      const source = pinSource(view, card);
      const first = card.sourceRefs[0];
      if (source) {
        if (!(await command.send({ kind: 'pin_passage', source, text: card.text }))) return;
      } else if (first) {
        onShowAnswer(first);
        setNotice(t('pinFromAnswer'));
        return;
      }
    }
    setChecked([]);
  };
  const group = async (ids: readonly string[]) => {
    const label = t('alternatives', { letters: ids.map((_, i) => letter(i)).join('·') });
    if (await command.send({ kind: 'group_alternatives', cardIds: [...ids], label }))
      setChecked([]);
  };
  const decide = async (ids: readonly string[], field: DecisionField | null) => {
    const cards = cardsOf(ids);
    const done = await command.run(
      cards.map((card) =>
        field
          ? { kind: 'set_card_disposition', cardId: card.cardId, disposition: 'adopted', field }
          : { kind: 'set_card_disposition', cardId: card.cardId, disposition: 'rejected' },
      ),
    );
    if (!done) return;
    for (const card of cards)
      applyBoardDisposition(view.sessionId, card, field ?? 'rejectedAlternatives');
  };
  const askChallenge = (ids: readonly string[], anchor: HTMLElement) => {
    const [cardId] = ids;
    if (!cardId) return;
    setChallengers([]);
    setChallenge({ cardId, anchor });
  };
  const sendChallenge = async () => {
    if (!challenge || !challengers.length) return;
    const sent = await command.send({
      kind: 'challenge_card',
      cardId: challenge.cardId,
      participantIds: [...challengers],
      mode,
    });
    if (sent) {
      setChallenge(null);
      setChecked([]);
    }
  };

  const allowed = (ids: readonly string[]) => {
    const cards = cardsOf(ids);
    const idle = !command.busy && command.available;
    return {
      pin: idle && cards.every((card) => card.kind !== 'pin' && card.sourceRefs.length > 0),
      group: idle && cards.length >= 2,
      challenge: idle && cards.length === 1 && !roundActive && view.config.participants.length > 0,
      decide: idle && cards.length > 0,
    };
  };

  const menuItems = (ids: readonly string[], anchor: () => HTMLElement | null) => {
    const can = allowed(ids);
    return (
      <>
        <MenuItem disabled={!can.pin} onClick={() => void pin(ids)}>
          {t('pin')}
        </MenuItem>
        <MenuItem disabled={!can.group} onClick={() => void group(ids)}>
          {t('group')}
        </MenuItem>
        <MenuItem
          disabled={!can.challenge}
          onClick={() => {
            const element = anchor();
            if (element) askChallenge(ids, element);
          }}
        >
          {t('challenge')}
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger disabled={!can.decide}>{t('adoptAs')}</MenuSubTrigger>
          <MenuSubPopup>
            {ADOPT_FIELDS.map((field) => (
              <MenuItem key={field} onClick={() => void decide(ids, field)}>
                {fieldName(field)}
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
        <MenuItem disabled={!can.decide} onClick={() => void decide(ids, null)}>
          {t('reject')}
        </MenuItem>
      </>
    );
  };

  const cardElement = (cardId: string) =>
    document.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(cardId)}"]`);

  const sourceLink = (ref: MeetingAnswerReference, label: string) => (
    <Button
      key={`${ref.roundId}:${ref.participantId}`}
      variant="ghost"
      data-board-source
      className="h-auto min-w-0 justify-start px-1.5 py-0.5 text-caption text-muted-foreground"
      onClick={() => onShowAnswer(ref)}
    >
      <span className="truncate">{label}</span>
    </Button>
  );

  const header = (card: BoardCard): ReactNode => {
    const [first] = card.sourceRefs;
    switch (card.kind) {
      case 'claim':
      case 'pin':
        return first ? (
          <AgentIdentity
            name={nameOf(first.participantId)}
            avatarSize={20}
            trailing={
              card.kind === 'pin' ? (
                <Badge color="blue">
                  <Pin aria-hidden="true" className="size-3" />
                  {t('pinned')}
                </Badge>
              ) : null
            }
            model={sourceLink(first, t('source', { round: roundNumber(first.roundId) }))}
          />
        ) : null;
      case 'agreement':
        return card.sourceRefs.length ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex shrink-0 -space-x-1">
              {card.sourceRefs.map((ref) => (
                <AgentAvatar
                  key={ref.participantId}
                  name={nameOf(ref.participantId)}
                  size={20}
                  className="ring-2 ring-background"
                />
              ))}
            </span>
            <span className="min-w-0 truncate text-caption text-muted-foreground">
              {card.sourceRefs.map((ref) => nameOf(ref.participantId)).join(', ')}
            </span>
          </div>
        ) : null;
      case 'dissent':
        return first ? (
          <Badge variant="dot" color="amber">
            {nameOf(first.participantId)}
          </Badge>
        ) : null;
      default:
        return null;
    }
  };

  const candidateFooter = (card: BoardCard) => {
    const found = candidateOf(view, card);
    if (!found) return null;
    const number = decisionNumber(view, found.minutesId, found.candidate.candidateId);
    return (
      <div className="flex flex-wrap items-center gap-2 px-3">
        <span className="text-caption text-muted-foreground">
          {t('criteria', { count: found.candidate.content.acceptanceCriteria.length })}
        </span>
        <Badge color={number ? 'green' : 'gray'}>
          {number ? t('adoptedAs', { number }) : t('proposed')}
        </Badge>
        <Button
          variant="secondary"
          className="ms-auto"
          onClick={(event) =>
            openCandidateDraft(view, found.minutesId, found.candidate, event.currentTarget)
          }
        >
          {fieldName('editCandidate')}
        </Button>
      </div>
    );
  };

  const renderCard = (card: BoardCard, mark?: string) => {
    const disposition = board.cardDispositions.find((d) => d.cardId === card.cardId);
    const challenges = board.challenges.filter((c) => c.cardId === card.cardId);
    const selected = selection.includes(card.cardId);
    const isLinked = card.cardId === linked;
    const target = targetsOf(card.cardId);
    return (
      <Card
        key={card.cardId}
        ref={(node) => {
          if (!node || !isLinked || focused.current === focus) return;
          focused.current = focus;
          reveal(node);
          node.focus({ preventScroll: true });
        }}
        tabIndex={-1}
        data-board-card={card.cardId}
        data-board-linked={isLinked || undefined}
        selected={selected}
        className={cn('gap-1', isLinked && 'border-emphasis', focusRing)}
      >
        <div className="flex min-h-9 min-w-0 items-center gap-2 ps-3 pe-1 pt-1">
          {mark ? (
            <span className="text-caption text-muted-foreground tabular-nums">{mark}</span>
          ) : null}
          <div className="min-w-0 flex-1">{header(card)}</div>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  data-board-card-menu
                  aria-label={t('cardActions', { text: card.text })}
                />
              }
            >
              <Ellipsis />
            </MenuTrigger>
            <MenuPopup align="end">{menuItems(target, () => cardElement(card.cardId))}</MenuPopup>
          </Menu>
        </div>
        <CheckboxGroup checkedIndices={new Set(selected ? [0] : [])} className="px-1">
          <CheckboxItem
            index={0}
            label={card.text}
            checked={selected}
            onToggle={() => toggle(card.cardId)}
            className="h-auto items-start py-2 wrap-anywhere"
          />
        </CheckboxGroup>
        {disposition || challenges.length ? (
          <div className="flex min-w-0 flex-col gap-1 px-3">
            {disposition ? (
              <Badge
                className="self-start"
                color={disposition.disposition === 'adopted' ? 'green' : 'gray'}
              >
                {disposition.disposition === 'adopted'
                  ? t('adopted', { field: fieldName(disposition.field) })
                  : t('rejected')}
              </Badge>
            ) : null}
            {challenges.map((asked) => (
              <div
                key={asked.roundId}
                data-board-challenge
                className="flex min-w-0 flex-wrap items-center gap-1"
              >
                <span className="text-caption text-muted-foreground">
                  {t('challengeAsked', {
                    names: asked.participantIds.map(nameOf).join(', '),
                  })}
                </span>
                {view.rounds
                  .find((round) => round.roundId === asked.roundId)
                  ?.answers.filter((answer) => answer.status === 'answered')
                  .map((answer) =>
                    sourceLink(
                      { roundId: asked.roundId, participantId: answer.participantId },
                      nameOf(answer.participantId),
                    ),
                  )}
              </div>
            ))}
          </div>
        ) : null}
        {card.kind === 'candidate' ? candidateFooter(card) : null}
      </Card>
    );
  };

  const can = allowed(selection);
  return (
    <section
      aria-labelledby={headingId}
      data-meeting-board
      className="@container flex min-w-0 flex-col gap-4"
    >
      <h3 id={headingId} className="sr-only">
        {t('title')}
      </h3>
      {selection.length ? (
        <div
          data-board-toolbar
          role="toolbar"
          aria-label={t('selectionActions')}
          className="sticky top-0 z-30 flex flex-wrap items-center gap-1 fill-group p-1.5"
        >
          <span role="status" className="px-2 text-caption text-muted-foreground tabular-nums">
            {t('selected', { count: selection.length })}
          </span>
          <Button variant="ghost" disabled={!can.pin} onClick={() => void pin(selection)}>
            {t('pin')}
          </Button>
          <Button variant="ghost" disabled={!can.group} onClick={() => void group(selection)}>
            {t('group')}
          </Button>
          <Button
            variant="ghost"
            disabled={!can.challenge}
            onClick={() => {
              const [only] = selection;
              const element = only ? cardElement(only) : null;
              if (element) askChallenge(selection, element);
            }}
          >
            {t('challenge')}
          </Button>
          <Menu>
            <MenuTrigger render={<Button variant="ghost" disabled={!can.decide} />}>
              {t('adoptAs')}
            </MenuTrigger>
            <MenuPopup>
              {ADOPT_FIELDS.map((field) => (
                <MenuItem key={field} onClick={() => void decide(selection, field)}>
                  {fieldName(field)}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <Button
            variant="ghost"
            disabled={!can.decide}
            onClick={() => void decide(selection, null)}
          >
            {t('reject')}
          </Button>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {command.error ? (
        <p role="alert" className="text-danger wrap-anywhere">
          {command.error}
        </p>
      ) : null}
      <ContextMenu>
        <ContextMenuTrigger
          className="grid min-w-0 grid-cols-1 gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3"
          onContextMenu={(event) => {
            const id = (event.target as Element)
              .closest('[data-board-card]')
              ?.getAttribute('data-board-card');
            if (id) setContextCard(id);
            else event.preventBaseUIHandler();
          }}
        >
          {layout.alternatives.map((alternative) => (
            <div
              key={alternative.groupId}
              data-board-alternatives={alternative.groupId}
              className="flex min-w-0 flex-col gap-2 fill-group p-2"
            >
              <SectionLabel count={alternative.cards.length}>
                {t('alternatives', {
                  letters: alternative.cards.map((_, i) => letter(i)).join('·'),
                })}
              </SectionLabel>
              <CardGroup separated border="outlined" fluidHover={false}>
                {alternative.cards.map((card, i) => renderCard(card, letter(i)))}
              </CardGroup>
            </div>
          ))}
          {layout.columns.map((column) => (
            <div
              key={column.group}
              data-board-group={column.group}
              className="flex min-w-0 flex-col gap-2"
            >
              <SectionLabel count={column.cards.length}>{t(`groups.${column.group}`)}</SectionLabel>
              <CardGroup separated border="outlined" fluidHover={false}>
                {column.cards.map((card) => renderCard(card))}
              </CardGroup>
            </div>
          ))}
        </ContextMenuTrigger>
        <ContextMenuPopup>
          {contextCard && cardOf(contextCard)
            ? menuItems(targetsOf(contextCard), () => cardElement(contextCard))
            : null}
        </ContextMenuPopup>
      </ContextMenu>
      <Popover
        open={challenge !== null}
        onOpenChange={(open) => {
          if (!open) setChallenge(null);
        }}
      >
        <PopoverPopup anchor={challenge?.anchor} width="md">
          <div data-board-challenge-form className="flex flex-col gap-3">
            <PopoverTitle className="text-body">
              {t('challengeTitle', { text: (challenge && cardOf(challenge.cardId)?.text) ?? '' })}
            </PopoverTitle>
            <RecipientChips
              auto={false}
              value={challengers}
              people={view.config.participants.map((p) => ({ id: p.participantId, name: p.name }))}
              disabled={command.busy}
              onChange={(next) => setChallengers(next === 'auto' ? [] : next)}
            />
            <div className="flex justify-end gap-2">
              <Button variant="tertiary" onClick={() => setChallenge(null)}>
                {t('cancel')}
              </Button>
              <Button
                disabled={!challengers.length || command.busy}
                onClick={() => void sendChallenge()}
              >
                {t('send')}
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </section>
  );
}
