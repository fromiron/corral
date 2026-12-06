import type { MeetingDecisionContent, MeetingView } from '@corral/contracts';
import { planCriteriaLimit, type WorkSession } from '@corral/core';
import {
  Badge,
  Button,
  Elevated,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Select,
  Textarea,
  useShape,
} from '@corral/react/components';
import { Ellipsis } from '@corral/react/icons';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../../../services.tsx';
import { newCommandId } from '../../../sessionActions.ts';
import { MeetingDiagnostics } from '../../../workbench/MeetingDiagnostics.tsx';
import { MeetingHandoff } from '../../../workbench/MeetingHandoff.tsx';
import { reveal } from '../../../workbench/reviewNavigation.ts';
import {
  adoptedFrom,
  type CandidateRef,
  decisionGate,
  meetingCandidates,
  openItems,
  unfiledDispositions,
} from './boardModel.ts';
import {
  changeDecisionEdit,
  claimedItems,
  DECISION_FIELDS,
  type DecisionDraft,
  type DecisionWithdrawal,
  meetingDecisionEdits,
  openCandidateDraft,
  openRevisionDraft,
} from './decisionDraft.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };
const SUMMARY_LINES = 3;
const candidateKey = (ref: CandidateRef) => `${ref.minutesId}/${ref.candidate.candidateId}`;
const keyed = (values: readonly string[]) =>
  values.map((value, index) => ({ value, key: `${index}:${value}` }));

