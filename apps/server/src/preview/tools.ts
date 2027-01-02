import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertBrowserCall,
  BROWSER_TOOLS,
  createPreviewBrowserTransport,
  createSharedPreviewBrowserTransport,
} from '@corral/adapter-pi';
import {
  type Clock,
  canonicalJson,
  Identifier,
  PROOF_ORIGIN,
  PreviewControlRequest,
  PreviewControlViewer,
  type ScreenProposal,
} from '@corral/contracts';
import type { ToolCancellation } from '@corral/core';
import { redactCredentials, ToolExecutionError, ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { McpClient, McpTimeoutError, type McpTransport } from '@earendil-works/pi-mcp';
import { z } from 'zod';
import {
  initialTrace,
  observeOwnedPage,
  observePreviewAction,
  type PreviewTrace,
  recordPreviewMethod,
} from './methods.ts';
import { createPreviewBrowserVerifier } from './preflight.ts';
import type { PreviewService } from './service.ts';
import { BrowserControlInterrupted, type SessionControl } from './session-control.ts';

type Execution = {
  workspaceRef?: import('@corral/contracts').WorkspaceRef;
  runId: string;
  executionId: string;
  attemptNo: number;
  effectId: string;
  name: 'preview_file' | 'preview_app' | 'preview_action';
  args: Record<string, unknown>;
};
type Browser = {
  client: McpClient;
  transport: McpTransport;
};
const DesktopControlMessage = z.tuple([
  z.enum(['connect', 'disconnect', 'status', 'take', 'release', 'revoke']),
  Identifier,
  Identifier,
  z.union([PreviewControlRequest, PreviewControlViewer]),
]);
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

async function closeConnection({ client, transport }: Browser) {
  try {
    await client.close();
  } finally {
    await transport.close();
  }
}

export class PreviewToolsBroker {
  private readonly previews: PreviewService;
  private readonly options: {
    sessionOfRun: (runId: string) => string | null;
    directory: string;
    privateDirectory?: string;
    browserExecutable?: string;
    proof?: { db: Db; clock: Clock; screenProposals?: boolean };
  };
  private readonly navigated = new Map<string, string>();
  private readonly browsers = new Map<string, Promise<Browser>>();
  private readonly effects = new Map<
    string,
    { signature: string; result: Promise<Record<string, unknown>>; sharedLeaseId?: string }
  >();
  private readonly actionTails = new Map<string, Promise<void>>();
  private readonly handoffSnapshots = new Map<
    string,
    {
      epoch: number;
      ref: string;
      result: Awaited<ReturnType<McpClient['callTool']>>;
    }
  >();
  private readonly owners = new Map<
    string,
    {
      runId: string;
      executionId: string;
      attemptNo: number;
      sessionId: string;
      workspaceRef?: Execution['workspaceRef'];
      trace?: PreviewTrace;
    }
  >();
  readonly verifyBrowserPreflight: ReturnType<typeof createPreviewBrowserVerifier>;
  private readonly unsubscribe: () => void;
  constructor(previews: PreviewService, options: PreviewToolsBroker['options']) {
    this.previews = previews;
    this.options = options;
    this.verifyBrowserPreflight = createPreviewBrowserVerifier(options);
    this.unsubscribe = previews.onStop((leaseId) => this.closeBrowser(leaseId));
  }

  execute(
    input: Execution,
    cancellation: ToolCancellation,
    authorizeTarget?: (leaseId: string) => void,
  ): Promise<Record<string, unknown>> {
    const key = `${input.runId}:${input.executionId}:${input.attemptNo}:${input.effectId}`;
    const signature = canonicalJson(input);
    const existing = this.effects.get(key);
    if (existing) {
      if (existing.signature !== signature)
        throw new ToolRefusal('REVISION_CONFLICT', 'preview effect arguments changed');
      return existing.result;
    }
    const leaseKey = input.name === 'preview_action' ? String(input.args.leaseId) : null;
    const sessionId = leaseKey ? this.options.sessionOfRun(input.runId) : null;
    const shared =
      sessionId && leaseKey ? this.previews.sharedControl(sessionId, leaseKey, input.runId) : null;
    const result =
      shared && sessionId && leaseKey
        ? shared
            .agent(
              (epoch) =>
                this.perform(input, cancellation, authorizeTarget, { control: shared, epoch }),
              {
                ...(typeof input.args.expectedEpoch === 'number'
                  ? { expectedEpoch: input.args.expectedEpoch }
                  : {}),
                ...(typeof input.args.snapshotRef === 'string'
                  ? { snapshotRef: input.args.snapshotRef }
                  : {}),
                snapshot: input.args.tool === 'browser_snapshot',
              },
            )
            .then(async (value) => {
              if (input.args.tool === 'browser_close')
                await this.previews.stop(sessionId, leaseKey);
              return value;
            })
        : leaseKey
          ? (this.actionTails.get(leaseKey) ?? Promise.resolve())
              .catch(() => {})
              .then(() => this.perform(input, cancellation, authorizeTarget))
          : this.perform(input, cancellation, authorizeTarget);
    if (leaseKey && !shared)
      this.actionTails.set(
        leaseKey,
        result.then(
          () => {},
          () => {},
        ),
      );
    this.effects.set(key, {
      signature,
      result,
      ...(shared && leaseKey ? { sharedLeaseId: leaseKey } : {}),
    });
    return result;
  }

  warmPreview(
    input: Pick<Execution, 'runId' | 'executionId' | 'attemptNo' | 'workspaceRef'>,
    screen: ScreenProposal,
  ) {
    const sessionId = this.options.sessionOfRun(input.runId);
    if (!sessionId) return;
    const leases = this.previews.list(sessionId);
    const matches = (lease: (typeof leases)[number]) =>
      (this.navigated.get(lease.leaseId) ?? lease.path) === screen.route;
    for (const lease of leases.toSorted((a, b) => Number(matches(b)) - Number(matches(a)))) {
      const { leaseId } = lease;
      const owner = this.owners.get(leaseId);
      if (
        !owner ||
        lease.runId !== input.runId ||
        lease.state !== 'ready' ||
        owner.sessionId !== sessionId ||
        owner.runId !== input.runId ||
        owner.attemptNo !== input.attemptNo ||
        owner.executionId !== input.executionId ||
        canonicalJson(owner.workspaceRef ?? null) !== canonicalJson(input.workspaceRef ?? null)
      )
        continue;
      const shared = this.previews.sharedControl(sessionId, leaseId, input.runId);
      const active = () =>
        this.owners.get(leaseId) === owner &&
        this.options.sessionOfRun(input.runId) === sessionId &&
        (!shared || (shared.state.phase === 'agent' && shared.state.epoch === 0));
      if (!active()) continue;
      const path = this.navigated.get(leaseId) ?? lease.path;
      if (path && path !== screen.route && !this.browsers.has(leaseId)) continue;
      return (signal: AbortSignal) => {
        const current = () => !signal.aborted && active();
        const read = async () => {
          if (!current()) return;
          const target = await this.previews.desktopTarget(sessionId, leaseId);
          if (!target || !!target.shared !== !!shared || !current()) return;
          const browser = await this.browser(sessionId, leaseId, target);
          const frame = await observeOwnedPage(browser.client, target.origin, screen, current);
          const latest = await this.previews.desktopTarget(sessionId, leaseId);
          if (current() && latest && canonicalJson(latest) === canonicalJson(target)) return frame;
        };
        if (shared) return shared.agent(read, { expectedEpoch: 0 });
        const job = (this.actionTails.get(leaseId) ?? Promise.resolve()).then(read);
        this.actionTails.set(
          leaseId,
          job.then(
            () => {},
            () => {},
          ),
        );
        return job;
      };
    }
  }

  async saveScreen(sessionId: string, bytes: Buffer) {
    const id = hash(Buffer.concat([Buffer.from('private:'), bytes]));
    await this.saveEvidence(
      sessionId,
      id,
      JSON.stringify({
        sessionId,
        private: true,
        mimeType: 'image/png',
        data: bytes.toString('base64'),
      }),
      true,
    );
    return id;
  }

  async desktopControl(message: unknown) {
    const [action, sessionId, leaseId, body] = DesktopControlMessage.parse(message);
    if (action === 'revoke') {
      if (this.previews.sharedControl(sessionId, leaseId))
        await this.previews.stop(sessionId, leaseId);
      return null;
    }
    return this.control(sessionId, leaseId, action, body);
  }

  async control(
    sessionId: string,
    leaseId: string,
    action: 'connect' | 'disconnect' | 'status' | 'take' | 'release',
    body: unknown,
  ) {
    const control = this.previews.sharedControl(sessionId, leaseId);
    if (!control) return null;
    if (control.state.phase === 'closed') throw new BrowserControlInterrupted('closed');
    if (action === 'connect') return control.connect(PreviewControlViewer.parse(body).viewerId);
    const snapshot = () => this.captureHandoff(sessionId, leaseId, control);
    if (action === 'disconnect') {
      const { viewerId } = PreviewControlViewer.parse(body);
      try {
        await control.disconnect(viewerId, snapshot);
        return control.state;
      } catch (error) {
        if (error instanceof BrowserControlInterrupted && error.reason === 'closed')
          await this.previews.stop(sessionId, leaseId);
        throw error;
      }
    }
    if (!(await this.previews.desktopTarget(sessionId, leaseId))) {
      await this.previews.stop(sessionId, leaseId);
      throw new BrowserControlInterrupted('closed');
    }
    try {
      if (action === 'status') return control.status(PreviewControlViewer.parse(body).viewerId);
      const request = PreviewControlRequest.parse(body);
      return await (action === 'take' ? control.take(request) : control.release(request, snapshot));
    } catch (error) {
      if (error instanceof BrowserControlInterrupted && error.reason === 'closed')
        await this.previews.stop(sessionId, leaseId);
      throw error;
    }
  }

  private async captureHandoff(sessionId: string, leaseId: string, control: SessionControl) {
    const { epoch } = control.state;
    const browser = await this.browser(sessionId, leaseId);
    const result = await browser.client.callTool('browser_snapshot', {});
    if (result.isError || control.state.epoch !== epoch) return null;
    const ref = `snapshot_${randomUUID().replaceAll('-', '')}`;
    this.handoffSnapshots.set(leaseId, { epoch, ref, result });
    return ref;
  }

  private recordNavigation(
    runId: string,
    sessionId: string,
    leaseId: string,
    raw: string,
    origin?: string,
  ) {
    const proof = this.options.proof;
    if (!proof) return;
    const previous = this.navigated.get(leaseId);
    this.navigated.delete(leaseId);
    const url = URL.parse(raw, origin ? undefined : PROOF_ORIGIN);
    if (!url || !['http:', 'https:'].includes(url.protocol) || (origin && url.origin !== origin))
      return;
    const route = url.pathname;
    if (route.length > 2048 || route.startsWith('//') || /%2f|%5c/i.test(route)) return;
    let decoded: string;
    try {
      decoded = decodeURIComponent(route);
    } catch {
      return;
    }
    if (/[\\\p{Cc}]/u.test(decoded) || redactCredentials(decoded) !== decoded) return;
    if (previous !== route)
      proof.db
        .prepare(
          'INSERT INTO proof_run_navigated_routes(run_id,session_id,route,recorded_at) VALUES(?,?,?,?)',
        )
        .run(runId, sessionId, route, proof.clock.nowIso());
    this.navigated.set(leaseId, route);
  }

  private async perform(
    input: Execution,
    cancellation: ToolCancellation,
    authorizeTarget?: (leaseId: string) => void,
    shared?: { control: SessionControl; epoch: number },
  ): Promise<Record<string, unknown>> {
    const sessionId = this.options.sessionOfRun(input.runId);
    if (!sessionId || cancellation.aborted)
      throw new ToolRefusal('TARGET_TERMINAL', 'preview requires a live session execution');
    if (input.name === 'preview_file' || input.name === 'preview_app') {
      const lease = await this.previews.start(
        sessionId,
        input.name === 'preview_file'
          ? { path: String(input.args.path), runId: input.runId }
          : {
              operationId: String(input.args.operationId),
              port: Number(input.args.port),
              ...(input.args.entryPath ? { entryPath: String(input.args.entryPath) } : {}),
            },
        { runId: input.runId, authorizeTarget, workspaceRef: input.workspaceRef },
      );
      if (cancellation.aborted || lease.runId !== input.runId) {
        await this.previews.stop(sessionId, lease.leaseId);
        throw new ToolRefusal('TARGET_TERMINAL', 'preview target is outside this run');
      }
      const entryPath = lease.path || input.args.entryPath;
      let trace: PreviewTrace | undefined;
      if (
        input.name === 'preview_app' &&
        lease.kind === 'service' &&
        typeof entryPath === 'string' &&
        entryPath
      ) {
        this.recordNavigation(input.runId, sessionId, lease.leaseId, entryPath);
        const proof = this.options.proof;
        const start = proof?.screenProposals && initialTrace(entryPath, lease.origin);
        const control = this.previews.sharedControl(sessionId, lease.leaseId, input.runId);
        if (
          proof &&
          start &&
          (!control || (control.state.epoch === 0 && control.state.phase === 'agent'))
        )
          trace = recordPreviewMethod(proof, input, lease, start);
      }
      this.owners.set(lease.leaseId, {
        workspaceRef: input.workspaceRef,
        runId: input.runId,
        executionId: input.executionId,
        attemptNo: input.attemptNo,
        sessionId,
        ...(trace ? { trace } : {}),
      });
      return {
        leaseId: lease.leaseId,
        kind: lease.kind,
        path: lease.path,
        ...(lease.operationId ? { operationId: lease.operationId } : {}),
      };
    }
    const leaseId = String(input.args.leaseId);
    const owner = this.owners.get(leaseId);
    if (canonicalJson(owner?.workspaceRef ?? null) !== canonicalJson(input.workspaceRef ?? null))
      throw new ToolRefusal('CAPABILITY_DENIED', 'preview belongs to another branch');
    const tool = String(input.args.tool);
    const args = input.args.args;
    const lease = this.previews.list(sessionId).find((item) => item.leaseId === leaseId);
    if (!lease || lease.runId !== input.runId || lease.state !== 'ready')
      throw new ToolExecutionError(
        'tool_target_changed',
        'CAPABILITY_DENIED',
        'preview lease belongs to another run or has ended',
      );
    if (
      !BROWSER_TOOLS.has(tool) ||
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      ['filename', 'paths', 'time'].some((name) => name in args)
    )
      throw new ToolRefusal('CAPABILITY_DENIED', 'preview action is not available');
    const cancel = cancellation.onCancel(() => {
      void this.previews.stop(sessionId, leaseId).catch(() => {});
    });
    try {
      const target = await this.previews.desktopTarget(sessionId, leaseId);
      if (!target) {
        if (shared) {
          void this.previews.stop(sessionId, leaseId).catch(() => {});
          throw new BrowserControlInterrupted('closed');
        }
        throw new ToolExecutionError(
          'tool_target_changed',
          'CAPABILITY_DENIED',
          'preview target no longer available',
        );
      }
      if (cancellation.aborted)
        throw new ToolRefusal('TARGET_TERMINAL', 'preview action cancelled');
      const callArgs = { ...args } as Record<string, unknown>;
      try {
        if (tool === 'browser_navigate' && typeof callArgs.url === 'string')
          callArgs.url = new URL(callArgs.url, target.url).href;
        assertBrowserCall(target, tool, callArgs);
      } catch (error) {
        throw new ToolRefusal(
          'CAPABILITY_DENIED',
          error instanceof Error ? error.message : 'preview action is not available',
        );
      }
      authorizeTarget?.(leaseId);
      if (shared && tool === 'browser_close') return { result: { content: [], isError: false } };

      const handoff =
        tool === 'browser_snapshot' && shared ? this.handoffSnapshots.get(leaseId) : undefined;
      if (handoff) this.handoffSnapshots.delete(leaseId);
      const returned =
        handoff &&
        handoff.epoch === shared?.epoch &&
        Object.entries(callArgs).every(([option, value]) => option === 'boxes' && value === false)
          ? handoff
          : null;
      const browser = await this.browser(sessionId, leaseId, target);
      if (cancellation.aborted)
        throw new ToolRefusal('TARGET_TERMINAL', 'preview action cancelled');
      const proof = this.options.proof;
      const current = () =>
        owner &&
        owner.runId === input.runId &&
        owner.sessionId === sessionId &&
        owner.attemptNo === input.attemptNo &&
        owner.executionId === input.executionId &&
        this.owners.get(leaseId) === owner &&
        !cancellation.aborted &&
        this.options.sessionOfRun(input.runId) === sessionId &&
        (!shared
          ? !target.shared
          : shared.epoch === 0 &&
            shared.control.state.phase === 'agent' &&
            shared.control.state.epoch === 0);
      let observed: PreviewTrace | undefined;
      if (
        tool !== 'browser_take_screenshot' &&
        tool !== 'browser_snapshot' &&
        !tool.startsWith('browser_verify_')
      ) {
        this.navigated.delete(leaseId);
        if (
          owner &&
          proof?.screenProposals &&
          lease.kind === 'service' &&
          tool !== 'browser_wait_for'
        ) {
          const trace = owner.trace;
          delete owner.trace;
          if (current()) {
            observed = await observePreviewAction(
              browser.client,
              target.origin,
              trace,
              tool,
              callArgs,
            );
            if (cancellation.aborted)
              throw new ToolRefusal('TARGET_TERMINAL', 'preview action cancelled');
          }
        }
      }
      const result = returned?.result ?? (await browser.client.callTool(tool, callArgs));
      if (cancellation.aborted)
        throw new ToolRefusal('TARGET_TERMINAL', 'preview action cancelled');
      if (JSON.stringify(result).length > 4 * 1024 * 1024)
        throw new Error('preview evidence exceeds storage limit');
      const snapshotRef =
        shared && tool === 'browser_snapshot' && !result.isError
          ? (returned?.ref ?? `snapshot_${randomUUID().replaceAll('-', '')}`)
          : null;
      const observation =
        shared && shared.epoch > 0
          ? {
              private: true as const,
              epoch: shared.epoch,
              snapshotRef,
              isError: result.isError === true,
            }
          : null;
      const evidence = JSON.stringify({
        sessionId,
        runId: input.runId,
        executionId: input.executionId,
        attemptNo: input.attemptNo,
        effectId: input.effectId,
        leaseId,
        tool,
        ...(observation ?? { result }),
      });
      const evidenceId = hash(evidence);
      await this.saveEvidence(sessionId, evidenceId, evidence, !!observation);
      const recordable = !observation && !result.isError && !cancellation.aborted;
      const safe = structuredClone(result) as {
        content?: { type: string; data?: string; mimeType?: string; text?: string }[];
        isError?: boolean;
      };
      if (recordable && lease.kind === 'service' && this.options.proof) {
        let url =
          tool === 'browser_navigate' && typeof callArgs.url === 'string'
            ? callArgs.url
            : undefined;
        for (const item of safe.content ?? []) {
          if (item.type !== 'text' || !item.text) continue;
          const page = /^(?:- )?Page URL:[ \t]*(\S*)/m.exec(item.text);
          if (page) {
            url = page[1];
            break;
          }
        }
        if (url !== undefined)
          this.recordNavigation(input.runId, sessionId, leaseId, url, target.origin);
      }
      for (const item of safe.content ?? []) {
        if (item.type === 'image' && item.data) {
          const bytes = Buffer.from(item.data, 'base64');
          const imageId = hash(
            observation ? Buffer.concat([Buffer.from('private:'), bytes]) : bytes,
          );
          await this.saveEvidence(
            sessionId,
            imageId,
            JSON.stringify({
              sessionId,
              ...(observation ? { private: true } : {}),
              mimeType: item.mimeType,
              data: item.data,
            }),
            !!observation,
          );
          const proof = this.options.proof;
          if (proof && recordable && !cancellation.aborted && tool === 'browser_take_screenshot')
            proof.db
              .prepare(`INSERT INTO proof_run_reference_images(run_id,session_id,evidence_id,route,recorded_at)
              VALUES(?,?,?,?,?) ON CONFLICT(run_id,evidence_id) DO NOTHING`)
              .run(
                input.runId,
                sessionId,
                imageId,
                this.navigated.get(leaseId) ?? null,
                proof.clock.nowIso(),
              );
          delete item.data;
          Object.assign(item, {
            ...(observation ? { private: true } : {}),
            evidenceId: imageId,
            url: `/api/v1/sessions/${encodeURIComponent(sessionId)}/preview-evidence/${imageId}`,
          });
        }
        if (item.text) item.text = item.text.replaceAll(this.options.directory, '[preview]');
        if (item.text && this.options.privateDirectory)
          item.text = item.text.replaceAll(this.options.privateDirectory, '[preview]');
        if (observation && item.text) item.text = redactCredentials(item.text, true);
      }
      const response = {
        evidenceId,
        result: safe,
        ...(observation ? { private: true, recordedResult: { evidenceId, ...observation } } : {}),
      };
      if (owner && proof && observed && recordable && current()) {
        const confirmation =
          shared && result.content.every((item) => item.type === 'text' && item.text === '')
            ? await browser.client.callTool('browser_snapshot', {}).catch(() => null)
            : result;
        const live = await this.previews.desktopTarget(sessionId, leaseId);
        if (confirmation && live && canonicalJson(live) === canonicalJson(target) && current()) {
          const trace = recordPreviewMethod(proof, input, lease, observed, confirmation);
          if (trace) owner.trace = trace;
        }
      }
      if (tool !== 'browser_snapshot') return response;
      const browserTools = z
        .object({
          tools: z
            .array(
              z.object({
                name: z.string(),
                description: z.string().optional(),
                inputSchema: z.record(z.string(), z.unknown()),
              }),
            )
            .max(128),
        })
        .parse(await browser.client.request('tools/list', {}))
        .tools.filter((item) => BROWSER_TOOLS.has(item.name))
        .map(({ name, description, inputSchema }) => {
          const properties = inputSchema.properties as Record<string, unknown> | undefined;
          return {
            name,
            description,
            inputSchema: {
              ...inputSchema,
              ...(properties
                ? {
                    properties: Object.fromEntries(
                      Object.entries(properties).filter(
                        ([key]) => !['filename', 'paths', 'time'].includes(key),
                      ),
                    ),
                  }
                : {}),
            },
          };
        });
      if (shared && snapshotRef) shared.control.snapshot(shared.epoch, snapshotRef);
      return {
        ...response,
        browserTools,
        ...(shared && snapshotRef ? { epoch: shared.epoch, snapshotRef } : {}),
      };
    } catch (error) {
      if (error instanceof McpTimeoutError)
        throw new ToolExecutionError('tool_timeout', 'TARGET_TERMINAL');
      throw error;
    } finally {
      cancel();
    }
  }

  async removePrivateEvidence(sessionId: string) {
    if (!this.options.privateDirectory) return;
    const root = this.options.privateDirectory;
    await Promise.all(
      ['browsers', 'evidence'].map((folder) =>
        rm(join(root, folder, hash(sessionId)), { force: true, recursive: true }),
      ),
    );
  }

  private async saveEvidence(sessionId: string, id: string, body: string, restricted: boolean) {
    const root = restricted
      ? (this.options.privateDirectory ?? this.options.directory)
      : this.options.directory;
    const directory = join(root, 'evidence', hash(sessionId));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(join(directory, `${id}.json`), body, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }

  async evidence(
    sessionId: string,
    id: string,
  ): Promise<{ contentType: string; bytes: Buffer } | null> {
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    for (const root of [this.options.privateDirectory, this.options.directory]) {
      if (!root) continue;
      try {
        const record = JSON.parse(
          await readFile(join(root, 'evidence', hash(sessionId), `${id}.json`), 'utf8'),
        );
        if (record.sessionId !== sessionId) continue;
        if (
          typeof record.data === 'string' &&
          ['image/png', 'image/jpeg', 'image/webp'].includes(record.mimeType)
        )
          return { contentType: record.mimeType, bytes: Buffer.from(record.data, 'base64') };
        return { contentType: 'application/json', bytes: Buffer.from(JSON.stringify(record)) };
      } catch {}
    }
    return null;
  }

  private browser(
    sessionId: string,
    leaseId: string,
    validatedTarget?: NonNullable<Awaited<ReturnType<PreviewService['desktopTarget']>>>,
  ): Promise<Browser> {
    const existing = this.browsers.get(leaseId);
    if (existing) return existing;
    const evict = () => {
      if (this.browsers.get(leaseId) !== starting) return false;
      this.browsers.delete(leaseId);
      this.handoffSnapshots.delete(leaseId);
      return true;
    };
    const starting = (async () => {
      const target = validatedTarget ?? (await this.previews.desktopTarget(sessionId, leaseId));
      if (!target) throw new ToolRefusal('TARGET_NOT_FOUND', 'preview is no longer available');
      const directory =
        target.shared && this.options.privateDirectory
          ? join(this.options.privateDirectory, 'browsers', hash(sessionId), leaseId)
          : join(this.options.directory, 'browsers', leaseId);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const desktop = target.shared
        ? this.previews.desktopBrowser?.connect(sessionId, leaseId, target, () => {
            if (evict()) void starting.then(closeConnection).catch(() => {});
          })
        : undefined;
      const transport = desktop
        ? await createSharedPreviewBrowserTransport(desktop, directory).catch((error: unknown) => {
            desktop.close();
            throw error;
          })
        : await this.headlessBrowser(sessionId, leaseId, target, directory);
      const client = new McpClient({
        name: 'Corral owned preview',
        version: '1',
        requestTimeoutMs: 20000,
      });
      try {
        await client.connect(transport);
        if (!target.shared) {
          const navigation = await client.callTool('browser_navigate', { url: target.url });
          if (navigation.isError) throw new Error('preview initial navigation failed');
        }
        return { client, transport };
      } catch (error) {
        await closeConnection({ client, transport });
        throw error;
      }
    })();
    this.browsers.set(leaseId, starting);
    void starting.catch(evict);
    return starting;
  }

  private async headlessBrowser(
    sessionId: string,
    leaseId: string,
    target: NonNullable<Awaited<ReturnType<PreviewService['desktopTarget']>>>,
    directory: string,
  ) {
    const preflight = await this.verifyBrowserPreflight();
    if (!preflight.ok) throw new ToolRefusal('CAPABILITY_DENIED', preflight.message);
    return createPreviewBrowserTransport(target, {
      executablePath: preflight.executablePath,
      timeoutMs: 15000,
      cwd: directory,
      directory,
      leaseDirectory: join(this.options.directory, 'process-leases'),
      revalidate: () => this.previews.desktopTarget(sessionId, leaseId),
    });
  }

  private async closeBrowser(leaseId: string) {
    this.navigated.delete(leaseId);
    this.owners.delete(leaseId);
    this.handoffSnapshots.delete(leaseId);
    for (const [key, effect] of this.effects)
      if (effect.sharedLeaseId === leaseId) this.effects.delete(key);
    const pending = this.browsers.get(leaseId);
    if (!pending) return;
    this.browsers.delete(leaseId);
    const browser = await pending.catch(() => null);
    if (browser) await closeConnection(browser);
  }
  async dispose() {
    this.unsubscribe();
    await Promise.all([...this.browsers.keys()].map((id) => this.closeBrowser(id)));
  }
  async closeRun(runId: string) {
    const sessionId = this.options.sessionOfRun(runId);
    if (!sessionId) return;
    await Promise.all(
      this.previews
        .list(sessionId)
        .filter((lease) => lease.runId === runId && lease.state === 'ready')
        .map((lease) => this.previews.stop(sessionId, lease.leaseId)),
    );
  }
  async closeExecution(runId: string, executionId: string) {
    await Promise.all(
      [...this.owners.entries()]
        .filter(([, owner]) => owner.runId === runId && owner.executionId === executionId)
        .map(async ([leaseId, owner]) => {
          await this.previews.stop(owner.sessionId, leaseId);
          this.owners.delete(leaseId);
        }),
    );
  }
}
