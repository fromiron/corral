import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { type KeyboardEvent, type ReactElement, type ReactNode, useId, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { useControllable } from '../hooks/use-controllable.ts';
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
import { Popover, PopoverPopup, PopoverTrigger } from './ui/popover.tsx';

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
  /** One action after the words: View, Retry, Review failed steps (a link, `render`). */
  action?: {
    label: string;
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
  /** Null while there is nothing to say: the bar takes no place. */
  line: ActivityBarLine | null;
  /** The right end: the run's own control, such as Resume. */
  end?: ReactNode;
  roles?: ActivityBarRole[];
  /** The work plan's Todo: the one place the plan is read. */
  plan?: ReactNode;
  /** Announcements of state changes, from the host's live regions. */
  announcements?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  floating?: boolean;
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
 * change say nothing any more: they carry no state name.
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
          className="min-w-0 truncate transition-none"
        >
          <span className={cn('transition-none', line.shimmer && 'shimmer-text')}>{line.text}</span>
        </span>
      ) : null}
    </>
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
  end,
  roles = [],
  plan,
  announcements,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  floating = false,
  className,
}: ActivityBarProps) {
  const t = useTranslations('Activity');
  const reduce = useReducedMotion() ?? false;
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [openState, setOpen] = useControllable(openProp, defaultOpen, onOpenChange);
  const foldable = Boolean(line && (roles.length || plan));
  const open = foldable && openState;
  const partsOnly = Boolean(line && !line.glyph && !line.state && !line.text && line.parts);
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
    if (panel.current?.contains(document.activeElement)) toggle.current?.focus();
    setOpen(false);
  };
  const words = line ? [line.state?.text, line.text].filter(Boolean).join(' · ') : '';
  const toggleButton = (
    <button
      ref={toggle}
      type="button"
      data-activity-toggle=""
      aria-label={t('details')}
      {...(floating
        ? {}
        : {
            'aria-expanded': open,
            'aria-controls': panelId,
            onClick: () => setOpen(!open),
          })}
      className={cn(
        'grid size-6 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground after:absolute after:inset-0 after:rounded-[inherit] hover:text-foreground',
        focusRing,
      )}
    >
      <DisclosureChevron open={!open} size={13} className="text-current" />
    </button>
  );
  const details = (
    <section
      ref={panel}
      aria-label={t('details')}
      className="flex max-h-[min(24rem,45dvh)] flex-col gap-3 overflow-y-auto overscroll-contain px-3 pt-2.5 pb-3"
    >
      {roles.length ? <RoleList roles={roles} /> : null}
      {plan}
    </section>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: the run's status line and its controls, named as one group; not a form's fieldset.
    <div
      role="group"
      aria-label={t('bar')}
      data-activity-bar=""
      data-state={line?.glyph ?? 'none'}
      data-tone={line?.tone}
      className={cn('flex min-w-0 flex-col-reverse', className)}
      onKeyDown={onKeyDown}
    >
      {/* The line comes first in the document, so focus reaches it before the panel it opens
          above itself. */}
      {line || end ? (
        <div
          ref={row}
          data-activity-line=""
          className="group/activity relative flex h-8 min-w-0 items-center gap-2 px-3 transition-none"
        >
          {line ? (
            <span
              className={cn(
                'flex min-w-0 flex-1 items-center gap-1.5 text-ui transition-none',
                line.warning ? 'text-warning' : 'text-foreground',
              )}
            >
              {partsOnly ? null : <Mark glyph={line.glyph} tone={line.tone} />}
              {/* The words crossfade when they change, and swap at once with reduced motion;
                  the clock and counts tick in place. */}
              <span
                hidden={partsOnly}
                className="relative flex min-w-0 items-center overflow-hidden transition-none"
              >
                {reduce ? (
                  <span key={words} className="flex min-w-0 items-center gap-1.5 transition-none">
                    <LineWords line={line} />
                  </span>
                ) : (
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={words}
                      className="flex min-w-0 items-center gap-1.5 transition-none"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0, transition: spring.moderate }}
                      exit={{ opacity: 0, y: -6, transition: spring.moderate.exit }}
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
          ) : null}
          {line?.action ? (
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
          {end ? (
            <span className="relative z-10 ml-auto flex shrink-0 items-center">{end}</span>
          ) : null}
          {foldable ? (
            // The whole line is the toggle's hit area; what sits on it stays above.
            floating ? (
              <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger render={toggleButton} />
                <PopoverPopup side="top" anchor={row} width="md" padding="none">
                  {details}
                </PopoverPopup>
              </Popover>
            ) : (
              toggleButton
            )
          ) : null}
        </div>
      ) : null}
      {floating ? null : (
        <Collapse id={panelId} open={open} hideWhenClosed>
          {details}
        </Collapse>
      )}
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
