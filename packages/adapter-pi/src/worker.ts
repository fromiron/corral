import { createHash } from 'node:crypto';
import type { DeliveredDirective } from '@corral/contracts';
import { canonicalJson, deferredPiTools, type ReasoningResolution } from '@corral/contracts';
import { accountModelStream } from '@corral/pi-runtime-port';
import {
  automaticCompactionThresholdFor,
  contextBudgetLimitsFor,
} from '@corral/pi-runtime-port/budget';
import {
  Agent,
  type AgentContext,
  type AgentTool,
  type StreamFn,
} from '@earendil-works/pi-agent-core';
import {
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  getCurrentTools,
  type Message,
  type Model,
  normalizeContext,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai';
import { attachmentEvidence } from './attachment-evidence.ts';
import type { Channel } from './channel.ts';
import { inspectContext, reconcileContextUsage } from './context-usage.ts';
import type { EndpointSpec } from './endpoint.ts';
import { modelDispatch } from './model-dispatch.ts';
import {
  ContextMeter,
  measureContext,
  pruneToolResults,
  selectCompactableRange,
  summarizeRegion,
} from './ported/dsh/context.ts';
import { presentQuestionIds } from './present-questions.ts';
import {
  HostFrame,
  LEGACY_PROTOCOL_VERSION as PROTOCOL_VERSION,
  type StartFrame,
  unavailableMcpProposal,
} from './protocol.ts';
import {
  assertReasoningCapabilities,
  reasoningRequest,
  requestOutputCap,
  verifyReasoningWire,
} from './reasoning.ts';
import {
  assertAnswerAttachmentPayload,
  assertImagePayload,
  assertProtectedPayload,
  checkpointContext,
  conversationMessages,
  requestRecord,
  resumedMessages,
  withProtectedContext,
  withRequiredAnswerAttachments,
  withRequiredImages,
} from './request-record.ts';
import { managedRetryStream, streamedText } from './request-retry.ts';
import { SessionHistory } from './session-history.ts';
import {
  type AnswerAttachmentContent,
  corralToolResultContent,
  createAnswerAttachmentDelivery,
} from './tool-result-content.ts';
import { normalizeUsage } from './usage.ts';
import {
  adviseArguments,
  directiveText,
  isClaimReportReply,
  parametersOf,
  parentQuestionsText,
  promptSections,
  replyCompletesAssignment,
  settledFailure,
  systemPrompt,
  textOf,
  toolDescription,
  toolSelector,
  unfinished,
  userPrompt,
} from './worker-tools.ts';

// One Pi execution in a worker. The worker owns a Pi Agent and a provider
// connection, nothing else: every model request asks the host for a permit first (the host
// fixes the context snapshot and attaches directives), every tool call asks the host to
// authorize and then to execute it, and the result is only proposed by `settled`.
// Pi's own tool events are not reported as facts.

export interface WorkerDeps {
  /** pi-ai streaming, e.g. `models.streamSimple`; tests pass the faux provider. */
  streamFn: StreamFn;
  /** `endpoint` is the definition of an OpenAI-compatible endpoint, when it is one. */
  resolveModel(
    provider: string,
    modelId: string,
    endpoint?: EndpointSpec,
  ): Model<string> | undefined;
}

/** One model request's response: what it carried, and whether an interrupt cut it. */
interface Flight {
  abort: AbortController;
  directiveIds: Set<string>;
  /** The prepared context the request sent, without its response. */
  messages: AgentContext['messages'];
  cut: boolean;
}

type Reply = Exclude<
  HostFrame,
  StartFrame | { type: 'cancel' | 'directive' | 'interrupt' | 'compact' | 'end_review' }
>;

/** The review an advisor is running a turn on, and the requests it made for it. */
interface Review {
  reviewId: string;
  maxRequests: number;
  requests: number;
  /** The host ended it, or its requests are used up: no further request is made for it. */
  ended: boolean;
  /** Its last permitted request ended in an error: the advisor has failed, whether or not a retry was left. */
  lastFailed: boolean;
}

export function runWorker(port: Channel, deps: WorkerDeps): void {
  let executionId: string | null = null;
  let agent: Agent | null = null;
  let cancelled = false;
  const cancellation = new AbortController();
  let nextRequest = 0;
  let pendingCompaction: string | null = null;
  const directives = new Map<string, DeliveredDirective>();
  const waiting = new Map<string, (reply: Reply) => void>();
  // The model response in flight and the directives its request carries; null between
  // requests and while a tool runs, when an interrupt has nothing to cut.
  let inFlight: Flight | null = null;
  let directivesInPrepared = new Set<string>();
  // True while a request is prepared, until its permit: a directive arriving then rides it
  // (a stale protected context makes the host ask for a new preparation).
  let unrecorded = false;
  // Interrupt directives that cut a response and still have to lead the next request.
  const interrupting = new Map<string, DeliveredDirective>();
  // An advisor's current review; null outside one, when it makes no model request.
  let review: Review | null = null;

  port.onFrame((raw) => {
    const parsed = HostFrame.safeParse(raw);
    if (!parsed.success) {
      port.kill();
      return;
    }
    const frame = parsed.data;
    if (frame.type === 'start') {
      if (executionId === null) void execute(frame);
      return;
    }
    if (frame.executionId !== executionId) return;
    if (frame.type === 'compact') {
      pendingCompaction = frame.commandId;
      return;
    }
    if (frame.type === 'cancel') {
      cancelled = true;
      cancellation.abort();
      for (const [requestId, resolve] of waiting)
        resolve({
          type: 'refused',
          protocolVersion: PROTOCOL_VERSION,
          executionId,
          requestId,
          reason: 'cancelled',
        });
      waiting.clear();
      agent?.abort();
      return;
    }
    if (frame.type === 'directive') {
      directives.set(frame.directiveId, frame);
      return;
    }
    if (frame.type === 'interrupt') {
      directives.set(frame.directiveId, frame);
      // A response whose request already carries the directive has nothing to gain from a cut.
      // A request still being prepared takes the directive itself and is never cut for it.
      if (cancelled || !inFlight || unrecorded || inFlight.directiveIds.has(frame.directiveId))
        return;
      interrupting.set(frame.directiveId, frame);
      inFlight.abort.abort();
      return;
    }
    if (frame.type === 'end_review') {
      // Only the review in progress ends; a late end for an earlier one does nothing.
      if (!review || review.reviewId !== frame.reviewId || review.ended) return;
      review.ended = true;
      if (inFlight && !unrecorded) inFlight.abort.abort();
      return;
    }
    waiting.get(frame.requestId)?.(frame);
    waiting.delete(frame.requestId);
  });
  port.send({ type: 'ready', protocolVersion: PROTOCOL_VERSION });

  async function execute(start: StartFrame) {
    executionId = start.executionId;
    const head = { protocolVersion: PROTOCOL_VERSION, executionId: start.executionId };
    const advisor = start.assignment.kind === 'advisor';
    const sessionHistory = new SessionHistory(start.conversation);
    const settle = (
      outcome: 'succeeded' | 'failed' | 'cancelled',
      error?: string,
      finalTextModelCallId?: string,
    ) => {
      port.send({
        type: 'settled',
        ...head,
        outcome,
        ...(outcome === 'failed' && sessionHistory.failure
          ? { contextPreparationFailed: sessionHistory.failure }
          : {}),
        ...(error ? settledFailure(error) : {}),
        ...(finalTextModelCallId ? { finalTextModelCallId } : {}),
      });
      port.kill();
    };
    const call = (frame: Record<string, unknown>) =>
      new Promise<Reply>((resolve) => {
        const requestId = `req_${++nextRequest}`;
        waiting.set(requestId, resolve);
        port.send({ ...frame, ...head, requestId });
      });

    const catalogModel = deps.resolveModel(
      start.model.provider,
      start.model.modelId,
      start.model.endpoint,
    );
    const model = catalogModel
      ? {
          ...catalogModel,
          ...(start.model.contextWindow !== undefined
            ? { contextWindow: start.model.contextWindow }
            : {}),
        }
      : undefined;
    // A keyless endpoint never gets a key, whatever a permit carries.
    const keyless = start.model.endpoint?.keyless === true;
    const keyOf = (apiKey: string | null | undefined) =>
      keyless ? undefined : (apiKey ?? undefined);
    if (!model) {
      settle('failed', `model ${start.model.provider}/${start.model.modelId} is not available`);
      return;
    }

    try {
      assertReasoningCapabilities(model, start.reasoningCapabilities);
    } catch {
      settle('failed', 'model reasoning capabilities changed');
      return;
    }

    type ModelPermit = {
      modelCallId: string;
      apiKey: string | null;
      maxOutputTokens: number;
      reasoning?: ReasoningResolution;
      sessionId?: string;
      cacheRetention?: 'none' | 'short' | 'long';
    };
    let permit: ModelPermit | null = null;
    let protectedSections: ReturnType<typeof promptSections>;
    try {
      protectedSections = promptSections(start);
    } catch {
      settle('failed', 'protected prompt limit exceeded');
      return;
    }
    let completionAccepted = false;
    let attemptedTools = false;
    let finalTextModelCallId: string | undefined;
    let claimReplyModelCallId: string | undefined;
    const meter = new ContextMeter();
    let lastPrepared: Context | undefined;
    let measuredContext: ReturnType<typeof inspectContext> | null = null;
    // The text the call in flight streams, counted from its permit.
    let text: ReturnType<typeof streamedText> | null = null;
    const textOfCall = (modelCallId: string) => {
      let chunk = 0;
      return streamedText((delta) =>
        port.send({ type: 'stream', ...head, modelCallId, chunkIndex: chunk++, text: delta }),
      );
    };
    const authorized = new Map<string, string>();
    let logicalRequests = 0;
    let logicalRequestId = '';
    const answerAttachments = createAnswerAttachmentDelivery();
    let requiredAnswers: AnswerAttachmentContent[] = [];

    const intentTools = new Set<string>();
    const intents = (model?.contextWindow ?? 0) >= INTENT_MIN_WINDOW;
    const deferred = deferredPiTools(start);
    const makeTool = (name: StartFrame['tools'][number]): AgentTool => ({
      name,
      label: name,
      description: toolDescription(name, start),
      parameters: intents
        ? withIntent(name, parametersOf(name, start, 'provider'), intentTools)
        : parametersOf(name, start, 'provider'),
      executionMode: 'sequential',
      ...(name === 'advise' ? { prepareArguments: adviseArguments as never } : {}),
      // Runs only after the host authorized this call; the host records tool.started.
      execute: async (piCallId) => {
        const toolCallId = authorized.get(piCallId);
        if (!toolCallId) throw new Error('this tool call was not authorized');
        const reply = await call({ type: 'execute_tool', toolCallId });
        if (reply.type !== 'tool_result' || !reply.ok) {
          throw new Error(reply.type === 'tool_result' ? (reply.reason ?? 'refused') : 'refused');
        }
        // Only the Coordinator's successful tool reply establishes completion.
        if (
          name === 'submit_result' ||
          (name === 'reply' && replyCompletesAssignment(start.assignment, reply.result ?? {}))
        )
          completionAccepted = true;
        sessionHistory.observeResult(name, reply.result ?? {});
        return corralToolResultContent(name, reply.result ?? {}, answerAttachments.record);
      },
    });
    let tools = start.tools.filter((name) => !deferred.includes(name)).map(makeTool);
    if (deferred.length) {
      const selector = toolSelector(deferred);
      tools.push({
        ...selector,
        parameters: intents
          ? withIntent(selector.name, selector.parameters, intentTools)
          : selector.parameters,
        execute: async (piCallId, _args, signal) => {
          const toolCallId = authorized.get(piCallId);
          if (!toolCallId) throw new Error('tool selection was not authorized');
          const reply = await call({ type: 'execute_tool', toolCallId });
          if (reply.type !== 'tool_result' || !reply.ok || cancelled || signal?.aborted)
            throw new Error('tool selection refused');
          const loaded = reply.result?.loaded;
          if (!Array.isArray(loaded) || !loaded.every((name) => deferred.includes(name)))
            throw new Error('invalid tool selection');
          const added = start.tools.filter(
            (name) => loaded.includes(name) && !tools.some((tool) => tool.name === name),
          );
          tools = [...tools, ...added.map(makeTool)];
          if (agent) agent.state.tools = tools;
          return corralToolResultContent(selector.name, { loaded });
        },
      });
    }

    let forceCompaction = false;
    // A compaction completed for the request being prepared.
    let rebased = false;
    let preparedMessages: AgentContext['messages'] = [];
    // The flight of the latest response; set when an interrupt cut it.
    let latest: Flight | null = null;
    let cutFlight: Flight | null = null;
    let automaticCompactions = 0;
    // One message per directive: no directive's text follows another's attachment body.
    const withDirectives = (context: AgentContext, skip?: Set<string>): AgentContext => {
      const present = JSON.stringify(context.messages);
      const missing = [...directives.values()].filter(
        (d) =>
          !skip?.has(d.directiveId) &&
          !present.includes(JSON.stringify(directiveText(d)).slice(1, -1)),
      );
      if (!missing.length) return context;
      return {
        ...context,
        messages: [
          ...context.messages,
          ...missing.map((d) => ({
            role: 'user' as const,
            content: directiveText(d),
            timestamp: Date.now(),
          })),
        ],
      };
    };
    const prepareRequest = async (context: AgentContext, retryIndex = 0) => {
      try {
        return await prepareFixed(context, retryIndex);
      } finally {
        unrecorded = false;
      }
    };
    const prepareFixed = async (context: AgentContext, retryIndex: number) => {
      if (!retryIndex) {
        logicalRequestId = `request_${++logicalRequests}`;
        requiredAnswers = answerAttachments.take();
      }
      let preparedContext = withRequiredAnswerAttachments(context, requiredAnswers);
      const prepare = async () => {
        unrecorded = true;
        const state = await call({ type: 'get_protected_context' });
        if (state.type !== 'protected_context') throw new Error('protected context refused');
        if (state.value) {
          const protectedState = withProtectedContext(preparedContext, state.value);
          preparedContext = protectedState.context;
          protectedSections = [
            ...protectedSections.filter((section) => section.name !== 'corral_state'),
            protectedState.section,
          ];
        }
        preparedContext = withDirectives(preparedContext);
        const placed = new Set(directives.keys());
        const saved = await call({
          type: 'checkpoint_context',
          ...checkpointContext(preparedContext, 'pi-core'),
        });
        if (saved.type !== 'runtime_checkpoint') throw new Error('runtime checkpoint refused');
        const restoredHistory = sessionHistory.restore(
          normalizeContext({ messages: preparedContext.messages as Message[] }),
        );
        preparedContext = pruneToolResults({
          ...preparedContext,
          messages: restoredHistory.messages,
        });
        const budget = contextBudgetLimitsFor(model);
        const hardLimit =
          model.contextWindow - (start.compaction?.reserveTokens ?? budget.requestHeadroom);
        const commandId = pendingCompaction;
        pendingCompaction = null;
        const threshold = automaticCompactionThresholdFor({ hardLimit });
        const sourceContext = normalizeContext({ messages: preparedContext.messages as Message[] });
        const historyPlan = sessionHistory.plan(sourceContext, hardLimit);
        let inputTokens = meter.measure(preparedContext, model).tokens;
        if (
          !commandId &&
          !forceCompaction &&
          inputTokens > threshold &&
          getCurrentTools(preparedContext.messages).some((tool) => tool.name === 'report_claims')
        ) {
          const withoutClaimTool = {
            ...preparedContext,
            ...(preparedContext.tools
              ? { tools: preparedContext.tools.filter((tool) => tool.name !== 'report_claims') }
              : {}),
            messages: preparedContext.messages.map((message) =>
              message.role === 'system' && message.toolsAdded
                ? {
                    ...message,
                    toolsAdded: message.toolsAdded.filter((tool) => tool.name !== 'report_claims'),
                  }
                : message,
            ),
          };
          const withoutClaimToolTokens = meter.measure(withoutClaimTool, model).tokens;
          if (withoutClaimToolTokens <= threshold) {
            preparedContext = withoutClaimTool;
            inputTokens = withoutClaimToolTokens;
          }
        }
        const beforeHash = createHash('sha256')
          .update(canonicalJson(JSON.parse(JSON.stringify(preparedContext.messages))))
          .digest('hex');
        const summaryCalls: string[] = [];
        // A manual compaction names its command; an automatic one gets a deterministic id.
        let owner: { commandId: string; trigger?: 'automatic' } | null = commandId
          ? { commandId }
          : null;
        if (owner)
          await call({
            type: 'compaction_report',
            report: { ...owner, phase: 'started', beforeHash, modelCallIds: [] },
          });
        try {
          if (owner || forceCompaction || historyPlan || inputTokens > threshold) {
            if (!owner) {
              owner = {
                commandId: `compaction.${++automaticCompactions}.${start.executionId}`,
                trigger: 'automatic',
              };
              await call({
                type: 'compaction_report',
                report: { ...owner, phase: 'started', beforeHash, modelCallIds: [] },
              });
            }
            const region = historyPlan
              ? null
              : selectCompactableRange(
                  preparedContext.messages,
                  forceCompaction
                    ? 0
                    : (start.compaction?.keepRecentTokens ?? budget.keepRecentTokens),
                );
            forceCompaction = false;
            if (!region && !historyPlan)
              throw new Error('context cannot fit without dropping required input');
            const complete = (summary: Context) => {
              const summaryRequestId = `request_${++logicalRequests}`;
              return managedRetryStream({
                model,
                signal: cancellation.signal,
                open: async (retryIndex, attemptSignal) => {
                  const record = requestRecord(
                    summary,
                    'compaction',
                    'pi-core',
                    [],
                    protectedSections,
                  );
                  const grant = await call({
                    type: 'prepare_request',
                    logicalRequestId: summaryRequestId,
                    retryIndex,
                    record,
                  });
                  if (grant.type !== 'permit' || cancelled) throw new Error('compaction refused');
                  summaryCalls.push(grant.modelCallId);
                  try {
                    return accountModelStream(
                      await sendRequest(grant, model, summary, { signal: attemptSignal }, false),
                      (response) => {
                        port.send({
                          type: 'observe',
                          ...head,
                          modelCallId: grant.modelCallId,
                          text: textOf(response),
                          ...normalizeUsage(response),
                          ...(unfinished(response) ? { failed: true } : {}),
                        });
                      },
                    );
                  } catch (error) {
                    port.send({
                      type: 'observe',
                      ...head,
                      modelCallId: grant.modelCallId,
                      text: '',
                      usage: {
                        inputTokens: null,
                        outputTokens: null,
                        cachedInputTokens: null,
                        reasoningTokens: null,
                      },
                      rawUsage: null,
                      failed: true,
                    });
                    throw error;
                  }
                },
              }).result();
            };
            const compacted = historyPlan
              ? await sessionHistory.compact(sourceContext, historyPlan, complete, Date.now)
              : await summarizeRegion(
                  sourceContext,
                  region!,
                  complete,
                  Date.now,
                  sessionHistory.readPointers(hardLimit),
                );
            const currentState = await call({ type: 'get_protected_context' });
            if (currentState.type !== 'protected_context')
              throw new Error('protected context refused');
            if (currentState.value?.hash !== state.value?.hash) {
              await call({
                type: 'compaction_report',
                report: {
                  ...owner,
                  phase: 'failed',
                  beforeHash,
                  afterHash: beforeHash,
                  modelCallIds: summaryCalls,
                },
              });
              return { type: 'reprepare' as const, directives: [] };
            }
            let restored = withRequiredAnswerAttachments(
              withRequiredImages(compacted.context, start.images),
              requiredAnswers,
            );
            if (state.value) restored = withProtectedContext(restored, state.value).context;
            if (meter.measure(restored, model).tokens >= hardLimit)
              throw new Error('compacted context still exceeds model capacity');
            preparedContext = { ...preparedContext, messages: restored.messages };
            const checkpoint =
              historyPlan && typeof compacted.summary !== 'string' ? compacted.summary : undefined;
            const confirmation = await call({
              type: 'compaction_report',
              ...(checkpoint ? { summary: checkpoint } : {}),
              report: {
                ...owner,
                phase: 'completed',
                beforeHash,
                afterHash: createHash('sha256')
                  .update(canonicalJson(JSON.parse(JSON.stringify(preparedContext.messages))))
                  .digest('hex'),
                modelCallIds: summaryCalls,
              },
            });
            if (confirmation.type !== 'ack') throw new Error('compaction report refused');
            if (checkpoint) sessionHistory.accept(checkpoint);
            rebased = true;
          }
        } catch (error) {
          if (!owner) throw error;
          if (!cancelled)
            await call({
              type: 'compaction_report',
              report: {
                ...owner,
                phase: 'failed',
                beforeHash,
                afterHash: beforeHash,
                modelCallIds: summaryCalls,
              },
            });
          // Only a manual compaction's failure leaves the request to go on uncompacted.
          if (owner.trigger === 'automatic')
            throw historyPlan && !cancelled ? sessionHistory.refuse() : error;
        }
        // Directives that arrived during preparation (a summary call, say) still go in now.
        preparedContext = withDirectives(preparedContext, placed);
        lastPrepared = normalizeContext({ messages: preparedContext.messages as Message[] });
        measuredContext = inspectContext(preparedContext);
        directivesInPrepared = new Set(directives.keys());
        return call({
          type: 'prepare_request',
          logicalRequestId,
          retryIndex,
          ...(getCurrentTools(preparedContext.messages).some(
            (tool) => tool.name === 'report_claims',
          )
            ? { claimReportOffered: true }
            : {}),
          presentQuestionIds: presentQuestionIds(
            protectedSections.find((section) => section.name === 'corral_state')?.text,
          ),
          record: requestRecord(
            preparedContext,
            retryIndex ? 'retry' : 'turn',
            'pi-core',
            [...directives.values()].map((d) => ({
              directiveId: d.directiveId,
              text: directiveText(d),
            })),
            protectedSections,
            { usage: measuredContext.usage },
          ),
        });
      };
      let reply = await prepare();
      for (let retries = 0; reply.type === 'reprepare' && retries < 2; retries++) {
        for (const directive of reply.directives) directives.set(directive.directiveId, directive);
        reply = await prepare();
      }
      unrecorded = false;
      if (reply.type !== 'permit' || cancelled) {
        // A refused request was never made: its empty failure is neither observed nor a failed request.
        if (review) permit = null;
        throw new Error('the request was refused');
      }
      // Every permitted request of the review counts, a retry too, as the Coordinator counts it.
      if (review) review.requests += 1;
      permit = {
        modelCallId: reply.modelCallId,
        apiKey: reply.apiKey,
        maxOutputTokens: reply.maxOutputTokens,
        sessionId: reply.sessionId,
        cacheRetention: reply.cacheRetention,
        ...(reply.reasoning ? { reasoning: reply.reasoning } : {}),
      };
      text = textOfCall(reply.modelCallId);
      // Older hosts may deliver a directive only with the permit (compatibility path).
      const present = JSON.stringify(preparedContext.messages);
      const missing = reply.directives.filter(
        (d) => !present.includes(JSON.stringify(directiveText(d)).slice(1, -1)),
      );
      for (const directive of reply.directives) directives.set(directive.directiveId, directive);
      if (missing.length)
        preparedContext = {
          ...preparedContext,
          messages: [
            ...preparedContext.messages,
            ...missing.map((d) => ({
              role: 'user' as const,
              content: directiveText(d),
              timestamp: Date.now(),
            })),
          ],
        };
      // Exactly the questions the routing input held; the host left out those already present.
      const parentQuestions = reply.parentQuestions ?? [];
      if (parentQuestions.length)
        preparedContext = {
          ...preparedContext,
          messages: [
            ...preparedContext.messages,
            {
              role: 'user',
              content: parentQuestionsText(parentQuestions),
              timestamp: Date.now(),
            },
          ],
        };
      preparedMessages = [...preparedContext.messages];
      // An advisor's conversation goes on from review to review, so a compaction is where it now
      // stands: the next review starts from the compacted context, and a later summary builds on
      // this one (features/advisor.md, 계약). The response and its tool results follow it.
      if (advisor && rebased && agent) agent.state.messages = [...preparedMessages];
      rebased = false;
      return preparedContext === context ? undefined : { context: preparedContext };
    };

    function sendRequest(
      active: ModelPermit,
      m: Model<string>,
      context: Context,
      options?: SimpleStreamOptions,
      checkUserSources = true,
    ): ReturnType<StreamFn> {
      sessionHistory.assertFits(context, !checkUserSources);
      const measured = inspectContext(context);
      const answers = checkUserSources ? requiredAnswers : [];
      if (checkUserSources) lastPrepared = context;
      const delivery = modelDispatch(
        m,
        options?.signal,
        () => port.send({ type: 'request_dispatched', ...head, modelCallId: active.modelCallId }),
        (reason) =>
          port.send({
            type: 'request_not_dispatched',
            ...head,
            modelCallId: active.modelCallId,
            reason,
          }),
      );
      let recordUnfencedSent: (() => Promise<void>) | null = null;
      let unfencedSent: Promise<void> | null = null;
      const flushUnfencedSent = async () => {
        if (!unfencedSent) {
          const sendSent = recordUnfencedSent;
          if (!sendSent) return;
          recordUnfencedSent = null;
          unfencedSent = sendSent().catch(() => undefined);
        }
        await unfencedSent;
      };
      const chosen = reasoningRequest(m, options, active?.reasoning);
      const outputCap = active
        ? requestOutputCap(
            chosen.model,
            Math.min(active.maxOutputTokens, sessionHistory.summaryOutputLimit ?? Infinity),
          )
        : undefined;
      const stream = deps.streamFn(chosen.model, normalizeContext(context), {
        ...chosen.options,
        maxRetries: 0,
        sessionId: active?.sessionId ?? options?.sessionId,
        cacheRetention: active?.cacheRetention ?? options?.cacheRetention,
        ...delivery.options,
        ...(keyOf(active.apiKey) ? { apiKey: keyOf(active.apiKey) } : {}),
        ...(outputCap ? { maxTokens: outputCap } : {}),
        onResponse: async (response, responseModel) => {
          const flushed = Promise.all([delivery.started(), flushUnfencedSent()]);
          await options?.onResponse?.(response, responseModel);
          await flushed;
        },
        onPayload: (payload, payloadModel) =>
          delivery.validate(async () => {
            const actual = (await options?.onPayload?.(payload, payloadModel)) ?? payload;
            const json = JSON.parse(JSON.stringify(actual)) as unknown;
            const serialized = canonicalJson(json);
            assertProtectedPayload(actual, protectedSections, serialized);
            if (checkUserSources) {
              assertImagePayload(actual, start.images);
              assertAnswerAttachmentPayload(
                m.api === 'bedrock-converse-stream' ? actual : json,
                answers,
                m.api,
              );
            }
            const wire = verifyReasoningWire(
              m,
              actual,
              active?.reasoning,
              outputCap,
              start.model.auth,
            );
            if (active) {
              const contextUsage = reconcileContextUsage(
                measured.usage,
                measured.probes,
                serialized,
              );
              const reply = await call({
                type: 'request_record',
                modelCallId: active.modelCallId,
                payloadHash: createHash('sha256').update(serialized).digest('hex'),
                payloadBytes: Buffer.byteLength(serialized),
                skills: [],
                ...(contextUsage ? { contextUsage } : {}),
                ...(wire ? { reasoning: wire } : {}),
              });
              if (reply.type !== 'ack' || cancelled || options?.signal?.aborted)
                throw new Error('provider payload refused');
              const attachments = attachmentEvidence(
                [
                  ...start.inputs.map((input) => input.text),
                  ...[...directives.values()].map((directive) => directive.text),
                ],
                serialized,
              );
              const recordSent = attachments
                ? () =>
                    call({
                      type: 'request_attachments',
                      modelCallId: active.modelCallId,
                      attachments,
                    })
                : null;
              recordUnfencedSent = recordSent ? () => recordSent().then(() => undefined) : null;
            }
            return actual;
          }, flushUnfencedSent),
      });
      const out = createAssistantMessageEventStream();
      void (async () => {
        try {
          const inner = await stream;
          for await (const event of inner) {
            await delivery.event(event);
            if (!delivery.fence && event.type !== 'error') await flushUnfencedSent();
            else if (unfencedSent) await unfencedSent;
            out.push(event);
          }
          out.end(await inner.result());
        } catch (error) {
          await delivery.failure();
          if (unfencedSent) await unfencedSent;
          const aborted = cancelled || Boolean(options?.signal?.aborted);
          const message: AssistantMessage = {
            role: 'assistant',
            content: [],
            api: chosen.model.api,
            provider: chosen.model.provider,
            model: chosen.model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: aborted ? 'aborted' : 'error',
            errorMessage: error instanceof Error ? error.message : String(error),
            timestamp: Date.now(),
          };
          out.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: message });
          out.end(message);
        }
      })();
      return out;
    }

    agent = new Agent({
      initialState: {
        model,
        systemPrompt: systemPrompt(start),
        tools,
        messages: [
          ...conversationMessages(start.conversation),
          ...resumedMessages(start.resumeContext, Boolean(start.meeting)),
        ],
      },
      // Each request carries the token and output cap from its own permit.
      streamFn: (m, context, options) => {
        let current = context;
        // An interrupt cuts this response only; the run's own signal still cancels everything.
        const flight: Flight = {
          abort: new AbortController(),
          directiveIds: directivesInPrepared,
          messages: preparedMessages,
          cut: false,
        };
        inFlight = flight;
        latest = flight;
        const signal = AbortSignal.any([
          options?.signal ?? cancellation.signal,
          flight.abort.signal,
        ]);
        const stream = managedRetryStream({
          model: m,
          watchLoops: !advisor,
          // A cut response is never retried: the abort is ours, not a transient failure.
          signal,
          onContextOverflow: () => {
            forceCompaction = true;
            return true;
          },
          beforeRetry: (message) => {
            if (review) review.lastFailed = true;
            if (permit)
              port.send({
                type: 'observe',
                ...head,
                modelCallId: permit.modelCallId,
                text: textOf(message),
                ...normalizeUsage(message),
                failed: true,
              });
          },
          open: async (attempt, attemptSignal) => {
            if (attempt) {
              const next = await prepareRequest({ messages: current.messages, tools }, attempt);
              if (next)
                current = normalizeContext({ messages: next.context.messages as Message[] });
            }
            if (!permit) throw new Error('request has no permit');
            flight.directiveIds = directivesInPrepared;
            flight.messages = preparedMessages;
            return await sendRequest(permit, m, current, { ...options, signal: attemptSignal });
          },
        });
        // The mark stays with this request, whichever permit its last attempt got.
        flight.abort.signal.addEventListener('abort', () => {
          flight.cut = true;
        });
        void stream.result().finally(() => {
          if (inFlight === flight) inFlight = null;
        });
        return stream;
      },
      getApiKey: () => keyOf(permit?.apiKey),
      toolExecution: 'sequential',
      prepareNextTurnWithContext: ({ context }) =>
        deferred.length ? { context: { ...context, tools } } : undefined,
      finishTurn: () =>
        completionAccepted || (review && (review.ended || review.requests >= review.maxRequests))
          ? { action: 'end' }
          : undefined,
      prepareRequest: ({ context }) => prepareRequest(context),
      beforeToolCall: async ({ toolCall }) => {
        const raw =
          toolCall.name === 'advise' ? adviseArguments(toolCall.arguments) : toolCall.arguments;
        const given = { ...((raw ?? {}) as Record<string, unknown>) };
        const declared = intentTools.has(toolCall.name);
        const { i: said, ...stripped } = given;
        const args = declared ? stripped : given;
        if (declared && toolCall.arguments && 'i' in toolCall.arguments)
          delete (toolCall.arguments as Record<string, unknown>).i;
        const intent =
          declared && typeof said === 'string' && said.trim() ? said.slice(0, 2000) : undefined;
        // Only the omitted legacy ID defaults to the assigned question. Explicit
        // child IDs remain subject to the Coordinator's current-execution check.
        if (
          toolCall.name === 'reply' &&
          start.assignment.kind === 'question' &&
          args.questionId === undefined
        ) {
          args.questionId = start.assignment.questionId;
        }
        const reply = await call({
          type: 'authorize_tool',
          name: toolCall.name,
          args,
          ...(intent ? { intent } : {}),
        });
        if (reply.type !== 'tool_authorization' || !reply.ok) {
          return {
            block: true,
            reason: reply.type === 'tool_authorization' ? (reply.reason ?? 'refused') : 'refused',
          };
        }
        authorized.set(toolCall.id, reply.toolCallId);
        return undefined;
      },
    });

    agent.subscribe(async (event) => {
      if (!permit) return;
      if (event.type === 'tool_execution_start' && !cancelled) {
        const proposal = unavailableMcpProposal(event.toolName);
        if (proposal) await call(proposal);
      }
      if (event.type === 'message_update') text?.event(event.assistantMessageEvent);
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        const message = event.message as AssistantMessage;
        text?.end(!unfinished(message));
        if (lastPrepared) meter.observe(lastPrepared, model, message);
        attemptedTools ||= message.content.some(
          (part) =>
            part.type === 'toolCall' &&
            !(
              start.meeting &&
              (start.tools.some((name) => name === part.name) ||
                (part.name === 'load_tools' && deferred.length > 0))
            ),
        );
        const finalReply = start.role.answer === 'final_reply';
        const hasText = Boolean(textOf(message).trim());
        finalTextModelCallId =
          message.stopReason === 'stop' && (finalReply || !attemptedTools)
            ? hasText
              ? permit.modelCallId
              : finalReply && !message.content.some((part) => part.type === 'toolCall')
                ? claimReplyModelCallId
                : undefined
            : undefined;
        claimReplyModelCallId =
          finalReply && isClaimReportReply(message) ? permit.modelCallId : undefined;
        const { usage, rawUsage } = normalizeUsage(message);
        const cut =
          latest?.cut === true &&
          (message.stopReason === 'aborted' || message.stopReason === 'error');
        port.send({
          type: 'observe',
          ...head,
          modelCallId: permit.modelCallId,
          text: textOf(message),
          usage,
          rawUsage,
          ...(cut ? { interrupted: true } : unfinished(message) ? { failed: true } : {}),
        });
        if (review && !cut) review.lastFailed = unfinished(message);
        cutFlight = cut ? latest : null;
        // A response that ended on its own was not cut, whatever the abort asked.
        if (latest && !cut) latest.cut = false;
      }
    });

    const takeCut = (): Flight | null => {
      const flight = cutFlight;
      cutFlight = null;
      return flight;
    };
    const lastAssistant = () =>
      [...(agent?.state.messages ?? [])]
        .reverse()
        .find((m): m is AssistantMessage => m.role === 'assistant');
    const runner = agent;
    const turn = async (prompt: string, images?: StartFrame['images']) => {
      await runner.prompt(
        prompt,
        images?.map((image) => ({ type: 'image', data: image.data, mimeType: image.mime })),
      );
      // A response cut by an interrupt does not end the execution: the agent goes on from the
      // context the cut request actually sent (compaction, delivered directives and state
      // included), then the cut response, then every directive that request did not carry,
      // in arrival order, so the interrupt is the last. A cancel, even after the cut, still
      // ends it.
      for (let flight = takeCut(); !cancelled && flight; flight = takeCut()) {
        const cutResponse = lastAssistant();
        const base = cutResponse ? [...flight.messages, cutResponse] : [...flight.messages];
        const present = JSON.stringify(base);
        const absent = (d: DeliveredDirective) =>
          !present.includes(JSON.stringify(directiveText(d)).slice(1, -1));
        const interrupted = [...interrupting.values()].some(absent);
        interrupting.clear();
        if (!interrupted) break;
        const leading = [...directives.values()].filter(absent);
        runner.state.messages = base;
        // One message per directive, as the request preparation would add them.
        await runner.prompt(
          leading.map((d) => ({
            role: 'user' as const,
            content: directiveText(d),
            timestamp: Date.now(),
          })),
        );
      }
    };

    if (advisor) {
      await reviews();
      return;
    }
    try {
      await turn(userPrompt(start), start.images);
    } catch (error) {
      settle(cancelled ? 'cancelled' : 'failed', String(error));
      return;
    }
    const last = lastAssistant();
    if (!cancelled && !completionAccepted && last?.stopReason === 'stop' && lastPrepared)
      await call({
        type: 'checkpoint_context',
        ...checkpointContext({ messages: [...lastPrepared.messages, last] }, 'pi-core'),
      });
    if (pendingCompaction && !cancelled)
      await call({
        type: 'compaction_report',
        report: { commandId: pendingCompaction, phase: 'skipped', modelCallIds: [] },
      });
    if (cancelled || last?.stopReason === 'aborted') settle('cancelled');
    else if (last?.stopReason === 'error') settle('failed', last.errorMessage ?? 'model error');
    else settle('succeeded', undefined, finalTextModelCallId);

    /**
     * An advisor's life (features/advisor.md): one review at a time from the host, one turn on its
     * text within its request cap, the conversation kept from review to review, until the host
     * says there is nothing more to review. It submits nothing.
     */
    async function reviews() {
      for (;;) {
        const next = await call({ type: 'next_review' });
        if (cancelled) return settle('cancelled');
        if (next.type !== 'review') return settle('failed', 'the next review was refused');
        if (!next.review) break;
        review = {
          reviewId: next.review.reviewId,
          maxRequests: next.review.maxRequests,
          requests: 0,
          ended: false,
          lastFailed: false,
        };
        try {
          await turn(next.review.text);
        } catch (error) {
          return settle(cancelled ? 'cancelled' : 'failed', String(error));
        }
        if (cancelled) return settle('cancelled');
        const { ended, lastFailed } = review;
        review = null;
        const last = lastAssistant();
        // Its last permitted request ended in an error: the advisor has failed, even when the cap
        // left no retry (features/advisor.md). What the frames' order was does not matter.
        if (lastFailed) return settle('failed', last?.errorMessage ?? 'model error');
        if (ended) {
          // A request refused for the ended review leaves an empty failure; it is not kept.
          if (
            runner.state.messages.at(-1) === last &&
            last &&
            unfinished(last) &&
            !last.content.some(
              (part) => part.type === 'toolCall' || (part.type === 'text' && part.text),
            )
          )
            runner.state.messages = runner.state.messages.slice(0, -1);
        } else if (last?.stopReason === 'error')
          return settle('failed', last.errorMessage ?? 'model error');
      }
      if (pendingCompaction && !cancelled)
        await call({
          type: 'compaction_report',
          report: { commandId: pendingCompaction, phase: 'skipped', modelCallIds: [] },
        });
      settle(cancelled ? 'cancelled' : 'succeeded');
    }
  }
}

const INTENT = { type: 'string', description: 'Why this call, in a few words.' } as const;

const INTENT_MIN_WINDOW = 32_000;

function withIntent<T>(name: string, parameters: T, wrapped: Set<string>): T {
  const schema = parameters as { type?: unknown; properties?: Record<string, unknown> };
  if (schema?.type !== 'object' || !schema.properties || 'i' in schema.properties)
    return parameters;
  wrapped.add(name);
  return { ...schema, properties: { ...schema.properties, i: INTENT } } as T;
}
