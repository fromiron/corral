import { ApiError } from '@corral/client';
import { rankFuzzy } from '@corral/core';
import {
  fontWeights,
  type InputMessageInputProps,
  InputMessageSuggestion,
  Kbd,
} from '@corral/react/components';
import {
  Archive,
  ArchiveRestore,
  CircleDashed,
  Command,
  File,
  FileText,
  Folder,
  History,
  Keyboard,
  type LucideIcon,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Sparkles,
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
  type ComposerSkill,
  type ComposerSources,
  githubPin,
  type MentionItem,
  type MentionKind,
  type MentionSearch,
  type MentionSource,
  type MenuPlacement,
  mentionToken,
  menuPlacement,
  type PinItem,
  replaceTrigger,
  type Trigger,
  triggerAt,
  valueCommand,
} from './composerMenu.ts';
import { useSkillDescription } from './harness/skillText.ts';
import { type Preferences, sendKeyRole } from './preferences.ts';
import type { PromptSuggestion } from './promptSuggestion.ts';
import { useCompositionKeys } from './useCompositionKeys.ts';

const ICON: Record<MentionKind | PinItem['kind'], LucideIcon> = {
  file: File,
  folder: Folder,
  result: FileText,
  run: History,
  thread: MessagesSquare,
  github_number: CircleDashed,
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
  | { kind: 'skill'; id: string; item: ComposerSkill }
  | { kind: 'mention'; id: string; item: MentionItem }
  | { kind: 'pin'; id: string; item: PinItem };
interface RetryRow {
  kind: 'retry';
  id: 'retry';
  message: string;
}
const SOURCES: MentionSource[] = ['files', 'results'];

export function ComposerInput({
  value,
  onChange,
  onKeyDown,
  onPaste,
  sendKey,
  onSend,
  commands,
  searchMentions,
  sources,
  onSkill,
  onMention,
  onPin,
  inputRef,
  placeholder,
  label,
  textareaProps,
  suggestion,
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
  onSend: (role: 'send' | 'queue') => void;
  commands: AppCommand[];
  searchMentions: (query: string) => Promise<MentionSearch>;
  sources?: ComposerSources | undefined;
  onSkill?: ((item: ComposerSkill) => void) | undefined;
  onMention: (item: MentionItem) => MentionItem;
  onPin?: ((item: PinItem, start: number) => void) | undefined;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  label: string;
  /** InputMessage owns field appearance, focus feedback and measured height. */
  textareaProps?: InputMessageInputProps;
  suggestion?: PromptSuggestion | null | undefined;
  /**
   * Whether `/` and `@` open the command and reference menu. Without it the box is a plain text
   * box: `/` and `@` are text, and the send keys always send.
   */
  menus?: boolean;
}) {
  const t = useTranslations('Composer');
  const describeSkill = useSkillDescription();
  const format = useFormatter();
  const listId = useId();
  const [caret, setCaret] = useState(value.length);
  const promptHint = useId();
  const [dismissedPrompt, dismissPrompt] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [read, setRead] = useState<{
    kind: Trigger['kind'];
    query: string;
    mentions?: MentionSearch;
    github?: PinItem[];
    skills?: ComposerSkill[];
    failure?: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [offGitHub, setOffGitHub] = useState<ComposerSources | null>(null);
  const composition = useCompositionKeys();
  const suggest = menus && focused && dismissed !== value;
  const slash = suggest ? /^\/\S+/.exec(value)?.[0] : undefined;
  const name = slash && caret <= slash.length ? slash.slice(1).toLowerCase() : null;
  const exact = name ? commands.find((c) => c.slash === name) : null;
  const blocked = exact?.disabled ? exact : null;
  const found: Trigger | null = suggest
    ? triggerAt(value, blocked && slash ? slash.length : caret)
    : null;
  const trigger =
    found?.kind === 'github_number' && (!onPin || (sources && offGitHub === sources))
      ? null
      : found;
  const query = trigger?.query ?? null;
  const kind = trigger?.kind ?? null;
  const readQuery = kind === 'slash' ? '' : query;

  useEffect(() => {
    if (!kind || readQuery === null) return;
    const query = readQuery;
    const load = async () => {
      if (kind === 'mention') return { mentions: await searchMentions(query) };
      if (kind === 'github_number' && sources) return { github: await sources.github(query) };
      if (kind === 'slash' && sources?.skills) return { skills: await sources.skills() };
      return {};
    };
    let live = true;
    const timer = setTimeout(
      () =>
        void load().then(
          (found) => live && setRead({ kind, query, ...found }),
          (error: unknown) => {
            if (!live) return;
            const why = error instanceof ApiError ? (error.reason ?? 'failed') : 'failed';
            if (kind === 'github_number' && why === 'not_github' && sources) setOffGitHub(sources);
            setRead({
              kind,
              query,
              ...(kind === 'mention'
                ? { mentions: { items: [], unread: SOURCES } }
                : { failure: why }),
            });
          },
        ),
      query ? 80 : 0,
    );
    void attempt;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, readQuery, searchMentions, sources, attempt]);

  const current = read?.kind === kind && read.query === readQuery ? read : null;
  const mentions = current?.mentions;
  const skillOnly = kind === 'slash' && (query ?? '').toLowerCase().startsWith('skill:');

  const available = blocked
    ? [blocked]
    : skillOnly
      ? []
      : commands.filter((c) => c.slash && !c.disabled);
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
        : [];
  if (kind === 'github_number') {
    const pins = current?.github ?? [];
    const exact = /^[1-9]\d{0,8}$/.test(query ?? '') ? githubPin(Number(query)) : null;
    if (exact && !pins.some((item) => item.id === exact.id))
      rows.push({ kind: 'pin', id: exact.id, item: exact });
    for (const item of pins) rows.push({ kind: 'pin', id: item.id, item });
  }
  if (kind === 'slash' && onSkill && !blocked) {
    const needle = skillOnly ? (query ?? '').slice(6) : (query ?? '');
    for (const item of rankFuzzy(needle, current?.skills ?? [], (skill) => skill.name, 12))
      rows.push({ kind: 'skill', id: `skill:${item.resourceHash}:${item.entry}`, item });
  }
  let failure = '';
  if (mentions?.unread.length)
    failure = t('unreadLine', { what: format.list(mentions.unread.map((s) => t(`unread.${s}`))) });
  else if (current?.failure && !blocked) {
    const why = current.failure;
    if (kind === 'github_number' && (why === 'gh_missing' || why === 'gh_signed_out'))
      failure = t(`pin.github.${why}`, { command: 'gh auth login' });
    else
      failure = t('unreadLine', {
        what: t(kind === 'slash' ? 'group.skill' : 'group.github_number'),
      });
  }
  const retry: RetryRow | null = failure ? { kind: 'retry', id: 'retry', message: failure } : null;
  const count = rows.length + (retry ? 1 : 0);
  const open = kind !== null && (kind !== 'mention' || Boolean(mentions));
  const typedCommand = menus ? valueCommand(value, commands) : null;
  const canSubmitCommand =
    typedCommand && (typedCommand.command.takesValue !== 'required' || typedCommand.value);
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

  const candidate =
    suggestion &&
    !trigger &&
    suggestion.text.length > value.length &&
    suggestion.text.startsWith(value) &&
    (value === '' || (focused && caret === value.length)) &&
    dismissedPrompt !== suggestion.id
      ? suggestion
      : null;
  const promptRow = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const prompt = clipped ? null : candidate;
  const pendingInsertion = useRef<{ text: string; caret: number } | null>(null);
  useLayoutEffect(() => {
    const box = inputRef.current;
    const next = pendingInsertion.current;
    pendingInsertion.current = null;
    if (!box) return;
    if (!textareaProps) {
      box.style.height = 'auto';
      box.style.height = `${Math.min(240, box.scrollHeight)}px`;
    }
    if (next && value === next.text && box.value === next.text) {
      box.focus();
      box.setSelectionRange(next.caret, next.caret);
    }
    const row = promptRow.current;
    if (!row || !candidate?.text) return;
    const measure = () => setClipped(row.scrollWidth > row.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [value, inputRef, textareaProps, candidate?.text]);

  const put = (next: { text: string; caret: number }) => {
    pendingInsertion.current = next;
    setCaret(next.caret);
    onChange(next.text);
    setDismissed(null);
    setRead(null);
  };
  const acceptPrompt = () => {
    if (!prompt || composition.isComposing()) return;
    dismissPrompt(prompt.id);
    put({ text: prompt.text, caret: prompt.text.length });
  };
  const choose = (row: Row | RetryRow | undefined) => {
    if (!row || !trigger) return;
    if (row.kind === 'retry') {
      setAttempt((count) => count + 1);
      return;
    }
    if (row.kind === 'skill') {
      const rest = value.slice(trigger.end).replace(/^\s+/, '');
      put({ text: value.slice(0, trigger.start) + rest, caret: trigger.start });
      onSkill?.(row.item);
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
      onPin?.(row.item, trigger.start);
      return;
    }
    const item = onMention(row.item);
    put(replaceTrigger(value, trigger, mentionToken(item)));
  };

  // One heading per group, in the order groups first appear; rows keep their rank inside.
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const title =
      row.kind === 'command'
        ? row.command.group
        : row.kind === 'skill'
          ? t('group.skill')
          : t(`group.${row.item.kind}` as 'group.file');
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
              onMouseUp={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              style={placement}
              className="dropdown-glass z-130 overflow-auto rounded-xl p-1 shadow-surface-4"
            >
              {count === 0 &&
              (kind === 'mention' || current || (kind === 'slash' && !skillOnly)) ? (
                <p className="px-2 py-1.5 text-caption text-muted-foreground">
                  {kind === 'github_number'
                    ? t('noGitHub')
                    : skillOnly
                      ? t('noSkill')
                      : kind === 'slash'
                        ? t('noCommand')
                        : t('noReference')}
                </p>
              ) : null}
              {groups.map((group) => (
                // biome-ignore lint/a11y/useSemanticElements: a listbox's option groups are ARIA groups
                <div key={group.title} role="group" aria-label={group.title}>
                  <p
                    className="px-2 pt-1.5 pb-0.5 text-micro text-muted-foreground"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {group.title}
                  </p>
                  {group.rows.map((row) => {
                    position += 1;
                    const at = position;
                    const Icon =
                      row.kind === 'command'
                        ? commandIcon(row.command)
                        : row.kind === 'skill'
                          ? Sparkles
                          : ICON[row.item.kind];
                    const name =
                      row.kind === 'command'
                        ? `/${row.command.slash}`
                        : row.kind === 'skill'
                          ? row.item.name
                          : row.item.label;
                    const detail =
                      row.kind === 'command'
                        ? row.command.disabled
                          ? (row.command.hint ?? t('notNow'))
                          : row.command.title
                        : row.kind === 'skill'
                          ? describeSkill(
                              row.item.resourceHash,
                              row.item.entry,
                              row.item.description ?? '',
                            )
                          : row.kind === 'pin'
                            ? row.item.githubKind
                              ? t(`gitHubKind.${row.item.githubKind}`)
                              : t(`pinDetail.${row.item.kind}`)
                            : row.item.detail;
                    return (
                      <button
                        type="button"
                        key={row.id}
                        id={`${listId}-${at}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={selected === at}
                        aria-disabled={
                          row.kind === 'command' && row.command.disabled ? true : undefined
                        }
                        onMouseMove={() => setIndex(at)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          if (event.button === 0) choose(row);
                        }}
                        className={`flex w-full cursor-pointer text-start items-center gap-2 rounded-lg px-2 py-1.5 text-caption ${selected === at ? 'bg-hover' : ''} ${row.kind === 'command' && row.command.disabled ? 'opacity-50' : ''}`}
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
                        <span
                          className={`min-w-0 flex-1 text-muted-foreground ${blocked ? 'break-words' : 'truncate'}`}
                        >
                          {detail}
                        </span>
                        {row.kind === 'command' && row.command.shortcut ? (
                          <Kbd>{row.command.shortcut}</Kbd>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))}
              {retry ? (
                <button
                  type="button"
                  id={`${listId}-${count - 1}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected === count - 1}
                  onMouseMove={() => setIndex(count - 1)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    if (event.button === 0) choose(retry);
                  }}
                  className={`flex w-full cursor-pointer text-start items-center gap-2 rounded-lg px-2 py-1.5 text-caption ${selected === count - 1 ? 'bg-hover' : ''}`}
                >
                  <RefreshCw className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {retry.message}
                  </span>{' '}
                  <span
                    className="shrink-0"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {t('readAgain')}
                  </span>
                </button>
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
              'aria-haspopup': 'listbox' as const,
              'aria-controls': open && placement ? listId : undefined,
              'aria-activedescendant':
                open && placement && count ? `${listId}-${selected}` : undefined,
            }
          : {})}
        value={value}
        placeholder={prompt ? undefined : placeholder}
        aria-describedby={
          [textareaProps?.['aria-describedby'], prompt ? promptHint : null]
            .filter(Boolean)
            .join(' ') || undefined
        }
        aria-autocomplete={prompt ? 'inline' : menus ? 'list' : undefined}
        rows={1}
        onFocus={(e) => {
          setFocused(true);
          textareaProps?.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          textareaProps?.onBlur?.(e);
        }}
        onPaste={onPaste}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onChange={(e) => {
          setCaret(e.target.selectionStart);
          setIndex(0);
          onChange(e.target.value);
        }}
        onCompositionStart={(e) => {
          composition.start();
          textareaProps?.onCompositionStart?.(e);
        }}
        onCompositionEnd={(e) => {
          composition.end();
          textareaProps?.onCompositionEnd?.(e);
        }}
        onKeyDown={(e) => {
          if (composition.owns(e)) return;
          if (blocked && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
            e.preventDefault();
            return;
          }
          if (e.repeat && sendKeyRole(e, sendKey)) {
            e.preventDefault();
            return;
          }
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
              !(e.key === 'Enter' && canSubmitCommand && sendKeyRole(e, sendKey))
            ) {
              e.preventDefault();
              choose(ordered[selected]);
              return;
            }
          }
          if (
            prompt &&
            !open &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !e.shiftKey &&
            e.currentTarget.selectionStart === value.length &&
            e.currentTarget.selectionEnd === value.length
          ) {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              dismissPrompt(prompt.id);
              return;
            }
            if (e.key === 'Tab' || e.key === 'ArrowRight') {
              e.preventDefault();
              if (!e.repeat) acceptPrompt();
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
      {candidate ? (
        <InputMessageSuggestion
          rowRef={promptRow}
          clipped={clipped}
          prefix={value}
          text={candidate.text}
          action={{ label: t('prompts.insert'), onAccept: acceptPrompt }}
        />
      ) : null}
      {prompt ? (
        <span className="sr-only" id={promptHint}>
          {t('prompts.hint', { text: prompt.text })}
        </span>
      ) : null}
    </div>
  );
}
