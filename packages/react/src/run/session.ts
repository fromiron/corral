import type { RoleRunOverrides } from '@corral/contracts';
import {
  type CommandError,
  type CorralDefinition,
  type EventOf,
  type HarnessOverrides,
  type PermissionMode,
  type Receipt,
  type RunCommand,
  type RunCommandType,
  type RunEvent,
  type StartFrom,
  type StreamFrame,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  applyEvent,
  type CommandRecovery,
  canReadArtifactBody,
  commandRecoveryRecord,
  emptyProjection,
  type RunProjection,
  type RuntimeSnapshot,
  type RuntimeTransport,
  sameRecoveryCommand,
} from '@corral/core';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { RunRecovery } from './recovery.ts';
import { settleUnsentAnswer } from './unsentAnswers.ts';

// Live view of one run. Everything shown comes from committed events or receipts: buttons
// show "sending" while a command is in flight, but status badges only change on server facts.

export interface RunSessionState {
  runId: string | null;
  /** The execution copy, including any materialized advisors and referenced team members. */
  definition: CorralDefinition | null;
  /** The authored start argument for this run, before planning expands its definition. */
  startDefinition?: CorralDefinition | null;
  definitionError: string | null;
  projection: RunProjection | null;
  /** Initial snapshot sequence to read before mounting graphs; null while fetching, undefined when ready. */
  initialLoadSeq: number | null | undefined;
  /** Every committed event of the run, in order (Timeline). */
  events: RunEvent[];
  /**
   * Text of model calls while they stream. Never a fact: a gap stops a call's text
   * (`broken`), and the committed output replaces it.
   */
  streams: Record<string, StreamText>;
  /** Artifact bodies loaded for viewing, by version id (immutable once loaded). */
  artifactTexts: Record<string, string>;
  outputText: string | null;
  startError: CommandError | null;
  streamError: string | null;
  /** Set when `open` was asked for a run this runtime does not have. */
  missingRunId: string | null;
  pendingCommandIds: string[];
  receipts: Record<string, Receipt>;
  commandError: string | null;
  /** Lost responses retain their exact command across run navigation for safe recovery. */
  unconfirmedCommands: Record<string, { command: RunCommand; error: string }>;
  /** What each command this view sent or recovered was, by its ID: a receipt does not say. */
  commandTypes: Record<string, RunCommandType>;
  sendCommand(command: SessionCommand): Promise<Receipt>;
  retryCommand(commandId: string): Promise<Receipt>;
  /** Starts a run; with `saved`, from that saved revision (the local server's way). */
  /** `startFrom`: an earlier version whose text the new run's brief starts from. */
  start(
    definition: CorralDefinition,
    saved?: SavedRevision,
    mode?: 'mock' | 'live',
    startFrom?: StartFrom,
    harnessOverrides?: HarnessOverrides,
    roleOverrides?: RoleRunOverrides,
    /** Steps this run pauses before; for this run only. */
    breakpoints?: readonly string[],
    permissionMode?: PermissionMode,
  ): Promise<void>;
  /** Follows an existing run, such as after a reload or from a link. */
  open(runId: string): Promise<void>;
  /** Loads immutable text; reload retries a body that could not be verified by a reader. */
  loadArtifact(artifactVersionId: string, options?: { reload?: boolean }): Promise<void>;
  steer(executionId: string, text: string): Promise<Receipt>;
  /**
   * Approves or rejects a pending approval, for the exact subject the person was shown.
   * `routeId` names the route a person picks when approving a `route` approval; `scope: 'run'`
   * approves a tool call for the rest of the run (the default is this call once).
   */
  resolveApproval(
    approvalId: string,
    decision: 'approve' | 'reject',
    options?: { routeId?: string; scope?: 'once' | 'run' },
  ): Promise<Receipt>;
  respondToSecret(approvalId: string, response: SecretResponse): Promise<Receipt>;
  refreshReceipt(commandId: string): Promise<void>;
  dispose(): void;
}

export type SecretResponse =
  | { decision: 'provide'; values: Record<string, string> }
  | { decision: 'decline' };

export type SessionCommand = {
  [K in RunCommand['type']]: Omit<
    Extract<RunCommand, { type: K }>,
    'schemaVersion' | 'commandId' | 'runId'
  >;
}[RunCommand['type']];

export type RunSessionStore = StoreApi<RunSessionState>;

