import type { ProofBriefView } from '@corral/contracts';
import { openRunArchive, publicRunAt } from '@corral/core';
import { executionViewPresence, projectionPresence } from '@corral/react';
import {
  Badge,
  Button,
  describeEvent,
  EmptyState,
  EventText,
  fontWeights,
  PresenceBadge,
  Slider,
} from '@corral/react/components';
import { ChevronLeft, ChevronRight, FolderOpen } from '@corral/react/icons';
import { lazy, Suspense, use, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { sampleReplay } from '../../demo/sampleReplay.ts';

const AnswerBlocks = lazy(() =>
  import('@corral/react/artifacts').then((module) => ({ default: module.AnswerBlocks })),
);

type Archive = Extract<ReturnType<typeof openRunArchive>, { visibility: 'public' }>;
type Failure =
  | { kind: 'unsupportedVersion'; version: string }
  | { kind: 'private' }
  | { kind: 'invalid' }
  | { kind: 'timelineOnly' };

const field = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

function readArchive(value: unknown): Archive | Failure {
  if (field(value, 'visibility') === 'private') return { kind: 'private' };
  const version = field(value, 'formatVersion');
  if (field(value, 'format') === 'corral-history' && typeof version === 'number' && version !== 1)
    return { kind: 'unsupportedVersion', version: String(version) };
  let archive: ReturnType<typeof openRunArchive>;
  try {
    archive = openRunArchive(value);
  } catch {
    return { kind: 'invalid' };
  }
  if (archive.visibility !== 'public') return { kind: 'private' };
  if (archive.events.some((event) => !('payload' in event))) return { kind: 'timelineOnly' };
  return archive;
}

const isFailure = (value: Archive | Failure): value is Failure => 'kind' in value;
const scrubbed = 'redacted';

export function ReplayViewer({ sample }: { sample: boolean }) {
  const t = useTranslations('ReplayArchive');
  const sampleData = sample ? use(sampleReplay()) : null;
  const sampleArchive = useMemo(() => {
    const read = sampleData === null ? null : readArchive(sampleData);
    return read && !isFailure(read) ? read : null;
  }, [sampleData]);
  const [file, setFile] = useState<{ name: string; archive: Archive } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [seq, setSeq] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const open = async (chosen: File) => {
    let value: unknown;
    try {
      value = JSON.parse(await chosen.text());
    } catch {
      setFailure({ kind: 'invalid' });
      return;
    }
    const read = readArchive(value);
    if (isFailure(read)) {
      setFailure(read);
      return;
    }
    setFailure(null);
    setSeq(null);
    setFile({ name: chosen.name, archive: read });
  };

  const shown = file
    ? { ...file, sample: false }
    : sampleArchive
      ? { name: t('sampleTitle'), archive: sampleArchive, sample: true }
      : null;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          aria-label={t('openFile')}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const [chosen] = event.target.files ?? [];
            event.target.value = '';
            if (chosen) void open(chosen);
          }}
        />
        <Button variant="tertiary" leadingIcon={FolderOpen} onClick={() => input.current?.click()}>
          {t('openFile')}
        </Button>
      </div>
      {failure ? (
        <p role="alert" className="text-body text-destructive">
          {failure.kind === 'unsupportedVersion'
            ? t('errors.unsupportedVersion', { version: failure.version })
            : t(`errors.${failure.kind}`)}
        </p>
      ) : null}
      {shown ? (
        <Replay
          key={shown.name}
          name={shown.name}
          sample={shown.sample}
          archive={shown.archive}
          seq={seq}
          onSeq={setSeq}
        />
      ) : (
        <EmptyState title={t('empty')} />
      )}
    </div>
  );
}

