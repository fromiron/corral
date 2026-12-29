import type { MeetingHandoffReceipt, MeetingWorkResult } from '@corral/contracts';
import {
  AgentStatusIcon,
  Button,
  Collapse,
  DisclosureChevron,
  focusRingOutside,
  SafeMarkdown,
  Tooltip,
  useUnconfirmedChecks,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  type CheckRow,
  CheckRows,
  OutcomeWords,
  phaseIcon,
  unambiguousCheckReason,
  useWorkWords,
} from '../../workbench/handoffOutcome.tsx';
import { MeetingDiagnostics } from '../../workbench/MeetingDiagnostics.tsx';
import { semibold } from './board/DecisionCards.tsx';

type Check = MeetingWorkResult['checks'][number];
const advisoryOf = ({ verdict, reason }: Check) =>
  verdict === 'fail' && (reason === 'already_failing' || reason === 'baseline_unavailable')
    ? reason
    : null;
const namesOf = (checks: readonly Check[]) => checks.flatMap(({ name }) => name ?? []);

export function WorkResultCard({
  result,
  handoffs,
}: {
  result: MeetingWorkResult;
  handoffs: readonly MeetingHandoffReceipt[];
}) {
  const t = useTranslations('MeetingsHandoff');
  const phases = useTranslations('WorkResult');
  const unconfirmedChecks = useUnconfirmedChecks();
  const say = useWorkWords();
  const details = useId();
  const [open, setOpen] = useState(false);
  const { diagnostics, checks, text, reason } = result;
  const { targetSessionId, decisionVersionId } = diagnostics;
  const receipt = handoffs.find(
    (item) =>
      item.targetSessionId === targetSessionId && item.decisionVersionId === decisionVersionId,
  );
  const title = receipt?.targetTitle ?? t('workResult');
  const advised = checks.flatMap((check) => {
    const advisory = advisoryOf(check);
    return advisory ? [{ name: check.name, advisory }] : [];
  });
  const judged = checks.filter(
    (check) => check.verdict === 'pass' || (check.verdict === 'fail' && !advisoryOf(check)),
  );
  const failed = judged.filter(({ verdict }) => verdict === 'fail');
  const unjudged = checks.filter((check) => !judged.includes(check) && !advisoryOf(check));
  const additional = result.additionalChecks ?? [];
  const why = `reasons.${reason}`;
  const listed = unambiguousCheckReason(reason);
  const reasonListed = !!listed && checks.some((check) => check.name && check.reason === reason);
  const whyText =
    !reason || reasonListed
      ? null
      : phases.has(why)
        ? phases(why)
        : listed && unconfirmedChecks.reason({ name: '', reason: listed });
  const words = [
    { key: 'state', text: say.result(result) },
    ...say.checks(judged.length, failed.length, namesOf(failed), additional.length > 0),
    ...say.advised(advised),
    ...say.unjudged(unjudged.length, namesOf(unjudged), additional.length > 0),
    ...say.unconfirmed(additional, true),
    ...say.fixes(result.round - 1),
  ];
  return (
    <section
      aria-label={t('workResult')}
      data-meeting-work-result
      className="mb-1 w-full max-w-md rounded-xl border border-border-subtle bg-card text-body"
    >
      <div className="flex items-start gap-2.5 py-2 ps-3 pe-1.5">
        <span className="grid h-5 shrink-0 place-items-center">
          <AgentStatusIcon status={phaseIcon(result.phase)} />
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          {receipt && !receipt.targetDeleted ? (
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: targetSessionId }}
              className={`truncate rounded-sm hover:underline ${focusRingOutside}`}
              style={semibold}
            >
              {title}
            </Link>
          ) : (
            <span className="truncate" style={semibold}>
              {title}
            </span>
          )}
          <p className="flex min-w-0 flex-wrap gap-x-1.5 text-caption text-muted-foreground">
            <OutcomeWords words={words} />
          </p>
          {text && !open ? (
            <div data-result-excerpt className="mt-1 line-clamp-2 wrap-anywhere">
              <SafeMarkdown text={text} proseOnly />
            </div>
          ) : null}
        </div>
        <Tooltip content={t('resultDetails')}>
          <Button
            variant="ghost"
            size="icon-compact"
            aria-label={t('resultDetails')}
            aria-expanded={open}
            aria-controls={details}
            onClick={() => setOpen(!open)}
          >
            <DisclosureChevron open={open} />
          </Button>
        </Tooltip>
      </div>
      <Collapse open={open} id={details}>
        <div className="grid gap-3 ps-9 pe-3 pb-3 wrap-anywhere">
          {whyText ? <p>{whyText}</p> : null}
          {text ? <SafeMarkdown text={text} /> : null}
          {result.shortened ? (
            <p className="text-caption text-muted-foreground">{t('resultShortened')}</p>
          ) : null}
          <CheckRows
            rows={[
              ...checks.flatMap<CheckRow>((check) => {
                const { name, verdict } = check;
                if (!name) return [];
                const judgement =
                  verdict === 'pass' ? verdict : verdict === 'fail' ? verdict : 'unavailable';
                const unjudged =
                  judgement === 'unavailable' ? unambiguousCheckReason(check.reason) : undefined;
                return [
                  {
                    key: name,
                    name,
                    verdict: advisoryOf(check) ?? judgement,
                    ...(unjudged ? { unconfirmed: { name, reason: unjudged } } : {}),
                  },
                ];
              }),
              ...additional.map((entry, index) => ({
                key: 'extra-' + index,
                name: entry.name,
                verdict: 'unavailable' as const,
                unconfirmed: entry,
                additional: true,
              })),
            ]}
          />
          <MeetingDiagnostics
            text={Object.entries({ ...diagnostics, ...(reason ? { reason } : {}) })
              .map(([key, value]) => `${key} · ${value ?? '—'}`)
              .join('\n')}
          />
        </div>
      </Collapse>
    </section>
  );
}
