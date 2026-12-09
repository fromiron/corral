import { createHash } from 'node:crypto';
import {
  assertBrowserCall,
  type McpProbeTool,
  probeMcp,
  type SdkResources,
} from '@corral/adapter-pi';
import {
  type AgentStartInput,
  type Clock,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  type McpChallenge,
  type ProjectToolConfig,
  type ProjectToolConfigRevision,
  type RegisteredExecutionRecord,
} from '@corral/contracts';
import type { SqliteHarnessStore } from '@corral/storage-sqlite';
import type { WorkspaceService } from '../files/service.ts';
import { ContentReviewRequired } from '../repo-config/decisions.ts';
import type { McpCredentials } from './mcp-credentials.ts';

export interface ProbeResult {
  executionTrust?: RegisteredExecutionRecord;
  operationId: string;
  configRevision: number;
  fingerprint: string;
  observedAt: string;
  tools: McpProbeTool[];
}
const cancellationKey = (id: string) =>
  `probe_cancel_${createHash('sha256').update(id).digest('hex')}`;

export class McpService {
  private verifyPackage: ((hash: string) => void) | undefined;
  setPackageVerifier(verify: (hash: string) => void) {
    this.verifyPackage = verify;
  }
  private verifyOwnedPackage(server: { sourcePackageHash?: string }) {
    if (!server.sourcePackageHash) return;
    if (!this.verifyPackage) throw new Error('package integrity verifier unavailable');
    this.verifyPackage(server.sourcePackageHash);
  }
  readonly files: WorkspaceService;
  readonly credentials: McpCredentials;
  private readonly probeOptions: {
    store: SqliteHarnessStore;
    clock: Clock;
    leaseDirectory: string;
    runProbe?: typeof probeMcp;
  };
  private probeJob: {
    operationId: string;
    key: string;
    projectId: string;
    serverId: string;
    controller: AbortController;
    promise: Promise<ProbeResult>;
  } | null = null;
  private cleanupFailed = false;
  private changingConfiguration = false;
  constructor(
    files: WorkspaceService,
    credentials: McpCredentials,
    probeOptions: McpService['probeOptions'],
  ) {
    this.files = files;
    this.credentials = credentials;
    this.probeOptions = probeOptions;
  }

