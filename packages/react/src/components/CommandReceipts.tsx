import type {
  CommandError,
  Receipt,
  ReceiptStatus,
  RunCommand,
  RunCommandType,
} from '@corral/contracts';
import { type ComponentProps, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { RefreshCw } from '../icons.ts';
import type { RunSessionState, RunSessionStore } from '../run/session.ts';
import { FailureNotice } from './FailureNotice.tsx';
import { Button, cn, focusRing, fontWeights, Tooltip } from './index.ts';
import { StatusBadge, StatusDot } from './StatusBadge.tsx';

/** A command these receipts settled: its result already shows where the person acted. */
const SETTLED = new Set<ReceiptStatus>(['applied', 'superseded', 'cancelled']);

/** A receipt still waiting for its boundary; any other open one went wrong. */
const WAITING = new Set<ReceiptStatus>(['accepted', 'queued']);

/**
 * Where a lost response is said, once on the screen: an instruction to one execution in that
 * execution's Reins, whose send goes again under the same command ID; any other command in its
 * run's head, with its retry.
 */
const lostPlace = (command: RunCommand) =>
  command.type === 'steer'
    ? `execution:${command.payload.targetExecutionId}`
    : `run:${command.runId}`;

/**
 * What `target` says of lost responses: the lost commands it keeps a row for, with the retry, and
 * whether the connection's error takes a line of its own. A lost response sets that error too, so
 * the line stands only where its command belongs and no row says it; an error no lost command
 * explains stands in the run's head.
 */
function losses(
  state: Pick<RunSessionState, 'commandError' | 'unconfirmedCommands'>,
  target: string,
) {
  const lost = Object.values(state.unconfirmedCommands);
  const here = lost.filter(({ command }) => lostPlace(command) === target);
  // An execution's Reins keeps no row: its own field sends the instruction again.
  const rows = target.startsWith('run:') ? here : [];
  const line =
    state.commandError !== null &&
    rows.length === 0 &&
    (lost.length === 0 ? target.startsWith('run:') : here.length > 0);
  return { rows, line };
}

const isOpen = (receipt: Receipt) => !SETTLED.has(receipt.status) || receipt.error !== undefined;

type CommandTypes = RunSessionState['commandTypes'];

const cancelOfOne = (receipt: Receipt, types: CommandTypes) =>
  (receipt.commandType === 'cancel' || types[receipt.commandId] === 'cancel') &&
  !receipt.target.startsWith('run:');

function listed(receipt: Receipt, target: string, types: CommandTypes, openOnly: boolean) {
  if (cancelOfOne(receipt, types)) return receipt.error !== undefined && target.startsWith('run:');
  return receipt.target === target && (!openOnly || isOpen(receipt));
}

/**
 * Whether `CommandReceipts` with `openOnly` has anything to show for `target`: a receipt still
 * waiting or gone wrong, a command whose answer was lost, or the connection's error.
 */
export function useOpenReceipts(session: RunSessionStore, target: string): boolean {
  return useStore(session, (s) => {
    const { rows, line } = losses(s, target);
    return (
      rows.length > 0 ||
      line ||
      Object.values(s.receipts).some((receipt) => listed(receipt, target, s.commandTypes, true))
    );
  });
}

/** A whole-run control's own name, which says it is the run's. */
const RUN_NAMES: Partial<Record<RunCommandType, 'pause' | 'resume' | 'cancelRun'>> = {
  pause: 'pause',
  resume: 'resume',
  cancel: 'cancelRun',
};

/**
 * A command's name, never its type: a whole-run control by its run name, any other after the
 * generic word ("Command · Approval decision"). `wholeRun` says a cancel is the run's.
 */
function useCommandName() {
  const t = useTranslations('Reins');
  return (type: RunCommandType | undefined, wholeRun: boolean): string[] => {
    const run = type && (type !== 'cancel' || wholeRun) ? RUN_NAMES[type] : undefined;
    if (run) return [t(run)];
    return type ? [t('command'), t(`commands.${type}`)] : [t('command')];
  };
}

/** Receipt state comes from the command record, never the HTTP status or a local click. */
export function CommandReceipts({
  session,
  target,
  openOnly = false,
  lines = false,
  iconActions = false,
  actionSize,
}: {
  session: RunSessionStore;
  target: string;
  /** Leaves out settled receipts, keeping those still waiting and those that went wrong. */
  openOnly?: boolean;
  /**
   * Each receipt on one line (its mark, the command's name, then its boundary and state, or
   * its state and reason), cut at the end and whole in the kit tooltip; the group keeps its name
   * but no heading. For a head that carries nothing else.
   */
  lines?: boolean;
  /** With `lines`: the retry shows its icon, its words staying its name and tooltip. */
  iconActions?: boolean;
  /** With `lines`: the size of the line's action, the host's own. */
  actionSize?: ComponentProps<typeof Button>['size'];
}) {
  const t = useTranslations('Reins');
  const failure = useTranslations('Failure');
  const status = useTranslations('Status');
  const commandName = useCommandName();
  const receipts = useStore(session, (s) => s.receipts);
  const types = useStore(session, (s) => s.commandTypes);
  const projection = useStore(session, (s) => s.projection);
  const definition = useStore(session, (s) => s.definition);
  const cancelName = (target: string) => {
    const [kind, id = ''] = target.split(/:(.*)/s);
    const execution =
      kind === 'execution'
        ? projection?.executions[id]
        : Object.values(projection?.executions ?? {})
            .filter((item) => item.taskId === id)
            .at(-1);
    const role = execution
      ? (definition?.nodes.find((node) => node.id === execution.nodeId)?.label ?? execution.nodeId)
      : null;
    const task = projection?.tasks[kind === 'task' ? id : (execution?.taskId ?? '')]?.label;
    const name = [role, task].filter(Boolean).join(' · ');
    return name ? t('cancelExecutionNamed', { name }) : t('cancelExecution');
  };
  const commandError = useStore(session, (s) => s.commandError);
  const unconfirmedCommands = useStore(session, (s) => s.unconfirmedCommands);
  const pending = useStore(session, (s) => s.pendingCommandIds);
  /** A lost command's name, from the command itself. */
  const lostName = (command: RunCommand) => {
    const scope = command.type === 'cancel' ? command.payload.scope : null;
    if (scope?.kind === 'execution') return [cancelName(`execution:${scope.executionId}`)];
    if (scope?.kind === 'task') return [cancelName(`task:${scope.taskId}`)];
    return commandName(command.type, true);
  };
  /** A receipt's name, from what its command was; its target says whether a cancel was the run's. */
  const receiptName = (receipt: Receipt) =>
    cancelOfOne(receipt, types)
      ? [cancelName(receipt.target)]
      : commandName(
          receipt.commandType ?? types[receipt.commandId],
          receipt.target.startsWith('run:'),
        );
  const matching = Object.values(receipts).filter((receipt) =>
    listed(receipt, target, types, openOnly),
  );
  // Said once, in the product's words: the browser's own words never reach the screen.
  const { rows: lost, line: errorLine } = losses({ commandError, unconfirmedCommands }, target);
  const retry = (commandId: string) =>
    void session
      .getState()
      .retryCommand(commandId)
      .catch(() => undefined);
  if (lines) {
    // Why a command went wrong: the cause's sentence when it has one, then the record itself.
    const reason = (error: CommandError) =>
      [
        failure.has(`code.${error.code}`) ? failure(`code.${error.code}`) : null,
        `${error.code}: ${error.message}`,
      ]
        .filter(Boolean)
        .join(' ');
    const retryWords = t('retrySameCommand');
    return (
      <div className="flex min-w-0 flex-col gap-1 text-caption" aria-live="polite">
        {errorLine ? (
          <ReceiptLine words={[{ text: t('receiptUnconfirmed'), alert: true, tone: 'danger' }]} />
        ) : null}
        {lost.length > 0 || matching.length > 0 ? (
          // biome-ignore lint/a11y/useSemanticElements: a named group of receipt lines, not a form fieldset.
          <div role="group" aria-label={t('receipts')} className="flex min-w-0 flex-col gap-1">
            {lost.map(({ command }) => {
              return (
                <ReceiptLine
                  key={command.commandId}
                  mark={<StatusDot status="delivery_unknown" />}
                  words={[
                    { text: lostName(command).join(' · '), title: command.commandId },
                    { text: t('receiptUnconfirmed'), alert: true, tone: 'muted' as const },
                  ]}
                  action={
                    <Tooltip content={retryWords} forceOpen={iconActions ? undefined : false}>
                      <Button
                        type="button"
                        variant="tertiary"
                        size={actionSize}
                        className="shrink-0"
                        disabled={pending.includes(command.commandId)}
                        onClick={() => retry(command.commandId)}
                      >
                        {iconActions ? (
                          <>
                            <RefreshCw aria-hidden="true" />
                            <span className="sr-only">{retryWords}</span>
                          </>
                        ) : (
                          retryWords
                        )}
                      </Button>
                    </Tooltip>
                  }
                />
              );
            })}
            {matching.map((receipt) => {
              const name = { text: receiptName(receipt).join(' · '), title: receipt.commandId };
              const state = status.has(receipt.status) ? status(receipt.status) : receipt.status;
              const tail = receipt.error
                ? reason(receipt.error)
                : receipt.status === 'rejected'
                  ? null
                  : t(`boundary.${receipt.requestedBoundary}`);
              // Waiting, the boundary is the news and leads; gone wrong, the state does.
              const waiting = WAITING.has(receipt.status) && !receipt.error;
              return (
                <ReceiptLine
                  key={receipt.commandId}
                  testId={`receipt-${receipt.commandId}`}
                  mark={<StatusDot status={receipt.status} />}
                  wraps={Boolean(receipt.error)}
                  words={
                    tail === null
                      ? [name, { text: state }]
                      : waiting
                        ? [name, { text: tail }, { text: state, tone: 'muted' }]
                        : [name, { text: state }, { text: tail, tone: 'muted' }]
                  }
                />
              );
            })}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-caption" aria-live="polite">
      {errorLine ? (
        <p role="alert" className="text-danger">
          {t('receiptUnconfirmed')}
        </p>
      ) : null}
      {matching.length > 0 ? (
        <h3 style={{ fontVariationSettings: fontWeights.semibold }}>{t('receipts')}</h3>
      ) : null}
      {lost.map(({ command }) => (
        <div key={command.commandId} className="rounded-sm border border-warning p-2">
          <p title={command.commandId}>{lostName(command).join(' · ')}</p>
          <p role="alert">{t('receiptUnconfirmed')}</p>
          <Button
            type="button"
            disabled={pending.includes(command.commandId)}
            variant="tertiary"
            onClick={() => retry(command.commandId)}
          >
            {t('retrySameCommand')}
          </Button>
        </div>
      ))}
      {matching.map((receipt) => (
        <div
          key={receipt.commandId}
          className="border-b border-border py-2 last:border-0"
          data-testid={`receipt-${receipt.commandId}`}
        >
          <p>
            {/* UX-08: what the command was for, not its ID (kept in the title for support). */}
            <span title={receipt.commandId}>{receiptName(receipt).join(' · ')}</span> ·{' '}
            <StatusBadge status={receipt.status} />
          </p>
          {receipt.error ? (
            <FailureNotice code={receipt.error.code} message={receipt.error.message} />
          ) : receipt.status === 'rejected' ? null : (
            <p className="text-muted-foreground">{t(`boundary.${receipt.requestedBoundary}`)}</p>
          )}
        </div>
      ))}
    </div>
  );
}

/** A part of a receipt's line: the command, its state, or the tail (boundary or reason). */
interface LinePart {
  text: string;
  /** The command's ID, kept in the title for support while the line is whole. */
  title?: string;
  /** The tail is muted; the connection's error, with no mark, keeps the danger tone. */
  tone?: 'muted' | 'danger';
  /** Said at once: the response or the connection was lost. */
  alert?: boolean;
}

/**
 * One receipt on one line (three, where it `wraps`): its mark, its words cut at the end, and its
 * action. Cut, the words show whole in the kit tooltip, on hover and on keyboard focus.
 */
function ReceiptLine({
  words,
  mark,
  action,
  testId,
  wraps = false,
}: {
  words: LinePart[];
  mark?: ReactNode;
  action?: ReactNode;
  testId?: string;
  wraps?: boolean;
}) {
  const text = words.map((part) => part.text).join(' · ');
  const box = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || text === '') return;
    const measure = () =>
      setCut(
        wraps
          ? element.scrollHeight > element.clientHeight + 1
          : element.scrollWidth > element.clientWidth + 1,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, wraps]);
  return (
    <div
      data-slot="receipt-line"
      data-testid={testId}
      className={cn('flex min-w-0 gap-2', wraps ? 'items-start' : 'items-center')}
    >
      {mark ? (
        <span
          data-slot="receipt-mark"
          aria-hidden="true"
          className={cn('flex shrink-0 items-center', wraps && 'h-[1lh]')}
        >
          {mark}
        </span>
      ) : null}
      {/* Mounted whether cut or not, so the live region around it is not redrawn. */}
      <Tooltip content={text} forceOpen={cut ? undefined : false} className="max-w-xs">
        <span
          ref={box}
          data-slot="receipt-line-text"
          // Cut short, the line takes a tab stop so the keyboard reaches its whole words.
          tabIndex={cut ? 0 : undefined}
          className={cn(
            'min-w-0',
            wraps ? 'line-clamp-3 [overflow-wrap:anywhere]' : 'truncate',
            focusRing,
          )}
        >
          {words.map((part, index) => (
            <span key={part.text}>
              {index > 0 ? ' · ' : null}
              <span
                role={part.alert ? 'alert' : undefined}
                // Cut, the whole line is the tooltip; a second, native one would cover it.
                title={cut ? undefined : part.title}
                className={
                  part.tone === 'muted'
                    ? 'text-muted-foreground'
                    : part.tone === 'danger'
                      ? 'text-danger'
                      : undefined
                }
              >
                {part.text}
              </span>
            </span>
          ))}
        </span>
      </Tooltip>
      {action}
    </div>
  );
}
