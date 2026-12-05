import { type CommandError, type CorralDefinition, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  type ApprovalView,
  canReadArtifactBody,
  type IterationView,
  loopRoundEvidence,
  type RunProjection,
} from '@corral/core';
import {
  criteriaVersions,
  executionViewPresence,
  runFlowExecutionIterationId,
} from '@corral/react';
import {
  Badge,
  type BadgeColor,
  Banner,
  BannerActions,
  BannerDescription,
  BannerTitle,
  Button,
  EmptyState,
  fontWeights,
  formatClock,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  ReviewSummary,
  useNow,
} from '@corral/react/components';
import { GitBranch, Pencil } from '@corral/react/icons';
import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';

export type RoundForkPreview = { eligible: true } | { eligible: false; error: CommandError };

export interface RoundFork {
  offered: (loopId: string) => boolean;
  preview: (loopId: string, round: number) => Promise<RoundForkPreview>;
  start: (loopId: string, round: number) => Promise<void>;
  editTeam: (() => void) | null;
  busy: boolean;
  settingUp: boolean;
  error: string | null;
}

export interface RoundWait {
  approval: ApprovalView;
  loopId: string;
  round: number;
  deadline: string | null;
}

interface LoopRounds {
  loopId: string;
  label: string;
  entries: IterationView[][];
}

const OUTCOME_COLOR: Record<NonNullable<IterationView['outcome']> | 'pending', BadgeColor> = {
  pending: 'gray',
  pass: 'green',
  revise: 'amber',
  inconclusive: 'gray',
  cap_reached: 'amber',
  stalled: 'amber',
  cancelled: 'gray',
};

const UNMATCHED_CRITERIA = new Set(['general', 'review_format']);

export function loopRounds(
  projection: RunProjection | null | undefined,
  definition: CorralDefinition,
): LoopRounds[] {
  if (!projection) return [];
  return definition.nodes.flatMap((node) => {
    if (node.type !== 'loop') return [];
    const rounds = (projection.loopIterations[node.id] ?? []).flatMap(
      (id) => projection.iterations[id] ?? [],
    );
    const entries: IterationView[][] = [];
    for (const round of rounds) {
      const entry = entries.at(-1);
      if (round.no === 1 || !entry) entries.push([round]);
      else entry.push(round);
    }
    return entries.length ? [{ loopId: node.id, label: node.label, entries }] : [];
  });
}

function waitingRound(
  projection: RunProjection,
  definition: CorralDefinition,
  approval: ApprovalView,
): string | null {
  if (approval.tool) return runFlowExecutionIterationId(projection, approval.tool.executionId);
  if (approval.kind === 'breakpoint' && approval.nodeId) {
    const node = definition.nodes.find((item) => item.id === approval.nodeId);
    const loopId = node && 'parentId' in node ? node.parentId : undefined;
    return (
      (loopId &&
        projection.loopIterations[loopId]?.findLast(
          (id) => projection.iterations[id]?.outcome === null,
        )) ||
      null
    );
  }
  for (const id of approval.subjectVersionIds) {
    const author = projection.artifacts[id]?.authorExecutionId;
    const round = author ? runFlowExecutionIterationId(projection, author) : null;
    if (round) return round;
  }
  return null;
}

export function roundWaits(
  projection: RunProjection | null | undefined,
  definition: CorralDefinition,
): RoundWait[] {
  if (
    !projection ||
    TERMINAL_RUN_STATUSES.has(projection.status) ||
    projection.status === 'cancelling'
  )
    return [];
  return Object.values(projection.approvals)
    .flatMap((approval) => {
      if (approval.status !== 'pending') return [];
      const iterationId = waitingRound(projection, definition, approval);
      const iteration = iterationId ? projection.iterations[iterationId] : undefined;
      if (!iteration) return [];
      const holder = Object.values(projection.executions).find((execution) =>
        execution.waitingOn?.targetIds.includes(approval.approvalId),
      );
      return [
        {
          approval,
          loopId: iteration.loopNodeId,
          round: iteration.no,
          deadline: approval.tool?.deadline ?? holder?.waitingOn?.deadline ?? null,
        },
      ];
    })
    .sort((a, b) => (a.deadline ?? '~').localeCompare(b.deadline ?? '~'));
}