  probe(
    projectId: string,
    serverId: string,
    input: { operationId: string; configRevision: number; fingerprint: string; sessionId?: string },
  ): Promise<ProbeResult> {
    const request = { projectId, serverId, ...input };
    const key = canonicalJson(request);
    const cached = this.probeOptions.store.receiptResult<ProbeResult | { error: string }>(
      input.operationId,
      request,
    );
    if (cached)
      return 'error' in cached ? Promise.reject(new Error(cached.error)) : Promise.resolve(cached);
    if (
      this.probeOptions.store.receiptResult(cancellationKey(input.operationId), {
        operationId: input.operationId,
      })
    )
      return Promise.reject(new Error('MCP probe cancelled'));
    if (this.probeJob?.operationId === input.operationId) {
      if (this.probeJob.key !== key) return Promise.reject(new Error('operation payload changed'));
      return this.probeJob.promise;
    }
    if (this.probeJob || this.cleanupFailed || this.changingConfiguration)
      return Promise.reject(new Error('MCP probe is busy or cleanup is unconfirmed'));
    const controller = new AbortController();
    let evidence: RegisteredExecutionRecord | null = null;
    let launched = false;
    const promise = (async (): Promise<ProbeResult> => {
      const context = await this.files.mcpProbeContext(
        projectId,
        serverId,
        input.configRevision,
        input.sessionId,
      );
      let connected = false;
      const check = async (stage: 'prepare' | 'connect' | 'after' = 'prepare') => {
        const current = await this.files.mcpProbeContext(
          projectId,
          serverId,
          input.configRevision,
          input.sessionId,
        );
        this.verifyOwnedPackage(current.server);
        if (
          controller.signal.aborted ||
          (current.server.sourcePackageHash &&
            this.probeOptions.store.packageManagement(current.server.sourcePackageHash).status !==
              'enabled') ||
          current.fingerprint !== input.fingerprint ||
          current.copyIdentity !== context.copyIdentity ||
          current.cwd !== context.cwd
        )
          throw new Error('MCP launch requires current fingerprint trust');
        const content = await this.files.mcpContent(
          projectId,
          current.server,
          current.fingerprint,
          input.sessionId,
          {
            owner: { operationId: input.operationId },
            consume: stage === 'connect' && current.server.transport === 'stdio',
            useStarted: stage === 'after' && connected,
          },
        );
        if (stage === 'connect') connected = true;
        return content;
      };
      evidence = await check();
      const tools = await (this.probeOptions.runProbe ?? probeMcp)({
        server: context.server,
        ...(context.cwd ? { cwd: context.cwd } : {}),
        leaseDirectory: this.probeOptions.leaseDirectory,
        signal: controller.signal,
        dispatched: () => {
          launched = true;
        },
        authorization: async (_id, challenge) => {
          await check('connect');
          return context.server.transport === 'http'
            ? this.credentials.authorization(
                projectId,
                context.server,
                async () => {
                  await check();
                },
                challenge,
              )
            : undefined;
        },
      });
      await check('after');
      return this.probeOptions.store.receipt(input.operationId, request, () => ({
        operationId: input.operationId,
        configRevision: input.configRevision,
        fingerprint: input.fingerprint,
        observedAt: this.probeOptions.clock.nowIso(),
        ...(evidence
          ? { executionTrust: { ...evidence, launchedCommand: evidence.reviewedCommand } }
          : {}),
        tools,
      }));
    })()
      .catch((error) => {
        if (error instanceof ContentReviewRequired) throw error;
        if (error instanceof Error && error.message === 'MCP probe cleanup unconfirmed')
          this.cleanupFailed = true;
        const message = this.cleanupFailed
          ? 'MCP probe cleanup unconfirmed'
          : controller.signal.aborted
            ? 'MCP probe cancelled'
            : error instanceof Error &&
                ([
                  'MCP probe failed',
                  'MCP connection refused',
                  'MCP server name could not be resolved',
                  'MCP probe timed out',
                  'MCP probe authorization failed',
                  'MCP launch requires current fingerprint trust',
                  'package requires trust before MCP launch',
                  'project tool revision changed',
                ].includes(error.message) ||
                  /^MCP server returned HTTP [1-5]\d{2}$/.test(error.message))
              ? error.message
              : 'MCP probe failed';
        this.probeOptions.store.receipt(input.operationId, request, () => ({
          error: message,
          ...(evidence
            ? {
                executionTrust: {
                  ...evidence,
                  launchedCommand: launched ? evidence.reviewedCommand : null,
                },
              }
            : {}),
        }));
        throw new Error(message);
      })
      .finally(() => {
        if (this.probeJob?.operationId === input.operationId) this.probeJob = null;
      });
    this.probeJob = {
      operationId: input.operationId,
      key,
      projectId,
      serverId,
      controller,
      promise,
    };
    return promise;
  }

  async cancelPackageProbe(hash: string) {
    const job = this.probeJob;
    if (!job) return;
    const server = this.files.projectTools
      .latest(job.projectId)
      ?.mcpServers?.find((entry) => entry.id === job.serverId);
    if (server?.sourcePackageHash === hash) await this.cancelProbe(job.operationId, job.projectId);
  }

  async cancelProbe(operationId?: string, projectId?: string) {
    if (operationId) this.files.cancelPendingContent({ operationId });
    const job = this.probeJob;
    const id =
      operationId ??
      (job?.projectId === projectId || projectId === undefined ? job?.operationId : undefined);
    if (id)
      this.probeOptions.store.receipt(cancellationKey(id), { operationId: id }, () => ({
        cancelled: true,
      }));
    if (
      this.cleanupFailed ||
      (id &&
        this.probeOptions.store.receiptOutcome<{ error?: string }>(id)?.error ===
          'MCP probe cleanup unconfirmed')
    )
      throw new Error('MCP probe cleanup unconfirmed');
    if (
      !job ||
      (operationId && job.operationId !== operationId) ||
      (projectId && job.projectId !== projectId)
    )
      return;
    job.controller.abort();
    await job.promise.catch(() => {});
    if (this.cleanupFailed) throw new Error('MCP probe cleanup unconfirmed');
  }

