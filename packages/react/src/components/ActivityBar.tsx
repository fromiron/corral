import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useControllable } from '../hooks/use-controllable.ts';
import { Check, Pause, Play, Square } from '../icons.ts';
import { fontWeights } from '../lib/font-weight.ts';
import { spring } from '../lib/springs.ts';
import type { PresenceTone } from '../run/presence.ts';
import { chipClass } from './chip.ts';
import {
  type AgentStatus,
  AgentStatusIcon,
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  formatClock,
  MetaDot,
  useNow,
} from './index.ts';
import { TermHint } from './TermHint.tsx';

// The composer's one line about the run (features/composer-flow.md "활동 바"): a mark, one line
// of words and the context at its right end, folding out upward into the roles, the plan, the
// context and the run controls. It takes everything it shows as props; the host decides what the
// line says and which state names are already on screen.

/** What a state's words speak of (features/presence.md "한 화면에 한 번"). */
export type ActivityTarget = `run:${string}` | `execution:${string}`;

export interface ActivityState {
  text: string;
  target: ActivityTarget;
}

export interface ActivityBarLine {
  /** The kit mark; null draws none. */
  glyph: AgentStatus | null;
  tone: PresenceTone;
  /** The state's name in words. The host leaves it out where a row on screen already says it. */
  state?: ActivityState;
  /** The line's words: what waits, or a role's activity. They give way first. */
  text?: string;
  shimmer?: boolean;
  /** After the words: the plan count and step, the change summary. Each part says what of it may shrink or leave. */
  parts?: ReactNode;
  /** Elapsed clock (ms epoch); never announced. */
  startedAt?: number;
  endedAt?: number;
  /** The line speaks of something that went wrong. */
  warning?: boolean;
  /**
   * One waiting approval, decided on the line by its buttons; `action` (View) opens its card.
   * The buttons show only while `text` is on the line whole beside them: cut, the line offers View
   * alone.
   */
  approval?: {
    /** All of what it allows: the buttons' names for assistive technology. */
    subject: string;
    approveLabel: string;
    denyLabel: string;
    onApprove: () => void;
    onDeny: () => void;
    disabled?: boolean;
  };
  /** One action after the words: View, Retry, Review failed steps (a link, `render`). */
  action?: { label: string; onClick?: () => void; render?: ReactElement; disabled?: boolean };
}

export interface ActivityBarRole {
  id: string;
  /** The whole name: the tooltip and the buttons' accessible names. */
  name: string;
  /**
   * The end of `name` that tells it from another open execution of the same role (its task, or
   * " · #2", as the send menu says it); both shorten, neither below its first few letters.
   */
  place?: string;
  glyph: AgentStatus | null;
  tone: PresenceTone;
  /** None for a state that has no words: the row says only the name. */
  state?: ActivityState;
  /** The state in words; false where its row on screen says it (the name stays for AT). */
  stateShown: boolean;
  /**
   * The role works: its spinning mark says so, and the row writes no state word (the name stays
   * for AT). Any other state (waiting, pausing, stopping) is written.
   */
  working?: boolean;
  activity?: string;
  startedAt?: number;
  endedAt?: number;
  /** The join target: what an instruction goes to. */
  target: boolean;
  onShow?: () => void;
  onJoin?: () => void;
  end?: ReactNode;
}

export interface ActivityBarControls {
  paused: boolean;
  disabled?: boolean;
  /** Stop alone; `disabled` when not given. A pausing run can still be stopped. */
  stopDisabled?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onStop?: () => void;
  /** Read with the controls: which run they act on. */
  note?: ReactNode;
}

export interface ActivityBarProps {
  /** Null while the session has no run: the bar says nothing, at its one height if `keepLine`. */
  line: ActivityBarLine | null;
  leading?: ReactNode;
  response?: ReactNode;
  showActivity?: boolean;
  keepLine?: boolean;
  /** The right end: the context pill and the Overview opener. */
  end?: ReactNode;
  roles?: ActivityBarRole[];
  /** The work plan's Todo: the one place the plan is read. */
  plan?: ReactNode;
  /** Context detail and compaction. */
  context?: ReactNode;
  controls?: ActivityBarControls;
  /** Announcements of state changes, from the host's live regions. */
  announcements?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Whether the line's decision buttons are on it now: they come and go with the words' room. */
  onDecisionsChange?: (shown: boolean) => void;
  className?: string;
}

