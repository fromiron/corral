import type { RegisteredCheck, VisualCapturePreparation } from '@corral/contracts';
import {
  frozenRecipe,
  PreparationRefusal,
  privateInstallation,
  privateNpmInstallation,
} from '../files/check-preparation.ts';
import { checkGitEnvironment, git, gitText } from '../files/git.ts';
import {
  checkLaunchFingerprint,
  npmLaunchFingerprint,
  treeLaunchFingerprint,
} from '../files/launch-fingerprint.ts';
import { CommandRuntime } from '../processes/runtime.ts';
import { CaptureFailure, type CaptureInput } from './pair-capture.ts';

const install: RegisteredCheck = {
  id: 'capture_preparation',
  name: 'Prepare preview',
  preparation: frozenRecipe.method,
  argv: ['pnpm', ...frozenRecipe.args],
  timeoutMs: frozenRecipe.timeoutMs,
};

async function npmPreparation(directory: string, tree?: string, ...excludedRoots: string[]) {
  const launch = await npmLaunchFingerprint(directory, tree, ...excludedRoots);
  if (!launch) throw new CaptureFailure('build_failed', 'install', 'missing_npm');
  return { ...launch, excludedRoots: [directory, ...excludedRoots] };
}

export function checkManualCaptureRuntime(detail?: string) {
  if (detail === 'missing_npm')
    throw new PreparationRefusal(
      'runtime_unavailable',
      'Couldn’t verify the host npm executable (missing_npm).',
    );
}

export async function planPreparation(
  directory: string,
  tree: string,
  method: VisualCapturePreparation,
  originalRoot?: string,
) {
  if (method === 'npm_ci')
    return npmPreparation(directory, tree, ...(originalRoot ? [originalRoot] : []));
  return treeLaunchFingerprint(directory, tree, frozenRecipe.version, install);
}

export async function prepareCapture(
  input: Parameters<CaptureInput['capture']>[0],
  expected: Awaited<ReturnType<typeof planPreparation>>,
  owner: { sessionId: string; operationId: string },
  authorize: () => void,
  signal?: AbortSignal,
) {
  const { directory, home, tree } = input;
  const { installer, preparation } = expected;
  if (!installer || !preparation) throw new CaptureFailure('build_failed', 'install');
  const env = await checkGitEnvironment(directory);
  const head = await gitText(directory, ['rev-parse', 'HEAD'], env);
  const npm = preparation.method === 'npm_ci';
  const verify = async (installed = false) => {
    if (signal?.aborted) throw new CaptureFailure('not_run');
    const actual =
      'excludedRoots' in expected
        ? await npmPreparation(directory, undefined, ...expected.excludedRoots)
        : await checkLaunchFingerprint(directory, frozenRecipe.version, install);
    const exclude = npm && installed ? ['--', '.', ':(exclude,glob)**/node_modules/**'] : [];
    if (
      actual.installer !== installer ||
      actual.fingerprint !== expected.fingerprint ||
      actual.preparation?.inputDigest !== preparation.inputDigest ||
      (await gitText(directory, ['rev-parse', 'HEAD', 'HEAD^{tree}'], env)) !==
        head + '\n' + tree ||
      (
        await git(
          directory,
          ['status', '--porcelain=v1', '-z', '--untracked-files=all', ...exclude],
          { env },
        )
      ).stdout.length
    )
      throw new CaptureFailure('source_drift', npm ? 'install' : undefined);
    authorize();
  };
  await verify();
  const {
    executable,
    args,
    env: environment,
  } = npm
    ? await privateNpmInstallation(home, installer)
    : await privateInstallation(home, installer);
  const runtime = new CommandRuntime<typeof owner>();
  const result = await runtime.startService(
    {
      owner,
      operationId: owner.operationId,
      command: { executable, args },
      directory,
      ownEnvironment: true,
      environment,
      timeoutMs: preparation.timeoutMs,
    },
    {
      get aborted() {
        return !!signal?.aborted;
      },
      onCancel(stop) {
        signal?.addEventListener('abort', stop, { once: true });
        return () => signal?.removeEventListener('abort', stop);
      },
    },
    undefined,
    undefined,
    authorize,
  ).completion;
  if (!result.cleanupConfirmed) throw new CaptureFailure('cleanup_unconfirmed');
  if (signal?.aborted) throw new CaptureFailure('not_run');
  if (result.state !== 'completed' || result.exitCode !== 0)
    throw new CaptureFailure('build_failed', 'install');
  await verify(true);
}
