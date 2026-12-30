import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type {
  ProofBriefAutoCapture,
  ProofProvenance,
  RouteDiscoverySource,
  VisualCompareBlock,
  VisualScenarioConfig,
} from '@corral/contracts';
import { PNG } from 'pngjs';
import { checkGitEnvironment, git } from '../files/git.ts';
import { disposableTreeCommit } from '../files/verification.ts';

import type { ProofLogin } from './auth-state.ts';

type Reason = Extract<ProofProvenance, { kind: 'unavailable' }>['reason'];
export class CaptureFailure extends Error {
  readonly reason: Reason;
  readonly detail?: 'missing_npm';
  readonly stage: NonNullable<ProofBriefAutoCapture['failureStage']>;
  constructor(
    reason: Reason,
    stage: CaptureFailure['stage'] = reason === 'cleanup_unconfirmed'
      ? 'cleanup'
      : reason === 'browser_unavailable'
        ? 'browser'
        : reason === 'readiness_failed'
          ? 'readiness'
          : reason === 'build_failed'
            ? 'start'
            : 'other',
    detail?: CaptureFailure['detail'],
  ) {
    super(reason);
    this.reason = reason;
    this.stage = stage;
    this.detail = detail;
  }
}
export class DesktopCleanupFailure extends CaptureFailure {
  constructor() {
    super('cleanup_unconfirmed');
  }
}
export interface CaptureInput {
  authState?: ProofLogin;
  staticTree?: boolean;
  routeSource?: RouteDiscoverySource;
  scenario: VisualScenarioConfig | undefined;
  baseTree: string;
  headTree: string;
  sourceDirectory: string;
  copyRoot: string;
  now: () => string;
  signal?: AbortSignal;
  preflight: () => Promise<boolean>;
  current: () => Promise<boolean>;
  capture: (input: {
    authState?: ProofLogin;
    staticTree?: boolean;
    blockedExternalRequests: number[];
    tree: string;
    side: 'base' | 'head';
    directory: string;
    home: string;
    port: number;
    scenario: VisualScenarioConfig;
  }) => Promise<Buffer[]>;
}
export function unavailable(reason: Reason, detail?: CaptureFailure['detail']): VisualCompareBlock {
  return {
    kind: 'visual_compare',
    pairs: [],
    provenance: { kind: 'unavailable', reason, ...(detail ? { detail } : {}) },
  };
}
async function reservePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new CaptureFailure('build_failed');
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
type TreeCapture = Omit<CaptureInput, 'baseTree' | 'headTree' | 'scenario' | 'preflight'>;
export async function captureTree(
  input: TreeCapture,
  scenario: VisualScenarioConfig,
  tree: string,
  blockedExternalRequests: number[] = [],
) {
  await mkdir(input.copyRoot, { recursive: true, mode: 0o700 });
  if (input.staticTree)
    return captureSide(input, scenario, tree, 0, 'head', blockedExternalRequests);
  const reservation = await reservePort();
  await reservation.close();
  return captureSide(input, scenario, tree, reservation.port, 'head', blockedExternalRequests);
}
async function captureSide(
  input: TreeCapture,
  scenario: VisualScenarioConfig,
  tree: string,
  port: number,
  side: 'base' | 'head',
  blockedExternalRequests: number[],
) {
  if (input.staticTree && (input.authState || scenario.preparation))
    throw new CaptureFailure('fixture_mismatch');
  const env = input.staticTree ? undefined : await checkGitEnvironment(input.sourceDirectory);
  const root = await mkdtemp(join(input.copyRoot, 'side-'));
  const directory = join(root, 'copy'),
    home = join(root, 'home');
  let added = false,
    processClean = true;
  const removeCopy = async () => {
    try {
      if (added)
        await git(input.sourceDirectory, ['worktree', 'remove', '--force', directory], { env });
      await rm(root, { recursive: true, force: true });
    } catch {
      throw new CaptureFailure('cleanup_unconfirmed');
    }
  };
  try {
    await mkdir(home, { mode: 0o700 });
    if (env) {
      const commit = await disposableTreeCommit(input.sourceDirectory, tree, input.now(), env);
      await git(input.sourceDirectory, ['worktree', 'add', '--detach', directory, commit], { env });
      added = true;
    }
    if (input.signal?.aborted) throw new CaptureFailure('not_run');
    if (!(await input.current())) throw new CaptureFailure('source_drift');
    return await input.capture({
      directory: input.staticTree ? input.sourceDirectory : directory,
      staticTree: input.staticTree,
      blockedExternalRequests,
      home,
      port,
      scenario,
      tree,
      side,
      ...(input.authState ? { authState: structuredClone(input.authState) } : {}),
    });
  } catch (error) {
    processClean =
      error instanceof DesktopCleanupFailure ||
      !(error instanceof CaptureFailure && error.reason === 'cleanup_unconfirmed');
    throw error;
  } finally {
    if (processClean) {
      await removeCopy();
    }
  }
}
export async function capturePair(
  input: CaptureInput,
): Promise<{ block: VisualCompareBlock; images: Map<string, Buffer> }> {
  const scenario = input.scenario;
  const privacy = input.authState ? { private: true as const } : {};
  const images = new Map<string, Buffer>();
  try {
    if (!scenario) throw new CaptureFailure('scenario_not_configured');
    if (input.signal?.aborted) throw new CaptureFailure('not_run');
    const ready = await input.preflight().catch((error) => {
      throw error instanceof CaptureFailure ? error : new CaptureFailure('browser_unavailable');
    });
    if (!ready) throw new CaptureFailure('browser_unavailable');
    if (input.signal?.aborted) throw new CaptureFailure('not_run');
    await mkdir(input.copyRoot, { recursive: true, mode: 0o700 });
    const baseBlocked: number[] = [],
      headBlocked: number[] = [];
    const first = input.staticTree ? undefined : await reservePort();
    let second: Awaited<ReturnType<typeof reservePort>> | undefined;
    let base: Buffer[], head: Buffer[];
    try {
      if (!input.staticTree) second = await reservePort();
      await first?.close();
      base = await captureSide(
        input,
        scenario,
        input.baseTree,
        first?.port ?? 0,
        'base',
        baseBlocked,
      );
      await second?.close();
      head = await captureSide(
        input,
        scenario,
        input.headTree,
        second?.port ?? 0,
        'head',
        headBlocked,
      );
    } finally {
      await first?.close();
      await second?.close();
    }
    if (input.signal?.aborted) throw new CaptureFailure('not_run');
    if (!(await input.current())) throw new CaptureFailure('source_drift');
    const pairs: VisualCompareBlock['pairs'] = [];
    const recordedAt = input.now();
    for (const viewport of scenario.viewports)
      for (const theme of scenario.themes) {
        const side = (bytes: Buffer | undefined, tree: string) => {
          if (!bytes) throw new CaptureFailure('fixture_mismatch');
          const decoded = PNG.sync.read(bytes);
          if (
            scenario.component
              ? decoded.width > 3840 || decoded.height > 2160
              : decoded.width !== viewport.width || decoded.height !== viewport.height
          )
            throw new CaptureFailure('fixture_mismatch');
          const captureId = 'capture_' + randomUUID();
          images.set(captureId, bytes);
          return {
            pixels: decoded.data,
            image: {
              captureId,
              width: decoded.width,
              height: decoded.height,
              provenance: {
                kind: 'observed' as const,
                tree,
                sourceKind: 'capture' as const,
                sourceId: captureId,
                recordedAt,
              },
            },
          };
        };
        const left = side(base[pairs.length], input.baseTree),
          right = side(head[pairs.length], input.headTree);
        let pixelDiffRatio: number | undefined;
        if (left.image.width === right.image.width && left.image.height === right.image.height) {
          let changed = 0;
          for (let i = 0; i < left.pixels.length; i += 4)
            if (left.pixels.readUInt32BE(i) !== right.pixels.readUInt32BE(i)) changed++;
          pixelDiffRatio = changed / (left.image.width * left.image.height);
        }
        const blockedExternalRequests = Math.max(
          baseBlocked[pairs.length] ?? 0,
          headBlocked[pairs.length] ?? 0,
        );
        pairs.push({
          ...privacy,
          ...(input.routeSource ? { routeSource: input.routeSource } : {}),
          ...(blockedExternalRequests ? { blockedExternalRequests } : {}),
          baseTree: input.baseTree,
          headTree: input.headTree,
          scenarioId: scenario.scenarioId,
          scenarioRevision: scenario.revision,
          viewport,
          theme,
          ...(scenario.component ? { componentState: scenario.component.state } : {}),
          base: left.image,
          head: right.image,
          ...(pixelDiffRatio !== undefined ? { pixelDiffRatio } : {}),
          provenance: right.image.provenance,
        });
      }
    const firstPair = pairs[0];
    if (!firstPair) throw new CaptureFailure('fixture_mismatch');
    return {
      block: { ...privacy, kind: 'visual_compare', pairs, provenance: firstPair.provenance },
      images,
    };
  } catch (error) {
    return {
      block: {
        ...privacy,
        ...(error instanceof CaptureFailure
          ? unavailable(error.reason, error.detail)
          : unavailable('build_failed')),
        failureStage: error instanceof CaptureFailure ? error.stage : 'other',
      },
      images: new Map(),
    };
  }
}