export function DecisionGate({
  session,
  view,
  onChange,
}: {
  session: WorkSession;
  view: MeetingView;
  onChange(): Promise<void>;
}) {
  const t = useTranslations('MeetingsDecisions');
  const tb = useTranslations('MeetingBoard');
  const { meetings } = useServices();
  const sessionId = session.sessionId;
  const draft = useStore(meetingDecisionEdits, (all) => all[sessionId]?.draft ?? null);
  const withdrawal = useStore(meetingDecisionEdits, (all) => all[sessionId]?.withdrawal ?? null);
  const revealFrom = useStore(meetingDecisionEdits, (all) => all[sessionId]?.reveal ?? null);
  const setDraft = (next: DecisionDraft | null) => changeDecisionEdit(sessionId, { draft: next });
  const setWithdrawal = (next: DecisionWithdrawal | null) =>
    changeDecisionEdit(sessionId, { withdrawal: next });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const returnFocus = useRef(false);
  const gate = decisionGate(view);
  const shape = useShape();

  const bringForm = (node: HTMLFormElement | null) => {
    if (!node || !revealFrom) return;
    opener.current = revealFrom;
    changeDecisionEdit(sessionId, { reveal: null });
    reveal(node);
    node.querySelector<HTMLTextAreaElement>('textarea[name="goal"]')?.focus({
      preventScroll: true,
    });
  };
  const takeFocusBack = (node: HTMLElement | null) => {
    if (!node || !returnFocus.current) return;
    returnFocus.current = false;
    node.focus();
  };
  const closeDraft = () => {
    setDraft(null);
    if (opener.current?.isConnected) opener.current.focus();
    else returnFocus.current = true;
  };

  const run = async (kind: 'adopt' | 'withdraw') => {
    const cleanedDraft = draft && {
      ...draft,
      content: {
        ...draft.content,
        goal: draft.content.goal.trim(),
        ...Object.fromEntries(
          DECISION_FIELDS.map((field) => [
            field,
            draft.content[field].map((line) => line.trim()).filter(Boolean),
          ]),
        ),
      },
    };
    const body = kind === 'adopt' ? cleanedDraft : withdrawal;
    if (!body || busy) return;
    const key = JSON.stringify([kind, body]);
    const pending = meetingDecisionEdits.getState()[sessionId]?.command;
    const commandId = pending?.key === key ? pending.id : newCommandId();
    changeDecisionEdit(sessionId, { command: { key, id: commandId } });
    setBusy(true);
    setError('');
    try {
      const adoption = cleanedDraft && {
        minutesId: cleanedDraft.minutesId,
        candidateId: cleanedDraft.candidateId,
        content: cleanedDraft.content,
        ...(cleanedDraft.supersedesVersionId
          ? { supersedesVersionId: cleanedDraft.supersedesVersionId }
          : {}),
      };
      const claims = cleanedDraft?.boardItems?.length
        ? claimedItems(cleanedDraft.content, cleanedDraft.boardItems, view.board)
        : [];
      const result =
        kind === 'adopt' && adoption
          ? await meetings.adopt(sessionId, {
              ...adoption,
              ...(claims.length ? { itemMetadata: claims } : {}),
              commandId,
            })
          : withdrawal
            ? await meetings.withdraw(sessionId, { ...withdrawal, commandId })
            : null;
      if (!result) return;
      if (!result.ok) {
        setError(result.message);
        return;
      }
      changeDecisionEdit(sessionId, { draft: null, withdrawal: null, command: null });
      await onChange();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const open = openItems(view);
  const openLine = [
    ...(open.dissent ? [t('openDissent', { count: open.dissent })] : []),
    ...(open.unverified ? [t('openUnverified', { count: open.unverified })] : []),
  ].join(' · ');
  const frame = (
    head: ReactNode,
    content: MeetingDecisionContent,
    foot: ReactNode,
    diagnostics?: string,
  ) => (
    <div className="grid min-w-0 gap-x-6 gap-y-3 @2xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] @2xl:grid-rows-[auto_1fr]">
      <div className="flex min-w-0 flex-col gap-2">{head}</div>
      <div className="flex min-w-0 flex-col gap-3 @2xl:col-start-2 @2xl:row-span-2 @2xl:row-start-1">
        <div className="grid min-w-0 gap-3 @3xl:grid-cols-2">
          <SummaryList title={t('acceptanceCriteria')} values={content.acceptanceCriteria} />
          <SummaryList title={t('actions')} values={content.actions} />
        </div>
        <details data-gate-content>
          <summary>{t('fullContent')}</summary>
          <div className="mt-2 flex flex-col gap-2">
            <DecisionContent content={content} />
            {diagnostics ? <MeetingDiagnostics text={diagnostics} /> : null}
          </div>
        </details>
      </div>
      <div className="flex min-w-0 flex-col gap-3 @2xl:col-start-1 @2xl:row-start-2">{foot}</div>
    </div>
  );

  const body = () => {
    if (draft)
      return (
        <form
          ref={bringForm}
          className="flex min-w-0 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run('adopt');
          }}
        >
          <h3 className="text-subtitle" style={semibold}>
            {t(draft.supersedesVersionId ? 'revise' : 'adopt')}
          </h3>
          <p className="text-caption text-muted-foreground">{t('editHint')}</p>
          <fieldset disabled={busy} className="grid min-w-0 gap-3 @2xl:grid-cols-2">
            <label className="flex flex-col gap-1 @2xl:col-span-2">
              {t('goal')}
              <Textarea
                name="goal"
                required
                maxLength={4000}
                rows={2}
                value={draft.content.goal}
                onChange={(event) =>
                  setDraft({ ...draft, content: { ...draft.content, goal: event.target.value } })
                }
              />
            </label>
            {DECISION_FIELDS.map((field) => (
              <label key={field} className="flex flex-col gap-1">
                {t(field)}
                <Textarea
                  name={field}
                  rows={2}
                  value={draft.content[field].join('\n')}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      content: { ...draft.content, [field]: event.target.value.split('\n') },
                    })
                  }
                />
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !draft.content.goal.trim()}>
              {t('adopt')}
            </Button>
            <Button type="button" variant="tertiary" disabled={busy} onClick={closeDraft}>
              {t('cancel')}
            </Button>
          </div>
        </form>
      );
    if (gate.kind === 'decision') {
      const { decision, number } = gate;
      const unfiled = unfiledDispositions(view, decision);
      return frame(
        <>
          <Badge color="green" className="self-start" data-gate-state>
            {t('version', { number })}
          </Badge>
          <h3 className="text-subtitle wrap-anywhere" style={semibold}>
            {decision.content.goal}
          </h3>
        </>,
        decision.content,
        <>
          {planCriteriaLimit(decision.content.acceptanceCriteria) ? (
            <p role="status" className="text-warning">
              {t('criteriaLimit')}
            </p>
          ) : null}
          {unfiled ? (
            <p role="status" className="text-muted-foreground">
              {t('unfiled', { count: unfiled })}
            </p>
          ) : null}
          {openLine ? <p className="text-muted-foreground">{openLine}</p> : null}
          <MeetingHandoff
            session={session}
            decision={decision}
            onChange={onChange}
            lead
            beside={
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      data-gate-menu
                      aria-label={tb('cardActions', { text: decision.content.goal })}
                      disabled={busy}
                      ref={takeFocusBack}
                    />
                  }
                >
                  <Ellipsis />
                </MenuTrigger>
                <MenuPopup align="start">
                  <MenuItem
                    onClick={(event) => openRevisionDraft(view, decision, event.currentTarget)}
                  >
                    {t('revise')}
                  </MenuItem>
                  <MenuItem
                    variant="destructive"
                    onClick={() => setWithdrawal({ versionId: decision.versionId, reason: '' })}
                  >
                    {t('withdraw')}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            }
          />
          {withdrawal?.versionId === decision.versionId ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run('withdraw');
              }}
            >
              <label className="flex flex-col gap-1">
                {t('withdrawReason')}
                <Textarea
                  required
                  maxLength={2000}
                  rows={2}
                  disabled={busy}
                  value={withdrawal.reason}
                  onChange={(event) => setWithdrawal({ ...withdrawal, reason: event.target.value })}
                />
              </label>
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  tone="destructive"
                  type="submit"
                  disabled={busy || !withdrawal.reason.trim()}
                >
                  {t('confirmWithdraw')}
                </Button>
                <Button
                  variant="tertiary"
                  type="button"
                  disabled={busy}
                  onClick={() => setWithdrawal(null)}
                >
                  {t('cancel')}
                </Button>
              </div>
            </form>
          ) : null}
        </>,
        decision.versionId,
      );
    }
    if (gate.kind === 'candidates') {
      const shown =
        gate.candidates.find((ref) => candidateKey(ref) === chosen) ?? gate.candidates[0]!;
      return frame(
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge variant="dot" color="amber" data-gate-state>
              {t('proposed')}
            </Badge>
            {gate.candidates.length > 1 ? (
              <Select
                variant="chip"
                label={t('candidate')}
                value={candidateKey(shown)}
                onValueChange={setChosen}
                options={gate.candidates.map((ref, at) => ({
                  value: candidateKey(ref),
                  label: t('candidateOf', { number: at + 1, count: gate.candidates.length }),
                  hint: ref.candidate.content.goal,
                }))}
              />
            ) : null}
          </div>
          <h3 className="text-subtitle wrap-anywhere" style={semibold}>
            {shown.candidate.content.goal}
          </h3>
        </>,
        shown.candidate.content,
        <>
          {openLine ? <p className="text-muted-foreground">{openLine}</p> : null}
          <div>
            <Button
              disabled={busy}
              ref={takeFocusBack}
              onClick={(event) =>
                openCandidateDraft(view, shown.minutesId, shown.candidate, event.currentTarget)
              }
            >
              {t('editCandidate')}
            </Button>
          </div>
        </>,
      );
    }
    return null;
  };
  const shown = body();

  const others =
    gate.kind === 'decision'
      ? meetingCandidates(view).filter((ref) => !adoptedFrom(view, ref))
      : [];
  const past = (view.decisions ?? []).flatMap((decision, index) =>
    gate.kind === 'decision' && gate.decision.versionId === decision.versionId
      ? []
      : [{ decision, number: index + 1 }],
  );

  return (
    <section
      aria-label={t('gate')}
      data-decision-gate={draft ? 'draft' : gate.kind}
      className="@container flex min-w-0 flex-col gap-3 text-body"
    >
      {shown ? (
        <Elevated offset={1} className={`${shape.container} min-w-0 p-4`}>
          {shown}
        </Elevated>
      ) : (
        <p className="text-muted-foreground">{t('waiting')}</p>
      )}
      {error ? (
        <p role="alert" className="text-danger wrap-anywhere">
          {error}
        </p>
      ) : null}
      {others.length + past.length ? (
        <details data-decision-history className="min-w-0">
          <summary>{t('history', { count: others.length + past.length })}</summary>
          <div className="mt-2 flex min-w-0 flex-col gap-2">
            {others.map((ref) => (
              <article
                key={candidateKey(ref)}
                data-candidate={ref.candidate.candidateId}
                aria-label={t('candidate')}
                className="flex min-w-0 flex-col gap-2 fill-group p-3"
              >
                <Badge variant="dot" color="amber" className="self-start">
                  {t('proposed')}
                </Badge>
                <h4 className="wrap-anywhere" style={semibold}>
                  {ref.candidate.content.goal}
                </h4>
                <div>
                  <Button
                    variant="tertiary"
                    disabled={busy}
                    onClick={(event) =>
                      openCandidateDraft(view, ref.minutesId, ref.candidate, event.currentTarget)
                    }
                  >
                    {t('editCandidate')}
                  </Button>
                </div>
              </article>
            ))}
            {past.map(({ decision, number }) => {
              const withdrawn = view.decisionWithdrawals?.find(
                (w) => w.versionId === decision.versionId,
              );
              const superseded = view.decisions?.find(
                (d) => d.supersedesVersionId === decision.versionId,
              );
              return (
                <article
                  key={decision.versionId}
                  aria-label={t('decision')}
                  className="flex min-w-0 flex-col gap-2 fill-group p-3"
                >
                  <h4 className="wrap-anywhere" style={semibold}>
                    {t('decisionLabel', { number, goal: decision.content.goal })}
                  </h4>
                  <p className="text-caption text-muted-foreground wrap-anywhere">
                    {withdrawn
                      ? `${t('withdrawn')}: ${withdrawn.reason}`
                      : superseded
                        ? t('supersededBy', {
                            number: (view.decisions?.indexOf(superseded) ?? 0) + 1,
                          })
                        : t('adopted')}
                  </p>
                  <MeetingDiagnostics
                    text={[decision.versionId, ...(superseded ? [superseded.versionId] : [])].join(
                      '\n',
                    )}
                  />
                  <details>
                    <summary>{t('fullContent')}</summary>
                    <div className="mt-2">
                      <DecisionContent content={decision.content} />
                    </div>
                  </details>
                </article>
              );
            })}
          </div>
        </details>
      ) : null}
    </section>
  );
}

