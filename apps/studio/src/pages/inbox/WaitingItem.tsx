import {
  type CorralRepository,
  type InteractionView,
  pendingInteractions,
  type RunProjection,
  type RuntimeTransport,
} from '@corral/core';
import { AnswerDraftTarget, type RunSessionState } from '@corral/react';
import {
  Button,
  Card,
  CardDescription,
  CardFooter,
  CardGroup,
  CardHeader,
  CardTitle,
  callLine,
  cn,
  focusRing,
  fontWeights,
  SafeMarkdown,
  waitingToolPlan,
} from '@corral/react/components';
import { ChevronRight, Play } from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../../services.tsx';
import { firstLine } from '../../workbench/conversationOutline.ts';
import { Grounds } from '../../workbench/Grounds.tsx';
import type { InboxPlace } from '../../workbench/inbox.ts';
import { type InboxDestination, inboxDestination } from '../../workbench/notifications.ts';
import { RunResponseArea } from '../../workbench/RunResponseArea.tsx';
import { useReading } from '../../workbench/reading.ts';
import { TextAction } from '../../workbench/TextAction.tsx';

export type Outcome = 'approved' | 'denied' | 'answered' | 'resumed';

interface Shown {
  place: InboxPlace;
  line: string | null;
  project: string | null;
  waited: string | null;
}

const CARD = 'min-w-0 rounded-xl bg-card shadow-surface-2';
const FLAT = [
  '[&_[data-request-card]]:overflow-visible [&_[data-request-card]]:rounded-none [&_[data-request-card]]:bg-transparent [&_[data-request-card]]:shadow-none',
  '[&_[data-request-head]]:px-0 [&_[data-request-head]]:pt-0 [&_[data-request-head]>svg]:hidden',
  '[&_[data-request-body]]:px-0 [&_[data-request-foot]]:-ml-2.5 [&_[data-request-foot]]:px-0 [&_[data-request-foot]]:pb-0',
];

export function WaitingItem({
  place: { key, item },
  line,
  project,
  waited,
  onFocus,
  onHandled,
}: Shown & {
  onFocus: () => void;
  onHandled: (outcome: Outcome) => void;
}) {
  const t = useTranslations('Inbox');
  const id = useId();
  const destination = inboxDestination(item);
  return (
    <section
      data-inbox-item={key}
      aria-labelledby={id}
      tabIndex={-1}
      onFocus={onFocus}
      className={cn(
        CARD,
        'grid scroll-my-6 grid-cols-[minmax(0,1fr)] gap-2.5 px-4 py-3.5',
        focusRing,
      )}
    >
      <header className="flex min-w-0 items-baseline justify-between gap-4">
        <h2
          id={id}
          className="m-0 min-w-0 text-body text-foreground [overflow-wrap:anywhere]"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          <ProjectName name={project} />
          {destination && item.kind === 'decision' ? (
            <DestinationLink
              destination={destination}
              className={cn('group/title rounded-sm', focusRing)}
            >
              {item.sessionTitle}
              <ChevronRight
                aria-hidden
                className="ml-0.5 inline size-3.5 align-[-2px] text-muted-foreground group-hover/title:text-foreground"
              />
            </DestinationLink>
          ) : (
            item.sessionTitle
          )}
        </h2>
        <Waited waited={waited} since={item.since} />
      </header>
      {item.kind === 'decision' && item.runId ? (
        <Decision
          runId={item.runId}
          sessionId={item.sessionId}
          title={item.sessionTitle}
          pausedLine={line}
          onHandled={onHandled}
        />
      ) : (
        <Slot text={line}>
          {destination ? (
            <Button size="compact" render={<DestinationLink destination={destination} />}>
              {t(`open.${item.kind}`)}
            </Button>
          ) : null}
        </Slot>
      )}
    </section>
  );
}

export function WaitingRow({
  place: { key, item },
  line,
  project,
  waited,
  onOpen,
}: Shown & { onOpen: () => void }) {
  const call = useWaitingCall(item);
  const waits = [line, call].filter(Boolean).join(' · ');
  return (
    <CardGroup orientation="inline" className={CARD}>
      <Card
        data-inbox-row={key}
        label={[project, item.sessionTitle, waits, waited].filter(Boolean).join(' · ')}
        onClick={onOpen}
      >
        <CardHeader className="[overflow-wrap:anywhere]">
          <CardTitle className="[&>span]:overflow-visible">
            <ProjectName name={project} />
            {item.sessionTitle}
          </CardTitle>
          {waits ? (
            <CardDescription title={call ?? undefined} className="truncate">
              {waits}
            </CardDescription>
          ) : null}
        </CardHeader>
        <CardFooter>
          <Waited waited={waited} since={item.since} />
        </CardFooter>
      </Card>
    </CardGroup>
  );
}

