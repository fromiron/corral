import { statusPresence } from '@corral/react';
import {
  AgentSteeringPlan,
  Button,
  chipClass,
  cn,
  FileChangeRow,
  focusRing,
  focusRingInset,
  fontWeights,
  Meter,
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  ScrollArea,
  usePresenceWord,
} from '@corral/react/components';
import { ArrowRight, FileDiff } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'use-intl';
import { ProviderHandoff } from '../ProviderHandoff.tsx';
import type { SessionSearch } from '../panels/routes.ts';
import { AttachedReferences } from './AttachedReferences.tsx';
import { formatCount } from './numbers.ts';
import { RunStatusAnnouncement } from './RunStatusAnnouncement.tsx';
import { actionCopy } from './selectors.ts';
import { type ChatWidgetModel, useChatWidget } from './useChatWidgets.tsx';

const CATEGORIES = [
  'messages',
  'system_prompt',
  'system_tools',
  'mcp_tools',
  'skills',
  'memory_files',
  'instructions',
  'other',
] as const;
const CATEGORY_FILL: Record<string, string> = {
  messages: 'bg-emphasis',
  system_prompt: 'bg-foreground',
  system_tools: 'bg-muted-foreground',
  mcp_tools: 'bg-info',
  skills: 'bg-success',
  memory_files: 'bg-warning',
  instructions: 'bg-emphasis/60',
  other: 'bg-foreground/45',
};

export { chipClass };

const number = (value: number) => value.toLocaleString();
export const compactNumber = (value: number, locale: string) =>
  formatCount(value, locale, (short) =>
    short >= 1000 ? `${(short / 1000).toFixed(short < 10_000 ? 1 : 0)}k` : number(short),
  );

/** The context widget's words, also its accessible summary. */
export function contextLabel(
  context: ChatWidgetModel['context'],
  t: ReturnType<typeof useTranslations<'Widgets'>>,
  locale: string,
) {
  return context.kind === 'messages' && context.tokens != null
    ? t('contextMessages', { count: compactNumber(context.tokens, locale) })
    : context.percent != null
      ? t('contextPercent', { percent: context.percent })
      : context.completeness === 'error'
        ? t('contextError')
        : context.kind === 'partial'
          ? t('contextPartial')
          : t('contextPending');
}

export function measurementWord(
  context: ChatWidgetModel['context'],
  t: ReturnType<typeof useTranslations<'Widgets'>>,
) {
  if (context.completeness === 'error') return t('measurementError');
  if (context.coverage === 'request' && context.completeness === 'complete')
    return t('measurementFull');
  if (context.kind === 'messages') return t('measurementMessages');
  return context.tokens != null || context.kind === 'partial'
    ? t('measurementPartial')
    : t('measurementPending');
}

