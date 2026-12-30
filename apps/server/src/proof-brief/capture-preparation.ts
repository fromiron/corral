import type { RegisteredCheck } from '@corral/contracts';
import { frozenRecipe, privateInstallation } from '../files/check-preparation.ts';
import { checkGitEnvironment, git, gitText } from '../files/git.ts';
import { checkLaunchFingerprint, treeLaunchFingerprint } from '../files/launch-fingerprint.ts';
import { CommandRuntime } from '../processes/runtime.ts';
import { CaptureFailure, type CaptureInput } from './pair-capture.ts';

const install: RegisteredCheck = {
  id: 'capture_preparation',
  name: 'Prepare preview',
  preparation: frozenRecipe.method,
  argv: ['pnpm', ...frozenRecipe.args],
  timeoutMs: frozenRecipe.timeoutMs,
};

export async function planPreparation(directory: string, tree: string) {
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
  const verify = async () => {
    if (signal?.aborted) throw new CaptureFailure('not_run');
    const actual = await checkLaunchFingerprint(directory, frozenRecipe.version, install);
    if (
      actual.installer !== installer ||
      actual.fingerprint !== expected.fingerprint ||
      actual.preparation?.inputDigest !== preparation.inputDigest ||
      (await gitText(directory, ['rev-parse', 'HEAD', 'HEAD^{tree}'], env)) !==
        head + '\n' + tree ||
      (await git(directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { env }))
        .stdout.length
    )
      throw new CaptureFailure('source_drift');
    authorize();
  };
  await verify();
  const { executable, args, env: environment } = await privateInstallation(home, installer);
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
  await verify();
}
