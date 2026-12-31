import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  canonicalJson,
  type DeliveredDirective,
  deferredMcpNames,
  deferredPiTools,
  EditTextResult,
  HarnessCommand,
  type HarnessReport,
  isReportTool,
  MCP_SEARCH_SOURCE,
  type ModelRequestRecord,
  reportToolOffers,
  type ToolDescriptor,
  usesOnDemandTools,
} from '@corral/contracts';
import {
  supportsFixedToolDeclarations,
  toolDeclarationPolicy,
  withFixedToolDeclarations,
} from '@corral/pi-runtime-port';
import {
  automaticCompactionThresholdFor,
  contextBudgetLimitsFor,
} from '@corral/pi-runtime-port/budget';
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type Context,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type JsonObject,
  type Model,
  normalizeContext,
  type SimpleStreamOptions,
  type Tool,
  validateToolArguments,
} from '@earendil-works/pi-ai';
import {
  type AgentSession,
  convertToLlm,
  createAgentSession,
  createCodemodeExtension,
  createEditToolDefinition,
  createReadToolDefinition,
  createSyntheticSourceInfo,
  createWriteToolDefinition,
  DefaultResourceLoader,
  type Extension,
  formatSkillsForPrompt,
  ModelRuntime,
  type ReadToolInput,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
  type WriteToolInput,
} from '@earendil-works/pi-coding-agent';
import { attachmentEvidence } from './attachment-evidence.ts';
import type { Channel } from './channel.ts';
import { extensionUi } from './extension-ui.ts';
import { lockResources } from './locked-resources.ts';
import { mcpCatalog, mcpDiscovery, mcpExtension } from './mcp.ts';
import { modelDispatch } from './model-dispatch.ts';
import { PayloadAccounting } from './payload-accounting.ts';
import { ContextMeter, selectCompactableRange, summarizeRegion } from './ported/dsh/context.ts';
import { presentQuestionIds } from './present-questions.ts';
import {
  SDK_PROTOCOL_VERSION,
  SdkHostFrame,
  type SdkStartFrame,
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
  inspectRequest,
  projectSummaries,
  requestRecord,
  resumedMessages,
  windowSummaryMessage,
  withProtectedContext,
  withRequiredAnswerAttachments,
  withRequiredImages,
} from './request-record.ts';
import { managedRetryStream, streamedText } from './request-retry.ts';
import { SessionHistory } from './session-history.ts';
import { sessionSkillIndex, visibleDescription } from './session-skill-index.ts';
import { brokerParameters, describeTool } from './static-tools.ts';
import {
  type AnswerAttachmentContent,
  corralToolResultContent,
  createAnswerAttachmentDelivery,
} from './tool-result-content.ts';
import { normalizeUsage } from './usage.ts';
import type { WorkerDeps } from './worker.ts';
import {
  hasResourcePathParameters,
  isClaimReportReply,
  isPlainStop,
  parametersOf,
  parentQuestionsText,
  promptSections,
  sdkDirectiveText,
  sessionAssignment,
  settledFailure,
  systemPrompt,
  textOf,
  toolDescription,
  toolIntents,
  toolSelector,
  unfinished,
} from './worker-tools.ts';

export interface SdkWorkerDeps extends WorkerDeps {
  /** Private execution directory; the process launcher also isolates HOME and jiti here. */
  directory: string;
  workerLeaseDirectory?: string;
  now(): number;
}
type Reply = Exclude<
  SdkHostFrame,
  { type: 'start' | 'cancel' | 'directive' | 'interrupt' | 'compact' }
>;
const hashOf = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const cleanJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const directiveText = (d: DeliveredDirective) => sdkDirectiveText(d);

