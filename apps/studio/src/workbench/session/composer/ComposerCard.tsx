import { Elevated, InputMessage, Tooltip, useShape } from '@corral/react/components';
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
import { KeyHint, type KeyMeaning, type SendRow } from './SendControls.tsx';

// The composer's card (features/composer-flow.md "화면 틀"): the activity bar, what waits above
// the input, the input, then one tool line with the add menu, where a send goes, the keys and
// what they send, and Send with its menu. A conversation and a meeting draw the same card; what
// differs is the send target adapter, and which of the tools the place supports.

/**
 * Where a send goes and what each key sends: the adapter between the one composer and what it
 * sends to. A conversation's is the join target ("합류 대상"); a meeting's is its recipients (the
 * send table's meeting row, where every key sends to the meeting).
 */
export interface SendTarget {
  /** The badge on the tool line's left: where a send goes, and the menu that changes it. */
  badge: ReactNode;
  /** The send table's row now. */
  row: SendRow;
  /** What each key sends now; null when the draft needs an explicit confirmation. */
  keys: Record<SendKeyRole, KeyMeaning> | null;
  /** What the keys send is not known yet (the run's record is being read). */
  loading?: boolean;
  /** What Send does now, said where it is pressed; Send's name stays Send. */
  meaning: string;
  /** The menu beside Send. */
  menu: ReactNode;
  /** Send is held: nothing to send, or this send cannot go now. */
  sendDisabled: boolean;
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

/** Stop in Send's place while nothing is written and the work goes (composer-flow.md "활동 바"). */
export interface ComposerStop {
  label: string;
  disabled?: boolean;
  onStop: () => void;
}

/**
 * Send's place is Stop: the work goes and nothing is written (spaces are nothing). This is the
 * one rule for it: the card hands the kit input its streaming state and Stop by it, and a place
 * offers Stop among the Reins controls only while it is not Stop (composer-flow.md "활동 바").
 * The card gives the kit input no files of its own, so a draft of attachments alone keeps Stop.
 */
export const stopsSendPlace = (stoppable: boolean, text: string) => stoppable && !text.trim();

/** The Stop in Send's place now, or null while Send's place is Send. */
export const sendPlaceStop = (stop: ComposerStop | null | undefined, text: string) =>
  stop && stopsSendPlace(true, text) ? stop : null;

const DROP_EDGE = '0 0 0 1px var(--emphasis)';
const noMentions = async (): Promise<MentionSearch> => ({ items: [], unread: [] });
const same = (item: MentionItem) => item;

export function ComposerCard({
  label,
  placeholder,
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
  afterTarget,
  settings,
  activity,
  above,
  stop,
  pending = false,
  dropping = false,
  dropHandlers,
}: {
  /** The region's and the box's name. */
  label: string;
  placeholder: string;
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
  afterTarget?: ReactNode;
  /** The request's settings, right before the keys. */
  settings?: ReactNode;
  /**
   * The activity bar, first in the card. A place that passes it, or `above`, draws the card as one
   * raised surface the column's width, with the input inside it borderless.
   */
  activity?: ReactNode;
  /** Between the activity bar and the input: what waits to start, the next request's notes. */
  above?: ReactNode;
  /** Send's place while nothing is written: Stop, for as long as this is set. */
  stop?: ComposerStop | null;
  pending?: boolean;
  dropping?: boolean;
  dropHandlers?: Pick<
    HTMLAttributes<HTMLElement>,
    'onDragOver' | 'onDragLeave' | 'onDrop' | 'onKeyDown'
  >;
}) {
  const framed = activity !== undefined || above !== undefined;
  const stopping = sendPlaceStop(stop, text);
  const input = (
    <InputMessage
      toolbar="single"
      data-slot="composer-host"
      {...(framed
        ? {
            className: '@container/composer gap-0 bg-transparent pt-0 shadow-none',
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
      // The kit's own Stop takes Send's place while nothing is written and the work goes.
      status={stopping ? 'streaming' : 'idle'}
      {...(stopping ? { onStop: stopping.onStop } : {})}
      sendLabel={sendLabel}
      // A description that only repeats the name is not read twice.
      sendDescription={target.meaning === sendLabel ? undefined : target.meaning}
      renderAction={(action) => (
        // Stop takes Send's place alone: the menu beside it keeps its own, so the line holds still.
        <>
          {stopping ? (
            <Tooltip content={stopping.label}>
              {cloneElement(action, {
                'aria-label': stopping.label,
                'aria-description': undefined,
                'data-testid': 'composer-stop',
                disabled: stopping.disabled,
              } as Record<string, unknown>)}
            </Tooltip>
          ) : (
            <Tooltip content={target.meaning} shortcut={sendKeyLabel(sendKey)}>
              {pending
                ? cloneElement(action, { loading: true, 'aria-busy': true } as Record<
                    string,
                    unknown
                  >)
                : action}
            </Tooltip>
          )}
          {target.menu}
        </>
      )}
      contentSlot={notices}
      renderInput={(inputProps) => (
        <ComposerInput
          inputRef={inputProps.ref}
          textareaProps={inputProps}
          label={label}
          placeholder={placeholder}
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
          {target.badge}
          {afterTarget}
          {/* The request's settings, then the keys, right before Send. */}
          <span className="ml-auto flex min-w-0 items-center gap-1.5 max-sm:contents">
            {settings}
            {target.keys ? (
              <KeyHint
                keys={target.keys}
                situation={target.row}
                loading={target.loading ?? false}
                sendKey={sendKey}
              />
            ) : null}
          </span>
        </>
      }
    />
  );
  if (!framed) return input;
  return (
    <ComposerFrame dropping={dropping} handlers={dropHandlers}>
      {activity}
      {above}
      {input}
    </ComposerFrame>
  );
}

/** The one raised surface the column's width around the activity bar, what waits and the input. */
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
  const shape = useShape();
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
