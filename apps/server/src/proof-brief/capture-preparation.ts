import { lstatSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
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
import { commandEnvironment } from '../processes/shells.ts';
import type { CaptureRecipe } from '../repo-config/auto-capture.ts';
import { scopedPath } from '../repo-config/paths.ts';
import { suggestedInstall } from '../repo-config/suggested-command.ts';
import { suggestedFiles } from '../repo-config/suggested-inputs.ts';
import { CaptureFailure, type CaptureInput } from './pair-capture.ts';

type Side = Parameters<CaptureInput['capture']>[0];
type Owner = { sessionId: string; operationId: string };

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

async function unchangedTree(
  directory: string,
  head: string,
  tree: string,
  env: Record<string, string>,
  status: string[],
) {
  return (
    (await gitText(directory, ['rev-parse', 'HEAD', 'HEAD^{tree}'], env)) === `${head}\n${tree}` &&
    !(await git(directory, ['status', '--porcelain=v1', '-z', ...status], { env })).stdout.length
  );
}

export async function prepareCapture(
  input: Side,
  expected: Awaited<ReturnType<typeof planPreparation>>,
  owner: Owner,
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
      !(await unchangedTree(directory, head, tree, env, ['--untracked-files=all', ...exclude]))
    )
      throw new CaptureFailure('source_drift', npm ? 'install' : undefined);
    authorize();
  };
  await verify();
  const command = npm
    ? await privateNpmInstallation(home, installer)
    : await privateInstallation(home, installer);
  await runInstaller(directory, command, preparation.timeoutMs, owner, authorize, signal);
  await verify(true);
}

export function suggestedEnvironment(home: string): Record<string, string> {
  const env = commandEnvironment(home);
  const python = join(home, 'python');
  return {
    ...env,
    PATH: [
      dirname(process.execPath),
      ...(env.PATH ?? '').split(delimiter).filter(isAbsolute),
      join(python, 'bin'),
    ].join(delimiter),
    TMPDIR: home,
    TMP: home,
    TEMP: home,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    PIP_TARGET: python,
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PIP_NO_INPUT: '1',
    PYTHONPATH: python,
    PYTHONNOUSERSITE: '1',
    BUNDLE_PATH: join(home, 'bundle'),
    BUNDLE_APP_CONFIG: join(home, 'bundle-config'),
    GEM_HOME: join(home, 'gems'),
    JAVA_TOOL_OPTIONS: `-Duser.home=${JSON.stringify(home)}`,
  };
}

export async function prepareSuggestedCapture(
  input: Side,
  recipe: CaptureRecipe,
  owner: Owner,
  authorize: () => void,
  signal?: AbortSignal,
) {
  const { directory, home, tree } = input;
  if (signal?.aborted) throw new CaptureFailure('not_run');
  if (
    input.staticTree ||
    input.authState ||
    input.scenario.preparation ||
    recipe.source !== 'suggested' ||
    recipe.install ||
    recipe.preparation ||
    !recipe.installCommand ||
    recipe.installCwd !== recipe.cwd ||
    !recipe.dependencyDigest ||
    !recipe.dependencyFiles?.length ||
    directory !== join(dirname(home), 'copy') ||
    home !== join(dirname(directory), 'home') ||
    !lstatSync(home).isDirectory() ||
    !lstatSync(directory).isDirectory() ||
    !lstatSync(join(directory, '.git')).isFile()
  )
    throw new CaptureFailure('source_drift', 'install');
  const install = suggestedInstall(recipe.installCommand);
  const [executable, ...args] = install.command.split(/ +/);
  if (!executable || install.preparation || install.command !== recipe.installCommand)
    throw new CaptureFailure('source_drift', 'install');
  const cwd = recipe.cwd === '.' ? directory : scopedPath(directory, recipe.cwd);
  const env = await checkGitEnvironment(directory);
  const head = await gitText(directory, ['rev-parse', 'HEAD'], env);
  const verify = async (installed: boolean) => {
    if (signal?.aborted) throw new CaptureFailure('not_run');
    const status = [installed ? '--untracked-files=no' : '--untracked-files=all'];
    if (!(await unchangedTree(directory, head, tree, env, status)))
      throw new CaptureFailure('source_drift', 'install');
    let actual: string;
    try {
      actual = suggestedFiles(
        directory,
        recipe.cwd,
        install,
        recipe.dependencyFiles,
      ).dependencyDigest;
    } catch {
      throw new CaptureFailure('source_drift', 'install');
    }
    if (actual !== recipe.dependencyDigest) throw new CaptureFailure('source_drift', 'install');
    authorize();
  };
  await verify(false);
  await runInstaller(
    cwd,
    {
      executable,
      args,
      env: {
        ...suggestedEnvironment(home),
        NPM_CONFIG_IGNORE_SCRIPTS: 'true',
        PNPM_CONFIG_IGNORE_SCRIPTS: 'true',
        YARN_ENABLE_SCRIPTS: 'false',
      },
    },
    frozenRecipe.timeoutMs,
    owner,
    authorize,
    signal,
  );
  await verify(true);
}

async function runInstaller(
  directory: string,
  {
    executable,
    args,
    env: environment,
  }: { executable: string; args: string[]; env: Record<string, string> },
  timeoutMs: number,
  owner: Owner,
  authorize: () => void,
  signal?: AbortSignal,
) {
  const runtime = new CommandRuntime<typeof owner>();
  const result = await runtime.startService(
    {
      owner,
      operationId: owner.operationId,
      command: { executable, args },
      directory,
      ownEnvironment: true,
      environment,
      timeoutMs,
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
}
