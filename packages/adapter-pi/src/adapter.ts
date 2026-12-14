import { createHash } from 'node:crypto';
import {
  type AgentAdapter,
  type AgentHandle,
  type AgentHost,
  type AgentSettlement,
  type AgentStartInput,
  type DeliveredDirective,
  EffectiveHarnessSnapshot,
  FILE_TOOLS,
  type ModelProfileSnapshot,
  ModelRequestRecord,
  matchesRoleMcpSelection,
  ROLE_SKILLS_MINIMAL_BINDING,
} from '@corral/contracts';
import type { Channel } from './channel.ts';
import type { EndpointSpec } from './endpoint.ts';
import { providerFailure } from './ported/dsh/retry.ts';
import {
  LEGACY_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SdkResources,
  SdkWorkerFrame,
  WorkerFrame,
  type WorkerTool,
} from './protocol.ts';

// Host side of the Pi worker. The adapter turns worker frames into AgentHost calls,
// in order, so request permits, observations and authorizations commit before tool invocation.
// A tool's result may wait for another execution; that wait must not retain a dead worker.
// A worker that breaks the protocol, speaks for another execution or exits early fails its
// execution; it never completes one.

export interface PiAdapterOptions {
  hookInvoked?(input: AgentStartInput, hash: string, entry: string, event: 'session_start'): void;
  mcpDispatched?(input: AgentStartInput, serverId: string, tool?: string): void;
  /** A fresh worker for one execution (spawned when needed). */
  spawn(input: AgentStartInput): Channel;
  spawnSdk?(input: AgentStartInput, resources: SdkResources): Channel;
  harness?(input: AgentStartInput): Promise<SdkResources>;
  /** Access token for the provider of this model, asked per request; null for keyless. */
  credentials(model: ModelProfileSnapshot): Promise<string | null>;
  /** How long a cancelled worker may take to stop before it is terminated. */
  cancelGraceMs?: number;
  /** The OpenAI-compatible endpoint behind this model, if it is one; no keys in it. */
  endpoint?(model: ModelProfileSnapshot): EndpointSpec | null;
}

type WorkerModel = {
  contextWindow?: number;
  provider: string;
  modelId: string;
  auth: ModelProfileSnapshot['auth'];
  endpoint?: EndpointSpec;
};

const INVALID = 'the model worker sent an invalid message';

export class PiAgentAdapter implements AgentAdapter {
  private readonly options: PiAdapterOptions;

  constructor(options: PiAdapterOptions) {
    this.options = options;
  }

  async start(input: AgentStartInput, host: AgentHost): Promise<AgentHandle> {
    let resources: SdkResources | undefined;
    const binding =
      input.role.harness ??
      (input.role.skills !== undefined ? ROLE_SKILLS_MINIMAL_BINDING : undefined);
    // An advisor starts without its role's work style (features/advisor.md, 계약), so it runs on
    // the core worker only; one handed a work style is a host error, not an SDK execution.
    if (
      input.assignment.kind === 'advisor' &&
      (binding || input.harness || input.role.mcpTools !== undefined)
    )
      throw new Error('an advisor runs without a work style');
    if (input.assignment.kind === 'advisor' && !host.nextReview)
      throw new Error('the host gives this advisor no reviews');
    if (binding || input.role.mcpTools?.length) {
      if (
        !binding ||
        !input.harness ||
        !this.options.spawnSdk ||
        !this.options.harness ||
        !host.reportHarness ||
        !host.pendingDirectives ||
        !host.beginNativeTool ||
        !host.finishNativeTool ||
        !EffectiveHarnessSnapshot.safeParse(input.harness).success ||
        input.harness.binding.profileId !== binding.profileId ||
        input.harness.binding.revision !== binding.revision ||
        (!input.role.harness && input.harness.policy !== 'strict') ||
        !matchesRoleMcpSelection(input.role, input.harness)
      )
        throw new Error('the harness runtime is unavailable or unresolved');
      try {
        resources = SdkResources.parse(await this.options.harness(input));
        if (this.options.hookInvoked && resources.extensions.some((r) => r.entry))
          resources.recordHookInvocations = true;
        if (this.options.mcpDispatched && resources.mcp?.length) resources.recordMcpDispatch = true;
      } catch {
        throw new Error('harness resources could not be prepared');
      }
    } else if (input.harness) throw new Error('unexpected harness snapshot');
    if (input.model.workerIsolation && resources) {
      if (
        input.harness?.policy !== 'strict' ||
        resources.extensions.length ||
        resources.mcp?.length ||
        resources.startupCommands.length ||
        input.harness.projectTools?.checkIds.length ||
        input.harness.projectTools?.lspServerIds.length
      )
        throw new Error(
          'Linux isolation supports content-only strict harnesses; native execution is unavailable',
        );
      resources = { ...resources, cwd: '/home/worker' };
    }
    const { provider, modelId } = input.model;
    if (input.mode !== 'live' || !provider || !modelId) {
      throw new Error('the Pi adapter runs live models only');
    }
    const endpoint = this.options.endpoint?.(input.model) ?? undefined;
    return new WorkerExecution(
      input,
      host,
      this.options,
      {
        provider,
        modelId,
        auth: input.model.auth,
        ...(input.model.contextPolicy
          ? { contextWindow: input.model.contextPolicy.contextWindow }
          : {}),
        ...(endpoint ? { endpoint } : {}),
      },
      resources,
    ).handle;
  }
}

