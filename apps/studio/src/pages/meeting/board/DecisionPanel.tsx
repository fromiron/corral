import {
  type MeetingAnswerReference,
  type MeetingBoardAction,
  type MeetingView,
  SECRETARY_ID,
} from '@corral/contracts';
import {
  AgentAvatar,
  AgentIdentity,
  Button,
  cn,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  SectionLabel,
  SizeScope,
  Tooltip,
} from '@corral/react/components';
import { Ellipsis, Maximize2, Minimize2, X } from '@corral/react/icons';
import { type ReactNode, type Ref, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { MeetingDiagnostics } from '../../../workbench/MeetingDiagnostics.tsx';
import { type HandoffFocus, HandoffList } from '../../../workbench/MeetingHandoff.tsx';
import type { MeetingHandoffs } from '../../../workbench/meetingHandoffs.ts';
import { useMeetingPeople } from '../../../workbench/meetingPeople.ts';
import { reveal } from '../../../workbench/reviewNavigation.ts';
import { useSessionAge } from '../../../workbench/useSessionAge.ts';
import {
  type BoardCard,
  type CardEntry,
  conclusionOf,
  deferred,
  inRecord,
  type MeetingLanes,
  type PointEntry,
} from './boardModel.ts';
import {
  AgreedList,
  OpenCard,
  type PanelTools,
  PointCard,
  RecordCards,
  SettledCard,
  semibold,
  useRulingWord,
} from './DecisionCards.tsx';
import type { useBoardCommand } from './useBoardCommand.ts';

export type PanelLayout = 'beside' | 'wide' | 'over';
export interface PanelFocus {
  key: string;
  card: string | null;
  emphasis?: boolean;
}

const arrives =
  'transition-opacity duration-(--duration-moderate) starting:opacity-0 motion-reduce:transition-none';

const NO_ANSWER = new Set(['not_started', 'refused', 'failed', 'stopped', 'interrupted']);

export function DecisionPanel({
  view,
  lanes,
  layout,
  shown,
  stageWide,
  mode,
  command,
  focus,
  handoffs,
  handoffFocus,
  headingRef,
  minutesDisabled,
  onMinutes,
  onLayout,
  onClose,
  onShowAnswer,
  onHandOff,
}: {
  view: MeetingView;
  lanes: MeetingLanes;
  layout: PanelLayout;
  shown: boolean;
  stageWide: boolean;
  mode: 'mock' | 'live';
  command: ReturnType<typeof useBoardCommand>;
  focus: PanelFocus | null;
  handoffs: MeetingHandoffs;
  handoffFocus: HandoffFocus | null;
  headingRef: Ref<HTMLHeadingElement>;
  minutesDisabled: boolean;
  onMinutes(): void;
  onLayout(layout: 'beside' | 'wide'): void;
  onClose(): void;
  onShowAnswer(ref: MeetingAnswerReference): void;
  onHandOff?: (() => void) | undefined;
}) {
  const t = useTranslations('MeetingBoard');
  const word = useRulingWord();
  const people = useMeetingPeople(view.config);
  const headingId = useId();
  const root = useRef<HTMLElement>(null);
  const focused = useRef<string | null>(null);
  const [writing, setWriting] = useState<Readonly<Record<string, string>>>({});
  const [recordOpen, setRecordOpen] = useState(false);
  const [handled, setHandled] = useState<string | null>(null);
  if (focus && focus.key !== handled) {
    setHandled(focus.key);
    if (focus.card && inRecord(lanes, focus.card)) setRecordOpen(true);
  }
  const send = async (action: MeetingBoardAction, landing?: { id: string; selector: string }) => {
    const done = await command.send(
      action.kind === 'challenge_card' ? { ...action, prompt: t('challengePrompt') } : action,
    );
    if (done && landing)
      requestAnimationFrame(() => {
        const held = document.activeElement;
        if (held && held !== document.body && !root.current?.contains(held)) return;
        const next = root.current?.querySelector<HTMLElement>(
          `[data-decision="${CSS.escape(landing.id)}"] ${landing.selector}`,
        );
        next?.focus({ preventScroll: true });
        reveal(next);
      });
    return done;
  };
  const tools: PanelTools = {
    view,
    people,
    mode,
    send,
    writing,
    idle: command.available && !command.busy,
    answering: view.rounds.some((round) => round.active),
    showAnswer: onShowAnswer,
    write: (pointId, text) =>
      setWriting(({ [pointId]: _before, ...others }) =>
        text === null ? others : { ...others, [pointId]: text },
      ),
    linked: focus?.emphasis ? focus.card : null,
    cardRef: (cards: readonly BoardCard[]) => (node) => {
      if (!node || !focus?.card || focused.current === focus.key) return;
      if (!cards.some((card) => card.cardId === focus.card)) return;
      focused.current = focus.key;
      reveal(node);
      node.focus({ preventScroll: true });
    },
  };

  const section = (id: string, count: number, body: ReactNode, empty?: string) =>
    count || empty ? (
      <section
        key={id}
        data-decision-lane={id}
        aria-label={t(`lanes.${id}`)}
        className="flex min-w-0 flex-col gap-2"
      >
        <div className="px-1.5">
          <SectionLabel count={count}>{t(`lanes.${id}`)}</SectionLabel>
        </div>
        {count ? body : <p className="px-1.5 text-muted-foreground">{empty}</p>}
      </section>
    ) : null;
  const wide = layout === 'wide';
  const work = section(
    'work',
    handoffs.receipts.length,
    <HandoffList
      sessionId={view.sessionId}
      handoffs={handoffs}
      meeting={view}
      focus={handoffFocus}
      limit={2}
    />,
  );
  const decide = section(
    'decide',
    lanes.decide.length,
    lanes.decide.map((entry) =>
      entry.kind === 'point' ? (
        <PointCard key={entry.id} point={entry} tools={tools} />
      ) : (
        <OpenCard key={entry.id} entry={entry} tools={tools} />
      ),
    ),
    wide ? t(lanes.empty ? 'empty' : 'nothingToDecide') : undefined,
  );
  const verify = section(
    'verify',
    lanes.verify.length,
    lanes.verify.map((entry) => <OpenCard key={entry.id} entry={entry} tools={tools} />),
    wide ? t('nothingToVerify') : undefined,
  );
  const settled = section(
    'settled',
    lanes.settled.length,
    lanes.settled.map((entry) => <SettledCard key={entry.id} entry={entry} tools={tools} />),
    wide ? t('nothingDecided') : undefined,
  );
  const agreed = section(
    'agreed',
    lanes.agreed.length,
    <AgreedList entries={lanes.agreed} tools={tools} />,
  );
  const record = (
    <MeetingRecord
      key="record"
      view={view}
      lanes={lanes}
      tools={tools}
      open={recordOpen}
      onOpen={setRecordOpen}
    />
  );
  const list = 'flex min-w-0 flex-col gap-4 overflow-y-auto overscroll-contain scroll-py-3';
  const lane = 'min-h-0 rounded-xl bg-hover px-1.5 pt-2.5 pb-1.5';
  const copy = () => navigator.clipboard.writeText(decidedText(lanes, word)).catch(() => {});

  return (
    <section
      ref={root}
      aria-labelledby={headingId}
      data-decision-panel={layout}
      hidden={!shown}
      className={cn(
        'min-h-0 min-w-0 flex-col bg-(--chat-floor) text-body',
        shown ? 'flex' : 'hidden',
        layout === 'beside' && 'w-98 shrink-0 border-l border-border-subtle',
        wide && 'order-first flex-1',
        layout === 'over' && 'absolute inset-0 z-30',
      )}
      onKeyDown={(event) => {
        if (layout !== 'over' || event.key !== 'Escape' || event.defaultPrevented) return;
        if (root.current?.contains(event.target as Node)) onClose();
      }}
    >
      <SizeScope size="compact">
        <header className="flex h-12 shrink-0 items-center gap-2 ps-4 pe-2">
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="shrink-0 outline-none"
            style={semibold}
          >
            {t('title')}
          </h2>
          <PanelStatus
            view={view}
            name={people.nameOf(SECRETARY_ID)}
            face={people.faceOf(SECRETARY_ID)}
          />
          <span className="ms-auto flex shrink-0">
            {stageWide ? (
              <Tooltip content={t(wide ? 'narrow' : 'widen')}>
                <Button
                  variant="ghost"
                  size="icon"
                  data-panel-widen
                  aria-label={t(wide ? 'narrow' : 'widen')}
                  onClick={() => onLayout(wide ? 'beside' : 'wide')}
                >
                  {wide ? <Minimize2 /> : <Maximize2 />}
                </Button>
              </Tooltip>
            ) : null}
            <Menu>
              <MenuTrigger
                render={<Button variant="ghost" size="icon" aria-label={t('panelActions')} />}
              >
                <Ellipsis />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem disabled={minutesDisabled} onClick={onMinutes}>
                  {t('noteNow')}
                </MenuItem>
                {view.liveNotes?.available ? (
                  <MenuCheckboxItem
                    checked={!view.liveNotes.paused}
                    disabled={!tools.idle}
                    onCheckedChange={(on) => void send({ kind: 'set_live_notes', paused: !on })}
                  >
                    {t('liveNotes.label')}
                  </MenuCheckboxItem>
                ) : null}
                <MenuItem disabled={!lanes.decided} onClick={() => void copy()}>
                  {t('copyDecided')}
                </MenuItem>
              </MenuPopup>
            </Menu>
            <Tooltip content={t('close')}>
              <Button
                variant="ghost"
                size="icon"
                data-panel-close
                aria-label={t('close')}
                onClick={onClose}
              >
                <X />
              </Button>
            </Tooltip>
          </span>
        </header>
        {command.error ? (
          <p role="alert" className="px-4 pb-2 text-destructive wrap-anywhere">
            {command.error}
          </p>
        ) : null}
        {wide ? (
          <div
            key="wide"
            className={cn('grid min-h-0 flex-1 grid-cols-3 gap-2 px-3 pb-3', arrives)}
          >
            <div className={cn(list, lane)}>{decide}</div>
            <div className={cn(list, lane)}>
              {work}
              {verify}
            </div>
            <div className={cn(list, lane)}>
              {settled}
              {agreed}
              {record}
            </div>
          </div>
        ) : (
          <div key="beside" className={cn(list, 'flex-1 px-3 pt-1 pb-4', arrives)}>
            {decide}
            {work}
            {verify}
            {settled}
            {agreed}
            {lanes.empty && !handoffs.receipts.length ? (
              <p data-panel-empty className="px-1.5 text-muted-foreground">
                {t('empty')}
              </p>
            ) : null}
            {record}
          </div>
        )}
      </SizeScope>
      {onHandOff && lanes.decided + lanes.agreed.length + lanes.open > 0 ? (
        <footer className="flex shrink-0 items-center gap-2.5 border-t border-border-subtle px-3 py-2.5">
          <p className="min-w-0 flex-1 tabular-nums">
            {lanes.open ? (
              <>
                <span style={semibold}>{t('decidedCount', { count: lanes.decided })}</span>{' '}
                <span className="text-muted-foreground">
                  {t('openCount', { count: lanes.open })}
                </span>
              </>
            ) : lanes.decided ? (
              <span style={semibold}>{t('allDecided')}</span>
            ) : null}
          </p>
          <Button data-hand-off variant={lanes.open ? 'tertiary' : 'primary'} onClick={onHandOff}>
            {t('handOff')}
          </Button>
        </footer>
      ) : null}
    </section>
  );
}

const lineOf = (point: PointEntry) => `${point.topic}: ${conclusionOf(point) ?? '—'}`;

const decidedText = (lanes: MeetingLanes, word: (entry: CardEntry) => string) =>
  lanes.settled
    .flatMap((entry) => {
      if (entry.kind === 'point') return entry.chosen.length ? [lineOf(entry)] : [];
      if (entry.ruling?.disposition === 'rejected') return [];
      return [deferred(entry) ? `${word(entry)}: ${entry.card.text}` : entry.card.text];
    })
    .map((text) => `- ${text}`)
    .join('\n');

export function noting(view: MeetingView) {
  return Boolean(
    view.liveNotes?.readingRoundId ||
      view.rounds.some((round) => round.active && round.selection?.reason === 'request_minutes'),
  );
}

function PanelStatus({
  view,
  name,
  face,
}: {
  view: MeetingView;
  name: string;
  face: ReturnType<ReturnType<typeof useMeetingPeople>['faceOf']>;
}) {
  const t = useTranslations('MeetingBoard');
  const age = useSessionAge();
  const reading = view.liveNotes?.readings.at(-1);
  const minutes = view.minutes?.at(-1);
  const last = [reading, minutes]
    .flatMap((note) => (note ? [note] : []))
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const busy = noting(view);
  const status = () => {
    if (busy) return t('liveNotes.reading');
    if (last?.error) return t('liveNotes.failed');
    if (view.liveNotes?.available && view.liveNotes.paused) return t('liveNotes.paused');
    if (!last) return null;
    if ('action' in last && last.action) {
      if (last.action === 'skip' || last.action === 'defer') return t(`liveNotes.${last.action}`);
      if (!last.cardIds.length) return t('liveNotes.noNewCards');
      return t('liveNotes.added', { count: last.cardIds.length, age: age(last.createdAt) });
    }
    return t('liveNotes.at', { age: age(last.createdAt) });
  };
  const words = status();
  return words ? (
    <span
      data-panel-status
      className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"
    >
      <AgentAvatar name={name} face={face} size={18} pose={busy ? 'running' : undefined} round />
      <span
        role="status"
        title={busy ? undefined : words}
        className={cn('truncate', busy && 'shimmer-text')}
      >
        {words}
      </span>
    </span>
  ) : null;
}

function MeetingRecord({
  view,
  lanes,
  tools,
  open,
  onOpen,
}: {
  view: MeetingView;
  lanes: MeetingLanes;
  tools: PanelTools;
  open: boolean;
  onOpen(open: boolean): void;
}) {
  const t = useTranslations('MeetingBoard');
  const answer = useTranslations('MeetingsDecisions');
  const { record } = lanes;
  const { nameOf, faceOf } = tools.people;
  const silent = view.rounds.flatMap((round) =>
    round.answers
      .filter((item) => item.participantId !== SECRETARY_ID && NO_ANSWER.has(item.status))
      .map((item) => ({ roundId: round.roundId, ...item })),
  );
  const unread = view.minutes?.at(-1)?.error ?? null;
  if (!record.count && !unread && (lanes.empty || !silent.length)) return null;
  return (
    <details
      data-meeting-record
      open={open}
      onToggle={(event) => onOpen(event.currentTarget.open)}
      className="min-w-0 px-1.5"
    >
      <summary className="text-caption text-muted-foreground">
        {t('record.title')}
        {record.count ? ` ${record.count}` : ''}
      </summary>
      <div className="-mx-1.5 mt-2 flex min-w-0 flex-col gap-4">
        {record.issues.length ? (
          <section className="flex min-w-0 flex-col gap-1.5">
            <SectionLabel>{t('record.issues')}</SectionLabel>
            <RecordCards cards={record.issues} tools={tools} />
          </section>
        ) : null}
        {record.speakers.map(({ participantId, cards }) => (
          <section key={participantId ?? ''} className="flex min-w-0 flex-col gap-1.5">
            {participantId ? (
              <AgentIdentity
                name={nameOf(participantId)}
                face={faceOf(participantId)}
                avatarSize={20}
              />
            ) : (
              <SectionLabel>{t('record.unattributed')}</SectionLabel>
            )}
            <RecordCards cards={cards} tools={tools} />
          </section>
        ))}
        {silent.length ? (
          <section data-record-silent className="flex min-w-0 flex-col gap-1">
            <SectionLabel>{t('record.nonresponse')}</SectionLabel>
            <ul className="list-outside list-disc pl-5">
              {silent.map((item) => (
                <li key={`${item.roundId}:${item.participantId}`} className="wrap-anywhere">
                  {nameOf(item.participantId)} · {answer(`answer.${item.status}`)}
                  {item.detail ? <MeetingDiagnostics text={item.detail} /> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {unread ? (
          <div role="note" className="text-destructive wrap-anywhere">
            {t('record.invalidMinutes')}
            <MeetingDiagnostics text={unread} />
          </div>
        ) : null}
      </div>
    </details>
  );
}