const TONE: Record<PresenceTone, string> = {
  neutral: 'var(--muted-foreground)',
  active: 'var(--emphasis)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  danger: 'var(--destructive)',
};

function Mark({ glyph, tone }: { glyph: AgentStatus | null; tone: PresenceTone }) {
  // The slot keeps its size without a mark, so the words never shift with the state.
  return (
    <span className="inline-flex size-3.5 shrink-0 items-center justify-center" aria-hidden>
      {glyph ? (
        <span className="inline-flex" style={{ color: TONE[tone] }}>
          <AgentStatusIcon status={glyph} size={14} colored={false} />
        </span>
      ) : null}
    </span>
  );
}

function Clock({
  startedAt,
  endedAt,
  className,
}: {
  startedAt?: number;
  endedAt?: number;
  className?: string;
}) {
  const ticking = startedAt !== undefined && endedAt === undefined;
  const now = useNow(500, ticking);
  if (startedAt === undefined) return null;
  return (
    <span
      aria-hidden
      className={cn(
        'shrink-0 font-mono text-caption tabular-nums text-muted-foreground',
        className,
      )}
    >
      {formatClock(Math.max(0, (endedAt ?? now) - startedAt))}
    </span>
  );
}

/**
 * The line's words: the state where no row says it, then what it does. Words fading out after a
 * change say nothing any more: they carry no state name and are not measured.
 */
function LineWords({ line }: { line: ActivityBarLine }) {
  const present = useIsPresent();
  return (
    <>
      {line.state ? <StateWords state={line.state} said={present} /> : null}
      {line.state && line.text ? <MetaDot /> : null}
      {line.text ? (
        // Cut at its end; the whole of it is on the card the line's View goes to.
        <span
          data-activity-text={present ? '' : undefined}
          className={cn('min-w-0 truncate transition-none', line.approval && 'flex-1')}
        >
          <span className={cn('transition-none', line.shimmer && 'shimmer-text')}>{line.text}</span>
        </span>
      ) : null}
    </>
  );
}

/**
 * How much room past fitting the hidden buttons need to come back: more than the layout's
 * rounding of fractional widths (half a pixel), so the room they leave once back never cuts the
 * words again and the buttons do not flicker at the edge.
 */
const SPARE = 1;

/**
 * Whether the line's words are whole beside its decision buttons. Shown, the words must fit the
 * room they have; hidden, the room less the buttons they would bring back, with a pixel to spare.
 * Judged with the buttons in place either way, so they never come and go with their own width.
 */
export function decisionsFit({
  shown,
  room,
  words,
  buttons,
  gap,
}: {
  /** The buttons are on the line now. */
  shown: boolean;
  /** The words' box width. */
  room: number;
  /** The words' whole width. */
  words: number;
  /** The decision buttons' width. */
  buttons: number;
  /** The space between the line's parts. */
  gap: number;
}) {
  // Room is never less than none: words of no width (nothing laid out) are never cut.
  return words <= (shown ? room : Math.max(0, room - buttons - gap - SPARE));
}

/**
 * The line says nothing besides its mark: no state words, words, parts, clock, action, decision
 * or warning. Open, such a line holds the Reins controls (features/composer-flow.md "활동 바").
 */
export function lineSaysNothing(line: ActivityBarLine) {
  return (
    !line.state &&
    !line.text &&
    !line.parts &&
    line.startedAt === undefined &&
    !line.action &&
    !line.approval &&
    !line.warning
  );
}

function StateWords({ state, said = true }: { state: ActivityState; said?: boolean }) {
  return (
    <span
      data-presence-label={said ? state.target : undefined}
      className="shrink-0 whitespace-nowrap transition-none"
    >
      {state.text}
    </span>
  );
}

