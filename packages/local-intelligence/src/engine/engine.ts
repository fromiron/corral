// One embedding engine per server: a resident helper process that holds the meeting model and
// serves one request at a time, in arrival order. A caller that stops waiting only drops its
// result; the slot is freed when the helper actually answers, so two computations never overlap.
// Device changes and shutdown refuse waiting work and end the helper process.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DecisionCancellation, Scheduler } from '@corral/contracts';
import { type Bundle, bundledManifest } from '../bundle.ts';
import { bundleDir, type InstallState, installState } from '../install.ts';
import { type HelperLauncher, type HelperProcess, spawnHelper } from './helper.ts';

export type Device = 'cpu' | 'gpu' | 'auto';
export type Backend = 'cpu' | 'gpu';
export type EngineState =
  'unsupported' | 'missing' | 'stale' | 'idle' | 'starting' | 'ready' | 'error';
export type EmbedTask = 'classification' | 'clustering' | 'query' | 'document';

/** Prompts from the EmbeddingGemma 2 model card (config_sentence_transformers.json). */
export const TASK_PREFIX: Record<EmbedTask, string> = {
  classification: 'task: classification | query: ',
  clustering: 'task: clustering | query: ',
  query: 'task: search result | query: ',
  document: 'title: none | text: ',
};

export interface EmbedRequest {
  texts: readonly string[];
  task: EmbedTask;
  /** `truncate` keeps the first tokens; `chunk_average` covers long text in averaged chunks. */
  overflow: 'truncate' | 'chunk_average';
}

export interface EngineStatus {
  state: EngineState;
  requestedDevice: Device;
  actualDevice: Backend | null;
  error: string | null;
  release: string;
}

export interface EngineOptions {
  /** The folder that holds one sub-folder per installed release. */
  root: string;
  bundle?: Bundle;
  /** `<platform>-<arch>`, or null when no runtime library exists for this machine. */
  target: string | null;
  /** The built helper executable, or null when it is not available. */
  helperPath: string | null;
  launch?: HelperLauncher;
  device?: Device;
  threads: number;
  env?: Record<string, string>;
  now?: () => number;
  timers?: Scheduler;
}

const QUEUE_LIMIT = 16;
const READY_TIMEOUT_MS = 60_000;
const COOLDOWN_MS = 60_000;
const CACHE_ENTRIES = 512;

interface Job {
  request: EmbedRequest;
  settled: boolean;
  resolve(vectors: Float32Array[]): void;
  reject(error: Error): void;
}

type HelperMessage =
  | { type: 'ready'; api: number[]; backend: Backend }
  | { type: 'result'; id: number; embeddings: number[][] }
  | { type: 'error'; id: number; message: string }
  | { type: 'fatal'; message: string };

export class LocalEmbeddingEngine {
  readonly bundle: Bundle;
  private install: InstallState;
  private requestedDevice: Device;
  private helper: HelperProcess | null = null;
  private actualDevice: Backend | null = null;
  private starting: Promise<void> | null = null;
  private generation = 0;
  private running: 'idle' | 'starting' | 'ready' | 'error' = 'idle';
  private error: string | null = null;
  private failedUntil = 0;
  private active: Job | null = null;
  private activeId = 0;
  private nextId = 1;
  private readonly waiting: Job[] = [];
  private readonly cache = new Map<string, Float32Array>();
  private closing: Promise<void> | null = null;
  private readonly options: EngineOptions;

  constructor(options: EngineOptions) {
    this.options = options;
    this.bundle = options.bundle ?? bundledManifest();
    this.requestedDevice = options.device ?? 'cpu';
    this.install = installState(options.root, options.target, this.bundle);
  }

  private get now() {
    return this.options.now ?? Date.now;
  }

  private after(ms: number, fn: () => void): () => void {
    if (this.options.timers) return this.options.timers.after(ms, fn);
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  }

  /** Re-reads the install state, after an install or an update. */
  refreshInstall() {
    this.install = installState(this.options.root, this.options.target, this.bundle);
  }

  status(): EngineStatus {
    const state: EngineState =
      !this.options.helperPath || this.install === 'unsupported'
        ? 'unsupported'
        : this.install !== 'current'
          ? this.install
          : this.running;
    const reason = this.unavailable();
    return {
      state,
      requestedDevice: this.requestedDevice,
      actualDevice: state === 'ready' ? this.actualDevice : null,
      error: state === 'error' || state === 'unsupported' ? (this.error ?? reason) : null,
      release: this.bundle.release,
    };
  }

  isReady() {
    return this.running === 'ready';
  }

  /** An embedding occupies the slot or is waiting for it. Removal waits for that to finish. */
  busy(): boolean {
    return this.active !== null || this.waiting.length > 0;
  }

  /**
   * Ends the helper this engine started and leaves it able to start again. In-flight embeddings
   * are rejected; callers that must not cancel them check `busy` first. It reads as not installed
   * until `refreshInstall`, so nothing starts a helper while its files are being removed.
   */
  async stop(): Promise<void> {
    if (this.closing) return;
    this.install = 'missing';
    await this.stopHelper(new Error('the local AI model was removed'));
    if (this.closing) return;
    this.running = 'idle';
    this.error = null;
    this.failedUntil = 0;
  }

