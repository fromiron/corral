import {
  type MeetingDecisionContent,
  type MeetingDecisionItemMeta,
  type MeetingView,
  SECRETARY_ID,
} from '@corral/contracts';
import { meetingBoardDraft, planCriteriaLimit, type WorkSession } from '@corral/core';
import {
  Badge,
  Button,
  cn,
  Elevated,
  focusRing,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Select,
  Textarea,
  useShape,
} from '@corral/react/components';
import { Check, Copy, Ellipsis, Link } from '@corral/react/icons';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../../../services.tsx';
import { newCommandId } from '../../../sessionActions.ts';
import { MeetingDiagnostics } from '../../../workbench/MeetingDiagnostics.tsx';
import { MeetingHandoff } from '../../../workbench/MeetingHandoff.tsx';
import { useMeetingPeople } from '../../../workbench/meetingPeople.ts';
import { reveal } from '../../../workbench/reviewNavigation.ts';
import {
  adoptedFrom,
  type BoardCard,
  type CandidateRef,
  type DecisionField,
  decisionGate,
  meetingCandidates,
  openItems,
  unfiledDispositions,
} from './boardModel.ts';
import {
  candidateDraft,
  changeDecisionEdit,
  claimedItems,
  DECISION_FIELDS,
  type DecisionDraft,
  type DecisionWithdrawal,
  meetingDecisionEdits,
  openCandidateDraft,
  openRevisionDraft,
} from './decisionDraft.ts';
import type { FinalLink } from './MeetingBoard.tsx';

const semibold = { fontVariationSettings: fontWeights.semibold };
const NOTHING: MeetingDecisionContent = {
  goal: '',
  scope: [],
  excludedScope: [],
  acceptanceCriteria: [],
  remainingDissent: [],
  evidence: [],
  risks: [],
  actions: [],
  rejectedAlternatives: [],
};
const everydayDecision = (content: MeetingDecisionContent) =>
  content.acceptanceCriteria.length === 0 && content.actions.length === 0;
const candidateKey = (ref: CandidateRef) => `${ref.minutesId}/${ref.candidate.candidateId}`;
const keyed = (values: readonly string[]) =>
  values.map((value, index) => ({ value, key: `${index}:${value}` }));

