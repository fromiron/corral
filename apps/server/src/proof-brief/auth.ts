import { createHash } from 'node:crypto';
import {
  canonicalJson,
  Identifier,
  LEGACY_PROOF_ORIGIN,
  PROOF_ORIGIN,
  type ProjectToolConfig,
  ProofAuthSelection,
} from '@corral/contracts';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';
import { z } from 'zod';
import type { WorkspaceService } from '../files/service.ts';
import type { PreviewService } from '../preview/service.ts';
import { type ProofAuthScope, type ProofAuthStore, ProofStorageState } from './auth-state.ts';

const Submission = z.strictObject({
  selection: ProofAuthSelection,
  storageState: ProofStorageState,
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('page') }),
    z.strictObject({ kind: z.literal('fixture') }),
    z.strictObject({
      kind: z.literal('managed'),
      leaseId: Identifier,
      viewerId: Identifier,
      expectedEpoch: z.int().positive(),
    }),
  ]),
});
function matches(selection: string[], values: { name: string }[]) {
  const names = new Set(values.map((item) => item.name));
  return names.size === selection.length && selection.every((name) => names.has(name));
}
interface Owner {
  projectId: string;
  sessionId: string;
  scenarioId: string;
}
export class ProofAuth {
  private readonly db: Db;
  private readonly files: WorkspaceService;
  private readonly store: ProofAuthStore;
  constructor(db: Db, files: WorkspaceService, store: ProofAuthStore) {
    this.db = db;
    this.files = files;
    this.store = store;
  }

  private scope(owner: Owner, config?: ProjectToolConfig): ProofAuthScope | null {
    const { sessionId, projectId, scenarioId } = owner;
    const session = this.db
      .prepare(`SELECT s.id FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id
    WHERE p.id=? AND s.id=? AND s.review_pr_origin_json IS NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL AND s.archived_at IS NULL`)
      .get(projectId, sessionId);
    if (!session) return null;
    const copy = this.files.worktreeView(sessionId);
    if (!copy || copy.removedAt || copy.missing || !this.files.sessionLinked(sessionId))
      return null;
    const settings = config ?? this.files.projectTools.latest(projectId);
    const scenario = settings?.visualScenarios?.find((s) => s.scenarioId === scenarioId);
    const service = settings?.previewServices?.find((s) => s.id === scenario?.serviceCommandId);
    if (!scenario || !service) return null;
    return {
      sessionId,
      projectId,
      scenarioId,
      bindingId: copy.bindingId,
      copyGeneration: copy.copyGeneration,
      scenarioRevision: scenario.revision,
      fingerprint: createHash('sha256').update(canonicalJson({ scenario, service })).digest('hex'),
    };
  }
  async save(raw: unknown, appOrigin: string, previews: PreviewService) {
    try {
      const { selection, storageState, source } = Submission.parse(raw);
      const { origin, sessionId, signedInText } = selection;
      const url = new URL(origin);
      if (
        origin === appOrigin ||
        (url.port === new URL(appOrigin).port && url.hostname === 'localhost')
      )
        throw new Error();
      if (source.kind === 'managed') {
        const target = await previews.desktopTarget(sessionId, source.leaseId);
        const control = previews.sharedControl(sessionId, source.leaseId)?.status(source.viewerId);
        if (
          !target?.shared ||
          target.origin !== origin ||
          control?.phase !== 'human' ||
          control.epoch !== source.expectedEpoch
        )
          throw new Error();
      } else if (source.kind === 'fixture') {
        if (
          origin !== PROOF_ORIGIN &&
          origin !== LEGACY_PROOF_ORIGIN &&
          !this.files.projectTools
            .latest(selection.projectId)
            ?.mcpServers?.some(
              (item) => item.transport === 'stdio' && item.browser?.origin === origin,
            )
        )
          throw new Error();
      } else if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error();
      const scope = this.scope(selection);
      if (
        !scope ||
        scope.bindingId !== selection.bindingId ||
        scope.copyGeneration !== selection.copyGeneration ||
        scope.scenarioRevision !== selection.scenarioRevision ||
        !matches(selection.cookies, storageState.cookies) ||
        !matches(selection.localStorage, storageState.origins[0]?.localStorage ?? []) ||
        !matches(selection.indexedDB, storageState.origins[0]?.indexedDB ?? [])
      )
        throw new Error();
      return this.store.save(scope, { origin, signedInText, storageState });
    } catch {
      throw new Error('Test sign-in unavailable');
    }
  }
  describe(owner: Owner) {
    const scope = this.scope(owner);
    return scope ? this.store.describe(scope) : null;
  }
  read(owner: Owner, profileId: string, config: ProjectToolConfig) {
    const scope = this.scope(owner, config);
    return scope ? this.store.read(scope, profileId) : null;
  }
  forget(owner: Owner, profileId: string) {
    const scope = this.scope(owner);
    return !!scope && this.store.forget(scope, profileId);
  }
}