  /** True, or why no embedding can be computed right now. */
  available(): true | string {
    return this.unavailable() ?? true;
  }

  private unavailable(): string | null {
    if (this.closing) return 'the local AI engine is closed';
    if (this.install === 'unsupported') return 'local AI has no runtime for this platform';
    if (!this.options.helperPath) return 'the local AI helper is not built';
    if (this.install === 'missing') return 'not installed: run `corral local-ai install`';
    if (this.install === 'stale')
      return 'an older release is installed: run `corral local-ai install`';
    if (this.running === 'error' && this.now() < this.failedUntil)
      return `the local AI engine is unavailable: ${this.error}`;
    return null;
  }

  /** Starts the helper ahead of the first request; resolves once it is ready. */
  warmUp(): Promise<void> {
    const reason = this.unavailable();
    if (reason) return Promise.reject(new Error(reason));
    return this.ensureStarted();
  }

  async embedIfIdle(
    task: 'query' | 'document',
    text: string,
    cancellation?: DecisionCancellation,
  ): Promise<Float32Array | null> {
    if (this.busy() || this.starting || this.available() !== true || cancellation?.aborted)
      return null;
    const [vector] = await this.embed({ texts: [text], task, overflow: 'truncate' }, cancellation);
    return vector ?? null;
  }

  embed(request: EmbedRequest, cancellation?: DecisionCancellation): Promise<Float32Array[]> {
    const reason = this.unavailable();
    if (reason) return Promise.reject(new Error(reason));
    if (cancellation?.aborted) return Promise.reject(new Error('embedding cancelled'));
    const texts = request.texts.map((text) => TASK_PREFIX[request.task] + text.trim());
    const keys = texts.map((text) => this.cacheKey(request, text));
    const known = keys.map((key) => this.cached(key));
    const missing = texts.filter((_, index) => !known[index]);
    if (missing.length === 0) return Promise.resolve(known as Float32Array[]);
    if (this.waiting.length >= QUEUE_LIMIT)
      return Promise.reject(new Error('the local AI queue is full'));
    return new Promise<Float32Array[]>((resolve, reject) => {
      let off = () => {};
      const job: Job = {
        request: { ...request, texts: missing },
        settled: false,
        resolve: (vectors) => {
          if (job.settled) return;
          job.settled = true;
          off();
          let next = 0;
          const all = known.map((vector, index) => {
            if (vector) return vector;
            const computed = vectors[next++]!;
            this.remember(keys[index]!, computed);
            return computed;
          });
          resolve(all);
        },
        reject: (error) => {
          if (job.settled) return;
          job.settled = true;
          off();
          reject(error);
        },
      };
      off =
        cancellation?.onCancel(() => {
          const index = this.waiting.indexOf(job);
          if (index >= 0) this.waiting.splice(index, 1);
          // An active job keeps the slot until the helper answers.
          job.reject(new Error('embedding cancelled'));
        }) ?? off;
      this.waiting.push(job);
      void this.ensureStarted().catch(() => {});
      this.pump();
    });
  }

  async setDevice(device: Device): Promise<void> {
    if (device === this.requestedDevice) return;
    this.requestedDevice = device;
    await this.stopHelper(new Error('the local AI device is changing'));
    this.running = 'idle';
    this.error = null;
    this.failedUntil = 0;
  }

  close(): Promise<void> {
    this.closing ??= this.stopHelper(new Error('the local AI engine is closed'));
    return this.closing;
  }

  private async stopHelper(reason: Error) {
    this.generation++;
    this.starting = null;
    const helper = this.helper;
    this.helper = null;
    this.actualDevice = null;
    this.rejectAll(reason);
    await helper?.kill();
  }

  private rejectAll(error: Error) {
    this.active?.reject(error);
    this.active = null;
    for (const job of this.waiting.splice(0)) job.reject(error);
  }

  private cacheKey(request: EmbedRequest, text: string) {
    const model = this.bundle.models.meeting;
    return createHash('sha256')
      .update(
        [this.bundle.release, model.sha256, request.task, request.overflow, model.dims, text].join(
          '\u0000',
        ),
      )
      .digest('hex');
  }

  private cached(key: string) {
    const vector = this.cache.get(key);
    if (vector) {
      this.cache.delete(key);
      this.cache.set(key, vector);
    }
    return vector;
  }

