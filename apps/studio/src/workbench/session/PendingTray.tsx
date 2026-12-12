import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  pendingInteractions,
  questionsLeftOpen,
  type RunSummary,
  type SessionEntry,
} from '@corral/core';
import { AnswerDraftTarget, firstLine, type RunSessionStore } from '@corral/react';
import {
  type AnswerAsRequest,
  answeredExtensionNotices,
  Button,
  clipToCodePoints,
  cn,
  focusRing,
  InteractionPanel,
  RequestAreaContext,
  RequestRunContext,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../../services.tsx';
import { RunResponseArea } from '../RunResponseArea.tsx';
import { type TrayPlacement, useTrayStore } from './pendingTrayState.ts';

export {
  createPendingTrayStore,
  PendingTrayContext,
  type PendingTrayStore,
  revealPendingTray,
  type TrayPlacement,
  usePendingTray,
  useRespondInConversation,
  useWaitingNoticeAllowed,
} from './pendingTrayState.ts';

/** A request to reveal the tray counts this long, so a late one does not move focus later. */
const REVEAL_WINDOW_MS = 5_000;

/**
 * Each run with something for the tray, `runId:count:notices` joined: how many requests wait, and
 * whether an extension left a notice after one of its requests was answered (its text still
 * readable: the run lives, or the text is kept). Empty while there is nothing.
 */
function waitingOf(
  stores: readonly (readonly [string, RunSessionStore])[],
  leftOpen: { runId: string; supersededAfter: (askedAt: string) => boolean } | null,
) {
  return stores
    .flatMap(([runId, store]) => {
      const { events, projection } = store.getState();
      if (projection?.runId !== runId) return [];
      const count =
        runId === leftOpen?.runId
          ? questionsLeftOpen(events, projection).filter(
              (event) => !leftOpen.supersededAfter(event.recordedAt),
            ).length
          : pendingInteractions(events, projection).length;
      const notices = answeredExtensionNotices(events, projection).length > 0;
      return count || notices ? [`${runId}:${count}:${notices ? 1 : 0}`] : [];
    })
    .join(',');
}

const LONGEST_REQUEST_LINE = 200;

function firstLineOfStartingRequest(entries: readonly Asked[], runId: string) {
  const started = entries.find((entry) => entry.runId === runId && entry.intent !== 'steer');
  const line = started ? firstLine(started.text) : '';
  return line ? clipToCodePoints(line, LONGEST_REQUEST_LINE) : null;
}

type Asked = Pick<SessionEntry, 'runId' | 'intent' | 'text'> &
  Partial<Pick<SessionEntry, 'createdAt' | 'state'>>;

const acceptedAfterQuestion = (entry: Asked, runId: string, askedAt: string) =>
  entry.runId !== runId &&
  entry.intent !== 'steer' &&
  entry.createdAt !== undefined &&
  Date.parse(entry.createdAt) > Date.parse(askedAt) &&
  entry.state !== 'refused' &&
  entry.state !== 'dismissed';

/**
 * What the conversation needs from the person now (composer-flow.md "지금 필요한 것"): the
 * approvals, questions, extension requests and continue-or-stop decisions the session's runs wait
 * on, at the end of the timeline, each run in the same response area as Needs you and the run
 * record. Runs come in the conversation's order. While nothing waits it is not there at all.
 */
export function PendingTray({
  sessionId,
  runs,
  entries: asked,
  onOpenArtifact,
  answerAsRequest,
}: {
  sessionId: string;
  runs: readonly RunSummary[];
  entries: readonly Asked[];
  onOpenArtifact: (runId: string, artifactVersionId: string) => void;
  answerAsRequest?: AnswerAsRequest;
}) {
  const t = useTranslations('Sessions');
  const trun = useTranslations('Run');
  const { runFor, retainRun, hasUnconfirmedRunCommands } = useServices();
  const tray = useTrayStore();
  // The session's own runs that may still wait. A run read as another session's is answered there.
  const lastRun = runs.filter((run) => run.sessionId === sessionId).at(-1);
  const leftOpenRunId = answerAsRequest && lastRun?.status === 'interrupted' ? lastRun.runId : null;
  const key = runs
    .filter(
      (run) =>
        run.sessionId === sessionId &&
        (!TERMINAL_RUN_STATUSES.has(run.status) || run.runId === leftOpenRunId),
    )
    .map((run) => run.runId)
    .join(',');
  const terminalRecoveryKey = hasUnconfirmedRunCommands
    ? runs
        .filter(
          (run) =>
            run.sessionId === sessionId &&
            TERMINAL_RUN_STATUSES.has(run.status) &&
            hasUnconfirmedRunCommands(run.runId),
        )
        .map((run) => run.runId)
        .join(',')
    : '';
  const stores = useMemo(
    () => (key ? key.split(',').map((runId) => [runId, runFor(runId)] as const) : []),
    [key, runFor],
  );
  // Its runs are followed here whether or not the timeline has their rows mounted.
  useEffect(() => {
    const releases = stores.map(([runId, store]) => {
      const release = retainRun(runId);
      void store.getState().open(runId);
      return release;
    });
    for (const runId of terminalRecoveryKey ? terminalRecoveryKey.split(',') : []) {
      const release = retainRun(runId);
      releases.push(release);
      void runFor(runId).getState().open(runId).finally(release);
    }
    return () => {
      for (const release of releases) release();
    };
  }, [stores, retainRun, runFor, terminalRecoveryKey]);
  const subscribe = useCallback(
    (notify: () => void) => {
      const off = stores.map(([, store]) => store.subscribe(notify));
      return () => {
        for (const stop of off) stop();
      };
    },
    [stores],
  );
  const read = useCallback(
    () =>
      waitingOf(
        stores,
        leftOpenRunId
          ? {
              runId: leftOpenRunId,
              supersededAfter: (askedAt) =>
                asked.some((entry) => acceptedAfterQuestion(entry, leftOpenRunId, askedAt)),
            }
          : null,
      ),
    [stores, leftOpenRunId, asked],
  );
  const waitingKey = useSyncExternalStore(subscribe, read, read);
  const entries = waitingKey
    ? waitingKey.split(',').map((entry) => {
        const [notices, count, ...id] = entry.split(':').reverse();
        return { runId: id.reverse().join(':'), count: Number(count), notices: notices === '1' };
      })
    : [];
  const waiting = entries.filter((run) => run.count > 0);
  const total = waiting.reduce((sum, run) => sum + run.count, 0);
  // This tray's mark on what it publishes: a tray leaving (another conversation's, replaced by
  // this one) clears only what it wrote itself.
  const [self] = useState(() => ({}));
  useLayoutEffect(() => {
    tray.setState({ waiting: total, owner: self });
  }, [tray, total, self]);
  useEffect(
    () => () => {
      if (tray.getState().owner === self)
        tray.setState({ waiting: 0, placement: 'unknown', owner: null });
    },
    [tray, self],
  );

  const root = useRef<HTMLElement>(null);
  // What waits, and what an extension said after its question was answered: the notice stays in
  // this place, one line each, after its answered line has gone (workbench.md).
  const shown = entries.length > 0;
  // Whether the tray is in view: one observer on the conversation's scrolling area, with the
  // composer lying over its bottom edge left out. The composer grows and shrinks with its lines
  // and notices, so a new height makes a new observer with the new margin. Until the observer
  // first reports it is neither: a tray arriving at the followed end is measured only after the
  // conversation has come to its new end, not where it stood the moment it was added.
  useLayoutEffect(() => {
    const element = root.current;
    const place = (placement: TrayPlacement) => tray.setState({ placement, owner: self });
    if (tray.getState().owner === self) tray.setState({ placement: 'unknown' });
    if (!shown || !element || typeof IntersectionObserver === 'undefined') return;
    const timeline = element.closest<HTMLElement>('[data-testid="chat-timeline"]');
    const composer = element
      .closest('[data-chat-view]')
      ?.querySelector<HTMLElement>('[data-testid="chat-composer"]');
    const coveredBy = () =>
      composer?.dataset.composerSurface === 'floating' ? composer.offsetHeight : 0;
    let observer: IntersectionObserver | null = null;
    let key = '';
    const observe = () => {
      const covered = coveredBy();
      // The conversation hidden (another view in front) and shown again also makes a new
      // observer, so a conversation coming back is measured afresh.
      const next = `${covered}:${timeline?.clientHeight ? 'shown' : 'hidden'}`;
      if (next === key) return;
      key = next;
      observer?.disconnect();
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries.at(-1);
          if (!entry) return;
          // A conversation not on screen at all (another view in front, no size) says nothing of
          // where the tray stands in it: neither, until it is shown and measured again.
          const unseen = entry.boundingClientRect?.height === 0 || entry.rootBounds?.height === 0;
          place(unseen ? 'unknown' : entry.isIntersecting ? 'in-view' : 'out-of-view');
        },
        { root: timeline, rootMargin: `0px 0px -${covered}px 0px` },
      );
      observer.observe(element);
    };
    observe();
    const resized = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(observe) : null;
    if (composer) resized?.observe(composer);
    if (timeline) resized?.observe(timeline);
    return () => {
      resized?.disconnect();
      observer?.disconnect();
      if (tray.getState().owner === self) tray.setState({ placement: 'unknown' });
    };
  }, [shown, tray, self]);
  // A request to respond for this conversation (a link, the run record's Respond): into view and
  // focused once it shows and the conversation's view is in front; used once, then cleared.
  const reveal = useStore(tray, (state) => state.reveal);
  const hasRevealTarget = reveal?.runId
    ? entries.some((entry) => entry.runId === reveal.runId && entry.count > 0)
    : total > 0;
  useEffect(() => {
    if (!reveal || reveal.sessionId !== sessionId || !hasRevealTarget) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const element = reveal.runId
        ? [...(root.current?.querySelectorAll<HTMLElement>('[data-run-response]') ?? [])].find(
            (area) => area.dataset.runResponse === reveal.runId,
          )
        : root.current;
      if (!element || performance.now() - reveal.at > REVEAL_WINDOW_MS) return;
      if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) {
        if (tries++ < 20) frame = requestAnimationFrame(attempt);
        return;
      }
      if (tray.getState().reveal === reveal) tray.setState({ reveal: null });
      element.scrollIntoView?.({ block: 'nearest' });
      element.focus({ preventScroll: true });
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [reveal, hasRevealTarget, tray, sessionId]);

  if (!shown) return null;
  return (
    <section
      ref={root}
      data-pending-tray
      tabIndex={-1}
      // Named for assistive tech; on screen the cards and their place say what this is.
      aria-label={t('neededNow')}
      className={cn('mb-4 flex scroll-my-2 flex-col gap-3 rounded-xl', focusRing)}
    >
      <AnswerDraftTarget.Provider value={sessionId}>
        {entries.map(({ runId, count }) => (
          // With several runs waiting, each card names its run (as the run's row does).
          <RequestRunContext.Provider
            key={runId}
            value={
              entries.length > 1
                ? {
                    name: t('runNumber', {
                      number: runs.findIndex((run) => run.runId === runId) + 1,
                    }),
                    request: firstLineOfStartingRequest(asked, runId),
                  }
                : null
            }
          >
            {count === 0 ? (
              // Nothing waits on this run: only what its extension said, as the record says it.
              <InteractionPanel session={runFor(runId)} answeredNoticesOnly />
            ) : runId === leftOpenRunId && answerAsRequest ? (
              <RequestAreaContext.Provider value={true}>
                <div data-run-response={runId} tabIndex={-1} className="outline-none">
                  <InteractionPanel session={runFor(runId)} answerAsRequest={answerAsRequest} />
                </div>
              </RequestAreaContext.Provider>
            ) : (
              <RunResponseArea
                session={runFor(runId)}
                sessionId={sessionId}
                onOpenArtifact={(artifactVersionId) => onOpenArtifact(runId, artifactVersionId)}
                policySettingsAction={
                  // A way out of a tool card, quieter than its decisions.
                  <Button
                    variant="ghost"
                    render={
                      <Link
                        to="/settings/harness"
                        search={{ returnTo: `/sessions/${sessionId}` }}
                      />
                    }
                  >
                    {trun('permissionSettings')}
                  </Button>
                }
              />
            )}
          </RequestRunContext.Provider>
        ))}
      </AnswerDraftTarget.Provider>
    </section>
  );
}
