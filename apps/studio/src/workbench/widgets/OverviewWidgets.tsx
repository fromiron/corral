import { executionPresence, type PresenceKind } from '@corral/react';
import {
  AgentIdentity,
  type AgentStatus,
  AgentStatusLabel,
  Banner,
  BannerActions,
  BannerTitle,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardGroup,
  CardHeader,
  CardMedia,
  CardTitle,
  fontWeights,
  Meter,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Sparkline,
  Tooltip,
  usePresenceWord,
} from '@corral/react/components';
import {
  ArrowLeft,
  Bot,
  Brain,
  ChevronRight,
  Coins,
  FileDiff,
  FileText,
  LayoutGrid,
  type LucideIcon,
} from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'use-intl';
import { LivePreviewRows, useLivePreviews } from '../livePreviews.tsx';
import { PresenceMark } from '../PresenceMark.tsx';
import {
  AgentsDetail,
  ContextDetail,
  chipClass,
  compactNumber,
  contextLabel,
  measurementWord,
  RunLink,
} from './ChatWidgets.tsx';
import { SessionStats } from './SessionStats.tsx';
import {
  actionCopy,
  actionTone,
  type OverviewWidget,
  overviewWidgets,
  type UsageSummary,
} from './selectors.ts';
import { type ChatWidgetModel, useChatWidget } from './useChatWidgets.tsx';

/** Supporting run information stays available on demand at every conversation width. */
export function OverviewAccess({
  toolbar = false,
  compact = false,
}: {
  toolbar?: boolean;
  compact?: boolean;
}) {
  const model = useChatWidget();
  const previews = useLivePreviews();
  if (!model) return null;
  const showsPreview = Boolean(previews?.leases.length || previews?.state === 'failed');
  return (toolbar ? (model.runId ? !model.live : showsPreview) : Boolean(model.runId)) ? (
    <OverviewPopover model={model} compact={compact} />
  ) : null;
}

/** The widgets whose detail opens in Overview's own place. */
export type OverviewDetail = 'context' | 'usage' | 'agents';

/** A single explicit entry to supporting information, without a permanent side column. */
export function OverviewPopover({
  model,
  compact = false,
}: {
  model: ChatWidgetModel;
  compact?: boolean;
}) {
  const t = useTranslations('Widgets');
  const locale = useLocale();
  const [detail, setDetail] = useState<OverviewDetail | null>(null);
  const popup = useRef<{ close(): void; unmount(): void } | null>(null);
  // The occupancy pill's click sets this before the popover opens, so that open shows the detail.
  const fromOccupancy = useRef(false);
  const occupancy = model.context.percent;
  const occupancyName = occupancy != null ? contextLabel(model.context, t, locale) : null;
  return (
    <div className="session-widget-access ml-auto flex shrink-0 items-center justify-end gap-1">
      <Popover
        actionsRef={popup}
        onOpenChange={(open, change) => {
          const occupancyPressed = fromOccupancy.current;
          fromOccupancy.current = false;
          if (open) {
            setDetail(occupancyPressed ? 'context' : null);
            return;
          }
          // Escape steps back from a detail to the widgets first; the next one closes Overview.
          if (detail && change.reason === 'escape-key') {
            change.cancel();
            setDetail(null);
          }
        }}
      >
        {!compact && occupancyName != null && occupancy != null ? (
          <Tooltip content={occupancyName}>
            <PopoverTrigger
              id="composer-context-occupancy"
              data-testid="composer-context-occupancy"
              className={chipClass}
              aria-label={occupancyName}
              onClick={() => {
                fromOccupancy.current = true;
              }}
            >
              {t('contextAbout', { percent: occupancy })}
            </PopoverTrigger>
          </Tooltip>
        ) : null}
        <Tooltip content={t('overview.heading')}>
          <PopoverTrigger
            data-testid="session-summary-trigger"
            aria-label={t('overview.heading')}
            className={chipClass}
          >
            <LayoutGrid size={15} aria-hidden="true" className="shrink-0" />
          </PopoverTrigger>
        </Tooltip>
        <PopoverPopup
          data-testid="session-summary-popup"
          align="end"
          side="top"
          width={detail === 'context' ? 'lg' : 'md'}
          padding="none"
        >
          <OverviewWidgets
            model={model}
            detail={detail}
            onDetail={setDetail}
            onNavigate={() => popup.current?.close()}
          />
        </PopoverPopup>
      </Popover>
    </div>
  );
}