function SummaryList({ title, values }: { title: string; values: readonly string[] }) {
  const t = useTranslations('MeetingsDecisions');
  const more = values.length - SUMMARY_LINES;
  return (
    <div className="min-w-0">
      <h4 className="text-caption text-muted-foreground" style={semibold}>
        {title}
      </h4>
      {values.length ? (
        <ul className="list-outside list-disc pl-5">
          {keyed(values.slice(0, SUMMARY_LINES)).map((line) => (
            <li key={line.key} className="wrap-anywhere">
              <span className="line-clamp-2">{line.value}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t('noneRecorded')}</p>
      )}
      {more > 0 ? (
        <p className="text-caption text-muted-foreground">{t('more', { count: more })}</p>
      ) : null}
    </div>
  );
}

function TextList({ title, values }: { title: string; values: readonly string[] }) {
  const t = useTranslations('MeetingsDecisions');
  return (
    <div>
      <h4 style={semibold}>{title}</h4>
      {values.length ? (
        <ul className="list-outside list-disc pl-5">
          {keyed(values).map((line) => (
            <li key={line.key} className="wrap-anywhere">
              {line.value}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t('noneRecorded')}</p>
      )}
    </div>
  );
}

function DecisionContent({ content }: { content: MeetingDecisionContent }) {
  const t = useTranslations('MeetingsDecisions');
  return (
    <div className="flex flex-col gap-2">
      {DECISION_FIELDS.map((field) => (
        <TextList key={field} title={t(field)} values={content[field]} />
      ))}
    </div>
  );
}