export function ActivityBar({
  line,
  leading,
  response,
  showActivity = false,
  keepLine = true,
  end,
  roles = [],
  plan,
  context,
  controls,
  announcements,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  onDecisionsChange,
  className,
}: ActivityBarProps) {
  const t = useTranslations('Activity');
  const sessions = useTranslations('Sessions');
  const reduce = useReducedMotion() ?? false;
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [openState, setOpen] = useControllable(openProp, defaultOpen, onOpenChange);
  const foldable = Boolean(line && (response || roles.length || plan || context || controls));
  const open = foldable && openState;
  // Open with a line that says nothing, the Reins controls stand on the line; the panel keeps no
  // row of its own for them, and folds out only for what else it has.
  const onLine = Boolean(open && controls && line && lineSaysNothing(line));
  const partsOnly = Boolean(line && !line.glyph && !line.state && !line.text && line.parts);
  const panelShown =
    open && Boolean(response || roles.length || plan || context || (controls && !onLine));
  // The Reins control the focus was on as the controls changed place: their new place gives it
  // back, or the toggle takes it when they went with the panel or that control cannot take it.
  const reinsFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (reinsFocus.current === null) return;
    reinsFocus.current = null;
    toggle.current?.focus();
  });
  const back = () => toggle.current?.focus();
  const row = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const approval = line?.approval;
  const decisionKey = approval
    ? [line?.text, approval.denyLabel, approval.approveLabel].join('\n')
    : null;
  // The decision buttons, while the words say in full what they decide.
  const [fits, setFits] = useState(false);
  const judge = useCallback(() => {
    const words = [...(row.current?.querySelectorAll<HTMLElement>('[data-activity-text]') ?? [])]
      .filter((element) => element.textContent === line?.text)
      .at(-1);
    if (!decisionKey || !words || !row.current) {
      setFits(false);
      return;
    }
    // In the same fractional pixels as the words and their box.
    const buttons = measure.current?.getBoundingClientRect().width ?? 0;
    const gap = Number.parseFloat(getComputedStyle(row.current).columnGap) || 0;
    // The words' own width, from the run of text inside the box that cuts them.
    const whole = words.firstElementChild?.getBoundingClientRect().width ?? 0;
    const room = words.getBoundingClientRect().width;
    setFits((shown) => decisionsFit({ shown, room, words: whole, buttons, gap }));
  }, [decisionKey, line?.text]);
  const watching = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    judge();
    const element = row.current;
    if (!decisionKey || !element || typeof ResizeObserver === 'undefined') return;
    // Again whenever the width changes.
    const observer = new ResizeObserver(() => judge());
    observer.observe(element);
    watching.current = observer;
    return () => {
      observer.disconnect();
      watching.current = null;
    };
  }, [decisionKey, judge]);
  // And whenever the words' box or the words in it change size with the row's width the same: a
  // word coming in beside them, a font swapping in, a style that settles a frame late (reduced
  // motion's near-zero transitions). Each new box is watched as it comes.
  useLayoutEffect(() => {
    const observer = watching.current;
    if (!observer) return;
    for (const words of row.current?.querySelectorAll('[data-activity-text]') ?? []) {
      observer.observe(words);
      if (words.firstElementChild) observer.observe(words.firstElementChild);
    }
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.key !== 'Escape' ||
      !open
    )
      return;
    event.preventDefault();
    if (panel.current?.contains(document.activeElement)) back();
    setOpen(false);
  };
  const words = line ? [line.state?.text, line.text].filter(Boolean).join(' · ') : '';
  // New words are pressable only once they are fully in: until then a press meant for what was
  // there does not decide what came.
  const [entered, setEntered] = useState(words);
  const current = useRef(words);
  current.current = words;
  // Should the animation never report its end (a hidden tab), the words count as in after it.
  useEffect(() => {
    if (entered === words) return;
    const timer = setTimeout(() => setEntered(words), 1000);
    return () => clearTimeout(timer);
  }, [entered, words]);
  const settled = reduce || entered === words;
  const decide = Boolean(approval && fits);
  // Told before the page is drawn, so a host that holds new buttons holds them from their first
  // frame.
  const told = useRef(onDecisionsChange);
  told.current = onDecisionsChange;
  useLayoutEffect(() => told.current?.(decide), [decide]);
  // A key held down repeats: its repeats press nothing on the bar, neither the button it went
  // down on nor the one the focus moves to after it.
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      (event.target instanceof HTMLElement &&
        event.target.matches('input, textarea, [contenteditable]'))
    )
      return;
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: the run's status line and its controls, named as one group; not a form's fieldset.
    <div
      role="group"
      aria-label={t('bar')}
      data-activity-bar=""
      data-state={line?.glyph ?? 'none'}
      data-tone={line?.tone}
      className={cn('flex min-w-0', response ? 'flex-col' : 'flex-col-reverse', className)}
      onKeyDown={onKeyDown}
      onKeyDownCapture={onKeyDownCapture}
    >
      {/* The line comes first in the document, so focus reaches it before the panel it opens
          above itself. One height, whatever it says. The line and its words' boxes never
          transition: reduced motion gives every property a near-zero transition, which lands a
          changed box a frame late, and the buttons judged on it would leave View alone for a
          frame. */}
      <div
        ref={row}
        className={cn(
          'group/activity relative flex min-w-0 items-center gap-2 px-3 transition-none',
          leading || response
            ? 'h-10 @sm/composer-surface:h-9.5'
            : keepLine || line || end
              ? 'h-8'
              : 'h-2',
          response && '@max-sm/composer-surface:gap-1 @max-sm/composer-surface:px-1',
        )}
      >
        {leading ? <span className="relative z-10 shrink-0">{leading}</span> : null}
        {line ? (
          <>
            {onLine && controls ? (
              <Controls controls={controls} onLine take focus={reinsFocus} />
            ) : null}
            {/* Holding the Reins controls, the line draws neither its mark nor its words; the
                words' place stays, so words that come in cross in as they always do. */}
            <span
              className={cn(
                'flex min-w-0 flex-1 items-center gap-1.5 text-ui transition-none',
                line.warning ? 'text-warning' : 'text-foreground',
                onLine && 'hidden',
              )}
            >
              {onLine || partsOnly ? null : <Mark glyph={line.glyph} tone={line.tone} />}
              {/* The words crossfade when they change, and swap at once with reduced motion;
                  the clock and counts tick in place. */}
              <span
                hidden={partsOnly}
                className={cn(
                  'relative flex min-w-0 items-center overflow-hidden transition-none',
                  // With decisions, the words take the room left, so it can be measured.
                  approval && 'flex-1',
                )}
              >
                {reduce ? (
                  <span
                    key={words}
                    className={cn(
                      'flex min-w-0 items-center gap-1.5 transition-none',
                      approval && 'flex-1',
                    )}
                  >
                    <LineWords line={line} />
                  </span>
                ) : (
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={words}
                      className={cn(
                        'flex min-w-0 items-center gap-1.5 transition-none',
                        approval && 'flex-1',
                      )}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0, transition: spring.moderate }}
                      exit={{ opacity: 0, y: -6, transition: spring.moderate.exit }}
                      onAnimationComplete={() => {
                        if (current.current === words) setEntered(words);
                      }}
                    >
                      <LineWords line={line} />
                    </motion.span>
                  </AnimatePresence>
                )}
              </span>
              {line.parts ? (
                <span className="relative z-10 flex min-w-0 shrink-[0.0001] items-center gap-1.5 text-muted-foreground">
                  {line.state || line.text ? <MetaDot /> : null}
                  {line.parts}
                </span>
              ) : null}
              <Clock startedAt={line.startedAt} endedAt={line.endedAt} />
            </span>
            {line.action ? (
              <Button
                size="compact"
                variant="tertiary"
                className="relative z-10 shrink-0"
                disabled={line.action.disabled}
                onClick={line.action.onClick}
                {...(line.action.render ? { render: line.action.render } : {})}
              >
                {line.action.label}
              </Button>
            ) : null}
            {approval ? (
              // The buttons' width, measured where nothing sees or reaches it.
              <span
                ref={measure}
                aria-hidden
                inert
                className="pointer-events-none invisible absolute top-0 left-0 flex items-center gap-1.5 whitespace-nowrap"
              >
                <Button size="compact" variant="tertiary" tabIndex={-1}>
                  {approval.denyLabel}
                </Button>
                <Button size="compact" variant="primary" tabIndex={-1}>
                  {approval.approveLabel}
                </Button>
              </span>
            ) : null}
            {decide && line.approval ? (
              <span className="relative z-10 flex shrink-0 items-center gap-1.5">
                <Button
                  size="compact"
                  variant="tertiary"
                  disabled={line.approval.disabled || !settled}
                  aria-label={`${line.approval.denyLabel} · ${line.approval.subject}`}
                  onClick={() => {
                    line.approval?.onDeny();
                    back();
                  }}
                >
                  {line.approval.denyLabel}
                </Button>
                <Button
                  size="compact"
                  variant="primary"
                  disabled={line.approval.disabled || !settled}
                  aria-label={`${line.approval.approveLabel} · ${line.approval.subject}`}
                  onClick={() => {
                    line.approval?.onApprove();
                    back();
                  }}
                >
                  {line.approval.approveLabel}
                </Button>
              </span>
            ) : null}
            {end ? <span className="relative z-10 flex shrink-0 items-center">{end}</span> : null}
            {foldable ? (
              // The whole line is the toggle's hit area; what sits on it stays above.
              <button
                ref={toggle}
                type="button"
                data-activity-toggle=""
                aria-expanded={open}
                aria-controls={panelId}
                aria-label={response ? sessions('neededNow') : t('details')}
                onClick={() => setOpen(!open)}
                className={cn(
                  'grid size-6 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground after:absolute after:inset-0 after:rounded-[inherit] hover:text-foreground',
                  focusRing,
                )}
              >
                <DisclosureChevron open={!open} size={13} className="text-current" />
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      <Collapse id={panelId} open={panelShown} hideWhenClosed fitWhileOpen={Boolean(response)}>
        <section
          ref={panel}
          aria-label={t('details')}
          className={cn(
            'max-h-[min(24rem,45dvh)] overflow-y-auto overscroll-contain px-3 pb-3',
            (!response || showActivity) && 'flex flex-col gap-3 pt-2.5',
          )}
        >
          {response ? <div hidden={showActivity}>{response}</div> : null}
          {!response || showActivity ? (
            <>
              {roles.length ? <RoleList roles={roles} /> : null}
              {plan}
              {context}
              {controls && !onLine ? (
                <Controls controls={controls} take={open} focus={reinsFocus} />
              ) : null}
            </>
          ) : null}
        </section>
      </Collapse>
      {announcements}
    </div>
  );
}