/** A detail's heading. Details open in Overview's own place, so none is a popover's title. */
function DetailTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
      {children}
    </h2>
  );
}
function CompactRequest({
  compaction,
}: {
  compaction: NonNullable<ChatWidgetModel['compaction']>;
}) {
  const t = useTranslations('RunStatus');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phase =
    compaction.phase === 'queued' || compaction.phase === 'started' ? compaction.phase : null;
  return (
    <div className="space-y-1 border-t border-border/60 pt-3">
      {compaction.reason ? (
        <p className="text-caption text-muted-foreground">{t(compaction.reason)}</p>
      ) : (
        <>
          <p className="text-caption text-muted-foreground">{t('compactHint')}</p>
          <Button
            variant="tertiary"
            disabled={busy || compaction.pending || phase !== null}
            onClick={() => {
              setBusy(true);
              setError(null);
              void compaction
                .request()
                .then((failure) => setError(failure))
                .finally(() => setBusy(false));
            }}
          >
            {t('compactRequest')}
          </Button>
        </>
      )}
      {compaction.phase ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t(`compactPhase.${compaction.phase}`)}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** ContextInspector: what the presented run's last request held. */
export function ContextDetail({
  model,
  onNavigate,
}: {
  model: ChatWidgetModel;
  onNavigate?: () => void;
}) {
  const t = useTranslations('Widgets');
  const { context } = model;
  const measured = context.tokens != null;
  const complete = context.coverage === 'request' && context.completeness === 'complete';
  // An assembled request needs no sentence: the badge already says it is partial. Nor does one
  // not measured yet: the badge says so.
  const measurementNote =
    complete || context.measurementStage === 'assembled'
      ? null
      : context.completeness === 'error'
        ? t('measurementFailed')
        : measured
          ? t('noPercent')
          : null;
  return (
    <div data-testid="context-inspector" className="flex flex-col gap-4 text-ui">
      <div>
        <div className="flex items-center justify-between gap-3">
          <DetailTitle>{t('context')}</DetailTitle>
          <span className="rounded-lg bg-subtle px-2 py-0.5 text-micro text-muted-foreground">
            {measurementWord(context, t)}
          </span>
        </div>
        <p className="mt-1.5 break-words text-caption text-muted-foreground">
          {[model.lastRun ? t('lastRun') : t('rail'), context.agentLabel, context.modelLabel]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {context.recordedAt ? (
          <p className="mt-1 text-micro text-muted-foreground">
            {t('lastRequest', {
              time: new Date(context.recordedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              }),
            })}
          </p>
        ) : null}
      </div>
      {model.runId && model.providerHandoff ? (
        <ProviderHandoff
          key={model.runId}
          runId={model.runId}
          record={model.providerHandoff}
          onNavigate={onNavigate}
        />
      ) : null}
      {/* Before a measured request the heading and its badge already say so; no line repeats it. */}
      {context.tokens != null ? (
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-caption text-muted-foreground">{t('estimatedInput')}</p>
            <p
              className="mt-1 text-title tabular-nums"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {number(context.tokens)}
              <span
                className="ml-1.5 text-caption text-muted-foreground"
                style={{ fontVariationSettings: fontWeights.normal }}
              >
                {context.windowTokens
                  ? `/ ${number(context.windowTokens)} ${t('tokens')}`
                  : t('tokens')}
              </span>
            </p>
          </div>
          {context.percent != null ? (
            <span className="flex items-center gap-2 text-body tabular-nums">
              <ContextGauge percent={context.barPercent} size={28} />
              {context.percent}%
            </span>
          ) : null}
        </div>
      ) : null}
      <ContextParts context={context} />
      {context.providerInput != null ||
      context.providerCacheRead != null ||
      context.providerOutput != null ? (
        <section className="grid gap-1 border-t border-border/60 pt-3 text-caption">
          <h3 className="text-muted-foreground">
            {t(
              context.certainty === 'reported' && !model.simulated
                ? 'reportedByProvider'
                : context.certainty === 'estimated'
                  ? 'estimatedUse'
                  : 'useRecord',
            )}
          </h3>
          <p className="tabular-nums">
            {t('providerNumbers', {
              input: context.providerInput == null ? '—' : number(context.providerInput),
              cache: context.providerCacheRead == null ? '—' : number(context.providerCacheRead),
              output: context.providerOutput == null ? '—' : number(context.providerOutput),
            })}
          </p>
        </section>
      ) : null}
      {model.attached?.length ? <AttachedReferences items={model.attached} /> : null}
      {model.simulated ||
      context.awaitingRefresh ||
      measurementNote ||
      context.unmeasuredExecutions ||
      context.omissions?.length ||
      model.readState === 'error' ? (
        <div className="space-y-1 rounded-lg bg-subtle px-3 py-2 text-caption text-muted-foreground">
          {model.simulated ? <p>{t('simulatedNote')}</p> : null}
          {context.awaitingRefresh ? <p>{t('contextRefresh')}</p> : null}
          {measurementNote ? <p>{measurementNote}</p> : null}
          {context.unmeasuredExecutions ? (
            <p>{t('unmeasuredExecutions', { count: context.unmeasuredExecutions })}</p>
          ) : null}
          {context.omissions?.length ? (
            <p className="break-words">
              {t('missingCoverage')}:{' '}
              {context.omissions.map((reason) => t(`omission.${reason}`)).join(' · ')}
            </p>
          ) : null}
          {model.readState === 'error' ? (
            <Button variant="tertiary" onClick={model.retryRead}>
              {t('retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {model.reserveTokens != null ? (
        <p className="text-caption text-muted-foreground">
          {t('outputReserve', { count: number(model.reserveTokens) })}
        </p>
      ) : null}
      {model.compaction ? <CompactRequest compaction={model.compaction} /> : null}
      <RunLink
        model={model}
        className="flex items-center justify-between gap-2 border-t border-border/60 pt-3 text-caption text-muted-foreground hover:text-foreground"
      >
        {t('contextDetails')}
        <ArrowRight size={14} />
      </RunLink>
    </div>
  );
}
function ContextParts({ context }: { context: ChatWidgetModel['context'] }) {
  const t = useTranslations('Widgets');
  const categoryName = useTranslations('Widgets.category');
  const locale = useLocale();
  const [inputOnly, setInputOnly] = useState(false);
  const { tokens, windowTokens, delta } = context;
  const full = context.coverage === 'request' && context.completeness === 'complete';
  const scale =
    full &&
    context.measurementStage === 'payload' &&
    !!windowTokens &&
    !!tokens &&
    context.parts.every((part) => !part.omission) &&
    context.parts.reduce((sum, p) => sum + p.tokens, 0) === tokens;
  const fit = scale && inputOnly;
  const measures = new Map(context.parts.map((part) => [part.category, part]));
  const shown = CATEGORIES.filter((key) => !full || measures.has(key) || delta?.parts[key]);
  const absent = CATEGORIES.filter((key) => !shown.includes(key));
  const parts = shown.flatMap((key) => measures.get(key) ?? []);
  const signed = (value: number) => value.toLocaleString(locale, { signDisplay: 'exceptZero' });
  return (
    <div className="grid min-w-0 gap-2.5 text-caption">
      {scale ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <fieldset aria-label={t('scale')} className="flex items-center gap-0.5">
            {([false, true] as const).map((input) => (
              <Button
                key={String(input)}
                variant="ghost"
                className="px-2 aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground"
                aria-pressed={fit === input}
                onClick={() => setInputOnly(input)}
              >
                {t(input ? 'inputOnly' : 'fullWindow')}
              </Button>
            ))}
          </fieldset>
          {delta ? (
            <span className="text-muted-foreground tabular-nums">
              {t('previousChange', { value: signed(delta.tokens) })}
            </span>
          ) : null}
        </div>
      ) : null}
      <SegmentBar parts={parts} total={fit ? tokens : full ? windowTokens : tokens} />
      <ul className="grid min-w-0 gap-2">
        {shown.map((category) => {
          const part = measures.get(category);
          const diff = delta?.parts[category];
          return (
            <li
              key={category}
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-sm ${part ? CATEGORY_FILL[category] : 'bg-border'}`}
                />
                {categoryName(category)}
              </span>
              <span className="ml-auto flex max-w-full flex-wrap items-baseline justify-end gap-x-2 text-right tabular-nums">
                {diff ? (
                  <span
                    className="text-muted-foreground"
                    title={t('categoryDelta', { value: signed(diff) })}
                  >
                    <span aria-hidden>{signed(diff)}</span>
                    <span className="sr-only">{t('categoryDelta', { value: signed(diff) })}</span>
                  </span>
                ) : null}
                {fit && tokens && part ? (
                  <span className="min-w-10 text-muted-foreground">
                    {(part.tokens / tokens).toLocaleString(locale, {
                      style: 'percent',
                      maximumFractionDigits: 1,
                    })}
                  </span>
                ) : null}
                <span className={part ? 'min-w-10' : 'text-muted-foreground'}>
                  {part ? (
                    `${number(part.tokens)}${part.omission ? ` · ${t('measurementPartial')}` : ''}`
                  ) : full ? (
                    t('notInRequest')
                  ) : (
                    <>
                      <span aria-hidden>—</span>
                      <span className="sr-only">{t('notMeasured')}</span>
                    </>
                  )}
                </span>
              </span>
            </li>
          );
        })}
        {context.freeTokens != null ? (
          <li className="mt-1 flex justify-between gap-3 border-t border-border/60 pt-2 text-muted-foreground">
            <span>{t(context.freeTokens < 0 ? 'estimatedOverage' : 'estimatedRemaining')}</span>
            <span className={`tabular-nums ${context.freeTokens < 0 ? 'text-warning' : ''}`}>
              {number(Math.abs(context.freeTokens))}
            </span>
          </li>
        ) : null}
      </ul>
      {absent.length ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer rounded-sm py-1">
            {t('absentParts', { count: absent.length })}
          </summary>
          <p className="mt-1 leading-relaxed">
            {absent.map((key) => categoryName(key)).join(' · ')}
          </p>
        </details>
      ) : null}
    </div>
  );
}
export function ContextGauge({ percent, size = 16 }: { percent: number | null; size?: number }) {
  const radius = 7;
  const length = 2 * Math.PI * radius;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className="shrink-0">
      <circle cx="10" cy="10" r={radius} fill="none" className="stroke-border" strokeWidth="2.5" />
      {percent != null ? (
        <circle
          cx="10"
          cy="10"
          r={radius}
          fill="none"
          className={percent >= 90 ? 'stroke-warning' : 'stroke-primary'}
          strokeWidth="2.5"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - Math.min(100, Math.max(0, percent)) / 100)}
          strokeLinecap="round"
          transform="rotate(-90 10 10)"
        />
      ) : null}
    </svg>
  );
}
export function SegmentBar({
  parts,
  total,
}: {
  parts: { category: string; tokens: number }[];
  total: number | null;
}) {
  const sum = parts.reduce((value, part) => value + part.tokens, 0);
  if (!sum) return null;
  const denominator = Math.max(sum, total ?? 0);
  return (
    <div className="flex h-2 gap-px overflow-hidden rounded-full bg-border/60" aria-hidden="true">
      {parts
        .filter((part) => part.tokens > 0)
        .map((part) => (
          <span
            key={part.category}
            className={`h-full ${CATEGORY_FILL[part.category] ?? CATEGORY_FILL.other}`}
            style={{ width: `${(part.tokens / denominator) * 100}%` }}
          />
        ))}
    </div>
  );
}
export function AgentsDetail({ model }: { model: ChatWidgetModel }) {
  const t = useTranslations('Widgets');
  const ts = usePresenceWord();
  if (!model.agents) return null;
  return (
    <>
      <DetailTitle>{t('agentsHeading')}</DetailTitle>
      <p className="mt-2 text-caption text-muted-foreground">
        {[
          t('agents', model.agents),
          model.agents.waiting ? t('agentsWaiting', { count: model.agents.waiting }) : null,
          model.agents.failed ? t('agentsFailed', { count: model.agents.failed }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {model.agentRows.length ? (
        <ul className="mt-3 space-y-1">
          {model.agentRows.map((agent) => (
            <li key={agent.id} className="flex items-center justify-between gap-2 py-1">
              <span className="truncate">{agent.name}</span>
              <span className="text-caption text-muted-foreground">{ts(agent.status)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <RunLink
        model={model}
        className="mt-3 flex items-center justify-between border-t border-border/60 pt-3 text-caption text-muted-foreground hover:text-foreground"
      >
        {t('allAgents')}
        <ArrowRight size={14} />
      </RunLink>
    </>
  );
}

const changesReadout = cn(
  'inline-flex min-h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-caption text-muted-foreground transition-colors hover:bg-hover hover:text-foreground pointer-coarse:min-h-11',
  focusRing,
);

export function ChangesChip({ model }: { model: ChatWidgetModel }) {
  const t = useTranslations('Widgets');
  const format = useFormatter();
  const {
    sessionId,
    runId,
    changesLabel,
    changeRows = [],
    changeAdditions,
    changeDeletions,
  } = model;
  if (!runId) return null;
  const counted = changeAdditions != null && changeDeletions != null;
  const added = counted && changeAdditions > 0;
  const removed = counted && changeDeletions > 0;
  const text =
    changesLabel === 'error'
      ? t('changesError')
      : model.changeFiles == null
        ? t('changesUnavailable')
        : t('changes', { count: model.changeFiles });
  const summary = (
    <>
      <FileDiff size={14} aria-hidden className="shrink-0 @max-sm/composer-surface:hidden" />
      <span className="whitespace-nowrap">{text}</span>
      {added || removed ? (
        <span
          aria-hidden
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums @max-xl/composer-surface:hidden"
        >
          {added ? <span className="text-success">+{format.number(changeAdditions)}</span> : null}
          {removed ? (
            <span className="text-destructive">−{format.number(changeDeletions)}</span>
          ) : null}
        </span>
      ) : null}
    </>
  );
  if (changesLabel !== 'provisional' || !changeRows.length) {
    return (
      <Link
        to="/sessions/$sessionId/review"
        params={{ sessionId }}
        search={{ scope: 'run', runId }}
        data-testid="run-changes-chip"
        className={changesReadout}
      >
        {summary}
      </Link>
    );
  }
  return (
    <RunFilePicker
      key={`${sessionId}:${runId}`}
      sessionId={sessionId}
      runId={runId}
      files={changeRows}
      description={[
        t('changesProvisional'),
        added && t('changesAddedLines', { count: changeAdditions }),
        removed && t('changesRemovedLines', { count: changeDeletions }),
      ]
        .filter(Boolean)
        .join(', ')}
    >
      {summary}
    </RunFilePicker>
  );
}

function RunFilePicker({
  sessionId,
  runId,
  files,
  description,
  children,
}: {
  sessionId: string;
  runId: string;
  files: NonNullable<ChatWidgetModel['changeRows']>;
  description: string;
  children: ReactNode;
}) {
  const t = useTranslations('Widgets');
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-testid="run-changes-chip"
        aria-description={description}
        className={cn(changesReadout, open && 'bg-hover text-foreground')}
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" width="lg" padding="compact">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-2 pt-1 pb-1.5">
          <PopoverTitle className="text-caption text-muted-foreground">
            {t('changesProvisional')}
          </PopoverTitle>
          <Link
            to="/sessions/$sessionId/review"
            params={{ sessionId }}
            search={{ scope: 'run', runId }}
            onClick={() => setOpen(false)}
            className={cn(
              'inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg text-caption text-foreground hover:underline pointer-coarse:min-h-11',
              focusRing,
            )}
          >
            {t('reviewAll')}
            <ArrowRight size={14} aria-hidden />
          </Link>
        </div>
        <ScrollArea
          scrollFade
          scrollFadePadding={false}
          className="-mx-1 mt-1"
          viewportClassName={cn(
            'max-h-72 focus-visible:mask-none! has-focus-visible:mask-none!',
            focusRingInset,
          )}
        >
          <ul className="m-0 list-none p-1">
            {open &&
              files.map((file) => (
                <li key={file.path}>
                  <FileChangeRow
                    file={file}
                    className="text-foreground"
                    reserveReviewMark={false}
                    onChoose={() => setOpen(false)}
                    render={
                      <Link
                        to="/sessions/$sessionId/review"
                        params={{ sessionId }}
                        search={{ scope: 'run', runId, file: file.path }}
                      />
                    }
                  />
                </li>
              ))}
          </ul>
        </ScrollArea>
      </PopoverPopup>
    </Popover>
  );
}
export function RunLink({
  model,
  executionId,
  respond = false,
  ...props
}: {
  model: ChatWidgetModel;
  executionId?: string;
  /** A request to answer the run: its run page opens the response area. */
  respond?: boolean;
} & ComponentProps<'a'>) {
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: model.sessionId }}
      search={(previous: SessionSearch): SessionSearch => ({
        ...previous,
        ...(previous.run !== model.runId
          ? { execution: undefined, artifact: undefined, result: undefined, message: undefined }
          : {}),
        panel: 'run',
        run: model.runId ?? undefined,
        view: 'run',
        respond: respond || undefined,
        ...(executionId
          ? { execution: executionId, artifact: undefined, result: undefined, atSeq: undefined }
          : {}),
      })}
      resetScroll={false}
      {...props}
    />
  );
}
/** The plan's done count, as the activity bar and its panel say it. */
export function planCount(
  status: ChatWidgetModel['plan']['status'],
  t: ReturnType<typeof useTranslations<'Widgets'>>,
) {
  return 'completed' in status
    ? t(
        status.state === 'ready' && !status.runFinished && status.planFinished
          ? 'planRunning'
          : 'planCount',
        { done: status.completed, total: status.total },
      )
    : status.state === 'loading'
      ? t('planLoading')
      : t('planError');
}

/**
 * What the presented run's state changes say to assistive tech: what waits on the person or
 * went wrong, and the run's state as it changes. Nothing else is announced (composer-flow.md
 * "보안·성능·접근성"): no clock, no count.
 */
export function ActivityAnnouncements({ model }: { model: ChatWidgetModel | null }) {
  const t = useTranslations('Widgets');
  if (!model?.runId) return null;
  return (
    <>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {model.action.visible ? actionLabel(model, t) : ''}
      </p>
      <RunStatusAnnouncement
        runId={model.runId}
        presence={model.presence ?? null}
        ready={model.readState === 'ready'}
      />
    </>
  );
}

/** What the run needs, in words: the first waiting question by its title, else the kind. */
export function actionLabel(
  model: ChatWidgetModel,
  t: ReturnType<typeof useTranslations<'Widgets'>>,
) {
  return (
    (model.action.summary === 'question' && model.questionNotice) ||
    actionCopy(model.action)
      .map((key) => (key === 'actionMixed' ? t(key, { count: model.action.count }) : t(key)))
      .join(' · ')
  );
}

/**
 * A failure or an unconfirmed outcome no card answers (chat-widgets-contract "컴포저"): the
 * activity bar says it in its warning tone and leads to the run's own place. A failed run is
 * told by its turn while that turn is the latest, and a run that completed with failed steps
 * says so once, beside them.
 */
export function unansweredAttention(model: ChatWidgetModel | null) {
  if (!model?.runId || !model.action.visible || model.action.needsUser) return false;
  return !(
    model.action.summary === 'failure' &&
    (model.action.completedWithFailures || model.lastRun)
  );
}

/** The context in the activity bar's panel: the share of the window, and compaction. */
/** Whether the activity panel has a context section: something measured, or something to do. */
export function activityContextShown(model: ChatWidgetModel | null | undefined): boolean {
  if (!model?.runId) return false;
  const { context, compaction } = model;
  return Boolean(
    context.percent != null ||
      context.tokens != null ||
      compaction?.phase ||
      (compaction && !compaction.reason),
  );
}

export function activityPlanShown(model: ChatWidgetModel | null | undefined): boolean {
  return Boolean(model?.live && model.runId && model.plan.status.state !== 'hidden');
}
export function ActivityContext({ model }: { model: ChatWidgetModel }) {
  const t = useTranslations('Widgets');
  const tr = useTranslations('RunStatus');
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!model.runId) return null;
  const { context, compaction } = model;
  const phase = compaction?.phase ?? null;
  const running = phase === 'queued' || phase === 'started';
  const compactable = Boolean(compaction && !compaction.reason);
  // Nothing measured and nothing to do: no section.
  if (!activityContextShown(model)) return null;
  return (
    <section
      aria-label={t('context')}
      data-testid="activity-context"
      className="flex flex-col gap-1 border-t border-border/60 pt-2.5"
    >
      <div className="flex min-h-7 min-w-0 items-center gap-3 text-caption text-muted-foreground">
        <span className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('context')}
        </span>
        {context.percent != null ? (
          <Meter
            value={(context.barPercent ?? context.percent) / 100}
            color={context.percent >= 90 ? 'var(--warning)' : 'var(--emphasis)'}
            label={contextLabel(context, t, locale)}
            className="w-24 shrink-0"
          />
        ) : null}
        <span className="min-w-0 truncate tabular-nums">
          {[
            context.percent != null ? `${context.percent}%` : contextLabel(context, t, locale),
            context.tokens != null
              ? context.windowTokens
                ? `${compactNumber(context.tokens, locale)} / ${compactNumber(context.windowTokens, locale)} ${t('tokens')}`
                : `${compactNumber(context.tokens, locale)} ${t('tokens')}`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {/* Compaction only where it can be sent: a run with one open execution. */}
        {compaction && !compaction.reason ? (
          <Button
            variant="ghost"
            className="ml-auto shrink-0"
            title={tr('compactHint')}
            disabled={busy || compaction.pending || running}
            onClick={() => {
              setBusy(true);
              setError(null);
              void compaction
                .request()
                .then((failure) => setError(failure))
                .finally(() => setBusy(false));
            }}
          >
            {tr('compactRequest')}
          </Button>
        ) : null}
      </div>
      {phase ? (
        <p role="status" className="text-caption text-muted-foreground">
          {tr(`compactPhase.${phase}`)}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** A bare status whose presence works with no detail beside it. */
function workingAlone(status: string | null | undefined) {
  const presence = status ? statusPresence(status) : null;
  return presence?.kind === 'working' && !presence.detail;
}

function rememberPlanHeight(list: HTMLDivElement | null) {
  if (!list || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => {
    const height = list.scrollHeight;
    if (height) list.style.setProperty('--plan-rows', `${height}px`);
  });
  observer.observe(list);
  return () => observer.disconnect();
}

export function ComposerPlan() {
  const model = useChatWidget();
  const t = useTranslations('Widgets');
  const status = model?.plan.status;
  const plan = status?.state === 'ready' ? status.plan : null;
  if (!model?.live || !model.runId || !status || status.state === 'hidden') return null;
  const body = (
    <>
      {status.state === 'stale-criteria' || status.state === 'stale-attempt' ? (
        <p className="mb-2 text-caption text-warning">
          {t(status.state === 'stale-attempt' ? 'planOldAttempt' : 'planStale')}
        </p>
      ) : null}
      {status.state === 'loading' ? (
        <p className="flex h-[var(--plan-rows,2rem)] items-center text-caption text-muted-foreground">
          {t('planLoading')}
        </p>
      ) : null}
      {status.state === 'error' || status.state === 'mismatch' ? (
        <div className="flex items-center justify-between gap-2 pb-2 text-caption">
          <p className="text-warning">
            {t(status.state === 'mismatch' ? 'planMismatch' : 'planError')}
          </p>
          <Button variant="tertiary" onClick={() => model.plan.retry()}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {plan ? (
        <AgentSteeringPlan
          steps={plan.items.map((item) => ({
            id: item.id,
            title: item.title,
            status:
              item.status === 'completed'
                ? 'done'
                : item.status === 'in_progress'
                  ? 'active'
                  : 'pending',
          }))}
          // The plan runs while its Run and its owner both work on their own (presence.md): a
          // detail (waiting for agents or a reply) or any other state is a wait.
          status={
            workingAlone(model.plan.runStatus) && workingAlone(model.plan.ownerStatus)
              ? 'running'
              : 'waiting'
          }
          labels={{ plan: t('planHeading') }}
          statusLabel={(state) =>
            t(state === 'done' ? 'completed' : state === 'active' ? 'in_progress' : 'pending')
          }
          wrapTitles
          className="px-0 pb-0"
        />
      ) : null}
    </>
  );
  return (
    <section
      aria-label={t('planHeading')}
      data-testid="composer-work-plan"
      className="flex min-w-0 flex-col gap-1"
    >
      <div className="flex min-h-7 min-w-0 items-center gap-2 text-caption text-muted-foreground">
        <span className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('planHeading')}
        </span>
        {status.state === 'ready' ? (
          <span className="ml-auto shrink-0 tabular-nums">{planCount(status, t)}</span>
        ) : null}
      </div>
      <div
        ref={plan ? rememberPlanHeight : undefined}
        data-testid="work-plan-items"
        className="work-plan-items max-h-[min(16rem,30dvh)] overflow-y-auto overscroll-contain"
      >
        {body}
      </div>
    </section>
  );
}
