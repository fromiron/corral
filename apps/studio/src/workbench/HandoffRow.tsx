import type { MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import {
  AgentStatusIcon,
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  focusRingOutside,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Tooltip,
} from '@corral/react/components';
import { Ellipsis } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type Ref, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { DecisionDocument } from './DecisionDocument.tsx';
import {
  AskAgainButton,
  CheckRows,
  type HandoffAction,
  HandoffMoves,
  handoffMoves,
  OutcomeWords,
  resultSpeakers,
  useHandoffOutcome,
} from './handoffOutcome.tsx';
import { MeetingDiagnostics } from './MeetingDiagnostics.tsx';
import { useSessionAge } from './useSessionAge.ts';

export function HandoffRow({
  receipt,
  outgoing,
  meeting,
  namesDecision,
  busy,
  rowRef,
  focusItem,
  itemRef,
  onAct,
}: {
  receipt: MeetingHandoffReceipt;
  outgoing: boolean;
  meeting?: MeetingView | undefined;
  namesDecision: boolean;
  busy: boolean;
  rowRef?: Ref<HTMLLIElement> | undefined;
  focusItem?: string | undefined;
  itemRef?: ((node: HTMLLIElement | null) => void) | undefined;
  onAct: (action: HandoffAction, askedId?: string) => void;
}) {
  const t = useTranslations('MeetingsHandoff');
  const age = useSessionAge();
  const details = useId();
  const [open, setOpen] = useState(false);
  const [shownFor, setShownFor] = useState<string>();
  if (focusItem !== shownFor) {
    setShownFor(focusItem);
    if (focusItem) setOpen(true);
  }
  const { ended, words, why, rows, icon } = useHandoffOutcome(receipt, outgoing);
  const gone = outgoing ? receipt.targetDeleted : receipt.sourceDeleted;
  const intact = !receipt.sourceDeleted && !receipt.targetDeleted;
  const other = (outgoing ? receipt.targetTitle : receipt.sourceTitle) || t('untitledSession');
  const decision = meeting?.decisions?.find((item) => item.versionId === receipt.decisionVersionId);
  const goal = namesDecision ? decision?.content.goal : undefined;
  const subject = gone ? t('deletedSession', { title: other }) : other;
  const criteria = receipt.criteria ?? [];
  const leftOut = receipt.leftOutCriteria ?? [];
  const runId = receipt.targetDeleted ? null : (receipt.result?.runId ?? receipt.runId);
  const artifact = runId ? receipt.result?.artifactVersionId : null;
  const askable = intact && outgoing && ended;
  const speakers = askable && meeting ? resultSpeakers(receipt, meeting) : [];
  const [first, ...rest] = speakers;
  const moves = handoffMoves(receipt, ended, meeting);
  return (
    <li
      ref={rowRef}
      data-handoff={receipt.commandId}
      tabIndex={-1}
      className={cn(
        'flex min-w-0 flex-col gap-2 py-3 pr-2.5 pl-4 first:rounded-t-xl last:rounded-b-xl',
        focusRing,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div
          className={cn(
            'flex flex-1 items-start gap-2.5',
            moves.length || askable ? 'min-w-48' : 'min-w-0',
          )}
        >
          <span className="grid h-5 shrink-0 place-items-center">
            <AgentStatusIcon status={icon} />
          </span>
          <div className="grid min-w-0 gap-0.5">
            {gone ? (
              <span
                className="line-clamp-2 wrap-anywhere"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {subject}
              </span>
            ) : (
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId: outgoing ? receipt.targetSessionId : receipt.sourceSessionId }}
                title={t(outgoing ? 'targetLink' : 'sourceLink')}
                className={cn(
                  'line-clamp-2 rounded-sm wrap-anywhere hover:underline',
                  focusRingOutside,
                )}
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {subject}
              </Link>
            )}
            <p className="flex min-w-0 flex-wrap gap-x-1.5 text-caption text-muted-foreground">
              <OutcomeWords
                words={[
                  ...(goal && goal !== other ? [{ key: 'goal', text: goal }] : []),
                  ...words,
                  { key: 'age', text: age(receipt.createdAt) },
                ]}
              />
            </p>
            {why ? <p className="text-caption wrap-anywhere">{why}</p> : null}
          </div>
        </div>
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1">
          <HandoffMoves moves={moves} busy={busy} onAct={onAct} />
          {askable ? (
            <AskAgainButton
              speaker={first}
              meeting={meeting}
              busy={busy}
              onAsk={(participantId) => onAct('rediscuss', participantId)}
            />
          ) : null}
          {runId || first ? (
            <Menu>
              <Tooltip content={t('more')}>
                <MenuTrigger
                  render={<Button variant="ghost" size="icon-compact" aria-label={t('more')} />}
                >
                  <Ellipsis />
                </MenuTrigger>
              </Tooltip>
              <MenuPopup align="end">
                {rest.map((person) => (
                  <MenuItem
                    key={person.participantId}
                    disabled={busy}
                    onClick={() => onAct('rediscuss', person.participantId)}
                  >
                    {t('askAgain', { name: person.name })}
                  </MenuItem>
                ))}
                {first ? (
                  <MenuItem disabled={busy} onClick={() => onAct('rediscuss')}>
                    {t('rediscuss')}
                  </MenuItem>
                ) : null}
                {first && runId ? <MenuSeparator /> : null}
                {runId && artifact ? (
                  <MenuItem
                    render={
                      <Link
                        to="/runs/$runId"
                        params={{ runId }}
                        search={{ view: 'results', result: artifact }}
                      />
                    }
                  >
                    {t('resultLink')}
                  </MenuItem>
                ) : null}
                {runId ? (
                  <MenuItem render={<Link to="/runs/$runId" params={{ runId }} />}>
                    {t('runLink')}
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
          <Tooltip content={t('details')}>
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={t('details')}
              aria-expanded={open}
              aria-controls={details}
              onClick={() => setOpen(!open)}
            >
              <DisclosureChevron open={open} />
            </Button>
          </Tooltip>
        </div>
      </div>
      <Collapse open={open} id={details}>
        <div className="flex flex-col gap-3 pt-1 pb-1 pl-6">
          {decision ? (
            <DecisionDocument
              content={decision.content}
              items={decision.itemMetadata ?? []}
              focusItem={focusItem}
              lineRef={itemRef}
            />
          ) : criteria.length ? (
            <section className="grid gap-1">
              <h3 className="text-caption text-muted-foreground">{t('criteria')}</h3>
              <ol className="list-decimal pl-5 marker:text-muted-foreground">
                {criteria.map((text) => (
                  <li key={text} className="wrap-anywhere">
                    {text}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {leftOut.length ? (
            <section className="grid gap-1">
              <h3 className="text-caption text-muted-foreground">{t('leftOut')}</h3>
              <ul className="list-disc pl-5 text-muted-foreground marker:text-muted-foreground">
                {leftOut.map(({ text }) => (
                  <li key={text} className="wrap-anywhere">
                    {text}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <CheckRows rows={rows} />
          <MeetingDiagnostics
            text={[
              `${t('decisionVersion')} · ${receipt.decisionVersionId}`,
              `${t('execution')} · ${receipt.execution.choice.modelProfile}`,
            ].join('\n')}
          />
        </div>
      </Collapse>
    </li>
  );
}