/**
 * The roles, one row each (features/composer-flow.md "활동 바"). The rows share three columns:
 * what the role is and does, View, and the join place. Each of the last two is as wide as its
 * widest cell, so they stand at the same spot in every row, and a list where no row has one keeps
 * no column for it (a meeting, where nobody is joined). The join place is 7rem wide where there is
 * room, as wide as what it holds in a narrow panel.
 */
function RoleList({ roles }: { roles: ActivityBarRole[] }) {
  const t = useTranslations('Activity');
  const shows = roles.some((role) => role.onShow);
  const joins = roles.some((role) => role.target || role.onJoin);
  const ends = roles.some((role) => role.end);
  const columns = ends
    ? shows && joins
      ? 'grid-cols-[minmax(0,1fr)_auto_minmax(7rem,auto)_auto] @max-sm/roles:grid-cols-[minmax(0,1fr)_auto_auto_auto]'
      : shows
        ? 'grid-cols-[minmax(0,1fr)_auto_auto]'
        : joins
          ? 'grid-cols-[minmax(0,1fr)_minmax(7rem,auto)_auto] @max-sm/roles:grid-cols-[minmax(0,1fr)_auto_auto]'
          : 'grid-cols-[minmax(0,1fr)_auto]'
    : shows && joins
      ? 'grid-cols-[minmax(0,1fr)_auto_minmax(7rem,auto)] @max-sm/roles:grid-cols-[minmax(0,1fr)_auto_auto]'
      : shows
        ? 'grid-cols-[minmax(0,1fr)_auto]'
        : joins
          ? 'grid-cols-[minmax(0,1fr)_minmax(7rem,auto)] @max-sm/roles:grid-cols-[minmax(0,1fr)_auto]'
          : 'grid-cols-[minmax(0,1fr)]';
  return (
    <div className="@container/roles">
      <ul aria-label={t('roles')} className={cn('grid gap-x-2 gap-y-0.5', columns)}>
        {roles.map((role) => (
          <RoleRow key={role.id} role={role} shows={shows} joins={joins} ends={ends} />
        ))}
      </ul>
    </div>
  );
}

