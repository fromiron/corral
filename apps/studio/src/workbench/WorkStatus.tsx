import type { WorkRow, WorkState, WorkspaceStatus } from '@corral/contracts';
import type { PresenceTone } from '@corral/react';
import {
  AgentStatusIcon,
  Button,
  cn,
  focusRingInset,
  fontWeights,
  presenceTextClass,
  useSize,
} from '@corral/react/components';
import { ChevronDown, ChevronRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectName } from '../projects.ts';
import { inboxDestination } from './notifications.ts';
import { useSessionAge } from './useSessionAge.ts';

const SHOWN = 3;
export const ROW_INSET = { default: 'gap-3 px-4 py-3', compact: 'gap-2.5 px-3 py-2' } as const;

type Look = [icon: ComponentProps<typeof AgentStatusIcon>['status'], tone: PresenceTone];
export const WORK_LOOK: Record<WorkState, Look> = {
  approval: ['waiting', 'warning'],
  question: ['waiting', 'warning'],
  secret: ['waiting', 'warning'],
  continue: ['waiting', 'warning'],
  attention: ['waiting', 'warning'],
  uncertain_write: ['waiting', 'warning'],
  uncertain_terminal: ['waiting', 'warning'],
  paused: ['stopped', 'warning'],
  running: ['running', 'active'],
  succeeded: ['done', 'success'],
  failed: ['failed', 'danger'],
  interrupted: ['failed', 'danger'],
  cancelled: ['stopped', 'neutral'],
};

type Fact = 'checksFailed' | 'unapplied' | 'checksPartial' | 'checksWaiting' | 'checksPassed';
const FACT_TONE: Partial<Record<Fact, Look>> = {
  checksFailed: ['failed', 'danger'],
  unapplied: ['done', 'warning'],
  checksPartial: ['done', 'warning'],
};
const CHECK_FACT = {
  fail: 'checksFailed',
  partial: 'checksPartial',
  waiting: 'checksWaiting',
  pass: 'checksPassed',
} as const;

function factsOf({ state, result }: WorkRow): Fact[] {
  if (!result || !OPENS_CONVERSATION.has(state) || state === 'running') return [];
  const checks = result.checks && CHECK_FACT[result.checks];
  return [
    ...(checks === 'checksFailed' ? [checks] : []),
    ...(result.unapplied ? (['unapplied'] as const) : []),
    ...(checks && checks !== 'checksFailed' ? [checks] : []),
  ];
}

export const OPENS_CONVERSATION = new Set<WorkState>([
  'running',
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
]);

export function placeOf({
  state,
  sessionId,
  runId,
  terminalId,
}: Pick<WorkRow, 'state' | 'sessionId' | 'runId' | 'terminalId'>) {
  const conversation = { to: '/sessions/$sessionId', params: { sessionId }, search: {} } as const;
  if (OPENS_CONVERSATION.has(state)) return conversation;
  const kind =
    state === 'uncertain_write' || state === 'uncertain_terminal' ? state : ('decision' as const);
  const detail = state === 'paused' ? { detail: 'paused' } : {};
  return inboxDestination({ kind, sessionId, runId, terminalId, ...detail }) ?? conversation;
}

export function WorkRows({ rows, foot }: { rows: readonly WorkRow[]; foot?: ReactNode }) {
  const t = useTranslations('Assistant');
  const projects = useTranslations('Projects');
  const ago = useSessionAge();
  const { variant, type } = useSize();
  return (
    <div className="min-w-0 overflow-hidden rounded-xl bg-card shadow-surface-3">
      <ul className="m-0 list-none divide-y divide-border p-0">
        {rows.map((row) => {
          const facts = factsOf(row);
          const lead =
            row.state === 'succeeded' ? facts.find((fact) => FACT_TONE[fact]) : undefined;
          const [icon, tone] = (lead && FACT_TONE[lead]) ?? WORK_LOOK[row.state];
          const files = row.state === 'running' ? null : row.result?.changedFiles;
          return (
            <li key={row.sessionId}>
              <Link
                {...placeOf(row)}
                data-work-state={row.state}
                className={cn(
                  'flex min-w-0 items-center transition-colors hover:bg-hover motion-reduce:transition-none',
                  ROW_INSET[variant],
                  focusRingInset,
                )}
              >
                <AgentStatusIcon status={icon} size={16} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className={cn('truncate text-foreground', type.body)}
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {row.title}
                  </span>
                  <span className={cn('truncate text-muted-foreground', type.caption)}>
                    {[
                      projectName(
                        { projectId: row.projectId, name: row.projectName },
                        projects('defaultName'),
                      ),
                      row.at ? ago(row.at) : null,
                      files ? t('fact.files', { count: files }) : null,
                      ...facts.filter((fact) => fact !== lead).map((fact) => t(`fact.${fact}`)),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className={cn('shrink-0', type.caption, presenceTextClass(tone))}>
                  {lead ? t(`fact.${lead}`) : t(`state.${row.state}`)}
                </span>
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          );
        })}
      </ul>
      {foot}
    </div>
  );
}

export const statusRows = ({ waiting, finished, running }: WorkspaceStatus) => [
  ...waiting.rows,
  ...finished.rows,
  ...running.rows,
];

export function WorkStatus({ status }: { status: WorkspaceStatus }) {
  const t = useTranslations('Assistant');
  const [whole, setWhole] = useState(false);
  const { waiting, finished, running } = status;
  const rest = [finished, running].flatMap(({ rows }) => (whole ? rows : rows.slice(0, SHOWN)));
  const folded = finished.rows.length + running.rows.length - rest.length;
  const more = folded + waiting.more + finished.more + running.more;
  return (
    <WorkRows
      rows={[...waiting.rows, ...rest]}
      foot={
        folded || whole ? (
          <Button
            variant="ghost"
            size="compact"
            aria-expanded={whole}
            className="h-9 w-full rounded-none border-t border-border text-muted-foreground"
            onClick={() => setWhole(!whole)}
          >
            {whole ? t('less') : t('more', { count: more })}
            <ChevronDown className={cn('size-3.5', whole && 'rotate-180')} />
          </Button>
        ) : more ? (
          <p className="border-t border-border px-4 py-2 text-center text-caption text-muted-foreground">
            {t('others', { count: more })}
          </p>
        ) : null
      }
    />
  );
}
