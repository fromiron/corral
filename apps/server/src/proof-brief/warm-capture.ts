import { join } from 'node:path';
import type {
  Clock,
  ImageInput,
  Scheduler,
  ScreenProposal,
  VisualScenarioConfig,
} from '@corral/contracts';
import { type CoordinatorDeps, redactPortableText } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { PNG } from 'pngjs';
import type { WorkspaceService } from '../files/service.ts';
import type { PreviewFrame } from '../preview/methods.ts';
import type { PreviewToolsBroker } from '../preview/tools.ts';
import { digest } from '../repo-config/content.ts';
import {
  browserCapture,
  checkExternalBrowser,
  type ScreenObservation,
  type Stability,
  selectProofBrowser,
} from './browser.ts';
import type { DesktopProofCapture } from './desktop-channel.ts';
import { captureTree } from './pair-capture.ts';
import { bounded } from './stability.ts';
import { serverTemplate, staticPath, staticTree } from './static-tree.ts';

type Options = {
  db: Db;
  clock: Clock;
  files: WorkspaceService;
  previews: PreviewToolsBroker;
  desktop?: DesktopProofCapture;
  timers: Scheduler;
  directory: string;
};

function feedbackImage(input: Buffer, index: number) {
  if (
    input.length < 24 ||
    input.length > 8 * 1024 * 1024 ||
    input.readUInt32BE(16) > 3840 ||
    input.readUInt32BE(20) > 2160
  )
    throw new Error('Oversized frame');
  const original = PNG.sync.read(input);
  let scale = Math.min(1, 1024 / original.width, 1024 / original.height);
  for (;;) {
    const width = Math.max(1, Math.round(original.width * scale)),
      height = Math.max(1, Math.round(original.height * scale));
    const resized = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
      const row = Math.floor((y * original.height) / height) * original.width;
      for (let x = 0; x < width; x++) {
        const src = (row + Math.floor((x * original.width) / width)) * 4;
        resized.data.writeUInt32BE(original.data.readUInt32BE(src), (y * width + x) * 4);
      }
    }
    const bytes = PNG.sync.write(resized);
    if (bytes.length <= 320 * 1024) {
      const sha256 = digest(bytes);
      const image: ImageInput = {
        kind: 'image_attachment',
        imageId: 'screen_' + sha256,
        name: 'screen-' + (index + 1) + '.png',
        sha256,
        bytes: bytes.length,
        mime: 'image/png',
        width,
        height,
        data: bytes.toString('base64'),
      };
      return { image, width: original.width, height: original.height };
    }
    scale *= 0.65;
  }
}

async function staticFrame(
  { clock, timers, directory, desktop }: Options,
  root: string,
  tree: string,
  screen: ScreenProposal,
  signal: AbortSignal,
  authorize: () => void,
): Promise<PreviewFrame> {
  const observations: ScreenObservation[] = [],
    stability: Stability[] = [];
  const backend = await selectProofBrowser(desktop, signal);
  if ('path' in backend) await checkExternalBrowser(join(directory, 'browser'), backend);
  authorize();
  const scenario: VisualScenarioConfig = {
    scenarioId: 'warm_static',
    name: 'Preview',
    revision: 1,
    serviceCommandId: 'proof_static_tree',
    route: screen.route,
    viewports: [{ label: 'Desktop', width: 1280, height: 800 }],
    themes: ['light'],
    readiness: { kind: 'selector', value: 'body', timeoutMs: 3000 },
  };
  const [bytes] = await captureTree(
    {
      staticTree: true,
      sourceDirectory: root,
      copyRoot: directory,
      now: () => clock.nowIso(),
      signal,
      current: async () => {
        authorize();
        return true;
      },
      capture: browserCapture(
        { id: scenario.serviceCommandId, command: 'static-tree' },
        'path' in backend ? backend.path : backend,
        timers,
        authorize,
        signal,
        undefined,
        undefined,
        {
          screens: [screen],
          stability,
          observations,
          shortWait: true,
          guidedReplay: true,
          clock: { fixedTime: clock.nowIso(), locale: 'en-US', timezone: 'UTC' },
          launched: () => {},
        },
      ),
    },
    scenario,
    tree,
  );
  const observation = observations[0];
  if (
    !bytes?.length ||
    stability[0] !== 'stable' ||
    !observation ||
    observation.failure ||
    observation.blockedWriteRequests
  ) {
    return {
      reason: observation?.failure ?? 'unstable',
      visibleElements: observation?.visibleElements
        ?.slice(0, 24)
        .flatMap(({ role, name }) =>
          typeof name === 'string' &&
          name.length <= 160 &&
          redactPortableText(name) === name &&
          /^[a-zA-Z][\w-]{0,63}$/.test(role)
            ? [{ role, name }]
            : [],
        ),
    };
  }
  return { bytes, focusRegion: observation.focusBox };
}