/**
 * A name that shortens with an ellipsis but not below its first few letters (3em, or the whole
 * name when it is shorter), so it never vanishes beside words that stay whole. The floor is an
 * invisible, zero-height copy of the text capped at 3em (generated content, so the name is in the
 * DOM once); it sets the grid's smallest width, while the visible text gives up its own.
 */
const PLACE_JOIN = ' · ';

function NameFloor({
  text,
  title,
  semibold = false,
  name = false,
}: {
  text: string;
  title?: string;
  semibold?: boolean;
  /** It is the role's whole visible name (`data-activity-name`). */
  name?: boolean;
}) {
  return (
    <span
      data-floor={text}
      data-activity-name={name ? '' : undefined}
      className="grid after:invisible after:h-0 after:max-w-[3em] after:overflow-visible after:whitespace-nowrap after:content-[attr(data-floor)]"
      style={semibold ? { fontVariationSettings: fontWeights.semibold } : undefined}
    >
      <span className="min-w-0 truncate" title={title}>
        {text}
      </span>
    </span>
  );
}

/**
 * One role's row: one line at any width. Short of room, the activity leaves first, then (in a
 * narrow panel) the clock, then the name shortens to its floor, then written state words do; the
 * place that tells same-role rows apart, View and the join place never do.
 */