  private remember(key: string, vector: Float32Array) {
    this.cache.set(key, vector);
    if (this.cache.size > CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
  }

  private ensureStarted(): Promise<void> {
    if (this.running === 'ready' && this.helper) return Promise.resolve();
    if (this.starting) return this.starting;
    const generation = this.generation;
    const order: Backend[] =
      this.requestedDevice === 'auto' ? ['gpu', 'cpu'] : [this.requestedDevice];
    this.running = 'starting';
    this.error = null;
    this.starting = (async () => {
      let lastError: Error = new Error('the local AI helper did not start');
      for (const backend of order) {
        if (generation !== this.generation) return;
        try {
          const helper = await this.launch(backend, generation);
          if (generation !== this.generation) {
            await helper.kill();
            return;
          }
          this.helper = helper;
          this.actualDevice = backend;
          this.running = 'ready';
          this.pump();
          return;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
        }
      }
      if (generation !== this.generation) return;
      this.fail(lastError.message);
      throw lastError;
    })().finally(() => {
      if (generation === this.generation) this.starting = null;
    });
    return this.starting;
  }

  private launch(backend: Backend, generation: number): Promise<HelperProcess> {
    const dir = bundleDir(this.options.root, this.bundle);
    const runtime = this.bundle.runtime.targets[this.options.target!]!;
    // LiteRT-LM refuses a cache folder that does not exist.
    mkdirSync(join(dir, 'cache'), { recursive: true });
    const model = this.bundle.models.meeting;
    const helper = (this.options.launch ?? spawnHelper)({
      executable: this.options.helperPath!,
      args: [
        '--lib',
        join(dir, runtime.library),
        '--model',
        join(dir, model.file),
        '--max-input',
        String(model.maxInputTokens),
        '--backend',
        backend,
        '--threads',
        backend === 'cpu' ? String(this.options.threads) : '0',
        '--cache-dir',
        join(dir, 'cache'),
        '--api-major',
        String(this.bundle.runtime.apiVersion.major),
        '--api-minor',
        String(this.bundle.runtime.apiVersion.minor),
      ],
      cwd: dir,
      env:
        this.options.env ??
        (process.platform === 'win32'
          ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: dir }
          : {}),
    });
    return new Promise((resolve, reject) => {
      let started = false;
      let settled = false;
      const settle = (error: Error | null) => {
        if (settled) return;
        settled = true;
        stopTimer();
        if (error) {
          void helper.kill();
          reject(error);
        } else {
          started = true;
          resolve(helper);
        }
      };
      const stopTimer = this.after(READY_TIMEOUT_MS, () =>
        settle(new Error(`the local AI helper did not start within ${READY_TIMEOUT_MS / 1000} s`)),
      );
      helper.onLine((line) => {
        let message: HelperMessage | null;
        try {
          message = JSON.parse(line);
        } catch {
          message = null;
        }
        if (
          !message ||
          typeof message.type !== 'string' ||
          ((message.type === 'fatal' || message.type === 'error') &&
            typeof message.message !== 'string')
        ) {
          const reason = 'the local AI helper returned an invalid message';
          if (!started) settle(new Error(reason));
          else if (helper === this.helper) this.retire(reason);
          return;
        }
        if (!started) {
          if (message.type === 'ready') {
            if (message.backend !== backend)
              settle(new Error('the local AI helper reported a different device'));
            else settle(null);
          } else if (message.type === 'fatal') settle(new Error(message.message));
          return;
        }
        if (generation === this.generation && helper === this.helper) this.onMessage(message);
      });
      helper.onExit((detail) => {
        if (!started) {
          settle(new Error(`the local AI helper exited: ${detail}`));
          return;
        }
        if (generation !== this.generation || helper !== this.helper) return;
        this.helper = null;
        this.fail(`the local AI helper stopped: ${detail}`);
      });
    });
  }

  private retire(reason: string) {
    const helper = this.helper;
    this.helper = null;
    this.fail(reason);
    void helper?.kill();
  }

  private onMessage(message: HelperMessage) {
    if (
      (message.type !== 'result' && message.type !== 'error') ||
      !Number.isSafeInteger(message.id)
    ) {
      this.retire('the local AI helper returned an invalid message');
      return;
    }
    const job = this.active;
    if (!job || message.id !== this.activeId) return;
    if (message.type === 'error') job.reject(new Error(message.message));
    else {
      const { embeddings } = message;
      if (
        !Array.isArray(embeddings) ||
        embeddings.length !== job.request.texts.length ||
        embeddings.some(
          (vector) =>
            !Array.isArray(vector) ||
            vector.length !== this.bundle.models.meeting.dims ||
            vector.some(
              (value) => typeof value !== 'number' || !Number.isFinite(Math.fround(value)),
            ),
        )
      ) {
        this.retire('the local AI helper returned an unexpected embedding shape');
        return;
      }
      job.resolve(embeddings.map((vector) => Float32Array.from(vector)));
    }
    this.active = null;
    this.pump();
  }

  private fail(message: string) {
    this.running = 'error';
    this.error = message;
    this.actualDevice = null;
    this.failedUntil = this.now() + COOLDOWN_MS;
    this.rejectAll(new Error(message));
  }

  private pump() {
    if (!this.helper || this.running !== 'ready' || this.active) return;
    const job = this.waiting.shift();
    if (!job) return;
    if (job.settled) {
      this.pump();
      return;
    }
    this.active = job;
    this.activeId = this.nextId++;
    try {
      this.helper.write(
        JSON.stringify({
          id: this.activeId,
          texts: job.request.texts,
          overflow: job.request.overflow,
          dim: this.bundle.models.meeting.dims,
        }),
      );
    } catch (error) {
      this.helper = null;
      this.fail(`the local AI helper stopped: ${error instanceof Error ? error.message : error}`);
    }
  }
}
