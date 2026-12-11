import { InstallAcpRegistryAgent } from '@corral/contracts';
import { z } from 'zod';
import { FeatureError } from '../repo-config/routes.ts';

export const ACP_REGISTRY_URL =
  'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const VERSION = 'v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?';
const PACKAGE_NAME = '[a-z0-9][a-z0-9._-]*';
const npmPackage = new RegExp(`^((?:@${PACKAGE_NAME}/)?${PACKAGE_NAME})@(${VERSION})$`);
const uvPackage = new RegExp(`^([0-9A-Za-z][0-9A-Za-z._-]*)(?:@|==)(${VERSION})$`);

export function httpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function registryPath(input: string) {
  const path = input.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
  return path &&
    !/[:\\\p{Cc}]/u.test(path) &&
    path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
    ? path
    : null;
}

const launch = {
  args: z
    .array(
      z
        .string()
        .min(1)
        .max(4096)
        .refine((value) => !value.includes('\0')),
    )
    .max(62)
    .optional(),
  env: z
    .record(
      z
        .string()
        .max(128)
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
      z
        .string()
        .max(4096)
        .refine((value) => !value.includes('\0')),
    )
    .refine((value) => Object.keys(value).length <= 64)
    .optional(),
};
const binary = z.object({
  archive: z.string().max(2048).refine(httpsUrl),
  cmd: z.string().max(4096).refine(registryPath),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  ...launch,
});
const npx = z.object({ package: z.string().max(256).regex(npmPackage), ...launch });
const uvx = z.object({ package: z.string().max(256).regex(uvPackage), ...launch });
const listing = InstallAcpRegistryAgent.extend({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1024),
  distribution: z.object({
    binary: z.record(z.string(), z.unknown()).optional(),
    npx: z.unknown().optional(),
    uvx: z.unknown().optional(),
  }),
}).strip();
const index = z.object({ agents: z.array(z.unknown()).max(2000) });
export type RegistryEntry = z.infer<typeof listing>;

export type RegistryDistribution =
  | ({ kind: 'binary' } & z.infer<typeof binary>)
  | ({
      kind: 'npx' | 'uvx';
      packageName: string;
      packageVersion: string;
    } & Omit<z.infer<typeof npx>, 'package'>);

export function platformTargets(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
  musl = platform === 'linux' && !('glibcVersionRuntime' in reportHeader()),
): readonly string[] {
  const name = platform === 'win32' ? 'windows' : platform;
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : null;
  if (!cpu || !['linux', 'darwin', 'windows'].includes(name)) return [];
  if (platform === 'win32' && arch === 'arm64') return ['windows-aarch64', 'windows-x86_64'];
  return [`${name}-${cpu}${platform === 'linux' && musl ? '-musl' : ''}`];
}

function reportHeader(): object {
  return (process.report?.getReport() as { header?: object } | undefined)?.header ?? {};
}

export function archiveKind(url: string): 'zip' | 'tar' | 'raw' | null {
  const pathname = new URL(url).pathname.toLowerCase();
  if (/\.zip$/.test(pathname)) return 'zip';
  if (/\.(tar\.gz|tar\.bz2|tgz|tbz2)$/.test(pathname)) return 'tar';
  if (/\.(appimage|deb|dmg|msi|pkg|rpm|tar|7z|gz|bz2|xz)$/.test(pathname)) return null;
  return 'raw';
}

export function readRegistryIndex(raw: unknown) {
  const result = index.safeParse(raw);
  if (!result.success)
    throw new FeatureError(
      502,
      'ACP_REGISTRY_UNAVAILABLE',
      'Could not read the ACP Registry index',
    );
  return result.data.agents.flatMap((entry) => {
    const parsed = listing.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export function platformDistributions(
  entry: RegistryEntry,
  targets: readonly string[],
): RegistryDistribution[] {
  const distributions: RegistryDistribution[] = [];
  for (const target of targets) {
    const value = binary.safeParse(entry.distribution.binary?.[target]);
    if (value.success && archiveKind(value.data.archive) !== null)
      distributions.push({ kind: 'binary', ...value.data });
  }
  for (const [kind, schema, pattern] of [
    ['npx', npx, npmPackage],
    ['uvx', uvx, uvPackage],
  ] as const) {
    const result = schema.safeParse(entry.distribution[kind]);
    if (result.success) {
      const { package: spec, ...settings } = result.data;
      const match = pattern.exec(spec);
      if (match?.[1] && match[2])
        distributions.push({
          kind,
          packageName: match[1],
          packageVersion: match[2].replace(/^v/, ''),
          ...settings,
        });
    }
  }
  return distributions;
}
