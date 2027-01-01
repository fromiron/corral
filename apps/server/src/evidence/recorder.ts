import { createHash } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import {
  type Clock,
  canonicalJson,
  type EvidenceCommand,
  type EvidenceRead,
  type EvidenceRef,
  type EvidenceSink,
  type EvidenceToolAction,
  OBSERVATION_KEYS,
  type ObservationKey,
  type ObservationReason,
  ResourcePath,
  type RunEvidence,
  type RunObservationLevels,
  RuntimeCheckpointState,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { encodeContextCheckpoint, redactCredentials } from '@corral/core';
import {
  type Db,
  type EvidenceRow,
  type RunEvidenceFacts,
  SqliteEvidenceStore,
} from '@corral/storage-sqlite';
import { previewAction } from './preview-action.ts';

export const EVIDENCE_BUDGET_BYTES = 2 * 1024 ** 3;
const QUEUE_ENTRIES = 4096;
const QUEUE_BYTES = 64 * 1024 ** 2;
const BATCH = 64;
const BATCH_BYTES = 1024 ** 2;
const ARGS_BYTES = 16 * 1024;
const MASKED_CHARS = 32 * 1024;
const DISK_FLOOR_BYTES = 1024 ** 3;
const DISK_CHECK_MS = 5000;
const QUIET_MS = 30 * 86_400_000;

type Queued = { ref: EvidenceRef; bytes: number };
type Written = { ref: EvidenceRef; row: EvidenceRow };

interface RunMemory {
  sessionId: string | null;
  reads: Map<string, EvidenceRead>;
  marks: Map<ObservationKey, ObservationReason>;
}

export interface EvidenceRecorderOptions {
  db: Db;
  clock: Clock;
  dataDir: string;
  liveRuns: () => boolean;
  budgetBytes?: number;
  canContinueMeeting?: (runId: string) => boolean;
  onFinished?: (runId: string, sessionId: string) => void;
}

const keyOf = (ref: EvidenceRef): ObservationKey =>
  ref.kind === 'runtime_context' ? 'context' : ref.kind === 'tool_args' ? 'toolArgs' : 'fileReads';

const estimate = (ref: EvidenceRef) => {
  if (ref.kind === 'file_read') return ref.path.length + ref.contentHash.length;
  if (ref.kind === 'runtime_context')
    return ref.bytes + 4 * (ref.state.criteria.length + ref.state.protectedContext.text.length);
  if (ref.kind === 'run_ended') return 0;
  const args = ref.args;
  if (typeof args === 'string') return 64 + args.length;
  if (!args || typeof args !== 'object') return 64;
  let bytes = 64;
  for (const value of Object.values(args)) bytes += typeof value === 'string' ? value.length : 16;
  return bytes;
};

const foreignKeyFailure = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY';

const unavailable = (reason: ObservationReason) => ({ level: 'unavailable' as const, reason });

const cut = (json: string) =>
  Buffer.from(json)
    .subarray(0, ARGS_BYTES)
    .toString('utf8')
    .replace(/\u{FFFD}+$/u, '');

export class EvidenceRecorder implements EvidenceSink {
  private readonly store: SqliteEvidenceStore;
  private readonly clock: Clock;
  private readonly dataDir: string;
  private readonly liveRuns: () => boolean;
  private readonly budget: number;
  private readonly onFinished: ((runId: string, sessionId: string) => void) | undefined;
  private queue: Queued[] = [];
  private queuedBytes = 0;
  private readonly runs = new Map<string, RunMemory>();
  private readonly ending = new Set<string>();
  private pendingEnds = 0;
  private readonly reserved = new Map<string, { sessionId: string; bytes: number }>();
  private readonly refused = new Map<string, { sessionId: string; bytes: number }>();
  private readonly canContinueMeeting: EvidenceRecorderOptions['canContinueMeeting'];
  private total = 0;
  private demand = 0;
  private disk: { at: number; low: boolean } | null = null;
  private scheduled = false;
  private pruning = false;
  private closed = false;
  private readonly idleWaiters: (() => void)[] = [];

  constructor(options: EvidenceRecorderOptions) {
    this.store = new SqliteEvidenceStore(options.db);
    this.clock = options.clock;
    this.dataDir = options.dataDir;
    this.liveRuns = options.liveRuns;
    this.budget = options.budgetBytes ?? EVIDENCE_BUDGET_BYTES;
    this.onFinished = options.onFinished;
    this.canContinueMeeting = options.canContinueMeeting;
  }

  start() {
    this.reconcileBudget();
    this.checkBudget();
  }

  private reconcileBudget() {
    this.total = this.store.tierBTotal();
    for (const [runId, reservation] of this.reserved) {
      if (this.store.facts(runId)?.sessionId === reservation.sessionId)
        this.total += reservation.bytes;
      else this.reserved.delete(runId);
    }
  }

  push(ref: EvidenceRef) {
    if (this.closed) return;
    const memory = this.memory(ref.runId, ref.sessionId);
    if (ref.kind !== 'run_ended') {
      const bytes = estimate(ref);
      if (this.queue.length >= QUEUE_ENTRIES || this.queuedBytes + bytes > QUEUE_BYTES) {
        if (!memory.marks.has(keyOf(ref))) memory.marks.set(keyOf(ref), 'queue_full');
        return;
      }
      this.queuedBytes += bytes;
      this.queue.push({ ref, bytes });
    } else this.queue.push({ ref, bytes: 0 });
    this.wake();
  }

  admitTierB(sessionId: string, runId: string, bytes: number) {
    const earlier = this.reserved.has(runId)
      ? true
      : this.refused.has(runId)
        ? false
        : this.store.tierBDecision(runId);
    if (earlier !== undefined) return earlier;
    if (this.total + bytes > this.budget) this.reconcileBudget();
    if (this.total + bytes > this.budget) {
      this.refused.set(runId, { sessionId, bytes });
      this.demand = Math.max(this.demand, bytes);
      return false;
    }
    this.total += bytes;
    this.reserved.set(runId, { sessionId, bytes });
    return true;
  }

  recoverTierB(runId: string, at: string, retainedBytes?: () => number) {
    if (this.runs.has(runId) || this.ending.has(runId)) return;
    if (!retainedBytes && !this.reserved.has(runId) && !this.refused.has(runId)) return;
    if (this.store.tierBDecision(runId) !== undefined) return;
    const previousBytes = retainedBytes?.() ?? 0;
    if (retainedBytes && !previousBytes) return;
    this.total += previousBytes;
    this.finish(runId, { at, previousBytes });
    this.checkBudget();
  }

  ended(runId: string) {
    this.ending.add(runId);
    this.pendingEnds++;
    setImmediate(() => {
      this.pendingEnds--;
      try {
        this.push({ kind: 'run_ended', runId, sessionId: this.runs.get(runId)?.sessionId ?? null });
      } catch {
        this.ending.delete(runId);
      }
      this.settle();
    });
  }

  async freeBytes(dir: string) {
    const stats = await statfs(dir);
    return stats.bavail * stats.bsize;
  }

  flushRuntimeContexts(runId: string) {
    const isRunContext = ({ ref }: Queued) => ref.kind === 'runtime_context' && ref.runId === runId;
    const entries = this.queue.filter(isRunContext);
    if (!entries.length) return;
    this.queue = this.queue.filter((entry) => !isRunContext(entry));
    this.writeEntries(entries, this.disk?.low === true);
  }

  async drain() {
    const low = await this.lowDisk();
    if (this.closed) return;
    let count = 0;
    let bytes = 0;
    for (const entry of this.queue) {
      if (count === BATCH || (count > 0 && bytes >= BATCH_BYTES)) break;
      bytes += entry.bytes;
      count++;
    }
    const batch = this.queue.splice(0, count);
    this.writeEntries(batch, low);
    for (const entry of batch) if (entry.ref.kind === 'run_ended') this.finish(entry.ref.runId);
  }

  private writeEntries(batch: readonly Queued[], low: boolean) {
    const rows: Written[] = [];
    for (const entry of batch) {
      if (entry.ref.kind === 'run_ended') continue;
      this.queuedBytes -= entry.bytes;
      if (low) {
        this.mark(entry.ref, 'disk_floor');
        continue;
      }
      const row = this.row(entry.ref);
      if (row) rows.push({ ref: entry.ref, row });
      else this.mark(entry.ref, 'writer_failed');
    }
    this.write(rows);
  }

  toolPaths(runId: string) {
    const targets = new Map<string, string>();
    for (const { toolCallId, path } of this.store.fileToolPaths(runId)) {
      if (
        ResourcePath.safeParse(path).success &&
        !path.includes('[redacted]') &&
        redactCredentials(path) === path
      )
        targets.set(toolCallId, path);
    }
    return Array.from(targets, ([toolCallId, path]) => ({ toolCallId, path }));
  }

  toolActions(runId: string): EvidenceToolAction[] {
    return this.store.previewActions(runId).flatMap(({ toolCallId, argsJson, failed }) => {
      const call = previewAction(argsJson);
      return call ? [{ toolCallId, ...call, ...(failed ? { failed: true as const } : {}) }] : [];
    });
  }

  read(runId: string, commands: EvidenceCommand[]): RunEvidence | null {
    const facts = this.store.facts(runId);
    if (!facts) return null;
    const memory = this.runs.get(runId);
    const live =
      !!memory || this.ending.has(runId) || !TERMINAL_RUN_STATUSES.has(facts.status as never);
    const stored = live ? null : this.store.observation(runId);
    const reads = live ? [...(memory?.reads.values() ?? [])] : this.store.reads(runId);
    const levels = stored ?? (live ? this.levels(facts, memory?.marks) : this.missingLevels(facts));
    const releasedAt = this.store.releasedAt(runId);
    if (releasedAt && !facts.mock) {
      levels.context = unavailable('budget');
      levels.reasoning = unavailable('budget');
    }
    return {
      runId,
      levels,
      counts: {
        ...(facts.external ? { authority: 'host_verified' as const } : {}),
        readsAtLeast:
          facts.external && !reads.length ? null : new Set(reads.map((read) => read.path)).size,
        commands: facts.external && !commands.length ? null : commands.length,
        failed:
          facts.external && !commands.length
            ? null
            : commands.filter((command) => command.exitCode && !command.noMatch).length,
      },
      ...(facts.external ? { reported: this.store.reportedTools(runId) } : {}),
      reads,
      commands,
      retention: { tierB: releasedAt ? 'released' : 'kept', releasedAt },
    };
  }

  bundle(runId: string): Pick<RunEvidence, 'levels' | 'retention'> {
    const evidence = this.read(runId, []);
    return {
      levels: evidence?.levels ?? this.levels(null),
      retention: evidence?.retention ?? { tierB: 'kept', releasedAt: null },
    };
  }

  idle(): Promise<void> {
    if (this.quiet()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  close() {
    this.closed = true;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private quiet() {
    return (
      this.closed ||
      (!this.scheduled && !this.queue.length && !this.pruning && this.pendingEnds === 0)
    );
  }

  private settle() {
    if (this.quiet()) for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private memory(runId: string, sessionId: string | null = null) {
    let memory = this.runs.get(runId);
    if (!memory) {
      memory = { sessionId, reads: new Map(), marks: new Map() };
      this.runs.set(runId, memory);
    } else if (sessionId && !memory.sessionId) memory.sessionId = sessionId;
    return memory;
  }

  private mark(ref: EvidenceRef, reason: ObservationReason) {
    const marks = this.memory(ref.runId, ref.sessionId).marks;
    if (!marks.has(keyOf(ref))) marks.set(keyOf(ref), reason);
  }

  private wake() {
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    setImmediate(() => {
      void this.drain()
        .catch(() => undefined)
        .then(() => {
          this.scheduled = false;
          if (this.queue.length) this.wake();
          else this.checkBudget();
          this.settle();
        });
    });
  }

  private async lowDisk() {
    const now = this.clock.monotonicMs();
    if (this.disk && now - this.disk.at < DISK_CHECK_MS) return this.disk.low;
    const low = await this.freeBytes(this.dataDir).then(
      (free) => free < DISK_FLOOR_BYTES,
      () => false,
    );
    this.disk = { at: now, low };
    return low;
  }

  private row(ref: EvidenceRef): EvidenceRow | null {
    if (ref.kind === 'file_read')
      return {
        kind: 'file_read',
        runId: ref.runId,
        toolCallId: ref.toolCallId,
        path: ref.path,
        contentHash: ref.contentHash,
      };
    try {
      if (ref.kind === 'runtime_context') {
        const state = RuntimeCheckpointState.parse(ref.state);
        const body = canonicalJson(state.context.context);
        if (
          Buffer.byteLength(body) !== ref.bytes ||
          createHash('sha256').update(body).digest('hex') !== state.context.contextHash
        )
          return null;
        const encoded = encodeContextCheckpoint(state);
        return {
          kind: 'runtime_context',
          runId: ref.runId,
          texts: [...encoded.chunks, [ref.contextRef, encoded.text]],
        };
      }
      if (ref.kind !== 'tool_args') return null;
      const whole = JSON.stringify(ref.args) ?? 'null';
      const json = redactCredentials(whole.slice(0, MASKED_CHARS));
      const truncated = whole.length > MASKED_CHARS || Buffer.byteLength(json) > ARGS_BYTES;
      return {
        kind: 'tool_args',
        runId: ref.runId,
        toolCallId: ref.toolCallId,
        argsJson: truncated ? cut(json) : json,
        truncated,
      };
    } catch {
      return null;
    }
  }

  private write(rows: Written[]) {
    if (!rows.length) return;
    let written = rows;
    try {
      this.store.write(rows.map(({ row }) => row));
    } catch {
      written = rows.filter(({ ref, row }) => {
        try {
          this.store.write([row]);
          return true;
        } catch (error) {
          if (!foreignKeyFailure(error)) this.mark(ref, 'writer_failed');
          return false;
        }
      });
    }
    for (const { ref, row } of written)
      if (row.kind === 'file_read')
        this.memory(ref.runId, ref.sessionId).reads.set(`${row.path}\0${row.contentHash}`, {
          path: row.path,
          contentHash: row.contentHash,
          toolCallId: row.toolCallId,
          level: 'observed',
        });
  }

  private finish(runId: string, recovery?: { at: string; previousBytes: number }) {
    let finishedFor: string | null = null;
    try {
      const facts = this.store.facts(runId);
      finishedFor = facts?.sessionId ?? null;
      if (facts)
        this.store.finish({
          runId,
          sessionId: facts.sessionId,
          levels: recovery
            ? this.missingLevels(facts)
            : this.levels(facts, this.runs.get(runId)?.marks),
          tierBBytes: this.reserved.get(runId)?.bytes ?? recovery?.previousBytes ?? 0,
          at: recovery?.at ?? this.clock.nowIso(),
          refusedBytes: this.refused.get(runId)?.bytes ?? null,
        });
      this.runs.delete(runId);
      this.reserved.delete(runId);
      this.refused.delete(runId);
    } catch {
      if (recovery) return;
      finishedFor = null;
      const marks = this.memory(runId).marks;
      for (const key of ['toolArgs', 'fileReads'] as const)
        if (!marks.has(key)) marks.set(key, 'finalizer_failed');
    }
    this.ending.delete(runId);
    if (!recovery && finishedFor)
      try {
        this.onFinished?.(runId, finishedFor);
      } catch {}
  }

  private missingLevels(facts: RunEvidenceFacts) {
    const levels = this.levels(facts);
    const reason = facts.interrupted ? 'server_restart' : 'not_recorded';
    levels.toolArgs = unavailable(reason);
    levels.fileReads = unavailable(reason);
    return levels;
  }

  private levels(facts: RunEvidenceFacts | null, marks?: Map<ObservationKey, ObservationReason>) {
    const levels = Object.fromEntries(
      OBSERVATION_KEYS.map((key) => [key, { level: 'observed' }]),
    ) as RunObservationLevels;
    if (facts?.external) {
      for (const key of ['modelRequests', 'context', 'reasoning'] as const)
        levels[key] = { level: 'unobserved' };
      for (const key of ['tools', 'toolArgs', 'commands', 'fileReads'] as const)
        levels[key] = { level: 'driver_reported' };
    } else if (facts?.mock)
      for (const key of ['modelRequests', 'context', 'reasoning'] as const)
        levels[key] = { level: 'unobserved' };
    else {
      levels.reasoning = { level: 'partial', reason: 'checkpoint_only' };
      if (facts?.checkpointSkipped)
        levels.context = { level: 'partial', reason: 'checkpoint_skipped' };
    }
    if (facts?.commands && !facts.external)
      levels.fileReads = { level: 'partial', reason: 'shell_commands' };
    for (const [key, reason] of marks ?? []) levels[key] = unavailable(reason);
    return levels;
  }

  private checkBudget() {
    if (this.pruning || this.closed || this.total + this.demand <= this.budget) return;
    this.pruning = true;
    setImmediate(() => this.pruneOne());
  }

  private pruneOne() {
    try {
      if (this.closed || this.liveRuns()) return this.pruned();
      this.reconcileBudget();
      const now = this.clock.nowIso();
      const target =
        this.total + this.demand > this.budget &&
        this.store.nextRelease(
          new Date(Date.parse(now) - QUIET_MS).toISOString(),
          this.canContinueMeeting,
        );
      if (!target) {
        this.demand = 0;
        return this.pruned();
      }
      this.store.release(target, now);
      this.total = Math.max(0, this.total - target.bytes);
      setImmediate(() => this.pruneOne());
    } catch {
      this.pruned();
    }
  }

  private pruned() {
    this.pruning = false;
    this.settle();
  }
}
