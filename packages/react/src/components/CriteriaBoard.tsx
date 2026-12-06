import { type ReactNode, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { firstLine, gravest, useSeverityName } from '../run/advisor.ts';
import type {
  CriteriaBoard as Board,
  BoardAdvice,
  BoardIssue,
  CriterionRef,
} from '../run/criteria.ts';
import { cn, DisclosureChevron, focusRing, fontWeights } from './index.ts';

export function CriterionLabel({ criterion }: { criterion: CriterionRef }) {
  const t = useTranslations('Criteria');
  if (criterion.kind === 'unread') return null;
  if (criterion.kind === 'general') return <> · {t('outside')}</>;
  if (criterion.kind === 'none') return <> · {t('none', { id: criterion.id })}</>;
  return (
    <>
      {' · '}
      {t('line', { no: criterion.no })} · {criterion.text}
    </>
  );
}

const adviceText = 'line-clamp-2 w-full rounded-sm text-left text-muted-foreground wrap-anywhere';

function AdviceItem({
  item,
  name,
  onOpenAdvice,
}: {
  item: BoardAdvice;
  name?: string | undefined;
  onOpenAdvice?: ((targetExecutionId: string) => void) | undefined;
}) {
  const severityName = useSeverityName();
  const text = [...(name ? [name] : []), severityName(item.severity), firstLine(item.text)].join(
    ' · ',
  );
  return onOpenAdvice ? (
    <button
      type="button"
      onClick={() => onOpenAdvice(item.targetExecutionId)}
      className={cn(adviceText, 'hover:underline', focusRing)}
    >
      <bdi>{text}</bdi>
    </button>
  ) : (
    <bdi className={adviceText}>{text}</bdi>
  );
}

function AdviceGroup({
  name,
  items,
  onOpenAdvice,
}: {
  name?: string | undefined;
  items: BoardAdvice[];
  onOpenAdvice?: ((targetExecutionId: string) => void) | undefined;
}) {
  const t = useTranslations('Advice');
  const severityName = useSeverityName();
  const [open, setOpen] = useState(false);
  const id = useId();
  const [sole] = items;
  if (items.length === 1 && sole)
    return (
      <li data-board-advice>
        <AdviceItem item={sole} name={name} onOpenAdvice={onOpenAdvice} />
      </li>
    );
  const severity = gravest(items);
  return (
    <li data-board-advice>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={cn(
          'flex max-w-full items-center gap-1 rounded-sm text-left text-muted-foreground hover:underline',
          focusRing,
        )}
      >
        <bdi className="min-w-0 truncate">
          {[
            ...(name ? [name] : []),
            ...(severity ? [severityName(severity)] : []),
            t('count', { count: items.length }),
          ].join(' · ')}
        </bdi>
        <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
      </button>
      {open ? (
        <ul id={id} className="mt-0.5 grid gap-0.5 border-l border-border pl-3">
          {items.map((item) => (
            <li key={item.adviceId}>
              <AdviceItem item={item} onOpenAdvice={onOpenAdvice} />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function byAdviser(advice: BoardAdvice[]): [string, BoardAdvice[]][] {
  const groups = new Map<string, BoardAdvice[]>();
  for (const item of advice)
    groups.set(item.observerExecutionId, [...(groups.get(item.observerExecutionId) ?? []), item]);
  return [...groups];
}

function Issues({
  issues,
  advice,
  onOpenReview,
  adviser,
  onOpenAdvice,
}: {
  issues: BoardIssue[];
  advice: BoardAdvice[];
  onOpenReview?: ((reviewVersionId: string) => void) | undefined;
  adviser?: ((observerExecutionId: string) => string) | undefined;
  onOpenAdvice?: ((targetExecutionId: string) => void) | undefined;
}) {
  const t = useTranslations('Criteria');
  return (
    <ul className="mt-1 grid gap-0.5 border-l border-border pl-3">
      {issues.map((issue) => {
        const text = [
          ...(issue.round === null ? [] : [t('round', { no: issue.round })]),
          t(`severity.${issue.severity}`),
          issue.reason,
        ].join(' · ');
        return (
          <li key={`${issue.reviewVersionId}:${issue.criterionId}:${issue.reason}`}>
            {onOpenReview ? (
              <button
                type="button"
                onClick={() => onOpenReview(issue.reviewVersionId)}
                className={cn(
                  'line-clamp-3 w-full rounded-sm text-left wrap-anywhere hover:underline',
                  issue.latest && issue.severity === 'required'
                    ? 'text-warning'
                    : 'text-muted-foreground',
                  focusRing,
                )}
              >
                {text}
              </button>
            ) : (
              <span className="wrap-anywhere">{text}</span>
            )}
          </li>
        );
      })}
      {byAdviser(advice).map(([observer, items]) => (
        <AdviceGroup
          key={observer}
          name={adviser?.(observer)}
          items={items}
          onOpenAdvice={onOpenAdvice}
        />
      ))}
    </ul>
  );
}

export function CriteriaBoard({
  board,
  onOpenReview,
  decision,
  adviser,
  onOpenAdvice,
}: {
  board: Board;
  onOpenReview?: ((reviewVersionId: string) => void) | undefined;
  adviser?: ((observerExecutionId: string) => string) | undefined;
  onOpenAdvice?: ((targetExecutionId: string) => void) | undefined;
  decision?: ((label: string) => ReactNode) | undefined;
}) {
  const t = useTranslations('Criteria');
  const verdict = useTranslations('Artifact.verdict');
  const from = board.decision;
  const title = from ? from.title || t('untitled') : '';
  const origin = from
    ? t(from.deleted ? 'decisionDeleted' : board.changed ? 'decisionChanged' : 'decision', {
        title,
      })
    : board.changed
      ? t('changed')
      : null;
  const last = board.last;
  return (
    <div className="grid gap-3 text-caption">
      {origin ? (
        <p className="text-muted-foreground">
          {from && !from.deleted && decision ? decision(origin) : origin}
        </p>
      ) : null}
      <ol className="grid gap-2">
        {board.lines.map((line) => (
          <li key={line.no} data-criterion={line.no} className="grid grid-cols-[1.5rem_1fr]">
            <span className="tabular-nums text-muted-foreground">{line.no}</span>
            <div className="min-w-0">
              <p
                className="wrap-anywhere"
                style={
                  line.issues.some((issue) => issue.latest)
                    ? { fontVariationSettings: fontWeights.semibold }
                    : undefined
                }
              >
                {line.text}
              </p>
              {line.issues.length || line.advice.length ? (
                <Issues
                  issues={line.issues}
                  advice={line.advice}
                  onOpenReview={onOpenReview}
                  adviser={adviser}
                  onOpenAdvice={onOpenAdvice}
                />
              ) : null}
            </div>
          </li>
        ))}
      </ol>
      {board.outside.length || board.outsideAdvice.length ? (
        <section aria-label={t('outside')} className="pl-6">
          <p className="text-muted-foreground">{t('outside')}</p>
          <Issues
            issues={board.outside}
            advice={board.outsideAdvice}
            onOpenReview={onOpenReview}
            adviser={adviser}
            onOpenAdvice={onOpenAdvice}
          />
        </section>
      ) : null}
      <p className="text-muted-foreground">
        {!board.judged
          ? t('unjudged')
          : last
            ? last.round === null
              ? t('last', { verdict: verdict(last.verdict as 'pass') })
              : t('lastRound', { verdict: verdict(last.verdict as 'pass'), no: last.round })
            : t('notReviewed')}
      </p>
      {board.pending ? <p className="text-muted-foreground">{t('pending')}</p> : null}
      {board.earlier ? (
        <p className="text-muted-foreground">{t('earlier', { count: board.earlier })}</p>
      ) : null}
    </div>
  );
}
