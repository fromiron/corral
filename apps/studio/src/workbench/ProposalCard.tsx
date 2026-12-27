import { ApiError } from '@corral/client';
import type {
  AssistantProposal,
  AssistantProposalView,
  ModelChoice,
  WorkState,
} from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { useFailureText, useModelDisplayName } from '@corral/react';
import {
  AgentAvatar,
  AgentStatusIcon,
  BusyStatus,
  Button,
  cn,
  focusRingInset,
  fontWeights,
  MessageBody,
  presenceTextClass,
  Skeleton,
  useSize,
} from '@corral/react/components';
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  FileText,
  Folder,
  Gauge,
  GitBranch,
  type LucideIcon,
  Shield,
} from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectName, projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { OutcomeWords, useWorkWords } from './handoffOutcome.tsx';
import { BotEditor, BotSummary } from './MeetingBotEditor.tsx';
import { useMeetingBots } from './meetingBots.ts';
import { useMeetingModels } from './meetingModels.tsx';
import { NewMeetingDialog } from './NewMeeting.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { useReading } from './reading.ts';
import { checkCoverage } from './runResult.ts';
import { useRunResultBundle } from './runResultData.ts';
import { WorkOfferDialog } from './WorkOfferDialog.tsx';
import { OPENS_CONVERSATION, placeOf, ROW_INSET, WORK_LOOK } from './WorkStatus.tsx';
import { serverResult } from './workspaceReading.ts';

type Of<K extends AssistantProposal['kind']> = Extract<AssistantProposal, { kind: K }>;
type Conversation = Extract<AssistantProposalView['target'], { kind: 'conversation' }>;

const CARD = 'flex min-w-0 flex-col rounded-xl bg-card shadow-surface-3';
const ROW = cn(
  'flex w-full min-w-0 cursor-pointer items-center rounded-xl text-left transition-colors hover:bg-hover motion-reduce:transition-none',
  focusRingInset,
);
const FILES_SHOWN = 6;

const openingOf = (said: string | null) =>
  said?.split(/\n\s*\n/).find((block) => /^[^#`|<>-]/.test(block.trim())) ?? null;

const hasEnded = (status: WorkState | null) =>
  status !== null && status !== 'running' && OPENS_CONVERSATION.has(status);

const isMoving = ({ state, target }: AssistantProposalView) =>
  state === 'unfinished' || (target?.kind === 'conversation' && !hasEnded(target.status));

export const proposalCalls = ({ toolCalls }: RunProjection) =>
  Object.values(toolCalls)
    .filter((call) => call.name === 'propose' && call.phase === 'finished' && call.resultRef)
    .map((call) => call.toolCallId);

export function ProposalCard({ runId, callId }: { runId: string; callId: string }) {
  const t = useTranslations('Assistant.offer');
  const words = useTranslations('Assistant');
  const failureText = useFailureText();
  const { assistant } = useServices();
  const bots = useMeetingBots();
  const [version, setVersion] = useState(0);
  const [accepted, setAccepted] = useState<AssistantProposalView | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useReading(
    `proposal\n${runId}\n${callId}`,
    String(version),
    () => serverResult(assistant?.proposal(runId, callId)),
    isMoving,
  );
  const view = accepted && read.value?.state !== 'done' ? accepted : read.value;
  if (!view)
    return read.state === 'loading' ? (
      <Skeleton className="h-32 w-full rounded-xl" />
    ) : (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-caption">
        <span className="text-destructive">{t('unreadable')}</span>
        <Button variant="tertiary" size="compact" onClick={() => setVersion(version + 1)}>
          {words('again')}
        </Button>
      </div>
    );
  const { proposal, state, target } = view;
  const make = async (changed: AssistantProposal) => {
    const made = await serverResult(assistant?.accept(runId, callId, changed));
    if (made.proposal.kind === 'bot') await bots.reload();
    else projectsChanged();
    setAccepted(made);
    setVersion((now) => now + 1);
  };
  const press = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await make(proposal);
    } catch (failure) {
      const taken =
        proposal.kind === 'bot' &&
        failure instanceof ApiError &&
        failure.code === 'REVISION_CONFLICT';
      setProblem(taken ? t('nameUsed') : failureText(failure));
      setVersion((now) => now + 1);
    } finally {
      setBusy(false);
    }
  };
  if (target?.kind === 'gone')
    return (
      <p className={cn(CARD, 'm-0 px-4 py-3 text-body text-muted-foreground')}>
        {t(proposal.kind === 'bot' ? 'botGone' : 'conversationGone')}
      </p>
    );
  if (target?.kind === 'bot')
    return <MadeBot target={target} onClosed={() => setVersion((now) => now + 1)} />;
  const alert = problem ? (
    <p role="alert" className="m-0 text-caption text-danger wrap-anywhere">
      {problem}
    </p>
  ) : null;
  if (target && proposal.kind !== 'bot')
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {proposal.kind === 'work' && hasEnded(target.status) ? (
          <EndedWork proposal={proposal} target={target} />
        ) : (
          <ConversationRow proposal={proposal} target={target} />
        )}
        {state === 'unfinished' ? (
          <div className="flex flex-wrap items-center gap-2 px-1">
            <span role="status" className="text-caption text-muted-foreground">
              {t('unsent')}
            </span>
            <Button variant="tertiary" size="compact" disabled={busy} onClick={() => void press()}>
              {t('resume')}
            </Button>
          </div>
        ) : null}
        {alert}
      </div>
    );
  const close = () => setEditing(false);
  return (
    <div data-proposal={proposal.kind} className={cn(CARD, 'gap-4 p-5')}>
      {proposal.kind === 'bot' ? (
        <BotOffer {...proposal} />
      ) : proposal.kind === 'meeting' ? (
        <MeetingOffer proposal={proposal} />
      ) : (
        <WorkOffer proposal={proposal} />
      )}
      {alert}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
          {t('edit')}
        </Button>
        <Button loading={busy} onClick={() => void press()}>
          {t(proposal.kind)}
        </Button>
        <BusyStatus busy={busy}>{t('busy')}</BusyStatus>
      </div>
      {!editing ? null : proposal.kind === 'bot' ? (
        <BotEditor
          offered={{
            draft: proposal.draft,
            make: (draft) => make({ kind: 'bot', draft }),
          }}
          onClose={close}
        />
      ) : proposal.kind === 'meeting' ? (
        <NewMeetingDialog
          projectId={proposal.projectId}
          seed={{
            title: proposal.title,
            participants: proposal.meeting.participants,
            secretary: proposal.meeting.secretary,
            offer: {
              question: proposal.question,
              start: (asked) => make({ ...proposal, ...asked }),
            },
          }}
          onClose={close}
        />
      ) : (
        <WorkOfferDialog proposal={proposal} start={make} onClose={close} />
      )}
    </div>
  );
}