  async updateTools(
    projectId: string,
    expectedRevision: number,
    build: () => ProjectToolConfig,
    operation?: {
      operationId: string;
      input: unknown;
      saved?: (config: ProjectToolConfigRevision) => void;
    },
  ): Promise<ProjectToolConfigRevision> {
    if (operation) {
      const cached = this.probeOptions.store.receiptResult<ProjectToolConfigRevision>(
        operation.operationId,
        operation.input,
      );
      if (cached) return cached;
    }
    if ((this.files.projectTools.latest(projectId)?.revision ?? 0) !== expectedRevision)
      throw new Error('project tool revision changed');
    const config = this.files.validateProjectTools(projectId, expectedRevision, build());
    if (this.changingConfiguration)
      throw new Error('MCP settings are being saved; retry after completion');
    this.changingConfiguration = true;
    try {
      await this.cancelProbe(undefined, projectId);
      const save = () => {
        const saved = this.files.configureProjectTools(projectId, expectedRevision, config);
        operation?.saved?.(saved);
        return saved;
      };
      return operation
        ? this.probeOptions.store.receipt(operation.operationId, operation.input, save)
        : save();
    } finally {
      this.changingConfiguration = false;
    }
  }

  async resources(
    runId: string,
    harness: EffectiveHarnessSnapshot,
    workspaceRef?: AgentStartInput['workspaceRef'],
  ): Promise<Pick<SdkResources, 'cwd' | 'mcp'>> {
    const selection = harness.projectTools;
    if (selection?.mcpServerIds?.length) {
      if (harness.policy !== 'trusted-native')
        throw new Error('MCP requires trusted-native policy');
      const runtime = await this.files.runtimeMcp(runId, selection, { prepare: true });
      for (const { server } of runtime.servers) this.verifyOwnedPackage(server);
      return {
        cwd: runtime.cwd,
        mcp: runtime.servers.map(({ server, fingerprint }) => ({ server, fingerprint })),
      };
    }
    const cwd =
      harness.policy === 'trusted-native'
        ? this.files.workingDirectoryForRun(runId, workspaceRef)
        : null;
    return cwd ? { cwd } : {};
  }
  async checkTool(input: AgentStartInput, name: string, args: Record<string, unknown>) {
    const selection = input.harness?.projectTools;
    if (input.harness?.policy !== 'trusted-native' || !selection?.mcpServerIds?.length)
      throw new Error('MCP server is not selected');
    const id =
      /^mcp__(.+?)__/.exec(name)?.[1] ??
      (typeof args.server === 'string' ? args.server : undefined);
    const runtime = await this.files.runtimeMcp(input.runId, selection, {
      serverId: id,
      owner: this.owner(input, id ?? 'resources'),
      useStarted: true,
    });
    const selected = runtime.servers.find(({ server }) => server.id === id)?.server;
    if (selected?.transport === 'stdio' && selected.browser)
      assertBrowserCall(selected.browser, name.slice(`mcp__${id}__`.length), args);
    if (
      id
        ? !runtime.servers.some(({ server }) => server.id === id)
        : !['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'].includes(
            name,
          ) ||
          (args.server !== undefined &&
            !runtime.servers.some(({ server }) => server.id === args.server))
    )
      throw new Error('MCP server is not selected');
    const evidence = runtime.servers.find((row) => row.server.id === id)?.content;
    if (evidence)
      return { source: evidence.source, digest: evidence.digest, reviewRef: evidence.reviewRef };
  }
  private recordId(input: AgentStartInput, id: string) {
    return (
      'mcp_' +
      createHash('sha256')
        .update(canonicalJson(this.owner(input, id)))
        .digest('hex')
    );
  }
  private record(input: AgentStartInput, id: string, evidence: RegisteredExecutionRecord | null) {
    if (!input.sessionId || !evidence) return;
    const records = this.files.sharedConfig.decisions;
    const key = this.recordId(input, id);
    if (!records.db.prepare('SELECT 1 FROM registered_launch_records WHERE record_id=?').get(key))
      records.record(this.files.sharedConfig.sessionScope(input.sessionId), key, null, {
        ...evidence,
        owner: this.owner(input, id),
        commandId: id,
      });
  }
  dispatched(input: AgentStartInput, id: string, tool?: string) {
    if (!input.sessionId || !input.harness?.projectTools?.mcpServerIds?.includes(id)) return;
    const records = this.files.sharedConfig.decisions,
      key = this.recordId(input, id);
    const stored = records.db
      .prepare(
        'SELECT evidence_json FROM registered_launch_records WHERE record_id=? AND session_id=?',
      )
      .pluck()
      .get(key, input.sessionId) as string | undefined;
    if (!stored) return;
    records.started(key);
    if (!tool) return;
    const name = `mcp__${id}__${tool}`;
    if (!input.harness.allowedTools.includes(name)) return;
    const evidence: RegisteredExecutionRecord = JSON.parse(stored);
    records.record(
      this.files.sharedConfig.sessionScope(input.sessionId),
      'mcp_call_' + records.id(),
      null,
      { ...evidence, commandId: name, launchedCommand: [id, tool] },
    );
  }
  private owner(input: AgentStartInput, serverId: string) {
    return {
      runId: input.runId,
      executionId: input.executionId,
      attemptNo: input.attemptNo,
      effectId: 'mcp_' + createHash('sha256').update(serverId).digest('hex'),
    };
  }
  async authorization(input: AgentStartInput, id: string, challenge?: McpChallenge) {
    const selection = input.harness?.projectTools;
    if (input.harness?.policy !== 'trusted-native' || !selection?.mcpServerIds?.includes(id))
      throw new Error('MCP server is not selected');
    const runtime = await this.files.waitContent(() =>
      this.files.runtimeMcp(input.runId, selection, {
        serverId: id,
        owner: this.owner(input, id),
        consume: true,
      }),
    );
    const selected = runtime.servers.find(({ server }) => server.id === id);
    if (!selected) throw new Error('MCP server is not selected');
    this.record(input, id, selected.content);
    if (selected.server.transport === 'stdio') return;
    return this.credentials.authorization(
      selection.projectId,
      selected.server,
      async () => {
        const current = (await this.files.runtimeMcp(input.runId, selection)).servers.find(
          ({ server }) => server.id === id,
        );
        if (!current || current.fingerprint !== selected.fingerprint)
          throw new Error('MCP trust changed');
      },
      challenge,
    );
  }
  async authentication(projectId: string, id: string, fingerprint: string) {
    const inspected = await this.files.inspectMcpServer(projectId, id);
    this.verifyOwnedPackage(inspected.server);
    if (
      inspected.server.transport !== 'http' ||
      (inspected.server.sourcePackageHash &&
        this.probeOptions.store.packageManagement(inspected.server.sourcePackageHash).status !==
          'enabled') ||
      !inspected.trustedAt ||
      inspected.fingerprint !== fingerprint
    )
      throw new Error('MCP launch requires current fingerprint trust');
    const check = async () => {
      const current = await this.files.inspectMcpServer(projectId, id);
      this.verifyOwnedPackage(current.server);
      if (
        !current.trustedAt ||
        (current.server.sourcePackageHash &&
          this.probeOptions.store.packageManagement(current.server.sourcePackageHash).status !==
            'enabled') ||
        current.fingerprint !== fingerprint ||
        canonicalJson(current.server) !== canonicalJson(inspected.server)
      )
        throw new Error('MCP trust changed');
    };
    return { server: inspected.server, check };
  }
}
