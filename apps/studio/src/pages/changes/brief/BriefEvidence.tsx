import type { ProofBriefView, ProofProvenance } from '@corral/contracts';
import {
  Button,
  CopyTextButton,
  cn,
  ExternalTurns,
  Provenance,
  shortTree,
} from '@corral/react/components';
import {
  Bot,
  FileText,
  GitCommitHorizontal,
  ImageIcon,
  ListChecks,
  Sparkles,
  TriangleAlert,
} from '@corral/react/icons';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { BriefComparison, BriefVisual, briefFocus } from '../../../workbench/BriefComparison.tsx';
import type { BriefFileLink } from '../../../workbench/BriefExcerpt.tsx';
import { CHECK_TONES, checkStanding, standingIcon } from '../../../workbench/briefStanding.ts';
import { BriefSetup } from '../../../workbench/CheckSetup.tsx';
import {
  CriterionHarnessActions,
  useHarnessActionsShown,
} from '../../../workbench/HarnessActions.tsx';
import { shownCriteria } from '../../../workbench/runResult.ts';
import { EvidenceRow } from '../EvidenceRow.tsx';
import { ChecksCompare } from './ChecksCompare.tsx';
import { CriteriaMatrix, type CriterionRow } from './CriteriaMatrix.tsx';
import {
  prComparisonDrift,
  ReviewGuideSection,
  useGuideTranslations,
} from './ReviewGuideSection.tsx';
import { noVisual, type ProofBriefReading, useBriefSelection } from './useProofBrief.tsx';
import { VisualCompare } from './VisualCompare.tsx';

const missing = (
  provenance: ProofProvenance,
  reason: Extract<ProofProvenance, { kind: 'unavailable' }>['reason'],
) => provenance.kind === 'unavailable' && provenance.reason === reason;

export const noChecks = ({ checksCompare }: Pick<ProofBriefView, 'checksCompare'>) =>
  !checksCompare.rows.length &&
  (!!checksCompare.structural || missing(checksCompare.provenance, 'not_run'));
export const noCriteria = ({ criteriaMatrix }: Pick<ProofBriefView, 'criteriaMatrix'>) =>
  !shownCriteria(criteriaMatrix.rows).length &&
  !criteriaMatrix.latestVerdict &&
  (criteriaMatrix.rows.length > 0 ||
    (!criteriaMatrix.unlinkedChecks.length && missing(criteriaMatrix.provenance, 'not_run')));

export function BriefEvidence({
  sessionId,
  reading,
  shown,
  criteriaUnavailable,
  guideInNavigation = false,
  onOpenChecks,
  fileLink,
  children,
}: {
  sessionId: string;
  reading: ProofBriefReading;
  shown: boolean;
  criteriaUnavailable?: boolean | undefined;
  guideInNavigation?: boolean;
  onOpenChecks?: (() => void) | undefined;
  fileLink?: BriefFileLink | undefined;
  children?: ReactNode;
}) {
  const t = useTranslations('ReviewEvidence');
  const tf = useTranslations('Files');
  const { read, again } = reading;
  const selection = useBriefSelection(sessionId, reading.brief, shown && !!reading.current);
  const { brief } = selection;
  const absent = read.state === 'failed' && read.error?.code === 'TARGET_NOT_FOUND' && !brief;
  return (
    <>
      {read.state === 'failed' && !absent ? (
        <div
          role={brief ? 'status' : 'alert'}
          data-evidence="failed"
          className={cn(
            'flex flex-wrap items-center gap-2 px-3 py-1.5 text-caption',
            brief ? 'text-muted-foreground' : 'text-destructive',
          )}
        >
          {brief ? (
            <>
              <TriangleAlert aria-hidden className="size-3.5" />
              {t('previous')}
            </>
          ) : (
            t('readFailed', { message: read.message })
          )}
          <Button variant="tertiary" size="compact" aria-label={t('retryBrief')} onClick={again}>
            {tf('retry')}
          </Button>
        </div>
      ) : null}
      {brief ? (
        <BriefRows
          brief={brief}
          reading={reading}
          selection={criteriaUnavailable ? { ...selection, unavailable: true } : selection}
          guideInNavigation={guideInNavigation}
          onOpenChecks={onOpenChecks}
          fileLink={fileLink}
        />
      ) : read.state === 'loading' ? (
        <p
          data-evidence="reading"
          className="m-0 flex min-h-9 items-center px-3 text-caption text-muted-foreground"
        >
          {t('reading')}
        </p>
      ) : criteriaUnavailable ? (
        <CriteriaUnavailable />
      ) : null}
      {children}
      {brief ? (
        <AbsentEvidence
          brief={brief}
          setupAction={reading.setupAction}
          onOpenChecks={onOpenChecks}
          current={!!reading.current && !selection.historical}
          compact={!!reading.brief?.details?.presentation}
        />
      ) : null}
    </>
  );
}

