import type { ObservationLevel, RunEvent, RunEvidence, RunResultBundle } from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import { type RunProjection, runVerdict } from '@corral/core';
import {
  contextByAgent,
  type ModelPrices,
  type Presence,
  type RunTrace,
  type TraceCall,
  traceTiming,
  useRunDisplayPast,
} from '@corral/react';
import { Button, EmptyView, PresenceBadge } from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { type ReactNode, useMemo } from 'react';
import { useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import { RunRecord, type SaidText } from './RunRecord.tsx';
import { RunVerdictLine } from './RunVerdictLine.tsx';
import { recoveredCommand } from './runRecord.ts';
import { useRunNamedInChat } from './shownRunView.ts';
import type { PreviewQuestion } from './TraceConsultations.tsx';
import { TraceContext, TraceUsage } from './TraceTelemetry.tsx';
import { TraceWaterfall } from './TraceWaterfall.tsx';
import { toolActions } from './toolFacts.ts';
import { useSpanText } from './trace-clock.ts';

export interface RunSummaryProps {
  previewQuestion?: PreviewQuestion;
  trace: RunTrace | null;
  projection: RunProjection | null;
  events: readonly RunEvent[];
  snapshot: RunSnapshot;
  prices?: ModelPrices | undefined;
  compact?: boolean;
  stateShown?: boolean;
  waterfall?: boolean;
  modelObservation?: ObservationLevel | undefined;
  evidence?: RunEvidence | null | undefined;
  said?: SaidText | undefined;
  hasWords?: ((modelCallId: string) => boolean) | undefined;
  callDetail?: ReactNode;
  handoff?: ReactNode;
  replayAt?: number | undefined;
  selectedExecution?: string | undefined;
  selectedCall?: TraceCall | null;
  onSelectExecution: (executionId: string) => void;
  onSelectCall?: (call: TraceCall) => void;
  onOpenUsage: () => void;
  bundle?: RunResultBundle | null | undefined;
  onReviewChanges?: (() => void) | undefined;
  actions?: ReactNode;
  children?: ReactNode;
}

export function RunSummary({
  previewQuestion,
  trace,
  projection,
  events,
  snapshot,
  prices,
  compact = false,
  stateShown = false,
  waterfall = false,
  modelObservation,
  evidence,
  said,
  hasWords,
  callDetail,
  handoff,
  replayAt,
  selectedExecution,
  selectedCall = null,
  onSelectExecution,
  onSelectCall,
  onOpenUsage,
  bundle,
  onReviewChanges,
  actions,
  children,
}: RunSummaryProps) {
  const t = useTranslations('RunSummary');
  const tv = useTranslations('RunVerdict');
  const span = useSpanText();
  const past = useRunDisplayPast();
  const context = useMemo(
    () => (!compact && !waterfall && projection ? contextByAgent(projection, events) : []),
    [compact, waterfall, projection, events],
  );
  const timing = useMemo(() => (compact ? null : traceTiming(events)), [compact, events]);
  if (!projection) return null;
  const controls = {
    previewQuestion,
    projection,
    snapshot,
    selectedExecution,
    selectedCall,
    onSelectExecution,
    onSelectCall,
  };
  const frame =
    'trace-summary @container/summary mx-auto grid w-full max-w-[1440px] gap-3 px-2 py-2 @min-[40rem]:px-4 @min-[40rem]:py-3';
  if (waterfall)
    return (
      <div className={frame}>
        {trace?.steps.length && timing ? (
          <TraceWaterfall
            {...controls}
            actions={toolActions(evidence ?? null)}
            trace={trace}
            timing={timing}
            replayAt={replayAt}
          />
        ) : (
          <EmptyView title={t('noSteps')} />
        )}
      </div>
    );
  const failures = trace?.failures;
  const recovered = past ? null : recoveredCommand(evidence ?? null);
  const result = bundle?.verdict ?? runVerdict(projection, { checks: { kind: 'not_run' } });
  const notice = (
    <div
      data-trace-failures={failures ? '' : undefined}
      className={
        compact
          ? 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-caption text-muted-foreground empty:hidden'
          : failures
            ? 'trace-failure-notice'
            : 'flex flex-wrap items-center justify-between gap-2 text-body empty:hidden'
      }
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
        <RunVerdictLine
          verdict={result}
          bundle={bundle?.verdict ? bundle : undefined}
          compact={compact}
          stateShown={stateShown}
          modelObservation={modelObservation}
          noRequests={Object.keys(projection.modelCalls).length === 0}
        />
        {recovered ? (
          <span data-recovered-command="" className="min-w-0 truncate">
            <code>{recovered}</code> <span className="text-destructive">{t('commandFailed')}</span>{' '}
            → <span className="text-success">{t('commandPassed')}</span>
          </span>
        ) : null}
      </span>
      {onSelectCall && failures && result.nextAction === 'inspect_failure' ? (
        <Button
          variant="tertiary"
          trailingIcon={ChevronRight}
          data-snapshot-key={compact ? 'first-failure' : undefined}
          onClick={() => onSelectCall(failures.first)}
        >
          {t('openFirstFailure')}
        </Button>
      ) : onReviewChanges && result.nextAction === 'review_changes' ? (
        <Button variant="tertiary" trailingIcon={ChevronRight} onClick={onReviewChanges}>
          {tv('review')}
        </Button>
      ) : null}
    </div>
  );
  return (
    <div data-testid="run-summary" className={compact ? 'grid min-w-0 gap-3 px-4 py-3' : frame}>
      {compact ? handoff : null}
      {notice}
      {!compact && (actions || timing?.critical) ? (
        <div className="flex flex-wrap items-center gap-2">
          {timing?.critical ? (
            <span className="trace-critical-summary">
              {t('criticalPath', { duration: span(timing.critical.durationMs) })}
            </span>
          ) : null}
          {actions ? <div className="ml-auto">{actions}</div> : null}
        </div>
      ) : null}
      {trace?.steps.length ? (
        <RunRecord
          {...controls}
          trace={trace}
          events={events}
          evidence={evidence}
          said={said}
          hasWords={hasWords}
          callDetail={callDetail}
          compact={compact}
          stateShown={compact || stateShown}
        />
      ) : (
        <EmptyView title={t('noSteps')} />
      )}
      {!compact ? (
        <>
          <div className="grid min-w-0 items-start gap-3 @min-[48rem]/summary:grid-cols-2">
            <TraceContext rows={context} projection={projection} snapshot={snapshot} />
            <TraceUsage
              trace={trace}
              projection={projection}
              snapshot={snapshot}
              prices={prices}
              onOpenUsage={onOpenUsage}
            />
          </div>
          {handoff}
        </>
      ) : null}
      {children}
    </div>
  );
}

export function SnapshotRunPresence({ runId, presence }: { runId: string; presence: Presence }) {
  const t = useTranslations('Presence');
  const named = useRunNamedInChat(runId);
  if (!named || !presence.glyph)
    return <PresenceBadge presence={presence} target={`run:${runId}`} />;
  return (
    <>
      <PresenceMark presence={presence} />
      {presence.detailKey ? <span className="text-caption">{t(presence.detailKey)}</span> : null}
    </>
  );
}