/**
 * Kit components for the next useful action, observed work, then supporting resources.
 * A card opens its existing detail in the widgets' own place, one surface at a time; audit
 * detail stays in the Run pane. Inside the popover, the popover owns which detail is open.
 */
export function OverviewWidgets({
  model,
  detail: chosen,
  onDetail,
  onNavigate,
}: {
  model: ChatWidgetModel;
  detail?: OverviewDetail | null;
  onDetail?: (detail: OverviewDetail | null) => void;
  onNavigate?: () => void;
}) {
  const t = useTranslations('Widgets.overview');
  const [own, setOwn] = useState<OverviewDetail | null>(null);
  const choose = onDetail ?? setOwn;
  const wanted = onDetail ? (chosen ?? null) : own;
  // A detail whose figures went away gives its place back to the widgets.
  const detail =
    (wanted === 'usage' && !model.usage) || (wanted === 'agents' && !model.agents) ? null : wanted;
  const section = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const origin = useRef<OverviewDetail | null>(null);
  // Focus follows the view: into the detail on opening, back to its widget on leaving.
  useLayoutEffect(() => {
    if (detail) {
      origin.current = detail;
      back.current?.focus();
      return;
    }
    const from = origin.current;
    origin.current = null;
    if (from)
      section.current
        ?.querySelector<HTMLElement>(`[data-overview-widget="${from}"] button`)
        ?.focus();
  }, [detail]);
  if (!model.runId) return <LivePreviewRows className="p-3" />;
  if (model.readState === 'error')
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-4 text-body">
        <p>{t('readError')}</p>
        <Button variant="secondary" onClick={model.retryRead}>
          {t('retry')}
        </Button>
        <LivePreviewRows />
      </div>
    );
  return (
    <section
      ref={section}
      data-testid="session-summary-card"
      aria-label={t('heading')}
      className="flex flex-col gap-2 p-3"
    >
      {detail ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape from the detail's own controls steps back, as the popover's Escape does.
        <div
          data-overview-detail={detail}
          className="flex flex-col gap-3"
          onKeyDown={
            onDetail
              ? undefined
              : (event) => {
                  if (event.key !== 'Escape' || event.defaultPrevented) return;
                  event.preventDefault();
                  choose(null);
                }
          }
        >
          <Button
            ref={back}
            variant="ghost"
            className="self-start"
            aria-label={t('back')}
            onClick={() => choose(null)}
          >
            <ArrowLeft aria-hidden="true" />
            {t('heading')}
          </Button>
          {detail === 'context' ? (
            <ContextDetail model={model} onNavigate={onNavigate} />
          ) : detail === 'usage' && model.usage ? (
            <UsageDetail model={model} usage={model.usage} />
          ) : (
            <AgentsDetail model={model} />
          )}
        </div>
      ) : (
        <>
          {overviewWidgets(model).map((widget) => (
            <div key={widget} data-overview-widget={widget}>
              <Widget widget={widget} model={model} open={choose} />
            </div>
          ))}
          <LivePreviewRows />
        </>
      )}
    </section>
  );
}

function Widget({
  widget,
  model,
  open,
}: {
  widget: OverviewWidget;
  model: ChatWidgetModel;
  open: (detail: OverviewDetail) => void;
}) {
  if (widget === 'attention') return <AttentionWidget model={model} />;
  if (widget === 'context') return <ContextWidget model={model} open={() => open('context')} />;
  if (widget === 'usage' && model.usage)
    return <UsageWidget usage={model.usage} open={() => open('usage')} />;
  if (widget === 'results') return <ResultsWidget model={model} />;
  if (widget === 'changes') return <ChangesWidget model={model} />;
  if (widget === 'agents') return <AgentsWidget model={model} open={() => open('agents')} />;
  return null;
}

function AttentionWidget({ model }: { model: ChatWidgetModel }) {
  const t = useTranslations('Widgets');
  const label = actionCopy(model.action)
    .map((key) => (key === 'actionMixed' ? t(key, { count: model.action.count }) : t(key)))
    .join(' · ');
  return (
    <Banner status={actionTone(model.action)} role="note">
      <BannerTitle>{label}</BannerTitle>
      <BannerActions>
        <Button
          variant="secondary"
          render={<RunLink model={model} respond={model.action.needsUser} />}
        >
          {t('actionOpen')}
        </Button>
      </BannerActions>
    </Banner>
  );
}

