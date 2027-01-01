import {
  CheckRegistrationCandidate,
  type ObservedRunCommand,
  PROJECT_TOOL_LIMITS,
  type ProjectCheckCandidates,
  WORKSPACE_CHECKS_MAX,
} from '@corral/contracts';
import { redactPortableText } from '@corral/core';

type Manager = NonNullable<ProjectCheckCandidates['packageManager']>;
const locks: Record<Manager, string[]> = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
};

export const unsafeVerification =
  /(?:^|[^a-z0-9])(?:watch(?:all)?|dev|serve|fix|write|deploy|publish|release|start|install|interactive|updateSnapshot|ui)(?![a-z0-9])|(?:^|\s)-[wu](?=\s|$)|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu;

export function verificationScriptKind(name: string): ObservedRunCommand['kind'] | undefined {
  if (
    name.length > PROJECT_TOOL_LIMITS.nameLength ||
    unsafeVerification.test(name) ||
    redactPortableText(name) !== name
  )
    return;
  return /^(test|lint|typecheck|build|check)(?:[:._-][a-z0-9]+)*$/i
    .exec(name)?.[1]
    ?.toLowerCase() as ObservedRunCommand['kind'] | undefined;
}

export async function managerFor(declared: unknown, exists: (name: string) => Promise<boolean>) {
  const managers = new Set<Manager>();
  if (declared !== undefined) {
    const match =
      typeof declared === 'string' &&
      /^(npm|pnpm|yarn|bun)(?:@\d+(?:\.\d+){0,2}(?:[-+][\w.+-]+)?)?$/.exec(declared);
    if (!match) return null;
    managers.add(match[1] as Manager);
  }
  for (const [manager, names] of Object.entries(locks))
    for (const name of names) if (await exists(name)) managers.add(manager as Manager);
  return managers.size === 1 ? (managers.values().next().value ?? null) : null;
}

function unsafeScript(body: unknown) {
  return (
    typeof body !== 'string' ||
    !body.trim() ||
    unsafeVerification.test(body) ||
    /(?:^|[\s;&|])vitest(?=\s|$)(?!\s+(?:run|--run)(?:\s|$))/.test(body) ||
    /(?:^|[\s;&|])vite(?=\s|$)(?!\s+build(?:\s|$))/.test(body)
  );
}

export async function discoverChecks(
  manifest: Record<string, unknown> | null,
  exists: (name: string) => Promise<boolean>,
): Promise<Omit<ProjectCheckCandidates, 'bindingId' | 'checksRevision'>> {
  if (!manifest) return { packageManager: null, candidates: [], reason: 'manifest_unavailable' };
  const packageManager = await managerFor(manifest.packageManager, exists).catch(() => null);
  if (!packageManager) return { packageManager, candidates: [], reason: 'manager_ambiguous' };
  const candidates: CheckRegistrationCandidate[] = [];
  if (
    manifest.scripts &&
    typeof manifest.scripts === 'object' &&
    !Array.isArray(manifest.scripts)
  ) {
    const scripts = manifest.scripts as Record<string, unknown>;
    for (const name of Object.keys(scripts)) {
      if (!verificationScriptKind(name)) continue;
      if (
        [name, `pre${name}`, `post${name}`].some(
          (key) => key in scripts && unsafeScript(scripts[key]),
        )
      )
        continue;
      const parsed = CheckRegistrationCandidate.safeParse({
        name,
        argv: [packageManager, 'run', name],
      });
      if (parsed.success) candidates.push(parsed.data);
      if (candidates.length === WORKSPACE_CHECKS_MAX) break;
    }
  }
  return { packageManager, candidates };
}
