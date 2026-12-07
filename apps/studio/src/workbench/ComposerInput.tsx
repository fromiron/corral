// The composer's text box with one menu for `/` commands and `@` references, after
// keyboard first, IME safe. The renderer only reads names; picking a file grants nothing.
import { rankFuzzy } from '@corral/core';
import { fontWeights, type InputMessageInputProps, Kbd } from '@corral/react/components';
import {
  Archive,
  ArchiveRestore,
  Bot,
  Command,
  File,
  FileText,
  Folder,
  GitPullRequest,
  History,
  Keyboard,
  type LucideIcon,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  SquarePen,
  Trash2,
} from '@corral/react/icons';
import {
  type ClipboardEventHandler,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useFormatter, useTranslations } from 'use-intl';
import type { AppCommand } from '../commandRegistry.ts';
import {
  countPins,
  type MentionItem,
  type MentionKind,
  type MentionSearch,
  type MentionSource,
  type MenuPlacement,
  mentionToken,
  menuPlacement,
  type PinItem,
  pullRequestPin,
  replaceTrigger,
  type Trigger,
  triggerAt,
  valueCommand,
} from './composerMenu.ts';
import { type Preferences, sendKeyRole } from './preferences.ts';

const ICON: Record<MentionKind | PinItem['kind'], LucideIcon> = {
  file: File,
  folder: Folder,
  result: FileText,
  run: History,
  role: Bot,
  thread: MessagesSquare,
  pull_request: GitPullRequest,
};

const NAMED_COMMAND_ICON: Readonly<Record<string, LucideIcon>> = {
  new: SquarePen,
  help: Keyboard,
  rename: Pencil,
  pin: Pin,
  unpin: PinOff,
  archive: Archive,
  restore: ArchiveRestore,
  delete: Trash2,
};

const commandIcon = (command: AppCommand): LucideIcon =>
  command.icon ?? (command.source ? undefined : NAMED_COMMAND_ICON[command.slash ?? '']) ?? Command;

type Row =
  | { kind: 'command'; id: string; command: AppCommand }
  | { kind: 'mention'; id: string; item: MentionItem }
  | { kind: 'pin'; id: string; item: PinItem };
interface RetryRow {
  kind: 'retry';
  id: 'retry';
  unread: MentionSource[];
}
const SOURCES: MentionSource[] = ['files', 'results', 'roles'];