/** The kit title stacks a hidden copy in a grid cell, so the icon row lives inside it. */
function WidgetTitle({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <CardTitle className="text-caption text-muted-foreground">
      <span className="inline-flex items-center gap-2">
        <Icon size={14} aria-hidden="true" />
        {children}
      </span>
    </CardTitle>
  );
}

/** One widget's frame: an icon and title above its figure. */
function Frame({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <CardHeader>
        <WidgetTitle icon={Icon}>{title}</WidgetTitle>
        <CardAction aria-hidden="true" className="text-muted-foreground">
          <ChevronRight size={14} />
        </CardAction>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </>
  );
}

function Figure({ value, unit }: { value: ReactNode; unit?: ReactNode }) {
  return (
    <p className="flex items-baseline gap-1.5">
      <span
        className="text-body tabular-nums text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {value}
      </span>
      {unit ? <span className="text-caption text-muted-foreground">{unit}</span> : null}
    </p>
  );
}

function ContextWidget({ model, open }: { model: ChatWidgetModel; open: () => void }) {
  const t = useTranslations('Widgets.overview');
  const tw = useTranslations('Widgets');
  const locale = useLocale();
  const { context } = model;
  const summary = contextLabel(context, tw, locale);
  const complete = context.coverage === 'request' && context.completeness === 'complete';
  const meterValue =
    complete &&
    context.tokens != null &&
    context.tokens >= 0 &&
    Number.isFinite(context.tokens) &&
    context.windowTokens != null &&
    Number.isFinite(context.windowTokens) &&
    context.windowTokens > 0
      ? context.tokens / context.windowTokens
      : null;
  const value =
    context.percent != null
      ? `${context.percent}%`
      : context.tokens != null
        ? compactNumber(context.tokens, locale)
        : null;
  return (
    <Card
      data-testid="context-usage-chip"
      label={t('openDetail', { name: t('context') })}
      onClick={open}
    >
      <Frame icon={Brain} title={t('context')}>
        <span className="sr-only">{summary}</span>
        {value ? (
          <Figure
            value={value}
            // Each number once: a percentage is backed by tokens of the window; tokens alone
            // take the window as their unit.
            unit={
              context.tokens != null && context.windowTokens
                ? context.percent != null
                  ? `${compactNumber(context.tokens, locale)} / ${compactNumber(context.windowTokens, locale)}`
                  : `/ ${compactNumber(context.windowTokens, locale)}`
                : context.percent == null
                  ? tw('tokens')
                  : null
            }
          />
        ) : (
          <p aria-hidden="true" className="text-caption text-muted-foreground">
            {measurementWord(context, tw)}
          </p>
        )}
        {meterValue != null && <Meter className="mt-2" value={meterValue} label={summary} />}
      </Frame>
    </Card>
  );
}

function UsageWidget({ usage, open }: { usage: UsageSummary; open: () => void }) {
  const t = useTranslations('Widgets.overview');
  const format = useFormatter();
  return (
    <Card label={t('openDetail', { name: t('usage') })} onClick={open}>
      <Frame icon={Coins} title={t('usage')}>
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <Figure value={format.number(usage.outputTokens)} unit={t('outputTokens')} />
            <p className="mt-0.5 text-caption text-muted-foreground">
              {t('calls', { used: usage.requests })}
            </p>
          </div>
          <CallSparkline values={usage.perCall} />
        </div>
        {usage.unknown > 0 ? (
          <p className="mt-2 text-caption text-warning">
            {t('unknownUsage', { count: usage.unknown })}
          </p>
        ) : null}
      </Frame>
    </Card>
  );
}

/** Output tokens per finished model call; the numbers are also read out. */
function CallSparkline({ values }: { values: number[] }) {
  const t = useTranslations('Widgets.overview');
  if (values.length < 2) return null;
  return (
    <div className="shrink-0" data-testid="usage-sparkline">
      <span className="sr-only">{t('perCall', { values: values.join(', ') })}</span>
      <Sparkline values={values} width={64} height={24} area={false} />
    </div>
  );
}