function RoleRow({
  role,
  shows,
  joins,
  ends,
}: {
  role: ActivityBarRole;
  shows: boolean;
  joins: boolean;
  ends: boolean;
}) {
  const t = useTranslations('Activity');
  const place = role.place && role.name.endsWith(role.place) ? role.place : null;
  return (
    <li
      data-activity-role={role.id}
      className="col-span-full grid min-h-8 grid-cols-subgrid items-center text-ui"
    >
      {/* Nothing in the role's cell is drawn outside it, over View or the join place. */}
      <span className="flex min-w-0 items-center gap-2 overflow-hidden">
        <Mark glyph={role.glyph} tone={role.tone} />
        {/*
          After the activity has given way, the name is what shortens, down to its first few
          letters (NameFloor); then written state words shorten too. Each whole is its tooltip.
          With a place, the name never gets narrower than its floor and the place, so nothing is
          drawn over the number.
        */}
        {/* `data-activity-name`: the whole name as shown, place included. */}
        {place ? (
          <span data-activity-name="" className="flex" title={role.name}>
            <NameFloor text={role.name.slice(0, -place.length)} semibold />
            <span className="flex min-w-0 text-muted-foreground">
              <span className="shrink-0 whitespace-pre">{PLACE_JOIN}</span>
              <NameFloor text={place.slice(PLACE_JOIN.length)} />
            </span>
          </span>
        ) : (
          <NameFloor text={role.name} title={role.name} semibold name />
        )}
        {!role.state ? null : role.stateShown && !role.working ? (
          // Shortens only once the name is at its floor (its share before that is nil).
          <span
            className="min-w-0 shrink-[0.0001] truncate text-muted-foreground"
            title={role.state.text}
          >
            <StateWords state={role.state} />
          </span>
        ) : (
          <span className="sr-only">{role.state.text}</span>
        )}
        {role.activity ? (
          // Shown only with room for a few words (4rem), never as a fragment; it stays for AT.
          <span className="@container/doing min-w-0 flex-1">
            <span
              className="block truncate text-muted-foreground @max-[4rem]/doing:opacity-0"
              title={role.activity}
            >
              {role.activity}
            </span>
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <Clock startedAt={role.startedAt} endedAt={role.endedAt} className="@max-sm/roles:hidden" />
      </span>
      {shows ? (
        <span className="flex justify-end">
          {role.onShow ? (
            <Button
              size="compact"
              variant="ghost"
              aria-label={t('viewRole', { name: role.name })}
              onClick={role.onShow}
            >
              {t('view')}
            </Button>
          ) : null}
        </span>
      ) : null}
      {joins ? (
        <span data-activity-join="" className="flex justify-end">
          {role.target ? (
            <span className="flex h-7 items-center gap-1 px-2 text-caption text-muted-foreground">
              <Check aria-hidden="true" className="size-3.5" />
              {t('joinTarget')}
            </span>
          ) : role.onJoin ? (
            <Button
              size="compact"
              variant="ghost"
              aria-label={t('joinRole', { name: role.name })}
              onClick={role.onJoin}
            >
              {t('join')}
            </Button>
          ) : null}
        </span>
      ) : null}
      {ends ? (
        <span data-activity-end="" className="flex justify-end">
          {role.end}
        </span>
      ) : null}
    </li>
  );
}

/** Where the focus on one control goes when it is not there: Pause and Resume share a place. */
const REINS_FOCUS: Record<string, string[]> = {
  pause: ['[data-reins-control="pause"]', '[data-reins-control="resume"]'],
  resume: ['[data-reins-control="resume"]', '[data-reins-control="pause"]'],
  stop: ['[data-reins-control="stop"]'],
  hint: ['[data-term-hint]'],
};

/** Which of the controls an element is, to find the same one in their other place. */
const reinsControl = (element: HTMLElement) =>
  element.dataset.reinsControl ?? (element.hasAttribute('data-term-hint') ? 'hint' : '');

/** A Reins control: a small chip, no border and no fill, its icon before its words. */
function ReinsChip({
  control,
  icon: Icon,
  label,
  destructive = false,
  disabled,
  onClick,
}: {
  control: 'pause' | 'resume' | 'stop';
  icon: typeof Pause;
  label: string;
  destructive?: boolean;
  disabled?: boolean | undefined;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-reins-control={control}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        chipClass,
        // Above the line's toggle, whose hit area is the whole line.
        'relative z-10 shrink-0 whitespace-nowrap disabled:pointer-events-none disabled:opacity-50',
        destructive && 'text-destructive-foreground hover:text-destructive-foreground',
      )}
    >
      <Icon aria-hidden="true" className="size-3 shrink-0" />
      {label}
    </button>
  );
}

