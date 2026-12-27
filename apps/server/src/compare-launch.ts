import {
  type Clock,
  type CommandError,
  type CompareLaunchRequest,
  type CompareLaunchResult,
  type CompareLaunchSide,
  type ComparisonExternalAgent,
  type CreateRunRequest,
  comparisonGroupId,
  type ModelProfileSnapshot,
  SCHEMA_VERSION,
} from '@corral/contracts';
import {
  type Coordinator,
  type createWorkStarter,
  type RunStore,
  type StartRunResult,
  ToolRefusal,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import type { AgentRegistry } from './acp-registry/service.ts';
import { WorkspaceError, type WorkspaceService } from './files/service.ts';
import { ImageRefusal, type ImageStore } from './images.ts';
import { FeatureError } from './repo-config/routes.ts';
import { openComparison, recordComparisonMembers } from './sub-sessions.ts';

type Comparison = Awaited<ReturnType<typeof openComparison>>;
type Side = Comparison['sides'][number];
type SideInput = Pick<Side, 'commandId' | 'sessionId' | 'choice'>;
type Models = Record<string, ModelProfileSnapshot>;
type SessionRun = CreateRunRequest & { sessionId: string };

interface CompareLaunchDeps {
  db: Db;
  clock: Clock;
  files: WorkspaceService;
  images: Pick<ImageStore, 'read' | 'put'>;
  corrals: Pick<SqliteCorralRepository, 'session' | 'getSession' | 'addSessionEntry'>;
  store: Pick<RunStore, 'getWorkRequest'>;
  externalAgents: Pick<AgentRegistry, 'get'>;
  coordinator: Pick<
    Coordinator,
    'resolvePermissionMode' | 'startResult' | 'hasStartCommand' | 'getRunSnapshot'
  >;
  workStarter: Pick<ReturnType<typeof createWorkStarter<AbortSignal>>, 'preflight'>;
  shutdown: AbortSignal;
  startSessionRun(
    body: SessionRun,
    signal: AbortSignal,
    controller: AbortController,
    preparedModels?: Models,
  ): Promise<
    | { ok: false; code: CommandError['code']; message: string }
    | { ok: true; result: StartRunResult }
  >;
}

function sideRequest(
  body: CompareLaunchRequest,
  { commandId, sessionId, choice }: SideInput,
): SessionRun {
  return {
    schemaVersion: SCHEMA_VERSION,
    commandId,
    sessionId,
    brief: body.prompt,
    mode: body.mode,
    choice,
    ...(body.permissionMode ? { permissionMode: body.permissionMode } : {}),
    ...(body.checkIds ? { checkIds: body.checkIds } : {}),
    ...(body.userApproval !== undefined ? { userApproval: body.userApproval } : {}),
    ...(body.maxContinuations !== undefined ? { maxContinuations: body.maxContinuations } : {}),
    ...(body.reviewer ? { reviewer: body.reviewer } : {}),
    ...(body.harness ? { harness: body.harness } : {}),
    ...(body.invokedSkill ? { invokedSkill: body.invokedSkill } : {}),
    ...(body.taskScope ? { taskScope: body.taskScope } : {}),
    ...(body.verificationScope ? { verificationScope: body.verificationScope } : {}),
    ...(body.references?.length ? { references: body.references } : {}),
  };
}

export async function launchComparison(
  deps: CompareLaunchDeps,
  parentId: string,
  body: CompareLaunchRequest,
): Promise<{ created: boolean; result: CompareLaunchResult }> {
  const { db, clock, files, images, corrals, coordinator, shutdown } = deps;
  const inputs = body.references ?? [];
  const references = inputs.filter(
    (ref) => ref.kind !== 'text_attachment' && ref.kind !== 'image_attachment',
  );
  const attachments = inputs.filter((ref) => ref.kind === 'text_attachment');
  const attachedImages = inputs.filter((ref) => ref.kind === 'image_attachment');

  function prepareChoices(sides: readonly SideInput[], projectId: string, copy: boolean) {
    const models: Models = {};
    const agents = new Map<string, Omit<ComparisonExternalAgent, 'modelId'>>();
    let checkIds: string[] = [];
    const mode = copy ? 'copy' : files.sessionFiles(parentId).mode;
    for (const side of sides) {
      const selected = deps.workStarter.preflight(sideRequest(body, side), {
        newSession: { projectId, mode },
        preparedModels: models,
      });
      if (!selected.ok) throw new ToolRefusal(selected.error.code, selected.error.message);
      checkIds = selected.body.options.checkIds ?? [];
      if (selected.models && selected.models !== models) Object.assign(models, selected.models);
      const { externalAgent } = side.choice;
      if (!externalAgent || agents.has(externalAgent.agentId)) continue;
      try {
        const { agentId, name, preset } = deps.externalAgents.get(externalAgent.agentId);
        agents.set(agentId, { agentId, name, preset });
      } catch (error) {
        if (error instanceof FeatureError)
          throw new ToolRefusal('CAPABILITY_DENIED', error.message);
        throw error;
      }
    }
    return { models, agents, checkIds };
  }

  const comparison = await openComparison(
    db,
    clock,
    files,
    parentId,
    body,
    (sides, projectId, copy) => {
      const prepared = prepareChoices(sides, projectId, copy);
      if (attachedImages.some((ref) => !images.read(parentId, ref)))
        throw new WorkspaceError('TARGET_NOT_FOUND', 'an attached image is unavailable');
      return prepared;
    },
    () => coordinator.resolvePermissionMode(parentId, body.permissionMode),
  );
  const candidates = comparison.sides.map((side) => ({
    side,
    previous: coordinator.startResult(side.commandId),
  }));

  async function prepareRetry(): Promise<{ models: Models } | { error: CommandError }> {
    const outstanding = candidates.filter(({ previous }) => !previous).map(({ side }) => side);
    if (!outstanding.length) return { models: {} };
    try {
      const parent = corrals.session(parentId);
      if (!parent)
        throw new ToolRefusal('TARGET_NOT_FOUND', 'The parent conversation is unavailable.');
      const { models, checkIds } = prepareChoices(
        outstanding,
        parent.projectId,
        !!comparison.source,
      );
      if (comparison.source && checkIds.length)
        await files.sharedConfig.previewCopyChecks(
          parent.projectId,
          comparison.source.tree,
          checkIds,
        );
      return { models };
    } catch (error) {
      if (!(error instanceof ToolRefusal)) throw error;
      return { error: { code: error.code, message: error.message } };
    }
  }
  const prepared = comparison.models ? { models: comparison.models } : await prepareRetry();

  async function startSide(side: Side): Promise<StartRunResult | { error: CommandError }> {
    if ('error' in prepared) return prepared;
    const { sessionId, commandId } = side;
    try {
      const current = await corrals.getSession(sessionId);
      if (!current || current.archivedAt)
        return {
          error: { code: 'TARGET_NOT_FOUND', message: 'the comparison session is unavailable' },
        };
      if (comparison.source && !coordinator.hasStartCommand(commandId))
        await files.prepareComparisonCopy(
          parentId,
          sessionId,
          current.title,
          comparison.source,
          shutdown,
        );
      shutdown.throwIfAborted();
      for (const ref of attachedImages) {
        const image = images.read(parentId, ref);
        if (!image)
          throw new WorkspaceError('TARGET_NOT_FOUND', 'an attached image is unavailable');
        images.put(sessionId, ref.name, Buffer.from(image.data, 'base64'), ref);
      }
      const controller = new AbortController();
      const started = await deps.startSessionRun(
        sideRequest(body, side),
        controller.signal,
        controller,
        prepared.models,
      );
      return started.ok
        ? started.result
        : { error: { code: started.code, message: started.message } };
    } catch (error) {
      const recorded = coordinator.startResult(commandId);
      if (recorded) return recorded;
      if (
        error instanceof WorkspaceError ||
        error instanceof ToolRefusal ||
        error instanceof ImageRefusal
      )
        return { error: { code: error.code, message: error.message } };
      return {
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: 'the comparison start could not be confirmed',
        },
      };
    }
  }

  async function recordSide({
    side,
    previous,
  }: (typeof candidates)[number]): Promise<CompareLaunchSide> {
    const { sessionId, choice, externalAgent, commandId } = side;
    const identity = {
      sessionId,
      modelProfile: choice.modelProfile,
      ...(externalAgent ? { externalAgent } : {}),
    };
    const result = previous ?? (await startSide(side));
    if ('error' in result) return { ...identity, runId: null, error: result.error };
    const { runId, receipt } = result;
    if (!runId)
      return {
        ...identity,
        runId: null,
        error: receipt.error ?? {
          code: receipt.status === 'cancelled' ? 'TARGET_TERMINAL' : 'REQUEST_OUTCOME_UNKNOWN',
          message: 'the comparison run did not start',
        },
      };
    try {
      const requestId = coordinator.getRunSnapshot(runId)?.requestId;
      const start = requestId && deps.store.getWorkRequest(requestId)?.options;
      const saved = await corrals.addSessionEntry(sessionId, {
        intent: 'next',
        state: 'started',
        text: body.prompt,
        ...(start ? { start } : {}),
        commandId,
        runId,
        ...(body.permissionMode ? { permissionMode: body.permissionMode } : {}),
        ...(references.length ? { references } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(attachedImages.length ? { images: attachedImages } : {}),
      });
      if (!saved.ok) throw new Error('the comparison request could not be recorded');
      return { ...identity, runId };
    } catch {
      return {
        ...identity,
        runId,
        entryError: {
          code: 'STORAGE_UNAVAILABLE',
          message: 'the comparison request could not be recorded',
        },
      };
    }
  }

  const sides = await Promise.all(candidates.map(recordSide));
  recordComparisonMembers(db, body.commandId, sides);
  return {
    created: comparison.created,
    result: { groupId: comparisonGroupId(body.commandId), sides },
  };
}