function useWaitingCall({ runId, call }: InboxPlace['item']) {
  const t = useTranslations('Turn');
  const { transport } = useServices();
  const body = useReading(call?.bodyRef ?? '', '', async () =>
    runId && call ? await transport.getArtifactText(runId, call.bodyRef) : null,
  );
  if (!call || !body.value) return null;
  try {
    return callLine(waitingToolPlan(body.value, call.fingerprint), (name) =>
      t.has(`tool.${name}`) ? t(`tool.${name}`) : name,
    ).text;
  } catch {
    return null;
  }
}

function ProjectName({ name }: { name: string | null }) {
  return name ? (
    <span
      className="text-muted-foreground"
      style={{ fontVariationSettings: fontWeights.normal }}
    >{`${name} / `}</span>
  ) : null;
}

function Waited({ waited, since }: { waited: string | null; since: string | undefined }) {
  return waited ? (
    <time dateTime={since} className="shrink-0 text-caption text-muted-foreground tabular-nums">
      {waited}
    </time>
  ) : null;
}

function Slot({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-body">
      <span className="min-w-0">{text}</span>
      {children}
    </div>
  );
}

function DestinationLink({
  destination,
  ...rest
}: {
  destination: InboxDestination;
  className?: string;
  children?: ReactNode;
}) {
  return destination.to === '/sessions/$sessionId' ? (
    <Link
      to="/sessions/$sessionId"
      params={destination.params}
      search={destination.search}
      {...rest}
    />
  ) : (
    <Link to="/sessions/$sessionId/review" params={destination.params} {...rest} />
  );
}

const CALLS_LOOKED_BACK = 8;

function askingExecution([first]: readonly InteractionView[]) {
  if (!first) return undefined;
  return first.kind === 'approval'
    ? first.approval.tool?.executionId
    : (first.event.payload.executionId ?? undefined);
}

function finishedCalls(projection: RunProjection | null, pending: readonly InteractionView[]) {
  if (!projection || !pending.length) return [];
  const executionId = askingExecution(pending);
  const calls = executionId
    ? (projection.executions[executionId]?.modelCallIds ?? []).map(
        (id) => projection.modelCalls[id],
      )
    : Object.values(projection.modelCalls);
  return calls
    .flatMap((call) => call?.responseRef ?? [])
    .slice(-CALLS_LOOKED_BACK)
    .reverse();
}

async function readContext(
  { repository, transport }: { repository: CorralRepository; transport: RuntimeTransport },
  { runId, sessionId, refs }: { runId: string; sessionId: string; refs: readonly string[] },
) {
  const lastWords = async () => {
    for (const ref of refs) {
      const text = (await transport.getArtifactText(runId, ref))?.trim();
      if (text) return text;
    }
    return null;
  };
  const [session, words] = await Promise.all([
    repository.getSession(sessionId).catch(() => null),
    lastWords().catch(() => null),
  ]);
  const started = session?.entries.find(
    (entry) => entry.runId === runId && entry.intent !== 'steer',
  );
  return { asked: started ? firstLine(started.text) : null, words };
}

function outcomeOf(asked: readonly InteractionView[], projection: RunProjection | null): Outcome {
  const last = asked.at(-1);
  if (!last) return 'resumed';
  if (last.kind !== 'approval' || last.approval.limit || last.approval.tool?.purpose === 'secret')
    return 'answered';
  return projection?.approvals[last.approval.approvalId]?.status === 'rejected'
    ? 'denied'
    : 'approved';
}

const identity = (view: InteractionView) =>
  view.kind === 'approval' ? view.approval.approvalId : view.event.payload.requestId;

