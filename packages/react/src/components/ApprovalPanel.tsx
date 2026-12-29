import {
  CheckPlan,
  CommandPlan,
  HashlineEditInput,
  PiEditInput,
  PiWriteInput,
  type Receipt,
  RunCommandArgs,
  ToolPermissionPlan,
} from '@corral/contracts';
import { type ApprovalView, validToolPermissionPlan } from '@corral/core';
import { type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { FROZEN_INSTALL_COMMAND } from '../check-preparation.ts';
import type { RunSessionStore } from '../run/session.ts';
import { FirstRow, RowAction } from './FirstRow.tsx';
import { useFreshDecisions } from './freshDecisions.ts';
import { InteractionPanel, interactionShown } from './InteractionPanel.tsx';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  AgentCard,
  AgentStatusIcon,
  Banner,
  BannerTitle,
  Button,
  Collapse,
  DisclosureChevron,
  fontWeights,
  SizeScope,
} from './index.ts';
import { LineDiff } from './LineDiff.tsx';
import {
  RequestAreaContext,
  RequestCardHead,
  RequestPageContext,
  requestCard,
  useRequestOwner,
} from './RequestCard.tsx';
import { nextResponseTarget } from './responseFocus.ts';
import { WorkPlanPanel } from './WorkPlanPanel.tsx';

/**
 * A waiting call's plan as its card reads it from the call's body: null when the body is not
 * a valid plan for this very approval (another fingerprint, or a plan the core refuses).
 */
export function waitingToolPlan(text: string | undefined, fingerprint: string) {
  const plan = ToolPermissionPlan.parse(JSON.parse(text ?? 'null'));
  if (plan.fingerprint !== fingerprint || !validToolPermissionPlan(plan))
    throw new Error('permission changed');
  return plan;
}

/**
 * A call in one line, as its card and the activity bar name it: its tool, then its main subject
 * (the command it runs, the file it touches, or where a file moves from and to) when it has one.
 * `whole` says the line holds every argument of the call, on one line and not cut: only then does
 * the card's title stand for the call without its body (features/permission-surface.md).
 */
export function callLine(plan: ToolPermissionPlan, toolLabel: (name: string) => string) {
  const found = callSubject(plan);
  const subject = found?.text ?? null;
  const tool = toolLabel(plan.descriptor.name);
  return {
    tool,
    subject,
    whole: Boolean(found?.whole),
    text: subject ? `${tool} · ${subject}` : tool,
  };
}

const SUBJECT_MAX = 80;
/** Every character that ends a line, whatever its kind: a subject with one is several lines. */
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;
/**
 * Characters a line draws as nothing, as a blank or a box, or reorders: controls but a tab, format
 * characters such as direction overrides and zero-width ones, the default-ignorable ones such as
 * variation selectors and Hangul fillers, those drawn blank or as a box (the empty braille pattern,
 * the null notehead, the object replacement character, the Khitan filler, the Egyptian insertion
 * and lost signs), and every space but the plain one. With one, the line cannot say all of its
 * subject. An emoji with a variation selector is one of them.
 */
const UNSEEN =
  /[^\P{Cc}\t]|\p{Cf}|\p{Default_Ignorable_Code_Point}|[\u2800\uFFFC\u{1D159}\u{16FE4}\u{13441}\u{13442}]|[^\P{Zs} ]/u;
/** An ideographic tone mark with no letter to sit on: drawn as nothing or a blank. */
const LONE_MARK = /(?:^|\s)[\u302A\u302B]/u;
/**
 * Right-to-left text, letters and digits alike (Hebrew, Arabic, Syriac, Thaana, NKo and the rest
 * of their blocks): the line lays it out in another order than it is run.
 */
const RIGHT_TO_LEFT =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/**
 * Line feeds, with the spaces and tabs between them, at a command's end: the shell ends its one line
 * there. Any other line break at the end is part of the last word (`./deploy.sh\r` is another name).
 */
const TRAILING_BREAKS = /\n[\n\t ]*$/;

/**
 * The call's main subject in one line, and whether the line holds all its arguments. Judged by
 * the arguments, not by the tool's name: one the line does not write (a write's content, an
 * edit's changes, a new argument of any tool) leaves the call to its card.
 */
