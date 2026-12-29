import { createHash } from 'node:crypto';
import { providerFailure } from '@corral/adapter-pi/request-policy';
import {
  canonicalJson,
  GENERATED_IMAGE_MAX_BYTES,
  GenerateImageArgs,
  type ImageGenerationOwner,
  ImageGenerationProfile,
  type ImageGenerationResult,
  ImageInput,
  type ModelAttempt,
  type ModelAttemptStore,
} from '@corral/contracts';
import type { ToolCancellation } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { describeGeneratedPng, GeneratedMediaStore } from './artifact-store.ts';

/** Supplied only by the server's registered profile/credential resolver. Never sent to Studio. */
export interface ResolvedImageProfile {
  profile: ImageGenerationProfile;
  baseUrl: string;
  apiKey(): Promise<string | undefined>;
}
export class ImageGenerationUnavailable extends Error {
  readonly outcome: 'not_started' | 'unknown';
  constructor(message: string, outcome: 'not_started' | 'unknown') {
    super(message);
    this.outcome = outcome;
  }
}
const hash = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const MAX_RESPONSE = Math.ceil((GENERATED_IMAGE_MAX_BYTES * 4) / 3) + 65536;

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('image provider returned no body');
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > MAX_RESPONSE)
        throw new Error('image provider response exceeds the output limit');
      chunks.push(next.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel();
  }
}

interface ImageReference {
  name: string;
  mime: string;
  bytes: Buffer;
}

function imageEndpoint(resolved: ResolvedImageProfile, references: number) {
  const endpoint = new URL(
    `${resolved.baseUrl.replace(/\/+$/, '')}/images/${references ? 'edits' : 'generations'}`,
  );
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (endpoint.protocol !== 'https:' &&
      !(
        endpoint.protocol === 'http:' &&
        ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)
      ))
  )
    throw new ImageGenerationUnavailable('image profile endpoint is unsupported', 'not_started');
  return endpoint;
}

function startedAttempt(
  intent: ModelAttempt['intent'],
  profile: ImageGenerationProfile,
  args: GenerateImageArgs,
  startedAt: string,
): ModelAttempt {
  return {
    version: 2,
    attemptId: `image_${intent.owner.runId ? `${intent.owner.runId}_` : ''}${intent.requestId}`,
    intent,
    provider: profile.api,
    modelId: profile.modelId,
    status: 'started',
    startedAt,
    endedAt: null,
    payloadHash: hash(args),
    payloadBytes: Buffer.byteLength(canonicalJson(args)),
    firstEventAt: null,
    failure: null,
    usage: {
      version: 2,
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      source: 'unknown',
      costStatus: 'unknown',
      costUsd: null,
    },
  };
}

