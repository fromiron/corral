import { canReadArtifactBody } from '@corral/core';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import {
  type AdviceEntry,
  type DeliveredAdvice,
  deliveredAdvice,
  unreadAdviceOf,
  useAgentName,
} from '../run/advisor.ts';
import { criteriaVersions } from '../run/criteria.ts';
import { useRunDisplay } from '../run/display.tsx';
import type { PresenceTone } from '../run/presence.ts';
import { statusPresence } from '../run/projectionPresence.ts';
import { externalTurnsOf, type RequestInputs, requestInputs } from '../run/request-inputs.ts';
import type { RunSessionStore } from '../run/session.ts';
import { buildTranscript, type TranscriptEntry } from '../run/transcript.ts';
import { AdviceBlock } from './AdviceLine.tsx';
import { FailureNotice } from './FailureNotice.tsx';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  AgentStatusIcon,
  Button,
  ChatMessage,
  cn,
  fontWeights,
  type ToolCall,
  ToolCallCard,
  ToolCallGroup,
  type ToolCallLabels,
} from './index.ts';
import {
  ExternalTurns,
  type ReadCheckpointContext,
  type ReadSkillBody,
  RequestLine,
} from './RequestInputs.tsx';
import { ReviewVersion } from './ReviewVersion.tsx';
import { useReleasedWords } from './RunObservation.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import { useToolBasis } from './ToolBasis.tsx';

/**
 * One execution as a conversation (roadmap UX-A3): what it was asked, what it replied while it
 * streams, the tools it used, the questions it asked and the person's instructions with where
 * they went. Committed facts only; streamed text is labelled as in progress.
 */
