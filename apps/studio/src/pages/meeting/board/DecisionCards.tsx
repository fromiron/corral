import type { MeetingAnswerReference, MeetingBoardAction, MeetingView } from '@corral/contracts';
import {
  Button,
  cn,
  Elevated,
  focusRing,
  focusRingInset,
  fontWeights,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  Tooltip,
} from '@corral/react/components';
import { Check, CircleHelp, Ellipsis, Undo2, X } from '@corral/react/icons';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { FaceStack } from '../../../workbench/FaceStack.tsx';
import type { useMeetingPeople } from '../../../workbench/meetingPeople.ts';
import {
  ADOPT_FIELDS,
  type BoardCard,
  type BoardEntry,
  type CardEntry,
  cardName,
  conclusionOf,
  contestedName,
  entryCards,
  letter,
  type PointEntry,
  pinSource,
  rulingWord,
} from './boardModel.ts';

export const semibold = { fontVariationSettings: fontWeights.semibold };

export interface PanelTools {
  view: MeetingView;
  people: ReturnType<typeof useMeetingPeople>;
  idle: boolean;
  answering: boolean;
  mode: 'mock' | 'live';
  send(action: MeetingBoardAction, landing?: { id: string; selector: string }): Promise<boolean>;
  showAnswer(ref: MeetingAnswerReference): void;
  writing: Readonly<Record<string, string>>;
  write(pointId: string, text: string | null): void;
  linked: string | null;
  cardRef(cards: readonly BoardCard[]): (node: HTMLElement | null) => void;
}

const frame = 'group/entry relative min-w-0 rounded-xl';
const quiet =
  'opacity-0 transition-opacity duration-(--duration-fast) group-focus-within/entry:opacity-100 group-hover/entry:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100';
const linkedClass = 'outline-2 outline-offset-1 outline-(--focus-ring)';

const backersOf = (card: BoardCard) => [
  ...new Set(card.sourceRefs.map((ref) => ref.participantId)),
];

function useBackers({ people }: PanelTools) {
  return (cards: readonly BoardCard[]) =>
    [...new Set(cards.flatMap(backersOf))].map((id) => ({
      id,
      name: people.nameOf(id),
      face: people.faceOf(id),
    }));
}

function Backers({ tools, cards }: { tools: PanelTools; cards: readonly BoardCard[] }) {
  const t = useTranslations('MeetingBoard');
  const people = useBackers(tools)(cards);
  return people.length ? (
    <FaceStack
      people={people}
      size={20}
      label={t('by', { names: people.map((person) => person.name).join(', ') })}
    />
  ) : null;
}

const askedOf = ({ view }: PanelTools, card: BoardCard) => {
  const backers = backersOf(card);
  const everyone = view.config.participants.map((person) => person.participantId);
  const others = everyone.filter((id) => !backers.includes(id));
  return others.length ? others : everyone;
};

function ChallengeLines({ tools, cards }: { tools: PanelTools; cards: readonly BoardCard[] }) {
  const t = useTranslations('MeetingBoard');
  const { view, people, showAnswer } = tools;
  return (view.board?.challenges ?? [])
    .filter((asked) => cards.some((card) => card.cardId === asked.cardId))
    .map((asked) => {
      const round = view.rounds.find((item) => item.roundId === asked.roundId);
      const answers = round?.answers.filter((answer) => answer.status === 'answered') ?? [];
      const waiting = (round?.answers ?? []).filter(
        (answer) => answer.status === 'running' || answer.status === 'waiting',
      );
      const name = cards.length > 1 ? cardName(cards.find((c) => c.cardId === asked.cardId)!) : '';
      if (!waiting.length && !answers.length) return null;
      return (
        <div
          key={`${asked.cardId}:${asked.roundId}`}
          data-challenge={asked.cardId}
          className="flex min-w-0 flex-wrap items-center gap-x-1 px-3.5 pb-2 text-caption text-muted-foreground"
        >
          {waiting.length ? (
            <span className="wrap-anywhere">
              {t(name ? 'challengeAskedOn' : 'challengeAsked', {
                names: waiting.map((answer) => people.nameOf(answer.participantId)).join(', '),
                name,
              })}
            </span>
          ) : null}
          {answers.map(({ participantId }) => (
            <Button
              key={participantId}
              variant="ghost"
              className="-ms-2 text-caption"
              onClick={() => showAnswer({ roundId: asked.roundId, participantId })}
            >
              {t('challengeAnswered', { name: people.nameOf(participantId) })}
            </Button>
          ))}
        </div>
      );
    });
}

