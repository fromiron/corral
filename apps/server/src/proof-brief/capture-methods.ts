import { CaptureLaunch, type ProofCaptureCandidate, type ScreenProposal } from '@corral/contracts';
import { redactCredentials, validatedReplayScreens } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { readScreenReport } from '../evidence/screens.ts';
import { suggestedPreparation } from '../repo-config/auto-capture.ts';
import { hashValue } from '../repo-config/content.ts';
import { type AutoRun, approval, type Plan } from './auto-queue.ts';
import type { Suggestion } from './capture-options.ts';
import { parseJson } from './fences.ts';

const key = ({ route, actions }: ScreenProposal) => hashValue([route, actions ?? []]);

function screenOf(value: unknown) {
  return validatedReplayScreens({ screens: [value] })?.screens[0];
}

function launchOf(value: unknown) {
  const parsed = CaptureLaunch.safeParse(value);
  if (!parsed.success) return;
  const { command, cwd, installCommand, dependencyFiles } = parsed.data;
  if (
    [command, cwd, installCommand, ...(dependencyFiles ?? [])].some(
      (item) => item && redactCredentials(item) !== item,
    )
  )
    return;
  return parsed.data;
}

function preview(db: Db, row: AutoRun) {
  const recorded = db
    .prepare<[string, string], { method_json: string }>(`
    SELECT method_json FROM proof_run_preview_methods WHERE run_id=? AND session_id=?
    ORDER BY id DESC LIMIT 1`)
    .get(row.run_id, row.session_id);
  if (!recorded) return;
  const hint = parseJson(recorded.method_json) as { screen?: unknown; launch?: unknown } | null;
  const screen = screenOf(hint?.screen);
  if (screen) return { screen, launch: launchOf(hint?.launch) };
}

export function captureHints(db: Db, row: AutoRun) {
  const report = readScreenReport(db, row.run_id);
  const observed = preview(db, row);
  const current = approval(db, row.project_id);
  const previous = db
    .prepare<[string, string, string], { launch_json: string }>(`
    SELECT launch_json FROM proof_launch_methods WHERE project_id=? AND binding_id=? AND original_id=?`)
    .get(row.project_id, row.binding_id, row.original_id);
  const saved = previous && launchOf(parseJson(previous.launch_json));
  const methods =
    current?.state === 'approved' &&
    current.scope_hash &&
    current.binding_id === row.binding_id &&
    current.original_id === row.original_id
      ? db
          .prepare<[string, string], { screen_json: string }>(`
        SELECT screen_json FROM proof_screen_methods WHERE project_id=? AND scope_hash=? ORDER BY rowid DESC LIMIT 32`)
          .all(row.project_id, current.scope_hash)
          .flatMap((r) => screenOf(parseJson(r.screen_json)) ?? [])
      : [];
  return {
    report,
    observed,
    saved,
    methods,
    approvedHash: current?.scope_hash,
  };
}

export type AutoSuggestion = Omit<Suggestion, 'candidate'> & {
  candidate: Omit<Suggestion['candidate'], 'source'> & {
    source: ProofCaptureCandidate['source'] | 'suggested';
  };
  launch?: CaptureLaunch;
};

export function suggestedCapture(launch: CaptureLaunch, route: string): AutoSuggestion {
  const { command, cwd = '.' } = launch;
  const id = hashValue(launch).slice(0, 24);
  return {
    launch,
    service: { id: 'suggested_' + id, command, cwd, timeoutMs: 60000 },
    scopeRank: 0,
    candidate: {
      id: 'option_' + id,
      source: 'suggested',
      command,
      cwd,
      route,
      routeSource: 'agent_proposal',
      preparation: suggestedPreparation(launch),
      viewports: [
        { width: 1440, height: 900, label: 'Desktop' },
        { width: 390, height: 844, label: 'Mobile' },
      ],
      themes: ['light'],
      readiness: { kind: 'selector', value: 'body', timeoutMs: 15000 },
    },
  };
}

export function forgetLaunch(db: Db, row: AutoRun, launch: CaptureLaunch) {
  return (
    db
      .prepare(
        `DELETE FROM proof_launch_methods WHERE project_id=? AND binding_id=? AND original_id=? AND launch_json=?`,
      )
      .run(row.project_id, row.binding_id, row.original_id, JSON.stringify(launch)).changes > 0
  );
}

export function forgetScreen(db: Db, projectId: string, scopeHash: string, screen: ScreenProposal) {
  db.prepare(
    'DELETE FROM proof_screen_methods WHERE project_id=? AND scope_hash=? AND screen_key=?',
  ).run(projectId, scopeHash, key(screen));
}

export function rememberCapture(
  db: Db,
  row: AutoRun,
  plan: Plan,
  screens: ReadonlySet<ScreenProposal>,
) {
  const { project_id: projectId, binding_id: bindingId, original_id: originalId } = row;
  if (plan.definition.launch)
    db.prepare(
      `INSERT OR REPLACE INTO proof_launch_methods(project_id,binding_id,original_id,launch_json) VALUES(?,?,?,?)`,
    ).run(projectId, bindingId, originalId, JSON.stringify(plan.definition.launch));
  for (const screen of screens) {
    if (!screen.files.length || !screenOf(screen)) continue;
    db.prepare(
      `INSERT OR REPLACE INTO proof_screen_methods(project_id,scope_hash,screen_key,screen_json) VALUES(?,?,?,?)`,
    ).run(projectId, plan.scopeHash, key(screen), JSON.stringify(screen));
  }
  db.prepare(`DELETE FROM proof_screen_methods WHERE rowid IN (
    SELECT rowid FROM proof_screen_methods WHERE project_id=? ORDER BY rowid DESC LIMIT -1 OFFSET 32)`).run(
    projectId,
  );
}