export function RunRounds({
  projection,
  current,
  definition,
  waits,
  respond,
  respondCount,
  fork,
  onOpenArtifact,
  onOpenExecution,
}: {
  projection: RunProjection | null;
  current: RunProjection | null;
  definition: CorralDefinition;
  waits: RoundWait[];
  respond: (() => void) | null;
  respondCount: number;
  fork: RoundFork;
  onOpenArtifact: (artifactVersionId: string) => void;
  onOpenExecution: (executionId: string) => void;
}) {
  const loopText = useTranslations('RunLoop');
  const loops = loopRounds(projection, definition);
  const criteria = useMemo(
    () => criteriaVersions(projection, definition),
    [projection, definition],
  );
  const [forking, setForking] = useState<string | null>(null);
  return (
    <div className="mx-auto grid w-full max-w-[1040px] gap-6 px-6 py-5">
      {waits.length ? (
        <RoundWaitBanner
          waits={waits}
          definition={definition}
          respond={respond}
          respondCount={respondCount}
        />
      ) : null}
      {projection && loops.length ? (
        loops.map((loop) => (
          <LoopSection
            key={loop.loopId}
            loop={loop}
            projection={projection}
            current={current}
            definition={definition}
            criteria={criteria}
            fork={fork}
            forking={forking}
            onFork={setForking}
            onOpenArtifact={onOpenArtifact}
            onOpenExecution={onOpenExecution}
          />
        ))
      ) : (
        <EmptyState title={loopText('noIterations')} />
      )}
    </div>
  );
}

function RoundWaitBanner({
  waits,
  definition,
  respond,
  respondCount,
}: {
  waits: RoundWait[];
  definition: CorralDefinition;
  respond: (() => void) | null;
  respondCount: number;
}) {
  const t = useTranslations('LoopRounds');
  const approvals = useTranslations('Approvals');
  const monitor = useTranslations('RunMonitor');
  const now = useNow(
    1000,
    waits.some((wait) => wait.deadline !== null),
  );
  const nameOf = (id: string) => definition.nodes.find((node) => node.id === id)?.label ?? id;
  const what = (approval: ApprovalView) =>
    approval.tool
      ? approvals(
          approval.tool.purpose === 'tool'
            ? 'toolHeading'
            : approval.tool.purpose === 'lsp'
              ? 'lspHeading'
              : 'checkHeading',
        )
      : approvals(`kind.${approval.kind}`, {
          step: approval.nodeId ? nameOf(approval.nodeId) : '',
        });
  const line = (wait: RoundWait) => (
    <>
      {t('waiting', { loop: nameOf(wait.loopId), round: wait.round, what: what(wait.approval) })}
      {wait.deadline ? (
        <span className="tabular-nums">
          {' · '}
          {t('left', { time: formatClock(Date.parse(wait.deadline) - now) })}
        </span>
      ) : null}
    </>
  );
  const [first, ...rest] = waits;
  if (!first) return null;
  return (
    <Banner status="warning" role="note" data-testid="round-waiting">
      <BannerTitle>{line(first)}</BannerTitle>
      {rest.length ? (
        <BannerDescription>
          {rest.map((wait) => (
            <span key={wait.approval.approvalId} className="block">
              {line(wait)}
            </span>
          ))}
        </BannerDescription>
      ) : null}
      {respond ? (
        <BannerActions>
          <Button variant="secondary" onClick={respond}>
            {monitor('respond', { count: respondCount })}
          </Button>
        </BannerActions>
      ) : null}
    </Banner>
  );
}