export function warmCapture(options: Options): NonNullable<CoordinatorDeps['observeScreens']> {
  const { db, files, clock, previews } = options;
  return async (input, screens, budget, cancellation) => {
    const { sessionId, runId } = input;
    const results: Record<string, unknown>[] = screens.map(({ route }) => ({
      route,
      state: 'deferred',
    }));
    const images: ImageInput[] = [];
    const feedback = () => ({ screens: results, ...(images.length ? { images } : {}) });
    if (!sessionId || cancellation.aborted) return feedback();
    const allowed = db.prepare(`SELECT 1 FROM runs r JOIN work_sessions s ON s.id=r.session_id
      JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
      LEFT JOIN project_auto_capture a ON a.project_id=s.project_id
      JOIN json_each(r.projection_json,'$.executions') e ON e.key=?
      WHERE r.id=? AND r.session_id=? AND r.status='running' AND s.archived_at IS NULL
      AND s.permission_review_copy=0 AND s.review_pr_origin_json IS NULL
      AND json_extract(r.snapshot_json,'$.aside') IS NOT 1 AND json_extract(e.value,'$.status')='active'
      AND json_extract(e.value,'$.attemptNo')=? AND json_extract(e.value,'$.purpose')='main'
      AND COALESCE(a.state,'ask') NOT IN ('off','declined')
      AND NOT EXISTS (SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=s.id)`);
    const start = performance.now();
    const identity = files.grantTargetIdentity(sessionId);
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = cancellation.onCancel(() => controller.abort());
    const authorize = () => {
      signal.throwIfAborted();
      if (
        performance.now() - start >= budget.milliseconds ||
        cancellation.aborted ||
        !identity ||
        files.grantTargetIdentity(sessionId) !== identity ||
        !allowed.get(input.executionId, runId, sessionId, input.attemptNo)
      )
        throw new Error('Inactive preview');
    };
    const capture = async (screen: ScreenProposal, index: number) => {
      const warm = previews.warmPreview(input, screen);
      const path = staticPath(screen.route);
      if (!warm && (!path || !/\.html?$/i.test(path))) return;
      authorize();
      const source = await files.previewTreeForRun(
        runId,
        input.workspaceRef,
        warm ? undefined : path,
      );
      if (!source) return;
      const { root, tree } = source;
      if (!warm && path) {
        const page = await (await staticTree(root, tree, signal))(screen.route);
        if (!page || serverTemplate(path, page.bytes.toString())) return;
      }
      authorize();
      budget.remaining--;
      const frame = warm
        ? await warm(signal)
        : await staticFrame(options, root, tree, screen, signal, authorize);
      authorize();
      if (!frame || (frame.current && !frame.current())) return;
      if (!frame.bytes) {
        results[index] = {
          route: screen.route,
          state: 'missed',
          reason: frame.reason,
          visibleElements: frame.visibleElements ?? [],
        };
        return;
      }
      const { image, width, height } = feedbackImage(frame.bytes, index);
      authorize();
      const evidenceId = await previews.saveScreen(sessionId, frame.bytes);
      authorize();
      if (frame.current && !frame.current()) return;
      const focusRegion = frame.focusRegion;
      db.prepare(`INSERT INTO proof_run_reference_images(run_id,session_id,evidence_id,route,recorded_at,kind,focus,tree,width,height,focus_region_json)
        VALUES(?,?,?,?,?,'live_preview',?,?,?,?,?) ON CONFLICT(run_id,evidence_id) DO UPDATE SET
        kind=excluded.kind,route=excluded.route,recorded_at=excluded.recorded_at,focus=excluded.focus,tree=excluded.tree,width=excluded.width,height=excluded.height,focus_region_json=excluded.focus_region_json`).run(
        runId,
        sessionId,
        evidenceId,
        screen.route,
        clock.nowIso(),
        screen.focus,
        tree,
        width,
        height,
        focusRegion ? JSON.stringify(focusRegion) : null,
      );
      results[index] = {
        route: screen.route,
        state: 'observed',
        evidenceId,
        ...(focusRegion ? { focusRegion } : {}),
      };
      images.push(image);
    };
    try {
      for (const [index, screen] of screens.entries()) {
        const remaining = budget.milliseconds - (performance.now() - start);
        if (remaining <= 0 || !budget.remaining || signal.aborted) break;
        await bounded(capture(screen, index), remaining, signal).catch(() => {});
      }
      return feedback();
    } finally {
      controller.abort();
      cancel();
      budget.milliseconds -= performance.now() - start;
    }
  };
}