function callSubject(plan: ToolPermissionPlan): { text: string; whole: boolean } | null {
  if (plan.descriptor.source !== 'corral') return null;
  const command = plan.descriptor.name === 'run_command';
  const args = command
    ? commandArguments(plan.arguments)
    : (plan.arguments as Record<string, unknown>);
  const said = command
    ? ['command']
    : typeof args.from === 'string' && typeof args.to === 'string'
      ? ['from', 'to']
      : ['path'];
  const given = said.map((key) => args[key]);
  if (!given.every((part): part is string => typeof part === 'string' && Boolean(part.trim())))
    return null;
  const parts = command ? given.map((part) => part.replace(TRAILING_BREAKS, '')) : given;
  const oneLine = parts.every((part) => !LINE_BREAK.test(part));
  const text = parts.map((part) => part.trim().split(LINE_BREAK)[0]?.trim() ?? '').join(' → ');
  if (text.length > SUBJECT_MAX || !oneLine)
    return { text: `${text.slice(0, SUBJECT_MAX - 1)}…`, whole: false };
  return {
    text,
    whole:
      parts.every(
        (part) => !UNSEEN.test(part) && !LONE_MARK.test(part) && !RIGHT_TO_LEFT.test(part),
      ) &&
      // A path's blanks at either end are part of its name, which the line shows trimmed.
      (command || parts.every((part) => part === part.trim())) &&
      Object.keys(args).every((key) => said.includes(key)),
  };
}

/**
 * A command's own arguments. Its plan is the server's resolution (identity, hashes, argv, shell,
 * timeout) of the agent's arguments, `request`, and the request is what the line must hold (the
 * server writes the plan's `command` from `request.command`, so the line and the card, which reads
 * the plan's, show the same command). Left
 * out of it, the shell and the timeout are the session's defaults the server fills in; the working
 * copy's root (`.`) and the foreground are the defaults the request may also name, so they count
 * as not given. Any other folder or mode, asked for or resolved, is an argument the line lacks.
 */
function commandArguments(plan: Record<string, unknown>): Record<string, unknown> {
  const request =
    plan.request && typeof plan.request === 'object'
      ? (plan.request as Record<string, unknown>)
      : plan;
  const own: Record<string, unknown> = { ...request };
  if (request.gitArgs && typeof plan.command === 'string') own.command = plan.command;
  if (own.cwd === '.') delete own.cwd;
  if (own.mode === 'foreground') delete own.mode;
  if (request !== plan) {
    if (plan.cwd !== undefined && plan.cwd !== '.') own.cwd = plan.cwd;
    if (plan.mode !== undefined && plan.mode !== 'foreground') own.mode = plan.mode;
  }
  return own;
}

/**
 * Decisions waiting for the person: each says in words what it is about (the versions and
 * criteria, the call, or the run limit that paused the run). Approving applies to that subject
 * only; a newer version needs its own. Internal identifiers stay in titles and collapsed details.
 */