interface RoundContext {
  projection: RunProjection;
  current: RunProjection | null;
  definition: CorralDefinition;
  criteria: ReturnType<typeof criteriaVersions>;
  fork: RoundFork;
  forking: string | null;
  onFork: (iterationId: string) => void;
  onOpenArtifact: (artifactVersionId: string) => void;
  onOpenExecution: (executionId: string) => void;
}

function LoopSection({ loop, ...context }: RoundContext & { loop: LoopRounds }) {
  const t = useTranslations('LoopRounds');
  const headingId = useId();
  const { projection, definition } = context;
  const nameOf = (id: string) => definition.nodes.find((node) => node.id === id)?.label ?? id;
  const entryLabel = (first: IterationView, index: number) => {
    const parent = first.parentIterationId
      ? projection.iterations[first.parentIterationId]
      : undefined;
    return parent
      ? t('within', { loop: nameOf(parent.loopNodeId), round: parent.no })
      : t('entry', { count: index + 1 });
  };
  return (
    <section aria-labelledby={headingId} className="grid gap-3" data-loop-id={loop.loopId}>
      <h3
        id={headingId}
        className="text-subtitle"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {loop.label}
      </h3>
      {loop.entries.map((entry, index) => (
        <div key={entry[0]?.iterationId ?? index} className="grid gap-2">
          {loop.entries.length > 1 && entry[0] ? (
            <p className="text-caption text-muted-foreground">{entryLabel(entry[0], index)}</p>
          ) : null}
          <ol className="grid gap-3">
            {entry.map((round, at) => (
              <RoundCard
                key={round.iterationId}
                round={round}
                next={entry[at + 1] ?? null}
                {...context}
              />
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

function RoundCard({
  round,
  next,
  projection,
  current,
  definition,
  criteria,
  fork,
  forking,
  onFork,
  onOpenArtifact,
  onOpenExecution,
}: RoundContext & { round: IterationView; next: IterationView | null }) {
  const t = useTranslations('LoopRounds');
  const run = useTranslations('Run');
  const page = useTranslations('RunPage');
  const monitor = useTranslations('RunMonitor');
  const outcomeText = useTranslations('Canvas.nodeStatus.loopOutcome');
  const titleId = useId();
  const nameOf = (id: string) => definition.nodes.find((node) => node.id === id)?.label ?? id;
  const evidence = loopRoundEvidence(projection, round.iterationId);
  const later = next ? loopRoundEvidence(projection, next.iterationId) : [];
  const failed = Object.values(projection.executions).filter(
    (execution) =>
      execution.iterationId === round.iterationId &&
      executionViewPresence(execution).kind === 'failed',
  );
  const version = (id: string) => {
    const artifact = projection.artifacts[id];
    return artifact ? `${artifact.name} v${artifact.version}` : id;
  };
  const link = (id: string): ReactNode =>
    canReadArtifactBody(current, id) ? (
      <Button key={id} variant="ghost" onClick={() => onOpenArtifact(id)}>
        {version(id)}
      </Button>
    ) : (
      <span key={id}>{version(id)}</span>
    );
  const outcome = round.outcome ?? 'pending';
  const forkable =
    !!round.start &&
    !round.start.outsideForkScope &&
    fork.offered(round.loopNodeId) &&
    Object.values(projection.iterations).find(
      (iteration) => iteration.loopNodeId === round.loopNodeId && iteration.no === round.no,
    )?.iterationId === round.iterationId;
  return (
    <li aria-labelledby={titleId} data-testid="loop-round" className="grid gap-3 fill-group p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h4
          id={titleId}
          className="text-subtitle"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {run('round', { no: round.no })}
        </h4>
        <Badge variant="dot" color={OUTCOME_COLOR[outcome]}>
          {outcomeText(outcome)}
        </Badge>
        {forkable ? (
          <div className="ml-auto">
            <RoundForkMenu
              fork={fork}
              loopId={round.loopNodeId}
              round={round.no}
              onStart={() => onFork(round.iterationId)}
            />
          </div>
        ) : null}
      </div>
      {forking === round.iterationId && fork.settingUp ? (
        <p role="status" className="text-caption">
          {page('forkSetup')}
        </p>
      ) : null}
      {forking === round.iterationId && fork.error ? (
        <p role="alert" className="text-caption text-destructive">
          {page('forkFailed', { message: fork.error })}
        </p>
      ) : null}
      {failed.length ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
          <span className="text-destructive">{monitor('failedSteps')}</span>
          {failed.map((execution) => (
            <Button
              key={execution.executionId}
              variant="ghost"
              onClick={() => onOpenExecution(execution.executionId)}
            >
              {execution.attemptNo > 1
                ? `${nameOf(execution.nodeId)} · ${run('attempt', { no: execution.attemptNo })}`
                : nameOf(execution.nodeId)}
            </Button>
          ))}
        </div>
      ) : null}
      {evidence.length ? (
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption">
          {evidence.map((item) => (
            <li key={item.artifactVersionId} className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{nameOf(item.nodeId)}</span>
              {link(item.artifactVersionId)}
            </li>
          ))}
        </ul>
      ) : null}
      {evidence.map((item) => {
        if (!item.review) return null;
        const answer = later.findLast((entry) => entry.nodeId === item.nodeId)?.review;
        return (
          <div key={item.artifactVersionId} className="border-t border-border pt-3">
            <ReviewSummary
              review={item.review}
              criteria={criteria}
              target={link(item.review.targetVersionId)}
              artifactLink={link}
              evidenceLink={(id) => (projection.artifacts[id] ? link(id) : null)}
              {...(answer && next
                ? {
                    issueNote: (issue: { criterionId: string }) =>
                      UNMATCHED_CRITERIA.has(issue.criterionId) ? null : (
                        <p className="text-caption text-muted-foreground">
                          {t(
                            answer.issues.some((again) => again.criterionId === issue.criterionId)
                              ? 'again'
                              : 'notAgain',
                            { round: next.no },
                          )}
                        </p>
                      ),
                  }
                : {})}
            />
          </div>
        );
      })}
    </li>
  );
}

function RoundForkMenu({
  fork,
  loopId,
  round,
  onStart,
}: {
  fork: RoundFork;
  loopId: string;
  round: number;
  onStart: () => void;
}) {
  const t = useTranslations('LoopRounds');
  const page = useTranslations('RunPage');
  const [checked, setChecked] = useState<RoundForkPreview | 'checking' | 'failed'>('checking');
  const asked = useRef(0);
  const check = () => {
    const turn = ++asked.current;
    setChecked('checking');
    fork.preview(loopId, round).then(
      (result) => {
        if (asked.current === turn) setChecked(result);
      },
      () => {
        if (asked.current === turn) setChecked('failed');
      },
    );
  };
  const reason =
    checked === 'checking'
      ? t('fork.checking')
      : checked === 'failed'
        ? t('fork.unavailable')
        : checked.eligible
          ? null
          : checked.error.forkReason
            ? t(`fork.${checked.error.forkReason}`)
            : t('fork.unavailable');
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) check();
      }}
    >
      <MenuTrigger render={<Button variant="secondary" disabled={fork.busy} />}>
        {page('forkHere')}
      </MenuTrigger>
      <MenuPopup align="end" className="w-[300px]">
        <MenuItem
          icon={GitBranch}
          disabled={reason !== null}
          description={reason ?? t('fork.detail')}
          onClick={() => {
            if (reason !== null) return;
            onStart();
            void fork.start(loopId, round);
          }}
        >
          {t('fork.label', { round })}
        </MenuItem>
        {fork.editTeam ? (
          <>
            <MenuSeparator />
            <MenuItem icon={Pencil} description={page('forkEdit.detail')} onClick={fork.editTeam}>
              {page('forkEdit.label')}
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