class WorkerExecution {
  readonly handle: AgentHandle;
  private state: 'starting' | 'running' | 'done' = 'starting';
  private queue: Promise<void> = Promise.resolve();
  private readonly channel: Channel;
  private readonly settlement: Promise<AgentSettlement>;
  private resolve!: (settlement: AgentSettlement) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pendingSettlement: AgentSettlement | null = null;
  private transportExited = false;
  private modelDispatched: string | false = false;
  private publicChunkCall: string | null = null;
  private transportOwnsRetry = false;
  private signInFailed = false;
  private readonly uiRequests = new Map<string, AbortController>();
  private pendingCompaction: string | null = null;
  private readonly uiRequestIds = new Set<string>();

  private readonly input: AgentStartInput;
  private readonly host: AgentHost;
  private readonly options: PiAdapterOptions;
  private readonly model: WorkerModel;
  private readonly resources: SdkResources | undefined;

  constructor(
    input: AgentStartInput,
    host: AgentHost,
    options: PiAdapterOptions,
    model: WorkerModel,
    resources?: SdkResources,
  ) {
    this.input = input;
    this.host = host;
    this.options = options;
    this.model = model;
    this.resources = resources;
    this.settlement = new Promise((resolve) => {
      this.resolve = resolve;
    });
    try {
      this.channel = resources ? options.spawnSdk!(input, resources) : options.spawn(input);
    } catch (error) {
      throw new Error(
        `the model worker could not start: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    this.channel.onModelTransport?.((id, status) => {
      const recorded = this.queue.then(async () => {
        if (this.state === 'done' || this.pendingSettlement) return;
        this.modelDispatched = status === 'started' ? id : false;
        if (status === 'started') await this.host.modelRequestDispatched?.(id);
        else await this.host.modelRequestNotDispatched?.(id, status);
      });
      this.queue = recorded.catch(() => this.violation());
      return recorded;
    });
    this.channel.onFrame((raw) => {
      this.queue = this.queue.then(() => this.receive(raw)).catch(() => this.violation());
    });
    this.channel.onExit((code, cleanupConfirmed = true, loss) => {
      this.transportExited = true;
      // Drain already-received IPC before deciding whether the worker supplied a result.
      void this.queue.finally(() => {
        this.finish(
          !cleanupConfirmed
            ? {
                outcome: 'failed',
                terminationMode: 'unconfirmed',
                error: 'termination_unconfirmed',
              }
            : (this.pendingSettlement ?? {
                outcome: 'failed',
                automaticRetry: false,
                ...(this.state === 'running' && this.modelDispatched && !this.transportOwnsRetry
                  ? { interruption: { kind: loss ?? ('adapter_worker_lost' as const) } }
                  : {}),
                error: `the model worker stopped unexpectedly (${code === null ? 'killed' : `exit ${code}`})`,
              }),
        );
      });
    });
    this.handle = {
      ...(host.reportCompaction
        ? {
            requestCompaction: (commandId: string) => {
              this.pendingCompaction = commandId;
              if (this.state === 'running' && !this.pendingSettlement) {
                this.send({ type: 'compact', commandId });
                this.pendingCompaction = null;
              }
            },
          }
        : {}),
      cancel: (reason) => this.cancel(reason),
      waitForSettlement: () => this.settlement,
      pushDirective: (directive: DeliveredDirective) => {
        if (this.state === 'running' && !this.pendingSettlement)
          this.send({ type: 'directive', ...directive });
      },
      interrupt: (directive: DeliveredDirective) => {
        if (this.state === 'running' && !this.pendingSettlement)
          this.send({ type: 'interrupt', ...directive });
      },
      ...(input.assignment.kind === 'advisor'
        ? {
            endReview: (reviewId: string) => {
              if (this.state === 'running' && !this.pendingSettlement)
                this.send({ type: 'end_review', reviewId });
            },
          }
        : {}),
    };
  }

  private send(frame: Record<string, unknown>) {
    this.channel.send({
      ...frame,
      protocolVersion: this.resources ? PROTOCOL_VERSION : LEGACY_PROTOCOL_VERSION,
      executionId: this.input.executionId,
    });
  }

  private finish(settlement: AgentSettlement) {
    if (this.state === 'done') return;
    this.state = 'done';
    for (const controller of this.uiRequests.values()) controller.abort();
    this.uiRequests.clear();
    if (this.timer) clearTimeout(this.timer);
    this.resolve(settlement);
  }

  private violation() {
    if (this.state === 'done') return;
    this.pendingSettlement = { outcome: 'failed', error: INVALID };
    this.waitForExit();
    this.channel.kill();
  }

  private waitForExit() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        this.finish({
          outcome: 'failed',
          terminationMode: 'unconfirmed',
          error: 'termination_unconfirmed',
        });
      },
      Math.min(this.options.cancelGraceMs ?? 1_000, 1_000),
    );
  }

  private async cancel(reason: string) {
    if (this.state === 'done' || this.pendingSettlement) return;
    for (const controller of this.uiRequests.values()) controller.abort();
    this.send({ type: 'cancel', reason });
    this.timer = setTimeout(
      () => {
        if (this.state === 'done') return;
        this.pendingSettlement = {
          outcome: 'cancelled',
          error: 'the model worker did not stop in time and was terminated',
          terminationMode: 'forced',
        };
        this.waitForExit();
        this.channel.kill();
      },
      Math.min(this.options.cancelGraceMs ?? 9_000, 9_000),
    );
  }

  private async executeTool(requestId: string, toolCallId: string) {
    try {
      const outcome = await this.host.executeTool(toolCallId);
      if (this.transportExited || this.state !== 'running' || this.pendingSettlement) return;
      this.send({
        type: 'tool_result',
        requestId,
        ok: outcome.ok,
        ...(outcome.ok ? { result: outcome.result } : { reason: outcome.error.message }),
      });
    } catch (error) {
      if (this.transportExited || this.state !== 'running' || this.pendingSettlement) return;
      this.send({ type: 'tool_result', requestId, ok: false, reason: reasonOf(error) });
    }
  }

  private async nextReview(requestId: string) {
    const live = () => !this.transportExited && this.state === 'running' && !this.pendingSettlement;
    try {
      const review = (await this.host.nextReview?.()) ?? null;
      if (!live()) return;
      this.send({
        type: 'review',
        requestId,
        review: review
          ? {
              reviewId: review.reviewId,
              targetExecutionId: review.targetExecutionId,
              text: review.text,
              maxRequests: review.maxRequests,
            }
          : null,
      });
    } catch (error) {
      if (live()) this.send({ type: 'refused', requestId, reason: reasonOf(error) });
    }
  }

  private async receive(raw: unknown) {
    if (this.state === 'done' || this.pendingSettlement) return;
    const parsed = (this.resources ? SdkWorkerFrame : WorkerFrame).safeParse(raw);
    if (!parsed.success) return this.violation();
    const frame = parsed.data;
    if (frame.type === 'ready') {
      if (this.state !== 'starting') return this.violation();
      this.state = 'running';
      const { role } = this.input;
      const advisor = this.input.assignment.kind === 'advisor';
      this.send({
        type: 'start',
        ...(this.input.meeting ? { meeting: this.input.meeting } : {}),
        model: this.model,
        ...(this.input.model.reasoning
          ? { reasoningCapabilities: this.input.model.reasoning }
          : {}),
        role: {
          name: role.name,
          prompt: role.prompt,
          outputContract: role.outputContract,
          ...(role.imageProfile ? { imageProfile: role.imageProfile } : {}),
          ...(role.answer ? { answer: role.answer } : {}),
        },
        ...(this.input.stepInstruction ? { stepInstruction: this.input.stepInstruction } : {}),
        inputs: this.input.inputs.map(({ name, artifactVersionId, text }) => ({
          name,
          artifactVersionId,
          text,
        })),
        ...(this.input.model.contextPolicy
          ? {
              compaction: {
                reserveTokens: this.input.model.contextPolicy.reserveTokens,
                keepRecentTokens: this.input.model.contextPolicy.keepRecentTokens,
              },
            }
          : {}),
        criteriaVersionId: this.input.criteriaVersionId,
        // An advisor reads only its review input (features/advisor.md, 계약): the run's images,
        // the earlier conversation and a resumed context are the watched role's, not its own.
        ...(this.input.resumeContext && !advisor
          ? { resumeContext: this.input.resumeContext }
          : {}),
        ...(this.input.conversation && !this.input.resumeContext && !advisor
          ? { conversation: this.input.conversation }
          : {}),
        ...(this.input.taskBrief ? { taskBrief: this.input.taskBrief } : {}),
        ...(this.input.images?.length && !advisor ? { images: this.input.images } : {}),
        ...(this.input.teamPlanOwner ? { teamPlanOwner: true } : {}),
        round: this.input.round,
        // Only the tools this role may use, and that its links make meaningful, are offered;
        // the host still checks every call.
        tools: this.resources
          ? [
              ...offeredTools(this.input).filter(
                (name) =>
                  name === 'report_claims' || this.input.harness?.allowedTools.includes(name),
              ),
              ...(this.input.harness?.allowedTools.includes('read') &&
              (this.input.role.allowedWorkTools.includes('read_file') ||
                this.input.harness.resources.some((resource) => resource.kind === 'skill'))
                ? ['read']
                : []),
              ...(this.input.harness?.allowedTools.includes('write') &&
              role.editingMode !== 'hashline' &&
              role.allowedWorkTools.includes('write_file')
                ? ['write']
                : []),
              ...(this.input.harness?.allowedTools.includes('edit') &&
              role.editingMode !== 'hashline' &&
              role.allowedWorkTools.includes('write_file') &&
              role.allowedWorkTools.includes('read_file')
                ? ['edit']
                : []),
              ...(this.input.harness?.allowedTools.includes('run_check') &&
              this.input.harness.projectTools?.checkIds.length
                ? ['run_check']
                : []),
              ...(this.input.harness?.allowedTools.includes('lsp_query') &&
              role.allowedWorkTools.includes('read_file') &&
              this.input.harness.projectTools?.lspServerIds.length
                ? ['lsp_query']
                : []),
            ]
          : this.input.assignment.kind === 'advisor'
            ? advisorTools(this.input)
            : offeredTools(this.input),
        assignment:
          this.input.assignment.kind === 'delegated'
            ? { kind: 'delegated', brief: this.input.assignment.brief }
            : this.input.assignment.kind === 'question'
              ? {
                  kind: 'question',
                  questionId: this.input.assignment.questionId,
                  body: this.input.assignment.body,
                  ...(this.input.assignment.reviewArtifactVersionId
                    ? { reviewArtifactVersionId: this.input.assignment.reviewArtifactVersionId }
                    : {}),
                }
              : this.input.assignment.kind === 'advisor'
                ? { kind: 'advisor', watches: this.input.assignment.watches }
                : { kind: 'scheduled' },
        ...(this.input.item ? { item: this.input.item } : {}),
        delegateTo: this.input.capabilities.delegateTo,
        askTo: this.input.capabilities.askTo,
        ...(this.input.capabilities.replyToChildren ? { replyToChildren: true } : {}),
        ...(this.resources
          ? {
              harness: this.input.harness,
              ...(role.mcpTools !== undefined ? { roleMcpSelection: true } : {}),
              resources: this.resources,
              ...(this.input.model.contextPolicy
                ? {
                    compaction: {
                      reserveTokens: this.input.model.contextPolicy.reserveTokens,
                      keepRecentTokens: this.input.model.contextPolicy.keepRecentTokens,
                    },
                  }
                : {}),
            }
          : {}),
      });
      if (this.pendingCompaction) {
        this.send({ type: 'compact', commandId: this.pendingCompaction });
        this.pendingCompaction = null;
      }
      if (this.host.pendingDirectives)
        for (const directive of this.host.pendingDirectives())
          this.send({ type: 'directive', ...directive });
      return;
    }
    if (this.state !== 'running' || frame.executionId !== this.input.executionId) {
      return this.violation();
    }

    switch (frame.type) {
      case 'compaction_report': {
        try {
          if (
            !this.host.reportCompaction &&
            (frame.summary || frame.report.trigger !== 'automatic')
          )
            throw new Error('compaction unavailable');
          await this.host.reportCompaction?.(frame.report, frame.summary);
          this.send({ type: 'ack', requestId: frame.requestId });
        } catch {
          this.send({
            type: 'refused',
            requestId: frame.requestId,
            reason: 'compaction report refused',
          });
        }
        return;
      }
      case 'checkpoint_context': {
        try {
          this.send({
            type: 'runtime_checkpoint',
            requestId: frame.requestId,
            value: (await this.host.checkpointContext?.(frame.value, frame.bytes)) ?? null,
          });
        } catch {
          this.send({
            type: 'refused',
            requestId: frame.requestId,
            reason: 'runtime checkpoint unavailable',
          });
        }
        return;
      }
      case 'get_protected_context': {
        try {
          this.send({
            type: 'protected_context',
            requestId: frame.requestId,
            value: this.host.protectedContext?.() ?? null,
          });
        } catch {
          this.send({
            type: 'refused',
            requestId: frame.requestId,
            reason: 'protected context unavailable',
          });
        }
        return;
      }
      case 'ui_request': {
        if (this.uiRequestIds.has(frame.requestId)) return this.violation();
        this.uiRequestIds.add(frame.requestId);
        const controller = new AbortController();
        this.uiRequests.set(frame.requestId, controller);
        try {
          if (!this.host.requestExtensionUi) throw new Error('extension UI unavailable');
          // Human input must not block the queue that carries its abort and the worker's exit.
          const result = this.host.requestExtensionUi(frame.request, {
            get aborted() {
              return controller.signal.aborted;
            },
            onCancel: (listener) => {
              controller.signal.addEventListener('abort', listener, { once: true });
              return () => controller.signal.removeEventListener('abort', listener);
            },
          });
          void result
            .then(
              (answer) => {
                if (this.state === 'running' && !this.pendingSettlement)
                  this.send({ type: 'ui_answer', requestId: frame.requestId, result: answer });
              },
              () => {
                if (this.state === 'running' && !this.pendingSettlement)
                  this.send({
                    type: 'refused',
                    requestId: frame.requestId,
                    reason: 'extension UI unavailable',
                  });
              },
            )
            .finally(() => this.uiRequests.delete(frame.requestId));
        } catch {
          this.uiRequests.delete(frame.requestId);
          this.send({
            type: 'refused',
            requestId: frame.requestId,
            reason: 'extension UI unavailable',
          });
        }
        return;
      }
      case 'ui_cancel':
        this.uiRequests.get(frame.requestId)?.abort();
        return;
      case 'ui_notice':
        try {
          if (!this.host.notifyExtensionUi) throw new Error('extension UI unavailable');
          await this.host.notifyExtensionUi(frame.notice);
          this.send({ type: 'ack', requestId: frame.requestId });
        } catch {
          this.send({
            type: 'refused',
            requestId: frame.requestId,
            reason: 'extension UI unavailable',
          });
        }
        return;
      case 'hook_invoked':
        if (
          !this.resources?.extensions.some((r) => r.hash === frame.hash && r.entry === frame.entry)
        )
          return this.violation();
        this.options.hookInvoked?.(this.input, frame.hash, frame.entry, frame.event);
        this.send({ type: 'ack', requestId: frame.requestId });
        return;
      case 'mcp_dispatched':
        if (!this.resources?.mcp?.some((m) => m.server.id === frame.serverId))
          return this.violation();
        this.options.mcpDispatched?.(this.input, frame.serverId, frame.tool);
        this.send({ type: 'ack', requestId: frame.requestId });
        return;
      case 'mcp_authorization':
        try {
          if (!this.resources || !this.host.mcpAuthorization) throw new Error('unavailable');
          const token = await this.host.mcpAuthorization(frame.serverId, frame.challenge);
          this.send({
            type: 'mcp_authorization',
            requestId: frame.requestId,
            ...(token ? { token } : {}),
          });
        } catch {
          this.send({
            type: 'refused',
            requestId: frame.requestId,
            reason: 'MCP authorization unavailable',
          });
        }
        return;
      case 'harness_report':
      case 'harness_tools':
      case 'request_record':
      case 'request_attachments':
      case 'native_tool_start':
      case 'native_tool_finish': {
        try {
          if (frame.type === 'harness_report') await this.host.reportHarness!(frame.report);
          else if (frame.type === 'harness_tools')
            await this.host.updateHarnessTools!(frame.update);
          else if (frame.type === 'request_record') {
            if (!this.host.recordProviderPayload)
              throw new Error('provider request recording unavailable');
            await this.host.recordProviderPayload({
              modelCallId: frame.modelCallId,
              payloadHash: frame.payloadHash,
              payloadBytes: frame.payloadBytes,
              ...(frame.skills ? { skills: frame.skills } : {}),
              ...(frame.reasoning ? { reasoning: frame.reasoning } : {}),
              ...(frame.contextUsage ? { contextUsage: frame.contextUsage } : {}),
            });
          } else if (frame.type === 'request_attachments') {
            if (!this.host.recordSentAttachments)
              throw new Error('attachment recording unavailable');
            await this.host.recordSentAttachments({
              modelCallId: frame.modelCallId,
              attachments: frame.attachments,
            });
          } else if (frame.type === 'native_tool_start')
            await this.host.beginNativeTool!(frame.toolCallId, frame.argsHash);
          else await this.host.finishNativeTool!(frame.toolCallId, frame.outcome);
          this.send({ type: 'ack', requestId: frame.requestId });
        } catch (error) {
          this.send({ type: 'refused', requestId: frame.requestId, reason: reasonOf(error) });
        }
        return;
      }
      case 'request_not_dispatched':
        if (!this.channel.onModelTransport)
          await this.host.modelRequestNotDispatched?.(frame.modelCallId, frame.reason);
        return;
      case 'request_dispatched':
        if (!this.channel.onModelTransport) this.modelDispatched = frame.modelCallId;
        if (this.resources && !('requestId' in frame)) return this.violation();
        try {
          if (!this.channel.onModelTransport)
            await this.host.modelRequestDispatched?.(frame.modelCallId);
          if ('requestId' in frame) this.send({ type: 'ack', requestId: frame.requestId });
        } catch (error) {
          if ('requestId' in frame)
            this.send({ type: 'refused', requestId: frame.requestId, reason: reasonOf(error) });
          else throw error;
        }
        return;
      case 'prepare_request': {
        this.modelDispatched = false;
        this.publicChunkCall = null;
        this.transportOwnsRetry = (frame.retryIndex ?? 0) > 0;
        this.signInFailed = false;
        try {
          if (this.resources && !('purpose' in frame)) return this.violation();
          const permit = await this.host.prepareModelRequest(
            'purpose' in frame
              ? ModelRequestRecord.parse({
                  purpose: frame.purpose,
                  runtime: frame.runtime,
                  directiveIds: frame.directiveIds,
                  contextHash: frame.contextHash,
                  contextBytes: frame.contextBytes,
                  sections: frame.sections,
                  ...(frame.contextEstimate ? { contextEstimate: frame.contextEstimate } : {}),
                  ...(frame.contextUsage ? { contextUsage: frame.contextUsage } : {}),
                })
              : frame.record,
            {
              ...(frame.presentQuestionIds ? { presentQuestionIds: frame.presentQuestionIds } : {}),
              ...(frame.claimReportOffered ? { claimReportOffered: true } : {}),
            },
          );
          let apiKey: string | null;
          try {
            apiKey = await this.options.credentials(this.input.model);
          } catch (error) {
            this.signInFailed = true;
            await this.host.modelRequestNotDispatched?.(permit.modelCallId, 'adapter_refused');
            throw error;
          }
          this.send({
            type: 'permit',
            requestId: frame.requestId,
            modelCallId: permit.modelCallId,
            maxOutputTokens: permit.maxOutputTokens,
            ...(frame.logicalRequestId
              ? { logicalRequestId: frame.logicalRequestId, retryIndex: frame.retryIndex ?? 0 }
              : {}),
            sessionId: createHash('sha256')
              .update(
                JSON.stringify({
                  session:
                    this.input.sessionId ?? this.input.meeting?.sessionId ?? this.input.runId,
                  role: this.input.role.id,
                  participant: this.input.meeting?.participantId ?? null,
                  profile: this.input.modelProfile,
                  // Ultra candidates are gone; null keeps the provider cache key unchanged.
                  candidate: null,
                  harness: this.input.harness ?? null,
                }),
              )
              .digest('hex'),
            cacheRetention: this.input.model.cachePolicy?.retention ?? 'short',
            purpose: 'purpose' in frame ? frame.purpose : (frame.record?.purpose ?? 'turn'),
            directives: permit.directives,
            ...(permit.parentQuestions ? { parentQuestions: permit.parentQuestions } : {}),
            ...(permit.reasoning ? { reasoning: permit.reasoning } : {}),
            apiKey,
          });
        } catch (error) {
          if (
            error instanceof Error &&
            ['REASONING_STALE', 'CONTEXT_STALE'].includes(error.message)
          )
            this.send({
              type: 'reprepare',
              requestId: frame.requestId,
              directives: this.host.pendingDirectives?.() ?? [],
            });
          else this.send({ type: 'refused', requestId: frame.requestId, reason: reasonOf(error) });
        }
        return;
      }
      case 'authorize_tool': {
        try {
          const decision = await this.host.authorizeTool({
            name: frame.name,
            args: frame.args,
            ...(frame.parentToolCallId ? { parentToolCallId: frame.parentToolCallId } : {}),
            ...(frame.intent ? { intent: frame.intent } : {}),
          });
          this.send({
            type: 'tool_authorization',
            requestId: frame.requestId,
            ok: decision.ok,
            toolCallId: decision.toolCallId,
            ...(decision.ok ? {} : { reason: decision.error.message }),
          });
        } catch (error) {
          this.send({
            type: 'tool_authorization',
            requestId: frame.requestId,
            ok: false,
            toolCallId: 'tool_refused',
            reason: reasonOf(error),
          });
        }
        return;
      }
      case 'next_review': {
        if (this.resources || this.input.assignment.kind !== 'advisor' || !this.host.nextReview)
          return this.violation();
        // The wait for the next review must not block the queue that carries the worker's exit.
        void this.nextReview(frame.requestId);
        return;
      }
      case 'execute_tool': {
        // Invoke after earlier observations/authorization, but let exit/settled frames pass
        // while ask or await_tasks is pending. The Coordinator owns effect cancellation.
        void this.executeTool(frame.requestId, frame.toolCallId).catch(() => this.violation());
        return;
      }
      case 'observe':
        await this.host
          .observe({
            kind: 'model_completed',
            modelCallId: frame.modelCallId,
            text: frame.text,
            usage: frame.usage,
            ...(frame.rawUsage ? { rawUsage: frame.rawUsage } : {}),
            ...(frame.interrupted ? { interrupted: true as const } : {}),
            ...(frame.failed ? { failed: true as const } : {}),
          })
          .catch(() => {});
        return;
      case 'stream':
        if (frame.modelCallId === this.modelDispatched && frame.text.trim())
          this.publicChunkCall = frame.modelCallId;
        this.host.streamText({
          modelCallId: frame.modelCallId,
          chunkIndex: frame.chunkIndex,
          text: frame.text,
        });
        return;
      case 'settled': {
        const failure = frame.failure ?? providerFailure(frame.error);
        const cause =
          failure.code === 'UNKNOWN' && 'cause' in failure && failure.cause
            ? failure.cause.toUpperCase()
            : failure.status !== null
              ? `HTTP ${failure.status} (${failure.code})`
              : failure.code !== 'UNKNOWN'
                ? failure.code
                : null;
        this.pendingSettlement = {
          outcome: frame.outcome,
          ...(frame.outcome === 'failed' && (frame.failure || frame.error)
            ? { automaticRetry: false as const }
            : {}),
          ...(frame.outcome === 'failed' &&
          this.modelDispatched &&
          !this.transportOwnsRetry &&
          failure.status !== null &&
          failure.status < 400 &&
          ((failure.code === 'TRANSPORT' && failure.status !== null) ||
            (failure.code === 'UNKNOWN' &&
              (failure.cause === 'connection_lost' ||
                (failure.cause === 'no_answer' && this.publicChunkCall === this.modelDispatched))))
            ? { interruption: { kind: 'provider_stream_cut' as const } }
            : {}),
          ...(frame.finalTextModelCallId
            ? { finalTextModelCallId: frame.finalTextModelCallId }
            : {}),
          ...(failure.code === 'QUOTA' && failure.resetAt
            ? { usageLimit: { resetAt: failure.resetAt } }
            : {}),
          ...(frame.error || frame.contextPreparationFailed
            ? {
                error:
                  frame.contextPreparationFailed === 'input_limit'
                    ? 'required input exceeds the model input limit'
                    : frame.contextPreparationFailed
                      ? 'the conversation summary could not be prepared'
                      : this.signInFailed
                        ? 'the model request failed: AUTH'
                        : cause
                          ? `the model request failed: ${cause}`
                          : 'the model worker reported a request failure',
              }
            : {}),
        };
        this.waitForExit();
        return;
      }
    }
  }
}

function offeredTools(input: AgentStartInput): WorkerTool[] {
  const { role, capabilities, assignment } = input;
  const may = (tool: string) =>
    (role.allowedCollaborationTools as readonly string[]).includes(tool);
  const tools: WorkerTool[] = [];
  if (
    input.sessionId &&
    !input.meeting &&
    assignment.kind !== 'advisor' &&
    !role.externalAgentId &&
    role.allowedWorkTools.includes('recall')
  )
    tools.push('recall');
  if (role.allowedWorkTools.includes('search')) tools.push('search');
  if (role.allowedWorkTools.includes('read_document')) tools.push('read_document');
  // a final-reply role publishes its answer by replying, never through these tools.
  const replies = role.answer === 'final_reply';
  if (role.allowedWorkTools.includes('write_artifact') && !replies) tools.push('write_artifact');
  if (role.allowedWorkTools.includes('preview_file') && role.allowedWorkTools.includes('read_file'))
    tools.push('preview_file');
  if (input.harness?.policy === 'trusted-native' && input.taskBrief?.taskScope !== 'review_only') {
    if (role.allowedWorkTools.includes('preview_app')) tools.push('preview_app');
    if (role.allowedWorkTools.includes('preview_action')) tools.push('preview_action');
  }
  if (
    role.allowedWorkTools.includes('generate_image') &&
    role.imageProfile &&
    input.taskBrief?.taskScope !== 'review_only'
  )
    tools.push('generate_image');
  for (const file of FILE_TOOLS) if (role.allowedWorkTools.includes(file)) tools.push(file);
  if (
    role.allowedWorkTools.includes('read_batch') &&
    (role.allowedWorkTools.includes('read_file') || role.allowedWorkTools.includes('list_files'))
  )
    tools.push('read_batch');
  if (
    !input.meeting &&
    role.allowedWorkTools.includes('code_graph') &&
    role.allowedWorkTools.includes('read_file') &&
    (!input.harness || input.harness.allowedTools.includes('read_file'))
  )
    tools.push('code_graph');
  if (
    role.allowedWorkTools.includes('run_command') &&
    input.harness?.policy === 'trusted-native' &&
    input.taskBrief?.taskScope !== 'review_only'
  )
    tools.push('run_command');
  if (role.editingMode === 'hashline' && role.allowedWorkTools.includes('read_file')) {
    tools.push('read_hashline');
    if (
      role.allowedWorkTools.includes('write_file') &&
      input.taskBrief?.taskScope !== 'review_only'
    )
      tools.push('edit_hashline');
  }
  if (!input.meeting && assignment.kind !== 'advisor') tools.push('report_claims');
  if (may('update_plan')) tools.push('update_plan');
  if (may('ask_user')) tools.push('ask_user');
  if (may('read_artifact')) tools.push('read_artifact');
  if (may('spawn_subagents') && capabilities.delegateTo.length > 0) tools.push('spawn_subagents');
  if (may('await_tasks') && capabilities.delegateTo.length > 0) tools.push('await_tasks');
  if (may('ask') && capabilities.askTo.length > 0) tools.push('ask');
  if (may('reply') && (assignment.kind === 'question' || capabilities.replyToChildren))
    tools.push('reply');
  if (may('submit_result') && assignment.kind !== 'question' && !replies)
    tools.push('submit_result');
  return tools;
}

const ADVISOR_READ_TOOLS: readonly WorkerTool[] = [
  'search',
  'read_document',
  'list_files',
  'read_file',
];

/**
 * An advisor's tools are what its role was given (the Coordinator's advisor role): its read tools,
 * `read_artifact` and `advise`. No working tool is offered, whatever else the role lists.
 */
function advisorTools(input: AgentStartInput): WorkerTool[] {
  const { role } = input;
  return [
    ...ADVISOR_READ_TOOLS.filter((tool) =>
      (role.allowedWorkTools as readonly string[]).includes(tool),
    ),
    ...(['read_artifact', 'advise'] as const).filter((tool) =>
      (role.allowedCollaborationTools as readonly string[]).includes(tool),
    ),
  ];
}

function reasonOf(_error: unknown): string {
  // Provider exceptions may echo credentials, local paths or the full request body.
  return 'the host could not complete this request';
}
