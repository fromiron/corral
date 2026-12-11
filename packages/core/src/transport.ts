import type {
  CorralDefinition,
  CreateRunRequest,
  Receipt,
  RunCommand,
  RunEvent,
  SecretResponseSubmission,
  StartRunRequest,
  StreamFrame,
} from '@corral/contracts';
import type { Coordinator, StartRunResult } from './coordinator.ts';
import type { RuntimeSnapshot } from './partial-output.ts';
import { applyEvent, type RunProjection } from './projection.ts';
import type { RunStats } from './run-stats.ts';
import type { RunSnapshot, RunSummary, StoredConversationTurn } from './store/run-store.ts';

// The only way Studio talks to a runtime. HttpSseTransport and the
// public demo implement the same contract.

export interface TransportHandlers {
  onEvent(event: RunEvent): void;
  onSnapshot?(snapshot: RuntimeSnapshot): void;
  /** The subscription stopped (handler threw, connection lost); re-read a snapshot. */
  onError?(error: unknown): void;
  onFrame?(frame: StreamFrame): void;
}

export interface RuntimeTransport {
  startRun(request: StartRunRequest | CreateRunRequest): Promise<StartRunResult>;
  sendCommand(command: RunCommand): Promise<Receipt>;
  sendSecretResponse?(runId: string, submission: SecretResponseSubmission): Promise<Receipt>;
  getReceipt(runId: string, commandId: string): Promise<Receipt | null>;
  getSnapshot(runId: string): Promise<RuntimeSnapshot>;
  getArtifactText(runId: string, artifactVersionId: string): Promise<string | null>;
  /** A settled ordinary request/answer, separate from artifact body access. Optional for older transports. */
  getConversationTurn?(runId: string): Promise<StoredConversationTurn | null>;
  /** A settled meeting answer kept past artifact body release. Optional for older transports. */
  getMeetingAnswer?(runId: string): Promise<string | null>;
  /** Newest first (run history). */
  listRuns(): Promise<RunSummary[]>;
  /** The definition a run was started with (its snapshot), or null for an unknown run. */
  getRunDefinition(runId: string): Promise<CorralDefinition | null>;
  /** The saved revision the run started from, or null for an inline or unknown run. */
  getRunSource?(runId: string): Promise<RunSnapshot['source']>;
  /** Recent finished live runs of one saved revision, step by step (run stats). */
  getRunStats(corralId: string, definitionRevision: number): Promise<RunStats>;
  /** Every committed event after `afterSeq`, once and in order, then live events. */
  subscribe(runId: string, afterSeq: number, handlers: TransportHandlers): () => void;
}

/** Runs the coordinator in the same JS realm (P0 vertical slice, browser demo). */
export class InProcessTransport implements RuntimeTransport {
  private readonly coordinator: Coordinator;

  constructor(coordinator: Coordinator) {
    this.coordinator = coordinator;
  }

  async startRun(request: StartRunRequest | CreateRunRequest): Promise<StartRunResult> {
    return this.coordinator.startRun(request);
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

  async getRunDefinition(runId: string): Promise<CorralDefinition | null> {
    return this.coordinator.getRunSnapshot(runId)?.definition ?? null;
  }

  async getRunSource(runId: string): Promise<RunSnapshot['source']> {
    return this.coordinator.getRunSnapshot(runId)?.source ?? null;
  }

  async getRunStats(corralId: string, definitionRevision: number): Promise<RunStats> {
    return this.coordinator.runStats(corralId, definitionRevision);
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
  transport: RuntimeTransport,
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
