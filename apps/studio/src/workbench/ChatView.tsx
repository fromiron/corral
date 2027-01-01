import {
  Button,
  cn,
  focusRing,
  LiveDot,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  Tooltip,
} from '@corral/react/components';
import { ArrowDown, Undo2 } from '@corral/react/icons';
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { ConversationOutline } from './ConversationOutline.tsx';
import { CenteredEmptyContext } from './centeredEmpty.ts';
import {
  type OutlineExtra,
  type OutlineItem,
  outlineCurrent,
  outlineRow,
} from './conversationOutline.ts';
import { FileDropContext, useFileDropArea } from './fileDrop.ts';
import { READING_TOP_PAD, readingLanding } from './ported/readingLanding.ts';
import { changePreferences, preferences } from './preferences.ts';

/**
 * How much of each reply the conversation shows; a display preference kept in the page's menu
 * rather than above the messages, so the conversation starts at its first message. It is drawn
 * as the menu's own row, not through a component of its own, so the menu numbers it in its place.
 */
export function useChatDensityRow() {
  const t = useTranslations('Desktop');
  const chatDensity = useStore(preferences, (state) => state.chatDensity);
  return () => (
    <MenuSub key="chat-density">
      <MenuSubTrigger>
        {t('chatDensity')}
        <span className="ml-auto truncate pl-3 text-caption text-muted-foreground">
          {t(
            chatDensity === 'results'
              ? 'densityResults'
              : chatDensity === 'detailed'
                ? 'densityDetailed'
                : 'densityBasic',
          )}
        </span>
      </MenuSubTrigger>
      <MenuSubPopup>
        <MenuRadioGroup
          value={chatDensity}
          onValueChange={(value) => changePreferences({ chatDensity: value as typeof chatDensity })}
        >
          <MenuRadioItem value="results" closeOnClick>
            {t('densityResults')}
          </MenuRadioItem>
          <MenuRadioItem value="basic" closeOnClick>
            {t('densityBasic')}
          </MenuRadioItem>
          <MenuRadioItem value="detailed" closeOnClick>
            {t('densityDetailed')}
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuSubPopup>
    </MenuSub>
  );
}

/**
 * A wheel, touch, or key aimed at a scrollable row (a capped reply, a code block) belongs to that
 * box. The conversation only leaves the end when the person moves the conversation itself.
 */
