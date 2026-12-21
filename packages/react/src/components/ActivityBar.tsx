import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useControllable } from '../hooks/use-controllable.ts';
import { TriangleAlert } from '../icons.ts';
import { fontWeights } from '../lib/font-weight.ts';
import { spring } from '../lib/springs.ts';
import type { PresenceTone } from '../run/presence.ts';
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
  action?: {
    label: string;
    compactLabel?: string;
    onClick?: () => void;
    render?: ReactElement;
    disabled?: boolean;
  };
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
  onShow?: () => void;
}

export interface ActivityBarProps {
  /** Null while the session has no run: the bar says nothing, at its one height if `keepLine`. */
  line: ActivityBarLine | null;
  queue?:
    | {
        label: string;
        summary: ReactNode;
        actions: ReactNode;
        details: ReactNode;
      }
    | undefined;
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
  line: activity,
  queue,
  leading,
  response,
  showActivity = false,
  keepLine = true,
  end,
  roles = [],
  plan,
  context,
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
  const toggleId = useId();
  const focusWithin = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [openState, setOpen] = useControllable(openProp, defaultOpen, onOpenChange);
  const line: ActivityBarLine | null =
    activity ?? (queue ? { glyph: null, tone: 'neutral' } : null);
  const foldable = Boolean(queue || (line && (response || roles.length || plan || context)));
  const hasWords = !!(line?.state || line?.text || line?.parts || line?.startedAt);
  const compactWarning = queue?.actions && line?.warning ? line.action?.compactLabel : null;
  const open = foldable && openState;
  const partsOnly = Boolean(line && !line.glyph && !line.state && !line.text && line.parts);
  const panelShown = open;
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
      !(event.target instanceof Node && event.currentTarget.contains(event.target)) ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.key !== 'Escape' ||
      !open
    )
      return;
    event.preventDefault();
    if (queue || panel.current?.contains(document.activeElement)) back();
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
      onFocusCapture={() => {
        focusWithin.current = true;
      }}
      onBlurCapture={(event) => {
        focusWithin.current = false;
        if (
          queue &&
          open &&
          !response &&
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          queueMicrotask(() => {
            if (!focusWithin.current) setOpen(false);
          });
        }
      }}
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
              : 'h-0',
          (response || queue) && '@max-sm/composer-surface:gap-1 @max-sm/composer-surface:px-1',
        )}
      >
        {leading ? <span className="relative z-10 shrink-0">{leading}</span> : null}
        {line ? (
          <>
            <span
              className={cn(
                'flex min-w-0 items-center gap-1.5 text-ui transition-none',
                queue && !hasWords ? (line.glyph ? 'shrink-0' : 'hidden') : 'flex-1',
                line.warning ? 'text-warning' : 'text-foreground',
                compactWarning && '@max-sm/composer-surface:sr-only',
              )}
            >
              {partsOnly ? null : <Mark glyph={line.glyph} tone={line.tone} />}
              {/* The words crossfade when they change, and swap at once with reduced motion;
                  the clock and counts tick in place. */}
              <span
                hidden={partsOnly || (!!queue && !line.state && !line.text)}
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
                className={cn(
                  'relative z-10 shrink-0',
                  compactWarning &&
                    '@max-sm/composer-surface:me-auto @max-sm/composer-surface:px-2',
                )}
                disabled={line.action.disabled}
                onClick={line.action.onClick}
                {...(line.action.render ? { render: line.action.render } : {})}
              >
                {compactWarning ? (
                  <>
                    <span className="hidden @sm/composer-surface:inline">{line.action.label}</span>
                    <span className="inline-flex items-center gap-1 @sm/composer-surface:hidden">
                      <TriangleAlert aria-hidden className="size-3.5 text-warning" />
                      {compactWarning}
                    </span>
                  </>
                ) : (
                  line.action.label
                )}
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
            {queue ? (
              <label
                htmlFor={toggleId}
                className={cn(
                  'relative z-10 flex min-w-0 cursor-pointer items-center gap-1.5 text-ui',
                  hasWords ? 'max-w-1/2 min-w-7' : 'flex-1',
                )}
                data-slot="queue-preview"
              >
                {queue.summary}
              </label>
            ) : null}
            {queue?.actions ? (
              <div className="relative z-10 flex shrink-0 items-center">{queue.actions}</div>
            ) : null}
            {end ? <span className="relative z-10 flex shrink-0 items-center">{end}</span> : null}
            {foldable ? (
              // The whole line is the toggle's hit area; what sits on it stays above.
              <button
                ref={toggle}
                id={toggleId}
                type="button"
                data-activity-toggle=""
                data-slot={queue ? 'queue-summary' : undefined}
                aria-expanded={open}
                aria-controls={panelId}
                aria-label={[response ? sessions('neededNow') : t('details'), queue?.label]
                  .filter(Boolean)
                  .join(' · ')}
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
          {open ? queue?.details : null}
          {!response || showActivity ? (
            <>
              {roles.length ? <RoleList roles={roles} /> : null}
              {plan}
              {context}
            </>
          ) : null}
        </section>
      </Collapse>
      {announcements}
    </div>
  );
}

function RoleList({ roles }: { roles: ActivityBarRole[] }) {
  const t = useTranslations('Activity');
  const shows = roles.some((role) => role.onShow);
  const columns = shows ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)]';
  return (
    <div className="@container/roles">
      <ul aria-label={t('roles')} className={cn('grid gap-x-2 gap-y-0.5', columns)}>
        {roles.map((role) => (
          <RoleRow key={role.id} role={role} shows={shows} />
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

function RoleRow({ role, shows }: { role: ActivityBarRole; shows: boolean }) {
  const t = useTranslations('Activity');
  const place = role.place && role.name.endsWith(role.place) ? role.place : null;
  return (
    <li
      data-activity-role={role.id}
      className="col-span-full grid min-h-8 grid-cols-subgrid items-center text-ui"
    >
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
    </li>
  );
}
