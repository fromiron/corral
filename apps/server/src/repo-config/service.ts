import { canonicalJson, type SharedConfigStatus } from '@corral/contracts';
import type { Db, SqliteProjectToolStore } from '@corral/storage-sqlite';
import { type ConfigInspection, digest, inspectConfig } from './inspect.ts';
import { reviewConfig } from './review-tree.ts';
import { conflict, missing } from './routes.ts';

const checksOf = (snap: ConfigInspection | null) =>
  snap?.items.flatMap((item) => (item.kind === 'check' ? [item.definition] : [])) ?? [];
export class SharedConfig {
  private readonly db: Db;
  private readonly tools: SqliteProjectToolStore;
  constructor(db: Db, tools: SqliteProjectToolStore) {
    this.db = db;
    this.tools = tools;
  }
  private snapshot(id: string) {
    const row = this.db
      .prepare(
        'SELECT snapshot_json FROM shared_config_pins JOIN shared_config_trust USING(project_id,version_hash) WHERE project_id=?',
      )
      .get(id) as { snapshot_json: string } | undefined;
    return row ? (JSON.parse(row.snapshot_json) as ConfigInspection) : null;
  }
  sessionItem(session: string, path: string) {
    const review = reviewConfig(this.db, session);
    if (review) return review.trustedItems.find((item) => item.path === path) ?? null;
    const id = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id=?')
      .pluck()
      .get(session) as string | undefined;
    return id ? (this.snapshot(id)?.items.find((item) => item.path === path) ?? null) : null;
  }
  status(id: string, root: string | null): SharedConfigStatus {
    const disk = inspectConfig(root),
      pin = this.snapshot(id);
    const { files, ...view } = disk;
    view.trustedHash = pin?.diskHash ?? null;
    if (pin) {
      view.trustedItems = pin.items;
      if (view.state === 'untrusted')
        view.state = view.diskHash === pin.diskHash ? 'trusted' : 'changed';
      const paths = Object.keys(files).sort(),
        old = Object.keys(pin.files).sort();
      view.diffAgainstTrusted = {
        added: paths.filter((p) => !(p in pin.files)),
        modified: paths.filter((p) => p in pin.files && files[p] !== pin.files[p]),
        removed: old.filter((p) => !(p in files)),
      };
    }
    return view;
  }
  private replace(id: string, previous: ConfigInspection | null, next: ConfigInspection | null) {
    const current = this.tools.latest(id);
    const {
      projectId: _projectId,
      revision: _revision,
      hash: _hash,
      createdAt: _created,
      ...config
    } = current ?? {
      projectId: id,
      revision: 0,
      hash: '',
      createdAt: '',
      checks: [],
      lspServers: [],
      visualScenarios: [],
      previewServices: [],
    };
    const oldChecks = checksOf(previous);
    const scenarios = (snap: ConfigInspection | null) =>
      snap?.items.flatMap((i) => (i.kind === 'scenario' ? [i.definition] : [])) ?? [];
    const oldScenarios = scenarios(previous);
    const checks = config.checks.filter(
      (c) => !oldChecks.some((o) => canonicalJson(o) === canonicalJson(c)),
    );
    const visual = (config.visualScenarios ?? []).filter(
      (s) => !oldScenarios.some((o) => canonicalJson(o) === canonicalJson(s)),
    );
    const addedChecks = checksOf(next),
      addedScenarios = scenarios(next);
    if (
      addedChecks.some((c) => checks.some((old) => old.id === c.id)) ||
      addedScenarios.some((s) => visual.some((old) => old.scenarioId === s.scenarioId))
    )
      throw conflict('An imported ID conflicts with a project tool');
    if (
      addedScenarios.some((s) => !config.previewServices?.some((p) => p.id === s.serviceCommandId))
    )
      throw conflict('Register the referenced preview service first');
    if (addedScenarios.length) {
      const history = this.tools.history(id);
      for (const scenario of addedScenarios) {
        const revision = history.find((r) =>
          r.visualScenarios?.some((old) => old.scenarioId === scenario.scenarioId),
        );
        const previous = revision?.visualScenarios?.find(
          (old) => old.scenarioId === scenario.scenarioId,
        );
        if (!previous) continue;
        const previousService = revision?.previewServices?.find(
          (s) => s.id === previous.serviceCommandId,
        );
        const service = config.previewServices?.find((s) => s.id === scenario.serviceCommandId);
        if (
          scenario.revision < previous.revision ||
          (scenario.revision === previous.revision &&
            canonicalJson([scenario, service ?? null]) !==
              canonicalJson([previous, previousService ?? null]))
        )
          throw conflict('Update the scenario revision before changing its capture configuration');
      }
    }
    if (oldChecks.length || addedChecks.length || oldScenarios.length || addedScenarios.length)
      this.tools.save(id, current?.revision ?? 0, {
        ...config,
        checks: [...checks, ...addedChecks],
        visualScenarios: [...visual, ...addedScenarios],
      });
  }
  trust(id: string, root: string | null, hash: string) {
    this.db
      .transaction(() => {
        const disk = inspectConfig(root);
        if (disk.diskHash !== hash)
          throw conflict('The folder changed again while you were reading');
        const previous = this.snapshot(id);
        if (previous?.diskHash === hash) return;
        this.replace(id, previous, disk);
        this.db
          .prepare(
            'INSERT INTO shared_config_trust VALUES(?,?,?) ON CONFLICT(project_id,version_hash) DO NOTHING',
          )
          .run(id, hash, JSON.stringify(disk));
        this.db
          .prepare(
            'INSERT INTO shared_config_pins VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET version_hash=excluded.version_hash',
          )
          .run(id, hash);
      })
      .immediate();
    return this.status(id, root);
  }
  revoke(id: string) {
    this.db
      .transaction(() => {
        this.replace(id, this.snapshot(id), null);
        this.db.prepare('DELETE FROM shared_config_trust WHERE project_id=?').run(id);
      })
      .immediate();
  }
  scenarioLaunch(id: string, scenarioId: string) {
    const pin = this.snapshot(id);
    if (!pin?.items.some((i) => i.kind === 'scenario' && i.definition.scenarioId === scenarioId))
      return null;
    const config = this.tools.latest(id);
    const scenario = config?.visualScenarios?.find((s) => s.scenarioId === scenarioId);
    const service = config?.previewServices?.find((s) => s.id === scenario?.serviceCommandId);
    if (!scenario || !service || !config) throw missing('No registered scenario launch');
    const target = {
      projectId: id,
      kind: 'check' as const,
      id: scenarioId,
      fingerprint: digest(
        canonicalJson({ kind: 'scenario', scenario, service, revision: config.revision }),
      ),
    };
    return { service, target, trusted: !!this.tools.trust(target) };
  }
  trustScenario(id: string, scenarioId: string, expected: string, trusted: boolean) {
    const launch = this.scenarioLaunch(id, scenarioId);
    if (!launch || launch.target.fingerprint !== expected)
      throw conflict('Scenario launch changed');
    this.tools.setTrust(launch.target, trusted);
    return { ...launch, trusted };
  }
}