export function ExecutionTranscript({
  session,
  executionId,
  onOpenArtifact,
  compact = false,
  failureShown = false,
  readSkillBody,
  readContext,
  releasedAt = null,
  onTimePoint,
  callChanges,
  onOpenCall,
}: {
  session: RunSessionStore;
  executionId: string;
  onOpenArtifact?: (artifactVersionId: string) => void;
  callChanges?: (toolCallId: string) => number;
  onOpenCall?: (toolCallId: string) => void;
  readSkillBody?: ReadSkillBody;
  readContext?: ReadCheckpointContext;
  releasedAt?: string | null;
  onTimePoint?: (seq: number) => void;
  /** Fold each model reply until the reader opens it. The full run page stays expanded. */
  compact?: boolean;
  /** The host already leads with why the execution failed; its end keeps only the outcome. */
  failureShown?: boolean;
}) {
  const t = useTranslations('Transcript');
  const events = useRunDisplay(session, (s) => s.events);
  const projection = useRunDisplay(session, (s) => s.projection);
  const streams = useRunDisplay(session, (s) => s.streams);
  const definition = useStore(session, (s) => s.definition);
  const entries = useMemo(
    () => buildTranscript(events, projection, streams, executionId),
    [events, projection, streams, executionId],
  );
  const requests = useMemo(
    () =>
      new Map(
        requestInputs(events, projection, definition, executionId).map((item) => [
          item.modelCallId,
          item,
        ]),
      ),
    [events, projection, definition, executionId],
  );
  const external = useMemo(
    () => externalTurnsOf(projection, executionId),
    [projection, executionId],
  );
  const labelOf = useAgentName(definition);
  const released = useReleasedWords();
  const current = useStore(session, (s) => s.projection);
  const currentEvents = useStore(session, (s) => s.events);
  const result = (ref: string) =>
    !ref.startsWith('result_') || !onOpenArtifact
      ? undefined
      : releasedAt
        ? released(releasedAt)
        : canReadArtifactBody(current, ref, currentEvents)
          ? null
          : undefined;
  const criteria = useMemo(
    () => criteriaVersions(projection, definition),
    [projection, definition],
  );
  const tm = useTranslations('Sessions.meta');
  const ta = useTranslations('Advice');
  // The advice this execution was given: delivered or on its way, by its directive, and what it
  // never read, which its record keeps at its end (execution-monitor.md).
  const delivered = useMemo(
    () =>
      new Map(
        (projection ? deliveredAdvice(projection, executionId) : []).flatMap((item) => {
          const directiveId = projection?.advice?.[item.adviceId]?.directiveId;
          return directiveId ? [[directiveId, item] as const] : [];
        }),
      ),
    [projection, executionId],
  );
  const unread = useMemo(
    () =>
      projection
        ? unreadAdviceOf(projection).filter((item) => item.targetExecutionId === executionId)
        : [],
    [projection, executionId],
  );
  const adviserOf = (item: AdviceEntry) => {
    const observer = projection?.executions[item.observerExecutionId];
    return observer ? labelOf(observer.nodeId) : item.observerExecutionId;
  };

  // Follow new entries unless the reader scrolled up to look at something earlier.
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const last = entries.at(-1);
  const tail = `${entries.length}:${last?.kind === 'reply' ? last.text.length : 0}`;
  useEffect(() => {
    void tail;
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [tail]);

  return (
    <div
      ref={box}
      role="log"
      aria-label={t('label')}
      aria-live="off"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling log must be reachable by keyboard (axe scrollable-region-focusable)
      tabIndex={0}
      onScroll={(event) => {
        const el = event.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="flex min-h-0 flex-col gap-4 overflow-auto p-4 text-body"
    >
      <ExternalTurns turns={external} />
      {entries.length === 0 && external.length === 0 ? (
        <p className="text-muted-foreground">{t('empty')}</p>
      ) : null}
      {groupTools(entries).map((entry) =>
        !Array.isArray(entry) && entry.kind === 'advice' ? (
          // An advice's line where it was accepted; one its target never read is at the end.
          delivered.get(entry.directiveId) ? (
            <AdviceBlock
              key={`advice-${entry.seq}`}
              runId={projection?.runId ?? ''}
              items={[delivered.get(entry.directiveId) as DeliveredAdvice]}
              name={adviserOf(delivered.get(entry.directiveId) as DeliveredAdvice)}
              nameOf={adviserOf}
              criteria={criteria}
              status={tm((delivered.get(entry.directiveId) as DeliveredAdvice).state)}
            />
          ) : null
        ) : Array.isArray(entry) ? (
          <ExecutionToolGroup
            key={`tools-${entry[0]?.seq}`}
            tools={entry}
            result={result}
            {...(onOpenArtifact ? { onOpenArtifact } : {})}
            {...(callChanges && onOpenCall ? { callChanges, onOpenCall } : {})}
          />
        ) : (
          <Entry
            key={`${entry.kind}-${entry.seq}`}
            session={session}
            entry={entry}
            labelOf={labelOf}
            requests={requests}
            readSkillBody={readSkillBody}
            readContext={readContext}
            releasedAt={releasedAt}
            onTimePoint={onTimePoint}
            {...(onOpenArtifact ? { onOpenArtifact } : {})}
            compact={compact}
            failureShown={failureShown}
          />
        ),
      )}
      {unread.length ? (
        <AdviceBlock
          runId={projection?.runId ?? ''}
          items={unread}
          name={
            new Set(unread.map((item) => item.observerExecutionId)).size > 1
              ? ta('advisors', {
                  count: new Set(unread.map((item) => item.observerExecutionId)).size,
                })
              : adviserOf(unread[0] as AdviceEntry)
          }
          nameOf={adviserOf}
          criteria={criteria}
          unread
        />
      ) : null}
    </div>
  );
}

type ToolEntry = Extract<TranscriptEntry, { kind: 'tool' }>;

/** Consecutive tool calls fold into one kit tool-call group. */
function groupTools(entries: TranscriptEntry[]): (TranscriptEntry | ToolEntry[])[] {
  const out: (TranscriptEntry | ToolEntry[])[] = [];
  for (const entry of entries) {
    const last = out.at(-1);
    if (entry.kind === 'tool' && Array.isArray(last)) last.push(entry);
    else out.push(entry.kind === 'tool' ? [entry] : entry);
  }
  return out;
}

const toolStatus: Record<ToolEntry['status'], ToolCall['status']> = {
  requested: 'running',
  allowed: 'running',
  blocked: 'error',
  finished: 'success',
  failed: 'error',
  cancelled: 'stopped',
};

const SETTLED_TEXT: Record<PresenceTone, string> = {
  neutral: 'text-muted-foreground',
  active: 'text-muted-foreground',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

type ActivityState = { status: 'waiting' | 'stopped'; label: string };

/** The kit tool-call labels in this locale. */
function useToolLabels() {
  const t = useTranslations('Transcript');
  return useMemo<Partial<ToolCallLabels>>(
    () => ({
      arguments: t('tools.arguments'),
      result: t('tools.result'),
      error: t('tools.error'),
      failed: t('tools.failed'),
      errorFallback: t('tools.errorFallback'),
      waiting: t('tools.waiting'),
      noResult: t('tools.noResult'),
      retry: t('tools.retry'),
      copy: (section) => t('tools.copy', { section }),
      copied: t('tools.copied'),
      showAll: t('tools.showAll'),
      showLess: t('tools.showLess'),
      status: (name, status) => t('tools.status', { name, status }),
      usingTools: t('tools.usingTools'),
      usedTools: (count) => t('tools.usedTools', { count }),
      failedCount: (count) => t('tools.failedCount', { count }),
    }),
    [t],
  );
}

const unfinished = (tool: ToolEntry) => tool.status === 'requested' || tool.status === 'allowed';

type ToolResultBody = { text: string } | 'loading' | 'kept' | 'gone';

interface ToolGroupProps {
  tools: ToolEntry[];
  onOpenArtifact?: ((id: string) => void) | undefined;
  /** Current owner state for unfinished calls; finished/error observations stay unchanged. */
  activityState?: ActivityState | undefined;
  ownBasis?: boolean;
  detailsOnly?: boolean;
  result?: ((ref: string) => ReactNode | null | undefined) | undefined;
  callChanges?: ((toolCallId: string) => number) | undefined;
  onOpenCall?: ((toolCallId: string) => void) | undefined;
  defaultOpenIds?: string[] | undefined;
  body?: { of: (ref: string) => ToolResultBody; load: (ref: string) => void } | undefined;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A recorded call as a kit tool call. */
function useToolCalls({
  tools,
  onOpenArtifact,
  activityState,
  ownBasis = true,
  result,
  callChanges,
  onOpenCall,
  body,
}: ToolGroupProps): ToolCall[] {
  const t = useTranslations('Transcript');
  const to = useTranslations('Observation');
  const ta = useTranslations('Artifact');
  const basis = useToolBasis();
  return tools.map((tool) => {
    const changed = onOpenCall ? (callChanges?.(tool.toolCallId) ?? 0) : 0;
    const said = ownBasis ? basis.detail(tool) : null;
    const detailContent =
      changed && onOpenCall ? (
        <>
          {said}
          <Button
            variant="ghost"
            onClick={() => onOpenCall(tool.toolCallId)}
            className="justify-self-start"
          >
            {to('changed', { count: changed })}
          </Button>
        </>
      ) : (
        said
      );
    const ended = tool.status === 'blocked' || tool.status === 'failed';
    const kept = tool.resultRef ? result?.(tool.resultRef) : undefined;
    const inline = tool.resultRef?.startsWith('result_') ? body?.of(tool.resultRef) : undefined;
    const inlineResult =
      typeof inline === 'object'
        ? { result: parsed(inline.text) }
        : inline === 'loading'
          ? {
              resultContent: (
                <p role="status" className="text-caption text-muted-foreground">
                  {ta('loading')}
                </p>
              ),
            }
          : inline === 'kept' && body
            ? {
                resultContent: (
                  <Button
                    variant="ghost"
                    onClick={() => body.load(tool.resultRef as string)}
                    className="font-mono"
                  >
                    {tool.resultRef}
                  </Button>
                ),
              }
            : null;
    const declined = tool.status === 'blocked' && tool.detail === 'approval_declined';
    return {
      id: tool.toolCallId,
      name: tool.name,
      status:
        activityState && unfinished(tool)
          ? activityState.status
          : declined
            ? 'stopped'
            : toolStatus[tool.status],
      statusLabel:
        activityState && unfinished(tool) && !tool.asking
          ? activityState.label
          : ownBasis || declined
            ? basis.status(tool, t(`tool.${tool.status}`))
            : t(`tool.${tool.status}`),
      args: tool.args,
      ...(detailContent ? { detailContent } : {}),
      ...(ended ? { error: basis.saysWhy(tool) ? null : t('toolReason.other') } : {}),
      ...(inlineResult ??
        (tool.resultRef
          ? {
              resultContent: kept ? (
                <p className="text-caption text-muted-foreground">{kept}</p>
              ) : (tool.resultRef.startsWith('artv_') || kept === null) && onOpenArtifact ? (
                <Button
                  variant="ghost"
                  onClick={() => onOpenArtifact(tool.resultRef as string)}
                  className="font-mono"
                >
                  {tool.resultRef}
                </Button>
              ) : (
                <code className="font-mono text-caption">{tool.resultRef}</code>
              ),
            }
          : {})),
    };
  });
}

export function ExecutionToolGroup(props: ToolGroupProps) {
  const { tools, activityState, defaultOpenIds, body } = props;
  const labels = useToolLabels();
  const calls = useToolCalls(props);
  if (props.detailsOnly && calls.length === 1 && calls[0])
    return <ToolCallCard call={calls[0]} labels={labels} variant="details" />;
  return (
    <ToolCallGroup
      calls={calls}
      labels={labels}
      label={activityState && tools.some(unfinished) ? activityState.label : undefined}
      {...(defaultOpenIds ? { defaultOpenIds } : {})}
      {...(body
        ? {
            onCallOpenChange: (id: string, open: boolean) => {
              const ref = open ? tools.find((tool) => tool.toolCallId === id)?.resultRef : null;
              if (ref?.startsWith('result_') && body.of(ref) === 'kept') body.load(ref);
            },
          }
        : {})}
    />
  );
}

function Entry({
  session,
  entry,
  labelOf,
  requests,
  readSkillBody,
  readContext,
  releasedAt,
  onTimePoint,
  onOpenArtifact,
  compact = false,
  failureShown = false,
}: {
  session: RunSessionStore;
  entry: TranscriptEntry;
  labelOf: (nodeId: string) => string;
  requests: Map<string, RequestInputs>;
  readSkillBody?: ReadSkillBody | undefined;
  readContext?: ReadCheckpointContext | undefined;
  releasedAt: string | null;
  onTimePoint?: ((seq: number) => void) | undefined;
  onOpenArtifact?: (id: string) => void;
  compact?: boolean;
  failureShown?: boolean;
}) {
  const t = useTranslations('Transcript');
  const projection = useRunDisplay(session, (s) => s.projection);
  const live = useStore(session, (s) => s.projection);
  switch (entry.kind) {
    case 'started':
      return (
        <p className="text-center text-caption text-muted-foreground">
          {t('started', { label: labelOf(entry.nodeId) })}
          {entry.round ? ` · ${t('round', { no: entry.round })}` : ''}
          {entry.attemptNo > 1 ? ` · ${t('attempt', { no: entry.attemptNo })}` : ''}
        </p>
      );
    case 'instruction':
      return (
        <ChatMessage from="user" data-testid={`transcript-instruction-${entry.directiveId}`}>
          <p style={{ fontVariationSettings: fontWeights.semibold }}>{t('you')}</p>
          <p className="whitespace-pre-wrap">{entry.text}</p>
          <p className="text-muted-foreground">{t(`instruction.${entry.status}`)}</p>
        </ChatMessage>
      );
    case 'advice':
      // An advisor's advice is not the person's message; its own line is drawn with advice.
      return null;
    case 'note':
      return <p className="text-caption text-muted-foreground">{t('corralNote')}</p>;
    case 'request':
      return (
        <RequestLine
          entry={entry}
          inputs={requests.get(entry.modelCallId)}
          projection={projection}
          live={live}
          onOpenArtifact={onOpenArtifact}
          readSkillBody={readSkillBody}
          readContext={readContext}
          releasedAt={releasedAt}
          onTimePoint={onTimePoint ? () => onTimePoint(entry.seq) : undefined}
        />
      );
    case 'reply': {
      const body = (
        <ChatMessage from="assistant">
          {entry.text ? (
            <SafeMarkdown text={entry.text} />
          ) : (
            <p className="text-muted-foreground">{t(entry.live ? 'waiting' : 'emptyReply')}</p>
          )}
          {entry.live ? <p className="text-muted-foreground">{t('streaming')}</p> : null}
          {entry.broken ? <p className="text-warning">{t('gap')}</p> : null}
        </ChatMessage>
      );
      if (!compact) return body;
      return (
        <Accordion>
          <AccordionItem value="reply" highlight="trigger">
            <AccordionTrigger>{t('rawReply', { no: entry.no })}</AccordionTrigger>
            <AccordionContent>{body}</AccordionContent>
          </AccordionItem>
        </Accordion>
      );
    }
    case 'tool':
      return null;
    case 'question':
      return (
        <ChatMessage from="assistant">
          <p style={{ fontVariationSettings: fontWeights.semibold }}>
            {t('asked', { target: labelOf(entry.targetNodeId) })}
          </p>
          <p className="whitespace-pre-wrap">{entry.body}</p>
          {entry.reviewArtifactVersionId && (
            <ReviewVersion
              session={session}
              versionId={entry.reviewArtifactVersionId}
              onOpen={onOpenArtifact}
            />
          )}
          {entry.answer ? (
            <div className="mt-4 space-y-2">
              <p className="text-muted-foreground">{t('answer')}</p>
              <SafeMarkdown text={entry.answer} />
            </div>
          ) : (
            <p className="text-muted-foreground">{t(`question.${entry.status}`)}</p>
          )}
        </ChatMessage>
      );
    case 'version':
      return (
        <p className="text-caption text-muted-foreground">
          {t('wrote', { name: entry.name, version: entry.version })}{' '}
          {onOpenArtifact ? (
            <Button
              variant="ghost"
              onClick={() => onOpenArtifact(entry.artifactVersionId)}
              className="font-mono"
            >
              {entry.artifactVersionId}
            </Button>
          ) : (
            <span className="font-mono">{entry.artifactVersionId}</span>
          )}
        </p>
      );
    case 'settled': {
      // The host's cause line above already says this execution failed: no second "Failed".
      if (failureShown && entry.outcome === 'failed') return null;
      const state = statusPresence(entry.outcome);
      return (
        <div className={cn('text-center text-caption', SETTLED_TEXT[state?.tone ?? 'neutral'])}>
          <span className="inline-flex items-center gap-1">
            {state?.glyph ? (
              <AgentStatusIcon status={state.glyph} size={11} colored={false} />
            ) : null}
            {t(`settled.${entry.outcome}`)}
          </span>
          {entry.error ? (
            <FailureNotice message={entry.error} cancelled={entry.outcome === 'cancelled'} />
          ) : null}
        </div>
      );
    }
  }
}
