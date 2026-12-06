import type { MeetingAnswerReference, MeetingView } from '@corral/contracts';
import {
  AgentAvatar,
  AgentIdentity,
  Badge,
  Button,
  Card,
  CardGroup,
  Checkbox,
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  cn,
  focusRing,
  fontWeights,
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
  SizeScope,
  Switch,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  Tooltip,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { Check, ChevronDown, Ellipsis, Pin, Undo2 } from '@corral/react/icons';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { MeetingDiagnostics } from '../../../workbench/MeetingDiagnostics.tsx';
import { reveal } from '../../../workbench/reviewNavigation.ts';
import { RecipientChips } from '../../../workbench/session/composer/RecipientChips.tsx';
import {
  ADOPT_FIELDS,
  type AdoptField,
  type AlternativeEntry,
  type BoardCard,
  type BoardEntry,
  boardLanes,
  defaultField,
  firstLane,
  LANES,
  type Lane,
  type LaneId,
  laneOfCard,
  letter,
  pinSource,
} from './boardModel.ts';
import { applyBoardDisposition, clearBoardDisposition } from './decisionDraft.ts';
import { useBoardCommand } from './useBoardCommand.ts';

type Challenge = { cardId: string; anchor: HTMLElement };
type CardPlace = { lane?: LaneId; group?: AlternativeEntry; unnamed?: boolean };
export interface BoardFocus {
  key: string;
  card: string | null;
  lane: LaneId | null;
  emphasis?: boolean;
}

const semibold = { fontVariationSettings: fontWeights.semibold };
const NO_ANSWER = new Set(['not_started', 'refused', 'failed', 'stopped', 'interrupted']);

export function MeetingBoard({
  view,
  mode,
  arrangement,
  focus,
  seen,
  onChanged,
  onShowAnswer,
}: {
  view: MeetingView;
  mode: 'mock' | 'live';
  arrangement: 'tabs' | 'lanes';
  focus: BoardFocus | null;
  seen: number;
  onChanged: () => Promise<void>;
  onShowAnswer: (ref: MeetingAnswerReference) => void;
}) {
  const t = useTranslations('MeetingBoard');
  const fieldName = useTranslations('MeetingsDecisions');
  const format = useFormatter();
  const command = useBoardCommand(view.sessionId, view.revision, onChanged);
  const [checked, setChecked] = useState<readonly string[]>([]);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [challengers, setChallengers] = useState<readonly string[]>([]);
  const [contextCard, setContextCard] = useState<string | null>(null);
  const [tab, setTab] = useState<Lane | null>(null);
  const [recordOpen, setRecordOpen] = useState<boolean | null>(null);
  const [handled, setHandled] = useState<string | null>(null);
  const focused = useRef<string | null>(null);
  const headingId = useId();
  const textId = useId();
  const board = view.board;
  const layout = boardLanes(view);
  if (focus && focus.key !== handled) {
    setHandled(focus.key);
    const lane = (focus.card ? laneOfCard(layout, focus.card) : null) ?? focus.lane;
    if (lane === 'record') setRecordOpen(true);
    else if (lane) setTab(lane);
  }
  const notes = view.liveNotes;
  const nonresponses = view.rounds.flatMap((round) =>
    round.answers
      .filter((answer) => answer.participantId !== 'secretary' && NO_ANSWER.has(answer.status))
      .map((answer) => ({ roundId: round.roundId, ...answer })),
  );
  const lastMinutes = view.minutes?.at(-1);
  const unreadMinutes = lastMinutes?.error ?? null;
  const hasRecord =
    layout.record.count > 0 ||
    Boolean(unreadMinutes) ||
    (nonresponses.length > 0 && layout.total > 0);
  if (!board || (!layout.total && !hasRecord && !notes?.available)) return null;

  const cardOf = (id: string) => board.cards.find((card) => card.cardId === id);
  const selection = checked.filter((id) => cardOf(id));
  const grouped = new Set(board.alternativeGroups.flatMap((group) => group.cardIds));
  const fresh = new Set(seen > 0 ? board.cards.slice(seen).map((card) => card.cardId) : []);
  const nameOf = (id: string) =>
    view.config.participants.find((p) => p.participantId === id)?.name ?? id;
  const roundNumber = (roundId: string) =>
    view.rounds.findIndex((round) => round.roundId === roundId) + 1;
  const roundActive = view.rounds.some((round) => round.active);
  const idle = !command.busy && command.available;
  const targetsOf = (cardId: string) => (selection.includes(cardId) ? selection : [cardId]);
  const cardsOf = (ids: readonly string[]) => ids.flatMap((id) => cardOf(id) ?? []);
  const toggle = (cardId: string) =>
    setChecked((current) =>
      current.includes(cardId) ? current.filter((id) => id !== cardId) : [...current, cardId],
    );
  const cardElement = (cardId: string) =>
    document.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(cardId)}"]`);

  const pin = async (ids: readonly string[]) => {
    for (const card of cardsOf(ids)) {
      const source = pinSource(view, card);
      if (source && !(await command.send({ kind: 'pin_passage', source, text: card.text }))) return;
    }
    setChecked([]);
  };
  const group = async (ids: readonly string[]) => {
    const label = t('alternatives', { letters: ids.map((_, i) => letter(i)).join('·') });
    if (await command.send({ kind: 'group_alternatives', cardIds: [...ids], label }))
      setChecked([]);
  };
  const decide = async (ids: readonly string[], field: AdoptField | null) => {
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
  const undo = async (ids: readonly string[]) => {
    const cardIds = ids.filter((id) => layout.dispositions.has(id));
    if (!cardIds.length) return;
    if (!(await command.send({ kind: 'clear_card_disposition', cardIds }))) return;
    for (const id of cardIds) clearBoardDisposition(view.sessionId, id);
  };
  const choose = async (entry: AlternativeEntry, chosen: BoardCard) => {
    const field = 'scope';
    const picked = await command.send({
      kind: 'choose_alternative',
      groupId: entry.groupId,
      cardId: chosen.cardId,
      field,
    });
    if (!picked) return;
    for (const card of entry.cards)
      applyBoardDisposition(
        view.sessionId,
        card,
        card.cardId === chosen.cardId ? field : 'rejectedAlternatives',
      );
  };
  const askChallenge = (ids: readonly string[], anchor: HTMLElement | null) => {
    const [cardId] = ids;
    if (!cardId || !anchor) return;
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
    return {
      pin: cards.length > 0 && cards.every((card) => pinSource(view, card)),
      group: cards.length >= 2 && cards.every((card) => !grouped.has(card.cardId)),
      challenge: idle && cards.length === 1 && !roundActive && view.config.participants.length > 0,
      decide: idle && cards.length > 0,
      undo: cards.some((card) => layout.dispositions.has(card.cardId)),
    };
  };

  const fieldItems = (ids: readonly string[]) =>
    ADOPT_FIELDS.map((field) => (
      <MenuItem key={field} onClick={() => void decide(ids, field)}>
        {fieldName(field)}
      </MenuItem>
    ));

  const menuItems = (ids: readonly string[], anchor: () => HTMLElement | null) => {
    const can = allowed(ids);
    return (
      <>
        {can.pin ? (
          <MenuItem disabled={!idle} onClick={() => void pin(ids)}>
            {t('pin')}
          </MenuItem>
        ) : null}
        {can.group ? (
          <MenuItem disabled={!idle} onClick={() => void group(ids)}>
            {t('group')}
          </MenuItem>
        ) : null}
        <MenuItem disabled={!can.challenge} onClick={() => askChallenge(ids, anchor())}>
          {t('challenge')}
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger disabled={!can.decide}>{t('adoptAs')}</MenuSubTrigger>
          <MenuSubPopup>{fieldItems(ids)}</MenuSubPopup>
        </MenuSub>
        <MenuItem disabled={!can.decide} onClick={() => void decide(ids, null)}>
          {t('reject')}
        </MenuItem>
        {can.undo ? (
          <MenuItem disabled={!idle} onClick={() => void undo(ids)}>
            {t('undo')}
          </MenuItem>
        ) : null}
      </>
    );
  };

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

  const attribution = (card: BoardCard, unnamed: boolean) => {
    const refs = card.sourceRefs;
    const [first] = refs;
    if (!first && card.kind !== 'pin') return null;
    const several = refs.length > 1 || card.kind === 'agreement';
    return (
      <div className="-ms-1.5 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 pe-7">
        {card.kind === 'pin' ? (
          <Badge color="blue" className="ms-1.5">
            <Pin aria-hidden="true" className="size-3" />
            {t('pinned')}
          </Badge>
        ) : null}
        {several ? (
          <span className="ms-1.5 flex shrink-0 -space-x-1">
            {[...new Set(refs.map((ref) => ref.participantId))].map((id) => (
              <AgentAvatar
                key={id}
                name={nameOf(id)}
                size={16}
                className="ring-2 ring-background"
              />
            ))}
          </span>
        ) : null}
        {refs.map((ref) =>
          sourceLink(
            ref,
            several
              ? nameOf(ref.participantId)
              : unnamed
                ? t('source', { round: roundNumber(ref.roundId) })
                : t('sourceBy', {
                    name: nameOf(ref.participantId),
                    round: roundNumber(ref.roundId),
                  }),
          ),
        )}
      </div>
    );
  };

  const undoButton = (label: 'undo' | 'chooseAgain', ids: readonly string[], described: string) => (
    <Tooltip content={t(label)}>
      <Button
        variant="ghost"
        size="icon"
        data-board-undo
        aria-label={t(label)}
        aria-describedby={described}
        disabled={!idle}
        onClick={() => void undo(ids)}
      >
        <Undo2 />
      </Button>
    </Tooltip>
  );

  const ruling = (card: BoardCard, place: CardPlace) => {
    const disposition = layout.dispositions.get(card.cardId);
    const described = `${textId}${card.cardId}`;
    if (disposition?.disposition === 'adopted')
      return (
        <>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="secondary"
                  data-board-filed={disposition.field}
                  aria-describedby={described}
                  disabled={!idle}
                />
              }
            >
              <Check aria-hidden="true" className="text-success" />
              {t('adopted', { field: fieldName(disposition.field) })}
              <ChevronDown aria-hidden="true" className="text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup>{fieldItems([card.cardId])}</MenuPopup>
          </Menu>
          {undoButton(
            place.group ? 'chooseAgain' : 'undo',
            place.group?.cards.map((item) => item.cardId) ?? [card.cardId],
            described,
          )}
        </>
      );
    if (disposition)
      return (
        <>
          <Badge color="gray" data-board-rejected>
            {t('rejected')}
          </Badge>
          {place.group ? null : undoButton('undo', [card.cardId], described)}
        </>
      );
    const entry = place.group;
    if (entry)
      return (
        <Button
          variant="secondary"
          aria-describedby={described}
          disabled={!idle}
          onClick={() => void choose(entry, card)}
        >
          {t('choose')}
        </Button>
      );
    return (
      <>
        <Button
          variant="secondary"
          aria-describedby={described}
          disabled={!idle}
          onClick={() => void decide([card.cardId], defaultField(card))}
        >
          {t('adopt')}
        </Button>
        <Button
          variant="ghost"
          aria-describedby={described}
          disabled={!idle}
          onClick={() => void decide([card.cardId], null)}
        >
          {t('reject')}
        </Button>
        {place.lane === 'verify' ? (
          <Button
            variant="ghost"
            aria-describedby={described}
            disabled={!allowed([card.cardId]).challenge}
            onClick={(event) => askChallenge([card.cardId], event.currentTarget)}
          >
            {t('challengeShort')}
          </Button>
        ) : null}
      </>
    );
  };

  const freshMark = (cardId: string) =>
    fresh.has(cardId) ? (
      <span data-board-fresh className="absolute top-4.5 left-1 flex size-1.5">
        <span className="size-1.5 rounded-full bg-emphasis pulse-soft" />
        <span className="sr-only">{t('fresh')}</span>
      </span>
    ) : null;

  const cardMenu = (card: BoardCard, ids: readonly string[]) => (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            data-board-card-menu
            aria-label={t('cardActions', { text: card.title ?? card.text })}
          />
        }
      >
        <Ellipsis />
      </MenuTrigger>
      <MenuPopup align="end">{menuItems(ids, () => cardElement(card.cardId))}</MenuPopup>
    </Menu>
  );

  const cardContent = (card: BoardCard, place: CardPlace) => {
    const challenges = board.challenges.filter((c) => c.cardId === card.cardId);
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-2 pe-2">
        <div id={`${textId}${card.cardId}`} className="min-w-0 pe-7 wrap-anywhere">
          {card.title ? <h4 style={semibold}>{card.title}</h4> : null}
          <p>{card.text}</p>
        </div>
        {attribution(card, Boolean(place.unnamed))}
        <div className="flex min-w-0 flex-wrap items-center gap-1">{ruling(card, place)}</div>
        {challenges.map((asked) => (
          <div
            key={asked.roundId}
            data-board-challenge
            className="-ms-1.5 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5"
          >
            <span className="ms-1.5 text-caption text-muted-foreground">
              {t('challengeAsked', { names: asked.participantIds.map(nameOf).join(', ') })}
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
    );
  };

  const bring = (card: string | null, lane: LaneId | null) => (node: HTMLElement | null) => {
    if (!node || !focus || focused.current === focus.key) return;
    if (focus.card ? focus.card !== card : focus.lane !== lane || card !== null) return;
    focused.current = focus.key;
    reveal(node);
    if (card) node.focus({ preventScroll: true });
  };
  const linked = (cardId: string) => Boolean(focus?.emphasis) && focus?.card === cardId;

  const renderCard = (card: BoardCard, place: CardPlace = {}) => {
    const selected = selection.includes(card.cardId);
    return (
      <Card
        key={card.cardId}
        ref={bring(card.cardId, null)}
        tabIndex={-1}
        data-board-card={card.cardId}
        data-board-linked={linked(card.cardId) || undefined}
        selected={selected}
        className={cn('pb-0', linked(card.cardId) && 'border-emphasis', focusRing)}
      >
        {freshMark(card.cardId)}
        <div className="flex min-w-0 ps-3.5">
          {cardContent(card, place)}
          <div className="absolute top-1 right-1 flex flex-col items-center">
            {cardMenu(card, targetsOf(card.cardId))}
            <Checkbox
              iconOnly
              label={t('select', { text: card.title ?? card.text })}
              checked={selected}
              onToggle={() => toggle(card.cardId)}
              className={cn(
                'transition-opacity duration-(--duration-fast)',
                !selection.length &&
                  'opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 pointer-coarse:opacity-100',
              )}
            />
          </div>
        </div>
      </Card>
    );
  };

  const renderAlternatives = (entry: AlternativeEntry) => (
    <Card
      key={entry.id}
      data-board-alternatives={entry.groupId}
      data-board-settled={entry.settled || undefined}
      className="gap-0 pb-0"
    >
      <div className="flex min-w-0 items-start gap-1 ps-3.5 pe-1">
        <div className="min-w-0 flex-1 py-2 wrap-anywhere">
          <h4 style={semibold}>{entry.label}</h4>
          {entry.proposedBySecretary ? (
            <p className="text-caption text-muted-foreground">{t('bySecretary')}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 pt-1">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  data-board-group-menu
                  aria-label={t('cardActions', { text: entry.label })}
                />
              }
            >
              <Ellipsis />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                disabled={!idle}
                onClick={() =>
                  void command.send({ kind: 'ungroup_alternatives', groupId: entry.groupId })
                }
              >
                {t('ungroup')}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      {entry.cards.map((card, i) => (
        <div
          key={card.cardId}
          ref={bring(card.cardId, null)}
          tabIndex={-1}
          data-board-card={card.cardId}
          data-board-linked={linked(card.cardId) || undefined}
          className={cn(
            'relative flex min-w-0 items-start gap-1 border-t border-border/60 ps-3.5',
            linked(card.cardId) && 'bg-active',
            focusRing,
          )}
        >
          {freshMark(card.cardId)}
          <span
            aria-hidden="true"
            className="w-4 shrink-0 pt-2 text-muted-foreground tabular-nums"
            style={semibold}
          >
            {letter(i)}
          </span>
          {cardContent(card, { group: entry })}
          <div className="absolute top-1 right-1 flex">{cardMenu(card, [card.cardId])}</div>
        </div>
      ))}
    </Card>
  );

  const renderEntry = (entry: BoardEntry, lane: Lane) =>
    entry.kind === 'card' ? renderCard(entry.card, { lane }) : renderAlternatives(entry);

  const cards = (children: ReactNode) => (
    <CardGroup separated border="outlined" fluidHover={false}>
      {children}
    </CardGroup>
  );

  const laneSection = (lane: Lane, headed: boolean) => {
    const entries = layout.lanes[lane];
    return (
      <section
        ref={bring(null, lane)}
        data-board-lane={lane}
        aria-label={t(`lanes.${lane}`)}
        className="flex min-w-0 flex-col gap-2"
      >
        {headed ? <SectionLabel count={entries.length}>{t(`lanes.${lane}`)}</SectionLabel> : null}
        {entries.length ? (
          cards(entries.map((entry) => renderEntry(entry, lane)))
        ) : (
          <p className="px-1 text-caption text-muted-foreground">{t('laneEmpty')}</p>
        )}
      </section>
    );
  };

  const tabLabel = (lane: Lane) => {
    const count = layout.lanes[lane].length;
    return count ? `${t(`lanes.${lane}`)} ${count}` : t(`lanes.${lane}`);
  };
  const can = allowed(selection);
  const lastReading = notes?.readings.at(-1);
  const wide = arrangement === 'lanes';
  const laneCount = LANES.reduce((sum, lane) => sum + layout.lanes[lane].length, 0);

  return (
    <section
      aria-labelledby={headingId}
      data-meeting-board={arrangement}
      className="@container flex min-w-0 flex-col gap-4 text-body"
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
          {can.pin ? (
            <Button variant="ghost" disabled={!idle} onClick={() => void pin(selection)}>
              {t('pin')}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            disabled={!idle || !can.group}
            onClick={() => void group(selection)}
          >
            {t('group')}
          </Button>
          <Button
            variant="ghost"
            disabled={!can.challenge}
            onClick={() => askChallenge(selection, cardElement(selection[0] ?? ''))}
          >
            {t('challenge')}
          </Button>
          <Menu>
            <MenuTrigger render={<Button variant="ghost" disabled={!can.decide} />}>
              {t('adoptAs')}
            </MenuTrigger>
            <MenuPopup>{fieldItems(selection)}</MenuPopup>
          </Menu>
          <Button
            variant="ghost"
            disabled={!can.decide}
            onClick={() => void decide(selection, null)}
          >
            {t('reject')}
          </Button>
          <Button variant="ghost" className="ms-auto" onClick={() => setChecked([])}>
            {t('clearSelection')}
          </Button>
        </div>
      ) : null}
      {command.error ? (
        <p role="alert" className="text-danger wrap-anywhere">
          {command.error}
        </p>
      ) : null}
      <SizeScope size="compact">
        <ContextMenu>
          <ContextMenuTrigger
            className="flex min-w-0 flex-col gap-4"
            onContextMenu={(event) => {
              const id = (event.target as Element)
                .closest('[data-board-card]')
                ?.getAttribute('data-board-card');
              if (id) setContextCard(id);
              else event.preventBaseUIHandler();
            }}
          >
            {!laneCount ? null : wide ? (
              <div className="grid min-w-0 grid-cols-1 items-start gap-4 @xl:grid-cols-2 @3xl:grid-cols-3">
                {laneSection('decide', true)}
                {laneSection('verify', true)}
                <div className="min-w-0 @xl:col-span-2 @3xl:col-span-1">
                  {laneSection('settled', true)}
                </div>
              </div>
            ) : (
              <Tabs
                value={tab ?? firstLane(layout)}
                onValueChange={(value) => setTab(value as Lane)}
                className="@container flex min-w-0 flex-col gap-3"
              >
                <TabsList aria-label={t('lanesLabel')} className={tabStripList}>
                  {LANES.map((lane) => (
                    <TabItem
                      key={lane}
                      value={lane}
                      label={tabLabel(lane)}
                      className={tabStripItem}
                    />
                  ))}
                </TabsList>
                {LANES.map((lane) => (
                  <TabPanel key={lane} value={lane}>
                    {laneSection(lane, false)}
                  </TabPanel>
                ))}
              </Tabs>
            )}
            {hasRecord ? (
              <details
                data-board-record
                open={recordOpen ?? laneCount === 0}
                onToggle={(event) => setRecordOpen(event.currentTarget.open)}
                className="min-w-0"
              >
                <summary ref={bring(null, 'record')}>
                  {layout.record.count
                    ? `${t('lanes.record')} ${layout.record.count}`
                    : t('lanes.record')}
                  {lastMinutes ? (
                    <time
                      dateTime={lastMinutes.createdAt}
                      className="ms-2 text-caption text-muted-foreground"
                    >
                      {format.dateTime(new Date(lastMinutes.createdAt), {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      })}
                    </time>
                  ) : null}
                </summary>
                <div
                  className={cn(
                    'mt-2 grid min-w-0 grid-cols-1 items-start gap-4',
                    wide && '@xl:grid-cols-2 @3xl:grid-cols-3',
                  )}
                >
                  {layout.record.issues.length ? (
                    <section data-board-group="issue" className="flex min-w-0 flex-col gap-2">
                      <SectionLabel count={layout.record.issues.length}>
                        {t('record.issues')}
                      </SectionLabel>
                      {cards(
                        layout.record.issues.map((card) => renderCard(card, { lane: 'record' })),
                      )}
                    </section>
                  ) : null}
                  {layout.record.speakers.map((speaker) => (
                    <section
                      key={speaker.participantId ?? ''}
                      data-board-speaker={speaker.participantId ?? ''}
                      className="flex min-w-0 flex-col gap-2"
                    >
                      {speaker.participantId ? (
                        <AgentIdentity name={nameOf(speaker.participantId)} avatarSize={20} />
                      ) : (
                        <SectionLabel>{t('record.unattributed')}</SectionLabel>
                      )}
                      {cards(
                        speaker.cards.map((card) =>
                          renderCard(card, { lane: 'record', unnamed: true }),
                        ),
                      )}
                    </section>
                  ))}
                  {nonresponses.length ? (
                    <section data-board-nonresponse className="flex min-w-0 flex-col gap-1">
                      <SectionLabel>{t('record.nonresponse')}</SectionLabel>
                      <ul className="list-outside list-disc pl-5">
                        {nonresponses.map((answer) => (
                          <li
                            key={`${answer.roundId}:${answer.participantId}`}
                            className="wrap-anywhere"
                          >
                            {nameOf(answer.participantId)} · {fieldName(`answer.${answer.status}`)}
                            {answer.detail ? <MeetingDiagnostics text={answer.detail} /> : null}
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {unreadMinutes ? (
                    <div role="note" className="text-danger wrap-anywhere">
                      {t('record.invalidMinutes')}
                      <MeetingDiagnostics text={unreadMinutes} />
                    </div>
                  ) : null}
                </div>
              </details>
            ) : null}
          </ContextMenuTrigger>
          <ContextMenuPopup>
            {contextCard && cardOf(contextCard)
              ? menuItems(grouped.has(contextCard) ? [contextCard] : targetsOf(contextCard), () =>
                  cardElement(contextCard),
                )
              : null}
          </ContextMenuPopup>
        </ContextMenu>
      </SizeScope>
      {notes?.available ? (
        <div
          data-board-live-notes
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1"
        >
          <Switch
            label={t('liveNotes.label')}
            checked={!notes.paused}
            disabled={!idle}
            onToggle={() => void command.send({ kind: 'set_live_notes', paused: !notes.paused })}
          />
          {notes.readingRoundId ? (
            <span role="status" className="shimmer-text text-caption">
              {t('liveNotes.reading')}
            </span>
          ) : lastReading?.error && !notes.paused ? (
            <span role="status" className="text-caption text-muted-foreground">
              {t('liveNotes.failed')}
            </span>
          ) : null}
        </div>
      ) : null}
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
