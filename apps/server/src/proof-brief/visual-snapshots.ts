import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ChangedRegion,
  canonicalJson,
  PROOF_ORIGIN,
  type RouteDiscoverySource,
  type ScreenProposal,
  type VisualCapturePair,
  type VisualScenarioConfig,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { PNG } from 'pngjs';
import { digest } from '../repo-config/content.ts';
import type { BrowserIdentity, SessionClock, Stability } from './browser.ts';
import { comparePixels } from './changed-regions.ts';
import { CaptureFailure } from './pair-capture.ts';
import { PROOF_STABILITY_VERSION } from './stability.ts';
import type { visualHistory } from './visual-continuity.ts';

export type SnapshotScope = { sessionId: string; bindingId: string; copyGeneration: number };
type Recipe = {
  route: string;
  actions?: ScreenProposal['actions'];
  viewport: VisualCapturePair['viewport'];
  theme: VisualCapturePair['theme'];
  component?: VisualScenarioConfig['component'];
};
type Snapshot = {
  id: string;
  tree: string;
  width: number;
  height: number;
  captured_at: string;
  stability: Stability;
  png_sha256: string;
  is_baseline: number;
  condition_id: number;
};
export type Frame = {
  bytes: Buffer;
  focusRegion?: ChangedRegion;
  stability: Stability;
  blockedExternalRequests?: number;
  blockedWriteRequests?: number;
  readyOnlyAfter?: true;
  stopped?: boolean;
};
export type CaptureConditions = SnapshotScope & { browser: BrowserIdentity; recipes: string[] };
export function captureRecipes(
  scenario: VisualScenarioConfig,
  scopeHash: string,
  clock: SessionClock,
  screen?: ScreenProposal,
) {
  const { route, component, readiness } = scenario;
  return scenario.viewports.flatMap((viewport) =>
    scenario.themes.map((theme) =>
      canonicalJson({
        scopeHash,
        origin: PROOF_ORIGIN,
        stabilityVersion: PROOF_STABILITY_VERSION,
        route: screen?.route ?? route,
        ...(screen
          ? {
              actions: screen.actions ?? [],
              ready: screen.ready ?? null,
              ...(screen.focusTarget && { focusTarget: screen.focusTarget }),
            }
          : {}),
        readiness,
        component: component ?? null,
        viewport,
        theme,
        ...clock,
      }),
    ),
  );
}
export function relatedScreen(source?: RouteDiscoverySource | null) {
  return (
    source === 'direct_file' ||
    source === 'component_import' ||
    source === 'agent_proposal' ||
    source === 'agent_retry'
  );
}
export function identicalScreens(before: Frame[], after: Frame[]) {
  return (
    before.length === after.length &&
    before.every((frame, i) => {
      const other = after[i]!;
      return (
        !frame.stopped &&
        !other.stopped &&
        frame.stability === 'stable' &&
        other.stability === 'stable' &&
        (frame.bytes.equals(other.bytes) || pixels(frame.bytes, other.bytes).changed === 0)
      );
    })
  );
}
function pixels(base: Buffer, head: Buffer) {
  const diff = comparePixels(PNG.sync.read(base), PNG.sync.read(head));
  if (!diff) return { mismatch: 1, changed: null, ratio: null, regions: null };
  const { changed, ratio, regions = null } = diff;
  return { mismatch: 0, changed, ratio, regions };
}
type Diff = ReturnType<typeof pixels>;
function cache(
  db: Db,
  condition: number,
  base: string,
  head: string,
  diff: Diff,
  now: string,
  focus?: ChangedRegion,
) {
  db.prepare(`INSERT OR IGNORE INTO proof_visual_diffs(condition_id,base_id,head_id,algorithm_version,dimension_mismatch,changed_pixels,pixel_diff_ratio,changed_regions_json,focus_region_json,created_at)
 SELECT ?,?,?,2,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM proof_visual_snapshots WHERE id=? AND condition_id=?)
 AND EXISTS(SELECT 1 FROM proof_visual_snapshots WHERE id=? AND condition_id=?)`).run(
    condition,
    base,
    head,
    diff.mismatch,
    diff.changed,
    diff.ratio,
    diff.regions && JSON.stringify(diff.regions),
    focus ? JSON.stringify(focus) : null,
    now,
    base,
    condition,
    head,
    condition,
  );
}
function trimDiffs(db: Db, sessionId: string) {
  db.prepare(`DELETE FROM proof_visual_diffs WHERE rowid IN (
 SELECT d.rowid FROM proof_visual_diffs d JOIN proof_visual_conditions c ON d.condition_id=c.id
 WHERE c.session_id=? ORDER BY d.created_at DESC,d.rowid DESC LIMIT -1 OFFSET 128)`).run(sessionId);
}
export class SnapshotCapacityExceeded extends Error {}
function trim(db: Db, sessionId: string) {
  const groups = db
    .prepare<[string], { ids: string; count: number; size: number; baseline: number }>(`
 SELECT json_group_array(s.id) ids,count(*) count,sum(s.png_bytes) size,s.is_baseline baseline
 FROM proof_visual_snapshots s JOIN proof_visual_conditions c ON c.id=s.condition_id WHERE c.session_id=?
 GROUP BY c.binding_id,c.copy_generation,s.tree,s.is_baseline,s.captured_at ORDER BY s.captured_at,min(s.rowid)`)
    .all(sessionId);
  let count = groups.reduce((sum, g) => sum + g.count, 0);
  let size = groups.reduce((sum, g) => sum + g.size, 0);
  const removed: string[] = [];
  for (const group of groups) {
    if (count <= 96 && size <= 256 * 1024 * 1024) break;
    if (group.baseline) continue;
    count -= group.count;
    size -= group.size;
    removed.push(...JSON.parse(group.ids));
    db.prepare(
      'DELETE FROM proof_visual_snapshots WHERE id IN (SELECT value FROM json_each(?))',
    ).run(group.ids);
  }
  if (count > 96 || size > 256 * 1024 * 1024) throw new SnapshotCapacityExceeded();
  db.prepare(
    'DELETE FROM proof_visual_conditions WHERE session_id=? AND NOT EXISTS(SELECT 1 FROM proof_visual_snapshots WHERE condition_id=proof_visual_conditions.id)',
  ).run(sessionId);
  trimDiffs(db, sessionId);
  return removed;
}