export function DecisionGate({
  session,
  view,
  onChange,
  link,
  focusItem,
  onAskSecretary,
  askDisabled = false,
}: {
  session: WorkSession;
  view: MeetingView;
  onChange(): Promise<void>;
  link?: FinalLink | undefined;
  focusItem?: string | undefined;
  onAskSecretary?: (() => void) | undefined;
  askDisabled?: boolean;
}) {
  const t = useTranslations('MeetingsDecisions');
  const tb = useTranslations('MeetingBoard');
  const th = useTranslations('MeetingsHandoff');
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
  const [handoffShown, setHandoffShown] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const returnFocus = useRef(false);
  const adoptedVersion = useRef<string | null>(null);
  const versionLabelId = useId();
  const { nameOf } = useMeetingPeople(view.config);
  const gate = decisionGate(view);
  const shape = useShape();
  const chosenVersion = focusItem
    ? view.decisions?.findLast((d) => d.itemMetadata?.some((item) => item.itemId === focusItem))
        ?.versionId
    : undefined;
  const focused = useRef<string | null>(null);
  const bringItem = (node: HTMLLIElement | null) => {
    if (!node || !focusItem || focused.current === focusItem) return;
    focused.current = focusItem;
    for (
      let parent = node.closest('details');
      parent;
      parent = parent.parentElement?.closest('details') ?? null
    )
      parent.open = true;
    reveal(node);
    node.focus({ preventScroll: true });
  };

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

  const run = async (kind: 'adopt' | 'withdraw', adopting: DecisionDraft | null = draft) => {
    const cleanedDraft = adopting && {
      ...adopting,
      content: {
        ...adopting.content,
        goal: adopting.content.goal.trim(),
        ...Object.fromEntries(
          DECISION_FIELDS.map((field) => [
            field,
            adopting.content[field].map((line) => line.trim()).filter(Boolean),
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
      if ('decision' in result) adoptedVersion.current = result.decision.versionId;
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
  const cardOf = (cardId: string | undefined) =>
    view.board?.cards.find((card) => card.cardId === cardId);
  const frame = (
    head: ReactNode,
    content: MeetingDecisionContent,
    items: readonly MeetingDecisionItemMeta[],
    foot: ReactNode,
    diagnostics?: string,
  ) => (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-2">{head}</div>
      <div data-gate-content className="flex min-w-0 flex-col gap-3">
        <DecisionDocument
          content={content}
          items={items}
          cardOf={cardOf}
          link={link}
          focusItem={
            gate.kind === 'decision' && gate.decision.versionId === chosenVersion
              ? focusItem
              : undefined
          }
          bringItem={bringItem}
        />
        {diagnostics ? <MeetingDiagnostics text={diagnostics} /> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3">{foot}</div>
    </div>
  );
  const copyDecision = async (content: MeetingDecisionContent) => {
    const text = decisionText(content, (field) => t(field));
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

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
      const everyday = everydayDecision(decision.content) && !handoffShown;
      const menu = (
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
            {everyday ? (
              <MenuItem onClick={() => setHandoffShown(true)}>{th('open')}</MenuItem>
            ) : null}
            <MenuItem onClick={(event) => openRevisionDraft(view, decision, event.currentTarget)}>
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
      );
      const copiedNow = copied === decisionText(decision.content, (field) => t(field));
      return frame(
        <>
          <Badge id={versionLabelId} color="green" className="self-start" data-gate-state>
            {t('version', { number })}
          </Badge>
          <h3
            aria-describedby={versionLabelId}
            tabIndex={-1}
            className={cn('text-title wrap-anywhere', focusRing)}
            style={semibold}
            ref={(node) => {
              if (!node || adoptedVersion.current !== decision.versionId) return;
              adoptedVersion.current = null;
              reveal(node.parentElement);
              node.focus({ preventScroll: true });
            }}
          >
            {decision.content.goal}
          </h3>
        </>,
        decision.content,
        decision.itemMetadata ?? [],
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
          {everyday ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button disabled={busy} onClick={() => void copyDecision(decision.content)}>
                {copiedNow ? <Check /> : <Copy />}
                {t(copiedNow ? 'copied' : 'copyDecision')}
              </Button>
              {menu}
            </div>
          ) : (
            <MeetingHandoff
              session={session}
              decision={decision}
              onChange={onChange}
              lead
              beside={menu}
              startOpen={handoffShown}
              onClose={
                handoffShown
                  ? () => {
                      returnFocus.current = true;
                      setHandoffShown(false);
                    }
                  : undefined
              }
            />
          )}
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
        gate.candidates.find((ref) => candidateKey(ref) === chosen) ?? gate.candidates[0];
      if (!shown) return null;
      const projected = view.board
        ? meetingBoardDraft(shown.candidate.content, view.board)
        : { content: shown.candidate.content, itemMetadata: [] };
      const everyday = everydayDecision(projected.content);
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
          <h3 className="text-title wrap-anywhere" style={semibold}>
            {shown.candidate.content.goal}
          </h3>
        </>,
        projected.content,
        projected.itemMetadata,
        <>
          {openLine ? <p className="text-muted-foreground">{openLine}</p> : null}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {everyday ? (
              <Button
                data-gate-decide
                disabled={busy}
                onClick={() =>
                  void run('adopt', candidateDraft(view, shown.minutesId, shown.candidate))
                }
              >
                {t('decideAsIs')}
              </Button>
            ) : null}
            <Button
              variant={everyday ? 'tertiary' : 'primary'}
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
    const soFar = view.board
      ? meetingBoardDraft({ ...NOTHING, goal: t('soFar') }, view.board)
      : null;
    const ask = onAskSecretary ? (
      <div>
        <Button data-gate-ask disabled={askDisabled} onClick={onAskSecretary}>
          {t('askSecretary', { name: nameOf(SECRETARY_ID) })}
        </Button>
      </div>
    ) : null;
    if (soFar?.itemMetadata.length)
      return frame(
        <h3 className="text-caption text-muted-foreground" style={semibold}>
          {t('soFar')}
        </h3>,
        soFar.content,
        soFar.itemMetadata,
        ask,
      );
    return ask ? (
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-muted-foreground">{t('waiting')}</p>
        {ask}
      </div>
    ) : null;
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
      tabIndex={-1}
      className={cn('@container flex min-w-0 flex-col gap-3 rounded-lg text-body', focusRing)}
    >
      {shown ? (
        <Elevated offset={1} className={`${shape.container} min-w-0 p-4`}>
          {shown}
        </Elevated>
      ) : (
        <p className="text-muted-foreground">{t('startDiscussion')}</p>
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
                      <DecisionDocument
                        content={decision.content}
                        items={decision.itemMetadata ?? []}
                        focusItem={decision.versionId === chosenVersion ? focusItem : undefined}
                        bringItem={bringItem}
                        cardOf={cardOf}
                        link={undefined}
                      />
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

type Section = { key: string; title: string; fields: readonly DecisionField[]; always: boolean };

function sections(content: MeetingDecisionContent, title: (key: string) => string): Section[] {
  const of = (key: string, fields: readonly DecisionField[], always: boolean): Section => ({
    key,
    title: title(key),
    fields,
    always,
  });
  return everydayDecision(content)
    ? [
        of('chosen', ['scope'], false),
        of('reasons', ['evidence'], false),
        of('notChosen', ['rejectedAlternatives', 'excludedScope'], false),
        of('remainingDissent', ['remainingDissent'], false),
        of('risks', ['risks'], false),
      ]
    : [
        of('scope', ['scope'], true),
        of('excluded', ['excludedScope', 'rejectedAlternatives'], true),
        of('acceptanceCriteria', ['acceptanceCriteria'], true),
        of('actions', ['actions'], true),
        of('remainingDissent', ['remainingDissent'], false),
        of('evidence', ['evidence'], false),
        of('risks', ['risks'], false),
      ];
}

function decisionText(content: MeetingDecisionContent, title: (key: string) => string) {
  return [
    content.goal,
    ...sections(content, title).flatMap((section) => {
      const lines = section.fields.flatMap((field) => content[field]);
      return lines.length ? ['', section.title, ...lines.map((line) => `- ${line}`)] : [];
    }),
  ].join('\n');
}

function DecisionDocument({
  content,
  items,
  cardOf,
  link,
  focusItem,
  bringItem,
}: {
  content: MeetingDecisionContent;
  items: readonly MeetingDecisionItemMeta[];
  cardOf(cardId: string | undefined): BoardCard | undefined;
  link: FinalLink | undefined;
  focusItem?: string | undefined;
  bringItem?: (node: HTMLLIElement | null) => void;
}) {
  const t = useTranslations('MeetingsDecisions');
  const linkedItem = focusItem ? items.find((item) => item.itemId === focusItem) : undefined;
  const linked = new Map(
    items.flatMap((item) =>
      item.boardCardId && cardOf(item.boardCardId)
        ? [[`${item.field}:${item.index}`, item.boardCardId] as const]
        : [],
    ),
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {sections(content, (key) => t(key)).map((section) => {
        const lines = section.fields.flatMap((field) =>
          content[field].map((value, index) => ({
            value,
            key: `${field}:${index}`,
            cardId: linked.get(`${field}:${index}`),
            target: linkedItem?.field === field && linkedItem.index === index,
          })),
        );
        if (!lines.length && !section.always) return null;
        return (
          <div key={section.key} data-final-section={section.key} className="min-w-0">
            <h4 className="text-caption text-muted-foreground" style={semibold}>
              {section.title}
            </h4>
            {lines.length ? (
              <ul className="list-outside list-disc pl-5">
                {lines.map((line) => {
                  const card = cardOf(line.cardId);
                  return (
                    <li
                      key={line.key}
                      className={cn(
                        'wrap-anywhere',
                        line.target && ['rounded-sm bg-active', focusRing],
                      )}
                      tabIndex={line.target ? -1 : undefined}
                      ref={line.target ? bringItem : undefined}
                      aria-current={line.target ? 'true' : undefined}
                    >
                      {link && card ? (
                        <button
                          type="button"
                          data-final-line={card.cardId}
                          data-final-hot={link.hot === card.cardId || undefined}
                          aria-label={t('showCard', { text: card.title ?? line.value })}
                          className={cn(
                            'group/line -mx-1 block w-[calc(100%+0.5rem)] rounded-sm px-1 text-start transition-colors duration-(--duration-fast) hover:bg-hover data-final-hot:bg-active',
                            focusRing,
                          )}
                          onPointerEnter={() => link.onHot(card.cardId)}
                          onPointerLeave={() => link.onHot(null)}
                          onFocus={() => link.onHot(card.cardId)}
                          onBlur={() => link.onHot(null)}
                          onClick={() => link.onShowCard(card.cardId)}
                        >
                          {card.title ? (
                            <>
                              <span data-final-title style={semibold}>
                                {card.title}
                              </span>
                              <span aria-hidden="true" className="text-muted-foreground">
                                {' — '}
                              </span>
                            </>
                          ) : null}
                          {line.value}
                          <Link
                            aria-hidden="true"
                            data-final-source
                            className="ms-1.5 inline size-3 align-[-0.1em] text-muted-foreground transition-colors duration-(--duration-fast) group-hover/line:text-foreground group-focus-visible/line:text-foreground group-data-final-hot/line:text-foreground"
                          />
                        </button>
                      ) : (
                        line.value
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-muted-foreground">{t('noneRecorded')}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