function useProjectName(projectId: string) {
  const projects = useTranslations('Projects');
  const project = useSettingsNavigation().projects.find((one) => one.projectId === projectId);
  return project ? projectName(project, projects('defaultName')) : null;
}

function Heading({ title, projectId }: { title: string; projectId: string }) {
  const project = useProjectName(projectId);
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <h4
        className="m-0 min-w-0 text-subtitle wrap-anywhere text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {title}
      </h4>
      <span className="max-w-[40%] shrink-0 truncate text-caption text-muted-foreground">
        {project}
      </span>
    </div>
  );
}

const Words = ({ children }: { children: string }) => (
  <p className="m-0 whitespace-pre-wrap text-body wrap-anywhere text-foreground">{children}</p>
);

function BotOffer({ draft }: Of<'bot'>) {
  return (
    <>
      <BotSummary bot={draft} size={48} />
      <Words>{draft.prompt}</Words>
    </>
  );
}

function useModelWords() {
  const { mode, live } = useServices();
  const models = useMeetingModels(true);
  const shown = useModelDisplayName();
  const level = useTranslations('Reasoning.level');
  return (choice: ModelChoice) => {
    const { reasoning } = choice;
    return [
      models.nameOf(choice) ??
        shown(choice.modelProfile, mode === 'server' && live ? 'live' : 'mock'),
      reasoning?.mode === 'fixed' ? level(reasoning.level) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  };
}

function MeetingOffer({ proposal }: { proposal: Of<'meeting'> }) {
  const t = useTranslations('Assistant.offer');
  const modelOf = useModelWords();
  return (
    <>
      <Heading {...proposal} />
      <ul aria-label={t('people')} className="m-0 flex list-none flex-col gap-2.5 p-0">
        {proposal.meeting.participants.map(
          ({
            participantId,
            name,
            role,
            prompt,
            aliases: _aliases,
            botId: _bot,
            face,
            ...choice
          }) => (
            <li key={participantId} className="flex min-w-0 items-start gap-3">
              <AgentAvatar name={name} face={face} size={32} round />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span
                    className="text-body wrap-anywhere"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {name}
                  </span>
                  <span className="text-caption text-muted-foreground">
                    {[role, modelOf(choice)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {prompt ? (
                  <span className="whitespace-pre-wrap text-caption text-muted-foreground wrap-anywhere">
                    {prompt}
                  </span>
                ) : null}
              </span>
            </li>
          ),
        )}
      </ul>
      <div className="flex min-w-0 flex-col gap-1 border-border border-t pt-4">
        <span className="text-caption text-muted-foreground">{t('question')}</span>
        <Words>{proposal.question}</Words>
      </div>
    </>
  );
}

function Fact({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

function WorkOffer({ proposal }: { proposal: Of<'work'> }) {
  const t = useTranslations('Assistant.offer');
  const place = useTranslations('Composer.workPlace');
  const permission = useTranslations('Composer.permissionMode');
  const modelOf = useModelWords();
  return (
    <>
      <Heading {...proposal} />
      <Words>{proposal.request}</Words>
      <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1.5 text-caption text-muted-foreground">
        <Fact icon={proposal.workingCopy ? GitBranch : Folder}>
          {place(proposal.workingCopy ? 'worktree' : 'direct')}
        </Fact>
        <Fact icon={Gauge}>{modelOf(proposal.choice)}</Fact>
        <Fact icon={Shield}>
          {t('permission', { mode: permission(proposal.permissionMode ?? 'default') })}
        </Fact>
      </div>
    </>
  );
}

function MadeBot({
  target,
  onClosed,
}: {
  target: Extract<AssistantProposalView['target'], { kind: 'bot' }>;
  onClosed: () => void;
}) {
  const { variant } = useSize();
  const [open, setOpen] = useState(false);
  const { bots } = useMeetingBots();
  const bot = bots.find(({ botId }) => botId === target.botId);
  return (
    <div className={CARD}>
      <button type="button" className={cn(ROW, ROW_INSET[variant])} onClick={() => setOpen(true)}>
        <BotSummary bot={bot ?? target} />
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {open && bot ? (
        <BotEditor
          bot={bot}
          onClose={() => {
            setOpen(false);
            onClosed();
          }}
        />
      ) : null}
    </div>
  );
}

const placeOfTarget = ({ status, ...target }: Conversation) =>
  placeOf({ ...target, state: status ?? 'running' });

function ConversationRow({
  proposal,
  target,
}: {
  proposal: Of<'meeting' | 'work'>;
  target: Conversation;
}) {
  const t = useTranslations('Assistant');
  const project = useProjectName(proposal.projectId);
  const { variant, type } = useSize();
  const [icon, tone] = WORK_LOOK[target.status ?? 'running'];
  const facts = [
    project,
    target.answers ? t('offer.answers', { count: target.answers }) : null,
    target.decisions ? t('offer.decisions', { count: target.decisions }) : null,
  ];
  return (
    <div className={CARD}>
      <Link
        {...placeOfTarget(target)}
        data-work-state={target.status}
        className={cn(ROW, ROW_INSET[variant])}
      >
        <AgentStatusIcon status={icon} size={16} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn('truncate text-foreground', type.body)}
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {target.title}
          </span>
          <span className={cn('truncate text-muted-foreground empty:hidden', type.caption)}>
            {facts.filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className={cn('shrink-0', type.caption, presenceTextClass(tone))}>
          {target.status ? t(`state.${target.status}`) : t('offer.starting')}
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </Link>
    </div>
  );
}

function EndedWork({ proposal, target }: { proposal: Of<'work'>; target: Conversation }) {
  const t = useTranslations('Assistant');
  const status = target.status ?? 'succeeded';
  const [icon, tone] = WORK_LOOK[status];
  const bundle = useRunResultBundle(target.sessionId, target.runId ?? '', status).value;
  const opening = openingOf(target.said);
  const files = bundle?.changes.kind === 'snapshot' ? bundle.changes.files : [];
  const checks = bundle
    ? checkCoverage(bundle)
    : { pass: 0, fail: 0, advised: [], unconfirmed: [] };
  const say = useWorkWords();
  const advised = [...say.advised(checks.advised), ...say.unconfirmed(checks.unconfirmed)];
  return (
    <div data-work-state={status} className={cn(CARD, 'gap-4 p-5')}>
      <Heading title={target.title} projectId={proposal.projectId} />
      {opening ? <MessageBody text={opening} markdown size="chat" copy={false} /> : null}
      {files.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 border-border border-y px-0 py-3 text-caption">
          {files.slice(0, FILES_SHOWN).map((file) => (
            <li key={file.path} title={file.path} className="flex min-w-0 items-center gap-2">
              <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{file.path.split('/').at(-1)}</span>
              {file.additions === null ? null : (
                <span className="flex shrink-0 gap-2 tabular-nums">
                  {file.additions ? <span className="text-success">+{file.additions}</span> : null}
                  {file.deletions ? (
                    <span className="text-destructive">−{file.deletions}</span>
                  ) : null}
                </span>
              )}
            </li>
          ))}
          {files.length > FILES_SHOWN ? (
            <li className="text-muted-foreground">
              {t('others', { count: files.length - FILES_SHOWN })}
            </li>
          ) : null}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-caption">
        <span className={cn('inline-flex items-center gap-1.5', presenceTextClass(tone))}>
          <AgentStatusIcon status={icon} size={14} />
          {t(`state.${status}`)}
        </span>
        {files.length ? (
          <span className="text-muted-foreground">{t('offer.files', { count: files.length })}</span>
        ) : null}
        {checks.fail ? (
          <span className="inline-flex items-center gap-1 text-destructive">
            <CircleAlert aria-hidden className="size-3.5" />
            {t('offer.failed', { count: checks.fail })}
          </span>
        ) : checks.pass ? (
          <span className="inline-flex items-center gap-1 text-success">
            <CircleCheck aria-hidden className="size-3.5" />
            {t('offer.passed', { count: checks.pass })}
          </span>
        ) : null}
        {advised.length ? (
          <span className="flex min-w-0 flex-wrap gap-x-1.5 text-muted-foreground">
            <OutcomeWords words={advised} />
          </span>
        ) : null}
        <Button
          variant="tertiary"
          size="compact"
          className="ml-auto"
          trailingIcon={ChevronRight}
          render={<Link {...placeOfTarget(target)} />}
        >
          {t('offer.result')}
        </Button>
      </div>
    </div>
  );
}