function scrollingNested(target: EventTarget | null, timeline: HTMLElement) {
  let node = target instanceof Element ? target : null;
  while (node && node !== timeline) {
    // A box already at its top passes the upward scroll on to the conversation.
    if (node.scrollTop > 0 && node.scrollHeight - node.clientHeight > 1) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') return true;
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Home and End in a focused box that scrolls on its own (a capped reply, a sent file) move that
 * box, from either of its ends, as the arrow keys do.
 */
function ownScroller(target: EventTarget | null, timeline: HTMLElement) {
  let node = target instanceof Element ? target : null;
  while (node && node !== timeline) {
    if (node.scrollHeight - node.clientHeight > 1) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') return true;
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Whether `target` shows in the part of the timeline a focused row shows in, above the composer
 * lying over its bottom, with the conversation `scrolled` back up by that much.
 */
function inView(target: Element, timeline: HTMLElement, scrolled = 0) {
  const top = timeline.getBoundingClientRect().top;
  const bottom =
    top +
    timeline.clientHeight -
    (Number.parseFloat(getComputedStyle(timeline).scrollPaddingBottom) || 0);
  const rect = target.getBoundingClientRect();
  const from = rect.top + scrolled;
  const to = rect.bottom + scrolled;
  // Taller than the view, a target with a part in view is shown as far as it can be.
  if (to - from > bottom - top) return to > top && from < bottom;
  return from >= top - 1 && to <= bottom + 1;
}

/**
 * Marks a pointer as held until it is released anywhere, since a drag often ends outside the
 * box that was pressed.
 */
export function holdPointer(held: { current: boolean }) {
  held.current = true;
  const release = () => {
    held.current = false;
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', release, true);
  };
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
}

/**
 * The row at the top of the view, its offset on screen, where it starts in the content, and the
 * scroll position it was read at: a reader's place. Read before the list has mounted the rows
 * for a new position, no row is in view and there is no place to hold yet.
 */
function readPlace(box: HTMLElement, below = 0) {
  const top = box.getBoundingClientRect().top;
  const row = [...box.querySelectorAll<HTMLElement>('[data-chat-item]')].find(
    (item) => item.getBoundingClientRect().bottom > top + below,
  );
  if (!row?.dataset.chatItem || row.getBoundingClientRect().top >= top + box.clientHeight)
    return null;
  const offset = row.getBoundingClientRect().top - top;
  return { id: row.dataset.chatItem, offset, top: box.scrollTop, start: offset + box.scrollTop };
}

const READ_PAST = 56;

const disclosureOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest<HTMLElement>('summary, [aria-expanded]:not([aria-haspopup])')
    : null;
const disclosed = (control: HTMLElement) =>
  control.isConnected &&
  (control.parentElement instanceof HTMLDetailsElement
    ? control.parentElement.open
    : control.getAttribute('aria-expanded') === 'true');

type Departure = 'end' | { id: string; offset: number };

/** A row's height until it is measured. */
const ESTIMATED_ROW = 260;

function savedPosition(sessionId: string) {
  try {
    const raw = sessionStorage.getItem(`corral:chat-scroll:${sessionId}`);
    const stored = raw === null ? null : JSON.parse(raw);
    const top = typeof stored === 'number' ? stored : stored?.top;
    if (typeof top !== 'number' || !Number.isFinite(top) || top < 0 || stored?.follow === true)
      return null;
    const anchor = stored?.anchor;
    return {
      top,
      anchor:
        typeof anchor?.id === 'string' && Number.isFinite(anchor.offset)
          ? { id: String(anchor.id), offset: Number(anchor.offset) }
          : null,
    };
  } catch {
    return null;
  }
}

function chatPart(row: HTMLElement | undefined, part: string) {
  return [...(row?.querySelectorAll<HTMLElement>('[data-chat-part]') ?? [])].find(
    (element) => element.dataset.chatPart === part,
  );
}

const PLACE_ROW = 'corral:chat-place';
const FOLLOW_END = 'corral:chat-follow-end';
/** A row the conversation put in place. */
export interface PlacedRow {
  /** The conversation followed its end before the row was placed. */
  following: boolean;
  /** Still held where it was placed: nobody has moved the conversation since. */
  held(): boolean;
}
interface PlaceRequest {
  sessionId: string;
  id: string;
  offset: number;
  placed?: PlacedRow | null;
}
/**
 * Puts a row of a session's conversation at `offset` from the top of the timeline's view, by the
 * same path a linked message takes: the row is held there through layout until the person moves.
 * Null when the conversation shown has no such row.
 */
export function placeChatRow(sessionId: string, id: string, offset: number): PlacedRow | null {
  const request: PlaceRequest = { sessionId, id, offset, placed: null };
  window.dispatchEvent(new CustomEvent<PlaceRequest>(PLACE_ROW, { detail: request }));
  return request.placed ?? null;
}
/** The session's conversation goes to its end and follows it, as "Jump to latest" does. */
export function followChatEnd(sessionId: string) {
  window.dispatchEvent(
    new CustomEvent<{ sessionId: string }>(FOLLOW_END, { detail: { sessionId } }),
  );
}

const EDITING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="menubar"], [role="listbox"], [role="dialog"], [role="tablist"], [role="radiogroup"], [role="grid"], [role="tree"], [role="slider"], [role="spinbutton"], [role="combobox"], [role="toolbar"]';
/**
 * A key the conversation moves by: pressed on the timeline or on anything in it (a reply's words,
 * a row's button) but a text box, a menu or a dialog, whose own keys they are, or something drawn
 * elsewhere whose events only pass through the timeline.
 */
function conversationKey(target: EventTarget | null, timeline: HTMLElement) {
  if (!(target instanceof Element) || !timeline.contains(target)) return false;
  const own = target.closest(EDITING);
  return !own || !timeline.contains(own);
}
/** The keys that move a conversation. */
const MOVING_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** A session is the conversation; each child turn keeps its Corral Run/Execution identity. */
export function ChatView({
  sessionId,
  messageId,
  messagePart,
  messageOffset = 0,
  onMessagePlaced,
  children,
  items,
  composer,
  head,
  header,
  aside,
  centerEmpty = false,
  expandedHeader = false,
  sent,
  tray,
  landOn,
  outline,
  outlineExtra,
}: {
  sessionId: string;
  landOn?: string | null | undefined;
  outline?: readonly OutlineItem[] | undefined;
  outlineExtra?: OutlineExtra | undefined;
  messageId?: string | undefined;
  messagePart?: string | undefined;
  messageOffset?: number | undefined;
  onMessagePlaced?: (() => void) | undefined;
  children?: ReactNode;
  items: { id: string; content: ReactNode }[];
  /**
   * What the conversation needs from the person now: after the last item, in the scrolling
   * area, outside the list's window (composer-flow.md "지금 필요한 것").
   */
  tray?: ReactNode;
  composer: ReactNode;
  head?: ReactNode;
  header?: ReactNode;
  /** Read a long header (meeting records) without displacing the composer. */
  expandedHeader?: boolean;
  /** Increases when the person sends. Following the end starts again. */
  sent?: number;
  aside?: ReactNode;
  centerEmpty?: boolean;
}) {
  const t = useTranslations('Desktop');
  const outlineText = useTranslations('Outline');
  const centered = centerEmpty && items.length === 0 && !expandedHeader;
  const headerInFlow = !expandedHeader && !centered;
  // With a timeline in view, the composer lies over its bottom edge instead of below it.
  const floating = !centered && !expandedHeader;
  const view = useRef<HTMLDivElement>(null);
  const fileDrop = useFileDropArea();
  const surface = useRef<HTMLDivElement>(null);
  const timeline = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // Where the view last put the end in view itself; its scroll event may arrive after the turn
  // has grown again, which is not the reader leaving the end.
  const followedTop = useRef(Number.POSITIVE_INFINITY);
  /** Last observed scroll offset, including the position held for a linked row. */
  const seenTop = useRef(0);
  const leftHeight = useRef<number | null>(null);
  const restoreTop = useRef<number | null>(null);
  const restoreAnchor = useRef<{ id: string; offset: number; part?: string | undefined } | null>(
    null,
  );
  // The row a reader is on, its offset, and the scroll position it was read at.
  const readingAnchor = useRef<ReturnType<typeof readPlace>>(null);
  // A pointer is down on the scrollbar, so the next upward scroll is the person, not layout.
  const scrollbarPointer = useRef(false);
  // A pointer is down in the messages, so focus that follows is a click, not keyboard navigation.
  const contentPointer = useRef(false);
  // The conversation's offset when the last key pressed anywhere was Tab, so focus that follows
  // is the person moving it, not focus the page gives (a return to a quote) or a click. Null
  // after any other key or a press.
  const tabbedTop = useRef<number | null>(null);
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      tabbedTop.current = event.key === 'Tab' ? (timeline.current?.scrollTop ?? null) : null;
    };
    const pointed = () => {
      tabbedTop.current = null;
    };
    window.addEventListener('keydown', pressed, true);
    window.addEventListener('pointerdown', pointed, true);
    return () => {
      window.removeEventListener('keydown', pressed, true);
      window.removeEventListener('pointerdown', pointed, true);
    };
  }, []);
  const openedAtEnd = useRef<{ control: HTMLElement; opened: boolean } | null>(null);
  const touchY = useRef<number | null>(null);
  const sentSeen = useRef<number | undefined>(undefined);
  const [atEnd, setAtEnd] = useState(true);
  const endRow = useRef(items.at(-1)?.id ?? null);
  const newBelow = !atEnd && endRow.current !== null && items.at(-1)?.id !== endRow.current;
  const [focused, setFocused] = useState<string | null>(null);
  // The row that holds the focus itself (not a control inside it).
  const [selfFocused, setSelfFocused] = useState<string | null>(null);
  // Kept through the window losing the focus; let go once the focus lands anywhere else.
  useEffect(() => {
    if (selfFocused === null) return;
    const landed = (event: FocusEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('[data-chat-item]')?.getAttribute('data-chat-item') !== selfFocused)
        setSelfFocused(null);
    };
    document.addEventListener('focusin', landed);
    return () => document.removeEventListener('focusin', landed);
  }, [selfFocused]);
  // Rows' last real heights; a hidden or not yet laid out row reads 0 and keeps its last size.
  const sizes = useRef(new Map<string, number>());
  // Seed the intended window before mounting its rows. Layout then corrects their actual heights.
  const initialHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  const rows = useVirtualizer({
    count: items.length,
    getScrollElement: () => timeline.current,
    estimateSize: () => ESTIMATED_ROW,
    getItemKey: (index) => items[index]?.id ?? index,
    overscan: atEnd && !messageId ? 1 : 4,
    // Following the end is this view's own (position below); the list only places rows.
    // A hidden timeline (another view in front, the expanded records) measures 0. It keeps
    // its rows mounted at their last size instead of unmounting the conversation.
    initialRect: { width: 0, height: initialHeight },
    initialOffset: () => {
      const saved = savedPosition(sessionId);
      const id = messageId ?? saved?.anchor?.id;
      const index = id ? items.findIndex((item) => item.id === id) : -1;
      const end = Math.max(0, items.length * ESTIMATED_ROW - initialHeight);
      return Math.min(end, index >= 0 ? index * ESTIMATED_ROW : (saved?.top ?? end));
    },
    observeElementRect: (instance, notify) =>
      observeElementRect(instance, (rect) => {
        if (rect.width > 0 && rect.height > 0) notify(rect);
      }),
    measureElement: (element) => {
      const key = element.getAttribute('data-chat-item') ?? '';
      const height = element.getBoundingClientRect().height;
      if (height > 0) sizes.current.set(key, height);
      return height > 0 ? height : (sizes.current.get(key) ?? ESTIMATED_ROW);
    },
    rangeExtractor: (range) => {
      const indices = defaultRangeExtractor(range);
      const index = focused ? items.findIndex((item) => item.id === focused) : -1;
      if (index >= 0 && !indices.includes(index)) indices.push(index);
      return indices.sort((a, b) => a - b);
    },
  });
  // Rows enter and leave the window in flow, so the browser's scroll anchoring holds a reader's
  // row when one above changes size; the list correcting the offset as well would move it twice.
  rows.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  const virtual = rows.getVirtualItems();
  const last = virtual[virtual.length - 1];
  const windowed = {
    rows: virtual,
    before: virtual[0]?.start ?? 0,
    after: last ? Math.max(0, rows.getTotalSize() - last.end) : 0,
  };
  const position = useRef<() => void>(() => {});
  const outlined = Boolean(outline?.length);
  const current = useRef({ items, rows, landOn, outlined });
  current.current = { items, rows, landOn, outlined };
  const [readingRow, setReadingRow] = useState<string | null>(null);
  const [left, setLeft] = useState<{ sessionId: string; from: Departure } | null>(null);
  const departure = left?.sessionId === sessionId ? left.from : null;
  const setDeparture = (from: Departure | null) => setLeft(from && { sessionId, from });
  const focusOnPlace = useRef<string | null>(null);
  const readRow = useRef((_box: HTMLElement, _end: boolean) => {});
  readRow.current = (box, end) => {
    const { items, outlined } = current.current;
    if (!outlined) return;
    const last = end ? items.at(-1)?.id : undefined;
    setReadingRow(restoreAnchor.current?.id ?? last ?? readPlace(box, READ_PAST)?.id ?? null);
  };
  const landPending = useRef(false);
  useLayoutEffect(() => {
    const box = timeline.current;
    const body = content.current;
    if (!box || !body) return;
    const key = `corral:chat-scroll:${sessionId}`;
    const saved = savedPosition(sessionId);
    follow.current = saved === null;
    followedTop.current = Number.POSITIVE_INFINITY;
    restoreTop.current = saved?.top ?? null;
    restoreAnchor.current = saved?.anchor ?? null;
    readingAnchor.current = null;
    landPending.current = follow.current;
    position.current = () => {
      if (box.hidden) return;
      const { items, rows } = current.current;
      // A mounted row's new height reaches the list in the task that changed it, not later in
      // its resize observer. The browser's scroll anchoring for the same growth moves the offset
      // first; the list reading that scroll with the row's old height would place its window
      // too low, take the grown row out above it, and the history would shrink under the reader
      // (a run row drawn as one line until its record loads, then a reply taller than the view).
      const placed = new Map(rows.getVirtualItems().map((item) => [item.index, item.size]));
      for (const row of body.querySelectorAll<HTMLElement>('[data-chat-item]')) {
        const index = Number(row.dataset.index);
        const height = row.getBoundingClientRect().height;
        const size = placed.get(index);
        if (height > 0 && size !== undefined && height !== size) {
          sizes.current.set(row.dataset.chatItem ?? '', height);
          rows.resizeItem(index, height);
        }
      }
      const mounted = (id: string) =>
        // Only the mounted rows are looked at, so this costs the window, not the history.
        [...body.querySelectorAll<HTMLElement>('[data-chat-item]')].find(
          (row) => row.dataset.chatItem === id,
        );
      const disclosure = openedAtEnd.current;
      if (disclosure && !follow.current) {
        if (disclosed(disclosure.control)) disclosure.opened = true;
        else if (disclosure.opened && box.scrollHeight - box.scrollTop - box.clientHeight < 1) {
          openedAtEnd.current = null;
          readingAnchor.current = null;
          follow.current = true;
        }
      }
      const reading = readingAnchor.current;
      // While reading, the offset moving since the place was read is either a scroll or the
      // content above the reader changing. A scroll (a key or a wheel animating over frames, a
      // focused row scrolled into view) leaves the reader's row where it starts in the content:
      // that move stands, and the place is read again where it is now. Content above changing
      // moves where the row starts, and the offset with it only if the browser's scroll
      // anchoring held the row (a change in the list's padding stops it, and a shorter history
      // cuts the offset at its end): the row is put back where it was on screen. A scroll event
      // read before the list mounted the rows in view left no place; the rows are there now.
      // A restored offset not yet reached is not a reader's place; a restored row is held
      // by its own anchor below, ahead of any place read here.
      if (!follow.current && restoreTop.current === null) {
        const row = reading && mounted(reading.id);
        const start = row
          ? row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
          : null;
        if (
          !reading ||
          (box.scrollTop !== reading.top &&
            (start === null || Math.abs(start - reading.start) < 0.5))
        )
          readingAnchor.current = readPlace(box);
      }
      const landing = landPending.current && follow.current ? current.current.landOn : null;
      const answer = landing ? mounted(landing) : undefined;
      if (landing && answer) {
        const rect = answer.getBoundingClientRect();
        const { held } = readingLanding({
          scrollTop: box.scrollTop,
          clientHeight: box.clientHeight,
          scrollHeight: box.scrollHeight,
          rowTop: rect.top - box.getBoundingClientRect().top + box.scrollTop,
          rowHeight: rect.height,
        });
        if (held) {
          landPending.current = false;
          follow.current = false;
          restoreAnchor.current = { id: landing, offset: READING_TOP_PAD };
        }
      }
      const anchor = restoreAnchor.current ?? (!follow.current ? readingAnchor.current : null);
      if (anchor && items.some((item) => item.id === anchor.id)) {
        const item = mounted(anchor.id);
        const row =
          anchor === restoreAnchor.current && restoreAnchor.current.part
            ? chatPart(item, restoreAnchor.current.part)
            : item;
        if (row) {
          const shift =
            row.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
          // A write, even of the same offset, stops a scroll the browser is animating. A reader's
          // own scroll goes on; a restored or linked row is held until the person moves up.
          if (anchor === restoreAnchor.current || Math.abs(shift) >= 0.5) box.scrollTop += shift;
          if (anchor === restoreAnchor.current) seenTop.current = box.scrollTop;
          restoreTop.current = null;
        } else if (!item)
          rows.scrollToIndex(
            items.findIndex((item) => item.id === anchor.id),
            { align: 'start' },
          );
        if (anchor === readingAnchor.current) {
          readingAnchor.current.top = box.scrollTop;
          readingAnchor.current.start = anchor.offset + box.scrollTop;
        }
      } else if (restoreTop.current !== null) {
        box.scrollTop = restoreTop.current;
        if (box.scrollHeight - box.clientHeight >= restoreTop.current) restoreTop.current = null;
      } else if (follow.current) {
        box.scrollTop = box.scrollHeight;
        followedTop.current = box.scrollTop;
      }
      const end = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      if (end) endRow.current = current.current.items.at(-1)?.id ?? null;
      setAtEnd(end);
      readRow.current(box, end);
      const target = focusOnPlace.current;
      const row = target && restoreAnchor.current?.id === target ? mounted(target) : undefined;
      if (row) {
        focusOnPlace.current = null;
        const part = restoreAnchor.current?.part;
        const landing = (part && chatPart(row, part)) || row;
        landing.tabIndex = -1;
        landing.focus({ preventScroll: true });
      }
    };
    const remember = () => {
      if (box.hidden) return;
      try {
        if (follow.current) {
          sessionStorage.removeItem(key);
          return;
        }
        const top = box.getBoundingClientRect().top;
        const row = [...body.querySelectorAll<HTMLElement>('[data-chat-item]')].find(
          (row) => row.getBoundingClientRect().bottom > top,
        );
        sessionStorage.setItem(
          key,
          JSON.stringify({
            top: restoreTop.current ?? box.scrollTop,
            follow: false,
            anchor: row
              ? { id: row.dataset.chatItem, offset: row.getBoundingClientRect().top - top }
              : restoreAnchor.current,
          }),
        );
      } catch {
        /* Session only. */
      }
    };
    position.current();
    const observer = new ResizeObserver(() => position.current());
    observer.observe(body);
    // The dock and the widget bar change the viewport independently of transcript content.
    // The same owner restores the reader's row/offset or follows the end in both cases.
    const port = new ResizeObserver(() => position.current());
    port.observe(box);
    // A row that renders on its own (a streamed reply, a run's state) is placed in the task
    // that changed it, before the next frame, rather than one frame later by the observer.
    const grown = new MutationObserver(() => position.current());
    grown.observe(body, {
      subtree: true,
      childList: true,
      characterData: true,
      // A collapse animating its height writes its style.
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'open'],
    });
    window.addEventListener('pagehide', remember);
    return () => {
      observer.disconnect();
      port.disconnect();
      grown.disconnect();
      window.removeEventListener('pagehide', remember);
      remember();
    };
  }, [sessionId]);
  // The timeline keeps the composer's height as its bottom space. A change is applied in the
  // same task that made it (a mutation is seen before the next frame), so following the end
  // stays at the end and a reader's rows never move; resizing covers what no mutation shows.
  useLayoutEffect(() => {
    const root = view.current;
    const face = surface.current;
    const box = timeline.current;
    if (!root || !face || !box) return;
    let height = -1;
    let gutter = -1;
    const fit = () => {
      const composerHeight = face.getBoundingClientRect().height;
      const nextHeight = floating ? composerHeight : 0;
      if (!floating) root.style.setProperty('--inline-composer-h', `${composerHeight}px`);
      else root.style.removeProperty('--inline-composer-h');
      const nextGutter = floating ? box.offsetWidth - box.clientWidth : 0;
      if (nextGutter !== gutter) {
        gutter = nextGutter;
        root.style.setProperty('--timeline-gutter', `${nextGutter}px`);
      }
      if (nextHeight === height) return;
      height = nextHeight;
      root.style.setProperty('--composer-h', `${nextHeight}px`);
      position.current();
    };
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(face);
    const mutated = new MutationObserver(fit);
    mutated.observe(face, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    return () => {
      resized.disconnect();
      mutated.disconnect();
    };
  }, [floating]);
  const followEnd = () => {
    landPending.current = false;
    restoreTop.current = null;
    restoreAnchor.current = null;
    readingAnchor.current = null;
    scrollbarPointer.current = false;
    follow.current = true;
    followedTop.current = Number.POSITIVE_INFINITY;
    setLeft(null);
    position.current();
  };
  // followEnd only writes refs. Listing it would rerun this on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refs only
  useLayoutEffect(() => {
    if (sent === undefined) return;
    // The first value is the mount, including a restored reading position. Only a later send
    // starts following again.
    if (sentSeen.current === undefined) {
      sentSeen.current = sent;
      return;
    }
    if (sentSeen.current === sent) return;
    sentSeen.current = sent;
    followEnd();
  }, [sent]);
  /** A linked row held at `offset` from the top of the view until the person moves. */
  const place = useRef<
    (id: string, offset: number, part?: string, focus?: boolean) => PlacedRow | null
  >(() => null);
  place.current = (id, offset, part, focus = false) => {
    if (!items.some((item) => item.id === id)) return null;
    setLeft(null);
    focusOnPlace.current = focus ? id : null;
    const following = follow.current;
    landPending.current = false;
    // Held rather than followed: focus coming to the row is not the person leaving the end.
    follow.current = false;
    const anchor = { id, offset, part };
    // The hold takes the place of a restored offset still waiting; a row out of the window is
    // brought in by the hold itself.
    restoreAnchor.current = anchor;
    position.current();
    return { following, held: () => restoreAnchor.current === anchor };
  };
  const jump = (id: string) => {
    const box = timeline.current;
    const item = outline?.find((item) => item.id === id);
    const row = item && outlineRow(item);
    if (!box || !row) return;
    const from = departure ?? (follow.current ? 'end' : readPlace(box));
    if (!place.current(row, READING_TOP_PAD, item.part, true)) return;
    setDeparture(from === null || from === 'end' ? from : { id: from.id, offset: from.offset });
  };
  const back =
    departure && departure !== 'end' && items.some((item) => item.id === departure.id)
      ? departure
      : null;
  // While a linked row waits to join, a key or a pointer the person presses means they went on
  // elsewhere: the row then does not take the focus. Focus the app moves by itself does not count
  // (features/session-panel.md 접근성).
  const waiting = useRef<{
    key: string;
    placed: PlacedRow | null;
    pressed: boolean;
    focused: boolean;
  } | null>(null);
  // A linked row may join the items later; `place` reads the current items and list itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rerun when the items or list change
  useLayoutEffect(() => {
    const key = messageId ? JSON.stringify([sessionId, messageId, messagePart]) : undefined;
    const previous = waiting.current;
    if (previous?.key !== key) {
      if (!previous?.focused && previous?.placed?.held()) restoreAnchor.current = null;
      waiting.current = key ? { key, placed: null, pressed: false, focused: false } : null;
    }
    const wait = waiting.current;
    if (!messageId || !wait || wait.focused) return;
    wait.placed ??= place.current(messageId, messageOffset, messagePart);
    if (wait.pressed) return;

    let stopped = false;
    let observer: MutationObserver | undefined;
    const stop = () => {
      stopped = true;
      observer?.disconnect();
      window.removeEventListener('keydown', press, true);
      window.removeEventListener('pointerdown', press, true);
    };
    const press = (event: Event) => {
      if (event instanceof KeyboardEvent && event.repeat) return;
      wait.pressed = true;
      stop();
    };
    const focus = () => {
      if (stopped) return false;
      const row = [
        ...(content.current?.querySelectorAll<HTMLElement>('[data-chat-item]') ?? []),
      ].find((element) => element.dataset.chatItem === messageId);
      const target = messagePart
        ? chatPart(row, messagePart)?.querySelector<HTMLElement>('[data-delegation-focus]')
        : row;
      if (!target?.isConnected) return false;
      if (messagePart) position.current();
      target.focus({ preventScroll: true });
      if (stopped || target.ownerDocument.activeElement !== target) return false;
      wait.focused = true;
      stop();
      onMessagePlaced?.();
      return true;
    };
    window.addEventListener('keydown', press, true);
    window.addEventListener('pointerdown', press, true);
    if (wait.placed && !focus() && !stopped && content.current) {
      observer = new MutationObserver(focus);
      observer.observe(content.current, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'inert', 'disabled', 'tabindex'],
      });
    }
    return stop;
  }, [sessionId, messageId, messagePart, messageOffset, onMessagePlaced, items, rows]);
  // followEnd only writes refs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refs only
  useEffect(() => {
    const placeRow = (event: Event) => {
      const request = (event as CustomEvent<PlaceRequest>).detail;
      if (request.sessionId === sessionId)
        request.placed = place.current(request.id, request.offset);
    };
    const toEnd = (event: Event) => {
      if ((event as CustomEvent<{ sessionId: string }>).detail.sessionId === sessionId) followEnd();
    };
    window.addEventListener(PLACE_ROW, placeRow);
    window.addEventListener(FOLLOW_END, toEnd);
    return () => {
      window.removeEventListener(PLACE_ROW, placeRow);
      window.removeEventListener(FOLLOW_END, toEnd);
    };
  }, [sessionId]);
  /**
   * The person's own move, whichever way: a row held in place (a linked message, a return to a
   * quote, a restored place) lets go of the view at once. Layout alone never lets it go.
   */
  const letGo = () => {
    if (restoreAnchor.current === null && restoreTop.current === null) return;
    restoreTop.current = null;
    restoreAnchor.current = null;
    readingAnchor.current = null;
    follow.current = false;
  };
  const stopRestoring = () => {
    if (follow.current && timeline.current) {
      seenTop.current = timeline.current.scrollTop;
      leftHeight.current = timeline.current.scrollHeight;
    }
    landPending.current = false;
    restoreTop.current = null;
    restoreAnchor.current = null;
    readingAnchor.current = null;
    follow.current = false;
  };
  const holdDisclosure = (target: EventTarget | null) => {
    const box = timeline.current;
    const control = disclosureOf(target);
    if (!box || !control || !box.contains(control)) return;
    if (follow.current) openedAtEnd.current = { control, opened: disclosed(control) };
    stopRestoring();
    readingAnchor.current = readPlace(box);
  };
  const rememberPlace = (box: HTMLElement) => {
    readingAnchor.current = follow.current ? null : readPlace(box);
    if (follow.current) {
      endRow.current = current.current.items.at(-1)?.id ?? null;
      setLeft(null);
    }
    setAtEnd(follow.current);
    readRow.current(box, follow.current);
  };
  const readPosition = () => {
    const box = timeline.current;
    if (!box || restoreTop.current !== null || restoreAnchor.current !== null) return;
    const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (follow.current) {
      // A lower offset while still following is the list remeasuring, scroll anchoring, or
      // the composer changing the port. The person leaves only with an upward gesture.
      const movedUp = box.scrollTop < followedTop.current - 1;
      if (!(movedUp && scrollbarPointer.current)) {
        seenTop.current = box.scrollTop;
        return;
      }
      stopRestoring();
    } else {
      const lateFollowEvent =
        box.scrollTop === seenTop.current && box.scrollHeight === leftHeight.current;
      if (lateFollowEvent) return;
      leftHeight.current = null;
      // Moving down to within 48px of the end follows again; staying put only follows at
      // the end itself (the content shrank).
      follow.current = gap < 1 || (box.scrollTop > seenTop.current && gap < 48);
      seenTop.current = box.scrollTop;
    }
    rememberPlace(box);
  };
  const lockReadingPosition = () => {
    const box = timeline.current;
    if (!box || restoreTop.current !== null || restoreAnchor.current !== null) return;
    // Still where following left the end: clicking a message is not navigation.
    if (follow.current && box.scrollTop >= followedTop.current - 1) {
      seenTop.current = box.scrollTop;
      return;
    }
    // Hit testing already scrolled an older action into view. Hold that place before
    // focus renders move it.
    if (follow.current) stopRestoring();
    rememberPlace(box);
  };

  return (
    <div
      ref={view}
      data-chat-view
      data-empty-centered={centered || undefined}
      data-reading-back={!atEnd || undefined}
      {...fileDrop.handlers}
      className={`relative flex h-full min-h-0 min-w-0 flex-1 flex-col transition-none ${centered ? 'overflow-y-auto' : 'overflow-clip'}`}
    >
      {/* Expanded records read in their own area, and an empty session keeps its notices at
          the top. With messages, notices are part of the conversation flow (below). */}
      {header && !headerInFlow ? (
        <div
          className={`px-3 pt-3 has-[>div:empty]:hidden sm:px-6 ${expandedHeader ? 'min-h-0 flex-1 overflow-y-auto' : 'max-h-1/2 min-h-0 shrink overflow-y-auto'}`}
        >
          <div className="mx-auto flex w-full max-w-(--chat-composer-width) flex-col gap-2">
            {header}
          </div>
        </div>
      ) : null}
      {head}
      <section
        ref={timeline}
        hidden={expandedHeader}
        data-testid="chat-timeline"
        data-focus-region="conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the scrolling conversation must be keyboard reachable
        tabIndex={0}
        aria-label={t('conversation')}
        // A focused row scrolls into view above the composer, not behind it.
        className={`chat-timeline min-h-0 overscroll-contain transition-none scroll-pb-(--composer-h) ${focusRing} ${centered ? 'mt-auto flex-none' : 'flex-1 overflow-y-auto'}`}
        onWheel={(event) => {
          const box = timeline.current;
          if (!box || scrollingNested(event.target, box)) return;
          if (event.deltaY !== 0) letGo();
          // The scroll a wheel causes can land before its event, already at the top; what
          // counts is that the conversation could move up, not where it is now.
          if (!(event.deltaY < 0) || box.scrollHeight <= box.clientHeight) return;
          stopRestoring();
          rememberPlace(box);
        }}
        onPointerDown={(event) => {
          // A scrollbar drag is navigation; clicking message actions is not.
          if (event.target === event.currentTarget) {
            letGo();
            holdPointer(scrollbarPointer);
            return;
          }
          holdPointer(contentPointer);
          // Hit testing can scroll an older action into view before the scroll event.
          // Read that position before focus renders can move the target under the pointer.
          lockReadingPosition();
        }}
        onClickCapture={(event) => holdDisclosure(event.target)}
        onFocus={(event) => {
          const box = timeline.current;
          if (!box || contentPointer.current || event.target === event.currentTarget) return;
          // Focus can arrive after the browser has already scrolled a control into view.
          // A held row must not pull that control back behind the composer.
          const previousTop =
            tabbedTop.current ??
            (restoreAnchor.current && box.scrollTop !== seenTop.current ? seenTop.current : null);
          if (previousTop !== null && !inView(event.target, box, box.scrollTop - previousTop)) {
            letGo();
            event.target.scrollIntoView?.({ block: 'nearest' });
          }
          if (!follow.current) return;
          // The offset within the content holds whether or not the browser has scrolled the
          // target into view yet. Following would pull a target above the end's view away.
          const offset =
            event.target.getBoundingClientRect().top -
            box.getBoundingClientRect().top +
            box.scrollTop;
          if (offset >= box.scrollHeight - box.clientHeight - 1) return;
          stopRestoring();
          rememberPlace(box);
        }}
        onTouchStart={(event) => {
          touchY.current = event.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(event) => {
          const box = timeline.current;
          const y = event.touches[0]?.clientY;
          const start = touchY.current;
          if (!box || y === undefined || start === null || y === start) return;
          if (scrollingNested(event.target, box)) return;
          letGo();
          // A finger moving down carries the conversation toward the past.
          if (y < start || box.scrollTop <= 0) return;
          stopRestoring();
        }}
        onKeyDown={(event) => {
          const box = timeline.current;
          if (!box || !conversationKey(event.target, box)) return;
          if ((event.key === 'Home' || event.key === 'End') && ownScroller(event.target, box))
            return;
          if (MOVING_KEYS.has(event.key) && !scrollingNested(event.target, box)) letGo();
          // Home and End (with Ctrl or Cmd as well) go to the first row and to the end, from
          // the timeline or from a reply's words in it. The browser's own scroll for them
          // animates to an offset that the scroll anchoring for rows measured on the way
          // carries along, short of either. Shift and Alt keep their own meanings.
          const plain = !(event.altKey || event.shiftKey);
          if (plain && event.key === 'End') {
            event.preventDefault();
            followEnd();
            return;
          }
          if (!['ArrowUp', 'PageUp', 'Home'].includes(event.key)) return;
          if (box.scrollTop <= 0 || scrollingNested(event.target, box)) return;
          stopRestoring();
          if (plain && event.key === 'Home') {
            event.preventDefault();
            // The first row starts at the top whatever the rows below it measure.
            box.scrollTop = 0;
            rememberPlace(box);
          }
        }}
        onScroll={readPosition}
      >
        <div
          ref={content}
          // The last row ends above the composer, which lies over the bottom of this area.
          className={`mx-auto w-full max-w-(--chat-column-width) px-4 sm:px-6 ${centered ? '' : 'pt-6 pb-[calc(var(--composer-h)+0.5rem)]'}`}
        >
          {header && headerInFlow ? (
            // One line in the flow: it scrolls away with the messages and never covers them.
            <div
              data-testid="chat-header"
              className="mb-6 flex flex-col gap-2 empty:hidden has-[>div:empty]:hidden"
            >
              {header}
            </div>
          ) : null}
          {items.length ? (
            // The window: the mounted rows in flow, the rest held as the list's padding. A row's
            // size counts in the layout as soon as it changes, so the end and the composer's
            // space move together in one frame; the browser keeps a reader's row in place. The
            // padding and the rows' margins never transition: reduced motion gives every property
            // a near-zero transition, which lands a changed window a frame late, and following the
            // end then reads the old height and moves the window back, frame after frame.
            <ol
              aria-label={t('conversation')}
              data-chat-window
              className="transition-none"
              style={{ paddingTop: windowed.before, paddingBottom: windowed.after }}
            >
              {windowed.rows.map(({ index, start }, at) => {
                const item = items[index];
                if (!item) return null;
                // A focused row kept mounted away from the window: the rows between are held
                // as space above it, so the list keeps its height.
                const previous = windowed.rows[at - 1];
                const between = previous ? start - previous.end : 0;
                return (
                  <li
                    key={item.id}
                    aria-posinset={index + 1}
                    aria-setsize={items.length}
                    data-index={index}
                    data-chat-item={item.id}
                    data-latest={index === items.length - 1 || undefined}
                    aria-current={item.id === messageId ? 'location' : undefined}
                    // The linked message takes the focus when the conversation goes to it. A row
                    // holding the focus itself stays focusable after its message is let go (the
                    // activity bar's View focuses it so), and stops being so once the focus leaves.
                    tabIndex={item.id === messageId || item.id === selfFocused ? -1 : undefined}
                    // Its own block, so the row's margins belong to its measured size.
                    className="flow-root scroll-mt-4 scroll-mb-2 transition-none"
                    ref={rows.measureElement}
                    style={between > 0 ? { marginTop: between } : undefined}
                    onFocusCapture={(event) => {
                      setFocused(item.id);
                      if (event.target === event.currentTarget) setSelfFocused(item.id);
                    }}
                    onBlurCapture={(event) => {
                      // The window losing the focus (another app) keeps the row the active
                      // element: it stays focusable until the focus lands elsewhere.
                      if (event.target === event.currentTarget && document.hasFocus())
                        setSelfFocused(null);
                      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
                    }}
                  >
                    {item.content}
                  </li>
                );
              })}
            </ol>
          ) : (
            children
          )}
          {tray}
        </div>
      </section>
      {outline?.length && !expandedHeader ? (
        <ConversationOutline
          items={outline}
          current={outlineCurrent(
            outline,
            items.map((item) => item.id),
            readingRow,
          )}
          overflows={rows.getTotalSize() > (rows.scrollRect?.height ?? 0)}
          view={view}
          onJump={jump}
          {...outlineExtra}
        />
      ) : null}
      {aside}
      <div
        ref={surface}
        data-testid="chat-composer"
        data-composer-surface={floating ? 'floating' : 'inline'}
        className={cn(
          'chat-composer flex min-h-0 max-h-[calc(100%_-_3rem)] shrink-0 flex-col px-3 pb-3 sm:px-6',
          floating
            ? // The bottom edge of the conversation, over its scrolling area and inside the view,
              // on the page's own floor; the scrollbar beside it stays uncovered.
              'absolute bottom-0 left-0 right-(--timeline-gutter) z-10 bg-(--chat-floor) pt-2'
            : // The home and the expanded records place the composer in the flow.
              `relative ${centered ? 'pt-6' : 'mt-auto pt-2'}`,
        )}
      >
        {floating ? (
          // The conversation fades out under the composer's top edge; paint only, no layout.
          <div
            aria-hidden
            data-composer-fade
            className="pointer-events-none absolute inset-x-0 bottom-full h-6 bg-linear-to-b from-transparent to-(--chat-floor)"
          />
        ) : null}
        {!expandedHeader && (!atEnd || back) ? (
          // Centered over the composer, where the conversation continues.
          <div className="chat-jumps pointer-events-none absolute inset-x-0 bottom-full z-20 flex items-center justify-center gap-2 pb-3">
            {back ? (
              <Button
                variant="tertiary"
                leadingIcon={Undo2}
                className="pointer-events-auto rounded-full bg-(--chat-floor) shadow-surface-2"
                onClick={() => {
                  place.current(back.id, back.offset);
                  timeline.current?.focus({ preventScroll: true });
                }}
              >
                {outlineText('back')}
              </Button>
            ) : null}
            {atEnd ? null : (
              <Tooltip content={t(newBelow ? 'toLatestNew' : 'toLatest')}>
                <Button
                  aria-label={t(newBelow ? 'toLatestNew' : 'toLatest')}
                  size="icon"
                  variant="tertiary"
                  className="pointer-events-auto relative rounded-full bg-(--chat-floor) shadow-surface-2"
                  onClick={followEnd}
                >
                  <ArrowDown />
                  {newBelow ? <LiveDot live={false} className="absolute top-1 right-1" /> : null}
                </Button>
              </Tooltip>
            )}
          </div>
        ) : null}
        <div className="-m-1 min-h-0 overflow-y-auto overscroll-contain p-1 has-data-perch:pointer-events-none has-data-perch:relative has-data-perch:z-10 has-data-perch:-mt-8 has-data-perch:pt-9">
          <div className="mx-auto w-full max-w-(--chat-composer-width) has-data-perch:pointer-events-auto">
            <CenteredEmptyContext.Provider value={centered}>
              <FileDropContext.Provider value={fileDrop.drop}>{composer}</FileDropContext.Provider>
            </CenteredEmptyContext.Provider>
          </div>
        </div>
      </div>
    </div>
  );
}