export interface StreamText {
  text: string;
  /** The chunk index expected next. */
  next: number;
  broken: boolean;
  /** Loaded from the immutable response referenced by a committed model.finished event. */
  completed?: boolean;
  /** Private unfinished output restored from the workspace snapshot. */
  partial?: boolean;
  truncated?: boolean;
}

export interface SavedRevision {
  corralId: string;
  definitionRevision: number;
}

export function defaultCommandId(): string {
  return `cmd_${globalThis.crypto.randomUUID()}`;
}

export function createRunSession(
  transport: RuntimeTransport & { readonly commandRecovery?: CommandRecovery },
  newCommandId: () => string = defaultCommandId,
  recovery?: CommandRecovery & Partial<Pick<RunRecovery, 'events' | 'committed'>>,
): RunSessionStore {
  let unsubscribe: (() => void) | null = null;
  let generation = 0;
  let opening: { runId: string; generation: number; promise: Promise<void> } | null = null;
  const secretCommandIds = new Map<string, string>();
  const receiptRefreshes = new Map<
    string,
    { version: number; dirty: boolean; promise: Promise<void> }
  >();

  const store = createStore<RunSessionState>((set, get) => {
    const applyPartialSnapshot = (snapshot: RuntimeSnapshot, version: number) => {
      if (generation !== version) return;
      const streams = { ...get().streams };
      for (const [id, output] of Object.entries(snapshot.partialOutputs ?? {})) {
        if (
          streams[id]?.completed ||
          get().projection?.modelCalls[id]?.responseRef ||
          (streams[id]?.next ?? 0) > output.next
        )
          continue;
        streams[id] = {
          text: output.text,
          next: output.next,
          broken: output.truncated,
          partial: true,
          truncated: output.truncated,
        };
      }
      set({ streams });
    };
    /**
     * Follows a run from its first event: one ordered stream builds both the projection and
     * the Timeline's event list. Events are applied in batches, so a long replay renders once.
     */
    const follow = async (runId: string, version: number) => {
      const restored = recovery?.events?.(runId) ?? [];
      set({
        projection: restored.reduce(applyEvent, emptyProjection(runId)),
        initialLoadSeq: typeof transport.getSnapshot === 'function' ? null : undefined,
        events: restored,
        streams: {},
      });
      let pending: RunEvent[] = [];
      let scheduled = false;
      let replayFailed = false;
      const flush = () => {
        scheduled = false;
        // The output and the run's success are one commit, but a read can end between them:
        // the output waits for its success, so no state shows one without the other.
        const whole = pending.at(-1)?.type === 'output.finalized' ? pending.length - 1 : undefined;
        const batch = pending.slice(0, whole);
        pending = pending.slice(batch.length);
        if (generation !== version || !batch.length) return;
        let projection = get().projection ?? emptyProjection(runId);
        for (const event of batch) projection = applyEvent(projection, event);
        const artifactTexts = Object.fromEntries(
          Object.entries(get().artifactTexts).filter(([id]) => canReadArtifactBody(projection, id)),
        );
        const outputId = projection.output?.artifactVersionIds[0];
        const streams = Object.fromEntries(
          Object.entries(get().streams).filter(([id]) => {
            // An interrupted reply stays as partial output; a confirmed one follows its body.
            const ref = projection.modelCalls[id]?.responseRef;
            return !ref || canReadArtifactBody(projection, ref);
          }),
        );
        const initialLoadSeq = get().initialLoadSeq;
        set({
          projection,
          initialLoadSeq:
            typeof initialLoadSeq === 'number' && projection.lastSeq >= initialLoadSeq
              ? undefined
              : initialLoadSeq,
          artifactTexts,
          streams,
          outputText:
            outputId && canReadArtifactBody(projection, outputId) ? get().outputText : null,
          events: [...get().events, ...batch],
          streamError: null,
        });
        recovery?.committed?.(runId, get().events);
        for (const event of batch) {
          if (event.type === 'user_input.answered' || event.type === 'extension.ui_answered')
            settleUnsentAnswer(store, event.payload.requestId, 'answered');
          if (event.type === 'user_input.closed' || event.type === 'extension.ui_expired')
            settleUnsentAnswer(store, event.payload.requestId, 'closed');
          if (event.type === 'model.finished' && event.payload.responseRef) {
            void restoreResponse(
              runId,
              event.payload.modelCallId,
              event.payload.responseRef,
              version,
            );
          }
        }
        const finalized = batch.find(
          (e): e is EventOf<'output.finalized'> => e.type === 'output.finalized',
        );
        if (finalized) void loadOutput(runId, finalized.payload.artifactVersionIds, version);
        refreshAffectedReceipts(batch, projection);
        if (
          typeof transport.getSnapshot === 'function' &&
          batch.some(
            (event) =>
              event.type === 'run.state_changed' && TERMINAL_RUN_STATUSES.has(event.payload.to),
          )
        ) {
          // The final prefix also carries a gap/storage-cap marker the live deltas do not.
          void transport
            .getSnapshot(runId)
            .then((snapshot) => applyPartialSnapshot(snapshot, version))
            .catch((error: unknown) => {
              if (generation === version) set({ streamError: String(error) });
            });
        }
      };
      let restoringPrefix = typeof transport.getSnapshot === 'function';
      let frames: StreamFrame[] = [];
      let framesScheduled = false;
      const flushFrames = () => {
        framesScheduled = false;
        if (restoringPrefix) return;
        const batch = frames;
        frames = [];
        // Arrival already fenced frames after the run ended; these were received before it.
        if (generation !== version) return;
        const streams = { ...get().streams };
        for (const frame of batch) {
          const current = streams[frame.modelCallId] ?? { text: '', next: 0, broken: false };
          if (
            current.completed ||
            current.broken ||
            get().projection?.modelCalls[frame.modelCallId]?.responseRef ||
            frame.chunkIndex < current.next
          )
            continue;
          streams[frame.modelCallId] =
            frame.chunkIndex === current.next
              ? { text: current.text + frame.text, next: current.next + 1, broken: false }
              : { ...current, broken: true };
        }
        set({ streams });
      };
      // Immutable outputs referenced by cached committed events are read from the host again.
      for (const event of restored) {
        if (event.type === 'model.finished' && event.payload.responseRef)
          void restoreResponse(
            runId,
            event.payload.modelCallId,
            event.payload.responseRef,
            version,
          );
        if (event.type === 'output.finalized')
          void loadOutput(runId, event.payload.artifactVersionIds, version);
      }
      unsubscribe = transport.subscribe(runId, restored.at(-1)?.runSeq ?? 0, {
        onEvent: (event: RunEvent) => {
          pending.push(event);
          if (!scheduled) {
            scheduled = true;
            queueMicrotask(flush);
          }
        },
        onFrame: (frame: StreamFrame) => {
          // Keep frames received before cancellation, even while the snapshot is pending.
          // Terminal events queued in this tick already fence subsequent arrivals.
          if (
            TERMINAL_RUN_STATUSES.has(get().projection?.status ?? 'created') ||
            get().projection?.modelCalls[frame.modelCallId]?.finished ||
            pending.some(
              (event) =>
                event.type === 'run.state_changed' && TERMINAL_RUN_STATUSES.has(event.payload.to),
            )
          )
            return;
          frames.push(frame);
          if (!framesScheduled) {
            framesScheduled = true;
            queueMicrotask(flushFrames);
          }
        },
        onError: (error) => {
          if (generation === version) {
            replayFailed = true;
            set({ streamError: String(error), initialLoadSeq: undefined });
          }
        },
      });
      // Subscribe first, then restore the saved prefix. Buffer frames while reading so
      // the snapshot and SSE race cannot drop a chunk or append a duplicate prefix.
      if (restoringPrefix) {
        try {
          const snapshot = await transport.getSnapshot(runId);
          if (generation !== version) return;
          applyPartialSnapshot(snapshot, version);
          set({
            initialLoadSeq:
              replayFailed || (get().projection?.lastSeq ?? 0) >= snapshot.seq
                ? undefined
                : snapshot.seq,
          });
        } catch (error) {
          if (generation === version)
            set({ streamError: String(error), initialLoadSeq: undefined });
        } finally {
          restoringPrefix = false;
          flushFrames();
        }
      }
    };

    const refreshDefinition = async (runId: string, version: number) => {
      try {
        const definition = await transport.getRunDefinition(runId);
        if (generation !== version) return;
        set({ definition, definitionError: definition ? null : 'Run definition unavailable' });
      } catch {
        if (generation === version) set({ definitionError: 'Run definition unavailable' });
      }
    };

    const reset = () => {
      generation++;
      unsubscribe?.();
      unsubscribe = null;
      set({
        runId: null,
        definition: null,
        startDefinition: null,
        definitionError: null,
        projection: null,
        initialLoadSeq: undefined,
        events: [],
        streams: {},
        artifactTexts: {},
        outputText: null,
        startError: null,
        streamError: null,
        missingRunId: null,
        receipts: {},
        commandTypes: {},
        commandError: null,
        pendingCommandIds: [],
      });
    };

    const loadOutput = async (runId: string, versionIds: string[], version: number) => {
      const [first] = versionIds;
      if (!first || !canReadArtifactBody(get().projection, first)) return;
      try {
        const outputText = await transport.getArtifactText(runId, first);
        if (generation === version && canReadArtifactBody(get().projection, first))
          set({ outputText });
      } catch (error) {
        if (generation === version) set({ streamError: String(error) });
      }
    };

    const restoreResponse = async (
      runId: string,
      modelCallId: string,
      responseRef: string,
      version: number,
    ) => {
      try {
        if (!canReadArtifactBody(get().projection, responseRef)) return;
        const text = await transport.getArtifactText(runId, responseRef);
        if (
          text === null ||
          generation !== version ||
          !canReadArtifactBody(get().projection, responseRef)
        )
          return;
        set({
          streams: {
            ...get().streams,
            [modelCallId]: {
              text,
              next: get().streams[modelCallId]?.next ?? 0,
              broken: false,
              completed: true,
            },
          },
        });
      } catch (error) {
        if (generation === version) set({ streamError: String(error) });
      }
    };

    const refreshAffectedReceipts = (events: RunEvent[], projection: RunProjection) => {
      const affected = new Set<string>();
      for (const event of events) {
        if (
          event.type === 'directive.attached' ||
          event.type === 'directive.dispatched' ||
          event.type === 'directive.undelivered'
        ) {
          const commandId = projection.directives[event.payload.directiveId]?.commandId;
          if (commandId) affected.add(commandId);
        } else if (event.type === 'cancel.confirmed' && event.commandId) {
          affected.add(event.commandId);
        } else if (
          event.type === 'run.state_changed' &&
          (event.payload.to === 'paused' ||
            event.payload.reasonCode === 'resumed' ||
            TERMINAL_RUN_STATUSES.has(event.payload.to))
        ) {
          for (const receipt of Object.values(get().receipts))
            if (receipt.status === 'accepted' && receipt.requestedBoundary === 'safe_boundary')
              affected.add(receipt.commandId);
        }
      }
      for (const id of affected) {
        const receipt = get().receipts[id];
        if (receipt?.status === 'queued' || receipt?.status === 'accepted')
          void get()
            .refreshReceipt(id)
            .catch(() => undefined);
      }
    };

    const transmit = async (command: RunCommand, recover = false): Promise<Receipt> => {
      const { commandId, runId } = command;
      set({
        commandError: null,
        pendingCommandIds: [...get().pendingCommandIds, commandId],
        commandTypes: { ...get().commandTypes, [commandId]: command.type },
      });
      try {
        if (recovery && recovery !== transport.commandRecovery)
          recovery.pending(commandRecoveryRecord(command));
        const receipt =
          (recover ? await transport.getReceipt(runId, commandId) : null) ??
          (await transport.sendCommand(command));
        recovery?.confirmed(runId, commandId);
        const unconfirmedCommands = { ...get().unconfirmedCommands };
        delete unconfirmedCommands[commandId];
        set({ unconfirmedCommands });
        if (get().runId === runId) {
          set({ receipts: { ...get().receipts, [commandId]: receipt } });
          if (receipt.status === 'queued' || receipt.status === 'accepted')
            void get()
              .refreshReceipt(commandId)
              .catch(() => undefined);
        }
        return receipt;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        set({
          unconfirmedCommands: {
            ...get().unconfirmedCommands,
            [commandId]: { command, error: message },
          },
        });
        if (get().runId === runId) set({ commandError: message });
        throw error;
      } finally {
        set({ pendingCommandIds: get().pendingCommandIds.filter((id) => id !== commandId) });
      }
    };

    const recoverCommands = async (runId: string, version: number) => {
      if (!recovery) return;
      const saved = recovery.commands(runId);
      const unconfirmedCommands = { ...get().unconfirmedCommands };
      const commandTypes = { ...get().commandTypes };
      for (const command of saved) {
        if ('type' in command)
          unconfirmedCommands[command.commandId] = {
            command,
            error: 'Previous response was not confirmed. Checking the host receipt.',
          };
        commandTypes[command.commandId] = 'type' in command ? command.type : 'answer_user';
      }
      set({ unconfirmedCommands, commandTypes });
      for (const command of saved) {
        try {
          // Reads only. A missing receipt leaves explicit retry to the person.
          const receipt = await transport.getReceipt(runId, command.commandId);
          if (!receipt || generation !== version) continue;
          recovery.confirmed(runId, command.commandId);
          const remaining = { ...get().unconfirmedCommands };
          delete remaining[command.commandId];
          set({
            unconfirmedCommands: remaining,
            receipts: { ...get().receipts, [command.commandId]: receipt },
          });
        } catch {
          // Keep the exact request and ID. Connectivity errors never imply rejection.
        }
      }
    };

    return {
      runId: null,
      definition: null,
      definitionError: null,
      projection: null,
      initialLoadSeq: undefined,
      events: [],
      streams: {},
      artifactTexts: {},
      outputText: null,
      startError: null,
      streamError: null,
      missingRunId: null,
      pendingCommandIds: [],
      receipts: {},
      commandError: null,
      unconfirmedCommands: {},
      commandTypes: {},

      async start(
        definition,
        saved,
        mode = 'mock',
        startFrom,
        harnessOverrides,
        roleOverrides,
        breakpoints,
        permissionMode,
      ) {
        reset();
        const version = generation;
        const commandId = newCommandId();
        const from = {
          ...(permissionMode ? { permissionMode } : {}),
          ...(startFrom ? { startFrom } : {}),
          ...(harnessOverrides && Object.keys(harnessOverrides).length ? { harnessOverrides } : {}),
          ...(roleOverrides && Object.keys(roleOverrides).length ? { roleOverrides } : {}),
          ...(breakpoints?.length ? { breakpoints: [...breakpoints] } : {}),
        };
        try {
          const { runId, receipt } = await transport.startRun(
            saved
              ? { schemaVersion: '0.1', commandId, ...saved, mode, ...from }
              : { schemaVersion: '0.1', commandId, definition, mode, ...from },
          );
          if (generation !== version) return;
          if (!runId) {
            set({
              startError: receipt.error ?? { code: 'SCHEMA_INVALID', message: 'run rejected' },
            });
            return;
          }
          set({ runId, definition: null, startDefinition: definition });
          await follow(runId, version);
          await refreshDefinition(runId, version);
        } catch (error) {
          if (generation === version)
            set({ streamError: String(error), initialLoadSeq: undefined });
        }
      },

      async loadArtifact(artifactVersionId, options) {
        const runId = get().runId;
        const version = generation;
        if (!runId || !canReadArtifactBody(get().projection, artifactVersionId)) {
          const artifactTexts = { ...get().artifactTexts };
          delete artifactTexts[artifactVersionId];
          set({ artifactTexts });
          return;
        }
        if (!options?.reload && artifactVersionId in get().artifactTexts) return;
        const text = await transport.getArtifactText(runId, artifactVersionId);
        if (generation === version) {
          if (text !== null && canReadArtifactBody(get().projection, artifactVersionId)) {
            set({ artifactTexts: { ...get().artifactTexts, [artifactVersionId]: text } });
          } else if (options?.reload) {
            const artifactTexts = { ...get().artifactTexts };
            delete artifactTexts[artifactVersionId];
            set({ artifactTexts });
          }
        }
      },

      async open(runId) {
        if (opening?.runId === runId && opening.generation === generation) return opening.promise;
        if (get().runId === runId && unsubscribe && !get().streamError) {
          if (!get().definition) await refreshDefinition(runId, generation);
          return;
        }
        if (get().runId === runId) {
          generation++;
          unsubscribe?.();
          unsubscribe = null;
          // Receipts survive reconnect; body ownership must be read from the host again.
          set({
            definition: null,
            definitionError: null,
            streamError: null,
            missingRunId: null,
            artifactTexts: {},
            outputText: null,
            streams: {},
            projection: null,
            initialLoadSeq: undefined,
          });
        } else reset();
        // The requested identity owns loading, missing and failed states too. Keeping it
        // here lets consumers display this request's error without accepting a prior run's.
        set({ runId });
        const version = generation;
        const promise = (async () => {
          try {
            const definition = await transport.getRunDefinition(runId);
            if (generation !== version) return;
            if (!definition) {
              set({ missingRunId: runId });
              return;
            }
            set({ runId, definition });
            await follow(runId, version);
            await recoverCommands(runId, version);
          } catch (error) {
            if (generation === version)
              set({ streamError: String(error), initialLoadSeq: undefined });
          }
        })();
        opening = { runId, generation: version, promise };
        try {
          await promise;
        } finally {
          if (opening?.promise === promise) opening = null;
        }
      },

      async sendCommand(command) {
        const runId = get().runId;
        if (!runId) throw new Error('no active run');
        const candidate = structuredClone({
          ...command,
          schemaVersion: '0.1' as const,
          commandId: '',
          runId,
        });
        const identity = commandRecoveryRecord(candidate);
        const prior = [
          ...Object.values(get().unconfirmedCommands).map((entry) => entry.command),
          ...(recovery?.commands(runId) ?? []),
        ].find((saved) => sameRecoveryCommand(commandRecoveryRecord(saved), identity));
        return prior
          ? transmit({ ...candidate, commandId: prior.commandId }, true)
          : transmit({ ...candidate, commandId: newCommandId() });
      },

      async retryCommand(commandId) {
        const pending = get().unconfirmedCommands[commandId];
        if (!pending || pending.command.runId !== get().runId)
          throw new Error('no unconfirmed command for this run');
        return transmit(pending.command, true);
      },

      async steer(executionId, text) {
        return get().sendCommand({
          type: 'steer',
          payload: { targetExecutionId: executionId, text, delivery: 'next_request' },
        });
      },

      async resolveApproval(approvalId, decision, { routeId, scope } = {}) {
        const approval = get().projection?.approvals[approvalId];
        if (!approval) throw new Error('no such approval');
        return get().sendCommand({
          type: 'resolve_approval',
          expectedControlRevision: get().projection?.controlRevision ?? 0,
          payload: {
            approvalId,
            decision,
            subjectVersionId: approval.subjectVersionIds[0] ?? '',
            ...(routeId ? { routeId } : {}),
            ...(scope ? { scope } : {}),
          },
        });
      },

      async respondToSecret(approvalId, response) {
        const runId = get().runId;
        const request = get().projection?.approvals[approvalId]?.secretRequest;
        if (!runId || !request || !transport.sendSecretResponse)
          throw new Error('no such secret request');
        const identity = JSON.stringify([
          runId,
          request.requestId,
          request.attemptNo,
          request.revision,
          response.decision,
        ]);
        const previousId = secretCommandIds.get(identity);
        const commandId = previousId ?? newCommandId();
        if (!previousId) secretCommandIds.set(identity, commandId);
        const previousReceipt = previousId ? await transport.getReceipt(runId, previousId) : null;
        let settled = false;
        try {
          const receipt =
            previousReceipt ??
            (await transport.sendSecretResponse(runId, {
              commandId,
              requestId: request.requestId,
              expectedRevision: request.revision,
              ...response,
            }));
          settled = true;
          return receipt;
        } catch (error) {
          const refusal = error as { status?: number; code?: string } | null;
          settled =
            typeof refusal?.status === 'number' &&
            refusal.status >= 400 &&
            refusal.status < 500 &&
            refusal.status !== 408 &&
            refusal.code !== 'REQUEST_OUTCOME_UNKNOWN';
          throw error;
        } finally {
          if (settled && secretCommandIds.get(identity) === commandId)
            secretCommandIds.delete(identity);
        }
      },

      async refreshReceipt(commandId) {
        const runId = get().runId;
        const version = generation;
        if (!runId) return;
        const existing = receiptRefreshes.get(commandId);
        if (existing?.version === version) {
          existing.dirty = true;
          return existing.promise;
        }
        const refresh = { version, dirty: false, promise: Promise.resolve() };
        receiptRefreshes.set(commandId, refresh);
        refresh.promise = (async () => {
          do {
            refresh.dirty = false;
            const receipt = await transport.getReceipt(runId, commandId);
            if (receipt && generation === version)
              set({ receipts: { ...get().receipts, [commandId]: receipt } });
          } while (refresh.dirty && generation === version);
        })().finally(() => {
          if (receiptRefreshes.get(commandId) === refresh) receiptRefreshes.delete(commandId);
        });
        return refresh.promise;
      },

      dispose() {
        generation++;
        unsubscribe?.();
        unsubscribe = null;
      },
    };
  });
  return store;
}