export function ComposerInput({
  value,
  onChange,
  onKeyDown,
  onPaste,
  sendKey,
  onSend,
  commands,
  searchMentions,
  onMention,
  onPin,
  inputRef,
  placeholder,
  label,
  textareaProps,
  menus = true,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Keys the menu and the send keys do not take (history). */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>;
  /** The send key the person chose (Settings › General). */
  sendKey: Preferences['sendKey'];
  /** One of the three send keys was pressed (features/composer-flow.md "전송"). */
  onSend: (role: 'send' | 'interrupt' | 'queue') => void;
  commands: AppCommand[];
  searchMentions: (query: string) => Promise<MentionSearch>;
  onMention: (item: MentionItem) => MentionItem;
  onPin?: ((item: PinItem, ordinal: number) => void) | undefined;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  label: string;
  /** InputMessage owns field appearance, focus feedback and measured height. */
  textareaProps?: InputMessageInputProps;
  /**
   * Whether `/` and `@` open the command and reference menu. Without it the box is a plain text
   * box: `/` and `@` are text, and the send keys always send.
   */
  menus?: boolean;
}) {
  const t = useTranslations('Composer');
  const format = useFormatter();
  const listId = useId();
  const [caret, setCaret] = useState(value.length);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [mentions, setMentions] = useState<({ query: string } & MentionSearch) | null>(null);
  const [attempt, setAttempt] = useState(0);
  // An IME composition owns every key until it ends, whether or not a key says so itself.
  const composing = useRef(false);
  const found: Trigger | null =
    !menus || !focused || dismissed === value ? null : triggerAt(value, caret);
  const trigger = found?.kind === 'pull_request' && !onPin ? null : found;
  const query = trigger?.query ?? null;
  const kind = trigger?.kind ?? null;

  useEffect(() => {
    if (kind !== 'mention' || query === null) return;
    let live = true;
    const timer = setTimeout(
      () =>
        void searchMentions(query).then(
          (found) => live && setMentions({ query, ...found }),
          () => live && setMentions({ query, items: [], unread: [...SOURCES] }),
        ),
      query ? 80 : 0,
    );
    void attempt;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, query, searchMentions, attempt]);

  const available = commands.filter((c) => c.slash && !c.disabled);
  // A command whose name starts with what was typed comes first; then fuzzy matches.
  const prefix =
    kind === 'slash'
      ? available.filter((c) => c.slash?.startsWith((query ?? '').toLowerCase()))
      : [];
  const rows: Row[] =
    kind === 'slash'
      ? [
          ...prefix,
          ...rankFuzzy(
            query ?? '',
            available.filter((c) => !prefix.includes(c)),
            (c) => `${c.slash} ${c.title} ${(c.keywords ?? []).join(' ')}`,
          ),
        ]
          .slice(0, 12)
          .map((command) => ({ kind: 'command', id: command.id, command }))
      : kind === 'mention' && mentions
        ? [
            ...mentions.items.map((item): Row => ({ kind: 'mention', id: item.id, item })),
            ...(onPin ? (mentions.pins ?? []) : []).map(
              (item): Row => ({ kind: 'pin', id: item.id, item }),
            ),
          ]
        : kind === 'pull_request'
          ? [
              (() => {
                const item = pullRequestPin(
                  Number(query),
                  t('pullRequestPin', { number: Number(query) }),
                );
                return { kind: 'pin', id: item.id, item } as Row;
              })(),
            ]
          : [];
  const retry: RetryRow | null =
    kind === 'mention' && mentions?.unread.length
      ? { kind: 'retry', id: 'retry', unread: mentions.unread }
      : null;
  const count = rows.length + (retry ? 1 : 0);
  const open = kind !== null && (kind === 'slash' || kind === 'pull_request' || mentions !== null);
  const typedCommand = menus ? valueCommand(value, commands) : null;
  const selected = Math.min(index, Math.max(0, count - 1));
  const anchor = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = anchor.current?.getBoundingClientRect();
      if (box) setPlacement(menuPlacement(box, window.innerHeight));
    };
    place();
    // Any scroller between the input and the window moves the anchor.
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (anchor.current) observer?.observe(anchor.current);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      observer?.disconnect();
    };
  }, [open]);

  // The selected row stays in view while the keyboard moves through a long list.
  useEffect(() => {
    if (!open) return;
    document.getElementById(`${listId}-${selected}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, selected, listId]);

  useLayoutEffect(() => {
    if (textareaProps) return;
    const box = inputRef.current;
    if (!box) return;
    void value;
    box.style.height = 'auto';
    box.style.height = `${Math.min(240, box.scrollHeight)}px`;
  }, [value, inputRef, textareaProps]);

  const put = (next: { text: string; caret: number }) => {
    onChange(next.text);
    setDismissed(null);
    setMentions(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };
  const choose = (row: Row | RetryRow | undefined) => {
    if (!row || !trigger) return;
    if (row.kind === 'retry') {
      setAttempt((count) => count + 1);
      return;
    }
    if (row.kind === 'command') {
      if (row.command.disabled) return;
      // A command replaces what was typed for it; the rest of the request stays.
      const rest = value.slice(trigger.end).replace(/^\s+/, '');
      if (row.command.takesValue) {
        const name = `/${row.command.slash} `;
        put({ text: `${name}${rest}`, caret: name.length });
        return;
      }
      put({ text: rest, caret: 0 });
      void row.command.run();
      return;
    }
    if (row.kind === 'pin') {
      put(replaceTrigger(value, trigger, row.item.token));
      onPin?.(row.item, countPins(value.slice(0, trigger.start), row.item.token));
      return;
    }
    const item = onMention(row.item);
    put(replaceTrigger(value, trigger, mentionToken(item)));
  };

  // One heading per group, in the order groups first appear; rows keep their rank inside.
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const title =
      row.kind === 'command' ? row.command.group : t(`group.${row.item.kind}` as 'group.file');
    grouped.set(title, [...(grouped.get(title) ?? []), row]);
  }
  const groups = [...grouped].map(([title, list]) => ({ title, rows: list }));
  const ordered = [...groups.flatMap((g) => g.rows), ...(retry ? [retry] : [])];
  let position = -1;

  return (
    <div ref={anchor} className="relative">
      {open && placement
        ? createPortal(
            <div
              id={listId}
              role="listbox"
              aria-label={kind === 'slash' ? t('commands') : t('references')}
              style={placement}
              className="dropdown-glass z-[130] overflow-auto rounded-xl p-1 shadow-popup"
            >
              {count === 0 ? (
                <p className="px-2 py-1.5 text-caption text-muted-foreground">
                  {kind === 'slash' ? t('noCommand') : t('noReference')}
                </p>
              ) : null}
              {groups.map((group) => (
                // biome-ignore lint/a11y/useSemanticElements: a listbox's option groups are ARIA groups
                <div key={group.title} role="group" aria-label={group.title}>
                  <p
                    className="px-2 pt-1.5 pb-0.5 text-2xs text-muted-foreground"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {group.title}
                  </p>
                  {group.rows.map((row) => {
                    position += 1;
                    const at = position;
                    const Icon =
                      row.kind === 'command' ? commandIcon(row.command) : ICON[row.item.kind];
                    const name = row.kind === 'command' ? `/${row.command.slash}` : row.item.label;
                    const detail =
                      row.kind === 'command'
                        ? row.command.disabled
                          ? row.command.hint
                          : row.command.title
                        : row.kind === 'pin'
                          ? t(`pinDetail.${row.item.kind}`)
                          : row.item.detail;
                    return (
                      <div
                        key={row.id}
                        id={`${listId}-${at}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={selected === at}
                        aria-disabled={
                          row.kind === 'command' && row.command.disabled ? true : undefined
                        }
                        onMouseMove={() => setIndex(at)}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          choose(row);
                        }}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-caption ${selected === at ? 'bg-subtle' : ''} ${row.kind === 'command' && row.command.disabled ? 'opacity-50' : ''}`}
                      >
                        <Icon
                          className="size-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span
                          className={`max-w-[45%] shrink-0 truncate ${row.kind === 'mention' && (row.item.kind === 'file' || row.item.kind === 'folder') ? 'font-mono' : ''}`}
                          style={{ fontVariationSettings: fontWeights.semibold }}
                        >
                          {name}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                          {detail}
                        </span>
                        {row.kind === 'command' && row.command.shortcut ? (
                          <Kbd>{row.command.shortcut}</Kbd>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ))}
              {retry ? (
                <div
                  id={`${listId}-${count - 1}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected === count - 1}
                  onMouseMove={() => setIndex(count - 1)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(retry);
                  }}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-caption ${selected === count - 1 ? 'bg-subtle' : ''}`}
                >
                  <RefreshCw className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {t('unreadLine', {
                      what: format.list(retry.unread.map((source) => t(`unread.${source}`))),
                    })}
                  </span>{' '}
                  <span
                    className="shrink-0"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {t('readAgain')}
                  </span>
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
      <textarea
        {...textareaProps}
        ref={inputRef}
        data-composer-input=""
        aria-label={label}
        {...(menus
          ? {
              role: 'combobox',
              'aria-expanded': open,
              'aria-autocomplete': 'list' as const,
              'aria-controls': open ? listId : undefined,
              'aria-activedescendant': open && count ? `${listId}-${selected}` : undefined,
            }
          : {})}
        value={value}
        placeholder={placeholder}
        rows={1}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPaste={onPaste}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onChange={(e) => {
          setCaret(e.target.selectionStart);
          setIndex(0);
          onChange(e.target.value);
        }}
        onCompositionStart={(e) => {
          composing.current = true;
          textareaProps?.onCompositionStart?.(e);
        }}
        onCompositionEnd={(e) => {
          composing.current = false;
          textareaProps?.onCompositionEnd?.(e);
        }}
        onKeyDown={(e) => {
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (open && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && count) {
              e.preventDefault();
              setIndex((selected + (e.key === 'ArrowDown' ? 1 : -1) + count) % count);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              if (trigger?.kind === 'slash' && value === '/') put({ text: '', caret: 0 });
              else setDismissed(value);
              return;
            }
            if (
              (e.key === 'Enter' || e.key === 'Tab') &&
              !e.shiftKey &&
              count &&
              !(e.key === 'Enter' && typedCommand && sendKeyRole(e, sendKey))
            ) {
              e.preventDefault();
              choose(ordered[selected]);
              return;
            }
          }
          const role = sendKeyRole(e, sendKey);
          if (role) {
            e.preventDefault();
            // A command being chosen is not a message: no send key sends it.
            if (!(open && kind === 'slash') || typedCommand) onSend(role);
            return;
          }
          onKeyDown(e);
        }}
        className={
          textareaProps?.className ??
          'block max-h-60 min-h-11 w-full resize-none rounded-none border-0 bg-transparent px-2 py-2 text-subtitle outline-none placeholder:text-muted-foreground focus-visible:outline-none'
        }
      />
    </div>
  );
}