function Decision({
  runId,
  sessionId,
  title,
  pausedLine,
  onHandled,
}: {
  runId: string;
  sessionId: string;
  title: string;
  pausedLine: string | null;
  onHandled: (outcome: Outcome) => void;
}) {
  const t = useTranslations('Inbox');
  const tr = useTranslations('RunCommands');
  const navigate = useNavigate();
  const { repository, transport, runFor, retainRun } = useServices();
  const session = runFor(runId);
  useEffect(() => {
    const release = retainRun(runId);
    void session.getState().open(runId);
    return release;
  }, [session, runId, retainRun]);
  const loaded = useStore(
    session,
    (s) => s.runId === runId && s.projection !== null && s.initialLoadSeq === undefined,
  );
  const missing = useStore(session, (s) => s.missingRunId === runId);
  const error = useStore(session, (s) => s.streamError ?? s.snapshotError);
  const events = useStore(session, (s) => s.events);
  const projection = useStore(session, (s) => s.projection);
  const receipts = useStore(session, (s) => s.receipts);
  const paused = useStore(session, (s) => s.runId === runId && s.projection?.status === 'paused');
  const busy = useStore(session, (s) => s.pendingCommandIds.length > 0);
  const [sent, setSent] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const track = (state: RunSessionState) =>
      setSent((previous) => {
        const fresh = state.pendingCommandIds.filter((commandId) => !previous.has(commandId));
        return fresh.length ? new Set([...previous, ...fresh]) : previous;
      });
    track(session.getState());
    return session.subscribe(track);
  }, [session]);
  const pending = pendingInteractions(events, projection);
  const [asked, setAsked] = useState<InteractionView[]>([]);
  if (pending.length && pending.map(identity).join() !== asked.map(identity).join())
    setAsked(pending);
  if (paused && asked.length) setAsked([]);
  const refs = finishedCalls(projection, asked);
  const context = useReading(runId, JSON.stringify([loaded, refs]), async () =>
    loaded ? readContext({ repository, transport }, { runId, sessionId, refs }) : null,
  );
  const answered = Object.entries(receipts).some(
    ([commandId, receipt]) =>
      sent.has(commandId) && receipt.status === 'applied' && receipt.error === undefined,
  );
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current || !answered || pending.length) return;
    reported.current = true;
    onHandled(outcomeOf(asked, projection));
  }, [answered, pending.length, asked, projection, onHandled]);

  if (!loaded || !context.value)
    return (
      <div className="flex min-h-32 flex-wrap items-start gap-3">
        <p role={error ? 'alert' : 'status'} className="m-0 text-body text-muted-foreground">
          {error ? t('runFailed') : missing ? t('runMissing') : t('loading')}
        </p>
        {error ? (
          <Button
            variant="tertiary"
            size="compact"
            onClick={() => void session.getState().open(runId)}
          >
            {t('retry')}
          </Button>
        ) : null}
      </div>
    );
  const { asked: request, words } = context.value;
  return (
    <>
      {request && request !== title ? (
        <p className="m-0 -mt-1.5 truncate text-body text-muted-foreground" title={request}>
          {request}
        </p>
      ) : null}
      {words ? <LastWords key={words} text={words} /> : null}
      {projection ? (
        <Grounds
          runId={runId}
          executionId={askingExecution(asked) ?? projection.executionOrder[0]}
          projection={projection}
          session={session}
        />
      ) : null}
      <AnswerDraftTarget.Provider value={sessionId}>
        <div className={cn(FLAT, pending.length > 0 && 'border-t border-border pt-3')}>
          <RunResponseArea
            session={session}
            receipts
            onOpenArtifact={(artifact) =>
              void navigate({
                to: '/sessions/$sessionId',
                params: { sessionId },
                search: { panel: 'run', view: 'run', run: runId, artifact },
              })
            }
          />
        </div>
      </AnswerDraftTarget.Provider>
      {paused ? (
        <Slot text={pausedLine}>
          <Button
            size="compact"
            disabled={busy}
            onClick={() =>
              void session
                .getState()
                .sendCommand({ type: 'resume', payload: { scope: 'run' } })
                .catch(() => undefined)
            }
          >
            <Play aria-hidden />
            {tr('resume')}
          </Button>
        </Slot>
      ) : pending.length === 0 && !answered ? (
        <p role="status" className="m-0 text-body text-muted-foreground">
          {t('nothingWaiting')}
        </p>
      ) : null}
    </>
  );
}

const LONG_WORDS = 360;
const LONG_LINES = 5;

function LastWords({ text }: { text: string }) {
  const t = useTranslations('Inbox');
  const [whole, setWhole] = useState(false);
  const long = text.length > LONG_WORDS || text.split('\n').length > LONG_LINES;
  return (
    <div data-last-words className="grid min-w-0 justify-items-start gap-1">
      <div className={cn('min-w-0 max-w-full', long && !whole && 'line-clamp-4')}>
        <SafeMarkdown text={text} size="chat" proseOnly />
      </div>
      {long ? (
        <TextAction aria-expanded={whole} onClick={() => setWhole(!whole)}>
          {t(whole ? 'less' : 'more')}
        </TextAction>
      ) : null}
    </div>
  );
}