export class VisualSnapshots {
  readonly db: Db;
  readonly directory: (sessionId: string) => string;
  readonly now: () => string;
  constructor(db: Db, directory: (sessionId: string) => string, now: () => string) {
    this.db = db;
    this.directory = directory;
    this.now = now;
  }
  clock(sessionId: string): SessionClock {
    const at = this.now();
    this.db
      .prepare("INSERT OR IGNORE INTO proof_session_capture_clock VALUES(?,?,'UTC','en-US',?)")
      .run(sessionId, at, at);
    return this.db
      .prepare<[string], SessionClock>(
        'SELECT fixed_time fixedTime,timezone,locale FROM proof_session_capture_clock WHERE session_id=?',
      )
      .get(sessionId)!;
  }
  private path(sessionId: string, id: string) {
    if (!/^capture_[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid snapshot');
    return join(this.directory(sessionId), id + '.png');
  }
  async unlink(sessionId: string, ids: string[]) {
    await Promise.all(ids.map((id) => rm(this.path(sessionId, id), { force: true })));
  }
  async recordStop(
    sessionId: string,
    runId: string,
    authorize: () => void,
    stop?: { route: string; bytes: Buffer },
  ) {
    const { db } = this;
    const id = 'capture_' + randomUUID();
    const limit = 32 * 1024 * 1024;
    let stored = false;
    const removed: string[] = [];
    const removePrevious = () => {
      authorize();
      const old = db
        .prepare<[string], { id: string }>(
          'DELETE FROM proof_screen_stops WHERE run_id=? RETURNING id',
        )
        .get(runId);
      if (old) removed.push(old.id);
    };
    try {
      if (stop && stop.bytes.length <= limit) {
        const { width, height } = PNG.sync.read(stop.bytes);
        if (!width || !height || width > 3840 || height > 2160)
          throw new CaptureFailure('fixture_mismatch');
        await mkdir(this.directory(sessionId), { recursive: true, mode: 0o700 });
        await writeFile(this.path(sessionId, id), stop.bytes, { flag: 'wx', mode: 0o600 });
        stored = true;
        db.transaction(() => {
          removePrevious();
          db.prepare(`INSERT INTO proof_screen_stops(run_id,session_id,id,route,width,height,png_bytes,png_sha256)
            VALUES(?,?,?,?,?,?,?,?)`).run(
            runId,
            sessionId,
            id,
            stop.route,
            width,
            height,
            stop.bytes.length,
            digest(stop.bytes),
          );
          const expired = db
            .prepare<[string, number], { id: string }>(`DELETE FROM proof_screen_stops WHERE id IN (
            SELECT id FROM (SELECT id, row_number() OVER w AS n, sum(png_bytes) OVER w AS size
              FROM proof_screen_stops WHERE session_id=? WINDOW w AS (ORDER BY rowid DESC))
            WHERE n>8 OR size>?) RETURNING id`)
            .all(sessionId, limit);
          removed.push(...expired.map((row) => row.id));
        }).immediate();
      } else removePrevious();
    } catch (error) {
      if (stored) await this.unlink(sessionId, [id]);
      throw error;
    }
    await this.unlink(sessionId, removed);
  }
  async cleanupDeletedProjects(projectId?: string) {
    const pending = this.db
      .prepare<[string | null, string | null], { session_id: string; ids: string }>(`
 SELECT i.session_id,json_group_array(i.id) FILTER (WHERE i.id IS NOT NULL) ids
 FROM (SELECT c.session_id,s.id FROM proof_visual_conditions c LEFT JOIN proof_visual_snapshots s ON s.condition_id=c.id
   UNION ALL SELECT session_id,id FROM proof_screen_stops) i
 JOIN work_sessions s ON s.id=i.session_id JOIN projects p ON p.id=s.project_id
 WHERE p.deleted_at IS NOT NULL AND (? IS NULL OR p.id=?) GROUP BY i.session_id`)
      .all(projectId ?? null, projectId ?? null);
    let complete = true;
    for (const row of pending) {
      try {
        await this.unlink(row.session_id, JSON.parse(row.ids));
        this.db.prepare('DELETE FROM proof_screen_stops WHERE session_id=?').run(row.session_id);
        this.db
          .prepare('DELETE FROM proof_visual_conditions WHERE session_id=?')
          .run(row.session_id);
      } catch {
        complete = false;
      }
    }
    return complete;
  }
  private async bytes(sessionId: string, s: Snapshot) {
    const data = await readFile(this.path(sessionId, s.id)).catch(() => null);
    return data && digest(data) === s.png_sha256 ? data : null;
  }
  async existing(scope: CaptureConditions, trees: string[], end: string) {
    const { sessionId, bindingId, copyGeneration, browser, recipes } = scope;
    const find = this.db.prepare<
      unknown[],
      Snapshot & { ready_missing: number; focus: string | null }
    >(`SELECT s.*,coalesce(b.ready_missing,0) ready_missing,
 coalesce((SELECT focus_region_json FROM proof_visual_diffs WHERE head_id=s.id AND focus_region_json IS NOT NULL LIMIT 1),
 (SELECT focus_region_json FROM proof_run_reference_images WHERE evidence_id=s.id AND kind='head_only' LIMIT 1)) focus FROM proof_visual_snapshots s JOIN proof_visual_conditions c ON s.condition_id=c.id
 LEFT JOIN proof_visual_snapshot_signals b ON b.snapshot_id=s.id
 WHERE c.session_id=? AND c.binding_id=? AND c.copy_generation=? AND c.browser_kind=? AND c.browser_version=? AND c.recipe_json=? AND s.tree=? AND coalesce(b.stopped_before_action,0)=0`);
    const images = new Map<string, (Snapshot & Frame)[]>();
    for (const tree of trees) {
      const frames: (Snapshot & Frame)[] = [];
      for (const recipe of recipes) {
        const s = find.get(
          sessionId,
          bindingId,
          copyGeneration,
          browser.kind,
          browser.version,
          recipe,
          tree,
        );
        if (!s || (tree === end && s.ready_missing)) break;
        const bytes = await this.bytes(sessionId, s);
        if (!bytes) break;
        frames.push({
          ...s,
          bytes,
          ...(s.focus ? { focusRegion: JSON.parse(s.focus) } : {}),
          ...(s.ready_missing ? { readyOnlyAfter: true } : {}),
        });
      }
      if (frames.length === recipes.length) images.set(tree, frames);
    }
    return images;
  }

  async publish(
    scope: CaptureConditions & {
      groups: { screen?: ScreenProposal; source?: RouteDiscoverySource; ordinal: number }[];
    },
    runId: string,
    scenario: VisualScenarioConfig,
    base: string,
    start: string,
    end: string,
    images: Map<string, (Frame & Partial<Snapshot>)[]>,
    authorize: () => void,
    finish: (unchanged: boolean, confirmed: ReadonlySet<ScreenProposal>) => void,
  ) {
    const { sessionId, bindingId, copyGeneration, browser, recipes } = scope;
    const db = this.db;
    const stored: string[] = [],
      obsolete: string[] = [];
    const at = this.now();
    const byTree = new Map<string, (Snapshot & Frame)[]>();
    try {
      await mkdir(this.directory(sessionId), { recursive: true, mode: 0o700 });
      for (const [tree, frames] of images) {
        const result: (Snapshot & Frame)[] = [];
        for (const frame of frames) {
          const { bytes, stability } = frame;
          const { width, height } = PNG.sync.read(bytes);
          const id = frame.id ?? 'capture_' + randomUUID();
          if (!frame.id) {
            await writeFile(this.path(sessionId, id), bytes, { flag: 'wx', mode: 0o600 });
            stored.push(id);
          }
          result.push({
            bytes,
            blockedExternalRequests: frame.blockedExternalRequests,
            focusRegion: frame.focusRegion,
            blockedWriteRequests: frame.blockedWriteRequests,
            readyOnlyAfter: frame.readyOnlyAfter,
            stopped: frame.stopped,
            id,
            tree,
            stability,
            width,
            height,
            captured_at: frame.captured_at ?? at,
            png_sha256: digest(bytes),
            is_baseline: Number(tree === base),
            condition_id: frame.condition_id ?? 0,
          });
        }
        byTree.set(tree, result);
      }
      const heads = byTree.get(end);
      const diffs = [...new Set([base, start])].flatMap((tree) => {
        const before = byTree.get(tree);
        if (!before || !heads || tree === end) return [];
        return heads.flatMap((head, i) => {
          const prior = before[i];
          return prior && !prior.stopped
            ? [{ head, prior, diff: pixels(prior.bytes, head.bytes) }]
            : [];
        });
      });
      db.transaction(() => {
        authorize();
        for (const frames of byTree.values())
          for (const [i, frame] of frames.entries()) {
            if (frame.condition_id) continue;
            const args = [
              sessionId,
              bindingId,
              copyGeneration,
              browser.kind,
              browser.version,
              recipes[i]!,
            ];
            db.prepare(
              'INSERT OR IGNORE INTO proof_visual_conditions(session_id,binding_id,copy_generation,browser_kind,browser_version,recipe_json) VALUES(?,?,?,?,?,?)',
            ).run(...args);
            const condition = db
              .prepare(
                'SELECT id FROM proof_visual_conditions WHERE session_id=? AND binding_id=? AND copy_generation=? AND browser_kind=? AND browser_version=? AND recipe_json=?',
              )
              .pluck()
              .get(...args) as number;
            frame.condition_id = condition;
            const old = db
              .prepare('SELECT id FROM proof_visual_snapshots WHERE condition_id=? AND tree=?')
              .pluck()
              .get(condition, frame.tree) as string | undefined;
            const refs = old
              ? db
                  .prepare<
                    [string],
                    {
                      run_id: string;
                      scenario_id: string;
                      scenario_revision: number;
                      scenario_name: string | null;
                      ordinal: number;
                      viewport_label: string;
                    }
                  >('SELECT * FROM proof_visual_run_variants WHERE head_id=?')
                  .all(old)
              : [];
            if (old) {
              obsolete.push(old);
              db.prepare('DELETE FROM proof_visual_snapshots WHERE id=?').run(old);
            }
            db.prepare(`INSERT INTO proof_visual_snapshots(id,condition_id,tree,is_baseline,stability,width,height,png_bytes,png_sha256,captured_at)
 VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
              frame.id,
              condition,
              frame.tree,
              frame.is_baseline,
              frame.stability,
              frame.width,
              frame.height,
              frame.bytes.length,
              frame.png_sha256,
              at,
            );
            db.prepare(
              'INSERT INTO proof_visual_snapshot_signals(snapshot_id,blocked_external_requests,blocked_write_requests,stopped_before_action,ready_missing,captured_run_id) VALUES(?,?,?,?,?,?)',
            ).run(
              frame.id,
              frame.blockedExternalRequests ?? 0,
              frame.blockedWriteRequests ?? 0,
              Number(!!frame.stopped),
              Number(!!frame.readyOnlyAfter),
              runId,
            );
            for (const ref of refs)
              db.prepare('INSERT INTO proof_visual_run_variants VALUES(?,?,?,?,?,?,?)').run(
                ref.run_id,
                ref.scenario_id,
                ref.scenario_revision,
                ref.scenario_name,
                ref.ordinal,
                ref.viewport_label,
                frame.id,
              );
          }
        if (heads) {
          db.prepare(
            "DELETE FROM proof_run_reference_images WHERE run_id=? AND kind='head_only'",
          ).run(runId);
          db.prepare('DELETE FROM proof_visual_run_variants WHERE run_id=?').run(runId);
          db.prepare('DELETE FROM proof_visual_run_route_sources WHERE run_id=?').run(runId);
          const sources = new Set<string>();
          for (const [i, frame] of heads.entries()) {
            const { screen, source, ordinal } = scope.groups[i]!;
            const scenarioId = screen
              ? 'screen_' +
                digest(
                  canonicalJson({
                    route: screen.route,
                    actions: screen.actions ?? [],
                    ready: screen.ready ?? null,
                    ...(screen.focusTarget && { focusTarget: screen.focusTarget }),
                  }),
                ).slice(0, 24)
              : scenario.scenarioId;
            if (source && !sources.has(scenarioId)) {
              sources.add(scenarioId);
              db.prepare(
                'INSERT INTO proof_visual_run_route_sources(run_id,scenario_id,route_source,screen_json) VALUES(?,?,?,?)',
              ).run(runId, scenarioId, source, screen ? JSON.stringify(screen) : null);
            }
            const recipe: Recipe = JSON.parse(recipes[i]!);
            if (
              frame.stability === 'stable' &&
              !frame.stopped &&
              !frame.readyOnlyAfter &&
              !frame.blockedWriteRequests &&
              !diffs.some((pair) => pair.head === frame && pair.prior.stability === 'stable')
            ) {
              db.prepare(`INSERT INTO proof_run_reference_images(run_id,session_id,evidence_id,route,recorded_at,kind,focus,tree,width,height,focus_region_json)
                VALUES(?,?,?,?,?,'head_only',?,?,?,?,?)`).run(
                runId,
                sessionId,
                frame.id,
                recipe.route,
                frame.captured_at,
                screen?.focus ?? scenario.name.slice(0, 120),
                end,
                frame.width,
                frame.height,
                frame.focusRegion ? JSON.stringify(frame.focusRegion) : null,
              );
            }
            db.prepare('INSERT INTO proof_visual_run_variants VALUES(?,?,?,?,?,?,?)').run(
              runId,
              scenarioId,
              scenario.revision,
              screen?.route.slice(0, 120) ?? scenario.name,
              ordinal,
              recipe.viewport.label,
              frame.id,
            );
          }
        }
        for (const { head, prior, diff } of diffs)
          cache(db, head.condition_id, prior.id, head.id, diff, at, head.focusRegion);
        const removed = trim(db, sessionId);
        if (removed.some((id) => stored.includes(id))) throw new SnapshotCapacityExceeded();
        obsolete.push(...removed);
        const current = diffs.filter(({ prior }) => prior.tree === start);
        const confirmed = new Set<ScreenProposal>();
        const changed = new Set(current.filter(({ diff }) => diff.changed).map(({ head }) => head));
        const initial = byTree.get(start);
        for (const [i, head] of heads?.entries() ?? []) {
          const { screen } = scope.groups[i]!;
          const prior = initial?.[i];
          if (
            screen &&
            prior &&
            (prior.stopped || changed.has(head)) &&
            prior.stability === 'stable' &&
            head.stability === 'stable' &&
            !prior.blockedWriteRequests &&
            !head.blockedWriteRequests
          )
            confirmed.add(screen);
        }
        finish(
          current.length === recipes.length && current.every(({ diff }) => diff.changed === 0),
          confirmed,
        );
      }).immediate();
    } catch (error) {
      await this.unlink(sessionId, stored);
      throw error;
    }
    await this.unlink(sessionId, obsolete);
  }

  async automaticComparisons(
    scope: SnapshotScope & {
      baseTree: string;
      headTree: string;
      runId?: string;
      history?: ReturnType<typeof visualHistory>;
    },
  ) {
    const { sessionId, bindingId, copyGeneration, baseTree, headTree, runId, history } = scope;
    const pairs: VisualCapturePair[] = [];
    if (baseTree === headTree) return pairs;
    const rows = this.db
      .prepare<
        unknown[],
        Snapshot & {
          base_id: string;
          run_id: string;
          run_number: number;
          captured_number: number;
          scenario_id: string;
          scenario_revision: number;
          recipe_json: string;
          pixel_diff_ratio: number | null;
          dimension_mismatch: number | null;
          changed_regions_json: string | null;
          focus_region_json: string | null;
          route_source: RouteDiscoverySource | null;
          related: number | null;
          blocked: number;
          writes: number;
          stopped: number;
          ready_missing: number;
          screen_json: string | null;
        }
      >(`
 WITH numbered AS (
   SELECT id, status, row_number() OVER (ORDER BY started_at,rowid) AS run_number
   FROM runs WHERE session_id=? AND json_extract(snapshot_json,'$.aside') IS NOT 1
 )
 SELECT h.*,b.id base_id,v.run_id,n.run_number,coalesce(origin.run_number,n.run_number) captured_number,
 v.scenario_id,v.scenario_revision,c.recipe_json,d.pixel_diff_ratio,d.dimension_mismatch,d.changed_regions_json,d.focus_region_json,r.route_source,
 json_extract(a.plan_json,'$.relatedScreen') related, r.screen_json,
 coalesce(bs.stopped_before_action,0) stopped,
 coalesce(bs.ready_missing,0) ready_missing,
 coalesce(bs.blocked_write_requests,0) + coalesce(hs.blocked_write_requests,0) writes,
 max(coalesce(bs.blocked_external_requests,0),coalesce(hs.blocked_external_requests,0)) blocked
 FROM proof_visual_conditions c JOIN proof_visual_snapshots h ON h.condition_id=c.id AND (h.tree=? OR ?)
 JOIN proof_visual_snapshots b ON b.condition_id=c.id AND b.tree=? AND b.id<>h.id AND (? IS NOT NULL OR b.is_baseline=1)
 JOIN proof_visual_run_variants v ON v.head_id=h.id
 JOIN numbered n ON n.id=v.run_id
 LEFT JOIN proof_auto_runs a ON a.run_id=v.run_id AND a.session_id=c.session_id AND a.run_end_tree=h.tree
   AND a.binding_id=c.binding_id AND a.copy_generation=c.copy_generation
 LEFT JOIN proof_visual_run_route_sources r ON r.run_id=v.run_id AND r.scenario_id=v.scenario_id
 LEFT JOIN proof_visual_snapshot_signals bs ON bs.snapshot_id=b.id
 LEFT JOIN proof_visual_snapshot_signals hs ON hs.snapshot_id=h.id
 LEFT JOIN numbered origin ON origin.id=coalesce(hs.captured_run_id,(
   SELECT run_id FROM proof_visual_run_variants WHERE head_id=h.id ORDER BY rowid LIMIT 1
 ))
 LEFT JOIN proof_visual_diffs d ON d.head_id=h.id AND d.base_id=b.id AND d.algorithm_version=2
 JOIN work_sessions s ON s.id=c.session_id JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL
 WHERE c.session_id=? AND c.binding_id=? AND c.copy_generation=?
   AND (? IS NULL OR v.run_id=?)
   AND (?=0 OR (a.session_base_tree=b.tree AND n.status='succeeded'))
   AND coalesce(hs.stopped_before_action,0)=0 AND coalesce(hs.ready_missing,0)=0
 ORDER BY h.tree=? DESC,n.run_number DESC, CASE WHEN ? AND r.screen_json IS NOT NULL THEN 0 ELSE 1 END,
   r.rowid, v.ordinal`)
      .all(
        sessionId,
        headTree,
        history ? 1 : 0,
        baseTree,
        runId ?? null,
        sessionId,
        bindingId,
        copyGeneration,
        runId ?? null,
        runId ?? null,
        history ? 1 : 0,
        headTree,
        history ? 1 : 0,
      );
    const seen = new Set<string>();
    const side = (s: Snapshot) => ({
      captureId: s.id,
      width: s.width,
      height: s.height,
      provenance: {
        kind: 'observed' as const,
        tree: s.tree,
        sourceKind: 'capture' as const,
        sourceId: s.id,
        recordedAt: s.captured_at,
      },
    });
    for (const head of rows) {
      const recipe: Recipe = JSON.parse(head.recipe_json);
      const { route, actions = [], viewport, theme } = recipe;
      const key = history
        ? canonicalJson([route, actions, viewport.width, viewport.height, theme])
        : head.id;
      if (seen.has(key)) continue;
      const reusedFrom =
        head.tree === headTree
          ? undefined
          : await history?.(head.run_id, head.run_number, head.tree);
      if (head.tree !== headTree && !reusedFrom) continue;
      const base = this.db
        .prepare<[string], Snapshot>('SELECT * FROM proof_visual_snapshots WHERE id=?')
        .get(head.base_id);
      if (!base) continue;
      const [left, right] = await Promise.all([
        this.bytes(sessionId, base),
        this.bytes(sessionId, head),
      ]);
      if (!left || !right) continue;
      seen.add(key);
      let ratio = head.pixel_diff_ratio;
      let regions: ChangedRegion[] | null =
        head.changed_regions_json && JSON.parse(head.changed_regions_json);
      if (!head.stopped && head.dimension_mismatch === null) {
        const diff = pixels(left, right);
        ratio = diff.ratio;
        regions = diff.regions;
        cache(this.db, head.condition_id, base.id, head.id, diff, this.now());
        trimDiffs(this.db, sessionId);
      }
      pairs.push({
        baseTree,
        headTree: head.tree,
        scenarioId: head.scenario_id,
        scenarioRevision: head.scenario_revision,
        route,
        capturedRunNumber: head.captured_number,
        ...(reusedFrom ? { reusedFrom } : {}),
        ...(head.ready_missing ? { readyOnlyAfter: true } : {}),
        ...(head.route_source ? { routeSource: head.route_source } : {}),
        ...(head.screen_json ? { screen: JSON.parse(head.screen_json) as ScreenProposal } : {}),
        ...(head.writes ? { blockedWriteRequests: head.writes } : {}),
        ...(head.stopped ? { previousStateUnavailable: true } : {}),
        ...(head.related || relatedScreen(head.route_source) ? { relatedScreen: true } : {}),
        ...(head.blocked ? { blockedExternalRequests: head.blocked } : {}),
        viewport: recipe.viewport,
        theme: recipe.theme,
        ...(recipe.component ? { componentState: recipe.component.state } : {}),
        base: side(base),
        head: side(head),
        provenance: side(head).provenance,
        stability:
          base.stability === 'unstable' || head.stability === 'unstable' ? 'unstable' : 'stable',
        ...(!head.stopped && ratio !== null ? { pixelDiffRatio: ratio } : {}),
        ...(head.focus_region_json ? { focusRegion: JSON.parse(head.focus_region_json) } : {}),
        ...(!head.stopped && regions ? { changedRegions: regions } : {}),
      });
    }
    return pairs;
  }
}

export function checkedFrames(
  scenario: VisualScenarioConfig,
  images: Buffer[],
  stability: Stability[],
  blocked: number[],
): Frame[] {
  const viewports = scenario.viewports.flatMap((viewport) => scenario.themes.map(() => viewport));
  if (
    images.length !== viewports.length ||
    stability.length !== images.length ||
    blocked.length !== images.length
  )
    throw new CaptureFailure('fixture_mismatch');
  return images.map((bytes, i) => {
    const { width, height } = PNG.sync.read(bytes);
    if (
      scenario.component
        ? width > 3840 || height > 2160
        : width !== viewports[i]!.width || height !== viewports[i]!.height
    )
      throw new CaptureFailure('fixture_mismatch');
    const state = stability[i];
    if (!state) throw new CaptureFailure('fixture_mismatch');
    return { bytes, stability: state, blockedExternalRequests: blocked[i] };
  });
}
