import type { Observation, ObservationReason, RunEvidence } from '@corral/contracts';
import type { ComponentPropsWithoutRef } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { cn, focusRing } from './index.ts';

export type ObservationSection = 'reads' | 'commands' | 'usage';

type Text = ReturnType<typeof useTranslations<'Observation'>>;

const NARROW_HIDDEN = '@max-[52rem]/run-views:hidden';

function shown(
  t: Text,
  observation: Observation | undefined,
  count: number | null,
): { value: string; unobserved: boolean; atLeast: boolean } {
  const level = observation?.level ?? 'observed';
  if (level === 'unobserved') return { value: t('unobserved'), unobserved: true, atLeast: false };
  if (level === 'unavailable')
    return {
      value: t('unavailable', { reason: t(`reason.${observation?.reason ?? 'not_recorded'}`) }),
      unobserved: false,
      atLeast: false,
    };
  if (count === null || (level === 'driver_reported' && count === 0))
    return { value: t('unobserved'), unobserved: true, atLeast: false };
  if (level === 'partial')
    return { value: t('atLeast', { count }), unobserved: false, atLeast: true };
  return { value: count === 0 ? t('none') : String(count), unobserved: false, atLeast: false };
}

export function sharedObservation(evidence: RunEvidence): Observation | null {
  if (evidence.reported?.reads || evidence.reported?.writes || evidence.reported?.commands)
    return null;
  const reads = evidence.levels.fileReads;
  const commands = evidence.levels.commands;
  if (reads.level === 'unobserved' && commands.level === 'unobserved') return reads;
  return reads.level === 'unavailable' &&
    commands.level === 'unavailable' &&
    (reads.reason ?? 'not_recorded') === (commands.reason ?? 'not_recorded')
    ? reads
    : null;
}