export function ApprovalPanel({
  session,
  onOpenArtifact,
  className,
  compact = false,
  showPlan = true,
  showRelatedPanels = true,
  headed = true,
  policySettingsAction,
  action,
  readOnly = false,
  skip,
}: {
  session: RunSessionStore;
  onOpenArtifact: (artifactVersionId: string) => void;
  /** Placement around the cards; nothing is drawn while no approval waits. */
  className?: string;
  /** A compact strip beside the result; exact subjects and decision criteria remain visible. */
  compact?: boolean;
  /** The session composer already presents the current plan; detail views retain it. */
  showPlan?: boolean;
  /** Conversation turns already own their workflow and question surfaces. */
  showRelatedPanels?: boolean;
  /**
   * False when the host already names this area or its state (the Run page's panel, Needs you's
   * detail, a session conversation under the top bar's waiting pill): no visible heading is
   * added, and the region keeps its name.
   */
  headed?: boolean;
  /** Navigation only: never grants broader permission to this call. */
  policySettingsAction?: ReactNode;
  /**
   * A control of the host's frame (the Run page's close), set at the end of the area's first row
   * (the first card's heading row, or the first line above it) so it never takes a row of its
   * own. For hosts that leave the plan out (`showPlan` false).
   */
  action?: ReactNode;
  /**
   * The requests shown to read, without their decisions: another place on the same screen
   * answers them (a session's run record, whose conversation holds the response place).
   */
  readOnly?: boolean;
  /** Approvals another part of the host draws and answers (continue-or-stop decisions). */
  skip?: (approval: ApprovalView) => boolean;
}) {
  const t = useTranslations('Approvals');
  const headingId = useId();
  // Which part draws the area's first row, and so carries the host's control.
  const lead = useStore(session, (s) =>
    !action || !showRelatedPanels
      ? 'approvals'
      : interactionShown(s.events, s.projection)
        ? 'interaction'
        : 'approvals',
  );
  const all = useStore(session, (s) => s.projection?.approvals);
  const artifacts = useStore(session, (s) => s.projection?.artifacts);
  const owner = useRequestOwner(session);
  const inArea = useContext(RequestAreaContext);
  const page = useContext(RequestPageContext);
  const toolCalls = useStore(session, (s) => s.projection?.toolCalls);
  const tTurn = useTranslations('Turn');
  const approvals = useMemo(
    () =>
      Object.values(all ?? {}).filter(
        (a) => a.status === 'pending' && a.tool?.purpose !== 'secret' && !skip?.(a),
      ),
    [all, skip],
  );
  // A card the run-wide decision covered leaves with no line of its own: that decision says it.
  const decided = useMemo(
    () =>
      Object.values(all ?? {}).filter(
        (a) =>
          a.status === 'approved' &&
          a.reason !== 'allowed_for_run' &&
          a.reason !== 'allowed_for_conversation' &&
          a.tool?.purpose !== 'secret' &&
          !skip?.(a),
      ),
    [all, skip],
  );
  // Only decisions of the current wait fold into a line; earlier waits' never come back.
  const fresh = useFreshDecisions(session, 'approval');
  const freshKey = decided
    .filter((approval) => fresh(approval.approvalId))
    .map((approval) => approval.approvalId)
    .join(',');
  const done = useMemo(
    () => decided.filter((approval) => freshKey.split(',').includes(approval.approvalId)),
    [decided, freshKey],
  );
  // The criteria a decision about versions is judged by; a run limit and a tool call have none.
  const criteriaId = approvals.find((a) => !a.limit && !a.tool)?.criteriaVersionId;
  const criteria = useStore(session, (s) => (criteriaId ? s.artifactTexts[criteriaId] : undefined));
  const [sending, setBusy] = useState(false);
  const busy = sending || Boolean(page?.held);
  const [refused, setRefused] = useState<Receipt | null>(null);
  const [detailed, setDetailed] = useState<string | null>(null);
  const [toolPlans, setToolPlans] = useState<Record<string, ToolPermissionPlan | null>>({});
  const [checkPlans, setCheckPlans] = useState<Record<string, CheckPlan | null>>({});

  // Waiting calls show their details; calls already allowed are named by them in their line.
  const described = useMemo(
    () => [...approvals, ...(compact ? [] : done)].filter((approval) => approval.tool),
    [approvals, done, compact],
  );
  useEffect(() => {
    let active = true;
    for (const approval of described) {
      if (!approval.tool) continue;
      const { bodyRef, fingerprint, targetTree } = approval.tool;
      void (async () => {
        try {
          if (session.getState().artifactTexts[bodyRef] === undefined)
            await session.getState().loadArtifact(bodyRef);
          const text = session.getState().artifactTexts[bodyRef];
          if (approval.tool?.purpose === 'tool') {
            const plan = waitingToolPlan(text, fingerprint);
            if (active) setToolPlans((previous) => ({ ...previous, [bodyRef]: plan }));
            return;
          }
          const plan = CheckPlan.parse(JSON.parse(text ?? 'null'));
          if (
            plan.fingerprint !== fingerprint ||
            plan.tree !== targetTree ||
            (plan.purpose ?? 'check') !== (approval.tool?.purpose ?? 'check')
          )
            throw new Error('approval changed');
          if (active) setCheckPlans((previous) => ({ ...previous, [bodyRef]: plan }));
        } catch {
          if (active) {
            setCheckPlans((previous) => ({ ...previous, [bodyRef]: null }));
            setToolPlans((previous) => ({ ...previous, [bodyRef]: null }));
          }
        }
      })();
    }
    return () => {
      active = false;
    };
  }, [described, session]);

  useEffect(() => {
    if (criteriaId) void session.getState().loadArtifact(criteriaId);
  }, [session, criteriaId]);

  // A decision sent while focus was in its card hands focus on once the card has left and the
  // decision's receipt is in (the buttons are enabled again), as an answered question does: to
  // the next waiting card's main action (its decline when that action cannot be taken) in the same
  // response place (a conversation's needed-now tray holds every run's), else, in a chat view, to
  // the request box. Focus the person moved elsewhere stays; other hosts (the Run page, Needs
  // you) place focus themselves once nothing waits.
  const section = useRef<HTMLElement>(null);
  const handoff = useRef<{
    approvalId: string;
    chat: Element | null;
    tray: Element | null;
  } | null>(null);
  useEffect(() => {
    const owned = handoff.current;
    if (!owned || sending || approvals.some((approval) => approval.approvalId === owned.approvalId))
      return;
    const frame = requestAnimationFrame(() => {
      handoff.current = null;
      if (document.activeElement && document.activeElement !== document.body) return;
      nextResponseTarget(owned.tray?.isConnected ? owned.tray : section.current, owned.chat)?.focus(
        { preventScroll: true },
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [approvals, sending]);
  // The area itself left with the decision (its run waits on nothing else): the same hand-off,
  // from the response place the card stood in.
  useEffect(
    () => () => {
      const owned = handoff.current;
      if (!owned) return;
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        nextResponseTarget(owned.tray?.isConnected ? owned.tray : null, owned.chat)?.focus({
          preventScroll: true,
        });
      });
    },
    [],
  );

  const related = showRelatedPanels ? (
    <>
      <InteractionPanel
        session={session}
        readOnly={readOnly}
        action={lead === 'interaction' ? action : undefined}
      />
    </>
  ) : null;
  if (approvals.length === 0)
    return (
      <>
        {related}
        {/* Nothing else to stand beside: the host's control keeps its place. */}
        {lead === 'approvals' && action ? <FirstRow action={action}>{null}</FirstRow> : null}
        {showPlan ? <WorkPlanPanel session={session} /> : null}
      </>
    );
  const shownDone = compact ? [] : done;
  // The first row that shows: the visible heading, the first decision already made, or the
  // first card's heading row.
  const approvalsAction = lead === 'approvals' ? action : undefined;
  const headingAction = headed && !compact ? approvalsAction : undefined;
  const doneAction = headingAction ? undefined : approvalsAction;
  const cardAction = headingAction || shownDone.length ? undefined : approvalsAction;
  /** A version by its name; an id the run does not name stays out of the visible text. */
  const label = (id: string) =>
    artifacts?.[id] ? `${artifacts[id].name} v${artifacts[id].version}` : null;
  /** Which limit paused the run, and at what count. */
  const limitText = (limit: NonNullable<ApprovalView['limit']>) =>
    t(`limit.title.${limit.kind}`, { used: limit.used, max: limit.max });
  const kindText = (approval: ApprovalView) =>
    approval.limit ? limitText(approval.limit) : t(`kind.${approval.kind}`);
  const toolLabel = (name: string) => (tTurn.has(`tool.${name}`) ? tTurn(`tool.${name}`) : name);
  const refusalText = (error: NonNullable<Receipt['error']>) =>
    t.has(`refusedAs.${error.code}`)
      ? t(`refusedAs.${error.code}`)
      : t('refused', { message: error.message });
  /** A decision already made, in words: the limit, the call or check, or the version. */
  const doneText = (approval: ApprovalView) => {
    if (approval.limit) return t('doneLimit', { limit: limitText(approval.limit) });
    if (approval.tool?.purpose === 'tool') {
      const plan = toolPlans[approval.tool.bodyRef];
      const name = toolCalls?.[approval.tool.toolCallId]?.name;
      const call = plan
        ? callLine(plan, toolLabel).text
        : name
          ? toolLabel(name)
          : t('toolHeading');
      return t(
        approval.scope === 'conversation'
          ? 'doneToolConversation'
          : approval.scope === 'run'
            ? 'doneToolRun'
            : 'doneTool',
        { call },
      );
    }
    if (approval.tool) {
      const name = checkPlans[approval.tool.bodyRef]?.name;
      const step = t(approval.tool.purpose === 'lsp' ? 'doneLsp' : 'doneCheck');
      return name ? `${step}: ${name}` : step;
    }
    const subject = label(approval.subjectVersionIds[0] ?? '');
    return subject
      ? t('done', { step: kindText(approval), subject })
      : t('doneBare', { step: kindText(approval) });
  };
  /** The card's title: the kind of call, or what waits. */
  const headingText = (approval: ApprovalView) =>
    approval.tool
      ? t(
          approval.tool.purpose === 'tool'
            ? 'toolHeading'
            : approval.tool.purpose === 'lsp'
              ? 'lspHeading'
              : 'checkHeading',
        )
      : kindText(approval);
  const handedFrom = (approvalId: string) => ({
    approvalId,
    chat: section.current?.closest('[data-chat-view]') ?? null,
    // The response place: a conversation's needed-now tray, else the run's whole response
    // area (Needs you, the Run page), so a continue-or-stop decision beside it is next.
    tray:
      section.current?.closest('[data-pending-tray]') ??
      section.current?.closest('[data-run-response]') ??
      null,
  });
  const decide = async (
    approvalId: string,
    decision: 'approve' | 'reject',
    options?: { scope?: 'conversation' },
  ) => {
    if (busy) return;
    // Focus in this decision's card is handed on when the card leaves.
    handoff.current = document.activeElement?.closest(`[data-approval="${approvalId}"]`)
      ? handedFrom(approvalId)
      : null;
    setBusy(true);
    try {
      const receipt = options
        ? await session.getState().resolveApproval(approvalId, decision, options)
        : await session.getState().resolveApproval(approvalId, decision);
      setRefused(receipt.error ? receipt : null);
      // Refused: the card stays, and so does the person's focus.
      if (receipt.error && handoff.current?.approvalId === approvalId) handoff.current = null;
    } catch {
      // The session preserves the unconfirmed receipt; approval stays pending.
    } finally {
      setBusy(false);
    }
  };

  // Buttons are the only way to decide: the card has no Enter/Escape shortcut. As in the kit's
  // permission card, the decline sits left of the primary action, and as there and in the kit
  // run screen's approval card, the decision row is compact at every interface density.
  const decisionButtons = (approval: (typeof approvals)[number]) =>
    readOnly ? null : <SizeScope size="compact">{decisionRow(approval)}</SizeScope>;
  const offersOnce = ({ tool }: (typeof approvals)[number]) =>
    !tool?.allowScopes || tool.allowScopes.some((scope) => scope === 'once');
  /** Decline, then approve; a tool call also offers approving it for the run. */
  const answers = (approval: (typeof approvals)[number]) => (
    <>
      <Button
        variant="tertiary"
        className="pointer-coarse:min-h-11"
        disabled={busy}
        data-approval-action="decline"
        onClick={() => void decide(approval.approvalId, 'reject')}
      >
        {approval.tool
          ? t(
              approval.tool.purpose === 'tool'
                ? 'rejectTool'
                : approval.tool.purpose === 'lsp'
                  ? 'rejectLsp'
                  : 'rejectCheck',
            )
          : approval.limit
            ? t('limit.reject')
            : t(`rejectAs.${approval.kind}`)}
      </Button>
      {approval.tool?.purpose === 'tool' &&
      approval.tool.allowScopes?.some((scope) => scope === 'conversation') ? (
        <Button
          variant={offersOnce(approval) ? 'secondary' : 'primary'}
          className="pointer-coarse:min-h-11"
          data-approval-action="conversation"
          disabled={busy || !toolPlans[approval.tool.bodyRef]}
          title={t(approval.tool.grantFingerprint ? 'toolConversationCommand' : 'toolConversation')}
          onClick={() => void decide(approval.approvalId, 'approve', { scope: 'conversation' })}
        >
          {t('approveToolConversation')}
        </Button>
      ) : null}
      {offersOnce(approval) ? (
        <Button
          className="pointer-coarse:min-h-11"
          data-approval-action="primary"
          disabled={
            busy ||
            !!(
              approval.tool &&
              !(approval.tool.purpose === 'tool'
                ? toolPlans[approval.tool.bodyRef]
                : checkPlans[approval.tool.bodyRef])
            )
          }
          title={
            approval.tool
              ? t(
                  approval.tool.purpose === 'tool'
                    ? 'toolOnce'
                    : approval.tool.purpose === 'lsp'
                      ? 'lspOnce'
                      : 'checkOnce',
                )
              : approval.limit
                ? t('limit.then')
                : t(`then.${approval.kind}`)
          }
          onClick={() => void decide(approval.approvalId, 'approve')}
        >
          {approval.tool
            ? t(
                approval.tool.purpose === 'tool'
                  ? 'approveTool'
                  : approval.tool.purpose === 'lsp'
                    ? 'approveLsp'
                    : 'approveCheck',
              )
            : approval.limit
              ? t('limit.approve')
              : t(`approveAs.${approval.kind}`)}
        </Button>
      ) : null}
    </>
  );
  const plain = approvals.filter(
    (approval) =>
      !approval.tool ||
      (approval.tool.purpose === 'tool'
        ? toolPlans[approval.tool.bodyRef]
        : checkPlans[approval.tool.bodyRef]),
  );
  const approveShown = async (approvalIds: readonly string[]) => {
    const last = approvalIds.at(-1);
    handoff.current =
      last && section.current?.contains(document.activeElement) ? handedFrom(last) : null;
    setBusy(true);
    for (const approvalId of approvalIds) {
      const receipt = await session
        .getState()
        .resolveApproval(approvalId, 'approve')
        .catch(() => null);
      if (receipt?.error) setRefused(receipt);
    }
    setBusy(false);
  };
  const detailsToggle = (approval: ApprovalView) =>
    approval.tool && toolPlans[approval.tool.bodyRef] ? (
      <Button
        type="button"
        variant="ghost"
        size="compact"
        aria-expanded={detailed === approval.approvalId}
        aria-controls={`${headingId}-${approval.approvalId}-details`}
        onClick={() =>
          setDetailed((current) => (current === approval.approvalId ? null : approval.approvalId))
        }
      >
        {t('toolIdentity')}
        <DisclosureChevron open={detailed === approval.approvalId} />
      </Button>
    ) : null;
  const decisionRow = (approval: (typeof approvals)[number]) =>
    approval.tool?.purpose === 'tool' ? (
      <>
        <span className="mr-auto flex">{detailsToggle(approval)}</span>
        {/* The decisions wrap as one group, so a narrow card never parts them. */}
        <span className="flex flex-wrap justify-end gap-2">{answers(approval)}</span>
      </>
    ) : (
      answers(approval)
    );

  return (
    <>
      {related}
      {showPlan ? <WorkPlanPanel session={session} /> : null}
      <section
        ref={section}
        {...(headed
          ? { 'aria-labelledby': headingId }
          : inArea
            ? {}
            : { 'aria-label': t('heading') })}
        className={`flex flex-col gap-2 ${className ?? ''}`}
      >
        {headed ? (
          <FirstRow action={headingAction}>
            <h3
              id={headingId}
              className={compact ? 'sr-only' : 'text-body'}
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {t('heading')}
            </h3>
          </FirstRow>
        ) : null}
        {/* UX-11: decisions already made in this run stay in view, so the next one reads as a
          new step rather than a retry of the last. */}
        {shownDone.map((approval, index) => (
          <p
            key={approval.approvalId}
            data-testid={`approved-${approval.approvalId}`}
            // The exact versions stay at hand for diagnostics, never as the line's words.
            title={approval.subjectVersionIds.join(', ')}
            className="flex items-center gap-1.5 text-caption text-muted-foreground"
          >
            {index === 0 ? <RowAction action={doneAction} /> : null}
            <AgentStatusIcon status="done" size={12} />
            {doneText(approval)}
          </p>
        ))}
        {approvals.map((approval, index) => {
          const plan =
            approval.tool?.purpose === 'tool' ? toolPlans[approval.tool.bodyRef] : undefined;
          const summary = plan
            ? (permissionSummary(plan, t) ?? lineSummary(plan, t, toolLabel))
            : null;
          const title = summary?.title ?? headingText(approval);
          const detail = summary ? (
            summary.facts
          ) : plan ? (
            <p className="text-muted-foreground">
              {plan.descriptor.name} · {plan.descriptor.source}
            </p>
          ) : null;
          return (
            <AgentCard
              data-request-card
              key={approval.approvalId}
              data-testid={`approval-${approval.approvalId}`}
              data-approval={approval.approvalId}
              hidden={!!page && (page.kind !== 'approval' || page.id !== approval.approvalId)}
              role="article"
              // Named by its own title: several waiting cards are told apart.
              aria-labelledby={`${headingId}-${approval.approvalId}`}
              className="text-caption"
            >
              {compact ? (
                <div className="flex flex-wrap items-center gap-2.5 px-3 py-2">
                  <AgentStatusIcon status="waiting" size={14} />
                  <div className="grid min-w-0 flex-1">
                    <p
                      id={`${headingId}-${approval.approvalId}`}
                      className="text-body text-foreground [overflow-wrap:anywhere]"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      {title}
                    </p>
                    {detail}
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {index === 0 ? <RowAction action={cardAction} /> : null}
                    {decisionButtons(approval)}
                  </div>
                </div>
              ) : (
                <RequestCardHead
                  title={title}
                  detail={detail}
                  titleId={`${headingId}-${approval.approvalId}`}
                  owner={owner({
                    executionId: approval.tool?.executionId ?? null,
                  })}
                  action={index === 0 ? cardAction : undefined}
                />
              )}
              <div
                data-request-body
                className={
                  compact
                    ? 'flex min-w-0 flex-col gap-2 px-3 pb-2'
                    : approval.tool?.purpose === 'tool' && !readOnly
                      ? `flex min-w-0 flex-col gap-1 pr-4 pl-10 ${summary && !summary.body ? '' : 'pt-3'}`
                      : requestCard.body
                }
              >
                {approval.tool?.purpose === 'tool' ? (
                  <PermissionDetails
                    id={`${headingId}-${approval.approvalId}-details`}
                    plan={plan}
                    summary={summary}
                    open={detailed === approval.approvalId}
                    toggle={compact || readOnly ? detailsToggle(approval) : null}
                    settings={policySettingsAction}
                  />
                ) : approval.tool ? (
                  <div className="flex min-w-0 flex-col gap-1">
                    {checkPlans[approval.tool.bodyRef] ? (
                      <>
                        <p>{checkPlans[approval.tool.bodyRef]?.name}</p>
                        {checkPlans[approval.tool.bodyRef]?.query ? (
                          <p>
                            {checkPlans[approval.tool.bodyRef]?.query?.operation} ·{' '}
                            {checkPlans[approval.tool.bodyRef]?.query?.path}
                          </p>
                        ) : null}
                        <CheckPreparationStep
                          preparation={checkPlans[approval.tool.bodyRef]?.preparation}
                        />
                        <code className="whitespace-pre-wrap break-all">
                          {checkPlans[approval.tool.bodyRef]?.argv.join(' ')}
                        </code>
                        <p className="text-muted-foreground">
                          {t(approval.tool.purpose === 'lsp' ? 'lspOnce' : 'checkOnce')}
                        </p>
                        <Accordion>
                          <AccordionItem value="identity">
                            <AccordionTrigger className="pointer-coarse:min-h-11">
                              {t('checkIdentity')}
                            </AccordionTrigger>
                            <AccordionContent>
                              <p className="break-all">
                                {t('checkScope', {
                                  execution: approval.tool.executionId,
                                  attempt: approval.tool.attemptNo,
                                  revision: checkPlans[approval.tool.bodyRef]?.configRevision ?? 0,
                                  fingerprint: approval.tool.fingerprint.slice(0, 12),
                                  tree: approval.tool.targetTree?.slice(0, 12) ?? '—',
                                })}
                              </p>
                              {checkPlans[approval.tool.bodyRef]?.preparation ? (
                                <p className="break-all">
                                  {t('checkPreparationInputs', {
                                    digest:
                                      checkPlans[
                                        approval.tool.bodyRef
                                      ]?.preparation?.inputDigest.slice(0, 12) ?? '',
                                  })}
                                </p>
                              ) : null}
                            </AccordionContent>
                          </AccordionItem>
                        </Accordion>
                      </>
                    ) : (
                      <p role={checkPlans[approval.tool.bodyRef] === null ? 'alert' : 'status'}>
                        {t(
                          checkPlans[approval.tool.bodyRef] === null
                            ? 'checkUnavailable'
                            : 'checkLoading',
                        )}
                      </p>
                    )}
                  </div>
                ) : null}
                {compact || approval.tool ? null : (
                  <p className="text-muted-foreground">
                    {approval.limit ? t('limit.explain') : t(`explain.${approval.kind}`)}
                  </p>
                )}
                {/* A run limit is about the run, not a version: it names no subject or criteria. */}
                {approval.tool ||
                approval.limit ||
                !approval.subjectVersionIds.some((id) => label(id)) ? null : (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-muted-foreground">{t('subject')}</span>
                    {approval.subjectVersionIds.flatMap((id) => {
                      const name = label(id);
                      return name
                        ? [
                            <Button
                              key={id}
                              variant="tertiary"
                              size="compact"
                              title={id}
                              onClick={() => onOpenArtifact(id)}
                            >
                              {name}
                            </Button>,
                          ]
                        : [];
                    })}
                  </div>
                )}
                {criteria && !approval.limit && approval.criteriaVersionId === criteriaId ? (
                  <div className="text-muted-foreground">
                    {t('criteria')}
                    <ul className="list-disc pl-5">
                      {criteria.split('\n').map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
              {compact || readOnly ? null : (
                <div
                  data-request-foot
                  className={
                    approval.tool?.purpose === 'tool'
                      ? 'flex flex-wrap items-center justify-end gap-2 pt-2 pr-4 pb-3.5 pl-7.5'
                      : requestCard.foot
                  }
                >
                  {decisionButtons(approval)}
                </div>
              )}
              {refused?.error ? (
                <Banner role="alert" status="error" className="mx-3 mb-3 w-auto">
                  <BannerTitle>{refusalText(refused.error)}</BannerTitle>
                </Banner>
              ) : null}
            </AgentCard>
          );
        })}
        {!page && !readOnly && plain.length >= 2 ? (
          <span className="flex justify-end">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void approveShown(plain.map((approval) => approval.approvalId))}
            >
              {t('approveShown', { count: plain.length })}
            </Button>
          </span>
        ) : null}
      </section>
    </>
  );
}

const CODE =
  'max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 font-mono';

type Summary = { title: ReactNode; facts: ReactNode; body: ReactNode };

function PermissionDetails({
  id,
  plan,
  summary,
  open,
  toggle,
  settings,
}: {
  id: string;
  plan: ToolPermissionPlan | null | undefined;
  summary: Summary | null;
  open: boolean;
  toggle: ReactNode;
  settings: ReactNode;
}) {
  const t = useTranslations('Approvals');
  if (!plan)
    return (
      <p role={plan === null ? 'alert' : 'status'}>
        {t(plan === null ? 'checkUnavailable' : 'checkLoading')}
      </p>
    );
  const raw = <pre className={CODE}>{JSON.stringify(plan.arguments, null, 2)}</pre>;
  return (
    <>
      {summary ? summary.body : raw}
      {toggle ? <span className="-ml-2 flex">{toggle}</span> : null}
      <Collapse id={id} open={open} hideWhenClosed>
        <div className="flex flex-col gap-1 pt-2 text-muted-foreground">
          {summary ? (
            <>
              <p>
                {plan.descriptor.name} · {plan.descriptor.source}
              </p>
              {raw}
            </>
          ) : null}
          <p className="break-all font-mono">{plan.descriptorHash}</p>
          <p>{t('toolPolicyRevision', { revision: plan.policyRevision })}</p>
          <p className="break-all font-mono">{plan.fingerprint}</p>
          {settings ? <span className="-ml-3 flex">{settings}</span> : null}
        </div>
      </Collapse>
    </>
  );
}

interface Fact {
  term: string;
  value: ReactNode;
  named?: boolean;
}

function PermissionFacts({ items }: { items: Fact[] }) {
  return (
    <dl className="flex min-w-0 flex-wrap gap-x-1.5 text-muted-foreground">
      {items.map(({ term, value, named }) => (
        <div
          key={term}
          className="flex min-w-0 gap-1 not-first:before:content-['·'] not-first:before:mr-0.5"
        >
          <dt className={named ? 'shrink-0' : 'sr-only'}>{term}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const ResolvedCommand = CommandPlan.extend({ request: RunCommandArgs.optional() });
export const shellNames: Record<string, string> = {
  powershell: 'PowerShell',
  pwsh: 'PowerShell 7',
  cmd: 'Command Prompt',
  'git-bash': 'Git Bash',
  bash: 'Bash',
  sh: 'Shell',
};

const target = {
  target: (chunks: ReactNode) => <span className="font-mono">{chunks}</span>,
};

function lineSummary(
  plan: ToolPermissionPlan,
  t: ReturnType<typeof useTranslations<'Approvals'>>,
  toolLabel: (name: string) => string,
): Summary | null {
  const { tool, subject, whole } = callLine(plan, toolLabel);
  if (whole)
    return {
      title: t.rich('ask.call', { ...target, tool, subject: subject ?? '' }),
      facts: null,
      body: null,
    };
  return plan.descriptor.source === 'corral' && !Object.keys(plan.arguments ?? {}).length
    ? { title: t('ask.tool', { tool }), facts: null, body: null }
    : null;
}

/** Summaries only change presentation. The verified body/fingerprint still authorizes the exact call. */
function permissionSummary(
  plan: ToolPermissionPlan,
  t: ReturnType<typeof useTranslations<'Approvals'>>,
): Summary | null {
  if (plan.descriptor.source !== 'corral') return null;
  if (plan.descriptor.name === 'write_file' || plan.descriptor.name === 'write') {
    const args = plan.arguments;
    if (
      plan.descriptor.name === 'write_file' &&
      Object.keys(args).some((key) => key !== 'path' && key !== 'text')
    )
      return null;
    const parsed = PiWriteInput.safeParse(
      plan.descriptor.name === 'write_file' ? { path: args.path, content: args.text } : args,
    );
    if (!parsed.success) return null;
    return {
      title: t.rich('ask.write', { ...target, subject: parsed.data.path }),
      facts: null,
      body: (
        <pre data-testid="file-approval-content" className={CODE}>
          {parsed.data.content}
        </pre>
      ),
    };
  }
  if (plan.descriptor.name === 'edit') {
    const parsed = PiEditInput.safeParse(plan.arguments);
    if (!parsed.success) return null;
    return {
      title: t.rich('ask.edit', { ...target, subject: parsed.data.path }),
      facts: null,
      body: (
        <ol className="max-h-80 space-y-2 overflow-auto rounded-lg">
          {parsed.data.edits.map((edit, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the fingerprint fixes this immutable ordered edit list.
            <li key={`${plan.fingerprint}:${index}`}>
              <LineDiff
                data-testid="edit-approval-lines"
                before={edit.oldText}
                after={edit.newText}
                context={2}
                className="rounded-lg bg-muted px-3 py-2"
              />
            </li>
          ))}
        </ol>
      ),
    };
  }
  if (plan.descriptor.name === 'run_command') {
    const parsed = ResolvedCommand.safeParse(plan.arguments);
    if (!parsed.success) return null;
    const command = parsed.data;
    const source = command.command ?? command.request?.command;
    if (!source) return null;
    const whole = !command.request?.gitArgs && callLine(plan, (name) => name).whole;
    const folder =
      command.workspaceKind === 'project_folder'
        ? t('toolSummary.sourceFolder')
        : command.cwd === '.'
          ? t('toolSummary.workingCopyRoot')
          : null;
    return {
      title: command.request?.gitArgs
        ? t('toolSummary.gitLogin')
        : whole
          ? t.rich('ask.run', { ...target, subject: source.trim() })
          : t('ask.command'),
      facts: (
        <PermissionFacts
          items={[
            ...(command.shellId === 'direct'
              ? []
              : [{ term: t('toolSummary.shell'), value: shellNames[command.shellId] }]),
            {
              term: t('toolSummary.workingDirectory'),
              value: (
                <>
                  {folder}
                  {command.cwd === '.' ? null : (
                    <>
                      {folder ? ' · ' : null}
                      <span className="font-mono">{command.cwd}</span>
                    </>
                  )}
                </>
              ),
            },
            {
              term: t('toolSummary.mode'),
              value: t(
                command.mode === 'service' ? 'toolSummary.service' : 'toolSummary.foreground',
              ),
            },
            {
              term: t('toolSummary.timeout'),
              value: t('toolSummary.seconds', { count: command.timeoutMs / 1000 }),
              named: true,
            },
          ]}
        />
      ),
      body: whole ? null : (
        <pre data-testid="command-approval-summary" className={CODE}>
          {source}
        </pre>
      ),
    };
  }
  if (plan.descriptor.name === 'edit_hashline') {
    const parsed = HashlineEditInput.safeParse(plan.arguments);
    if (!parsed.success) return null;
    return {
      title: t.rich('ask.edit', { ...target, subject: parsed.data.path }),
      facts: null,
      body: (
        <pre data-testid="hashline-approval-summary" className={CODE}>
          {parsed.data.ops}
        </pre>
      ),
    };
  }
  return null;
}

function CheckPreparationStep({ preparation }: { preparation: CheckPlan['preparation'] }) {
  const t = useTranslations('Approvals');
  return preparation ? (
    <div data-testid="check-preparation" className="flex min-w-0 flex-col gap-1 pb-1">
      <p>{t('checkPreparation', { minutes: preparation.timeoutMs / 60_000 })}</p>
      <code className="whitespace-pre-wrap wrap-anywhere">{FROZEN_INSTALL_COMMAND}</code>
      <p className="text-muted-foreground">{t('checkPreparationNote')}</p>
    </div>
  ) : null;
}
