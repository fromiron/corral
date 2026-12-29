import { Button, cn, Elevated, InputMessage, shape, Tooltip } from '@corral/react/components';
import { Square } from '@corral/react/icons';
import {
  cloneElement,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import type { AppCommand } from '../../../commandRegistry.ts';
import { sendKeyLabel } from '../../../shortcuts.ts';
import { ComposerInput } from '../../ComposerInput.tsx';
import type { SendKeyRole } from '../../composerIntent.ts';
import type {
  ComposerSkill,
  ComposerSources,
  MentionItem,
  MentionSearch,
  PinItem,
} from '../../composerMenu.ts';
import type { Preferences } from '../../preferences.ts';
import type { PromptSuggestion } from '../../promptSuggestion.ts';
import { useSettledAppearance } from '../settle.ts';

// Conversations and meetings share the input and its actions. The host supplies the targets and tools.
export interface SendTarget {
  badge: ReactNode;
  /** What Send does now, said where it is pressed; Send's name stays Send. */
  meaning: string;
  /** Change the destination for this draft. */
  menu: ReactNode;
  /** Send is held: nothing to send, or this send cannot go now. */
  sendDisabled: boolean;
  hideSend?: boolean;
  /** A send key, or Send, was pressed. */
  send: (role: SendKeyRole) => void;
}

/** The input's `/` command and `@` reference menu, where the place offers them. */
export interface ComposerMenus {
  sources?: ComposerSources | undefined;
  onSkill?: (item: ComposerSkill) => void;
  commands: AppCommand[];
  searchMentions: (query: string) => Promise<MentionSearch>;
  onMention: (item: MentionItem) => MentionItem;
  onPin?: (item: PinItem, start: number) => void;
}

export interface ComposerStop {
  targetId: string;
  sentRevision: number | null;
  label: string;
  disabled: boolean;
  onStop: (byKeyboard: boolean) => void;
}

const PLAIN_NOTICE_GAP = 'has-[>:is(p,div,span):not(.sr-only,[data-slot=banner])]:pt-2';
const DROP_EDGE = '0 0 0 1px var(--emphasis)';
const noMentions = async (): Promise<MentionSearch> => ({ items: [], unread: [] });
const same = (item: MentionItem) => item;

export function ComposerCard({
  label,
  placeholder,
  suggestion,
  describedBy,
  maxLength,
  inputRef,
  text,
  onText,
  onKeyDown,
  onPaste,
  sendKey,
  sendLabel,
  target,
  menus,
  notices,
  attach,
  beforeTarget,
  settings,
  above,
  base,
  stop,
  pending = false,
  dropping = false,
  dropHandlers,
}: {
  /** The region's and the box's name. */
  label: string;
  placeholder: string;
  suggestion?: PromptSuggestion | null;
  describedBy?: string;
  maxLength?: number;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (value: string) => void;
  /** Keys the menu and the send keys do not take. */
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: import('react').ClipboardEventHandler<HTMLTextAreaElement>;
  sendKey: Preferences['sendKey'];
  sendLabel: string;
  target: SendTarget;
  /** Without menus, `/` and `@` are plain text. */
  menus: ComposerMenus | null;
  /** Above the input: notices and chips. */
  notices?: ReactNode;
  /** The add menu, first on the tool line. */
  attach: ReactNode;
  beforeTarget?: ReactNode;
  /** The request's settings, before the destination. */
  settings?: ReactNode;
  /** Between the activity bar and the input: what waits to start, the next request's notes. */
  above?: ReactNode;
  base?: ReactNode;
  stop?: ComposerStop | null;
  pending?: boolean;
  dropping?: boolean;
  dropHandlers?: Pick<
    HTMLAttributes<HTMLElement>,
    'onDragOver' | 'onDragLeave' | 'onDrop' | 'onKeyDown'
  >;
}) {
  const framed = above !== undefined;
  const hasText = !!text.trim();
  const showSend = !target.hideSend && (!stop || hasText || pending);
  const settled = useSettledAppearance(stop ? `${stop.targetId}:${stop.sentRevision}` : false);
  const input = (
    <InputMessage
      toolbar="single"
      data-slot="composer-host"
      {...(framed
        ? {
            className:
              '@container/composer gap-0 bg-transparent shadow-none not-has-[[data-slot=banner]]:pt-0',
            style: { boxShadow: 'none' },
          }
        : {
            className: '@container/composer',
            ...(dropping ? { style: { boxShadow: DROP_EDGE } } : {}),
            ...dropHandlers,
          })}
      role="region"
      aria-label={label}
      data-focus-region="composer"
      inputRef={inputRef}
      value={text}
      onValueChange={onText}
      onSend={() => target.send('send')}
      placeholder={placeholder}
      textareaProps={{
        'aria-label': label,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(maxLength ? { maxLength } : {}),
      }}
      sendDisabled={target.sendDisabled}
      sendLabel={sendLabel}
      // A description that only repeats the name is not read twice.
      sendDescription={target.meaning === sendLabel ? undefined : target.meaning}
      rightSlot={
        <>
          {hasText ? target.badge : null}
          {target.menu}
        </>
      }
      renderAction={(action) => (
        <>
          {showSend ? (
            <Tooltip content={target.meaning} shortcut={sendKeyLabel(sendKey)}>
              {pending
                ? cloneElement(action, { loading: true, 'aria-busy': true } as Record<
                    string,
                    unknown
                  >)
                : action}
            </Tooltip>
          ) : null}
          {stop ? (
            <Tooltip content={stop.label}>
              <Button
                type="button"
                variant={showSend ? 'secondary' : 'primary'}
                size="icon-compact"
                aria-label={stop.label}
                data-testid="composer-stop"
                disabled={stop.disabled || !settled}
                onClick={(event) => stop.onStop(event.detail === 0)}
              >
                <Square className="size-3 fill-current" />
              </Button>
            </Tooltip>
          ) : null}
        </>
      )}
      contentSlot={
        notices ? (
          <div
            className={cn(
              'flex min-w-0 flex-col gap-1.5 has-[ul]:pt-2 has-data-[slot=banner]:pb-1',
              framed && PLAIN_NOTICE_GAP,
            )}
          >
            {notices}
          </div>
        ) : null
      }
      renderInput={(inputProps) => (
        <ComposerInput
          inputRef={inputProps.ref}
          textareaProps={inputProps}
          label={label}
          placeholder={placeholder}
          suggestion={pending || dropping ? null : suggestion}
          value={text}
          onChange={onText}
          onKeyDown={onKeyDown ?? (() => {})}
          onPaste={onPaste}
          sendKey={sendKey}
          onSend={target.send}
          menus={menus !== null}
          commands={menus?.commands ?? []}
          searchMentions={menus?.searchMentions ?? noMentions}
          sources={menus?.sources}
          onSkill={menus?.onSkill}
          onMention={menus?.onMention ?? same}
          onPin={menus?.onPin}
        />
      )}
      leftSlot={
        <>
          {attach} {beforeTarget}
          <span className="ml-auto flex min-w-0 items-center gap-1.5 max-sm:contents">
            {settings}
          </span>
        </>
      }
    />
  );
  if (!framed) return input;
  const card = (
    <ComposerFrame dropping={dropping} handlers={dropHandlers}>
      {above}
      {input}
    </ComposerFrame>
  );
  if (!base) return card;
  return (
    <div className={`${shape.container} min-w-0 bg-muted`}>
      {card}
      <div
        data-slot="composer-base"
        className="flex min-h-9 min-w-0 flex-wrap items-center gap-1 px-2 py-1 text-caption text-muted-foreground"
      >
        {base}
      </div>
    </div>
  );
}

function ComposerFrame({
  children,
  dropping,
  handlers,
}: {
  children: ReactNode;
  dropping: boolean;
  handlers?: Pick<
    HTMLAttributes<HTMLElement>,
    'onDragOver' | 'onDragLeave' | 'onDrop' | 'onKeyDown'
  >;
}) {
  return (
    <Elevated
      offset={2}
      data-slot="composer-card"
      data-dropping={dropping || undefined}
      {...handlers}
      className={`${shape.container} flex min-w-0 flex-col transition-shadow has-[textarea:focus-visible]:ring-1 has-[textarea:focus-visible]:ring-focus-ring data-[dropping]:ring-1 data-[dropping]:ring-emphasis`}
    >
      {children}
    </Elevated>
  );
}