function Replay({
  name,
  sample,
  archive,
  seq,
  onSeq,
}: {
  name: string;
  sample: boolean;
  archive: Archive;
  seq: number | null;
  onSeq: (seq: number) => void;
}) {
  const t = useTranslations('ReplayArchive');
  const headingId = useId();
  const total = archive.events.length;
  const current = Math.min(Math.max(seq ?? total, total ? 1 : 0), total);
  const events = useMemo(
    () => archive.events.slice(0, current).flatMap((event) => ('payload' in event ? [event] : [])),
    [archive, current],
  );
  const projection = useMemo(() => publicRunAt(archive, current), [archive, current]);
  const steps = projection.executionOrder.flatMap((id) => projection.executions[id] ?? []);
  const stepNumber = new Map(steps.map((step, index) => [step.executionId, index + 1]));
  const nodeStep = new Map(steps.map((step, index) => [step.nodeId, index + 1]));
  const named = (number: number | undefined) => (number ? t('step', { number }) : scrubbed);
  const labelOf = (id: string | undefined) => named(id ? stepNumber.get(id) : undefined);
  const nodeLabel = (id: string) => named(nodeStep.get(id));
  const results = Object.values(projection.artifacts);
  const at = archive.events[current - 1];
  const event = at && 'payload' in at ? at : null;
  const said = event ? describeEvent(event, labelOf, nodeLabel) : null;
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2
          id={headingId}
          className="min-w-0 truncate text-subtitle"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {name}
        </h2>
        {sample ? (
          <Badge color="amber" data-sample="">
            {t('sampleBadge')}
          </Badge>
        ) : null}
        <PresenceBadge presence={projectionPresence(projection, events)} />
      </div>
      {sample ? <p className="text-caption text-muted-foreground">{t('sampleNote')}</p> : null}
      {total ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('previous')}
            disabled={current <= 1}
            onClick={() => onSeq(current - 1)}
          >
            <ChevronLeft />
          </Button>
          <div className="min-w-40 flex-1">
            <Slider
              value={current}
              min={1}
              max={total}
              step={1}
              variant="scrubber"
              label={t('slider')}
              onChange={(value) => onSeq(Array.isArray(value) ? value[0] : value)}
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('next')}
            disabled={current >= total}
            onClick={() => onSeq(current + 1)}
          >
            <ChevronRight />
          </Button>
          <p className="flex basis-full flex-wrap items-baseline gap-x-2 text-caption text-muted-foreground">
            <span data-testid="replay-position" className="tabular-nums">
              {t('position', { seq: current, total })}
            </span>
            {event && said && !Object.values(said.values).includes(scrubbed) ? (
              <span data-testid="replay-event">
                <EventText event={event} labelOf={labelOf} nodeLabel={nodeLabel} />
              </span>
            ) : null}
          </p>
        </div>
      ) : null}
      <div className="grid min-w-0 gap-6 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
            {t('steps')}
          </h3>
          {projection.forkedFrom ? (
            <p className="text-caption text-muted-foreground">
              {t('forked', { round: projection.forkedFrom.round ?? 'none' })}
            </p>
          ) : null}
          <ol className="flex flex-col gap-1">
            {steps.map((step, index) => (
              <li key={step.executionId} className="flex items-center gap-2 text-body">
                <span className="min-w-0 flex-1">{t('step', { number: index + 1 })}</span>
                <PresenceBadge presence={executionViewPresence(step)} />
              </li>
            ))}
          </ol>
          <p className="text-caption text-muted-foreground tabular-nums">
            {t('requests', { count: Object.keys(projection.modelCalls).length })}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
            {t('results')}
          </h3>
          {results.length ? (
            <ul className="flex flex-col gap-1">
              {results.map((result) => {
                const number = stepNumber.get(result.authorExecutionId);
                return (
                  <li
                    key={result.artifactVersionId}
                    data-testid="replay-result"
                    className="flex items-center gap-2 text-body"
                  >
                    <span className="min-w-0 flex-1 tabular-nums">
                      {number
                        ? t('result', { number, version: result.version })
                        : t('version', { version: result.version })}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {t(result.bodyAvailable === false ? 'body.cleared' : 'body.redacted')}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-caption text-muted-foreground">{t('noResults')}</p>
          )}
        </div>
      </div>
      {archive.meetingDecision ? (
        <section data-testid="replay-meeting" className="flex min-w-0 flex-col gap-1">
          <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
            {t('meeting')}
          </h3>
          <p className="text-caption text-muted-foreground">
            {t('meetingLine', {
              hash: archive.meetingDecision.decisionVersionHash.slice(0, 7),
              linked: archive.meetingDecision.linkedCriteria,
              leftOut: archive.meetingDecision.leftOut,
            })}
          </p>
        </section>
      ) : null}
      {archive.proofBrief ? <ProofSummary proof={archive.proofBrief} /> : null}
    </section>
  );
}

function ProofSummary({ proof }: { proof: ProofBriefView }) {
  const t = useTranslations('ReplayArchive');
  const changes = (change: string) =>
    proof.checksCompare.rows.filter((row) => row.change === change).length;
  return (
    <section data-testid="replay-proof" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('proof')}
      </h3>
      <ul className="flex flex-col gap-0.5 text-caption text-muted-foreground">
        <li>{t(`verdict.${proof.latestVerdict ?? 'none'}`)}</li>
        <li>
          {t('criteria', {
            count: proof.criteriaMatrix.rows.length,
            findings: proof.criteriaMatrix.rows.flatMap((row) =>
              row.reviewFindings.filter((finding) => finding.severity === 'required'),
            ).length,
          })}
        </li>
        <li>
          {t('checks', {
            newlyFailing: changes('newly_failing'),
            fixed: changes('fixed'),
            unchanged: changes('unchanged'),
          })}
        </li>
        <li>{t('captures', { count: proof.visualCompare.pairs.length })}</li>
      </ul>
      {proof.extraBlocks.length ? (
        <Suspense fallback={null}>
          <AnswerBlocks blocks={proof.extraBlocks} />
        </Suspense>
      ) : null}
    </section>
  );
}
