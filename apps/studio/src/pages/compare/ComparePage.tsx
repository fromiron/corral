import type { ComparisonExternalAgent, CorralDefinition, RunResultBundle } from '@corral/contracts';
import { checkLinesOf, externalAttemptModel } from '@corral/react';
import {
  Button,
  type ComparedRun,
  type ComparedRunEvidence,
  EmptyState,
  focusRing,
  fontWeights,
  RunComparison,
  ThinkingIndicator,
} from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useModelPrices } from '../../prices.ts';
import { currentProject } from '../../projects.ts';
import { compareRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { DefinitionProposals } from '../../workbench/HarnessActions.tsx';
import { changedInstructions, parentRunOf } from '../../workbench/harnessProposal.ts';
import { runIdentity } from '../../workbench/runIdentity.ts';
import { type ProfileInfo, useModelProfiles } from '../../workbench/useModels.ts';

type Compared = ComparedRun & { sessionId: string | null; projectId: string | null };
type Read =
  | { state: 'loading' }
  | { state: 'ready'; runs: Compared[] }
  | { state: 'refused'; missing: string[]; failed: boolean };

function evidenceOf(
  bundle: RunResultBundle | null,
  registered: readonly { id: string; name: string }[],
): ComparedRunEvidence {
  if (!bundle) return { changes: null, checks: null };
  const { changes } = bundle;
  return {
    changes: changes.kind === 'snapshot' ? changes.files : null,
    checks: checkLinesOf(registered, bundle),
  };
}

function modelsOf(run: Compared, profiles: ProfileInfo[] | null): string {
  if (run.externalModel) return run.externalModel.name;
  const names = Object.values(run.projection.modelProfiles ?? {}).map(
    (model) =>
      profiles?.find(
        (profile) => profile.provider === model.provider && profile.modelId === model.modelId,
      )?.modelName ??
      model.modelId ??
      model.profile,
  );
  return [...new Set(names)].sort().join(', ');
}

function externalModelOf(
  definition: CorralDefinition | null,
  selected: ComparisonExternalAgent | undefined,
) {
  const models = definition?.roles.map(({ externalAgentId: agentId, externalAgentConfig }) =>
    agentId
      ? {
          ...(selected?.agentId === agentId ? selected : {}),
          agentId,
          modelId: externalAgentConfig?.model.value ?? null,
        }
      : null,
  );
  if (models?.length && models.every((choice) => choice !== null))
    return externalAttemptModel(models);
}

function CompareProposals({ runs }: { runs: readonly [Compared, Compared] }) {
  const [first, second] = runs;
  const derived =
    parentRunOf(second.projection) === first.projection.runId
      ? second
      : parentRunOf(first.projection) === second.projection.runId
        ? first
        : null;
  if (!derived?.sessionId) return null;
  const original = derived === second ? first : second;
  const definition = derived.definition ?? null;
  return (
    <DefinitionProposals
      sessionId={derived.sessionId}
      runId={derived.projection.runId}
      roles={changedInstructions(original.definition ?? null, definition)}
      definition={definition}
    />
  );
}

/** `/compare?runs=`: runs side by side. Reads only; nothing is started. */
export function ComparePage() {
  const t = useTranslations('Compare');
  const identityText = useTranslations('RunIdentity');
  const { runs: listed } = compareRoute.useSearch();
  const ids = [...new Set((listed ?? '').split(',').flatMap((id) => id.trim() || []))];
  const asked = ids.join(',');
  const ts = useTranslations('ReviewScope');
  const ta = useTranslations('Attempts');
  const { transport, repository, workspaces } = useServices();
  const prices = useModelPrices();
  const profiles = useModelProfiles();
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const incomplete = ids.length < 2;
  const projectId = currentProject();

  useEffect(() => {
    void attempt;
    if (incomplete) return;
    let active = true;
    const summaries = transport.listRuns().catch(() => []);
    const evidence = async (
      sessionId: string,
      runId: string,
      project: string | null,
    ): Promise<Pick<Compared, 'bundle' | 'evidence'>> => {
      if (!workspaces?.runResultBundle) return {};
      const [bundle, binding] = await Promise.all([
        workspaces.runResultBundle(sessionId, runId).catch(() => null),
        project ? workspaces.binding(project).catch(() => null) : null,
      ]);
      return { bundle, evidence: evidenceOf(bundle, binding?.verifyCommands ?? []) };
    };
    const load = async (runId: string): Promise<Compared> => {
      const { projection } = await transport.getSnapshot(runId);
      const outputId = projection.output?.artifactVersionIds[0];
      const released = !!outputId && projection.artifacts[outputId]?.bodyAvailable === false;
      const [output, definition, all] = await Promise.all([
        outputId && !released
          ? transport.getArtifactText(runId, outputId)
          : released && transport.getConversationTurn
            ? transport.getConversationTurn(runId).then(
                (turn) => turn?.answer ?? null,
                () => null,
              )
            : Promise.resolve(null),
        transport.getRunDefinition(runId).catch(() => null),
        summaries,
      ]);
      const summary = all.find((item) => item.runId === runId) ?? {
        runId,
        status: projection.status,
        corralId: projection.corralId ?? '',
        startedAt: projection.startedAt ?? '',
        sessionId: null,
        projectId: null,
      };
      const [session, left] = await Promise.all([
        summary.sessionId ? repository.getSession(summary.sessionId).catch(() => null) : null,
        summary.sessionId ? evidence(summary.sessionId, runId, summary.projectId) : {},
      ]);
      const identity = runIdentity(summary, all, session ? [session] : [], definition);
      const inConversation = identity.sessionName !== null;
      return {
        projection,
        output,
        released: released && output === null,
        definition,
        externalModel: externalModelOf(definition, session?.comparisonOrigin?.externalAgent),
        ...left,
        sessionId: summary.sessionId,
        projectId: summary.projectId ?? null,
        request: inConversation
          ? session?.entries
              .find((entry) => entry.runId === runId && entry.intent !== 'steer')
              ?.text.trim() ||
            definition?.input.brief.trim() ||
            null
          : null,
        name: inConversation
          ? [
              identity.sessionName,
              identity.number ? identityText('number', { number: identity.number }) : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : (identity.name ?? identityText('unnamed')),
      };
    };
    const outcome = (
      runId: string,
    ): Promise<{ run: Compared } | { missing: string } | { failed: true }> =>
      load(runId).then(
        (run) => ({ run }),
        async () => {
          const definition = await transport.getRunDefinition(runId).catch(() => undefined);
          return definition === null ? { missing: runId } : { failed: true };
        },
      );
    setRead({ state: 'loading' });
    void Promise.all(asked.split(',').map(outcome)).then((outcomes) => {
      if (!active) return;
      const runs = outcomes.flatMap((item) => ('run' in item ? [item.run] : []));
      if (runs.length === outcomes.length) return setRead({ state: 'ready', runs });
      setRead({
        state: 'refused',
        missing: outcomes.flatMap((item) => ('missing' in item ? [item.missing] : [])),
        failed: outcomes.some((item) => 'failed' in item),
      });
    });
    return () => {
      active = false;
    };
  }, [asked, incomplete, transport, repository, workspaces, identityText, attempt]);
  const readOf = (run: ComparedRun) =>
    read.state === 'ready'
      ? (read.runs.find((item) => item.projection.runId === run.projection.runId) ?? null)
      : null;
  const sessionOf = (run: ComparedRun) => readOf(run)?.sessionId ?? null;
  const fileCompare = (first: ComparedRun, second: ComparedRun) => {
    const [a, b] = [readOf(first), readOf(second)];
    if (!a?.sessionId || !b?.sessionId) return null;
    const reason =
      a.projectId !== b.projectId
        ? 'other_project'
        : a.bundle?.changes.kind !== 'snapshot' || b.bundle?.changes.kind !== 'snapshot'
          ? 'no_end_snapshot'
          : null;
    return reason ? (
      <span className="text-caption text-muted-foreground">
        {ts('noFileCompare', { reason: ts(`reason.${reason}`) })}
      </span>
    ) : (
      <Link
        to="/sessions/$sessionId/review"
        params={{ sessionId: a.sessionId }}
        search={{ scope: 'runs', runId: a.projection.runId, otherRunId: b.projection.runId }}
        className={`inline-flex min-h-7 items-center gap-1 rounded-full text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 ${focusRing}`}
      >
        {ta('compareFiles')}
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </Link>
    );
  };
  const chooseRuns = (
    <Link to="/projects/$projectId" params={{ projectId }} hash="runs" className="underline">
      {t('chooseRuns')}
    </Link>
  );

  return (
    <main className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-title" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('heading')}
        </h2>
        <Link to="/projects/$projectId" params={{ projectId }} className="text-caption underline">
          {t('back')}
        </Link>
      </div>
      {incomplete ? (
        <EmptyState
          title={t('empty')}
          action={
            <Button render={<Link to="/projects/$projectId" params={{ projectId }} hash="runs" />}>
              {t('chooseRuns')}
            </Button>
          }
        />
      ) : read.state === 'refused' ? (
        <div className="flex flex-col items-start gap-3 text-body">
          <div role="alert" className="flex flex-col gap-1 text-destructive">
            {read.missing.map((runId) => (
              <p key={runId} className="m-0">
                {t('notFound', { runId })}
              </p>
            ))}
            {read.failed ? <p className="m-0">{t('readFailed')}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {read.failed ? (
              <Button variant="secondary" onClick={() => setAttempt((count) => count + 1)}>
                {t('retry')}
              </Button>
            ) : null}
            {chooseRuns}
          </div>
        </div>
      ) : read.state === 'ready' ? (
        <>
          <RunComparison
            runs={read.runs.map((run) => ({ ...run, model: modelsOf(run, profiles) || null }))}
            prices={prices}
            filesAction={fileCompare}
            fileLink={(run, file) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId/review"
                  params={{ sessionId }}
                  search={{ scope: 'run', runId: run.projection.runId, file }}
                />
              ) : undefined;
            }}
            nameAs={(run, name) => (
              <Link
                to="/runs/$runId"
                params={{ runId: run.projection.runId }}
                className="underline"
              >
                {name}
              </Link>
            )}
            changesAction={(run) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId/review"
                  params={{ sessionId }}
                  search={{ scope: 'run', runId: run.projection.runId }}
                  className={`inline-flex min-h-7 items-center gap-1 rounded-full text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 ${focusRing}`}
                >
                  {t('viewChanges')}
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                </Link>
              ) : null;
            }}
            checkAs={(run, verdict, label) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'checks' }}
                  aria-label={label}
                  className={`inline-flex min-h-7 items-center gap-1 rounded-full pointer-coarse:min-h-11 ${focusRing}`}
                >
                  {verdict}
                  <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </Link>
              ) : (
                verdict
              );
            }}
          />
          {read.runs[0] && read.runs[1] && read.runs.length === 2 ? (
            <CompareProposals runs={[read.runs[0], read.runs[1]]} />
          ) : null}
        </>
      ) : (
        <ThinkingIndicator labels={{ status: t('loading'), words: [t('loading')] }} />
      )}
    </main>
  );
}