function UsageDetail({ model, usage }: { model: ChatWidgetModel; usage: UsageSummary }) {
  const t = useTranslations('Widgets.overview');
  const tb = useTranslations('Usage');
  const format = useFormatter();
  const cost = model.cost;
  const costLines = cost
    ? [
        cost.pricedCalls > 0
          ? tb('costEstimate', {
              usd: format.number(cost.usd, {
                style: 'currency',
                currency: 'USD',
                maximumFractionDigits: cost.usd < 1 ? 4 : 2,
              }),
            })
          : null,
        cost.subscriptionCalls > 0 ? tb('costSubscription') : null,
        cost.unknownCalls > 0 ? tb('costUnknown', { count: cost.unknownCalls }) : null,
      ].filter((line): line is string => Boolean(line))
    : [];
  const rows: [string, string][] = [
    [t('spent'), format.number(usage.outputTokens)],
    [t('modelCalls'), String(usage.requests)],
    ...(usage.input
      ? ([
          [tb('inputTokens'), format.number(usage.input.tokens)],
          [
            tb('cachedInput'),
            usage.input.cached == null
              ? tb('cacheNotReported')
              : usage.input.cacheShare == null
                ? format.number(usage.input.cached)
                : tb('cachedShare', {
                    tokens: format.number(usage.input.cached),
                    share: format.number(usage.input.cacheShare, {
                      style: 'percent',
                      maximumFractionDigits: 0,
                    }),
                  }),
          ],
        ] as [string, string][])
      : []),
  ];
  return (
    <div data-testid="usage-detail" className="flex flex-col gap-3 text-body">
      <p style={{ fontVariationSettings: fontWeights.semibold }}>{t('usage')}</p>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="text-right tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {model.runIds?.length ? <SessionStats runIds={model.runIds} /> : null}
      {usage.inputUnreported > 0 ? (
        <p className="text-caption text-muted-foreground">
          {tb('inputUnreported', { count: usage.inputUnreported })}
        </p>
      ) : null}
      {model.simulated ? (
        <p className="text-caption text-muted-foreground">{t('simulatedUsage')}</p>
      ) : null}
      {usage.unknown > 0 ? (
        <p className="text-caption text-warning">{t('unknownUsage', { count: usage.unknown })}</p>
      ) : null}
      {usage.input && usage.input.cached != null && usage.input.cacheUnreported > 0 ? (
        <p className="text-caption text-muted-foreground">
          {tb('cacheUnreported', { count: usage.input.cacheUnreported })}
        </p>
      ) : null}
      {costLines.length || cost?.simulated ? (
        <p className="text-caption text-muted-foreground">
          {(costLines.length ? costLines : [tb('costSimulated')]).join(' · ')}
        </p>
      ) : null}
      <Button variant="secondary" render={<RunLink model={model} />}>
        {t('openRun')}
      </Button>
    </div>
  );
}

function ResultsWidget({ model }: { model: ChatWidgetModel }) {
  const t = useTranslations('Widgets.overview');
  const navigate = useNavigate();
  return (
    <section aria-label={t('results')}>
      <h3 className="px-4 pt-1 text-caption text-muted-foreground">
        {t('results')} · {model.results.length}
      </h3>
      <CardGroup orientation="inline">
        {model.results.map((result) => (
          <Card
            key={result.id}
            label={result.label}
            onClick={() =>
              void navigate({
                to: '/sessions/$sessionId',
                params: { sessionId: model.sessionId },
                search: {
                  panel: 'run',
                  run: model.runId ?? undefined,
                  view: 'results',
                  result: result.id,
                },
              })
            }
          >
            <CardMedia icon={FileText} />
            <CardHeader className="pr-4">
              {/* An inline title is trimmed to its baseline; unclipped, it keeps its descenders
                  and wraps a long name instead of cutting it (as Needs you does). */}
              <CardTitle className="[&>span]:overflow-visible">{result.name}</CardTitle>
              {result.madeBy ? (
                <CardDescription>
                  <span className="text-caption text-muted-foreground">{result.madeBy}</span>
                </CardDescription>
              ) : null}
              <CardAction aria-hidden="true">
                <ChevronRight size={14} />
              </CardAction>
            </CardHeader>
          </Card>
        ))}
      </CardGroup>
    </section>
  );
}

