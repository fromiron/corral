import type {
  CreateRunRequest,
  Receipt,
  RunCommand,
  RunEvent,
  RunReadiness,
  SecretResponseSubmission,
  StartRunRequest,
  StreamFrame,
  WorkCommand,
  WorkRequest,
} from '@corral/contracts';
import type { Coordinator, StartRunResult } from './coordinator.ts';
import type { SessionFiles } from './execution.ts';
import type { RuntimeSnapshot } from './partial-output.ts';
import { applyEvent, type RunProjection } from './projection.ts';
import type { RunSnapshot, RunSummary, StoredConversationTurn } from './store/run-store.ts';
import { createWorkStarter } from './work-start.ts';

// The only way Studio talks to a runtime. HttpSseTransport and the
// public demo implement the same contract.

export interface TransportHandlers {
  onEvent(event: RunEvent): void;
  onSnapshot?(snapshot: RuntimeSnapshot): void;
  /** The subscription stopped (handler threw, connection lost); re-read a snapshot. */
  onError?(error: unknown): void;
  onFrame?(frame: StreamFrame): void;
}

export interface CancelStartRequest {
  commandId: string;
  sessionId: string;
  cancelCommandId: string;
  queueRevision?: string;
}
export interface CancelStartResult {
  start: StartRunResult | null;
  cancellation: Receipt | null;
  queue?: 'withdrawn' | 'started';
}

export type TransportSignal = typeof globalThis extends { AbortSignal: { prototype: infer Signal } }
  ? Signal
  : never;

export interface RuntimeTransport {
  startRun(request: CreateRunRequest, signal?: TransportSignal): Promise<StartRunResult>;
  getStartReceipt?(commandId: string, signal?: TransportSignal): Promise<StartRunResult | null>;
  returnCompaction?(sessionId: string): Promise<{
    offer: import('@corral/contracts').ReturnCompactionOffer | null;
  }>;
  prepareRun(request: CreateRunRequest, signal?: TransportSignal): Promise<RunReadiness>;
  cancelStart(request: CancelStartRequest): Promise<CancelStartResult>;
  getWorkRequest(requestId: string): Promise<WorkRequest | null>;
  controlWork(command: WorkCommand): Promise<Receipt>;
  sendCommand(command: RunCommand): Promise<Receipt>;
  sendSecretResponse?(runId: string, submission: SecretResponseSubmission): Promise<Receipt>;
  getReceipt(runId: string, commandId: string): Promise<Receipt | null>;
  getSnapshot(runId: string): Promise<RuntimeSnapshot>;
  getArtifactText(runId: string, artifactVersionId: string): Promise<string | null>;
  /** A settled ordinary request/answer, separate from artifact body access. */
  getConversationTurn?(runId: string): Promise<StoredConversationTurn | null>;
  /** A settled meeting answer kept past artifact body release. */
  getMeetingAnswer?(runId: string): Promise<string | null>;
  /** Newest first (run history). */
  listRuns(): Promise<RunSummary[]>;
  getRunSnapshot(runId: string): Promise<RunSnapshot | null>;
  /** Every committed event after `afterSeq`, once and in order, then live events. */
  subscribe(runId: string, afterSeq: number, handlers: TransportHandlers): () => void;
}

/** Runs the coordinator in the same JS realm (P0 vertical slice, browser demo). */
export class InProcessTransport implements RuntimeTransport {
  private readonly coordinator: Coordinator;

  private readonly context: { workspace?: SessionFiles; webSearch?: boolean };
  constructor(
    coordinator: Coordinator,
    context: { workspace?: SessionFiles; webSearch?: boolean } = {},
  ) {
    this.context = context;
    this.coordinator = coordinator;
  }

  private starter(evaluation = false) {
    return createWorkStarter({
      webSearch: this.context.webSearch,
      ...(this.context.workspace ? { fileTools: () => this.context.workspace! } : {}),
      prepareModels: (profiles, mode) => this.coordinator.prepareModels(profiles, mode),
      startRun: (request, _signal, models, options) =>
        this.coordinator.startRun(
          evaluation ? { ...request, evaluation: true } : request,
          models,
          options,
        ),
      previousStart: (commandId, requestHash, sessionId) =>
        this.coordinator.startResult(commandId, requestHash, sessionId),
    });
  }

  async startEvaluation(request: CreateRunRequest) {
    return this.starter(true).start(request);
  }

  async startRun(request: StartRunRequest | CreateRunRequest): Promise<StartRunResult> {
    return 'main' in request ? this.coordinator.startRun(request) : this.starter().start(request);
  }

  async prepareRun(request: CreateRunRequest) {
    return this.starter().prepare(request);
  }

  async cancelStart(request: CancelStartRequest): Promise<CancelStartResult> {
    if (request.queueRevision) throw new Error('Queue withdrawal requires the session server.');
    const start = this.coordinator.cancelStart(request.commandId, request.sessionId);
    const cancellation = start.runId
      ? await this.sendCommand({
          schemaVersion: '0.1',
          commandId: request.cancelCommandId,
          runId: start.runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'user' },
        })
      : null;
    return { start, cancellation };
  }

  async getWorkRequest(requestId: string) {
    return this.coordinator.getWorkRequest(requestId);
  }

  async controlWork(command: WorkCommand) {
    return this.coordinator.controlWork(command);
  }

  async sendCommand(command: RunCommand): Promise<Receipt> {
    return Promise.resolve(this.coordinator.submit(command));
  }

  async getReceipt(runId: string, commandId: string): Promise<Receipt | null> {
    return this.coordinator.getReceipt(runId, commandId);
  }

  async getSnapshot(runId: string): Promise<RuntimeSnapshot> {
    return this.coordinator.getSnapshot(runId);
  }

  async getArtifactText(runId: string, artifactVersionId: string): Promise<string | null> {
    return this.coordinator.getArtifactText(runId, artifactVersionId);
  }

  async getConversationTurn(runId: string): Promise<StoredConversationTurn | null> {
    return this.coordinator.getConversationTurn(runId);
  }

  async getMeetingAnswer(runId: string): Promise<string | null> {
    return this.coordinator.getMeetingAnswer(runId);
  }

  async listRuns(): Promise<RunSummary[]> {
    return this.coordinator.listRuns();
  }

  async getRunSnapshot(runId: string) {
    return this.coordinator.getRunSnapshot(runId);
  }

  subscribe(runId: string, afterSeq: number, handlers: TransportHandlers): () => void {
    return this.coordinator.subscribe(
      runId,
      afterSeq,
      (event) => handlers.onEvent(event),
      (error) => handlers.onError?.(error),
      handlers.onFrame ? (frame) => handlers.onFrame?.(frame) : undefined,
    );
  }
}

/** Resolves with the first projection (snapshot, then live) that satisfies `predicate`. */
export async function waitForProjection(
  transport: Pick<RuntimeTransport, 'getSnapshot' | 'subscribe'>,
  runId: string,
  predicate: (projection: RunProjection) => boolean,
): Promise<RunProjection> {
  const { projection, seq } = await transport.getSnapshot(runId);
  if (predicate(projection)) return projection;
  return new Promise((resolve, reject) => {
    let current = projection;
    let done = false;
    let unsubscribe: (() => void) | undefined;
    unsubscribe = transport.subscribe(runId, seq, {
      onEvent(event) {
        if (done) return;
        current = applyEvent(current, event);
        if (predicate(current)) {
          done = true;
          unsubscribe?.();
          resolve(current);
        }
      },
      onError(error) {
        if (done) return;
        done = true;
        unsubscribe?.();
        reject(error);
      },
    });
    if (done) unsubscribe();
  });
}