function useCardMenu(tools: PanelTools) {
  const t = useTranslations('MeetingBoard');
  const fields = useTranslations('MeetingsDecisions');
  const { view, people, idle, send, showAnswer } = tools;
  return (card: BoardCard, ruled: boolean): ReactNode => {
    const passage = pinSource(view, card);
    const landing = { id: card.cardId, selector: '[data-undo]' };
    return (
      <>
        {card.sourceRefs.map((ref) => (
          <MenuItem key={`${ref.roundId}:${ref.participantId}`} onClick={() => showAnswer(ref)}>
            {t('source', { name: people.nameOf(ref.participantId) })}
          </MenuItem>
        ))}
        {passage ? (
          <MenuItem
            disabled={!idle}
            onClick={() => void send({ kind: 'pin_passage', source: passage, text: card.text })}
          >
            {t('pin')}
          </MenuItem>
        ) : null}
        {card.sourceRefs.length ? <MenuSeparator /> : null}
        <MenuSub>
          <MenuSubTrigger disabled={!idle}>{t('adoptAs')}</MenuSubTrigger>
          <MenuSubPopup>
            {ADOPT_FIELDS.map((field) => (
              <MenuItem
                key={field}
                onClick={() =>
                  void send(
                    {
                      kind: 'set_card_disposition',
                      cardId: card.cardId,
                      disposition: 'adopted',
                      field,
                    },
                    landing,
                  )
                }
              >
                {fields(field)}
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
        {ruled ? null : (
          <MenuItem
            disabled={!idle}
            onClick={() =>
              void send(
                { kind: 'set_card_disposition', cardId: card.cardId, disposition: 'rejected' },
                landing,
              )
            }
          >
            {t('reject')}
          </MenuItem>
        )}
      </>
    );
  };
}

function EntryTools({ beside = false, children }: { beside?: boolean; children: ReactNode }) {
  return (
    <Elevated
      offset={0}
      data-entry-tools
      className={cn(
        beside
          ? '-my-1 flex shrink-0'
          : 'absolute top-1 right-1 flex rounded-lg pointer-coarse:static pointer-coarse:shrink-0 pointer-coarse:shadow-none',
        quiet,
      )}
    >
      {children}
    </Elevated>
  );
}

function EntryMenu({ name, children }: { name: string; children: ReactNode }) {
  const t = useTranslations('MeetingBoard');
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            data-entry-menu
            aria-label={t('cardActions', { text: name })}
          />
        }
      >
        <Ellipsis />
      </MenuTrigger>
      <MenuPopup align="end">{children}</MenuPopup>
    </Menu>
  );
}

function Contests({ tools, card }: { tools: PanelTools; card: BoardCard }) {
  const t = useTranslations('MeetingBoard');
  const contested = contestedName(tools.view, card);
  return contested ? (
    <p data-contests className="text-caption text-warning wrap-anywhere">
      {t('contests', { topic: contested })}
    </p>
  ) : null;
}

const acts = 'flex min-w-0 flex-wrap items-center gap-0.5 border-t border-border/60 px-1.5 py-1';

function Act({ label, disabled, onAct }: { label: string; disabled: boolean; onAct(): void }) {
  return (
    <Button variant="ghost" className="text-muted-foreground" disabled={disabled} onClick={onAct}>
      {label}
    </Button>
  );
}

export function PointCard({ point, tools }: { point: PointEntry; tools: PanelTools }) {
  const t = useTranslations('MeetingBoard');
  const cardMenu = useCardMenu(tools);
  const { idle, answering, mode, send, writing, write, linked, cardRef } = tools;
  const own = writing[point.id];
  const landing = { id: point.id, selector: '[data-undo]' };
  const choices = point.cards.filter((card) => !point.passed.has(card.cardId));
  return (
    <Elevated
      offset={1}
      role="group"
      aria-label={point.question}
      data-decision={point.id}
      data-decision-state="open"
      className={cn(frame, 'overflow-hidden')}
    >
      <header className="flex min-w-0 items-start gap-1 py-1.5 px-3.5">
        <h4 className="min-w-0 flex-1 py-1 wrap-anywhere" style={semibold}>
          {point.question}
        </h4>
        <EntryMenu name={point.question}>
          {point.cards.map((card, index) => (
            <MenuSub key={card.cardId}>
              <MenuSubTrigger>
                <span className="max-w-56 truncate">
                  {letter(index)}. {cardName(card)}
                </span>
              </MenuSubTrigger>
              <MenuSubPopup>{cardMenu(card, point.passed.has(card.cardId))}</MenuSubPopup>
            </MenuSub>
          ))}
          <MenuSeparator />
          <MenuItem
            disabled={!idle}
            onClick={() => void send({ kind: 'ungroup_alternatives', groupId: point.id })}
          >
            {t('ungroup')}
          </MenuItem>
        </EntryMenu>
      </header>
      {point.cards.map((card, index) => {
        const passed = point.passed.has(card.cardId);
        return (
          <button
            key={card.cardId}
            type="button"
            ref={cardRef([card])}
            data-decision-option={card.cardId}
            disabled={passed}
            aria-disabled={!idle || undefined}
            className={cn(
              'group/option grid w-full min-w-0 grid-cols-[1.125rem_minmax(0,1fr)_auto] items-start gap-x-2 border-t border-border/60 px-3.5 py-2 text-start transition-colors duration-(--duration-fast) enabled:hover:bg-hover disabled:text-muted-foreground',
              linked === card.cardId && 'bg-active',
              focusRingInset,
            )}
            onClick={(event) => {
              if (!idle || event.detail > 1) return;
              void send(
                {
                  kind: 'choose_alternative',
                  groupId: point.id,
                  cardId: card.cardId,
                  field: 'scope',
                },
                landing,
              );
            }}
          >
            <span
              aria-hidden="true"
              className="mt-px grid size-4.5 place-items-center rounded-sm bg-active text-[length:var(--fs-micro,11px)] text-muted-foreground transition-colors duration-(--duration-fast) group-enabled/option:group-hover/option:bg-foreground group-enabled/option:group-hover/option:text-background"
            >
              {letter(index)}
            </span>
            <span className={cn('min-w-0 wrap-anywhere', passed && 'line-through')}>
              {cardName(card)}
              {passed ? <span className="sr-only"> · {t('passed')}</span> : null}
            </span>
            <Backers tools={tools} cards={[card]} />
            {card.title ? (
              <span className="col-span-2 col-start-2 text-caption text-muted-foreground wrap-anywhere">
                {card.text}
              </span>
            ) : null}
          </button>
        );
      })}
      {own === undefined ? null : (
        <form
          className="flex min-w-0 gap-1.5 border-t border-border/60 p-2"
          onSubmit={(event) => {
            event.preventDefault();
            const text = own.trim();
            if (!text || !idle) return;
            void send({ kind: 'write_alternative', groupId: point.id, text }, landing).then(
              (done) => done && write(point.id, null),
            );
          }}
        >
          <Input
            aria-label={t('write')}
            className="min-w-0 flex-1"
            maxLength={4000}
            autoFocus
            value={own}
            onChange={(event) => write(point.id, event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              write(point.id, null);
            }}
          />
          <Button type="submit" disabled={!own.trim() || !idle}>
            {t('decide')}
          </Button>
        </form>
      )}
      <div className={acts}>
        <Button
          variant="ghost"
          className="text-muted-foreground"
          aria-expanded={own !== undefined}
          disabled={!idle}
          onClick={() => write(point.id, own === undefined ? '' : null)}
        >
          {t('write')}
        </Button>
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                className="text-muted-foreground"
                disabled={!idle || answering}
              />
            }
          >
            {t('challenge')}
          </MenuTrigger>
          <MenuPopup align="start">
            {choices.map((card) => (
              <MenuItem
                key={card.cardId}
                onClick={() =>
                  void send({
                    kind: 'challenge_card',
                    cardId: card.cardId,
                    participantIds: askedOf(tools, card),
                    mode,
                  })
                }
              >
                <span className="max-w-72 truncate">
                  {letter(point.cards.indexOf(card))}. {cardName(card)}
                </span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
      <ChallengeLines tools={tools} cards={point.cards} />
    </Elevated>
  );
}

export function OpenCard({ entry, tools }: { entry: CardEntry; tools: PanelTools }) {
  const t = useTranslations('MeetingBoard');
  const cardMenu = useCardMenu(tools);
  const { idle, answering, mode, send, linked, cardRef } = tools;
  const { card } = entry;
  const rule = (field: 'scope' | 'evidence' | 'risks' | null) =>
    void send(
      field
        ? { kind: 'set_card_disposition', cardId: card.cardId, disposition: 'adopted', field }
        : { kind: 'set_card_disposition', cardId: card.cardId, disposition: 'rejected' },
      { id: card.cardId, selector: '[data-undo]' },
    );
  return (
    <Elevated
      offset={1}
      role="group"
      ref={cardRef([card])}
      tabIndex={-1}
      aria-label={cardName(card)}
      data-decision={card.cardId}
      data-decision-state="open"
      className={cn(frame, linked === card.cardId && linkedClass, focusRing)}
    >
      <div className="flex min-w-0 items-start gap-2 py-2 px-3.5">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <Contests tools={tools} card={card} />
          <h4 className="wrap-anywhere" style={semibold}>
            {cardName(card)}
          </h4>
          {card.title ? (
            <p className="text-caption text-muted-foreground wrap-anywhere">{card.text}</p>
          ) : null}
        </div>
        <EntryTools beside>
          <EntryMenu name={cardName(card)}>{cardMenu(card, false)}</EntryMenu>
        </EntryTools>
        <Backers tools={tools} cards={[card]} />
      </div>
      <div className={acts}>
        {card.kind === 'unverified' ? (
          <>
            <Act label={t('ruled.checked')} disabled={!idle} onAct={() => rule('evidence')} />
            <Act label={t('ruled.later')} disabled={!idle} onAct={() => rule('risks')} />
          </>
        ) : (
          <>
            <Act label={t('accept')} disabled={!idle} onAct={() => rule('scope')} />
            <Act label={t('pass')} disabled={!idle} onAct={() => rule(null)} />
          </>
        )}
        <Act
          label={t('challenge')}
          disabled={!idle || answering}
          onAct={() =>
            void send({
              kind: 'challenge_card',
              cardId: card.cardId,
              participantIds: askedOf(tools, card),
              mode,
            })
          }
        />
      </div>
      <ChallengeLines tools={tools} cards={[card]} />
    </Elevated>
  );
}

export function useRulingWord() {
  const t = useTranslations('MeetingBoard');
  const fields = useTranslations('MeetingsDecisions');
  return (entry: CardEntry) => {
    if (!entry.ruling) return '';
    const word = rulingWord(entry.card, entry.ruling);
    return word === 'accepted' ||
      word === 'passed' ||
      word === 'dropped' ||
      word === 'checked' ||
      word === 'later'
      ? t(`ruled.${word}`)
      : fields(word);
  };
}

export function SettledCard({ entry, tools }: { entry: BoardEntry; tools: PanelTools }) {
  const t = useTranslations('MeetingBoard');
  const word = useRulingWord();
  const cardMenu = useCardMenu(tools);
  const { idle, send, linked, cardRef } = tools;
  const cards = entryCards(entry);
  const first = cards[0];
  if (!first) return null;
  const point = entry.kind === 'point';
  const kept = point
    ? entry.chosen.length > 0
    : entry.ruling?.disposition === 'adopted' && entry.ruling.field !== 'risks';
  const label = point ? entry.topic : word(entry);
  const said = point ? (conclusionOf(entry) ?? t('none')) : entry.card.text;
  return (
    <Elevated
      offset={1}
      role="group"
      ref={cardRef(cards)}
      tabIndex={-1}
      aria-label={`${label}: ${said}`}
      data-decision={entry.id}
      data-decision-state="settled"
      className={cn(
        frame,
        'flex items-start gap-2.5 py-2 px-3',
        cards.some((card) => card.cardId === linked) && linkedClass,
        focusRing,
      )}
    >
      {kept ? (
        <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <CircleHelp aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      )}
      <div className="grid min-w-0 flex-1">
        <span className="flex min-w-0 gap-1.5 text-caption text-muted-foreground">
          <span className="min-w-0 wrap-anywhere">{label}</span>
          {entry.contested ? (
            <span data-review className="shrink-0 text-warning">
              {t('review')}
            </span>
          ) : null}
        </span>
        <span className={cn('wrap-anywhere', !kept && 'text-muted-foreground')}>{said}</span>
      </div>
      <Backers tools={tools} cards={point ? entry.chosen : cards} />
      <EntryTools>
        <Tooltip content={t('undo')}>
          <Button
            variant="ghost"
            size="icon"
            data-undo
            aria-label={t('undoOf', { text: said })}
            disabled={!idle}
            onClick={() =>
              void send(
                { kind: 'clear_card_disposition', cardIds: cards.map((card) => card.cardId) },
                {
                  id: entry.id,
                  selector: point ? '[data-decision-option]:enabled' : 'button',
                },
              )
            }
          >
            <Undo2 />
          </Button>
        </Tooltip>
        {point ? null : (
          <EntryMenu name={cardName(entry.card)}>
            {cardMenu(entry.card, entry.ruling?.disposition === 'rejected')}
          </EntryMenu>
        )}
      </EntryTools>
    </Elevated>
  );
}

export function AgreedList({
  entries,
  tools,
}: {
  entries: readonly CardEntry[];
  tools: PanelTools;
}) {
  const t = useTranslations('MeetingBoard');
  const cardMenu = useCardMenu(tools);
  const { idle, send, linked, cardRef } = tools;
  return (
    <Elevated offset={1} className="min-w-0 rounded-xl">
      <ul className="m-0 list-none divide-y divide-border/60 p-0">
        {entries.map(({ card, contested }) => (
          <li
            key={card.cardId}
            ref={cardRef([card])}
            tabIndex={-1}
            data-decision={card.cardId}
            data-decision-state="agreed"
            className={cn(
              'group/entry relative flex min-w-0 items-start gap-2.5 py-2 px-3 first:rounded-t-xl last:rounded-b-xl',
              linked === card.cardId && 'bg-active',
              focusRing,
            )}
          >
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
            <span className="min-w-0 flex-1 wrap-anywhere">
              {contested ? (
                <span data-review className="block text-caption text-warning">
                  {t('review')}
                </span>
              ) : null}
              {card.text}
            </span>
            <Backers tools={tools} cards={[card]} />
            <EntryTools>
              <Tooltip content={t('drop')}>
                <Button
                  variant="ghost"
                  size="icon"
                  data-drop
                  aria-label={t('dropOf', { text: card.text })}
                  disabled={!idle}
                  onClick={() =>
                    void send(
                      {
                        kind: 'set_card_disposition',
                        cardId: card.cardId,
                        disposition: 'rejected',
                      },
                      { id: card.cardId, selector: '[data-undo]' },
                    )
                  }
                >
                  <X />
                </Button>
              </Tooltip>
              <EntryMenu name={cardName(card)}>{cardMenu(card, true)}</EntryMenu>
            </EntryTools>
          </li>
        ))}
      </ul>
    </Elevated>
  );
}

export function RecordCards({ cards, tools }: { cards: readonly BoardCard[]; tools: PanelTools }) {
  const cardMenu = useCardMenu(tools);
  const { linked, cardRef } = tools;
  return (
    <Elevated offset={1} className="min-w-0 rounded-xl">
      <ul className="m-0 list-none divide-y divide-border/60 p-0">
        {cards.map((card) => (
          <li
            key={card.cardId}
            ref={cardRef([card])}
            tabIndex={-1}
            data-decision={card.cardId}
            data-decision-state="record"
            className={cn(
              'group/entry relative flex min-w-0 items-start gap-2 py-1.5 px-3 first:rounded-t-xl last:rounded-b-xl',
              linked === card.cardId && 'bg-active',
              focusRing,
            )}
          >
            <span className="min-w-0 flex-1 py-0.5 wrap-anywhere">{card.text}</span>
            <EntryTools>
              <EntryMenu name={cardName(card)}>{cardMenu(card, false)}</EntryMenu>
            </EntryTools>
          </li>
        ))}
      </ul>
    </Elevated>
  );
}
