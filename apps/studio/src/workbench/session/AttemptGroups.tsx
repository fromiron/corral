import {
  type AttemptGroup,
  type AttemptGroupRef,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { attemptCost, externalAttemptUsage } from '@corral/react';
import {
  type Attempt,
  AttemptsTable,
  Button,
  focusRingOutside,
  fontWeights,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { Fragment } from 'react';
import { useTranslations } from 'use-intl';
import { useModelPrices } from '../../prices.ts';
import { type StudioServices, useServices } from '../../services.tsx';
import { AttemptRounds, latestAttempts, updatingAttempts } from '../AttemptRounds.tsx';
import { attemptMemberModel } from '../attemptMemberModel.ts';
import { ComparedContinuation } from '../ComparedContinuation.tsx';
import { useModelProfiles } from '../useModels.ts';
import { useWorkspaceReading } from '../workspaceReading.ts';

interface MemberReading {
  status: string | null;
  bundle: RunResultBundle | null;
  projection: RunProjection | null;
}
export interface GroupReading {
  group: AttemptGroup;
  members: MemberReading[];
}

const ENDED: ReadonlySet<string> = TERMINAL_RUN_STATUSES;
const settledProjections = new WeakMap<object, Map<string, RunProjection>>();

async function settledProjection(transport: StudioServices['transport'], runId: string) {
  const kept = settledProjections.get(transport) ?? new Map<string, RunProjection>();
  settledProjections.set(transport, kept);
  const before = kept.get(runId);
  if (before) return before;
  const read = await transport.getSnapshot(runId).then(
    (snapshot) => snapshot.projection,
    () => null,
  );
  if (read) kept.set(runId, read);
  return read;
}

async function readGroups(
  { workspaces, transport }: Pick<StudioServices, 'workspaces' | 'transport'>,
  sessionId: string,
): Promise<GroupReading[]> {
  if (!workspaces?.attemptGroups) return [];
  const groups = await workspaces.attemptGroups(sessionId);
  const runs = groups.length ? await transport.listRuns() : [];
  const statuses = new Map(runs.map((run) => [run.runId, run.status as string]));
  return Promise.all(
    groups.map(latestAttempts).map(async (group) => ({
      group,
      members: await Promise.all(
        group.members.map(async ({ runId, sessionId: memberSession }): Promise<MemberReading> => {
          const status = runId ? (statuses.get(runId) ?? 'running') : null;
          if (!runId || !memberSession || !status || !ENDED.has(status))
            return { status, bundle: null, projection: null };
          const [bundle, projection] = await Promise.all([
            workspaces.runResultBundle?.(memberSession, runId).catch(() => null) ?? null,
            settledProjection(transport, runId),
          ]);
          return { status, bundle, projection };
        }),
      ),
    })),
  );
}

export function useAttemptGroups(sessionId: string, revision: string | number): GroupReading[] {
  const services = useServices();
  const read = useWorkspaceReading(
    ['attempt-groups', sessionId],
    revision,
    () => readGroups(services, sessionId),
    (groups) =>
      groups.some(
        ({ group, members }) =>
          updatingAttempts(group) ||
          members.some(({ status }) => status !== null && !ENDED.has(status)),
      ),
  );
  return read.value ?? [];
}

export const sentFrom = (sessionId: string, { group }: GroupReading) =>
  group.origin === 'multi_model' && group.members.every((member) => member.sessionId !== sessionId);

function OpenComparison({ sessionId, group }: { sessionId: string; group: AttemptGroup }) {
  const t = useTranslations('Attempts');
  return group.members.length > 1 ? (
    <Button
      variant="tertiary"
      size="compact"
      render={<Link to="/compare" search={{ session: sessionId, group: group.groupId }} />}
    >
      {t('open')}
    </Button>
  ) : null;
}

export function AttemptGroupRow({
  sessionId,
  reading: { group, members },
}: {
  sessionId: string;
  reading: GroupReading;
}) {
  const t = useTranslations('Attempts');
  const profiles = useModelProfiles();
  const prices = useModelPrices();
  const attempts: Attempt[] = group.members.map((member, index) => {
    const read = members[index];
    const model = attemptMemberModel(member, profiles);
    return {
      id: member.runId ?? String(member.index),
      runId: member.runId,
      name: null,
      model: model?.name ?? null,
      modelKey: model?.key ?? null,
      modelRequestsUnobserved: !!member.externalAgent,
      status: read?.status ?? null,
      phase: member.phase,
      rounds: <AttemptRounds member={member} />,
      error: member.error?.message ?? null,
      bundle: read?.bundle ?? null,
      usage: member.externalAgent
        ? read?.projection
          ? externalAttemptUsage(read.projection)
          : null
        : (read?.bundle?.usage ?? null),
      cost: read?.projection ? attemptCost(read.projection, prices) : null,
      elapsedMs: null,
    };
  });
  const heading = t('heading', { count: group.members.length });
  return (
    <section data-testid="attempt-group" className="mb-4 flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
          {heading}
        </h3>
        <OpenComparison sessionId={sessionId} group={group} />
      </div>
      <AttemptsTable
        attempts={attempts}
        label={heading}
        variant="group"
        continuationAs={(id) => {
          const index = group.members.findIndex((item) => item.runId === id);
          const owner = group.members[index]?.sessionId;
          return owner ? (
            <ComparedContinuation
              sessionId={owner}
              sourceRunId={id}
              projection={members[index]?.projection ?? null}
            />
          ) : null;
        }}
      />
    </section>
  );
}

export function RunChain({ group, runId }: { group: AttemptGroup; runId: string }) {
  const t = useTranslations('Attempts');
  return (
    <nav
      aria-label={t(`origin.${group.origin}`)}
      data-testid="run-chain"
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-muted-foreground"
    >
      {group.members.map((member, index) => {
        const before = group.members[index - 1];
        return (
          <Fragment key={member.runId ?? member.index}>
            {before?.runId && before.sessionId && member.runId ? (
              <Link
                to="/sessions/$sessionId/review"
                params={{ sessionId: before.sessionId }}
                search={{ scope: 'runs', runId: before.runId, otherRunId: member.runId }}
                aria-label={t('between', { from: index, to: index + 1 })}
                className={`rounded-sm hover:text-foreground ${focusRingOutside}`}
              >
                →
              </Link>
            ) : index ? (
              <span aria-hidden="true">→</span>
            ) : null}
            <span
              aria-current={member.runId === runId ? 'step' : undefined}
              className={member.runId === runId ? 'text-foreground tabular-nums' : 'tabular-nums'}
            >
              {index ? index + 1 : t('round', { index: 1 })}
            </span>
          </Fragment>
        );
      })}
    </nav>
  );
}

export function AttemptGroupLink({
  sessionId,
  runId,
  group,
}: {
  sessionId: string;
  runId: string;
  group: AttemptGroupRef | null;
}) {
  const found = useAttemptGroups(group ? sessionId : '', group?.groupId ?? '').find(
    (item) => item.group.groupId === group?.groupId,
  )?.group;
  if (!found) return null;
  return found.relation === 'sequence' ? (
    <RunChain group={found} runId={runId} />
  ) : (
    <OpenComparison sessionId={sessionId} group={found} />
  );
}