function AbsentEvidence({
  brief,
  setupAction,
  compact,
  current,
  onOpenChecks,
}: {
  brief: ProofBriefView;
  setupAction: ReactNode;
  compact: boolean;
  current: boolean;
  onOpenChecks?: (() => void) | undefined;
}) {
  const verdict = useTranslations('RunVerdict');
  const review = useTranslations('ReviewEvidence');
  const t = useTranslations('BriefChange');
  const visual = noVisual(brief);
  const checks = noChecks(brief);
  const criteria = noCriteria(brief);
  const groups = [criteria && verdict('criteria'), visual && verdict('visual')].filter(Boolean);
  if (compact)
    return current && (setupAction || (checks && onOpenChecks)) ? (
      <details data-evidence="setup" className="px-3 py-2 text-caption text-muted-foreground">
        <summary className="cursor-pointer">{t('setup')}</summary>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-foreground [&>a]:px-0 [&>button]:px-0">
          {checks || criteria ? (
            <BriefSetup sessionId={brief.sessionId} checks={checks} criteria={criteria} />
          ) : null}
          {setupAction}
          {checks && !brief.checksCompare.structural && onOpenChecks ? (
            <Button variant="ghost" className="text-foreground" onClick={onOpenChecks}>
              {review('openChecks')}
            </Button>
          ) : null}
        </div>
      </details>
    ) : null;
  return groups.length || (current && checks) ? (
    <div
      data-evidence="absent"
      className="flex flex-col gap-1 px-3 py-1.5 text-caption text-muted-foreground has-[>div:only-child:empty]:hidden"
    >
      {groups.length ? (
        <span>{verdict('unconfiguredGroups', { groups: groups.join(' · ') })}</span>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-foreground empty:hidden">
        {current && (checks || criteria) ? (
          <BriefSetup sessionId={brief.sessionId} checks={checks} criteria={criteria} />
        ) : null}
        {visual && setupAction ? <span className="-ml-3">{setupAction}</span> : null}
      </div>
    </div>
  ) : null;
}

export function CriteriaUnavailable({ current = false }: { current?: boolean }) {
  const t = useTranslations('ReviewEvidence');
  return (
    <p
      role="status"
      data-evidence="criteria-unavailable"
      className="m-0 px-3 py-1.5 text-caption text-warning"
    >
      {t(current ? 'criteriaUnavailable' : 'criteriaUnavailableEmpty')}
    </p>
  );
}

export function CriteriaEvidence({
  current = true,
  brief,
  selection,
}: {
  brief: Pick<ProofBriefView, 'sessionId' | 'criteriaMatrix' | 'criteriaSource' | 'latestVerdict'>;
  current?: boolean;
  selection: Omit<ReturnType<typeof useBriefSelection>, 'brief'>;
}) {
  const t = useTranslations('ReviewEvidence');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  const harnessShown = useHarnessActionsShown();
  const { anchor, historical, opened, unavailable } = selection;
  const criteriaMatrix = {
    ...brief.criteriaMatrix,
    rows: shownCriteria(brief.criteriaMatrix.rows),
  };

  const criteriaEmpty = noCriteria(brief);
  const flagged = criteriaMatrix.rows.filter(
    (row) => row.reviewFindings.length || row.counterFindings.length,
  ).length;

  return (
    <>
      {unavailable ? <CriteriaUnavailable current={criteriaMatrix.rows.length > 0} /> : null}
      {criteriaEmpty ? null : (
        <EvidenceRow
          name="criteria"
          icon={<ListChecks />}
          title={historical ?? t('criteria')}
          opened={opened}
          tone={flagged ? 'warn' : 'quiet'}
          result={
            flagged
              ? t('criteriaFlagged', { flagged, count: criteriaMatrix.rows.length })
              : t('criteriaCount', { count: criteriaMatrix.rows.length })
          }
        >
          <div className="flex min-w-0 flex-col gap-3">
            <p data-testid="brief-verdict" className="m-0 text-caption">
              {brief.latestVerdict
                ? tc('last', { verdict: tv(brief.latestVerdict) })
                : tc('notReviewed')}
            </p>
            <CriteriaMatrix
              block={criteriaMatrix}
              sessionId={brief.sessionId}
              source={brief.criteriaSource}
              criterionActions={
                current && harnessShown && !historical
                  ? (row: CriterionRow) => (
                      <CriterionHarnessActions sessionId={brief.sessionId} row={row} />
                    )
                  : undefined
              }
              anchor={anchor}
            />
          </div>
        </EvidenceRow>
      )}
    </>
  );
}

function BriefRows({
  brief,
  reading,
  selection,
  guideInNavigation,
  onOpenChecks,
  fileLink,
}: {
  guideInNavigation: boolean;
  brief: ProofBriefView;
  reading: ProofBriefReading;
  selection: ReturnType<typeof useBriefSelection>;
  onOpenChecks?: (() => void) | undefined;
  fileLink?: BriefFileLink | undefined;
}) {
  const t = useTranslations('ReviewEvidence');
  const { anchor } = selection;
  const tb = useTranslations('ProofBrief');
  const verdict = useTranslations('RunVerdict');
  const guideText = useGuideTranslations();
  const presentation = reading.brief?.details?.presentation;
  const focus = briefFocus(brief, presentation);
  const { loaded, guideActions, setupAction } = reading;
  const workingHead = loaded?.workingHead;
  const { checksCompare, visualCompare, guideContext, reviewGuide } = brief;
  const standing = checkStanding(brief);
  const CheckIcon = standingIcon(standing.state);
  const [name = ''] = standing.names;
  const count = standing.names.length;
  const passedText = () =>
    count < (standing.total ?? count)
      ? t('checksPartial', { count, total: standing.total ?? count })
      : count === 1
        ? t('checkPassed', { name })
        : t('checksPassed', { count });
  const structure = checksCompare.structural;
  const checkResult =
    standing.state === 'unconfigured'
      ? !structure
        ? t('unconfigured')
        : [
            t('unconfigured'),
            structure.changes ? t('newFindings', { count: 0 }) : t('structuralIncomplete'),
          ].join(' · ')
      : standing.state === 'none'
        ? t('checksNone')
        : standing.state === 'stale'
          ? t('checksStale')
          : standing.state === 'fail'
            ? [
                count === 1 ? t('checkFailed', { name }) : t('checksFailed', { count }),
                standing.before ? t(`failed.${standing.before}`) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : standing.state === 'added'
              ? t('newFindings', { count })
              : standing.state === 'open'
                ? t('checksOpen', { count })
                : standing.state === 'uncompared'
                  ? [count ? passedText() : null, tb('unavailable.title')]
                      .filter(Boolean)
                      .join(' · ')
                  : passedText();
  const checksEmpty = !checksCompare.rows.length && !checksCompare.structural;

  const visualEmpty = noVisual(brief);

  const changed = brief.baseTree !== brief.headTree;
  const guided =
    reviewGuide ||
    guideContext?.sinceRead?.reviewGuide ||
    (guideActions && (changed || guideContext?.sinceRead));
  const guideStale =
    reviewGuide?.status === 'stale' || (reviewGuide && prComparisonDrift(brief) !== null);

  const checkSource = checksCompare.provenance;
  const checkCommit =
    (checkSource.kind === 'observed' || checkSource.kind === 'stale') &&
    checkSource.sourceKind === 'verification_report'
      ? loaded?.reports.get(checkSource.sourceId)?.report?.sourceHead
      : undefined;
  const commits = (
    [
      ['recordedCheck', checkCommit],
      ['recordedGuide', reviewGuide?.comparison.headSha],
      ['recordedPr', brief.reviewComparison?.origin.headSha],
    ] as const
  ).flatMap(([key, sha]) => (sha ? [{ key, sha }] : []));
  const moved = Boolean(workingHead && commits.some(({ sha }) => sha !== workingHead));

  const visual = (
    <VisualCompare
      expandable
      block={visualCompare}
      imageUrl={reading.imageUrl}
      onCapture={reading.onCapture}
      profiles={brief.reviewComparison ? undefined : brief.authProfiles}
      onForget={reading.onForget}
      setupAction={setupAction}
      {...(loaded ? { scenarios: loaded.scenarios } : {})}
    />
  );
  const guideBlock = (
    <ReviewGuideSection
      key={brief.sessionId}
      brief={brief}
      actions={guideActions}
      stopsElsewhere={guideInNavigation}
      featured={focus.primary === 'guide'}
      focusRequest={anchor && 'guide' in anchor ? anchor.reveal : undefined}
    />
  );
  return (
    <>
      <div className="min-w-0 px-3 py-2 empty:hidden" data-evidence="presentation">
        <BriefComparison
          key={JSON.stringify([brief.sessionId, brief.baseTree, brief.headTree])}
          brief={brief}
          focus={focus}
          presentation={presentation}
          previous={reading.read.state === 'failed'}
          files={loaded?.files}
          visual={visual}
          guide={guideBlock}
          fileLink={fileLink}
        />
      </div>
      <div className="flex flex-wrap gap-2 px-3 pb-2 empty:hidden">{reading.captureSetup}</div>
      {visualEmpty || focus.primary === 'visual' ? null : (
        <EvidenceRow
          name="visual"
          icon={<ImageIcon />}
          title={tb('visual.title')}
          result={
            visualCompare.pairs.length
              ? t('captures', { count: visualCompare.pairs.length })
              : missing(visualCompare.provenance, 'not_run')
                ? t('capturesNone')
                : tb('unavailable.title')
          }
        >
          {visual}
        </EvidenceRow>
      )}
      {guided && focus.primary !== 'guide' ? (
        <EvidenceRow
          name="guide"
          icon={<Sparkles />}
          title={guideText('title')}
          opened={anchor && 'guide' in anchor ? anchor.at : undefined}
          tone={guideStale ? 'warn' : 'quiet'}
          result={
            !reviewGuide
              ? t('guideNone')
              : guideStale
                ? t('guideStale')
                : t('guideCovered', {
                    covered: reviewGuide.coverage.coveredFiles,
                    total: reviewGuide.coverage.totalFiles,
                  })
          }
        >
          {guideBlock}
        </EvidenceRow>
      ) : null}
      {focus.remaining.map((block, index) => (
        <EvidenceRow
          // biome-ignore lint/suspicious/noArrayIndexKey: blocks have no IDs and are fixed for the compared trees
          key={JSON.stringify([brief.baseTree, brief.headTree, block.kind, index])}
          name={`extra:${index}`}
          icon={<FileText />}
          title={block.title}
          result={null}
        >
          <BriefVisual fileLink={fileLink} block={block} presentation={presentation} />
        </EvidenceRow>
      ))}
      {presentation && checksEmpty && missing(checksCompare.provenance, 'not_run') ? null : (
        <EvidenceRow
          name="checks"
          icon={<CheckIcon />}
          title={tb('checks.title')}
          tone={CHECK_TONES[standing.state]}
          result={checkResult}
        >
          <div className="flex min-w-0 flex-col items-start gap-3 [&>section]:self-stretch">
            {checksEmpty && missing(checksCompare.provenance, 'not_run') ? null : (
              <ChecksCompare
                block={checksCompare}
                baseTree={brief.baseTree}
                headTree={brief.headTree}
                {...(loaded ? { reports: loaded.reports } : {})}
              />
            )}
            {onOpenChecks ? (
              <Button variant="tertiary" size="compact" onClick={onOpenChecks}>
                {t('openChecks')}
              </Button>
            ) : null}
          </div>
        </EvidenceRow>
      )}
      <CriteriaEvidence brief={brief} selection={selection} current={!!reading.current} />
      {workingHead || commits.length ? (
        <EvidenceRow
          name="commits"
          icon={<GitCommitHorizontal />}
          title={tb('gitEvidence')}
          tone={moved ? 'warn' : 'quiet'}
          result={
            moved ? (
              t('commitMoved')
            ) : (
              <span className="font-mono">{shortTree(workingHead ?? commits[0]?.sha ?? '')}</span>
            )
          }
        >
          <div className="flex min-w-0 flex-col gap-1 text-caption text-muted-foreground wrap-anywhere">
            <span className="flex items-center gap-1">
              <span data-testid="brief-range" className="font-mono">
                {tb('range', { base: shortTree(brief.baseTree), head: shortTree(brief.headTree) })}
              </span>
              <CopyTextButton text={`${brief.baseTree} ${brief.headTree}`} code />
            </span>
            {workingHead ? (
              <p className="m-0">{verdict('head', { commit: shortTree(workingHead) })}</p>
            ) : null}
            {commits.map(({ key, sha }) => (
              <p key={key} className="m-0">
                {verdict(key, { commit: shortTree(sha) })}
              </p>
            ))}
            {commits.length ? null : <p className="m-0">{verdict('recordedTreeOnly')}</p>}
          </div>
        </EvidenceRow>
      ) : null}
      {brief.externalTurns?.length ? (
        <EvidenceRow
          name="external"
          icon={<Bot />}
          title={t('external')}
          result={<Provenance provenance={{ kind: 'unobserved' }} />}
        >
          <div className="flex min-w-0 flex-col gap-3">
            <ExternalTurns turns={brief.externalTurns} />
          </div>
        </EvidenceRow>
      ) : null}
    </>
  );
}