function ChangesWidget({ model }: { model: ChatWidgetModel }) {
  const t = useTranslations('Widgets.overview');
  const tw = useTranslations('Widgets');
  const format = useFormatter();
  const navigate = useNavigate();
  const counted = model.changeAdditions != null && model.changeDeletions != null;
  return (
    <CardGroup orientation="inline">
      <Card
        label={t('openChanges')}
        onClick={() =>
          void navigate({
            to: '/sessions/$sessionId/review',
            params: { sessionId: model.sessionId },
            search: { scope: 'run', runId: model.runId ?? undefined },
          })
        }
      >
        <CardMedia icon={FileDiff} />
        <CardHeader className="pr-4">
          <CardTitle className="[&>span]:overflow-visible">{t('changes')}</CardTitle>
          <CardDescription>
            {model.changesLabel === 'error' ? (
              <span className="text-body text-muted-foreground">{tw('changesError')}</span>
            ) : model.changeFiles == null ? (
              <span className="text-body text-muted-foreground">{tw('changesUnavailable')}</span>
            ) : (
              <span className="flex flex-wrap items-baseline gap-x-2">
                {counted ? (
                  <>
                    <span
                      className="tabular-nums text-success"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      +{format.number(model.changeAdditions ?? 0)}
                    </span>
                    <span
                      className="tabular-nums text-destructive"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      −{format.number(model.changeDeletions ?? 0)}
                    </span>
                  </>
                ) : (
                  <span className="text-caption text-muted-foreground">{t('linesUnknown')}</span>
                )}
                <span className="text-caption text-muted-foreground">
                  {t('files', { count: model.changeFiles })}
                </span>
              </span>
            )}
          </CardDescription>
          <CardAction aria-hidden="true">
            <ChevronRight size={14} />
          </CardAction>
        </CardHeader>
      </Card>
    </CardGroup>
  );
}

// An agent stopped by the person, or on its way there; and an agent whose turn is over.
const STOPPED_KINDS = new Set<PresenceKind>(['cancelled', 'stopping', 'paused', 'pausing']);
const ENDED_KINDS = new Set<PresenceKind>(['succeeded', 'failed', 'cancelled']);

function AgentsWidget({ model, open }: { model: ChatWidgetModel; open: () => void }) {
  const t = useTranslations('Widgets.overview');
  const tw = useTranslations('Widgets');
  const word = usePresenceWord();
  if (!model.agents) return null;
  // What is zero is not counted (presence.md, "한 화면에 한 번").
  const others = [
    model.agents.waiting ? tw('agentsWaiting', { count: model.agents.waiting }) : null,
    model.agents.failed ? tw('agentsFailed', { count: model.agents.failed }) : null,
  ].filter(Boolean);
  const counts = [tw('agents', model.agents), ...others].join(' · ');
  const rows = model.agentRows ?? [];
  const kinds = rows.map((row) => ({
    row,
    presence: executionPresence({
      status: row.status,
      ...(row.awaits ? { awaits: row.awaits } : {}),
    }),
  }));
  const allStopped =
    kinds.length > 0 && kinds.every(({ presence }) => STOPPED_KINDS.has(presence.kind));
  const summaryStatus: AgentStatus =
    model.agents.failed > 0
      ? 'failed'
      : model.agents.waiting > 0
        ? 'waiting'
        : model.agents.working > 0
          ? 'running'
          : allStopped
            ? 'stopped'
            : 'done';
  const active = kinds.filter(({ presence }) => !ENDED_KINDS.has(presence.kind));
  const visible = (active.length ? active : kinds).slice(0, 2);
  return (
    <Card
      data-testid="agent-activity-chip"
      label={t('openDetail', { name: t('agents') })}
      onClick={open}
    >
      <Frame icon={Bot} title={t('agents')}>
        <div className="grid gap-2">
          {model.live ? (
            // Each row tells its state by the kit mark and its accessible name only: the
            // conversation's role row and the activity bar say it in words (presence.md).
            visible.map(({ row, presence }) => (
              <AgentIdentity
                key={row.id}
                name={row.name}
                trailing={<PresenceMark presence={presence} name={word(row.status, row.awaits)} />}
              />
            ))
          ) : (
            <AgentStatusLabel status={summaryStatus} label={tw('agents', model.agents)} />
          )}
          {model.live || others.length ? (
            <p className="text-caption text-muted-foreground">
              {model.live ? counts : others.join(' · ')}
            </p>
          ) : null}
        </div>
      </Frame>
    </Card>
  );
}