function imageRequest(
  profile: ImageGenerationProfile,
  args: GenerateImageArgs,
  references: ImageReference[],
  key: string,
): RequestInit {
  const fields = {
    model: profile.modelId,
    prompt: args.prompt,
    n: 1,
    output_format: 'png',
    ...(args.size ? { size: args.size } : {}),
    ...(args.quality ? { quality: args.quality } : {}),
  };
  let body: string | FormData = JSON.stringify(fields);
  if (references.length) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, String(value));
    for (const image of references)
      form.append(
        'image[]',
        new Blob([new Uint8Array(image.bytes)], { type: image.mime }),
        image.name,
      );
    body = form;
  }
  return {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${key}`,
      ...(references.length ? {} : { 'Content-Type': 'application/json' }),
    },
    body,
  };
}

async function imageAnswer(response: Response) {
  if (!response.ok) throw new Error(`image provider HTTP ${response.status}`);
  const body = (await boundedJson(response)) as {
    data?: { b64_json?: unknown }[];
    usage?: { input_tokens?: unknown; output_tokens?: unknown };
  };
  const tokenCount = (value: unknown) =>
    Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
  const usage = {
    inputTokens: tokenCount(body.usage?.input_tokens),
    outputTokens: tokenCount(body.usage?.output_tokens),
  };
  return {
    usage,
    source:
      usage.inputTokens !== null && usage.outputTokens !== null
        ? ('reported' as const)
        : ('unknown' as const),
    bytes() {
      const encoded = body.data?.length === 1 ? body.data[0]?.b64_json : null;
      if (
        typeof encoded !== 'string' ||
        encoded.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
      )
        throw new Error('image provider returned unsupported image content');
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded)
        throw new Error('noncanonical generated image encoding');
      return bytes;
    },
  };
}

export class ImageGenerationService {
  private readonly media: GeneratedMediaStore;
  private readonly db: Db;
  private readonly resolve: (profileId: string) => Promise<ResolvedImageProfile | null>;
  private readonly fetcher: typeof fetch;
  private readonly attempts?: ModelAttemptStore;
  private readonly now: () => string;
  constructor(
    db: Db,
    resolve: (profileId: string) => Promise<ResolvedImageProfile | null>,
    now: () => string,
    fetcher: typeof fetch = fetch,
    attempts?: ModelAttemptStore,
  ) {
    this.db = db;
    this.attempts = attempts;
    this.now = now;
    this.resolve = resolve;
    this.fetcher = fetcher;
    this.media = new GeneratedMediaStore(db, now);
    // Requests surviving a host restart must not incur another provider call.
    db.prepare(
      "UPDATE image_generation_operations SET state='unknown' WHERE state='running'",
    ).run();
  }
  async generate(
    owner: ImageGenerationOwner,
    raw: GenerateImageArgs,
    cancellation: ToolCancellation,
    expectedProfile?: ImageGenerationProfile,
    referenceImages: ImageInput[] = [],
    authorizeDispatch?: () => void,
  ): Promise<ImageGenerationResult> {
    const args = GenerateImageArgs.parse(raw);
    const references = referenceImages.map((image) => ImageInput.parse(image));
    if (
      canonicalJson(references.map((image) => image.imageId)) !==
      canonicalJson(args.references ?? [])
    )
      throw new ImageGenerationUnavailable(
        'image references were not authorized by the Coordinator',
        'not_started',
      );
    for (const image of references) {
      const bytes = Buffer.from(image.data, 'base64');
      if (
        bytes.length !== image.bytes ||
        createHash('sha256').update(bytes).digest('hex') !== image.sha256
      )
        throw new ImageGenerationUnavailable('image reference integrity changed', 'not_started');
    }
    if (cancellation.aborted)
      throw new ImageGenerationUnavailable('image generation cancelled', 'not_started');
    const resolved = await this.resolve(args.profileId);
    if (!resolved)
      throw new ImageGenerationUnavailable(
        'configure an image generation profile in model settings',
        'not_started',
      );
    const profile = ImageGenerationProfile.parse(resolved.profile);
    if (expectedProfile && canonicalJson(profile) !== canonicalJson(expectedProfile))
      throw new ImageGenerationUnavailable('image profile changed after Run start', 'not_started');
    if (profile.profileId !== args.profileId)
      throw new ImageGenerationUnavailable('image profile changed', 'not_started');
    const endpoint = imageEndpoint(resolved, references.length);
    const identity = hash({
      owner,
      args,
      profile,
      endpoint: endpoint.toString(),
      references: references.map(({ data: _data, ...metadata }) => metadata),
    });
    const existing = this.db
      .prepare(
        'SELECT identity_hash,state,result_json FROM image_generation_operations WHERE run_id=? AND effect_id=?',
      )
      .get(owner.runId, owner.effectId) as
      | { identity_hash: string; state: string; result_json: string | null }
      | undefined;
    if (existing) {
      if (existing.identity_hash !== identity)
        throw new ImageGenerationUnavailable('image operation identity changed', 'not_started');
      if (
        existing.state === 'completed' &&
        existing.result_json &&
        this.media.read(owner.runId, owner.artifactVersionId)
      )
        return JSON.parse(existing.result_json) as ImageGenerationResult;
      throw new ImageGenerationUnavailable(
        'image operation already started; outcome requires reconciliation',
        'unknown',
      );
    }
    const key = await resolved.apiKey();
    if (!key)
      throw new ImageGenerationUnavailable(
        'image profile credential is unavailable',
        'not_started',
      );
    if (cancellation.aborted)
      throw new ImageGenerationUnavailable('image generation cancelled', 'not_started');
    const attempt = startedAttempt(
      {
        requestId: owner.effectId,
        purpose: 'image',
        revision: owner.attemptNo,
        owner: {
          kind: 'image',
          id: owner.effectId,
          runId: owner.runId,
          executionId: owner.executionId,
        },
      },
      profile,
      args,
      this.now(),
    );
    try {
      this.db.transaction(() => {
        this.db
          .prepare("INSERT INTO image_generation_operations VALUES (?,?,?,?,'running',NULL)")
          .run(owner.runId, owner.effectId, identity, profile.profileId);
        this.attempts?.put(attempt);
      })();
    } catch (error) {
      if (error instanceof ImageGenerationUnavailable) throw error;
      throw new ImageGenerationUnavailable('image request could not be recorded', 'not_started');
    }

    const abort = new AbortController();
    const off = cancellation.onCancel(() => abort.abort());
    const timer = setTimeout(() => abort.abort(), profile.timeoutMs);
    let dispatched = false;
    try {
      const request = imageRequest(
        profile,
        args,
        references.map(({ name, mime, data }) => ({
          name,
          mime,
          bytes: Buffer.from(data, 'base64'),
        })),
        key,
      );
      if (abort.signal.aborted || cancellation.aborted)
        throw new ImageGenerationUnavailable('image generation cancelled', 'not_started');
      authorizeDispatch?.();
      if (abort.signal.aborted || cancellation.aborted)
        throw new ImageGenerationUnavailable('image generation cancelled', 'not_started');
      dispatched = true;
      const answer = await imageAnswer(
        await this.fetcher(endpoint, { ...request, signal: abort.signal }),
      );
      const { usage, source } = answer;
      attempt.usage = { ...attempt.usage, ...usage, source };
      this.attempts?.put(attempt);
      const bytes = answer.bytes();
      if (cancellation.aborted || abort.signal.aborted)
        throw new Error('image generation cancelled after dispatch');
      const media = this.media.put(owner, bytes);
      const result: ImageGenerationResult = {
        media,
        usage,
        costUsd: null,
      };
      attempt.status = 'completed';
      attempt.endedAt = this.now();
      this.db.transaction(() => {
        this.db
          .prepare(
            "UPDATE image_generation_operations SET state='completed',result_json=? WHERE run_id=? AND effect_id=?",
          )
          .run(canonicalJson(result), owner.runId, owner.effectId);
        this.attempts?.put(attempt);
      })();
      return result;
    } catch (error) {
      attempt.status = dispatched ? 'unknown' : 'failed';
      attempt.endedAt = this.now();
      attempt.failure = providerFailure(error);
      this.db
        .prepare(
          dispatched
            ? "UPDATE image_generation_operations SET state='unknown' WHERE run_id=? AND effect_id=?"
            : "DELETE FROM image_generation_operations WHERE run_id=? AND effect_id=? AND state='running'",
        )
        .run(owner.runId, owner.effectId);
      try {
        this.attempts?.put(attempt);
      } catch {}
      throw new ImageGenerationUnavailable(
        dispatched
          ? 'image provider operation did not produce a confirmed artifact; billing may be unknown'
          : 'image request could not be prepared',
        dispatched ? 'unknown' : 'not_started',
      );
    } finally {
      clearTimeout(timer);
      off();
    }
  }
  async draw(
    drawingId: string,
    args: GenerateImageArgs,
    references: ImageReference[],
    left: AbortSignal,
  ): Promise<Buffer> {
    if (left.aborted)
      throw new ImageGenerationUnavailable('image generation cancelled', 'not_started');
    const resolved = await this.resolve(args.profileId);
    const key = await resolved?.apiKey();
    if (left.aborted)
      throw new ImageGenerationUnavailable('image generation cancelled', 'not_started');
    if (!resolved || !key)
      throw new ImageGenerationUnavailable(
        'configure an image generation profile in model settings',
        'not_started',
      );
    const { profile } = resolved;
    const endpoint = imageEndpoint(resolved, references.length);
    const attempt = startedAttempt(
      {
        requestId: drawingId,
        purpose: 'image',
        revision: 0,
        owner: { kind: 'image', id: drawingId },
      },
      profile,
      args,
      this.now(),
    );
    this.attempts?.put(attempt);
    try {
      const answer = await imageAnswer(
        await this.fetcher(endpoint, {
          ...imageRequest(profile, args, references, key),
          signal: AbortSignal.any([left, AbortSignal.timeout(profile.timeoutMs)]),
        }),
      );
      attempt.usage = { ...attempt.usage, ...answer.usage, source: answer.source };
      const bytes = answer.bytes();
      describeGeneratedPng(bytes);
      attempt.status = 'completed';
      return bytes;
    } catch (error) {
      attempt.status = 'unknown';
      attempt.failure = providerFailure(error);
      throw new ImageGenerationUnavailable(
        error instanceof Error ? error.message : 'the image provider failed',
        'unknown',
      );
    } finally {
      attempt.endedAt = this.now();
      this.attempts?.put(attempt);
    }
  }
  read(runId: string, versionId: string) {
    return this.media.read(runId, versionId);
  }
  cleanupOrphans(): number {
    const runs = this.db
      .prepare(
        "SELECT DISTINCT m.run_id FROM generated_media m JOIN runs r ON r.id=m.run_id WHERE r.status IN ('succeeded','failed','cancelled','interrupted')",
      )
      .all() as { run_id: string }[];
    let removed = 0;
    for (const run of runs) {
      const events = this.db
        .prepare(
          "SELECT event_json FROM run_events WHERE run_id=? AND type='artifact.version_created'",
        )
        .all(run.run_id) as { event_json: string }[];
      const published = new Set(
        events.map((row) => String(JSON.parse(row.event_json).payload.artifactVersionId)),
      );
      removed += this.media.discardUnpublished(run.run_id, published);
    }
    return removed;
  }
}