/** One explicit SDK session. Pi's session state never commits Corral domain state. */
export function runSdkWorker(port: Channel, deps: SdkWorkerDeps): void {
  let executionId: string | null = null;
  let session: AgentSession | undefined;
  let cancelled = false;
  const cancellation = new AbortController();
  let nextRequest = 0;
  let logicalRequests = 0;
  const waiting = new Map<string, (reply: Reply) => void>();
  const directives = new Map<string, DeliveredDirective>();
  const deferredSteers = new Map<string, DeliveredDirective>();
  let preparingRequest = false;
  let pendingCompaction: string | null = null;
  // The turn response in flight and the directives its request carries. Extension and
  // compaction requests are never cut, and none is in flight while a tool runs.
  // `ended` is how the observe frame of its latest attempt reported the response.
  type Verdict = 'cut' | 'failed' | 'whole';
  type TurnFlight = {
    abort: AbortController;
    directiveIds: Set<string>;
    cut: boolean;
    ended?: Verdict;
  };
  let turnFlight: TurnFlight | null = null;
  // The mark stays with the request, whichever permit its last attempt got.
  const wasCut = (flight: TurnFlight | null, answer: Pick<AssistantMessage, 'stopReason'>) =>
    flight?.cut === true && (answer.stopReason === 'aborted' || answer.stopReason === 'error');
  const verdictOf = (
    flight: TurnFlight | null,
    answer: Pick<AssistantMessage, 'stopReason'>,
  ): Verdict => (wasCut(flight, answer) ? 'cut' : unfinished(answer) ? 'failed' : 'whole');
  const steerFailed = () => {
    cancelled = true;
    cancellation.abort();
    void session?.abort();
  };
  // Set once a turn ended in an error or abort without a cut, or a request could not be
  // prepared: the execution fails, and no waiting directive or manual compaction may start
  // another turn (steering §2).
  let endedUnfinished = false;
  const endUnfinished = () => {
    endedUnfinished = true;
    session?.clearQueue();
  };
  const steer = async (directive: DeliveredDirective) => {
    if (endedUnfinished) return;
    try {
      await session?.steer(directiveText(directive));
    } catch {
      steerFailed();
      return;
    }
    // Pi queues a steer asynchronously: one begun before the failure was known lands after
    // the queue was cleared, so it is cleared again.
    if (endedUnfinished) session?.clearQueue();
  };
  port.onFrame((raw) => {
    const parsed = SdkHostFrame.safeParse(raw);
    if (!parsed.success) {
      port.kill();
      return;
    }
    const frame = parsed.data;
    if (frame.type === 'start') {
      if (executionId !== null || !('harness' in frame)) {
        port.kill();
        return;
      }
      executionId = frame.executionId;
      void execute(frame);
      return;
    }
    if (frame.executionId !== executionId) {
      port.kill();
      return;
    }
    if (frame.type === 'cancel') {
      cancelled = true;
      cancellation.abort();
      for (const [requestId, resolveReply] of waiting)
        resolveReply({
          type: 'refused',
          protocolVersion: SDK_PROTOCOL_VERSION,
          executionId,
          requestId,
          reason: 'cancelled',
        });
      waiting.clear();
      void session?.abort();
    } else if (frame.type === 'compact') {
      if (!cancelled && !pendingCompaction) pendingCompaction = frame.commandId;
    } else if (frame.type === 'directive' || frame.type === 'interrupt') {
      if (cancelled) return;
      const known = directives.has(frame.directiveId);
      if (known && frame.type === 'directive') return;
      directives.set(frame.directiveId, frame);
      const flight = turnFlight;
      if (
        frame.type === 'interrupt' &&
        flight &&
        !preparingRequest &&
        session?.isStreaming &&
        !flight.directiveIds.has(frame.directiveId)
      ) {
        // Steered first, so Pi goes on with the directive once the cut response has ended.
        void (known ? Promise.resolve() : steer(frame)).then(() => {
          if (!cancelled) flight.abort.abort();
        });
        return;
      }
      if (!known && session?.isStreaming) {
        if (preparingRequest) deferredSteers.set(frame.directiveId, frame);
        else void steer(frame);
      }
    } else if ('requestId' in frame) {
      waiting.get(frame.requestId)?.(frame);
      waiting.delete(frame.requestId);
    }
  });
  port.send({ type: 'ready', protocolVersion: SDK_PROTOCOL_VERSION });

  async function execute(start: SdkStartFrame) {
    const head = { protocolVersion: SDK_PROTOCOL_VERSION, executionId: start.executionId };
    const send = (frame: Record<string, unknown>) => port.send({ ...frame, ...head });
    const call = (frame: Record<string, unknown>): Promise<Reply> => {
      if (cancelled) return Promise.reject(new Error('cancelled'));
      return new Promise((resolveReply) => {
        const requestId = `req_${++nextRequest}`;
        waiting.set(requestId, resolveReply);
        send({ ...frame, requestId });
      });
    };
    const ack = async (frame: Record<string, unknown>) => {
      if ((await call(frame)).type !== 'ack') throw new Error('host refused');
    };
    let completionAccepted = false;
    let finalReplyModelCallId: string | undefined;
    let delegationWaitCallId: string | undefined;
    let claimReplyModelCallId: string | undefined;
    let compactionCalls: string[] | null = null;
    const sessionHistory = new SessionHistory(start.conversation);
    let notifications = Promise.resolve();
    let reported = false;
    let requiredExtensionFailed = false;
    let registryUpdates = Promise.resolve();
    let registryRevision = 1;
    let reportedRegistryHash = '';
    const codemodeExits = new Map<string, Promise<void>[]>();
    let shuttingDown: Promise<unknown> | undefined;
    const shutdown = () =>
      (shuttingDown ??= session
        ? session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' })
        : Promise.resolve());
    let failureCode: Extract<HarnessReport, { ok: false }>['code'] = 'sdk_start_failed';
    try {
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
      if (!model) throw new Error('model unavailable');
      assertReasoningCapabilities(model, start.reasoningCapabilities);
      failureCode = 'policy_denied';
      if (
        start.harness.policy === 'strict' &&
        (start.resources.extensions.length ||
          start.resources.mcp?.length ||
          start.harness.allowedTools.includes('codemode'))
      )
        throw new Error('native extensions need trust');
      for (const resource of start.resources.extensions) {
        if (
          !start.harness.resources.some((r) => r.kind === 'extension' && r.hash === resource.hash)
        )
          throw new Error('unbound extension');
      }
      failureCode = 'resource_invalid';
      start = {
        ...start,
        resources: lockResources(start.resources, start.harness, deps.directory),
      };
      for (const resource of start.harness.resources.filter((r) => r.required)) {
        if (
          resource.kind === 'extension' &&
          !start.resources.extensions.some((e) => e.hash === resource.hash)
        )
          throw new Error('missing extension');
        if (
          resource.kind === 'skill' &&
          !start.resources.skills.some(
            (s) =>
              s.hash === resource.hash && (resource.skillMode !== 'mandatory' || s.content.trim()),
          )
        )
          throw new Error('missing skill');
      }
      const directory = deps.directory;
      const agentDir = join(directory, 'agent');
      const cwd = start.resources.cwd ?? join(directory, 'work');
      if (
        start.resources.mcp?.some(
          ({ server }) => !start.harness.projectTools?.mcpServerIds?.includes(server.id),
        )
      )
        throw new Error('unselected MCP server');
      mkdirSync(agentDir, { recursive: true });
      mkdirSync(cwd, { recursive: true });
      const runtime = await ModelRuntime.create({
        authPath: join(directory, 'auth.json'),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      const deferred = deferredPiTools(start);
      const deferredMcp = deferredMcpNames(
        start.harness.allowedTools,
        (start.resources.mcp ?? [])
          .filter(({ server }) => server.exposure === 'direct')
          .map(({ server }) => server.id),
        usesOnDemandTools(start),
      );
      const toolAllowed = (name: string) =>
        (name === 'load_tools' && deferred.length > 0) ||
        (name === 'tool_search' && deferredMcp.size > 0) ||
        start.harness.allowedTools.includes(name) ||
        (isReportTool(name) && start.tools.includes(name));
      let purpose: ModelRequestRecord['purpose'] = 'turn';
      let nativeDepth = 0;
      const skillBodies = new Map(
        start.resources.skills
          .filter((skill) => skill.content.trim())
          .map((skill) => [
            skill.name,
            { name: skill.name, resourceHash: skill.hash, text: skill.content },
          ]),
      );
      let requests: Promise<void> = Promise.resolve();
      const meter = new ContextMeter();
      const accounting = new PayloadAccounting();
      let lastPrepared: Context | undefined;
      let automaticCompactions = 0;
      let compactSessionContext:
        | ((context: Context, signal: AbortSignal, force?: boolean) => Promise<Context>)
        | undefined;
      const proxyMessage = (message: AssistantMessage): AssistantMessage => ({
        ...message,
        api: 'corral-proxy',
        provider: 'corral',
        model: model.id,
      });
      const proxyEvent = (event: AssistantMessageEvent): AssistantMessageEvent => {
        if ('partial' in event) return { ...event, partial: proxyMessage(event.partial) };
        if (event.type === 'done') return { ...event, message: proxyMessage(event.message) };
        if (event.type === 'error') return { ...event, error: proxyMessage(event.error) };
        return event;
      };
      const answerAttachments = createAnswerAttachmentDelivery();
      const pinnedSections = promptSections(start);
      const project = pinnedSections.find((section) => section.projectInstructions);
      const summaries = projectSummaries(start);
      const projectedMessages = (messages: Parameters<typeof convertToLlm>[0]) => {
        if (summaries)
          for (const summary of convertToLlm(
            messages.filter((m) => m.role === 'compactionSummary'),
          ))
            summaries.add(summary);
        return convertToLlm(messages);
      };
      let assignment: ReturnType<typeof sessionAssignment> | undefined;
      const oneRequest = (
        _model: Model<string>,
        context: Context,
        options: SimpleStreamOptions | undefined,
        requestPurpose: ModelRequestRecord['purpose'],
        logicalRequestId: string,
        retryIndex: number,
        attempts: { modelCallId?: string },
        requiredAnswers: AnswerAttachmentContent[],
      ) => {
        const out = createAssistantMessageEventStream();
        // The turn this attempt answers; only a turn response can be cut by an interrupt.
        const flight = requestPurpose === 'turn' || requestPurpose === 'retry' ? turnFlight : null;
        const owned = cleanJson(context) as Context;
        owned.messages = owned.messages.map((message) =>
          message.role === 'assistant' && message.provider === 'corral'
            ? { ...message, provider: model.provider, api: model.api, model: model.id }
            : message,
        );
        if (requestPurpose === 'turn' || requestPurpose === 'retry')
          owned.messages = withRequiredImages(owned, start.images).messages;
        const mandatory =
          requestPurpose === 'compaction'
            ? []
            : start.resources.skills.filter((skill) => skill.mode === 'mandatory');
        const protectedSections =
          requestPurpose === 'turn' || requestPurpose === 'retry' ? [...pinnedSections] : [];
        if (mandatory.length || protectedSections.length) {
          let system = owned.messages.find((message) => message.role === 'system');
          if (!system) {
            system = { role: 'system', content: '', timestamp: deps.now() };
            owned.messages.unshift(system);
          }
          const required = Object.fromEntries(
            protectedSections.map(({ name, text }) => [name, text]),
          );
          for (const skill of mandatory) {
            if (!skill.content.trim()) throw new Error('mandatory skill missing');
            required[`skill_${skill.name}`] =
              `Skill resources: skills/${skill.name}/\n${skill.content}`;
          }
          system.sections = { ...system.sections, ...required };
          for (const message of owned.messages) {
            if (message === system || message.role !== 'system' || !message.sections) continue;
            for (const name of Object.keys(required)) delete message.sections[name];
          }
        }
        if (
          project &&
          !protectedSections.length &&
          getCurrentSystemPrompt(owned.messages).includes(project.text)
        )
          protectedSections.push(project);
        let requestContext = withRequiredAnswerAttachments(
          accounting.prune(normalizeContext(owned)),
          requiredAnswers,
        );
        if (session && supportsFixedToolDeclarations(model)) {
          const active = new Set(session.getActiveToolNames());
          const catalog = session
            .getAllTools()
            .filter(
              (tool) =>
                tool.exposure !== 'hidden' &&
                toolAllowed(tool.name) &&
                ((!deferredMcp.has(tool.name) && !deferred.includes(tool.name)) ||
                  active.has(tool.name)),
            );
          const policy = toolDeclarationPolicy(
            model,
            catalog,
            catalog.filter((tool) => tool.exposure === 'deferred').map((tool) => tool.name),
            meter.measure(
              { messages: requestContext.messages.filter((message) => message.role === 'system') },
              model,
            ).tokens,
            start.model.provider,
          );
          requestContext = withFixedToolDeclarations(
            requestContext,
            policy,
            session.getActiveToolNames(),
          );
        }
        let measuredContext: ReturnType<typeof inspectRequest>;
        // Core has one active request per execution. Nested provider requests queue here too.
        requests = requests.then(async () => {
          let modelCallId: string | undefined;
          let observed = false;
          let dispatch: ReturnType<typeof modelDispatch> | undefined;
          let unfencedSent: Promise<void> | null = null;
          // The one judgement of how this attempt ended: the record and what follows share it.
          const report = (answer: AssistantMessage, text = textOf(answer)) => {
            const verdict = verdictOf(flight, answer);
            if (flight) flight.ended = verdict;
            send({
              type: 'observe',
              modelCallId,
              text,
              ...normalizeUsage(answer),
              ...(verdict === 'cut'
                ? { interrupted: true }
                : verdict === 'failed'
                  ? { failed: true }
                  : {}),
            });
            observed = true;
          };
          try {
            await registryUpdates;
            if (requiredExtensionFailed) throw new Error('required extension failed');
            if (cancelled || options?.signal?.aborted) throw new Error('cancelled');
            preparingRequest = true;
            let preparedDirectiveIds: string[] = [];
            const prepare = async () => {
              const state = await call({ type: 'get_protected_context' });
              if (state.type !== 'protected_context') throw new Error('protected context refused');
              if (state.value) {
                const protectedState = withProtectedContext(requestContext, state.value);
                requestContext = protectedState.context;
                const previousState = protectedSections.findIndex(
                  (section) => section.name === 'corral_state',
                );
                if (previousState >= 0) protectedSections.splice(previousState, 1);
                protectedSections.push(protectedState.section);
              }
              if (
                assignment &&
                assignment.compact !== assignment.full &&
                (requestPurpose === 'turn' || requestPurpose === 'retry')
              ) {
                for (const message of requestContext.messages) {
                  if (message.role !== 'user' || !Array.isArray(message.content)) continue;
                  const block = message.content[0];
                  if (
                    block?.type === 'text' &&
                    (block.text === assignment.full || block.text === assignment.compact)
                  ) {
                    block.text = assignment.forState(state.value?.text);
                    break;
                  }
                }
              }
              const present = JSON.stringify(requestContext.messages);
              const missing = [...directives.values()].filter(
                (d) => !present.includes(JSON.stringify(directiveText(d)).slice(1, -1)),
              );
              // One message per directive: no directive's text follows another's attachment body.
              if (missing.length)
                requestContext = {
                  ...requestContext,
                  messages: [
                    ...requestContext.messages,
                    ...missing.map((d) => ({
                      role: 'user' as const,
                      content: directiveText(d),
                      timestamp: deps.now(),
                    })),
                  ],
                };
              sessionHistory.assertFits(requestContext, requestPurpose === 'compaction');
              measuredContext = inspectRequest(requestContext, protectedSections, {
                mcpToolNames: [...descriptors.values()]
                  .filter((tool) => tool.source === 'extension:pi-mcp@1.3.0')
                  .map((tool) => tool.name),
                otherToolNames: [...descriptors.values()]
                  .filter(
                    (tool) =>
                      !['corral', 'extension:pi-mcp@1.3.0', 'extension:pi-codemode@1.3.0'].includes(
                        tool.source,
                      ),
                  )
                  .map((tool) => tool.name),
                skillTexts: [...skillBodies.values()].map((skill) => skill.text),
              });
              const record = requestRecord(
                requestContext,
                requestPurpose,
                'pi-sdk',
                [...directives.values()].map((d) => ({
                  directiveId: d.directiveId,
                  text: directiveText(d),
                })),
                protectedSections,
                { usage: measuredContext.usage },
              );
              const measured = meter.measure(requestContext, model);
              record.contextEstimate = {
                tokens: measured.tokens,
                method: measured.source === 'usage_anchor' ? 'usage-anchor-v2' : 'dsh-density-v2',
              };
              preparedDirectiveIds = record.directiveIds;
              if (flight) flight.directiveIds = new Set(preparedDirectiveIds);
              if (requestPurpose === 'turn' || requestPurpose === 'retry') {
                const saved = await call({
                  type: 'checkpoint_context',
                  ...checkpointContext(requestContext, 'pi-sdk', project, summaries),
                });
                if (saved.type !== 'runtime_checkpoint')
                  throw new Error('runtime checkpoint refused');
              }
              return call({
                type: 'prepare_request',
                logicalRequestId,
                retryIndex,
                ...(requestPurpose === 'compaction'
                  ? {}
                  : {
                      presentQuestionIds: presentQuestionIds(
                        protectedSections.find((section) => section.name === 'corral_state')?.text,
                      ),
                    }),
                ...reportToolOffers(getCurrentTools(requestContext.messages)),
                ...record,
              });
            };
            let permit = await prepare();
            for (let retries = 0; permit.type === 'reprepare' && retries < 2; retries++) {
              for (const directive of permit.directives)
                directives.set(directive.directiveId, directive);
              permit = await prepare();
            }
            if (permit.type !== 'permit') throw new Error('request refused');
            // Exactly the questions the routing input held; the host left out those present.
            const parentQuestions = permit.parentQuestions ?? [];
            if ((requestPurpose === 'turn' || requestPurpose === 'retry') && parentQuestions.length)
              requestContext = {
                ...requestContext,
                messages: [
                  ...requestContext.messages,
                  {
                    role: 'user',
                    content: parentQuestionsText(parentQuestions),
                    timestamp: deps.now(),
                  },
                ],
              };
            preparingRequest = false;
            for (const [id, directive] of deferredSteers) {
              if (!preparedDirectiveIds.includes(id)) steer(directive);
              deferredSteers.delete(id);
            }
            modelCallId = permit.modelCallId;
            if (requestPurpose === 'turn' || requestPurpose === 'retry')
              delegationWaitCallId = permit.pendingDelegations ? modelCallId : undefined;
            attempts.modelCallId = modelCallId;
            if (requestPurpose === 'compaction') compactionCalls?.push(modelCallId);
            const delivery = modelDispatch(
              model,
              options?.signal,
              () => ack({ type: 'request_dispatched', modelCallId }),
              (reason) => send({ type: 'request_not_dispatched', modelCallId, reason }),
            );
            dispatch = delivery;
            if (cancelled || options?.signal?.aborted) {
              await delivery.unsent('target_cancelled');
              throw new Error('cancelled before dispatch');
            }
            const chosen = reasoningRequest(model, options, permit.reasoning);
            const outputCap = requestOutputCap(
              chosen.model,
              Math.min(permit.maxOutputTokens, sessionHistory.summaryOutputLimit ?? Infinity),
            );
            let recordUnfencedSent: (() => Promise<void>) | null = null;
            const flushUnfencedSent = async () => {
              if (!unfencedSent) {
                const sendSent = recordUnfencedSent;
                if (!sendSent) return;
                recordUnfencedSent = null;
                unfencedSent = sendSent().catch(() => undefined);
              }
              await unfencedSent;
            };
            if (requestPurpose === 'turn' || requestPurpose === 'retry')
              lastPrepared = requestContext;
            const stream = await deps.streamFn(chosen.model, requestContext, {
              ...chosen.options,
              maxRetries: 0,
              ...delivery.options,
              apiKey: start.model.endpoint?.keyless ? undefined : (permit.apiKey ?? undefined),
              maxTokens: outputCap,
              onResponse: async (response, responseModel) => {
                const flushed = Promise.all([delivery.started(), flushUnfencedSent()]);
                await options?.onResponse?.(response, responseModel);
                await flushed;
              },
              onPayload: (payload, payloadModel) =>
                delivery.validate(async () => {
                  const updated = await options?.onPayload?.(payload, payloadModel);
                  const actual = structuredClone(updated ?? payload);
                  const json = cleanJson(actual);
                  const serialized = canonicalJson(json);
                  assertProtectedPayload(actual, protectedSections, serialized);
                  if (requestPurpose === 'turn' || requestPurpose === 'retry')
                    assertImagePayload(actual, start.images);
                  assertAnswerAttachmentPayload(
                    model.api === 'bedrock-converse-stream' ? actual : json,
                    requiredAnswers,
                    model.api,
                  );
                  const wire = verifyReasoningWire(
                    model,
                    actual,
                    permit.reasoning,
                    outputCap,
                    start.model.auth,
                  );
                  for (const skill of mandatory)
                    if (!serialized.includes(JSON.stringify(skill.content).slice(1, -1)))
                      throw new Error('mandatory skill removed from provider payload');
                  await ack({
                    type: 'request_record',
                    modelCallId,
                    payloadHash: createHash('sha256').update(serialized).digest('hex'),
                    payloadBytes: Buffer.byteLength(serialized),
                    skills: [...skillBodies.values()]
                      .filter((skill) =>
                        serialized.includes(JSON.stringify(skill.text).slice(1, -1)),
                      )
                      .map((skill) => ({
                        name: skill.name,
                        resourceHash: skill.resourceHash,
                        bodyHash: createHash('sha256').update(skill.text).digest('hex'),
                        bytes: Buffer.byteLength(skill.text),
                      })),
                    ...(wire ? { reasoning: wire } : {}),
                    ...accounting.record(
                      permit.modelCallId,
                      measuredContext,
                      serialized,
                      requestPurpose === 'turn' || requestPurpose === 'retry',
                    ),
                  });
                  if (cancelled || options?.signal?.aborted)
                    throw new Error('cancelled before HTTP dispatch');
                  const attachments = attachmentEvidence(
                    [
                      ...start.inputs.map((input) => input.text),
                      ...[...directives.values()].map((directive) => directive.text),
                    ],
                    serialized,
                  );
                  const recordSent = attachments
                    ? () => ack({ type: 'request_attachments', modelCallId, attachments })
                    : null;
                  recordUnfencedSent = recordSent ? () => recordSent().then(() => undefined) : null;
                  return actual;
                }, flushUnfencedSent),
            });
            let chunkIndex = 0;
            // A summary is internal: its text is never shown as the conversation's.
            const text = streamedText((delta) => {
              if (!cancelled && requestPurpose !== 'compaction')
                send({ type: 'stream', modelCallId, chunkIndex: chunkIndex++, text: delta });
            });
            for await (const event of stream) {
              await delivery.event(event);
              if (event.type !== 'error') await flushUnfencedSent();
              else if (unfencedSent) await unfencedSent;
              if (event.type === 'done' || event.type === 'error') {
                const answer = event.type === 'done' ? event.message : event.error;
                meter.observe(requestContext, model, answer);
                text.end(!unfinished(answer));
                report(answer);
              } else text.event(event);
              out.push(proxyEvent(event));
            }
            const answer = await stream.result();
            if (
              start.assignment.kind !== 'question' &&
              (requestPurpose === 'turn' || requestPurpose === 'retry')
            ) {
              finalReplyModelCallId = isPlainStop(answer)
                ? textOf(answer).trim()
                  ? modelCallId
                  : claimReplyModelCallId
                : undefined;
              claimReplyModelCallId = isClaimReportReply(answer) ? modelCallId : undefined;
            }
            if (!observed) {
              text.end(!unfinished(answer));
              report(answer);
            }
            out.end(proxyMessage(answer));
          } catch {
            await dispatch?.failure().catch(() => undefined);
            if (unfencedSent) await unfencedSent;
            const answer = failedMessage(
              cancelled || options?.signal?.aborted ? 'aborted' : 'error',
              deps.now(),
            );
            if (modelCallId && !observed) report(answer, '');
            out.push({
              type: 'error',
              reason: answer.stopReason === 'aborted' ? 'aborted' : 'error',
              error: proxyMessage(answer),
            });
            out.end(proxyMessage(answer));
          } finally {
            preparingRequest = false;
          }
        });
        return out;
      };
      runtime.registerProvider('corral', {
        api: 'corral-proxy',
        baseUrl: 'http://127.0.0.1:9/corral-unused',
        apiKey: 'corral-permit-placeholder',
        models: [
          {
            id: model.id,
            name: model.name,
            api: 'corral-proxy',
            reasoning: model.reasoning,
            ...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
            input: model.input,
            cost: model.cost,
            contextWindow: model.contextWindow,
            maxTokens: model.maxTokens,
          },
        ],
        streamSimple: (selected, context, options) => {
          const requestPurpose = nativeDepth ? 'extension' : purpose;
          const logicalRequestId = `request_${++logicalRequests}`;
          const requiredAnswers = requestPurpose === 'turn' ? answerAttachments.take() : [];
          const attempts: { modelCallId?: string } = {};
          // Only a turn response can be cut by an interrupt; a cut is never retried.
          const flight: TurnFlight | null =
            requestPurpose === 'turn'
              ? { abort: new AbortController(), directiveIds: new Set<string>(), cut: false }
              : null;
          const signal = AbortSignal.any([
            ...(options?.signal ? [options.signal] : []),
            cancellation.signal,
            ...(flight ? [flight.abort.signal] : []),
          ]);
          if (flight) {
            turnFlight = flight;
            flight.abort.signal.addEventListener('abort', () => {
              flight.cut = true;
            });
          }
          let current = context;
          const stream = managedRetryStream({
            model: selected,
            ...(requestPurpose === 'turn'
              ? {
                  onContextOverflow: async () => {
                    if (!compactSessionContext || !session) return false;
                    current = normalizeContext(
                      await compactSessionContext(
                        normalizeContext({
                          messages: convertToLlm(
                            session.sessionManager.buildSessionProjection().messages,
                          ),
                        }),
                        signal,
                        true,
                      ),
                    );
                    return true;
                  },
                }
              : {}),
            signal,
            // An attempt asked for again ended nothing; the wait before it can still be cut.
            ...(flight
              ? {
                  beforeRetry: () => {
                    flight.ended = undefined;
                  },
                }
              : {}),
            open: (attempt, attemptSignal) =>
              oneRequest(
                selected,
                current,
                { ...options, signal: attemptSignal },
                requestPurpose === 'turn' && attempt ? 'retry' : requestPurpose,
                logicalRequestId,
                attempt,
                attempts,
                requiredAnswers,
              ),
          });
          if (flight)
            void stream
              .result()
              .then((answer) => {
                // The verdict its observe frame reported, so a cut that lands after the host
                // recorded a failure does not carry the execution on.
                if ((flight.ended ?? verdictOf(flight, answer)) === 'failed') endUnfinished();
              })
              .finally(() => {
                if (turnFlight === flight) turnFlight = null;
              });
          return stream;
        },
      });
      const proxyModel = runtime.getModel('corral', model.id);
      if (!proxyModel) throw new Error('proxy unavailable');
      const authorized = new Map<string, { toolCallId: string; argsHash: string }>();
      const descriptors = new Map<string, ToolDescriptor>();
      const schemas = new Map<string, Tool>();
      const customTools: ToolDefinition[] = start.tools.map((name) => {
        if (name === 'edit' || name === 'write') {
          const definition =
            name === 'edit' ? createEditToolDefinition(cwd) : createWriteToolDefinition(cwd);
          return {
            name,
            label: definition.label,
            description: `${definition.description} Corral requires a prior read by this execution before changing an existing file. Only worktree-relative paths are accepted.`,
            parameters: definition.parameters,
            promptSnippet: definition.promptSnippet,
            promptGuidelines: definition.promptGuidelines,
            annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
            executionMode: 'sequential',
            execute: async (piCallId, args, signal, update, ctx) => {
              const auth = takeAuthorization(piCallId, args);
              const reply = await call({ type: 'execute_tool', toolCallId: auth.toolCallId });
              sessionHistory.observeResult(name, {});
              if (reply.type !== 'tool_result' || !reply.ok)
                throw new Error(
                  reply.type === 'tool_result'
                    ? (reply.reason ?? 'Corral write refused')
                    : 'Corral write refused',
                );
              const reminder = reply.result?.screenReminder;
              const note =
                typeof reminder === 'string' ? [{ type: 'text' as const, text: reminder }] : [];
              if (name === 'edit') {
                const edited = EditTextResult.shape.result.parse(reply.result?.piResult);
                return { ...edited, content: [...edited.content, ...note] };
              }
              const formatter = createWriteToolDefinition(cwd, {
                operations: { mkdir: async () => {}, writeFile: async () => {} },
              });
              const input: WriteToolInput = validateToolArguments(formatter, {
                type: 'toolCall',
                id: piCallId,
                name,
                arguments: args as JsonObject,
              });
              const written = await formatter.execute(piCallId, input, signal, update, ctx);
              return { ...written, content: [...written.content, ...note] };
            },
          };
        }
        if (name === 'read') {
          const definition = createReadToolDefinition(cwd);
          return {
            name: definition.name,
            label: definition.label,
            parameters: definition.parameters,
            outputSchema: definition.outputSchema,
            promptGuidelines: definition.promptGuidelines,
            annotations: { readOnlyHint: true, openWorldHint: false },
            description:
              'Read UTF-8 text through Corral. Paths are relative to the worktree; skills/<name>/ is reserved for bound skill files. Supports offset/limit; output is bounded to 2,000 lines or 50 KiB.',
            executionMode: 'sequential',
            execute: async (piCallId, args, signal, onUpdate, ctx) => {
              const auth = takeAuthorization(piCallId, args);
              const reply = await call({ type: 'execute_tool', toolCallId: auth.toolCallId });
              if (
                reply.type !== 'tool_result' ||
                !reply.ok ||
                typeof reply.result?.text !== 'string'
              )
                throw new Error(
                  reply.type === 'tool_result'
                    ? (reply.reason ?? 'Corral read refused')
                    : 'Corral read refused',
                );
              sessionHistory.observeResult('read', reply.result);
              const text = reply.result.text;
              const reader = createReadToolDefinition(cwd, {
                operations: {
                  access: async () => {},
                  readFile: async () => Buffer.from(text, 'utf8'),
                  detectImageMimeType: async () => null,
                },
              });
              const readArgs: ReadToolInput = validateToolArguments(definition, {
                type: 'toolCall',
                id: piCallId,
                name: 'read',
                arguments: args as JsonObject,
              });
              const result = await reader.execute(piCallId, readArgs, signal, onUpdate, ctx);
              const page = reply.result.readPage as Record<string, unknown> | undefined;
              const display =
                result.content.length === 1 && result.content[0]?.type === 'text'
                  ? result.content[0].text
                  : null;
              const observed =
                page &&
                typeof page.text === 'string' &&
                display?.startsWith(page.text) &&
                reply.result.contextSource
                  ? {
                      ...page,
                      path: reply.result.path,
                      sha256: reply.result.sha256,
                      text: display,
                      contextSource: reply.result.contextSource,
                    }
                  : {};
              const skillName = /^skills\/([^/]+)\/SKILL\.md$/.exec(String(reply.result.path))?.[1];
              const skill = start.resources.skills.find(
                (item) => item.name === skillName && item.hash === reply.result?.resourceHash,
              );
              if (
                skill &&
                text.trim() &&
                result.content.some((part) => part.type === 'text' && part.text.includes(text))
              )
                skillBodies.set(skill.name, { name: skill.name, resourceHash: skill.hash, text });
              return {
                ...result,
                details: {
                  ...result.details,
                  ...observed,
                  source: {
                    path: reply.result.path,
                    sha256: reply.result.sha256,
                    resourceHash: reply.result.resourceHash,
                  },
                },
              };
            },
          };
        }
        return {
          name,
          label: name,
          description:
            name === 'run_check'
              ? 'Run a selected registered check against a frozen copy. Corral may request permission for this exact launch. Read state, verdict and stale separately; a stale or inconclusive report does not prove a pass.'
              : name === 'lsp_query'
                ? 'Query a selected language server. symbols (optional name query) gives declaration ranges [offset,endOffset) for read_file and zero-based UTF-16 positions for definition or references. Also supports diagnostics. Launch may require approval. rename and code_actions only propose edits for user review after the run. Read files before editing.'
                : toolDescription(name, start),
          parameters:
            name === 'lsp_query' || name === 'run_check'
              ? brokerParameters(name, start.harness.projectTools)
              : parametersOf(name, start, 'provider'),
          executionMode: 'sequential',
          execute: async (piCallId, args) => {
            const auth = takeAuthorization(piCallId, args);
            const reply = await call({ type: 'execute_tool', toolCallId: auth.toolCallId });
            if (reply.type !== 'tool_result' || !reply.ok)
              throw new Error(
                reply.type === 'tool_result'
                  ? (reply.reason ?? 'Corral tool refused')
                  : 'Corral tool refused',
              );
            // Only the Coordinator's successful tool reply establishes completion.
            if (
              name === 'reply' &&
              start.assignment.kind === 'question' &&
              reply.result?.terminal === true
            )
              completionAccepted = true;
            sessionHistory.observeResult(name, reply.result ?? {});
            return corralToolResultContent(name, reply.result ?? {}, answerAttachments.record);
          },
        };
      });
      if (deferred.length) {
        for (const tool of customTools)
          if (deferred.includes(tool.name)) tool.defaultActive = false;
        const selector = toolSelector(deferred);
        customTools.push({
          ...selector,
          execute: async (id, args, signal) => {
            const auth = takeAuthorization(id, args);
            const reply = await call({ type: 'execute_tool', toolCallId: auth.toolCallId });
            if (
              reply.type !== 'tool_result' ||
              !reply.ok ||
              !session ||
              cancelled ||
              signal?.aborted
            )
              throw new Error('tool selection refused');
            const loaded = reply.result?.loaded;
            if (!Array.isArray(loaded) || !loaded.every((name) => deferred.includes(name)))
              throw new Error('invalid tool selection');
            session.setActiveToolsByName([...session.getActiveToolNames(), ...loaded]);
            return corralToolResultContent(selector.name, { loaded });
          },
        });
      }
      const register = (tool: ToolDefinition, source: string) => {
        const descriptorTool =
          source === 'corral' && hasResourcePathParameters(tool.name)
            ? { ...tool, parameters: parametersOf(tool.name, start) }
            : tool;
        descriptors.set(tool.name, describeTool(descriptorTool, source));
        schemas.set(tool.name, {
          name: tool.name,
          description: tool.description,
          parameters: JSON.parse(JSON.stringify(tool.parameters)) as Tool['parameters'],
        });
      };
      const intents = toolIntents(model.contextWindow);
      for (const tool of customTools) {
        register(tool, 'corral');
        tool.parameters = intents.parameters(tool.name, tool.parameters);
      }
      const takeAuthorization = (id: string, args: unknown) => {
        if (requiredExtensionFailed) throw new Error('required extension failed');
        const auth = authorized.get(id);
        authorized.delete(id);
        if (!auth || auth.argsHash !== hashOf(cleanJson(args)))
          throw new Error('arguments changed after authorization');
        return auth;
      };
      const wrappedTools = new WeakSet<ToolDefinition>();
      const nativeParents = new Map<string, string>();
      const wrappedHandlers = new WeakSet<object>();
      const registryTools = () =>
        [...descriptors.values()].filter(
          (tool) =>
            tool.source !== 'extension:pi-mcp@1.3.0' ||
            start.harness.allowedTools.includes(tool.name),
        );
      const publishRegistry = () => {
        const tools = registryTools();
        const hash = hashOf(tools);
        if (!reported || hash === reportedRegistryHash) return;
        reportedRegistryHash = hash;
        const expectedRevision = registryRevision++;
        registryUpdates = registryUpdates.then(() =>
          ack({
            type: 'harness_tools',
            update: { snapshotHash: start.harness.snapshotHash, expectedRevision, tools },
          }),
        );
        void registryUpdates.catch(() => {
          requiredExtensionFailed = true;
        });
      };
      const wrapExtension = (extension: Extension) => {
        const codemode =
          extension.path === '<inline:corral-codemode>' &&
          start.harness.allowedTools.includes('codemode');
        const discovery = extension.path === '<inline:corral-discovery>' && deferredMcp.size > 0;
        const mcp = extension.path === '<inline:corral-mcp>' && !!start.resources.mcp?.length;
        if (mcp) extension.commands.clear();
        const resource = discovery
          ? { source: MCP_SEARCH_SOURCE, hash: '' }
          : mcp
            ? { source: 'extension:pi-mcp@1.3.0', hash: '' }
            : codemode
              ? { source: 'extension:pi-codemode@1.3.0', hash: '' }
              : start.resources.extensions.find((e) => resolve(e.path) === resolve(extension.path));
        if (!resource) throw new Error('unbound extension loaded');
        const required =
          codemode ||
          mcp ||
          start.harness.resources.some(
            (ref) => ref.kind === 'extension' && ref.hash === resource.hash && ref.required,
          );
        const entry =
          'entry' in resource && typeof resource.entry === 'string' ? resource.entry : undefined;
        for (const [event, handlers] of extension.handlers) {
          const record =
            start.resources.recordHookInvocations && entry && event === 'session_start';
          if (!required && !record) continue;
          extension.handlers.set(
            event,
            handlers.map((handler) => {
              if (wrappedHandlers.has(handler)) return handler;
              const wrapped = async (...args: Parameters<typeof handler>) => {
                try {
                  return await handler(...args);
                } catch (error) {
                  if (!required) throw error;
                  requiredExtensionFailed = true;
                  throw new Error('required extension failed');
                } finally {
                  if (record)
                    await ack({ type: 'hook_invoked', hash: resource.hash, entry, event });
                }
              };
              wrappedHandlers.add(wrapped);
              return wrapped;
            }),
          );
        }
        for (const { definition } of extension.tools.values()) {
          if (descriptors.has(definition.name)) throw new Error('tool name collision');
          if (!discovery && !start.harness.allowedTools.includes(definition.name))
            definition.exposure = 'hidden';
          else if (mcp && deferredMcp.has(definition.name) && definition.exposure === 'direct')
            definition.exposure = 'deferred';
          // MCP checks reachability during session_start, before the post-start loadout.
          else if (codemode && definition.name === 'codemode') definition.defaultActive = true;
          register(definition, resource.source);
          if (wrappedTools.has(definition)) continue;
          wrappedTools.add(definition);
          const execute = definition.execute;
          definition.execute = async (id, args, signal, update, ctx) => {
            signal?.throwIfAborted();
            if (nativeParents.has(id)) throw new Error('duplicate active tool call');
            const auth = takeAuthorization(id, args);
            await ack({
              type: 'native_tool_start',
              toolCallId: auth.toolCallId,
              argsHash: auth.argsHash,
            });
            nativeDepth++;
            nativeParents.set(id, auth.toolCallId);
            const exits: Promise<void>[] = [];
            if (codemode) codemodeExits.set(id, exits);
            let outcome: 'succeeded' | 'failed' = 'failed';
            try {
              signal?.throwIfAborted();
              const result = await execute(id, args, signal, update, ctx);
              outcome = 'isError' in result && result.isError === true ? 'failed' : 'succeeded';
              return result;
            } finally {
              // Pi's result/close can precede Worker exit; keep the host lease until exit.
              if (codemode) {
                await Promise.all(exits);
                codemodeExits.delete(id);
              }
              nativeDepth--;
              nativeParents.delete(id);
              if (!cancelled)
                await ack({ type: 'native_tool_finish', toolCallId: auth.toolCallId, outcome });
            }
          };
        }
      };
      const settings = SettingsManager.inMemory({
        compaction: {
          ...start.compaction,
          enabled: false,
        },
        cacheWarming: 'off',
        retry: { enabled: false, maxRetries: 0, baseDelayMs: 500, maxAgentDelayMs: 10000 },
        // Every queued directive goes into the next turn, each as its own message.
        steeringMode: 'all',
      });
      const skillIndex = sessionSkillIndex(start);
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager: settings,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        skillsOverride: (base) => ({
          ...base,
          skills: start.resources.skills.map((skill) => ({
            name: skill.name,
            description: visibleDescription(skill, skillIndex),
            filePath: `skills/${skill.name}/SKILL.md`,
            baseDir: `skills/${skill.name}`,
            disableModelInvocation: skill.mode !== 'auto',
            sourceInfo: createSyntheticSourceInfo(`skills/${skill.name}/SKILL.md`, {
              source: 'corral',
            }),
          })),
        }),
        additionalExtensionPaths: start.resources.extensions.map((e) => e.path),
        systemPromptOverride: () => 'Corral runtime instructions follow.',
        appendSystemPromptOverride: () => [],
        extensionFactories: [
          ...(deferredMcp.size
            ? [{ name: 'corral-discovery', factory: mcpDiscovery(deferredMcp) }]
            : []),
          ...(start.resources.mcp?.length
            ? [
                {
                  name: 'corral-mcp',
                  factory: mcpExtension(
                    start.resources,
                    directory,
                    async (serverId, challenge) => {
                      const reply = await call({
                        type: 'mcp_authorization',
                        serverId,
                        ...(challenge ? { challenge } : {}),
                      });
                      if (reply.type !== 'mcp_authorization')
                        throw new Error('MCP authorization unavailable');
                      return reply.token;
                    },
                    deps.workerLeaseDirectory,
                    start.resources.recordMcpDispatch
                      ? async (serverId, tool) => {
                          await call({
                            type: 'mcp_dispatched',
                            serverId,
                            ...(tool ? { tool } : {}),
                          });
                        }
                      : undefined,
                  ),
                },
              ]
            : []),
          ...(start.harness.allowedTools.includes('codemode')
            ? [
                {
                  name: 'corral-codemode',
                  factory: createCodemodeExtension({
                    models: false,
                    onWorkerStarted: (id, exited) => {
                      const exits = codemodeExits.get(id);
                      if (!exits) throw new Error('unowned codemode worker');
                      exits.push(exited);
                    },
                  }),
                },
              ]
            : []),
          {
            name: 'corral',
            factory: (pi) => {
              pi.on('session_before_compact', async (event) => {
                const previous = purpose;
                purpose = 'compaction';
                try {
                  const before = await call({ type: 'get_protected_context' });
                  if (before.type !== 'protected_context')
                    throw new Error('protected context refused');
                  const previous = event.preparation.previousSummary;
                  const messages = [
                    ...(previous
                      ? [
                          {
                            role: 'user' as const,
                            content: `<previous-checkpoint>\n${previous}\n</previous-checkpoint>\nPreserve still-relevant instructions and unresolved work while updating this checkpoint.`,
                            timestamp: 0,
                          },
                        ]
                      : []),
                    ...event.preparation.messagesToSummarize,
                    ...event.preparation.turnPrefixMessages,
                  ];
                  const context = accounting.prune(
                    normalizeContext({
                      messages: [
                        lastPrepared?.messages.find((message) => message.role === 'system') ?? {
                          role: 'system',
                          content: systemPrompt(start),
                          timestamp: 0,
                        },
                        ...messages,
                      ] as Context['messages'],
                    }),
                  );
                  const first = context.messages[0]?.role === 'system' ? 1 : 0;
                  const compacted = await summarizeRegion(
                    context,
                    { start: first, end: context.messages.length - 1 },
                    (request) =>
                      runtime
                        .streamSimple(proxyModel, request, {
                          signal: event.signal,
                          maxTokens: model.maxTokens,
                        })
                        .result(),
                    deps.now,
                    sessionHistory.readPointers(model.contextWindow),
                  );
                  const after = await call({ type: 'get_protected_context' });
                  if (
                    after.type !== 'protected_context' ||
                    after.value?.hash !== before.value?.hash
                  )
                    throw new Error('compaction source revision changed');
                  return {
                    compaction: {
                      summary: compacted.summary,
                      firstKeptEntryId: event.preparation.firstKeptEntryId,
                      tokensBefore: event.preparation.tokensBefore,
                      usage: compacted.usage,
                      details: { source: 'corral-dsh', version: 2 },
                    },
                  };
                } catch {
                  // A rejected Corral summary must not fall through to Pi's default summarizer.
                  if (!cancelled)
                    await call({
                      type: 'ui_notice',
                      notice: {
                        kind: 'notify',
                        key: 'compaction',
                        level: 'warning',
                        text: 'Compaction could not produce a valid current checkpoint. The original context is retained.',
                      },
                    });
                  return { cancel: true };
                } finally {
                  purpose = previous;
                }
              });
              pi.on('before_agent_start', (event) => {
                pi.setActiveTools(
                  pi.getActiveTools().filter((name) => descriptors.has(name) && toolAllowed(name)),
                );
                const catalog = deferredMcp.size
                  ? mcpCatalog(pi.getAllTools(), deferredMcp)
                  : undefined;
                if (catalog) event.systemPromptOptions.sections.mcp_catalog = catalog;
                if (deferred.includes('read'))
                  event.systemPromptOptions.sections.skills = formatSkillsForPrompt(
                    event.systemPromptOptions.skills,
                    'read',
                  ).trim();
                for (const section of pinnedSections)
                  event.systemPromptOptions.sections[section.name] = section.text;
                event.systemPromptOptions.sections.cwd =
                  'The working copy root (paths are relative to it).';
                for (const skill of start.resources.skills.filter((s) => s.mode === 'mandatory')) {
                  if (!skill.content.trim()) throw new Error('mandatory skill is empty');
                  event.systemPromptOptions.sections[`skill_${skill.name}`] = skill.content;
                }
              });
              pi.on('tool_call', async (event) => {
                await registryUpdates;
                if (requiredExtensionFailed)
                  return { block: true, reason: 'required extension failed' };
                const descriptor = descriptors.get(event.toolName);
                if (!descriptor || (descriptor.source !== 'corral' && !toolAllowed(event.toolName)))
                  return { block: true, reason: 'tool is not bound to this agent' };
                if (
                  event.toolName === 'reply' &&
                  start.assignment.kind === 'question' &&
                  event.input.questionId === undefined
                )
                  event.input.questionId = start.assignment.questionId;
                try {
                  const intent = intents.take(event.toolName, event.input);
                  const args = cleanJson(event.input);
                  const schema = schemas.get(event.toolName);
                  if (!schema) return { block: true, reason: 'missing tool schema' };
                  const validated = validateToolArguments(schema, {
                    type: 'toolCall',
                    id: event.toolCallId,
                    name: event.toolName,
                    arguments: args as JsonObject,
                  });
                  // Pi validates before hooks. Validate again without silently coercing a hook's changes.
                  if (hashOf(validated) !== hashOf(cleanJson(event.input)))
                    return { block: true, reason: 'invalid final tool arguments' };
                  const parentToolCallId = event.parentToolCallId
                    ? nativeParents.get(event.parentToolCallId)
                    : undefined;
                  if (event.parentToolCallId && !parentToolCallId)
                    return { block: true, reason: 'nested tool parent is closed' };
                  const decision = await call({
                    type: 'authorize_tool',
                    name: event.toolName,
                    args,
                    ...(intent ? { intent } : {}),
                    ...(parentToolCallId ? { parentToolCallId } : {}),
                  });
                  if (decision.type !== 'tool_authorization' || !decision.ok)
                    return {
                      block: true,
                      reason:
                        decision.type === 'tool_authorization'
                          ? (decision.reason ?? 'Corral refused this tool call')
                          : 'Corral refused this tool call',
                    };
                  authorized.set(event.toolCallId, {
                    toolCallId: decision.toolCallId,
                    argsHash: hashOf(args),
                  });
                  return undefined;
                } catch {
                  return { block: true, reason: 'Corral authorization failed' };
                }
              });
            },
          },
        ],
        extensionsOverride: (base) => {
          const ours = base.extensions.filter((e) => e.path === '<inline:corral>');
          const rest = base.extensions.filter((e) => e.path !== '<inline:corral>');
          for (const extension of rest) wrapExtension(extension);
          return { ...base, extensions: [...rest, ...ours] };
        },
      });
      failureCode = 'extension_load_failed';
      await loader.reload();
      if (loader.getExtensions().errors.length) throw new Error('extension failed to load');
      failureCode = 'sdk_start_failed';
      const sessionManager = SessionManager.inMemory(cwd);
      for (const message of [
        ...conversationMessages(start.conversation),
        ...resumedMessages(start.resumeContext, Boolean(start.meeting), summaries?.scope),
      ])
        sessionManager.appendMessage(message);
      ({ session } = await createAgentSession({
        cwd,
        agentDir,
        model: proxyModel,
        thinkingLevel: 'off',
        modelRuntime: runtime,
        resourceLoader: loader,
        noTools: 'builtin',
        customTools,
        sessionManager,
        settingsManager: settings,
      }));
      compactSessionContext = async (context, signal, force = false) => {
        context = accounting.prune(sessionHistory.restore(context));
        const budget = contextBudgetLimitsFor(model);
        const hardLimit =
          model.contextWindow - (start.compaction?.reserveTokens ?? budget.requestHeadroom);
        const state = start.conversation?.window
          ? await call({ type: 'get_protected_context' })
          : null;
        if (state && state.type !== 'protected_context')
          throw new Error('protected context refused');
        const measured = state?.value
          ? withProtectedContext(context, state.value).context
          : context;
        const tokens = meter.measure(measured, model).tokens;
        const historyPlan = sessionHistory.plan(measured, hardLimit);
        if (!force && !historyPlan && tokens <= automaticCompactionThresholdFor({ hardLimit }))
          return context;
        // An automatic compaction carries no command: its id is the execution and its order.
        const owner = {
          commandId: `compaction.${++automaticCompactions}.${start.executionId}`,
          trigger: 'automatic' as const,
        };
        const beforeHash = hashOf(cleanJson(context.messages));
        await call({
          type: 'compaction_report',
          report: { ...owner, phase: 'started', beforeHash, modelCallIds: [] },
        });
        const outer = compactionCalls;
        const calls: string[] = [];
        compactionCalls = calls;
        try {
          let compacted: Context;
          let checkpoint: import('@corral/contracts').ConversationSummary | undefined;
          if (historyPlan) {
            if (!state) throw new Error('protected context refused');
            const before = state;
            const previous = purpose;
            purpose = 'compaction';
            try {
              const withState =
                before.type === 'protected_context' && before.value
                  ? withProtectedContext(context, before.value).context
                  : context;
              const result = await sessionHistory.compact(
                withState,
                historyPlan,
                (request) =>
                  runtime
                    .streamSimple(proxyModel, request, { signal, maxTokens: model.maxTokens })
                    .result(),
                deps.now,
              );
              const after = await call({ type: 'get_protected_context' });
              if (
                before.type !== 'protected_context' ||
                after.type !== 'protected_context' ||
                before.value?.hash !== after.value?.hash
              )
                throw new Error('compaction source revision changed');
              compacted = result.context;
              checkpoint = result.summary;
            } finally {
              purpose = previous;
            }
          } else compacted = await compactRegion(context, signal, force, tokens);
          const confirmation = await call({
            type: 'compaction_report',
            ...(checkpoint ? { summary: checkpoint } : {}),
            report: {
              ...owner,
              phase: 'completed',
              beforeHash,
              afterHash: hashOf(cleanJson(compacted.messages)),
              modelCallIds: calls,
            },
          });
          if (confirmation.type !== 'ack') throw new Error('compaction report refused');
          if (checkpoint) {
            sessionHistory.accept(checkpoint);
            summaries?.add(windowSummaryMessage(checkpoint.text));
          }
          return compacted;
        } catch (error) {
          if (!cancelled)
            await call({
              type: 'compaction_report',
              report: {
                ...owner,
                phase: 'failed',
                beforeHash,
                afterHash: beforeHash,
                modelCallIds: calls,
              },
            });
          if (!historyPlan?.chosen || cancelled)
            throw historyPlan && !cancelled ? sessionHistory.refuse() : error;
          sessionHistory.declineChosen();
        } finally {
          compactionCalls = outer;
        }
        return compactSessionContext!(context, signal, force);
      };
      const compactRegion = async (
        context: Context,
        signal: AbortSignal,
        force: boolean,
        tokens: number,
      ) => {
        const budget = contextBudgetLimitsFor(model);
        const region = selectCompactableRange(
          context.messages,
          force ? 0 : (start.compaction?.keepRecentTokens ?? budget.keepRecentTokens),
        );
        if (!region) throw new Error('context cannot fit without dropping required input');
        const projection = sessionManager.buildSessionProjection();
        const sourceEntries = projection.entries.flatMap((entry) =>
          convertToLlm(entry.messages).map(() => entry.sourceEntry.id),
        );
        const leaf = sessionManager.getLeafId();
        const before = await call({ type: 'get_protected_context' });
        if (before.type !== 'protected_context') throw new Error('protected context refused');
        const summaryContext = before.value
          ? withProtectedContext(context, before.value).context
          : context;
        const previous = purpose;
        purpose = 'compaction';
        try {
          const compacted = await summarizeRegion(
            summaryContext,
            region,
            (context) =>
              runtime
                .streamSimple(proxyModel, context, { signal, maxTokens: model.maxTokens })
                .result(),
            deps.now,
            sessionHistory.readPointers(model.contextWindow),
          );
          const after = await call({ type: 'get_protected_context' });
          if (
            after.type !== 'protected_context' ||
            after.value?.hash !== before.value?.hash ||
            sessionManager.getLeafId() !== leaf
          )
            throw new Error('compaction source revision changed');
          sessionManager.appendCompaction(
            compacted.summary,
            sourceEntries[region.end + 1] ?? null,
            tokens,
            { source: 'corral-dsh', version: 2 },
            true,
            compacted.usage,
          );
          return normalizeContext({
            messages: projectedMessages(sessionManager.buildSessionProjection().messages),
          });
        } finally {
          purpose = previous;
        }
      };
      const prepareSessionRequest = session.agent.prepareRequest;
      session.agent.prepareRequest = async (request, signal) => {
        try {
          const prepared = await prepareSessionRequest?.(request, signal);
          const base = prepared?.context ?? request.context;
          const context = await compactSessionContext!(
            normalizeContext({ messages: projectedMessages(base.messages) }),
            signal ?? cancellation.signal,
          );
          return { ...prepared, context: { ...base, messages: context.messages } };
        } catch (error) {
          // The Pi run ends in this failure (a failed automatic summary, say); a directive
          // waiting in its queue must not continue it.
          endUnfinished();
          throw error;
        }
      };
      const finishTurn = session.agent.finishTurn;
      session.agent.finishTurn = async (turn, signal) => {
        const decision = await finishTurn?.(turn, signal);
        if (completionAccepted || pendingCompaction) return { action: 'end' };
        if (decision || cancelled || endedUnfinished || signal?.aborted)
          return decision ?? undefined;
        if (delegationWaitCallId && isPlainStop(turn.message)) {
          finalReplyModelCallId = undefined;
          try {
            await ack({ type: 'await_delegations', modelCallId: delegationWaitCallId });
          } catch (error) {
            endUnfinished();
            throw error;
          }
          return cancelled || pendingCompaction ? { action: 'end' } : { action: 'continue' };
        }
      };
      const extensionRuntime = loader.getExtensions().runtime;
      const refreshTools = extensionRuntime.refreshTools;
      extensionRuntime.refreshTools = () => {
        try {
          for (const [name, descriptor] of descriptors)
            if (descriptor.source !== 'corral') {
              descriptors.delete(name);
              schemas.delete(name);
            }
          for (const extension of loader.getExtensions().extensions)
            if (extension.path !== '<inline:corral>') wrapExtension(extension);
          refreshTools();
          publishRegistry();
        } catch (error) {
          requiredExtensionFailed = true;
          throw error;
        }
      };
      const uiContext = extensionUi(
        session.extensionRunner.getUIContext(),
        async (request, signal) => {
          if (cancelled || signal?.aborted) return { status: 'cancelled' };
          const requestId = `req_${++nextRequest}`;
          const reply = new Promise<Reply>((resolve) => waiting.set(requestId, resolve));
          const abort = () => send({ type: 'ui_cancel', requestId });
          signal?.addEventListener('abort', abort, { once: true });
          try {
            send({ type: 'ui_request', requestId, request });
            const result = await reply;
            if (result.type !== 'ui_answer') throw new Error('extension UI request refused');
            return result.result;
          } finally {
            signal?.removeEventListener('abort', abort);
          }
        },
        (notice) => {
          notifications = notifications.then(() => ack({ type: 'ui_notice', notice }));
          // Preserve the rejection for the next session boundary without an unhandled promise.
          void notifications.catch(() => {});
        },
      );
      failureCode = 'extension_load_failed';
      const requiredPaths = new Set(
        start.resources.extensions
          .filter((extension) =>
            start.harness.resources.some(
              (resource) =>
                resource.kind === 'extension' &&
                resource.hash === extension.hash &&
                resource.required,
            ),
          )
          .map((extension) => resolve(extension.path)),
      );
      await session.bindExtensions({
        uiContext,
        onError: (error) => {
          if (requiredPaths.has(resolve(error.extensionPath))) requiredExtensionFailed = true;
        },
      });
      await notifications;
      if (requiredExtensionFailed) throw new Error('required extension initialization failed');
      session.setActiveToolsByName(session.getActiveToolNames().filter(toolAllowed));
      failureCode = 'policy_denied';
      // A registered foreign provider could bypass the permit. Never select it implicitly.
      if (session.model?.provider !== 'corral') throw new Error('extension replaced the model');
      const diagnostics = runtime.getRegisteredProviderIds().some((id) => id !== 'corral')
        ? ['unmanaged_provider_registered']
        : [];
      const commands = session.extensionRunner.getRegisteredCommands().map((command) => {
        const resource = start.resources.extensions.find(
          (extension) => resolve(extension.path) === resolve(command.sourceInfo.path),
        );
        if (!resource) throw new Error('unbound extension command');
        const packageName = resource.source
          .slice('extension:'.length, resource.source.lastIndexOf('@'))
          .replace(/^@/, '')
          .replaceAll('/', '-');
        return HarnessCommand.parse({
          name: command.name,
          invocation: command.invocationName,
          alias: `${packageName}:${command.name}`,
          source: resource.source,
          description: command.description ?? '',
          condition: 'startup',
        });
      });
      if (new Set(commands.map((command) => command.alias)).size !== commands.length)
        throw new Error('ambiguous extension command alias');
      const initialTools = registryTools();
      reportedRegistryHash = hashOf(initialTools);
      await ack({
        type: 'harness_report',
        report: {
          ok: true,
          snapshotHash: start.harness.snapshotHash,
          tools: initialTools,
          diagnostics,
          ...(commands.length ? { commands } : {}),
        },
      });
      reported = true;
      publishRegistry();
      let settled = false;
      session.agent.subscribe(async (event) => {
        if (event.type !== 'tool_execution_start' || cancelled) return;
        const proposal = unavailableMcpProposal(event.toolName, start.harness.allowedTools);
        // This event precedes Pi's tool lookup; an absent tool never reaches tool_call.
        // Never put the reply in `authorized` or make the tool available to Pi.
        if (proposal) await call(proposal);
      });
      session.subscribe((event) => {
        if (event.type === 'agent_start') settled = false;
        if (event.type === 'agent_settled') settled = true;
        if (event.type === 'auto_retry_start') purpose = 'retry';
        if (event.type === 'compaction_start') purpose = 'compaction';
        if (event.type === 'auto_retry_end' || event.type === 'compaction_end') purpose = 'turn';
      });
      for (const command of start.resources.startupCommands) {
        const match = /^\/([\w][\w:.-]*)([\s\S]*)$/.exec(command);
        if (!match || (match[2] && !/^\s/.test(match[2])))
          throw new Error('unsupported startup command');
        const selected =
          commands.find((item) => item.alias === match[1]) ??
          commands.find((item) => item.invocation === match[1]);
        if (!selected || ['reload', 'login', 'logout'].includes(selected.invocation))
          throw new Error('unknown or unsupported startup command');
        await session.prompt(`/${selected.invocation}${match[2]}`);
      }
      if (cancelled) throw new Error('cancelled');
      start = {
        ...start,
        inputs: start.inputs.map((input) =>
          input.name === 'brief' && input.artifactVersionId === null
            ? {
                ...input,
                text: input.text.replace(
                  /^\/skill:([^\s]+)(?:[ \t]+(.*))?$/gm,
                  (_match, name: string, rest: string | undefined) => {
                    const skill = start.resources.skills.find((skill) => skill.name === name);
                    if (!skill?.content.trim()) throw new Error('explicit skill is not available');
                    return skill.mode === 'mandatory'
                      ? `Use the required skill ${name} already supplied in the system instructions.\n${rest ?? ''}`
                      : `Corral skill (${name}):\n${skill.content}\n\n${rest ?? ''}`;
                  },
                ),
              }
            : input,
        ),
      };
      // Directives waiting at start are steered before the first prompt; in "all" mode they
      // follow the request text in its first turn, one message each.
      for (const directive of directives.values()) await session.steer(directiveText(directive));
      assignment = sessionAssignment(
        skillIndex ? { ...start, taskBrief: skillIndex.taskBrief } : start,
      );
      await session.prompt(assignment.full, {
        images: start.images?.map((image) => ({
          type: 'image',
          data: image.data,
          mimeType: image.mime,
        })),
      });
      await session.waitForIdle();
      await notifications;
      await requests;
      // A turn that failed ends the execution: the waiting compaction is skipped below.
      while (pendingCompaction && !completionAccepted && !cancelled && !endedUnfinished) {
        const commandId = pendingCompaction;
        pendingCompaction = null;
        const beforeHash = hashOf(cleanJson(session.messages));
        await ack({
          type: 'compaction_report',
          report: { commandId, phase: 'started', beforeHash, modelCallIds: [] },
        });
        compactionCalls = [];
        try {
          if (
            loader
              .getExtensions()
              .extensions.some(
                (extension) =>
                  extension.path !== '<inline:corral>' &&
                  extension.handlers.has('session_before_compact'),
              )
          )
            throw new Error('custom compaction hooks are unsupported for manual compaction');
          await session.compact();
          await requests;
          if (!compactionCalls.length) throw new Error('compaction needs a model request');
          await ack({
            type: 'compaction_report',
            report: {
              commandId,
              phase: 'completed',
              beforeHash,
              afterHash: hashOf(cleanJson(session.messages)),
              modelCallIds: compactionCalls,
            },
          });
        } catch {
          if (hashOf(cleanJson(session.messages)) !== beforeHash)
            throw new Error('failed compaction changed context');
          if (!cancelled)
            await ack({
              type: 'compaction_report',
              report: {
                commandId,
                phase: 'failed',
                beforeHash,
                afterHash: beforeHash,
                modelCallIds: compactionCalls,
              },
            });
        } finally {
          compactionCalls = null;
        }
        if (cancelled) break;
        await session.prompt(
          'Continue the same unfinished assigned task with the existing criteria and permissions. This continuation grants no new permission.',
        );
        await session.waitForIdle();
        await notifications;
        await requests;
      }
      if (pendingCompaction && !cancelled) {
        await ack({
          type: 'compaction_report',
          report: { commandId: pendingCompaction, phase: 'skipped', modelCallIds: [] },
        });
        pendingCompaction = null;
      }
      if (requiredExtensionFailed) throw new Error('required extension failed');
      if (!settled) throw new Error('SDK did not settle');
      const last = [...session.messages]
        .reverse()
        .find((m): m is AssistantMessage => m.role === 'assistant');
      if (!cancelled && !completionAccepted && last?.stopReason === 'stop' && lastPrepared)
        await call({
          type: 'checkpoint_context',
          ...checkpointContext(
            {
              messages: [
                ...lastPrepared.messages,
                { ...last, provider: model.provider, model: model.id, api: model.api },
              ],
            },
            'pi-sdk',
            project,
            summaries,
          ),
        });
      await shutdown();
      await registryUpdates;
      if (requiredExtensionFailed) throw new Error('required extension shutdown failed');
      const outcome =
        cancelled || last?.stopReason === 'aborted'
          ? 'cancelled'
          : !last || last.stopReason === 'error'
            ? 'failed'
            : 'succeeded';
      send({
        type: 'settled',
        outcome,
        ...(outcome === 'failed' && sessionHistory.failure
          ? { contextPreparationFailed: sessionHistory.failure }
          : {}),
        ...(outcome === 'succeeded' && finalReplyModelCallId
          ? { finalTextModelCallId: finalReplyModelCallId }
          : {}),
        ...(outcome === 'failed' && last?.errorMessage ? settledFailure(last.errorMessage) : {}),
      });
    } catch {
      try {
        await shutdown();
      } catch {
        /* Process shutdown remains the final cleanup fence. */
      }
      if (!reported && !cancelled) {
        try {
          await ack({
            type: 'harness_report',
            report: { ok: false, snapshotHash: start.harness.snapshotHash, code: failureCode },
          });
        } catch {
          /* The host may already have closed the execution. */
        }
      }
      send({
        type: 'settled',
        outcome: cancelled ? 'cancelled' : 'failed',
        ...(!cancelled && sessionHistory.failure
          ? { contextPreparationFailed: sessionHistory.failure }
          : {}),
        error: 'harness execution failed',
      });
    } finally {
      try {
        await shutdown();
      } catch {
        /* The worker exit closes remaining owned resources. */
      }
      session?.dispose();
      waiting.clear();
      port.kill();
    }
  }
}

function failedMessage(stopReason: 'error' | 'aborted', timestamp: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: 'corral-proxy',
    provider: 'corral',
    model: 'unavailable',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    errorMessage: 'Corral request refused or interrupted',
    timestamp,
  };
}