/**
 * The run controls, named Reins (glossary.md): the name and its explanation at the left end, the
 * controls as chips at the right end. As the panel's last row, or on the line itself when it has
 * nothing else to say (features/composer-flow.md "활동 바"). The focus on one of them as they
 * change place goes to the same one in the new place (`focus`; `take` while that place is shown).
 */
function Controls({
  controls,
  onLine = false,
  take,
  focus,
}: {
  controls: ActivityBarControls;
  onLine?: boolean;
  /** This place is shown: it takes the focus the controls had in their other place. */
  take: boolean;
  focus: RefObject<string | null>;
}) {
  const t = useTranslations('Activity');
  const terms = useTranslations('Terms');
  const nameId = useId();
  const group = useRef<HTMLElement>(null);
  const taking = useRef(take);
  // Mounted, the controls take the focus they had in their other place; leaving with the focus,
  // they say which one had it. A layout effect's cleanup runs before the leaving controls are
  // taken off the page, while the focus is still on them.
  useLayoutEffect(() => {
    const element = group.current;
    const had = focus.current;
    // The same control, or the one in its place; none that can take it (gone or disabled), and the
    // bar's toggle does. Not another control in its stead: the explanation's icon would open.
    const target =
      element && had !== null && taking.current
        ? (REINS_FOCUS[had] ?? [])
            .map((selector) => element.querySelector<HTMLElement>(`${selector}:not(:disabled)`))
            .find(Boolean)
        : undefined;
    if (target) {
      focus.current = null;
      target.focus();
    }
    return () => {
      const active = document.activeElement;
      if (element && active instanceof HTMLElement && element.contains(active))
        focus.current = reinsControl(active);
    };
  }, [focus]);
  return (
    <section
      ref={group}
      aria-labelledby={nameId}
      className={cn(
        'flex items-center justify-end gap-1.5',
        onLine ? 'min-w-0 flex-1' : 'border-t border-border/60 pt-2.5',
      )}
    >
      <span className="mr-auto flex shrink-0 items-center gap-0.5 whitespace-nowrap text-caption text-muted-foreground">
        <span id={nameId} data-reins-name="">
          {terms('reins.name')}
        </span>
        <span className="relative z-10 inline-flex">
          <TermHint term="reins" />
        </span>
      </span>
      {controls.note}
      {controls.paused ? (
        controls.onResume ? (
          <ReinsChip
            control="resume"
            icon={Play}
            label={t('resume')}
            disabled={controls.disabled}
            onClick={controls.onResume}
          />
        ) : null
      ) : controls.onPause ? (
        <ReinsChip
          control="pause"
          icon={Pause}
          label={t('pause')}
          disabled={controls.disabled}
          onClick={controls.onPause}
        />
      ) : null}
      {controls.onStop ? (
        <ReinsChip
          control="stop"
          icon={Square}
          label={t('stop')}
          destructive
          disabled={controls.stopDisabled ?? controls.disabled}
          onClick={controls.onStop}
        />
      ) : null}
    </section>
  );
}