export function ObservationCounts({
  evidence,
  modelRequests,
  onOpen,
  failedOnly = false,
}: {
  evidence: RunEvidence | null;
  modelRequests: number;
  onOpen: (section: ObservationSection) => void;
  failedOnly?: boolean;
}) {
  const t = useTranslations('Observation');
  const item = (
    key: string,
    label: string,
    section: ObservationSection,
    observation: Observation | undefined,
    count: number | null,
    report?: number | null,
  ) => {
    const { value, unobserved, atLeast } = shown(t, observation, count);
    const text = report
      ? t(section === 'reads' ? 'reportedReads' : 'reportedCommands', { count: report })
      : `${label} ${value}`;
    return {
      key,
      text,
      section,
      unobserved: !report && unobserved,
      warning: false,
      name:
        !report && atLeast && count !== null && key === 'reads'
          ? `${text}, ${t('readsAtLeastName', { count })}`
          : null,
    };
  };
  const reads = evidence?.levels.fileReads;
  const commands = evidence?.levels.commands;
  const shared = evidence ? sharedObservation(evidence) : null;
  const modelLevel = evidence?.levels.modelRequests;
  const failed =
    evidence && (evidence.counts.failed ?? 0) > 0
      ? [
          {
            key: 'failed',
            text: `${t('failed')} ${evidence.counts.failed}`,
            section: 'commands' as const,
            unobserved: false,
            warning: true,
            name: null,
          },
        ]
      : [];
  if (failedOnly && !failed.length) return null;
  const all = [
    ...(shared
      ? [
          {
            key: 'shared',
            text: stateLine(t, shared, false) ?? '',
            section: 'reads' as const,
            unobserved: shared.level === 'unobserved',
            warning: false,
            name: null,
          },
        ]
      : evidence
        ? [
            item(
              'reads',
              t('reads'),
              'reads',
              reads,
              evidence.counts.readsAtLeast,
              evidence.reported?.reads,
            ),
            item(
              'commands',
              t('commands'),
              'commands',
              commands,
              evidence.counts.commands,
              evidence.reported?.commands,
            ),
          ]
        : []),
    ...failed,
    ...(shared?.level === 'unobserved' && modelLevel?.level === 'unobserved'
      ? []
      : [
          item(
            'modelRequests',
            t('modelRequests'),
            'usage',
            modelLevel?.level === 'unobserved' ? modelLevel : undefined,
            modelRequests,
          ),
        ]),
  ];
  const items = failedOnly ? failed : all;
  const label = t('label');
  if (items.every((entry) => entry.unobserved))
    return (
      // biome-ignore lint/a11y/useSemanticElements: a row of counts, not a fieldset of form controls.
      <div
        role="group"
        aria-label={label}
        className="flex items-center text-caption text-muted-foreground"
      >
        {t('allUnobserved')}
      </div>
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of counts, not a fieldset of form controls.
    <div
      role="group"
      aria-label={label}
      className="flex min-w-0 items-center whitespace-nowrap text-caption text-muted-foreground @max-[52rem]/run-views:gap-2"
    >
      {items.map((entry, index) => (
        <span
          key={entry.key}
          className={cn(
            'inline-flex items-center',
            entry.warning || entry.unobserved ? '' : NARROW_HIDDEN,
          )}
        >
          {index > 0 ? (
            <span aria-hidden="true" className={cn('whitespace-pre', NARROW_HIDDEN)}>
              {' · '}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => onOpen(entry.section)}
            {...(entry.name ? { 'aria-label': entry.name } : {})}
            className={cn(
              'rounded-sm px-0.5 hover:text-foreground',
              entry.warning ? 'text-warning' : '',
              focusRing,
            )}
          >
            {entry.text}
          </button>
        </span>
      ))}
    </div>
  );
}

export function ObservationLine({
  observation,
  ...rest
}: { observation: Observation } & ComponentPropsWithoutRef<'p'>) {
  const t = useTranslations('Observation');
  return (
    <p {...rest} className="text-caption text-muted-foreground">
      {stateLine(t, observation, false)}
    </p>
  );
}

function stateLine(t: Text, observation: Observation, empty: boolean) {
  if (observation.level === 'unobserved' || (observation.level === 'driver_reported' && empty))
    return t('unobservedLine');
  if (observation.level === 'unavailable')
    return t('unavailableLine', {
      reason: t(`reason.${(observation.reason ?? 'not_recorded') satisfies ObservationReason}`),
    });
  return empty && observation.level !== 'partial' ? t('noneLine') : null;
}

export function ObservedReads({ evidence }: { evidence: RunEvidence }) {
  const t = useTranslations('Observation');
  const level = evidence.levels.fileReads;
  const reported = evidence.reported;
  const line = stateLine(
    t,
    level,
    evidence.reads.length === 0 && !reported?.reads && !reported?.writes,
  );
  const summary =
    reported?.reads && reported.writes
      ? t('reportedFiles', { reads: reported.reads, writes: reported.writes })
      : reported?.reads
        ? t('reportedReads', { count: reported.reads })
        : reported?.writes
          ? t('reportedWrites', { count: reported.writes })
          : null;
  return (
    <div className="flex flex-col gap-2 text-caption">
      {summary ? <p>{summary}</p> : null}
      {reported && evidence.reads.length ? (
        <p className="text-muted-foreground">{t('hostVerified')}</p>
      ) : null}
      {line ? <p className="text-muted-foreground">{line}</p> : null}
      {line === null && evidence.reads.length ? (
        <ul className="flex flex-col gap-1">
          {evidence.reads.map((read) => (
            <li
              key={`${read.path}:${read.contentHash}`}
              className="flex flex-wrap items-baseline gap-x-1"
            >
              <span className="break-all font-mono">{read.path}</span>
              {read.level === 'partial' ? (
                <>
                  <span aria-hidden="true" className="text-muted-foreground">
                    ·
                  </span>
                  <span className="text-muted-foreground">{t('partial')}</span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {level.level === 'partial' &&
      level.reason === 'shell_commands' &&
      evidence.counts.commands !== null ? (
        <p className="text-muted-foreground">
          {t('unrecordedReads', { count: evidence.counts.commands })}
        </p>
      ) : null}
    </div>
  );
}

export function ObservedCommands({
  evidence,
  callOf,
  onOpenCall,
}: {
  evidence: RunEvidence;
  callOf?: (command: RunEvidence['commands'][number]) => string | undefined;
  onOpenCall?: (toolCallId: string) => void;
}) {
  const t = useTranslations('Observation');
  const format = useFormatter();
  const reported = evidence.reported;
  const line = stateLine(
    t,
    evidence.levels.commands,
    evidence.commands.length === 0 && !reported?.commands,
  );
  return (
    <div className="flex flex-col gap-2 text-caption">
      {reported?.commands ? <p>{t('reportedCommands', { count: reported.commands })}</p> : null}
      {reported && evidence.commands.length ? (
        <p className="text-muted-foreground">{t('hostVerified')}</p>
      ) : null}
      {line ? <p className="text-muted-foreground">{line}</p> : null}
      {line === null && evidence.commands.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {evidence.commands.map((command) => {
            const changed = command.changedFiles
              ? t('changed', { count: command.changedFiles })
              : null;
            const toolCallId = changed && onOpenCall ? callOf?.(command) : undefined;
            const words = [
              command.program,
              command.exitCode === null ? t('noExit') : t('exit', { code: command.exitCode }),
              ...(command.durationMs === null
                ? []
                : [
                    t('seconds', {
                      value: format.number(command.durationMs / 1000, {
                        maximumFractionDigits: command.durationMs < 1000 ? 3 : 1,
                      }),
                    }),
                  ]),
              ...(changed && !toolCallId ? [changed] : []),
            ].join(' · ');
            return (
              <li key={command.operationId} className="break-words">
                {words}
                {toolCallId && onOpenCall ? (
                  <>
                    {' · '}
                    <button
                      type="button"
                      aria-label={`${command.program} · ${changed}`}
                      onClick={() => onOpenCall(toolCallId)}
                      className={cn(
                        'rounded-sm text-muted-foreground underline underline-offset-2 hover:text-foreground',
                        focusRing,
                      )}
                    >
                      {changed}
                    </button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function useReleasedWords() {
  const t = useTranslations('Observation');
  const format = useFormatter();
  return (releasedAt: string) =>
    t('released', { date: format.dateTime(new Date(releasedAt), { dateStyle: 'medium' }) });
}
